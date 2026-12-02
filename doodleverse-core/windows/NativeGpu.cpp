// SPDX-License-Identifier: GPL-3.0-only
#include <d3d11.h>
#include <dxgi1_2.h>
#include <wrl/client.h>

#include <algorithm>
#include <array>
#include <charconv>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iomanip>
#include <iostream>
#include <iterator>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "NativeScryptBytecode.h"

namespace {

using Microsoft::WRL::ComPtr;
using Digest = std::array<std::uint32_t, 8>;

constexpr std::uint32_t NoWinner = std::numeric_limits<std::uint32_t>::max();
constexpr std::uint64_t NonceSpace = std::uint64_t{1} << 32;
constexpr UINT WordBytes = sizeof(std::uint32_t);
constexpr UINT RomixRows = 1024;
constexpr UINT ScratchBytesPerNonce = RomixRows * 128;
constexpr UINT WorkgroupSize = 64;
constexpr std::string_view HexDigits = "0123456789abcdef";
constexpr std::array<std::uint32_t, 5> ValidBatches{128, 256, 512, 1024, 2048};

// These layouts match NativeScrypt.hlsl's constant and raw result buffers.
struct WorkParameters {
    std::array<std::uint32_t, 20> header;
    Digest target;
    std::uint32_t count;
    std::uint32_t digestLane;
    std::uint32_t romixIterations = RomixRows;
    std::uint32_t padding;
};

struct WorkResult {
    std::uint32_t winnerOffset;
    std::uint32_t completed;
    Digest digest;
};

static_assert(sizeof(WorkParameters) == 128);
static_assert(sizeof(WorkResult) == 40);

void requireSucceeded(HRESULT status, std::string_view operation) {
    if (SUCCEEDED(status)) return;
    std::ostringstream message;
    message << operation << " failed (0x" << std::hex << std::setw(8) << std::setfill('0')
        << static_cast<std::uint32_t>(status) << ").";
    throw std::runtime_error(message.str());
}

std::string adapterId(LUID luid) {
    const auto high = static_cast<std::uint32_t>(luid.HighPart);
    const auto value = (static_cast<std::uint64_t>(high) << 32) | luid.LowPart;
    std::ostringstream id;
    id << std::hex << std::setw(16) << std::setfill('0') << value;
    return id.str();
}

struct Adapter {
    std::string id;
    DXGI_ADAPTER_DESC1 description;
    ComPtr<IDXGIAdapter1> handle;
};

std::vector<Adapter> hardwareAdapters() {
    ComPtr<IDXGIFactory1> factory;
    requireSucceeded(CreateDXGIFactory1(IID_PPV_ARGS(factory.GetAddressOf())),
        "Creating the DXGI adapter list");

    std::vector<Adapter> adapters;
    for (UINT index = 0;; ++index) {
        ComPtr<IDXGIAdapter1> handle;
        const auto status = factory->EnumAdapters1(index, handle.GetAddressOf());
        if (status == DXGI_ERROR_NOT_FOUND) break;
        requireSucceeded(status, "Enumerating graphics adapters");

        DXGI_ADAPTER_DESC1 description{};
        requireSucceeded(handle->GetDesc1(&description), "Reading a graphics adapter description");
        if (description.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) continue;

        auto id = adapterId(description.AdapterLuid);
        const auto duplicate = std::find_if(adapters.begin(), adapters.end(),
            [&id](const Adapter& adapter) { return adapter.id == id; });
        if (duplicate == adapters.end()) {
            adapters.push_back({std::move(id), description, std::move(handle)});
        }
    }
    return adapters;
}

HRESULT createDevice(IDXGIAdapter1* adapter, ID3D11Device** device, ID3D11DeviceContext** context) {
    constexpr auto level = D3D_FEATURE_LEVEL_11_0;
    return D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr,
        D3D11_CREATE_DEVICE_SINGLETHREADED, &level, 1, D3D11_SDK_VERSION,
        device, nullptr, context);
}

HRESULT createShader(ID3D11Device* device, ID3D11ComputeShader** shader) {
    return device->CreateComputeShader(NativeScryptBytecode, sizeof(NativeScryptBytecode), nullptr, shader);
}

std::string utf8Name(const DXGI_ADAPTER_DESC1& description) {
    const wchar_t* const end = std::find(std::begin(description.Description),
        std::end(description.Description), L'\0');
    const int units = static_cast<int>(end - description.Description);
    if (units == 0) return "Unnamed graphics adapter";
    const int bytes = WideCharToMultiByte(CP_UTF8, 0, description.Description, units,
        nullptr, 0, nullptr, nullptr);
    if (bytes == 0) throw std::runtime_error("Could not read a graphics adapter name.");
    std::string name(static_cast<std::size_t>(bytes), '\0');
    if (WideCharToMultiByte(CP_UTF8, 0, description.Description, units,
            name.data(), bytes, nullptr, nullptr) == 0) {
        throw std::runtime_error("Could not encode a graphics adapter name.");
    }
    return name;
}

void writeJsonString(std::ostream& output, std::string_view value) {
    output << '"';
    for (const char character : value) {
        const auto byte = static_cast<unsigned char>(character);
        if (character == '\\' || character == '"') {
            output << '\\' << character;
        } else if (byte < 32) {
            output << "\\u00" << HexDigits[byte >> 4] << HexDigits[byte & 15];
        } else {
            output << character;
        }
    }
    output << '"';
}

void listAdapters() {
    const auto adapters = hardwareAdapters();
    std::ostringstream output;
    output << '[';
    bool first = true;
    for (const auto& adapter : adapters) {
        ComPtr<ID3D11Device> device;
        if (FAILED(createDevice(adapter.handle.Get(), device.GetAddressOf(), nullptr))) continue;
        ComPtr<ID3D11ComputeShader> shader;
        if (FAILED(createShader(device.Get(), shader.GetAddressOf()))) continue;
        if (!first) output << ',';
        first = false;
        output << "{\"id\":\"" << adapter.id << "\",\"name\":";
        writeJsonString(output, utf8Name(adapter.description));
        output << ",\"memoryBytes\":" << adapter.description.DedicatedVideoMemory << '}';
    }
    output << ']';
    std::cout << output.str() << std::endl;
}

class GpuWorker {
public:
    GpuWorker(IDXGIAdapter1* adapter, std::uint32_t batch) {
        requireSucceeded(createDevice(adapter, device_.GetAddressOf(), context_.GetAddressOf()),
            "Opening the selected Direct3D 11 hardware adapter");
        requireSucceeded(createShader(device_.Get(), shader_.GetAddressOf()), "Creating the Scrypt compute shader");

        D3D11_BUFFER_DESC buffer{};
        buffer.ByteWidth = sizeof(WorkParameters);
        buffer.Usage = D3D11_USAGE_DEFAULT;
        buffer.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        requireSucceeded(device_->CreateBuffer(&buffer, nullptr, parameters_.GetAddressOf()),
            "Allocating the Scrypt parameter buffer");

        allocateRawBuffer(sizeof(WorkResult), output_, outputView_, "Allocating the Scrypt result buffer");
        ComPtr<ID3D11Buffer> scratch;
        allocateRawBuffer(batch * ScratchBytesPerNonce, scratch, scratchView_,
            "Allocating the Scrypt scratch buffer for this batch size");

        buffer = {};
        buffer.ByteWidth = sizeof(WorkResult);
        buffer.Usage = D3D11_USAGE_STAGING;
        buffer.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        requireSucceeded(device_->CreateBuffer(&buffer, nullptr, readback_.GetAddressOf()),
            "Allocating the Scrypt readback buffer");
    }

    WorkResult dispatch(const WorkParameters& input) {
        const WorkResult reset{NoWinner, 0, {}};
        context_->UpdateSubresource(parameters_.Get(), 0, nullptr, &input, 0, 0);
        context_->UpdateSubresource(output_.Get(), 0, nullptr, &reset, 0, 0);

        ID3D11UnorderedAccessView* views[] = {outputView_.Get(), scratchView_.Get()};
        context_->CSSetShader(shader_.Get(), nullptr, 0);
        context_->CSSetConstantBuffers(0, 1, parameters_.GetAddressOf());
        context_->CSSetUnorderedAccessViews(0, 2, views, nullptr);
        context_->Dispatch((input.count + WorkgroupSize - 1) / WorkgroupSize, 1, 1);

        ID3D11UnorderedAccessView* unbound[] = {nullptr, nullptr};
        context_->CSSetUnorderedAccessViews(0, 2, unbound, nullptr);
        context_->CopyResource(readback_.Get(), output_.Get());

        D3D11_MAPPED_SUBRESOURCE mapped{};
        const auto status = context_->Map(readback_.Get(), 0, D3D11_MAP_READ, 0, &mapped);
        if (FAILED(status)) {
            requireSucceeded(device_->GetDeviceRemovedReason(), "Completing the Scrypt dispatch");
            requireSucceeded(status, "Reading the Scrypt dispatch result");
        }
        WorkResult result{};
        std::memcpy(&result, mapped.pData, sizeof(result));
        context_->Unmap(readback_.Get(), 0);
        requireSucceeded(device_->GetDeviceRemovedReason(), "Completing the Scrypt dispatch");
        if (result.completed != input.count ||
            (result.winnerOffset != NoWinner && result.winnerOffset >= input.count)) {
            throw std::runtime_error("The Scrypt dispatch returned an invalid result.");
        }
        return result;
    }

private:
    void allocateRawBuffer(UINT bytes, ComPtr<ID3D11Buffer>& buffer,
        ComPtr<ID3D11UnorderedAccessView>& view, std::string_view operation) {
        D3D11_BUFFER_DESC raw{};
        raw.ByteWidth = bytes;
        raw.Usage = D3D11_USAGE_DEFAULT;
        raw.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
        raw.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_ALLOW_RAW_VIEWS;
        requireSucceeded(device_->CreateBuffer(&raw, nullptr, buffer.GetAddressOf()), operation);

        D3D11_UNORDERED_ACCESS_VIEW_DESC description{};
        description.Format = DXGI_FORMAT_R32_TYPELESS;
        description.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
        description.Buffer.NumElements = bytes / WordBytes;
        description.Buffer.Flags = D3D11_BUFFER_UAV_FLAG_RAW;
        requireSucceeded(device_->CreateUnorderedAccessView(buffer.Get(), &description, view.GetAddressOf()),
            "Creating a raw Scrypt buffer view");
    }

    ComPtr<ID3D11Device> device_;
    ComPtr<ID3D11DeviceContext> context_;
    ComPtr<ID3D11ComputeShader> shader_;
    ComPtr<ID3D11Buffer> parameters_;
    ComPtr<ID3D11Buffer> output_;
    ComPtr<ID3D11UnorderedAccessView> outputView_;
    ComPtr<ID3D11UnorderedAccessView> scratchView_;
    ComPtr<ID3D11Buffer> readback_;
};

void selfTest(GpuWorker& worker) {
    // These fixed digests were generated independently with OpenSSL's Scrypt.
    constexpr Digest zeroHash{0x161d0876, 0xf3b93b10, 0x48cda1bd, 0xeaa7332e,
        0xe210f713, 0x1b42013c, 0xb43913a6, 0x553a4b69};
    WorkParameters zero{};
    zero.target = {0x694b3a55, 0xa61339b4, 0x3c01421b, 0x13f710e2,
        0x2e33a7ea, 0xbda1cd48, 0x103bb9f3, 0x76081d16};
    zero.count = 1;
    const auto exact = worker.dispatch(zero);
    if (exact.digest != zeroHash || exact.winnerOffset != 0) {
        throw std::runtime_error("The Scrypt exact-target self-test failed.");
    }

    --zero.target.back();
    zero.digestLane = NoWinner;
    if (worker.dispatch(zero).winnerOffset != NoWinner) {
        throw std::runtime_error("The Scrypt below-target self-test failed.");
    }

    constexpr Digest carryHash{0x4778a8ce, 0xeea3b111, 0x05aaa864, 0xcc6843be,
        0xa6cbf2b5, 0x620b07aa, 0x3ff3983a, 0x4e20d9cf};
    WorkParameters carry{};
    for (std::uint32_t i = 0; i < 19; ++i) {
        const auto n = i * 4;
        carry.header[i] = (n << 24) | ((n + 1) << 16) | ((n + 2) << 8) | (n + 3);
    }
    carry.header.back() = _byteswap_ulong(65535);
    carry.count = 2;
    carry.digestLane = 1;
    if (worker.dispatch(carry).digest != carryHash) {
        throw std::runtime_error("The Scrypt patterned-header and nonce-carry self-test failed.");
    }
}

bool isLowercaseHex(std::string_view value) {
    return value.find_first_not_of(HexDigits) == std::string_view::npos;
}

template<std::size_t Words>
bool parseHexWords(std::string_view value, std::array<std::uint32_t, Words>& words) {
    if (value.size() != Words * 8 || !isLowercaseHex(value)) return false;
    for (auto& word : words) {
        const auto end = value.data() + 8;
        const auto parsed = std::from_chars(value.data(), end, word, 16);
        if (parsed.ec != std::errc{} || parsed.ptr != end) return false;
        value.remove_prefix(8);
    }
    return true;
}

bool parseDecimal(std::string_view value, std::uint32_t& parsed) {
    if (value.empty()) return false;
    const auto end = value.data() + value.size();
    const auto result = std::from_chars(value.data(), end, parsed);
    return result.ec == std::errc{} && result.ptr == end;
}

struct Request {
    WorkParameters parameters;
    std::uint32_t start;
};

Request parseRequest(std::string_view line, std::uint32_t batch) {
    std::istringstream input{std::string(line)};
    std::string command, header, target, start, count, trailing;
    if (!(input >> command >> header >> target >> start >> count) || command != "SEARCH" || (input >> trailing)) {
        throw std::runtime_error("Expected SEARCH followed by the header, target, start nonce and count.");
    }
    Request request{};
    auto& parameters = request.parameters;
    if (!parseHexWords(header, parameters.header)) {
        throw std::runtime_error("SEARCH needs an 80-byte lowercase hexadecimal header.");
    }
    if (!parseHexWords(target, parameters.target) || parameters.target == Digest{}) {
        throw std::runtime_error("SEARCH needs a nonzero 32-byte lowercase hexadecimal target.");
    }
    if (!parseDecimal(start, request.start) || !parseDecimal(count, parameters.count) ||
        parameters.count == 0 || parameters.count > batch ||
        static_cast<std::uint64_t>(request.start) + parameters.count > NonceSpace) {
        throw std::runtime_error("SEARCH needs a nonwrapping uint32 nonce range within the selected batch size.");
    }
    parameters.header.back() = _byteswap_ulong(request.start);
    parameters.digestLane = NoWinner;
    return request;
}

void runWorker(std::string_view id, std::uint32_t batch) {
    const auto adapters = hardwareAdapters();
    const auto selected = std::find_if(adapters.begin(), adapters.end(),
        [id](const Adapter& adapter) { return adapter.id == id; });
    if (selected == adapters.end()) throw std::runtime_error("The selected hardware adapter is unavailable.");
    GpuWorker worker(selected->handle.Get(), batch);
    selfTest(worker);
    std::cout << "READY" << std::endl;
    if (!std::cout) throw std::runtime_error("Could not write the GPU worker startup response.");

    std::array<char, 256> line{};
    while (std::cin.getline(line.data(), static_cast<std::streamsize>(line.size()))) {
        // getline counts the newline when it consumed one.
        const auto size = static_cast<std::size_t>(std::cin.gcount() - (std::cin.eof() ? 0 : 1));
        const auto request = parseRequest(std::string_view(line.data(), size), batch);
        const auto result = worker.dispatch(request.parameters);
        std::cout << "RESULT " << result.completed << ' ';
        if (result.winnerOffset == NoWinner) std::cout << '-';
        else std::cout << request.start + result.winnerOffset;
        std::cout << std::endl;
        if (!std::cout) throw std::runtime_error("Could not write the GPU worker result.");
    }
    if (!std::cin.eof() || std::cin.bad()) {
        throw std::runtime_error("Could not read a complete SEARCH request within the line length limit.");
    }
}

} // namespace

int main(int argc, char* argv[]) {
    try {
        if (argc == 2 && std::string_view(argv[1]) == "--list") {
            listAdapters();
            return std::cout ? 0 : 1;
        }
        if (argc == 4 && std::string_view(argv[1]) == "--worker") {
            const std::string_view id(argv[2]);
            std::uint32_t batch = 0;
            if (id.size() != 16 || !isLowercaseHex(id)) throw std::runtime_error("Invalid graphics adapter ID.");
            if (!parseDecimal(argv[3], batch) ||
                std::find(ValidBatches.begin(), ValidBatches.end(), batch) == ValidBatches.end()) {
                throw std::runtime_error("Batch size must be 128, 256, 512, 1024 or 2048.");
            }
            runWorker(id, batch);
            return 0;
        }
        throw std::runtime_error("Use --list or --worker <adapter-id> <batch-size>.");
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}

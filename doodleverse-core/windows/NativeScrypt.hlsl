// SPDX-License-Identifier: GPL-3.0-only
// Scrypt N=1024, r=1, p=1, derived from keeper/public/dvc-scrypt-miner.mjs.
cbuffer WorkParameters : register(b0) {
    uint4 headerWords[5];
    uint4 targetWords[2];
    uint count;
    uint digestLane;
    // The host supplies 1024. A dynamic bound prevents FXC expanding the ROMix loops.
    uint romixIterations;
};

RWByteAddressBuffer result : register(u0);
RWByteAddressBuffer scratch : register(u1);

static const uint GroupSize = 64u;
static const uint RomixRows = 1024u;
static const uint ScratchRowBytes = GroupSize * 128u;

static const uint ShaConstants[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

struct Digest {
    uint words[8];
};

struct HmacStates {
    Digest inner;
    Digest outer;
};

static const Digest ShaInitial = {
    { 0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
      0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u }
};

uint rotateRight(uint x, uint n) { return (x >> n) | (x << (32u - n)); }

uint swapBytes(uint x) {
    return (x >> 24u) | ((x >> 8u) & 0x0000ff00u) |
        ((x << 8u) & 0x00ff0000u) | (x << 24u);
}

uint4 swapBytes(uint4 x) {
    return (x >> 24u) | ((x >> 8u) & 0x0000ff00u) |
        ((x << 8u) & 0x00ff0000u) | (x << 24u);
}

Digest compress(Digest state, uint message[16]) {
    uint schedule[16];
    [unroll]
    for (uint i = 0; i < 16u; ++i) schedule[i] = message[i];

    uint a = state.words[0], b = state.words[1], c = state.words[2], d = state.words[3];
    uint e = state.words[4], f = state.words[5], g = state.words[6], h = state.words[7];
    [loop]
    for (uint round = 0; round < 64u; ++round) {
        uint index = round & 15u;
        uint word = schedule[index];
        if (round >= 16u) {
            uint x = schedule[(index + 1u) & 15u];
            uint y = schedule[(index + 14u) & 15u];
            word += (rotateRight(x, 7u) ^ rotateRight(x, 18u) ^ (x >> 3u)) +
                schedule[(index + 9u) & 15u] + (rotateRight(y, 17u) ^ rotateRight(y, 19u) ^ (y >> 10u));
            schedule[index] = word;
        }
        uint t1 = h + (rotateRight(e, 6u) ^ rotateRight(e, 11u) ^ rotateRight(e, 25u)) +
            ((e & f) ^ (~e & g)) + ShaConstants[round] + word;
        uint t2 = (rotateRight(a, 2u) ^ rotateRight(a, 13u) ^ rotateRight(a, 22u)) +
            ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    state.words[0] += a; state.words[1] += b; state.words[2] += c; state.words[3] += d;
    state.words[4] += e; state.words[5] += f; state.words[6] += g; state.words[7] += h;
    return state;
}

HmacStates hmacStates(uint header[20]) {
    uint first[16];
    uint tail[16] = (uint[16])0;
    [unroll]
    for (uint i = 0; i < 16u; ++i) first[i] = header[i];
    [unroll]
    for (uint word = 0; word < 4u; ++word) tail[word] = header[16u + word];
    tail[4] = 0x80000000u;
    tail[15] = 640u;
    // The 80-byte HMAC key is first reduced to its SHA-256 digest.
    Digest key = compress(compress(ShaInitial, first), tail);
    uint inner[16], outer[16];
    [unroll]
    for (uint padWord = 0; padWord < 16u; ++padWord) {
        inner[padWord] = 0x36363636u;
        outer[padWord] = 0x5c5c5c5cu;
    }
    [unroll]
    for (uint keyWord = 0; keyWord < 8u; ++keyWord) {
        inner[keyWord] ^= key.words[keyWord];
        outer[keyWord] ^= key.words[keyWord];
    }
    HmacStates states;
    states.inner = compress(ShaInitial, inner);
    states.outer = compress(ShaInitial, outer);
    return states;
}

Digest hmacFinish(Digest innerDigest, Digest outer) {
    uint tail[16] = (uint[16])0;
    [unroll]
    for (uint i = 0; i < 8u; ++i) tail[i] = innerDigest.words[i];
    tail[8] = 0x80000000u;
    tail[15] = 768u;
    return compress(outer, tail);
}

void initialPbkdf(uint header[20], HmacStates states, out uint4 output[8]) {
    uint first[16];
    uint tail[16] = (uint[16])0;
    [unroll]
    for (uint i = 0; i < 16u; ++i) first[i] = header[i];
    [unroll]
    for (uint word = 0; word < 4u; ++word) tail[word] = header[16u + word];
    Digest prefix = compress(states.inner, first);
    tail[5] = 0x80000000u;
    tail[15] = 1184u;
    [loop]
    for (uint block = 0; block < 4u; ++block) {
        tail[4] = block + 1u;
        Digest digest = hmacFinish(compress(prefix, tail), states.outer);
        output[block * 2u] = swapBytes(uint4(digest.words[0], digest.words[1], digest.words[2], digest.words[3]));
        output[block * 2u + 1u] = swapBytes(uint4(digest.words[4], digest.words[5], digest.words[6], digest.words[7]));
    }
}

uint4 rotateLeft(uint4 x, uint n) { return (x << n) | (x >> (32u - n)); }

void salsaQuarterRound(inout uint4 a, inout uint4 b, inout uint4 c, inout uint4 d) {
    b ^= rotateLeft(a + d, 7u);
    c ^= rotateLeft(b + a, 9u);
    d ^= rotateLeft(c + b, 13u);
    a ^= rotateLeft(d + c, 18u);
}

void salsa208(inout uint4 x0, inout uint4 x1, inout uint4 x2, inout uint4 x3) {
    // Each vector component carries one column, then one row after swizzling.
    uint4 a = uint4(x0.x, x1.y, x2.z, x3.w);
    uint4 b = uint4(x1.x, x2.y, x3.z, x0.w);
    uint4 c = uint4(x2.x, x3.y, x0.z, x1.w);
    uint4 d = uint4(x3.x, x0.y, x1.z, x2.w);
    [loop]
    for (uint round = 0; round < 4u; ++round) {
        salsaQuarterRound(a, b, c, d);
        uint4 rowB = d.yzwx;
        uint4 rowC = c.zwxy;
        uint4 rowD = b.wxyz;
        salsaQuarterRound(a, rowB, rowC, rowD);
        b = rowD.yzwx;
        c = rowC.zwxy;
        d = rowB.wxyz;
    }
    x0 += uint4(a.x, d.y, c.z, b.w);
    x1 += uint4(b.x, a.y, d.z, c.w);
    x2 += uint4(c.x, b.y, a.z, d.w);
    x3 += uint4(d.x, c.y, b.z, a.w);
}

void blockMix(inout uint4 x[8]) {
    [unroll]
    for (uint i = 0; i < 4u; ++i) x[i] ^= x[4u + i];
    salsa208(x[0], x[1], x[2], x[3]);
    [unroll]
    for (uint j = 0; j < 4u; ++j) x[4u + j] ^= x[j];
    salsa208(x[4], x[5], x[6], x[7]);
}

Digest finalPbkdf(uint4 mixed[8], HmacStates states) {
    uint first[16], second[16];
    uint tail[16] = (uint[16])0;
    [unroll]
    for (uint i = 0; i < 16u; ++i) {
        first[i] = swapBytes(mixed[i / 4u][i % 4u]);
        second[i] = swapBytes(mixed[4u + i / 4u][i % 4u]);
    }
    tail[0] = 1u;
    tail[1] = 0x80000000u;
    tail[15] = 1568u;
    return hmacFinish(compress(compress(compress(states.inner, first), second), tail), states.outer);
}

Digest workHash(uint lane) {
    uint header[20];
    [unroll]
    for (uint i = 0; i < 20u; ++i) header[i] = headerWords[i / 4u][i % 4u];
    header[19] = swapBytes(swapBytes(header[19]) + lane);
    HmacStates states = hmacStates(header);
    uint4 x[8];
    initialPbkdf(header, states, x);

    // Each lane owns 128 KiB. Neighboring lanes store adjacent 16-byte vectors.
    uint base = (lane / GroupSize) * (RomixRows * ScratchRowBytes) + (lane % GroupSize) * 16u;
    [loop]
    for (uint row = 0; row < romixIterations; ++row) {
        [unroll]
        for (uint part = 0; part < 8u; ++part) {
            uint address = base + row * ScratchRowBytes + part * (GroupSize * 16u);
            scratch.Store4(address, x[part]);
        }
        blockMix(x);
    }
    DeviceMemoryBarrier();
    [loop]
    for (uint iteration = 0; iteration < romixIterations; ++iteration) {
        uint row = x[4].x & (RomixRows - 1u);
        [unroll]
        for (uint part = 0; part < 8u; ++part) {
            uint address = base + row * ScratchRowBytes + part * (GroupSize * 16u);
            x[part] ^= scratch.Load4(address);
        }
        blockMix(x);
    }
    return finalPbkdf(x, states);
}

bool meetsTarget(Digest digest) {
    // The digest is a raw little-endian uint256 and the target is numeric big-endian.
    [unroll]
    for (uint i = 0; i < 8u; ++i) {
        uint limb = swapBytes(digest.words[7u - i]);
        uint limit = targetWords[i / 4u][i % 4u];
        if (limb != limit) return limb < limit;
    }
    return true;
}

[numthreads(GroupSize, 1, 1)]
void search(uint3 thread : SV_DispatchThreadID) {
    uint lane = thread.x;
    if (lane >= count) return;
    Digest digest = workHash(lane);
    uint original;
    if (meetsTarget(digest)) result.InterlockedMin(0u, lane, original);
    if (lane == digestLane) {
        [unroll]
        for (uint i = 0; i < 8u; ++i) result.Store(8u + i * 4u, digest.words[i]);
    }
    result.InterlockedAdd(4u, 1u, original);
}

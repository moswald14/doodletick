// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Numerics;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Xml;

namespace DoodleverseMiner
{
    internal sealed class Network
    {
        internal readonly string Id;
        internal readonly string Label;
        internal readonly string Genesis;
        internal readonly byte WalletPrefix;
        internal readonly byte ScriptPrefix;

        private Network(string id, string label, string genesis, byte walletPrefix, byte scriptPrefix)
        {
            Id = id;
            Label = label;
            Genesis = genesis;
            WalletPrefix = walletPrefix;
            ScriptPrefix = scriptPrefix;
        }

        internal static readonly Network[] All = {
            new Network("main", "Main network (DVC)", "0307d627595365a02cbcfd7c2614be41b1f38989ac550f5499343226f1d2d9bb", 31, 50),
            new Network("test", "Shared test network", "99e61f98fedac138dfb311d88779023b60aa9601f87d1c35d94e9a837f75ce05", 65, 127),
            new Network("regtest", "Local test network", "e410039c6dc7111cf8b680962a2fc7fdafec5878f96dce4e79043d754417a44e", 112, 123)
        };

        internal static Network Find(string id)
        {
            return Array.Find(All, item => item.Id == id);
        }

        public override string ToString() { return Label; }
    }

    internal sealed class PayoutAddress
    {
        private const int MaxBackupBytes = 4096;
        private const string Base58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
        private const string EncryptedFormat = "doodleverse-scrypt-wallet-v1";
        private const string PublicFormat = "doodleverse-mining-address-v1";

        internal readonly string Address;
        internal readonly Network Network;

        private PayoutAddress(string address, Network network)
        {
            Address = address;
            Network = network;
        }

        internal static PayoutAddress FromAddress(string address, Network network)
        {
            Validate(address, network);
            return new PayoutAddress(address, network);
        }

        internal void Export(string path)
        {
            // The network ID and address have both passed their native validation.
            byte[] json = Encoding.UTF8.GetBytes("{\"format\":\"" + PublicFormat + "\",\"network\":\"" +
                Network.Id + "\",\"address\":\"" + Address + "\"}\n");
            AtomicWalletFile.Write(path, output => output.Write(json, 0, json.Length));
        }

        internal static PayoutAddress FromFile(string path)
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                return ReadBackup(file);
        }

        internal static PayoutAddress ReadBackup(Stream file)
        {
            var bytes = new byte[MaxBackupBytes + 1];
            try
            {
                int length = 0;
                while (length < bytes.Length)
                {
                    int read = file.Read(bytes, length, bytes.Length - length);
                    if (read == 0) break;
                    length += read;
                }
                if (length > MaxBackupBytes) throw new InvalidDataException("Choose a wallet backup of 4 KB or less.");

                int offset = length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf ? 3 : 0;
                RequireSingleObject(bytes, offset, length);
                var limits = new XmlDictionaryReaderQuotas { MaxDepth = 12, MaxNameTableCharCount = MaxBackupBytes,
                    MaxStringContentLength = MaxBackupBytes, MaxArrayLength = 16, MaxBytesPerRead = MaxBackupBytes };
                using (var json = JsonReaderWriterFactory.CreateJsonReader(bytes, offset, length - offset,
                    new UTF8Encoding(false, true), limits, null))
                    return ReadPublicMetadata(json);
            }
            catch (XmlException) { throw InvalidBackup(); }
            catch (SerializationException) { throw InvalidBackup(); }
            catch (DecoderFallbackException) { throw InvalidBackup(); }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }

        private static InvalidDataException InvalidBackup()
        {
            return new InvalidDataException("Choose a Doodleverse encrypted wallet backup or a public DVC mining address file.");
        }

        private static bool JsonWhitespace(byte value)
        {
            return value == ' ' || value == '\t' || value == '\r' || value == '\n';
        }

        private static void RequireSingleObject(byte[] bytes, int start, int length)
        {
            // The framework JSON reader stops at the root object even if
            // another object follows. Check the tail without decoding values.
            while (start < length && JsonWhitespace(bytes[start])) start++;
            if (start == length || bytes[start] != '{') throw InvalidBackup();
            bool quoted = false;
            int depth = 0;
            for (int index = start; index < length; index++)
            {
                byte value = bytes[index];
                if (quoted)
                {
                    if (value == '\\') index++;
                    else if (value == '"') quoted = false;
                }
                else if (value == '"') quoted = true;
                else if (value == '{') depth++;
                else if (value == '}' && --depth == 0)
                {
                    while (++index < length)
                        if (!JsonWhitespace(bytes[index])) throw InvalidBackup();
                    return;
                }
            }
            throw InvalidBackup();
        }

        private static PayoutAddress ReadPublicMetadata(XmlDictionaryReader json)
        {
            if (json.MoveToContent() != XmlNodeType.Element || json.LocalName != "root" || json.GetAttribute("type") != "object")
                throw InvalidBackup();

            var seen = new HashSet<string>(StringComparer.Ordinal);
            string format = null, networkId = null, address = null, genesis = null, publicKey = null;
            json.ReadStartElement();
            while (json.MoveToContent() == XmlNodeType.Element)
            {
                string field = json.LocalName;
                if (json.NamespaceURI.Length != 0 || !seen.Add(field)) throw InvalidBackup();
                string type = json.GetAttribute("type");
                switch (field)
                {
                    case "format": format = ReadString(json, type); break;
                    case "network": networkId = ReadString(json, type); break;
                    case "address": address = ReadString(json, type); break;
                    case "genesis": genesis = ReadString(json, type); break;
                    case "version":
                        if (type != "number" || json.ReadElementContentAsString() != "1") throw InvalidBackup();
                        break;
                    case "publicKey": publicKey = ReadString(json, type); break;
                    case "kdf":
                    case "cipher":
                        if (type != "object") throw InvalidBackup();
                        json.Skip();
                        break;
                    default: throw InvalidBackup();
                }
            }
            json.ReadEndElement();
            if (json.MoveToContent() != XmlNodeType.None) throw InvalidBackup();

            Network network = Network.Find(networkId);
            if (network == null) throw InvalidBackup();
            bool encrypted = format == EncryptedFormat;
            if (encrypted)
            {
                if (seen.Count != 8 || genesis != network.Genesis) throw InvalidBackup();
            }
            else if (format != PublicFormat || seen.Contains("genesis") || seen.Contains("publicKey") ||
                seen.Contains("kdf") || seen.Contains("cipher")) throw InvalidBackup();

            byte[] decoded = DecodeAddress(address, network, encrypted);
            if (encrypted && !PublicKeyMatches(publicKey, decoded))
                throw new InvalidDataException("The backup's public key and receiving address do not match.");
            return new PayoutAddress(address, network);
        }

        private static string ReadString(XmlDictionaryReader json, string type)
        {
            if (type != "string") throw InvalidBackup();
            return json.ReadElementContentAsString();
        }

        private static bool PublicKeyMatches(string publicKey, byte[] address)
        {
            if (publicKey == null || publicKey.Length != 66 ||
                !(publicKey.StartsWith("02", StringComparison.Ordinal) || publicKey.StartsWith("03", StringComparison.Ordinal))) return false;
            const string hex = "0123456789abcdef";
            var key = new byte[33];
            for (int index = 0; index < key.Length; index++)
            {
                int high = hex.IndexOf(publicKey[index * 2]), low = hex.IndexOf(publicKey[index * 2 + 1]);
                if (high < 0 || low < 0) return false;
                key[index] = (byte)(high * 16 + low);
            }
            using (var sha = SHA256.Create())
            using (var ripe = RIPEMD160.Create())
            {
                byte[] hash = ripe.ComputeHash(sha.ComputeHash(key));
                for (int index = 0; index < hash.Length; index++)
                    if (hash[index] != address[index + 1]) return false;
            }
            return true;
        }

        internal static void Validate(string address, Network network)
        {
            DecodeAddress(address, network, false);
        }

        private static byte[] DecodeAddress(string address, Network network, bool walletOnly)
        {
            if (network == null || address == null || address.Length < 26 || address.Length > 35)
                throw new InvalidDataException("Enter a public DVC receiving address.");

            BigInteger value = BigInteger.Zero;
            foreach (char character in address)
            {
                int digit = Base58.IndexOf(character);
                if (digit < 0) throw new InvalidDataException("Enter a public DVC receiving address.");
                value = value * 58 + digit;
            }
            byte[] littleEndian = value.ToByteArray();
            // DVC's supported prefixes are below 128. A 25-byte address
            // therefore needs neither leading zeroes nor a sign-extension byte.
            if (address[0] == '1' || littleEndian.Length != 25)
                throw new InvalidDataException("Enter a public DVC receiving address.");
            Array.Reverse(littleEndian);
            if (littleEndian[0] != network.WalletPrefix && (walletOnly || littleEndian[0] != network.ScriptPrefix))
                throw new InvalidDataException("This receiving address belongs to a different network or wallet type.");

            using (var sha = SHA256.Create())
            {
                byte[] check = sha.ComputeHash(sha.ComputeHash(littleEndian, 0, 21));
                for (int index = 0; index < 4; index++)
                    if (check[index] != littleEndian[21 + index])
                        throw new InvalidDataException("The receiving address checksum is invalid. Copy the address again.");
            }
            return littleEndian;
        }
    }

    internal enum MiningEngine { Gpu, Hybrid, Cpu }

    internal sealed class LanStratumSettings
    {
        internal const string PasswordVariable = "DVC_STRATUM_PASSWORD";
        internal readonly string Endpoint;
        internal readonly string Worker;
        internal readonly string Password;

        internal LanStratumSettings(string endpoint, string worker, string password)
        {
            ValidateDestination(endpoint, worker);
            if (!IsWorkerPassword(password))
                throw new InvalidDataException("Enter the dedicated 16–128 character pool password.");
            Endpoint = endpoint;
            Worker = worker;
            Password = password;
        }

        internal static bool IsWorkerPassword(string password)
        {
            return password != null && System.Text.RegularExpressions.Regex.IsMatch(password, @"\A[!-~]{16,128}\z");
        }

        internal static void ValidateDestination(string endpoint, string worker)
        {
            string[] destination = (endpoint ?? String.Empty).Split(':');
            string[] host = destination[0].Split('.');
            int port;
            if (destination.Length != 2 || host.Length != 4 ||
                !Int32.TryParse(destination[1], NumberStyles.None, CultureInfo.InvariantCulture, out port) ||
                port < 1 || port > 65535 || port.ToString(CultureInfo.InvariantCulture) != destination[1])
                throw new InvalidDataException("Enter a LAN DVC pool address in the form PRIVATE_IPV4:PORT.");
            var octets = new byte[host.Length];
            for (int index = 0; index < host.Length; index++)
            {
                if (!Byte.TryParse(host[index], NumberStyles.None, CultureInfo.InvariantCulture, out octets[index]) ||
                    octets[index].ToString(CultureInfo.InvariantCulture) != host[index])
                    throw new InvalidDataException("Enter a LAN DVC pool address in the form PRIVATE_IPV4:PORT.");
            }
            if (octets[0] != 10 && !(octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31) &&
                !(octets[0] == 192 && octets[1] == 168) && destination[0] != "127.0.0.1")
                throw new InvalidDataException("Use your LAN pool’s private IPv4 address.");
            if (String.IsNullOrEmpty(worker) || worker.Length > 64 ||
                !System.Text.RegularExpressions.Regex.IsMatch(worker, @"\A[A-Za-z0-9_.-]+\z"))
                throw new InvalidDataException("Enter the configured Stratum worker name.");
        }
    }

    internal static class MinerCommand
    {
        internal static readonly int[] Batches = { 128, 256, 512, 1024, 2048 };
        internal const int MaxCpuThreads = 8;
        internal const int MaxGpuCards = 32;

        internal static string KeeperUrl(int port)
        {
            if (port < 1 || port > 65535) throw new InvalidDataException("Choose a local Keeper port.");
            return "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
        }

        internal static ProcessStartInfo Create(string bundleDirectory, Network network, string address,
            int port, int batch, bool benchmark, bool once, MiningEngine engine = MiningEngine.Gpu, int cpuThreads = 1,
            IEnumerable<string> gpuCardIds = null, bool shareIntaglioEntropy = false, LanStratumSettings pool = null)
        {
            if (!Enum.IsDefined(typeof(MiningEngine), engine)) throw new InvalidDataException("Choose a mining engine.");
            if (engine != MiningEngine.Cpu && Array.IndexOf(Batches, batch) < 0)
                throw new InvalidDataException("Choose a GPU batch size.");
            if (engine != MiningEngine.Gpu && (cpuThreads < 1 || cpuThreads > MaxCpuThreads))
                throw new InvalidDataException("Choose between 1 and 8 CPU workers.");
            if (benchmark) pool = null;
            else PayoutAddress.Validate(address, network);
            string keeperUrl = benchmark || pool != null ? null : KeeperUrl(port);

            string directory = Path.GetFullPath(bundleDirectory);
            string runtime = Path.Combine(directory, "runtime", "deno.exe");
            string cliDirectory = Path.Combine(directory, "doodleverse-core", "windows");
            string script = Path.Combine(cliDirectory, "mine-scrypt-cli.mjs");
            if (!File.Exists(runtime) || !File.Exists(script))
                throw new InvalidDataException("Extract the full Windows miner ZIP and run this app from that folder.");

            var arguments = new List<string> { "run", "--unstable-webgpu", "--no-config", "--no-lock", "--no-prompt", "--cached-only" };
            if (!benchmark) arguments.Add(pool == null ? "--allow-net=127.0.0.1" : "--allow-net=127.0.0.1," + pool.Endpoint);
            if (pool != null) arguments.Add("--allow-env=" + LanStratumSettings.PasswordVariable);
            if (engine != MiningEngine.Gpu)
            {
                string worker = Path.Combine(cliDirectory, "scrypt-cpu-worker.mjs");
                if (!File.Exists(worker)) throw new InvalidDataException("Extract the complete miner ZIP to use CPU workers.");
                arguments.Add("\"--allow-read=" + worker + "\"");
            }
            var devices = new List<string>();
            if (engine != MiningEngine.Cpu && gpuCardIds != null)
            {
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (string id in gpuCardIds)
                {
                    if (!GpuDiscovery.IsCardId(id)) throw new InvalidDataException("Choose a valid GPU card in the picker.");
                    if (seen.Add(id)) devices.Add(id);
                }
            }
            if (devices.Count > 0)
            {
                if (devices.Count > MaxGpuCards) throw new InvalidDataException("Choose up to " + MaxGpuCards + " GPU cards.");
                if (!File.Exists(Path.Combine(directory, GpuDiscovery.HelperName)))
                    throw new InvalidDataException("Extract the complete miner package to use selected GPU cards.");
                // Deno resolves this path against the fixed working directory below.
                // The explicit relative path also keeps commas in the bundle path out of its allowlist.
                arguments.Add("--allow-run=./" + GpuDiscovery.HelperName);
            }
            // Script paths are fixed within the bundle. Other arguments are validated above.
            arguments.Add("\"" + script + "\"");
            arguments.Add("--stop-on-stdin");
            arguments.AddRange(new[] { "--engine", engine.ToString().ToLowerInvariant() });
            if (engine != MiningEngine.Cpu)
                arguments.AddRange(new[] { "--batch", batch.ToString(CultureInfo.InvariantCulture) });
            if (devices.Count > 0)
                arguments.AddRange(new[] { "--gpu-devices", String.Join(",", devices) });
            if (engine != MiningEngine.Gpu)
                arguments.AddRange(new[] { "--cpu-threads", cpuThreads.ToString(CultureInfo.InvariantCulture) });
            if (benchmark) arguments.Add("--benchmark");
            else
            {
                arguments.AddRange(new[] { "--status-lines", "--network", network.Id, "--address", address });
                if (pool == null) arguments.AddRange(new[] { "--keeper", keeperUrl });
                else arguments.AddRange(new[] { "--stratum", pool.Endpoint, "--worker", pool.Worker });
                if (once) arguments.Add("--once");
                if (shareIntaglioEntropy) arguments.Add("--intaglio-entropy");
            }

            var start = new ProcessStartInfo(runtime, String.Join(" ", arguments)) {
                WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            start.EnvironmentVariables["NO_PROXY"] = "127.0.0.1";
            start.EnvironmentVariables["DENO_NO_UPDATE_CHECK"] = "1";
            start.EnvironmentVariables["NO_COLOR"] = "1";
            if (pool == null) start.EnvironmentVariables.Remove(LanStratumSettings.PasswordVariable);
            else start.EnvironmentVariables[LanStratumSettings.PasswordVariable] = pool.Password;
            if (engine != MiningEngine.Cpu)
            {
                if (String.IsNullOrEmpty(start.EnvironmentVariables["DENO_WEBGPU_BACKEND"]))
                    start.EnvironmentVariables["DENO_WEBGPU_BACKEND"] = "dx12";
                string compilerDirectory = Path.Combine(Environment.SystemDirectory, "Microsoft-Edge-WebView");
                if (String.Equals(start.EnvironmentVariables["DENO_WEBGPU_BACKEND"], "dx12", StringComparison.OrdinalIgnoreCase) &&
                    String.IsNullOrEmpty(start.EnvironmentVariables["DENO_WEBGPU_DX12_COMPILER"]) &&
                    File.Exists(Path.Combine(compilerDirectory, "dxcompiler.dll")) && File.Exists(Path.Combine(compilerDirectory, "dxil.dll")))
                {
                    start.EnvironmentVariables["DENO_WEBGPU_DX12_COMPILER"] = "dxc";
                    start.EnvironmentVariables["PATH"] = compilerDirectory + Path.PathSeparator + start.EnvironmentVariables["PATH"];
                }
            }
            return start;
        }
    }
}

// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;

namespace DoodleverseMiner
{
    internal sealed class KeeperStartupResult
    {
        internal readonly bool Ready;
        internal readonly bool Started;
        internal readonly string Message;

        internal KeeperStartupResult(bool ready, bool started, string message)
        {
            Ready = ready;
            Started = started;
            Message = message;
        }
    }

    internal sealed class DesktopKeeperStartup
    {
        internal const int DefaultPort = 4329;
        private const int MaxPreferenceBytes = 4096;
        private const int MaxStatusBytes = 4096;
        private const int MaxSettingsBytes = 8192;
        private const int MaxManifestBytes = 2 * 1024 * 1024;
        private const string InvalidBundle = "Choose a complete Doodleverse Windows Keeper folder.";
        private const string InvalidPreference = "Choose the Keeper folder again. The saved location could not be read.";
        private const string OccupiedPort = "The local port is unavailable or did not return a matching Doodleverse Keeper status.";
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private static readonly HttpClient StatusClient = new HttpClient(new HttpClientHandler {
            UseProxy = false, AllowAutoRedirect = false, UseCookies = false
        }) { Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = MaxStatusBytes };
        private static readonly string[] BundleProgramFiles = {
            "runtime/node.exe", "launcher.mjs", "app/core-process.mjs", "app/core-source/chain-manifest.json",
            "core/bin/pepecoind.exe", "keeper/server.mjs"
        };

        private enum KeeperStatus { NoResponse, Busy, Unexpected, WrongNetwork, Ready, Syncing }

        private readonly int launchPort;
        private readonly TimeSpan startupTimeout;
        private readonly Func<ProcessStartInfo, Process> launch;
        private readonly SemaphoreSlim checking = new SemaphoreSlim(1, 1);
        private Process pendingLauncher;

        internal DesktopKeeperStartup() : this(DefaultPort, TimeSpan.FromSeconds(90), Process.Start) { }

        // Tests can exercise the real loopback check and process arguments on a disposable port.
        internal DesktopKeeperStartup(int launchPort, TimeSpan startupTimeout, Func<ProcessStartInfo, Process> launch)
        {
            this.launchPort = launchPort;
            this.startupTimeout = startupTimeout;
            this.launch = launch;
        }

        private static string PreferencePath()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local)) throw new IOException("Windows user data folder unavailable.");
            return Path.Combine(local, "Doodleverse", "DesktopMiner", "keeper-folder.txt");
        }

        internal static string ReadBundleFolder() { return ReadBundleFolder(PreferencePath()); }

        internal static string ReadBundleFolder(string preferencePath)
        {
            try
            {
                byte[] bytes = ReadBounded(preferencePath, MaxPreferenceBytes, InvalidPreference);
                int offset = bytes.Length >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf ? 3 : 0;
                string folder = Utf8.GetString(bytes, offset, bytes.Length - offset).TrimEnd('\r', '\n');
                return folder.Length == 0 ? null : NormalizeFolder(folder, InvalidPreference);
            }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
            catch (DecoderFallbackException) { throw new InvalidDataException(InvalidPreference); }
        }

        internal static string SaveBundleFolder(string folder) { return SaveBundleFolder(PreferencePath(), folder); }

        internal static string SaveBundleFolder(string preferencePath, string folder)
        {
            if (!String.IsNullOrEmpty(folder))
            {
                folder = NormalizeFolder(folder, InvalidBundle);
                ReadBundle(folder, null, verifyHashes: false, cancellation: CancellationToken.None);
            }
            else folder = null;

            Directory.CreateDirectory(Path.GetDirectoryName(preferencePath));
            byte[] bytes = Utf8.GetBytes(folder == null ? String.Empty : folder + "\n");
            AtomicWalletFile.Write(preferencePath, output => output.Write(bytes, 0, bytes.Length), replace: true);
            return folder;
        }

        internal async Task<KeeperStartupResult> EnsureReadyAsync(Network network, int port, string bundleFolder,
            IProgress<string> progress, CancellationToken cancellation)
        {
            const string starting = "Starting local Doodleverse Keeper…";
            await checking.WaitAsync(cancellation).ConfigureAwait(false);
            try
            {
                if (network == null || port < 1 || port > 65535)
                    return Failed("Choose a local Keeper port and DVC network.");
                cancellation.ThrowIfCancellationRequested();
                if (progress != null) progress.Report("Checking local Keeper…");

                KeeperStatus status = await ProbeAsync(network, port, cancellation).ConfigureAwait(false);
                if (IsReady(status))
                {
                    if (port == launchPort) ReleaseLauncher();
                    return Connected(status, false);
                }
                if (port == launchPort && LauncherRunning() && (status == KeeperStatus.NoResponse || status == KeeperStatus.Busy))
                {
                    if (progress != null) progress.Report(starting);
                    return await WaitForKeeperAsync(network, port, cancellation).ConfigureAwait(false);
                }
                if (status != KeeperStatus.NoResponse) return Failed(Describe(status));
                if (port != launchPort)
                    return Failed("Start Keeper on the selected port. Automatic start uses port " +
                        launchPort.ToString(CultureInfo.InvariantCulture) + ".");
                if (!PortIsFree(port)) return Failed(OccupiedPort);
                if (String.IsNullOrEmpty(bundleFolder))
                    return Failed("Choose your existing Doodleverse Keeper folder to start it automatically.");

                if (progress != null) progress.Report("Checking the selected Keeper folder…");
                ProcessStartInfo command;
                try
                {
                    command = await Task.Run(() => ReadBundle(NormalizeFolder(bundleFolder, InvalidBundle), network,
                        verifyHashes: true, cancellation: cancellation), cancellation).ConfigureAwait(false);
                }
                catch (InvalidDataException error) { return Failed(error.Message); }
                catch (IOException) { return Failed(InvalidBundle); }
                catch (UnauthorizedAccessException) { return Failed("Windows could not read the selected Keeper folder."); }

                // A manual launcher could have started while we were checking the bundle.
                if (!PortIsFree(port))
                {
                    status = await ProbeAsync(network, port, cancellation).ConfigureAwait(false);
                    return IsReady(status) ? Connected(status, false) : Failed(Describe(status));
                }
                cancellation.ThrowIfCancellationRequested();
                if (progress != null) progress.Report(starting);
                try { pendingLauncher = launch(command); }
                catch (Win32Exception) { return Failed("Windows could not start the selected Doodleverse Keeper."); }
                catch (InvalidOperationException) { return Failed("Windows could not start the selected Doodleverse Keeper."); }
                if (pendingLauncher == null) return Failed("Windows could not start the selected Doodleverse Keeper.");
                return await WaitForKeeperAsync(network, port, cancellation).ConfigureAwait(false);
            }
            finally { checking.Release(); }
        }

        private async Task<KeeperStartupResult> WaitForKeeperAsync(Network network, int port, CancellationToken cancellation)
        {
            using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation))
            {
                deadline.CancelAfter(startupTimeout);
                try
                {
                    for (;;)
                    {
                        KeeperStatus status = await ProbeAsync(network, port, deadline.Token).ConfigureAwait(false);
                        if (IsReady(status))
                        {
                            ReleaseLauncher();
                            return Connected(status, true);
                        }
                        if (status == KeeperStatus.WrongNetwork || status == KeeperStatus.Unexpected)
                            return Failed(Describe(status), true);
                        if (!LauncherRunning())
                            return Failed("Keeper stopped during startup. Open Start-Doodleverse.cmd in the selected folder to see the error.", true);
                        await Task.Delay(1000, deadline.Token).ConfigureAwait(false);
                    }
                }
                catch (OperationCanceledException)
                {
                    cancellation.ThrowIfCancellationRequested();
                    return Failed("Keeper is still starting. Try the connection again in a moment.", true);
                }
            }
        }

        private bool LauncherRunning()
        {
            if (pendingLauncher == null) return false;
            if (!pendingLauncher.HasExited) return true;
            ReleaseLauncher();
            return false;
        }

        private void ReleaseLauncher()
        {
            if (pendingLauncher != null) pendingLauncher.Dispose();
            pendingLauncher = null;
        }

        private static KeeperStartupResult Failed(string message, bool started = false)
        {
            return new KeeperStartupResult(false, started, message);
        }

        private static bool IsReady(KeeperStatus status)
        {
            return status == KeeperStatus.Ready || status == KeeperStatus.Syncing;
        }

        private static KeeperStartupResult Connected(KeeperStatus status, bool started)
        {
            return new KeeperStartupResult(true, started, status == KeeperStatus.Syncing ?
                "Local Keeper connected. The DVC node is syncing." : "Local Keeper connected.");
        }

        private static string Describe(KeeperStatus status)
        {
            if (status == KeeperStatus.WrongNetwork) return "The local Keeper uses a different DVC network.";
            if (status == KeeperStatus.Busy) return "The local port is in use. Wait for the DVC node and try the connection again.";
            return OccupiedPort;
        }

        private static bool PortIsFree(int port)
        {
            try
            {
                using (var check = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp))
                {
                    check.ExclusiveAddressUse = true;
                    check.Bind(new IPEndPoint(IPAddress.Loopback, port));
                }
                return true;
            }
            catch (SocketException) { return false; }
        }

        private static async Task<KeeperStatus> ProbeAsync(Network network, int port, CancellationToken cancellation)
        {
            const string invalid = "Keeper returned an invalid status.";
            try
            {
                using (var request = new HttpRequestMessage(HttpMethod.Get, MinerCommand.KeeperUrl(port) + "/scrypt/status"))
                {
                    request.Headers.ConnectionClose = true;
                    using (var response = await StatusClient.SendAsync(request, cancellation).ConfigureAwait(false))
                    {
                        if (response.StatusCode == HttpStatusCode.ServiceUnavailable || (int)response.StatusCode == 429)
                            return KeeperStatus.Busy;
                        if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentType == null ||
                            !String.Equals(response.Content.Headers.ContentType.MediaType, "application/json", StringComparison.OrdinalIgnoreCase))
                            return KeeperStatus.Unexpected;
                        byte[] data = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                        XmlElement body = ReadObject(data, MaxStatusBytes, invalid);
                        string connected = Text(body, "connected", "boolean", invalid);
                        string networkId = Text(body, "network", "string", invalid);
                        if (networkId != network.Id) return KeeperStatus.WrongNetwork;
                        if (connected == "false") return KeeperStatus.Busy;
                        string genesis = Text(body, "genesis", "string", invalid);
                        string mainnet = Text(body, "mainnetEnabled", "boolean", invalid);
                        if (genesis != network.Genesis || mainnet != (network.Id == "main" ? "true" : "false"))
                            return KeeperStatus.WrongNetwork;
                        XmlElement syncing = FindField(body, "syncing", invalid);
                        if (syncing != null && syncing.GetAttribute("type") != "boolean") return KeeperStatus.Unexpected;
                        return syncing != null && syncing.InnerText == "true" ? KeeperStatus.Syncing : KeeperStatus.Ready;
                    }
                }
            }
            catch (OperationCanceledException)
            {
                cancellation.ThrowIfCancellationRequested();
                return KeeperStatus.Busy;
            }
            // A transport failure can also mean a non-HTTP service is on the port.
            // The separate exclusive bind must succeed before we run the launcher.
            catch (HttpRequestException) { return KeeperStatus.NoResponse; }
            catch (InvalidDataException) { return KeeperStatus.Unexpected; }
        }

        private static string NormalizeFolder(string folder, string error)
        {
            if (String.IsNullOrEmpty(folder) || folder.Length < 3 || !Char.IsLetter(folder[0]) ||
                folder[1] != ':' || (folder[2] != '\\' && folder[2] != '/') ||
                folder.IndexOfAny(new[] { '*', '?', '<', '>', '"', '|', '\r', '\n' }) >= 0 || folder.IndexOf(':', 2) >= 0)
                throw new InvalidDataException(error);
            try
            {
                string full = Path.GetFullPath(folder);
                if (full == Path.GetPathRoot(full)) throw new InvalidDataException(error);
                return full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }
            catch (ArgumentException) { throw new InvalidDataException(error); }
            catch (NotSupportedException) { throw new InvalidDataException(error); }
            catch (PathTooLongException) { throw new InvalidDataException(error); }
        }

        private static ProcessStartInfo ReadBundle(string folder, Network expected, bool verifyHashes, CancellationToken cancellation)
        {
            if (new DriveInfo(Path.GetPathRoot(folder)).DriveType == DriveType.Network)
                throw new InvalidDataException("Choose a Keeper folder on a local drive.");
            for (string parent = folder; parent != null; parent = Path.GetDirectoryName(parent))
                RequirePath(parent, directory: true);

            string manifestPath = Path.Combine(folder, "bundle-manifest.json");
            string settingsPath = Path.Combine(folder, "miner-settings.json");
            RequirePath(manifestPath, directory: false);
            RequirePath(settingsPath, directory: false);
            XmlElement manifest = ReadObject(ReadBounded(manifestPath, MaxManifestBytes, InvalidBundle), MaxManifestBytes, InvalidBundle);
            if (Text(manifest, "schema", "number", InvalidBundle) != "1" ||
                Text(manifest, "product", "string", InvalidBundle) != "Doodleverse Windows GPU miner" ||
                Text(manifest, "platform", "string", InvalidBundle) != "win-x64")
                throw new InvalidDataException(InvalidBundle);
            XmlElement settings = ReadObject(ReadBounded(settingsPath, MaxSettingsBytes, InvalidBundle), MaxSettingsBytes, InvalidBundle);
            if (FindField(settings, "legacyKeeperDataDir", InvalidBundle) != null)
                throw new InvalidDataException("This Keeper folder also serves the legacy port. Start it with its existing launcher.");
            Network configured = Network.Find(Text(settings, "network", "string", InvalidBundle));
            RequireField(settings, "peers", "array", InvalidBundle);
            if (configured == null || (configured.Id == "main" && Text(manifest, "mainnetEnabled", "boolean", InvalidBundle) != "true"))
                throw new InvalidDataException("The selected Keeper folder has an unavailable DVC network.");
            if (expected != null && configured != expected)
                throw new InvalidDataException("The selected Keeper folder is configured for a different DVC network.");

            XmlElement hashes = RequireField(manifest, "filesSha256", "object", InvalidBundle);
            foreach (string relative in BundleProgramFiles)
            {
                cancellation.ThrowIfCancellationRequested();
                string path = Path.Combine(folder, relative.Replace('/', Path.DirectorySeparatorChar));
                for (string parent = Path.GetDirectoryName(path); parent != folder; parent = Path.GetDirectoryName(parent))
                    RequirePath(parent, directory: true);
                RequirePath(path, directory: false);
                string hash = Text(hashes, relative, "string", InvalidBundle);
                if (hash.Length != 64 || hash.Trim("0123456789abcdef".ToCharArray()).Length != 0)
                    throw new InvalidDataException(InvalidBundle);
                if (verifyHashes)
                {
                    using (var input = File.OpenRead(path))
                    using (var sha = SHA256.Create())
                    {
                        string actual = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
                        if (actual != hash) throw new InvalidDataException("A file in the selected Keeper folder changed. Choose a verified extraction.");
                    }
                }
            }
            string chainPath = Path.Combine(folder, "app", "core-source", "chain-manifest.json");
            XmlElement chain = ReadObject(ReadBounded(chainPath, MaxManifestBytes, InvalidBundle), MaxManifestBytes, InvalidBundle);
            XmlElement networks = RequireField(chain, "networks", "object", InvalidBundle);
            XmlElement selected = RequireField(networks, configured.Id, "object", InvalidBundle);
            if (Text(selected, "hash", "string", InvalidBundle) != configured.Genesis ||
                (configured.Id == "main" && Text(chain, "mainnet_ready", "boolean", InvalidBundle) != "true"))
                throw new InvalidDataException("The selected Keeper folder has an incompatible DVC chain.");

            var command = new ProcessStartInfo {
                FileName = Path.Combine(folder, "runtime", "node.exe"),
                Arguments = "\"" + Path.Combine(folder, "launcher.mjs") + "\" --headless",
                WorkingDirectory = folder,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            command.EnvironmentVariables.Remove("NODE_OPTIONS");
            command.EnvironmentVariables.Remove("NODE_PATH");
            return command;
        }

        private static void RequirePath(string path, bool directory)
        {
            FileAttributes attributes = File.GetAttributes(path);
            if ((attributes & FileAttributes.ReparsePoint) != 0 || ((attributes & FileAttributes.Directory) != 0) != directory)
                throw new InvalidDataException(InvalidBundle);
        }

        private static byte[] ReadBounded(string path, int max, string error)
        {
            using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                if (input.Length > max) throw new InvalidDataException(error);
                var data = new byte[input.Length];
                int offset = 0;
                while (offset < data.Length)
                {
                    int count = input.Read(data, offset, data.Length - offset);
                    if (count == 0) throw new InvalidDataException(error);
                    offset += count;
                }
                if (input.ReadByte() != -1) throw new InvalidDataException(error);
                return data;
            }
        }

        private static XmlElement ReadObject(byte[] data, int limit, string error)
        {
            // The framework JSON reader can stop after the first top-level value.
            if (!IsSingleObject(data)) throw new InvalidDataException(error);
            var document = new XmlDocument { XmlResolver = null };
            var quotas = new XmlDictionaryReaderQuotas {
                MaxDepth = 16, MaxNameTableCharCount = limit, MaxStringContentLength = limit,
                MaxArrayLength = 2048, MaxBytesPerRead = limit
            };
            try
            {
                using (var reader = JsonReaderWriterFactory.CreateJsonReader(data, 0, data.Length, Utf8, quotas, null))
                    document.Load(reader);
            }
            catch (XmlException) { throw new InvalidDataException(error); }
            catch (DecoderFallbackException) { throw new InvalidDataException(error); }
            return document.DocumentElement;
        }

        private static bool JsonWhitespace(byte value)
        {
            return value == ' ' || value == '\t' || value == '\r' || value == '\n';
        }

        private static bool IsSingleObject(byte[] data)
        {
            int offset = 0;
            while (offset < data.Length && JsonWhitespace(data[offset])) offset++;
            if (offset == data.Length || data[offset] != '{') return false;
            int depth = 0;
            bool quoted = false;
            for (; offset < data.Length; offset++)
            {
                byte value = data[offset];
                if (quoted)
                {
                    if (value == '\\') offset++;
                    else if (value == '"') quoted = false;
                }
                else if (value == '"') quoted = true;
                else if (value == '{') depth++;
                else if (value == '}' && --depth == 0)
                {
                    while (++offset < data.Length && JsonWhitespace(data[offset])) { }
                    return offset == data.Length;
                }
            }
            return false;
        }

        private static XmlElement FindField(XmlElement parent, string name, string error)
        {
            XmlElement found = null;
            foreach (XmlNode child in parent.ChildNodes)
            {
                var field = child as XmlElement;
                if (field == null) continue;
                // The framework maps JSON names such as "runtime/node.exe" to an XML attribute.
                string key = field.NamespaceURI == "item" ? field.GetAttribute("item") : field.LocalName;
                if (key != name) continue;
                if (found != null) throw new InvalidDataException(error);
                found = field;
            }
            return found;
        }

        private static XmlElement RequireField(XmlElement parent, string name, string type, string error)
        {
            XmlElement field = FindField(parent, name, error);
            if (field == null || field.GetAttribute("type") != type) throw new InvalidDataException(error);
            return field;
        }

        private static string Text(XmlElement parent, string name, string type, string error)
        {
            return RequireField(parent, name, type, error).InnerText;
        }
    }
}

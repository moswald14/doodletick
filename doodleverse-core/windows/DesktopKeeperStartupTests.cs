// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace DoodleverseMiner
{
    internal static class DesktopKeeperStartupTests
    {
        private sealed class StatusEndpoint : IDisposable
        {
            private readonly TcpListener listener;
            private readonly Task serving;
            private volatile bool disposed;
            private int requests;

            internal readonly int Port;
            internal int Requests { get { return Volatile.Read(ref requests); } }

            internal StatusEndpoint(int port, string body, int code = 200, string location = null)
            {
                listener = new TcpListener(IPAddress.Loopback, port) { ExclusiveAddressUse = true };
                listener.Start();
                Port = ((IPEndPoint)listener.LocalEndpoint).Port;
                byte[] payload = Encoding.UTF8.GetBytes(body);
                string headers = "HTTP/1.1 " + code.ToString(CultureInfo.InvariantCulture) + " Fixture\r\n" +
                    "Content-Type: application/json\r\nContent-Length: " + payload.Length.ToString(CultureInfo.InvariantCulture) +
                    "\r\nConnection: close\r\n" + (location == null ? String.Empty : "Location: " + location + "\r\n") + "\r\n";
                serving = Task.Run(() => {
                    while (!disposed)
                    {
                        TcpClient peer;
                        try { peer = listener.AcceptTcpClient(); }
                        catch (SocketException) { if (disposed) return; throw; }
                        catch (InvalidOperationException) { if (disposed) return; throw; }
                        using (peer)
                        using (NetworkStream stream = peer.GetStream())
                        using (var reader = new StreamReader(stream, Encoding.ASCII))
                        {
                            Interlocked.Increment(ref requests);
                            peer.ReceiveTimeout = 3000;
                            Require(reader.ReadLine() == "GET /scrypt/status HTTP/1.1", "The startup check should read only the Keeper status.");
                            string line;
                            bool sawLocalHost = false;
                            while (!String.IsNullOrEmpty(line = reader.ReadLine()))
                            {
                                sawLocalHost |= String.Equals(line, "Host: 127.0.0.1:" + Port.ToString(CultureInfo.InvariantCulture),
                                    StringComparison.OrdinalIgnoreCase);
                                Require(!line.StartsWith("Authorization:", StringComparison.OrdinalIgnoreCase) &&
                                    !line.StartsWith("Cookie:", StringComparison.OrdinalIgnoreCase),
                                    "The loopback status check must not send credentials.");
                            }
                            Require(sawLocalHost, "The status request must use the numeric loopback address.");
                            byte[] envelope = Encoding.ASCII.GetBytes(headers);
                            stream.Write(envelope, 0, envelope.Length);
                            stream.Write(payload, 0, payload.Length);
                        }
                    }
                });
            }

            public void Dispose()
            {
                disposed = true;
                listener.Stop();
                Require(serving.Wait(5000), "The disposable Keeper status listener did not stop.");
            }
        }

        private static readonly Network MainNetwork = Network.Find("main");

        private static void Require(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        private static int SparePort()
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            try { return ((IPEndPoint)listener.LocalEndpoint).Port; }
            finally { listener.Stop(); }
        }

        private static string Status(Network network, bool syncing = false)
        {
            return "{\"connected\":true,\"network\":\"" + network.Id + "\",\"genesis\":\"" + network.Genesis +
                "\",\"mainnetEnabled\":" + (network.Id == "main" ? "true" : "false") +
                ",\"syncing\":" + (syncing ? "true" : "false") + "}";
        }

        private static KeeperStartupResult Ensure(DesktopKeeperStartup startup, int port, string bundleFolder, Network network = null)
        {
            return startup.EnsureReadyAsync(network ?? MainNetwork, port, bundleFolder, null, CancellationToken.None).GetAwaiter().GetResult();
        }

        private static Process UnexpectedLaunch(ProcessStartInfo command)
        {
            throw new Exception("No program should start for this fixture.");
        }

        private static DesktopKeeperStartup OnFixturePort(int port, Func<ProcessStartInfo, Process> launch)
        {
            return new DesktopKeeperStartup(port, TimeSpan.FromSeconds(5), launch);
        }

        private static void CheckExistingAndOccupied(string bundleFolder)
        {
            string main = Status(MainNetwork);
            using (var local = new StatusEndpoint(0, main))
            {
                var result = Ensure(new DesktopKeeperStartup(), local.Port, null);
                Require(result.Ready && !result.Started && local.Requests == 1,
                    "A matching Keeper already listening on the selected port should be reused.");
            }
            using (var local = new StatusEndpoint(0, Status(MainNetwork, syncing: true)))
            {
                var result = Ensure(OnFixturePort(local.Port, UnexpectedLaunch), local.Port, bundleFolder);
                Require(result.Ready && !result.Started && result.Message.Contains("syncing"),
                    "A connected node reporting sync should be shown accordingly.");
            }
            foreach (string id in new[] { "test", "regtest" })
            {
                Network network = Network.Find(id);
                using (var local = new StatusEndpoint(0, Status(network)))
                {
                    var result = Ensure(OnFixturePort(local.Port, UnexpectedLaunch), local.Port, bundleFolder, network);
                    Require(result.Ready && !result.Started, "Test networks report mainnet disabled and remain supported.");
                }
            }
            string[] invalid = {
                Status(Network.Find("test")),
                main.Replace(MainNetwork.Genesis, Network.Find("test").Genesis),
                main.Replace("\"mainnetEnabled\":true", "\"mainnetEnabled\":false"),
                main.Replace("\"mainnetEnabled\":true", "\"mainnetEnabled\":\"true\""),
                main.Replace("\"connected\":true", "\"connected\":false"),
                main.Replace("\"connected\":true", "\"connected\":false,\"connected\":true"),
                main.Replace("\"genesis\":", "\"other\":"),
                main + "{}",
                "[]",
                main + new string(' ', 4096)
            };
            foreach (string payload in invalid)
            {
                using (var local = new StatusEndpoint(0, payload))
                {
                    var result = Ensure(OnFixturePort(local.Port, UnexpectedLaunch), local.Port, bundleFolder);
                    Require(!result.Ready && !result.Started, "An incompatible status must neither connect nor launch.");
                }
            }

            using (var unrelated = new StatusEndpoint(0, main))
            using (var local = new StatusEndpoint(0, main, 307, MinerCommand.KeeperUrl(unrelated.Port) + "/scrypt/status"))
            {
                var result = Ensure(OnFixturePort(local.Port, UnexpectedLaunch), local.Port, bundleFolder);
                Require(!result.Ready && unrelated.Requests == 0, "The status check must never follow a redirect.");
            }

            // A local service can occupy the port without speaking HTTP.
            var occupied = new TcpListener(IPAddress.Loopback, 0) { ExclusiveAddressUse = true };
            occupied.Start();
            try
            {
                int port = ((IPEndPoint)occupied.LocalEndpoint).Port;
                Task reject = Task.Run(() => {
                    using (TcpClient peer = occupied.AcceptTcpClient()) peer.Client.LingerState = new LingerOption(true, 0);
                });
                var result = Ensure(OnFixturePort(port, UnexpectedLaunch), port, bundleFolder);
                Require(!result.Ready && !result.Started && reject.Wait(5000),
                    "An occupied port without a valid HTTP response must not start Keeper.");
            }
            finally { occupied.Stop(); }
        }

        private static string FileHash(string path)
        {
            using (var sha = SHA256.Create())
            using (var file = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
        }

        private static void MakePackage(string folder)
        {
            string[] entries = {
                "runtime/node.exe", "launcher.mjs", "app/core-process.mjs", "app/core-source/chain-manifest.json",
                "core/bin/pepecoind.exe", "keeper/server.mjs"
            };
            var manifest = new StringBuilder("{\"schema\":1,\"product\":\"Doodleverse Windows GPU miner\",\"platform\":\"win-x64\"," +
                "\"release\":\"0.19.6b\",\"mainnetEnabled\":true,\"filesSha256\":{");
            foreach (string relative in entries)
            {
                string path = Path.Combine(folder, relative.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                string content = relative.EndsWith("chain-manifest.json", StringComparison.Ordinal) ?
                    "{\"mainnet_ready\":true,\"networks\":{\"main\":{\"hash\":\"" + MainNetwork.Genesis + "\"}}}" : "Fixture: " + relative;
                File.WriteAllText(path, content);
                if (relative != entries[0]) manifest.Append(',');
                manifest.Append('"').Append(relative).Append("\":\"").Append(FileHash(path)).Append('"');
            }
            manifest.Append("}}");
            File.WriteAllText(Path.Combine(folder, "bundle-manifest.json"), manifest.ToString());
            File.WriteAllText(Path.Combine(folder, "miner-settings.json"), "{\"network\":\"main\",\"peers\":[]}");
        }

        private static void CheckPreferencesAndBundle(string root, string folder)
        {
            string preference = Path.Combine(root, "saved", "keeper-folder.txt");
            Require(DesktopKeeperStartup.ReadBundleFolder(preference) == null, "A missing preference should be unset.");
            Require(DesktopKeeperStartup.SaveBundleFolder(preference, folder + "\\") == folder &&
                DesktopKeeperStartup.ReadBundleFolder(preference) == folder, "Save and reopen the selected bundle folder.");
            try
            {
                DesktopKeeperStartup.SaveBundleFolder(preference, @"\\192.0.2.1\test");
                throw new Exception("A remote bundle path was accepted.");
            }
            catch (InvalidDataException) { }
            Require(DesktopKeeperStartup.ReadBundleFolder(preference) == folder, "A rejected selection must preserve the saved folder.");

            int port = SparePort();
            var startup = OnFixturePort(port, UnexpectedLaunch);
            var missing = Ensure(startup, port, null);
            Require(!missing.Ready && missing.Message.Contains("folder"), "An unset folder should have a clear status.");
            var custom = Ensure(new DesktopKeeperStartup(), port, folder);
            Require(!custom.Ready && !custom.Started && custom.Message.Contains("4329"), "A custom port must never start Keeper.");
            var network = Ensure(startup, port, folder, Network.Find("test"));
            Require(!network.Ready && network.Message.Contains("different"), "The selected bundle must be configured for the selected network.");

            string settings = Path.Combine(folder, "miner-settings.json");
            string original = File.ReadAllText(settings);
            File.WriteAllText(settings, "{\"network\":\"main\",\"peers\":[],\"legacyKeeperDataDir\":null}");
            var legacy = Ensure(startup, port, folder);
            Require(!legacy.Ready && legacy.Message.Contains("legacy"), "Startup must never request the legacy port.");
            File.WriteAllText(settings, original);

            string launcher = Path.Combine(folder, "launcher.mjs");
            original = File.ReadAllText(launcher);
            File.AppendAllText(launcher, "changed");
            var changed = Ensure(startup, port, folder);
            Require(!changed.Ready && changed.Message.Contains("changed"), "Modified files must not be started.");
            File.WriteAllText(launcher, original);

            DesktopKeeperStartup.SaveBundleFolder(preference, null);
            Require(DesktopKeeperStartup.ReadBundleFolder(preference) == null, "The saved bundle choice should be clear.");
        }

        private static void CheckLaunchAndRetry(string folder)
        {
            int port = SparePort(), launches = 0;
            StatusEndpoint server = null;
            using (var enteredLaunch = new ManualResetEventSlim())
            using (var releaseLaunch = new ManualResetEventSlim())
            {
                try
                {
                    var startup = OnFixturePort(port, command => {
                        launches++;
                        Require(command.FileName == Path.Combine(folder, "runtime", "node.exe") &&
                            command.Arguments == "\"" + Path.Combine(folder, "launcher.mjs") + "\" --headless" &&
                            command.WorkingDirectory == folder && !command.UseShellExecute && command.CreateNoWindow &&
                            !command.RedirectStandardInput && !command.RedirectStandardOutput && !command.RedirectStandardError &&
                            !command.EnvironmentVariables.ContainsKey("NODE_OPTIONS"), "Launch only the selected runtime and headless entry point.");
                        enteredLaunch.Set();
                        Require(releaseLaunch.Wait(5000), "The test did not release the simulated launcher.");
                        server = new StatusEndpoint(port, Status(MainNetwork));
                        return Process.GetCurrentProcess();
                    });
                    var first = startup.EnsureReadyAsync(MainNetwork, port, folder, null, CancellationToken.None);
                    Require(enteredLaunch.Wait(6000), "The check did not reach the simulated launcher.");
                    var second = startup.EnsureReadyAsync(MainNetwork, port, folder, null, CancellationToken.None);
                    Require(!second.IsCompleted, "An overlapping check must wait for the in-flight check.");
                    releaseLaunch.Set();
                    var started = first.GetAwaiter().GetResult();
                    var reused = second.GetAwaiter().GetResult();
                    Require(started.Ready && started.Started && reused.Ready && !reused.Started && launches == 1,
                        "Both callers should get readiness from a single launch.");
                }
                finally { if (server != null) server.Dispose(); }
            }

            int closed = SparePort();
            var exits = OnFixturePort(closed, command => Process.Start(new ProcessStartInfo(
                Path.Combine(Environment.SystemDirectory, "cmd.exe"), "/d /c exit 17") { UseShellExecute = false, CreateNoWindow = true }));
            var failed = Ensure(exits, closed, folder);
            Require(!failed.Ready && failed.Started && failed.Message.Contains("stopped"),
                "A failed launcher should explain that Keeper exited before its status was available.");
        }

        private static void CheckCancellationAndTimeout(string folder)
        {
            int port = SparePort(), launches = 0;
            using (var cancellation = new CancellationTokenSource())
            using (var cancelWait = new CancellationTokenSource())
            using (var enteredLaunch = new ManualResetEventSlim())
            using (var releaseLaunch = new ManualResetEventSlim())
            {
                var startup = new DesktopKeeperStartup(port, TimeSpan.FromMilliseconds(250), command => {
                    launches++;
                    enteredLaunch.Set();
                    Require(releaseLaunch.Wait(5000), "The startup test did not release the simulated launcher.");
                    return Process.GetCurrentProcess();
                });
                Task<KeeperStartupResult> first = startup.EnsureReadyAsync(MainNetwork, port, folder, null, cancellation.Token);
                Require(enteredLaunch.Wait(5000), "The first Keeper start did not reach the launcher.");
                try
                {
                    var overlap = startup.EnsureReadyAsync(MainNetwork, port, folder, null, cancelWait.Token);
                    cancelWait.Cancel();
                    try { overlap.GetAwaiter().GetResult(); throw new Exception("Canceling the queued check was ignored."); }
                    catch (OperationCanceledException) { }
                    cancellation.Cancel();
                }
                finally { releaseLaunch.Set(); }

                try { first.GetAwaiter().GetResult(); throw new Exception("Cancellation was ignored."); }
                catch (OperationCanceledException) { }
                var retry = Ensure(startup, port, folder);
                Require(!retry.Ready && retry.Message.Contains("still starting") && launches == 1,
                    "A timed-out readiness wait should explain the state and never start a duplicate launcher.");
                using (var server = new StatusEndpoint(port, Status(MainNetwork)))
                    Require(Ensure(startup, port, folder).Ready && launches == 1, "A still-running Keeper can become ready later.");
            }
        }

        internal static void Run()
        {
            string temp = Path.GetFullPath(Path.GetTempPath());
            string root = Path.GetFullPath(Path.Combine(temp, "dvc-keeper-startup-" + Guid.NewGuid().ToString("N")));
            string folder = Path.Combine(root, "Keeper with spaces & local");
            try
            {
                MakePackage(folder);
                CheckExistingAndOccupied(folder);
                CheckPreferencesAndBundle(root, folder);
                CheckLaunchAndRetry(folder);
                CheckCancellationAndTimeout(folder);
                Console.WriteLine("Passed Keeper startup, endpoint identity, configuration, and cancellation checks.");
            }
            finally
            {
                if (Directory.Exists(root) && Path.GetDirectoryName(root).Equals(temp.TrimEnd(Path.DirectorySeparatorChar),
                    StringComparison.OrdinalIgnoreCase))
                    Directory.Delete(root, true);
            }
        }
    }
}

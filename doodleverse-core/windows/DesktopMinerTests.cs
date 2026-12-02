// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace DoodleverseMiner
{
    internal static class DesktopMinerTests
    {
        private const string MainAddress = "Df9y5X8YNfDvVkWfynSCrjrNdkRo5vRb3f";
        private const string TestAddress = "TLeUZDGLWnyiJVFcp3m3M1782uBsGWa8uf";
        private const string LocalAddress = "nFXpqKGstGktjrogxmR28tu6ccJCfGSTEk";
        private const string OtherLocalAddress = "n5TuyBQPof6rXykGcZtSbAeFSVVevPD55E";
        private const string FirstGpu = "00000000a012bc34";
        private const string SecondGpu = "00000000f055de78";
        // Public reference values from disposable wallet fixtures.
        private const string PublicKey = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";

        private static void Require(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        private static void Reject(Action attempt, [CallerLineNumber] int line = 0)
        {
            try { attempt(); }
            catch (InvalidDataException) { return; }
            throw new Exception("Invalid input was accepted at test line " + line + ".");
        }

        private static string PublicBackup(string network, string address)
        {
            return "{\"format\":\"doodleverse-mining-address-v1\",\"network\":\"" + network + "\",\"address\":\"" + address + "\"}";
        }

        private static string EncryptedBackup(Network network, string address)
        {
            return "{\"format\":\"doodleverse-scrypt-wallet-v1\",\"version\":1,\"network\":\"" + network.Id +
                "\",\"genesis\":\"" + network.Genesis + "\",\"address\":\"" + address + "\",\"publicKey\":\"" + PublicKey +
                "\",\"kdf\":{\"name\":\"PBKDF2\"},\"cipher\":{\"name\":\"AES-GCM\",\"data\":\"unread test placeholder\"}}";
        }

        private static PayoutAddress Read(string json)
        {
            using (var bytes = new MemoryStream(Encoding.UTF8.GetBytes(json))) return PayoutAddress.ReadBackup(bytes);
        }

        private static void CheckPayouts()
        {
            string[] addresses = { MainAddress, TestAddress, LocalAddress };
            for (int index = 0; index < addresses.Length; index++)
            {
                Network network = Network.All[index];
                string address = addresses[index];
                PayoutAddress encrypted = Read(EncryptedBackup(network, address));
                Require(encrypted.Network == network && encrypted.Address == address, "Encrypted backup public metadata failed.");
                PayoutAddress plain = Read("\uFEFF" + PublicBackup(network.Id, address));
                Require(plain.Network == network && plain.Address == address, "Public backup metadata failed.");
                PayoutAddress.Validate(address, network);
                Reject(() => PayoutAddress.Validate(address.Substring(0, address.Length - 1) + "1", network));
                Reject(() => PayoutAddress.Validate(address, Network.All[(index + 1) % addresses.Length]));
            }
            string valid = EncryptedBackup(Network.Find("regtest"), LocalAddress);
            Reject(() => Read(valid.Replace(LocalAddress, OtherLocalAddress)));
            Reject(() => Read(valid.Replace(Network.Find("regtest").Genesis, Network.Find("test").Genesis)));
            Reject(() => Read(valid.Replace("\"version\":1", "\"version\":\"1\"")));
            Reject(() => Read(PublicBackup("regtest", MainAddress)));
            Reject(() => Read(PublicBackup("main", MainAddress).Replace("\"network\":\"main\"", "\"network\":\"test\",\"network\":\"main\"")));
            Reject(() => Read(PublicBackup("main", MainAddress).Replace("\"network\":\"main\"", "\"seed\":\"fixture\",\"network\":\"main\"")));
            Reject(() => Read(PublicBackup("main", MainAddress) + " {}"));
            Reject(() => Read(PublicBackup("main", MainAddress) + new string(' ', 4096)));
            Reject(() => Read("{"));
            Reject(() => Read(""));
            Reject(() => Read("{\"address\":\"" + LocalAddress + "\"}"));
            Reject(() => PayoutAddress.Validate(LocalAddress + " & something", Network.Find("regtest")));
        }

        private static void CheckProcess()
        {
            string root = Path.Combine(Path.GetTempPath(), "DVC Desktop Fixture " + Guid.NewGuid().ToString("N"));
            string runtime = Path.Combine(root, "runtime"), native = Path.Combine(root, "doodleverse-core"), script = Path.Combine(native, "windows");
            Directory.CreateDirectory(runtime);
            Directory.CreateDirectory(script);
            string executable = Path.Combine(runtime, "deno.exe"), stubScript = Path.Combine(script, "mine-scrypt-cli.mjs");
            string worker = Path.Combine(script, "scrypt-cpu-worker.mjs");
            string gpuHelper = Path.Combine(root, GpuDiscovery.HelperName);
            string gpuFixture = Path.Combine(root, "gpu-fixture.txt");
            try
            {
                File.Copy(Assembly.GetExecutingAssembly().Location, executable);
                File.WriteAllText(stubScript, "// Disposable argument wiring fixture only.");
                File.WriteAllText(worker, "// Disposable worker path fixture only.");
                ProcessStartInfo gpu = MinerCommand.Create(root, null, null, 0, 256, true, true);
                Require(gpu.Arguments.Contains("--benchmark") && !gpu.Arguments.Contains("--allow-net") &&
                    !gpu.Arguments.Contains("--address") && !gpu.Arguments.Contains("--once") && !gpu.Arguments.Contains("--status-lines") &&
                    !gpu.Arguments.Contains("--gpu-devices") && !gpu.Arguments.Contains("--allow-run"), "Automatic GPU check must keep the legacy offline command.");
                Reject(() => MinerCommand.Create(root, null, null, 0, 256, true, false, gpuCardIds: new[] { FirstGpu }));
                Reject(() => MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 0, 128, false, false));
                Reject(() => MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 999, false, false));
                var cpu = MinerCommand.Create(root, null, null, 0, 128, true, false, MiningEngine.Cpu, 2, new[] { FirstGpu, SecondGpu });
                Require(cpu.Arguments.Contains("--engine cpu --cpu-threads 2") && !cpu.Arguments.Contains("--batch") &&
                    cpu.Arguments.Contains("\"--allow-read=" + worker + "\"") && !cpu.Arguments.Contains("--allow-net") &&
                    !cpu.Arguments.Contains("--gpu-devices") && !cpu.Arguments.Contains("--allow-run"),
                    "CPU benchmark must ignore the picker and use only its scoped worker file offline.");
                File.Copy(Assembly.GetExecutingAssembly().Location, gpuHelper);
                CheckGpuDiscovery(root, gpuFixture);
                CheckGpuWorkerScope(root, gpuHelper, executable);
                var hybrid = MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 2048, false, false, MiningEngine.Hybrid, 4);
                Require(hybrid.Arguments.Contains("--engine hybrid --batch 2048 --cpu-threads 4") &&
                    hybrid.Arguments.Contains("--allow-net=127.0.0.1") && !hybrid.Arguments.Contains("--allow-run"),
                    "Automatic hybrid mode must keep its selected batch and workers.");
                var hybridCheck = MinerCommand.Create(root, null, null, 0, 2048, true, false, MiningEngine.Hybrid, 4,
                    new[] { FirstGpu, SecondGpu }, shareIntaglioEntropy: true);
                Require(hybridCheck.Arguments.Contains("--engine hybrid --batch 2048 --gpu-devices " + FirstGpu + "," + SecondGpu + " --cpu-threads 4") &&
                    !hybridCheck.Arguments.Contains("--allow-net") && !hybridCheck.Arguments.Contains("--intaglio-entropy"),
                    "The offline hybrid check must use both chosen GPUs and the CPU workers without starting the Intaglio link.");
                foreach (string invalid in new[] { "", null, FirstGpu.ToUpperInvariant(), FirstGpu + "\n", FirstGpu + ",--help", "\"--allow-all\"" })
                    Reject(() => MinerCommand.Create(root, null, null, 0, 256, true, false, gpuCardIds: new[] { invalid }));
                var tooMany = new string[MinerCommand.MaxGpuCards + 1];
                for (int index = 0; index < tooMany.Length; index++)
                    tooMany[index] = index.ToString("x16", CultureInfo.InvariantCulture);
                Reject(() => MinerCommand.Create(root, null, null, 0, 256, true, false, gpuCardIds: tooMany));
                Reject(() => MinerCommand.Create(root, null, null, 0, 1024, true, false, MiningEngine.Hybrid, 9));
                var mine = MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 128, false, true);
                Require(!mine.Arguments.Contains("--intaglio-entropy"), "Sharing art seeds must be off by default.");
                var share = MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 128, false, true,
                    shareIntaglioEntropy: true);
                Require(share.Arguments.Contains("--intaglio-entropy") && share.Arguments.Contains("--allow-net=127.0.0.1"),
                    "The art link should opt into the local feed for a real run.");
                string simulatedPassword = "fixture-password-for-pool";
                var pool = new LanStratumSettings("10.0.0.199:39474", "fixture-worker", simulatedPassword);
                var lan = MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 0, 128, false, true,
                    shareIntaglioEntropy: true, pool: pool);
                Require(lan.Arguments.Contains("--stratum 10.0.0.199:39474 --worker fixture-worker") &&
                    lan.Arguments.Contains("--allow-net=127.0.0.1,10.0.0.199:39474") &&
                    lan.Arguments.Contains("--allow-env=DVC_STRATUM_PASSWORD") &&
                    lan.Arguments.Contains("--intaglio-entropy") && !lan.Arguments.Contains("--keeper") &&
                    !lan.Arguments.Contains(simulatedPassword) && lan.EnvironmentVariables[LanStratumSettings.PasswordVariable] == simulatedPassword,
                    "LAN mining must use the scoped pool and keep its credentials out of argv.");
                var poolBench = MinerCommand.Create(root, null, null, 0, 128, true, false, pool: pool);
                Require(!poolBench.Arguments.Contains("--stratum") && !poolBench.Arguments.Contains("--allow-net") &&
                    poolBench.EnvironmentVariables[LanStratumSettings.PasswordVariable] == null, "Hardware checks must stay offline.");
                Reject(() => new LanStratumSettings("132.226.48.187:39474", "fixture-worker", simulatedPassword));
                Reject(() => new LanStratumSettings("10.0.0.199:39474", "fixture-worker --help", simulatedPassword));
                mine.EnvironmentVariables["DVC_TEST_SELECTED_GPUS"] = "0";
                var selected = MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 128, false, true,
                    gpuCardIds: new[] { FirstGpu, SecondGpu, FirstGpu });
                selected.EnvironmentVariables["DVC_TEST_SELECTED_GPUS"] = "1";
                CheckMinerChild(mine, true);
                CheckMinerChild(selected, false);
            }
            finally
            {
                File.Delete(executable);
                File.Delete(stubScript);
                File.Delete(worker);
                File.Delete(gpuHelper);
                File.Delete(gpuFixture);
                Directory.Delete(runtime);
                Directory.Delete(script);
                Directory.Delete(native);
                Directory.Delete(root);
            }
        }

        private static void CheckMinerChild(ProcessStartInfo launch, bool stopDuringSync)
        {
            launch.EnvironmentVariables["DVC_TEST_STOP_DURING_SYNC"] = stopDuringSync ? "1" : "0";
            using (var outputReady = new ManualResetEventSlim())
            using (var errorReady = new ManualResetEventSlim())
            using (var child = Process.Start(launch))
            {
                var output = new MinerOutput(true);
                var logs = new List<string>();
                var statuses = new List<string>();
                child.OutputDataReceived += (sender, args) => {
                    output.Add(args.Data, false);
                    if (args.Data == "fixture GPU output") outputReady.Set();
                };
                child.ErrorDataReceived += (sender, args) => {
                    output.Add(args.Data, true);
                    if (args.Data == "fixture stderr output") errorReady.Set();
                };
                try
                {
                    child.BeginOutputReadLine();
                    child.BeginErrorReadLine();
                    Require(outputReady.Wait(5000) && errorReady.Wait(5000), "Both process streams must be readable while running.");
                    Require(!child.HasExited, "The miner must wait until the parent closes its input.");
                    output.Drain(logs.Add, statuses.Add);
                    int expectedStatuses = stopDuringSync ? 1 : 3;
                    Require(statuses.Count == expectedStatuses && statuses[0] == "Waiting for Keeper to finish syncing…",
                        "The child must report a wait before active mining.");
                    if (!stopDuringSync)
                        Require(statuses[1] == "Waiting for a peer…" && statuses[2] == "Mining. Use Stop to finish.",
                            "The child must report peer waiting and then active mining.");
                    Require(logs.Contains("Mining Doodleverse regtest fixture") && logs.Contains("DVC_MINER_STATUS mining extra") &&
                        logs.Contains("[Error] DVC_MINER_STATUS mining") && logs.Contains("[Error] fixture stderr output") &&
                        !logs.Contains("DVC_MINER_STATUS waiting-sync"),
                        "Only known exact status lines on stdout should be consumed.");

                    output.StopReportingStatus();
                    child.StandardInput.Close();
                    Require(child.WaitForExit(5000) && child.ExitCode == 130, "Closing stdin must promptly stop a mining or waiting child.");
                    child.WaitForExit();
                    output.Drain(logs.Add, statuses.Add);
                    Require(statuses.Count == expectedStatuses, "Late status must not replace the stopping state.");
                    Require(logs.Contains("fixture stopped"), "The final output line was lost.");
                }
                finally { if (!child.HasExited) { child.Kill(); child.WaitForExit(); } }
            }
        }

        private static void CheckGpuDiscovery(string directory, string fixture)
        {
            const string name = "Radeon Café 日本";
            string first = "{\"id\":\"" + FirstGpu + "\",\"name\":\"" + name + "\",\"memoryBytes\":8589934592}";
            string second = "{\"id\":\"" + SecondGpu + "\",\"name\":\"" + name + "\",\"memoryBytes\":17179869184}";
            File.WriteAllText(fixture, "[" + first + "," + second + "]");
            GpuCard[] detected = GpuDiscovery.List(directory, CancellationToken.None);
            Require(detected.Length == 2 && detected[0].Id == FirstGpu && detected[1].Id == SecondGpu &&
                detected[0].Name == name && detected[1].Name == name && detected[1].MemoryBytes == 17179869184,
                "Card detection must preserve the IDs, display names and dedicated memory of identical cards.");
            File.WriteAllText(fixture, "[]");
            Require(GpuDiscovery.List(directory, CancellationToken.None).Length == 0, "No compatible cards must return an empty list.");
            foreach (string invalid in new[] { "{}", "[]\n[]", "[" + first + "," + first + "]",
                "[" + second.Replace("17179869184", "\"17179869184\"") + "]",
                "[" + first.Replace(FirstGpu, FirstGpu.ToUpperInvariant()) + "]" })
            {
                File.WriteAllText(fixture, invalid);
                Reject(() => GpuDiscovery.List(directory, CancellationToken.None));
            }
            File.WriteAllText(fixture, "error");
            Reject(() => GpuDiscovery.List(directory, CancellationToken.None));
            File.WriteAllText(fixture, "slow");
            var elapsed = Stopwatch.StartNew();
            try
            {
                GpuDiscovery.List(directory, CancellationToken.None);
                throw new Exception("An unresponsive GPU list did not time out.");
            }
            catch (TimeoutException)
            {
                Require(elapsed.ElapsedMilliseconds < 10000, "GPU listing exceeded its timeout.");
            }
            using (var cancellation = new CancellationTokenSource(400))
            {
                try
                {
                    GpuDiscovery.List(directory, cancellation.Token);
                    throw new Exception("A canceled GPU scan kept running.");
                }
                catch (OperationCanceledException) { }
            }
        }

        private static void CheckGpuWorkerScope(string directory, string helper, string other)
        {
            var start = new ProcessStartInfo(helper, "--gpu-worker-fixture") {
                WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true
            };
            using (var worker = Process.Start(start))
            {
                start.FileName = other;
                using (var unrelated = Process.Start(start))
                using (var current = Process.GetCurrentProcess())
                {
                    try
                    {
                        Require(GpuCounters.MinerProcesses(current.Id, false).SetEquals(new[] { current.Id }),
                            "Automatic mining must keep the parent-only GPU activity scope.");
                        Require(GpuCounters.MinerProcesses(current.Id, true).SetEquals(new[] { current.Id, worker.Id }),
                            "Selected GPU workers must count toward GPU activity while other processes stay out.");
                    }
                    finally
                    {
                        worker.StandardInput.Close();
                        unrelated.StandardInput.Close();
                        if (!worker.WaitForExit(5000)) worker.Kill();
                        if (!unrelated.WaitForExit(5000)) unrelated.Kill();
                    }
                }
            }
        }

        private static void CheckWalletCatalog()
        {
            string root = Path.Combine(Path.GetTempPath(), "DVC Wallet Fixture " + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string path = Path.Combine(root, "wallets.json"), export = Path.Combine(root, "portable.json");
            string encrypted = Path.Combine(root, "encrypted.json");
            try
            {
                var catalog = new WalletCatalog(path);
                var regtest = Network.Find("regtest");
                File.WriteAllText(encrypted, EncryptedBackup(regtest, LocalAddress));
                PayoutAddress wallet = PayoutAddress.FromFile(encrypted);
                Require(catalog.Load().Count == 0, "No wallet is selected or saved by default.");
                Require(catalog.Add("  Café 🍄  ", wallet).Count == 1, "The imported address should be saved.");
                Require(new WalletCatalog(path).Load()[0].Name == "Café 🍄", "Wallet names should persist locally.");
                string first = File.ReadAllText(path);
                Require(!first.Contains("publicKey") && !first.Contains("cipher") && !first.Contains("unread test placeholder"), "Encrypted contents must stay out of the catalog.");
                Reject(() => catalog.Add("A duplicate name for the same address", wallet));
                Reject(() => catalog.Add("An invalid\nwallet label", wallet));
                Require(File.ReadAllText(path) == first, "Invalid additions must leave the catalog intact.");

                var second = PayoutAddress.FromAddress(OtherLocalAddress, regtest);
                var third = PayoutAddress.FromAddress(TestAddress, Network.Find("test"));
                Task.WaitAll(Task.Run(() => catalog.Add("Second", second)),
                    Task.Run(() => new WalletCatalog(path).Add("Shared test", third)));
                Require(catalog.Load().Count == 3, "Concurrent additions must both be saved.");
                var remaining = catalog.Remove(second);
                Require(remaining.Count == 2 && remaining.Exists(item => item.Matches(third)) &&
                    File.Exists(encrypted), "Removing an address must preserve the other entries and encrypted backup.");

                wallet.Export(export);
                string json = File.ReadAllText(export);
                Require(json == PublicBackup(regtest.Id, LocalAddress) + "\n", "Export must have the existing public file format.");
                PayoutAddress roundtrip = PayoutAddress.FromFile(export);
                Require(roundtrip.Address == wallet.Address && roundtrip.Network == wallet.Network, "Public address files should round trip.");

                string before = File.ReadAllText(encrypted);
                try { wallet.Export(encrypted); throw new Exception("An encrypted wallet file was overwritten."); }
                catch (IOException) { }
                Require(File.ReadAllText(encrypted) == before, "Export must preserve a file already at that path.");
                try
                {
                    AtomicWalletFile.Write(path, output => { output.WriteByte(0); throw new IOException("fixture"); }, replace: true);
                    throw new Exception("An unsuccessful write was reported as saved.");
                }
                catch (IOException) { }
                Require(catalog.Load().Count == 2, "An unsuccessful write must preserve the previous catalog.");

                const string damaged = "{\"version\":1,\"wallets\":[null]}";
                File.WriteAllText(path, damaged);
                Reject(() => catalog.Add("New", wallet));
                Require(File.ReadAllText(path) == damaged, "An unreadable catalog must remain intact.");
            }
            finally
            {
                File.Delete(path);
                File.Delete(path + ".lock");
                File.Delete(export);
                File.Delete(encrypted);
                Directory.Delete(root);
            }
        }

        private static bool ShowsMushroom(Icon icon)
        {
            using (var bitmap = icon.ToBitmap())
            {
                Color cap = bitmap.GetPixel(bitmap.Width * 7 / 16, bitmap.Height / 2);
                return cap.A == 255 && cap.R > 220 && cap.G < 180 && cap.R > cap.B;
            }
        }

        private static void CheckApplicationIcon()
        {
            Assembly assembly = Assembly.GetExecutingAssembly();
            using (var file = assembly.GetManifestResourceStream("Doodleverse-Miner.ico"))
            using (var icon = new Icon(file, 16, 16))
                Require(icon.Width == 16 && icon.Height == 16 && ShowsMushroom(icon), "The embedded form icon must have a small mushroom frame.");
            using (var icon = Icon.ExtractAssociatedIcon(assembly.Location))
                Require(icon != null && ShowsMushroom(icon), "Windows must find the mushroom icon in the executable.");
        }

        private static void CheckMiningDefaults()
        {
            string root = Path.Combine(Path.GetTempPath(), "DVC Mining Defaults Fixture " + Guid.NewGuid().ToString("N"));
            string file = Path.Combine(root, "mining-defaults.json");
            var store = new MiningDefaultsStore(file);
            const string testPassword = "synthetic-fixture-worker-password";
            const string endpoint = "192.168.71.20:39474";
            const string worker = "disposable-worker";
            try
            {
                Require(store.Load() == null && !Directory.Exists(root), "A fresh miner must start without any saved profile.");
                var defaults = new MiningDefaults {
                    WorkSource = MiningDefaults.PoolSource, Network = "main", Address = MainAddress, KeeperPort = 4329,
                    PoolEndpoint = endpoint, Worker = worker, Engine = "hybrid", GpuBatch = 512, CpuThreads = 2,
                    GpuCards = new[] { FirstGpu, SecondGpu }, Intaglio = true,
                    WorkerPassword = testPassword
                };
                store.Save(defaults, testPassword);
                string saved = File.ReadAllText(file);
                Require(saved.Contains("\"protectedWorkerPassword\"") && !saved.Contains(testPassword),
                    "The defaults file must contain only a protected copy of the worker password.");
                var restored = new MiningDefaultsStore(file).Load();
                Require(restored.UsesPool && restored.Worker == worker && restored.PoolEndpoint == endpoint &&
                    restored.Network == "main" && restored.Address == MainAddress && restored.KeeperPort == 4329 &&
                    restored.Engine == "hybrid" && restored.GpuBatch == 512 && restored.CpuThreads == 2 && restored.Intaglio &&
                    String.Join(",", restored.GpuCards) == FirstGpu + "," + SecondGpu && restored.WorkerPassword == testPassword,
                    "Pool, wallet, Intaglio, and engine settings should survive reopening under the same Windows user.");

                File.WriteAllText(file, saved.Replace(worker, "another-worker"), new UTF8Encoding(false));
                var moved = store.Load();
                Require(moved.UsesPool && moved.Worker == "another-worker" && moved.Address == MainAddress &&
                    moved.Intaglio && moved.WorkerPassword == null, "Public prefills should still load when the password cannot be restored.");

                defaults.Address = LocalAddress;
                string before = File.ReadAllText(file);
                Reject(() => store.Save(defaults, testPassword));
                Require(File.ReadAllText(file) == before, "An invalid payout must not overwrite existing defaults.");
                defaults.Address = MainAddress;
                store.Save(defaults, null);
                var publicOnly = store.Load();
                Require(publicOnly.UsesPool && publicOnly.PoolEndpoint == endpoint && publicOnly.Worker == worker &&
                    publicOnly.WorkerPassword == null && !File.ReadAllText(file).Contains("\"protectedWorkerPassword\""),
                    "Saving public pool defaults alone must remain possible.");

                defaults.WorkSource = MiningDefaults.KeeperSource;
                defaults.Address = String.Empty;
                store.Save(defaults, testPassword);
                var local = store.Load();
                Require(!local.UsesPool && local.Address == String.Empty && local.WorkerPassword == null &&
                    !File.ReadAllText(file).Contains("\"protectedWorkerPassword\""), "Selecting Keeper should leave no saved pool credential in the profile.");
            }
            finally
            {
                File.Delete(file);
                if (Directory.Exists(root)) Directory.Delete(root);
            }
        }

        private static string WalletTotal(PayoutAddress payout, string matured, string immature)
        {
            string amounts = "\"confirmedAtoms\":\"" + matured + "\",\"immatureAtoms\":\"" + immature + "\"";
            return "{\"network\":\"" + payout.Network.Id + "\",\"genesis\":\"" + payout.Network.Genesis +
                "\",\"height\":42,\"tip\":\"" + new string('a', 64) + "\",\"addressCount\":1," + amounts +
                ",\"balances\":[{\"address\":\"" + payout.Address + "\"," + amounts + "}],\"syncing\":false}";
        }

        private static WalletBalance BalanceFixture(PayoutAddress payout, int status, string response, bool cancel = false)
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            try
            {
                using (var cancellation = new CancellationTokenSource())
                using (var requestFinished = new ManualResetEventSlim())
                {
                    int port = ((IPEndPoint)listener.LocalEndpoint).Port;
                    Task server = Task.Run(() => {
                        using (TcpClient peer = listener.AcceptTcpClient())
                        using (NetworkStream stream = peer.GetStream())
                        using (var reader = new StreamReader(stream, Encoding.ASCII))
                        {
                            peer.ReceiveTimeout = 5000;
                            Require(reader.ReadLine() == "POST /scrypt/wallet/total HTTP/1.1", "Expected Keeper's read-only total request.");
                            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                            string line;
                            while (!String.IsNullOrEmpty(line = reader.ReadLine()))
                            {
                                int separator = line.IndexOf(':');
                                headers.Add(line.Substring(0, separator), line.Substring(separator + 1).Trim());
                            }
                            Require(headers["X-Keeper-Request"] == "1" && headers["Content-Type"].StartsWith("application/json", StringComparison.Ordinal) &&
                                !headers.ContainsKey("Authorization") && !headers.ContainsKey("Cookie"), "The lookup must use Keeper's public address request without credentials.");
                            int length = Int32.Parse(headers["Content-Length"], CultureInfo.InvariantCulture);
                            var body = new char[length];
                            Require(reader.ReadBlock(body, 0, length) == length && new string(body) == "{\"addresses\":[\"" + payout.Address + "\"]}",
                                "The lookup must send only the selected public address.");

                            if (cancel)
                            {
                                cancellation.Cancel();
                                Require(requestFinished.Wait(5000), "A canceled lookup must finish even if Keeper sends no response.");
                                return;
                            }
                            byte[] payload = Encoding.UTF8.GetBytes(response);
                            string head = "HTTP/1.1 " + status + " Fixture\r\nContent-Type: application/json\r\nContent-Length: " + payload.Length +
                                "\r\nConnection: close\r\nLocation: " + MinerCommand.KeeperUrl(port) + "/ignored\r\n\r\n";
                            byte[] wire = new byte[Encoding.ASCII.GetByteCount(head) + payload.Length];
                            int offset = Encoding.ASCII.GetBytes(head, 0, head.Length, wire, 0);
                            Buffer.BlockCopy(payload, 0, wire, offset, payload.Length);
                            stream.Write(wire, 0, wire.Length);
                        }
                    });
                    WalletBalance result = WalletBalance.ReadAsync(payout, port, cancellation.Token).GetAwaiter().GetResult();
                    requestFinished.Set();
                    Require(server.Wait(6000) && !listener.Pending(), "The lookup must complete without following redirects.");
                    return result;
                }
            }
            finally { listener.Stop(); }
        }

        private static void CheckWalletBalance()
        {
            var regtest = Network.Find("regtest");
            var payout = PayoutAddress.FromAddress(LocalAddress, regtest);
            string response = WalletTotal(payout, "12345000123", "2");
            WalletBalance ready = BalanceFixture(payout, 200, response);
            Require(ready != null && !ready.Syncing && ready.Height == 42 && ready.MaturedAtoms == 12345000123 &&
                ready.ImmatureAtoms == 2, "The selected wallet should have exact matured and immature totals.");
            CultureInfo culture = Thread.CurrentThread.CurrentCulture;
            try
            {
                Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
                Require(WalletBalance.FormatDvc(ready.MaturedAtoms + ready.ImmatureAtoms) == "123.45000125" &&
                    WalletBalance.FormatDvc(1) == "0.00000001", "The display must retain one-atom precision.");
            }
            finally { Thread.CurrentThread.CurrentCulture = culture; }

            // This is the indexed P2SH fixture from the Keeper wallet tests.
            var script = PayoutAddress.FromAddress("rWDMFyYdi23nJeVSQqq66tyQNs814Rcmbz", regtest);
            WalletBalance empty = BalanceFixture(script, 200, WalletTotal(script, "0", "0"));
            Require(empty != null && !empty.Syncing && empty.MaturedAtoms == 0 && empty.ImmatureAtoms == 0,
                "A checked script address can report a real zero balance.");
            WalletBalance syncing = BalanceFixture(payout, 503, "{\"error\":\"Fixture\",\"syncing\":true,\"height\":8,\"targetHeight\":12}");
            Require(syncing != null && syncing.Syncing, "Keeper catch-up must be shown separately from a zero balance.");
            Require(BalanceFixture(payout, 503, "{\"error\":\"Fixture\"}") == null, "Offline Keeper should leave the balance unavailable.");
            Require(BalanceFixture(payout, 307, response) == null, "Redirect responses must not supply a wallet balance.");
            Require(BalanceFixture(payout, 200, response, cancel: true) == null, "A canceled lookup must not return amounts.");

            string[] invalid = {
                response.Replace(LocalAddress, OtherLocalAddress),
                response.Replace(regtest.Genesis, Network.Find("test").Genesis),
                response.Replace("\"regtest\"", "\"test\""),
                response.Replace("\"addressCount\":1", "\"addressCount\":2"),
                response.Replace("\"confirmedAtoms\":\"12345000123\"", "\"confirmedAtoms\":12345000123"),
                response.Replace("\"syncing\":false", "\"syncing\":true,\"syncing\":false"),
                WalletTotal(payout, "2100000000000000", "1"),
                response + new string(' ', 4096),
                "{\"syncing\":{"
            };
            foreach (string bad in invalid)
                Require(BalanceFixture(payout, 200, bad) == null, "A malformed or mismatched wallet total was accepted.");
        }

        private static int FakeMiner(string[] args)
        {
            string script = Path.Combine(Directory.GetCurrentDirectory(), "doodleverse-core", "windows", "mine-scrypt-cli.mjs");
            var expected = new List<string> { "run", "--unstable-webgpu", "--no-config", "--no-lock", "--no-prompt", "--cached-only",
                "--allow-net=127.0.0.1" };
            bool selected = Environment.GetEnvironmentVariable("DVC_TEST_SELECTED_GPUS") == "1";
            if (selected) expected.Add("--allow-run=./Doodleverse-Gpu.exe");
            expected.AddRange(new[] { script, "--stop-on-stdin", "--engine", "gpu", "--batch", "128" });
            if (selected) expected.AddRange(new[] { "--gpu-devices", FirstGpu + "," + SecondGpu });
            expected.AddRange(new[] { "--status-lines", "--network", "regtest", "--address", LocalAddress, "--keeper", "http://127.0.0.1:4329", "--once" });
            Require(args.Length == expected.Count, "Unexpected number of child arguments.");
            for (int index = 0; index < args.Length; index++)
                Require(args[index] == expected[index], "Invalid child argument at index " + index);
            bool stopDuringSync = Environment.GetEnvironmentVariable("DVC_TEST_STOP_DURING_SYNC") == "1";
            Console.WriteLine("Mining Doodleverse regtest fixture");
            Console.WriteLine("DVC_MINER_STATUS waiting-sync");
            if (!stopDuringSync)
            {
                Console.WriteLine("DVC_MINER_STATUS waiting-peers");
                Console.WriteLine("DVC_MINER_STATUS mining");
            }
            Console.WriteLine("DVC_MINER_STATUS mining extra");
            Console.WriteLine("fixture GPU output");
            Console.Error.WriteLine("DVC_MINER_STATUS mining");
            Console.Error.WriteLine("fixture stderr output");
            Require(Console.Read() == -1, "The stop pipe contained unexpected input.");
            Console.WriteLine("DVC_MINER_STATUS mining");
            Console.WriteLine("fixture stopped");
            return 130;
        }

        public static int Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "run") return FakeMiner(args);
            if (args.Length == 1 && args[0] == "--list")
            {
                string fixture = File.ReadAllText("gpu-fixture.txt");
                if (fixture == "slow") Thread.Sleep(20000);
                if (fixture == "error") return 1;
                Console.OutputEncoding = new UTF8Encoding(false);
                Console.WriteLine(fixture);
                return 0;
            }
            if (args.Length == 1 && args[0] == "--gpu-worker-fixture")
            {
                Require(Console.Read() == -1, "The fixture worker received unexpected input.");
                return 0;
            }
            CheckPayouts();
            Console.WriteLine("Passed wallet backup metadata and address checks.");
            CheckWalletCatalog();
            Console.WriteLine("Passed wallet catalog persistence, concurrent updates, and mobile address export checks.");
            CheckMiningDefaults();
            Console.WriteLine("Passed mining defaults, CurrentUser password protection, and public prefill recovery checks.");
            CheckApplicationIcon();
            Console.WriteLine("Passed embedded Windows executable and form icon checks.");
            CheckWalletBalance();
            Console.WriteLine("Passed read-only Keeper wallet total, precision, syncing, missing balance and cancellation checks.");
            var engineRows = new Dictionary<string, double> {
                { "pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 28 },
                { "pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 42 },
                { "pid_1_luid_0x0_0x1_phys_0_eng_1_engtype_Compute_0", 16 },
                { "pid_1_luid_0x0_0x1_phys_0_eng_2_engtype_Compute_1", 51 },
                { "pid_1_luid_0x0_0x1_phys_0_eng_3_engtype_Copy", 95 },
            };
            var all = GpuCounters.Summarize(engineRows, null);
            var miner = GpuCounters.Summarize(engineRows, new HashSet<int> { 1 });
            var multiGpuMiner = GpuCounters.Summarize(engineRows, new HashSet<int> { 1, 2 });
            Require(all.ThreeD == 70 && all.Compute == 51 && miner.ThreeD == 28 && miner.Compute == 51 && multiGpuMiner.ThreeD == 70,
                "GPU activity must combine the scoped processes only on the same engine and report the busiest engine of each type.");
            Console.WriteLine("Passed Windows GPU engine grouping and miner scope checks.");
            CheckProcess();
            Console.WriteLine("Passed GPU discovery, worker scope, and Windows miner launch, status and stop checks.");
            DesktopMinerUpdateTests.Run();
            DesktopDvcWalletTests.Run();
            DesktopKeeperStartupTests.Run();
            return 0;
        }
    }
}

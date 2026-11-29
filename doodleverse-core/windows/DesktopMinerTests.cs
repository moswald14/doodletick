// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading;

namespace DoodleverseMiner
{
    internal static class DesktopMinerTests
    {
        private const string MainAddress = "Df9y5X8YNfDvVkWfynSCrjrNdkRo5vRb3f";
        private const string TestAddress = "TLeUZDGLWnyiJVFcp3m3M1782uBsGWa8uf";
        private const string LocalAddress = "nFXpqKGstGktjrogxmR28tu6ccJCfGSTEk";
        private const string OtherLocalAddress = "n5TuyBQPof6rXykGcZtSbAeFSVVevPD55E";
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
            try
            {
                File.Copy(Assembly.GetExecutingAssembly().Location, executable);
                File.WriteAllText(stubScript, "// Disposable argument wiring fixture only.");
                ProcessStartInfo gpu = MinerCommand.Create(root, null, null, 0, 256, true, true);
                Require(gpu.Arguments.Contains("--benchmark") && !gpu.Arguments.Contains("--allow-net") &&
                    !gpu.Arguments.Contains("--address") && !gpu.Arguments.Contains("--once"), "GPU check must run offline.");
                Reject(() => MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 0, 128, false, false));
                Reject(() => MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 999, false, false));
                var mine = MinerCommand.Create(root, Network.Find("regtest"), LocalAddress, 4329, 128, false, true);
                using (var outputReady = new ManualResetEventSlim())
                using (var errorReady = new ManualResetEventSlim())
                using (var child = Process.Start(mine))
                {
                    var output = new ConcurrentQueue<string>();
                    child.OutputDataReceived += (sender, args) => {
                        if (args.Data == null) return;
                        output.Enqueue(args.Data);
                        if (args.Data == "fixture GPU output") outputReady.Set();
                    };
                    child.ErrorDataReceived += (sender, args) => {
                        if (args.Data == "fixture stderr output") errorReady.Set();
                    };
                    try
                    {
                        child.BeginOutputReadLine();
                        child.BeginErrorReadLine();
                        Require(outputReady.Wait(5000) && errorReady.Wait(5000), "Both process streams must be readable while running.");
                        Require(!child.HasExited, "The miner must wait until the parent closes its input.");
                        child.StandardInput.Close();
                        Require(child.WaitForExit(5000) && child.ExitCode == 130, "Closing miner stdin must stop the owned process.");
                        child.WaitForExit();
                        Require(Array.Exists(output.ToArray(), line => line == "fixture stopped"), "The final output line was lost.");
                    }
                    finally { if (!child.HasExited) { child.Kill(); child.WaitForExit(); } }
                }
            }
            finally
            {
                File.Delete(executable);
                File.Delete(stubScript);
                Directory.Delete(runtime);
                Directory.Delete(script);
                Directory.Delete(native);
                Directory.Delete(root);
            }
        }

        private static int FakeMiner(string[] args)
        {
            string script = Path.Combine(Directory.GetCurrentDirectory(), "doodleverse-core", "windows", "mine-scrypt-cli.mjs");
            string[] expected = { "run", "--unstable-webgpu", "--no-config", "--no-lock", "--no-prompt", "--cached-only",
                "--allow-net=127.0.0.1", script, "--stop-on-stdin", "--batch", "128", "--network", "regtest",
                "--address", LocalAddress, "--keeper", "http://127.0.0.1:4329", "--once" };
            Require(args.Length == expected.Length, "Unexpected number of child arguments.");
            for (int index = 0; index < args.Length; index++)
                Require(args[index] == expected[index], "Invalid child argument at index " + index);
            Console.WriteLine("fixture GPU output");
            Console.Error.WriteLine("fixture stderr output");
            Require(Console.Read() == -1, "The stop pipe contained unexpected input.");
            Console.WriteLine("fixture stopped");
            return 130;
        }

        public static int Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "run") return FakeMiner(args);
            CheckPayouts();
            Console.WriteLine("Passed wallet backup metadata and address checks.");
            CheckProcess();
            Console.WriteLine("Passed Windows process argument, streaming output and stop checks.");
            return 0;
        }
    }
}

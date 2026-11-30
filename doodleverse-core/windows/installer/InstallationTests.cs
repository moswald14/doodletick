// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace DoodleverseMinerSetup
{
    internal static class InstallationTests
    {
        private const string Older = "0.19.9b";
        private const string Newer = "0.19.10b";
        private static readonly string TestExecutable = typeof(InstallationTests).Assembly.Location;

        private static int Main(string[] args)
        {
            if (args[0] == "--idle")
            {
                using (var ready = EventWaitHandle.OpenExisting(args[1] + "-ready"))
                using (var quit = EventWaitHandle.OpenExisting(args[1] + "-quit"))
                {
                    ready.Set();
                    return quit.WaitOne(20000) ? 0 : 1;
                }
            }
            try
            {
                if (args[0] == "--reject-linked")
                {
                    ExpectFailure<IOException>(() => Package.RequireUnlinked(Path.Combine(args[1], "prospective-install")));
                    Console.WriteLine("Linked installation path was rejected.");
                }
                else Run(args[0], args[1]);
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                return 1;
            }
        }

        private static void Require(bool success, string message)
        {
            if (!success) throw new InvalidOperationException(message);
        }

        private static void ExpectFailure<T>(Action action) where T : Exception
        {
            try { action(); }
            catch (T) { return; }
            throw new InvalidOperationException("Setup did not reject an invalid operation.");
        }

        private static void Run(string archive, string uninstaller)
        {
            string id = Guid.NewGuid().ToString("N");
            string temporary = Path.Combine(Path.GetTempPath(), "dvc-test-" + id.Substring(0, 12));
            string testKey = @"Software\DoodleverseMinerSetupTests-" + id;
            string startMenu = Path.Combine(temporary, "Start Menu");
            var installation = new Installation(Path.Combine(temporary, "Programs"), startMenu, testKey, @"Local\DoodleverseMinerSetupTests-" + id);
            Directory.CreateDirectory(temporary);
            string data = Path.Combine(temporary, "Doodleverse", "test-record.txt");
            Directory.CreateDirectory(Path.GetDirectoryName(data));
            File.WriteAllText(data, "disposable user data");
            try
            {
                if (Package.CompareReleases(BuildInfo.Release, "0.19.13b") >= 0)
                    ExpectFailure<InvalidDataException>(() => ApplyFixture(installation, uninstaller, BuildInfo.Release, omitGpuWorker: true));
                using (var zip = File.OpenRead(archive))
                using (var worker = File.OpenRead(uninstaller))
                    Require(installation.Install(zip, worker, BuildInfo.Release).Length == 0, "Unexpected retained directory on first install.");
                CheckRegistered(installation, testKey, startMenu, BuildInfo.Release);
                Require(File.Exists(Path.Combine(installation.Root, Package.MinerFile)), "The archive executable was not installed.");
                Require(File.Exists(installation.Uninstaller), "The archive uninstaller was not installed.");
                AssertCleanUninstall(installation, BuildInfo.Release, testKey, startMenu);
                Console.WriteLine("Installed and uninstalled the verified desktop bundle with isolated paths and registry records.");

                ApplyFixture(installation, uninstaller, Older);
                string eventName = @"Local\DoodleverseMinerSetupTest-" + id;
                CheckRunning(installation, uninstaller, eventName);
                ExpectFailure<InvalidDataException>(() => ApplyFixture(installation, uninstaller, Newer, true));
                CheckRegistered(installation, testKey, startMenu, Older);
                Console.WriteLine("Running miner and invalid ZIP blocked replacement.");

                Directory.Move(installation.Root, installation.Backup);
                Require(ApplyFixture(installation, uninstaller, Older).Length == 0, "An interrupted update could not be recovered.");
                CheckRegistered(installation, testKey, startMenu, Older);
                Require(!Directory.Exists(installation.Backup), "A recovered backup was retained.");

                string customFile = Path.Combine(installation.Root, "my-notes.txt");
                File.WriteAllText(customFile, "user copy");
                string[] retained = ApplyFixture(installation, uninstaller, Newer);
                Require(retained.Length == 1 && File.ReadAllText(Path.Combine(retained[0], Path.GetFileName(customFile))) == "user copy",
                    "Setup lost a user file while upgrading.");
                CheckRegistered(installation, testKey, startMenu, Newer);
                ExpectFailure<IOException>(() => ApplyFixture(installation, uninstaller, Older));
                ExpectFailure<IOException>(() => installation.Uninstall(Older));
                CheckRegistered(installation, testKey, startMenu, Newer);
                AssertCleanUninstall(installation, Newer, testKey, startMenu);
                Require(File.ReadAllText(data) == "disposable user data", "Setup changed independent per-user data.");
                Console.WriteLine("Backup recovery, upgrade, downgrade rejection, stale-uninstaller rejection and user-file preservation passed.");
            }
            finally
            {
                Registry.CurrentUser.DeleteSubKeyTree(testKey, false);
                Package.RequireUnlinked(temporary);
                Directory.Delete(temporary, true);
            }
        }

        private static void CheckRegistered(Installation installation, string testKey, string startMenu, string release)
        {
            Require(Package.ReadInstalled(installation.Root).Release == release, "The installed package version is wrong.");
            Require(File.Exists(Path.Combine(startMenu, Installation.ProductName + ".lnk")), "The Start menu link is missing.");
            using (var key = Registry.CurrentUser.OpenSubKey(testKey))
                Require(key != null && (string)key.GetValue("DisplayVersion") == release &&
                    (string)key.GetValue("UninstallString") == "\"" + installation.Uninstaller + "\"", "Installed Apps metadata is wrong.");
        }

        private static void AssertCleanUninstall(Installation installation, string release, string testKey, string startMenu)
        {
            Require(installation.Uninstall(release).Length == 0, "Uninstall left an unexpected copy.");
            Require(!Directory.Exists(installation.Root) && !File.Exists(Path.Combine(startMenu, Installation.ProductName + ".lnk")),
                "Uninstall left program files or a shortcut.");
            using (var key = Registry.CurrentUser.OpenSubKey(testKey)) Require(key == null, "Uninstall left its Installed Apps entry.");
        }

        private static void CheckRunning(Installation installation, string uninstaller, string eventName)
        {
            using (var ready = new EventWaitHandle(false, EventResetMode.ManualReset, eventName + "-ready"))
            using (var quit = new EventWaitHandle(false, EventResetMode.ManualReset, eventName + "-quit"))
            using (var miner = Process.Start(new ProcessStartInfo(Path.Combine(installation.Root, Package.MinerFile), "--idle " + eventName) {
                UseShellExecute = false, CreateNoWindow = true
            }))
            {
                try
                {
                    Require(ready.WaitOne(5000), "Disposable miner process did not start.");
                    ExpectFailure<IOException>(() => ApplyFixture(installation, uninstaller, Newer));
                    ExpectFailure<IOException>(() => installation.Uninstall(Older));
                    Require(!miner.HasExited, "Setup stopped a running process.");
                }
                finally
                {
                    quit.Set();
                    Require(miner.WaitForExit(5000) && miner.ExitCode == 0, "Disposable miner process did not exit normally.");
                }
            }
        }

        private static string[] ApplyFixture(Installation installation, string uninstaller, string release, bool badChecksum = false, bool omitGpuWorker = false)
        {
            var files = new Dictionary<string, byte[]> { { Package.MinerFile, File.ReadAllBytes(TestExecutable) } };
            foreach (string name in new[] { "Mine-Doodleverse.cmd", "Doodleverse-Paper-Wallet.html", "runtime/deno.exe", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md" })
                files.Add(name, Encoding.UTF8.GetBytes("disposable " + name));
            if (Package.CompareReleases(release, "0.19.13b") >= 0 && !omitGpuWorker)
            {
                files.Add("Doodleverse-Gpu.exe", Encoding.UTF8.GetBytes("disposable GPU helper"));
                files.Add("doodleverse-core/windows/desktop-gpu-round.mjs", Encoding.UTF8.GetBytes("disposable GPU scheduler"));
            }
            var hashes = new Dictionary<string, string>();
            using (var sha = SHA256.Create())
                foreach (var file in files)
                    hashes.Add(file.Key, BitConverter.ToString(sha.ComputeHash(file.Value)).Replace("-", "").ToLowerInvariant());
            if (badChecksum) files["README.md"] = Encoding.UTF8.GetBytes("changed readme");
            var receipt = new JavaScriptSerializer().Serialize(new { release = release, filesSha256 = hashes });
            files.Add(Package.ReceiptFile, Encoding.UTF8.GetBytes(receipt));

            using (var zip = new MemoryStream())
            using (var worker = File.OpenRead(uninstaller))
            {
                using (var output = new ZipArchive(zip, ZipArchiveMode.Create, true))
                    foreach (var file in files)
                        using (var stream = output.CreateEntry("Doodleverse-Miner/" + file.Key).Open()) stream.Write(file.Value, 0, file.Value.Length);
                zip.Position = 0;
                return installation.Install(zip, worker, release);
            }
        }
    }
}

// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using Microsoft.Win32;

namespace DoodleverseMinerSetup
{
    internal sealed class Installation
    {
        internal const string ProductName = "Doodleverse Miner";
        private readonly string programs;
        private readonly string shortcut;
        private readonly string registryPath;
        private readonly string mutexName;
        internal readonly string Root;
        internal readonly string Backup;
        internal string Uninstaller { get { return Path.Combine(Root, Package.UninstallerFile); } }
        private string Miner { get { return Path.Combine(Root, Package.MinerFile); } }

        internal Installation(string programs, string startMenu, string registryPath, string mutexName)
        {
            if (String.IsNullOrEmpty(programs) || String.IsNullOrEmpty(startMenu))
                throw new IOException("Windows did not provide the app folders for this account.");
            this.programs = Path.GetFullPath(programs);
            this.shortcut = Path.Combine(Path.GetFullPath(startMenu), ProductName + ".lnk");
            this.registryPath = registryPath;
            this.mutexName = mutexName;
            Root = Path.Combine(this.programs, ProductName);
            Backup = Path.Combine(this.programs, ProductName + ".setup-backup");
        }

        internal static Installation ForCurrentUser()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local)) throw new IOException("Windows did not provide Local AppData for this account.");
            using (var identity = WindowsIdentity.GetCurrent())
                return new Installation(Path.Combine(local, "Programs"), Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    @"Software\Microsoft\Windows\CurrentVersion\Uninstall\DoodleverseMiner-4D033F34-834B-4D43-AB7D-A7653FB62158",
                    @"Global\DoodleverseMinerSetup-" + identity.User.Value);
        }

        private static bool ExistingFolder(string path)
        {
            Package.RequireUnlinked(path);
            var attributes = Package.Attributes(path);
            if (!attributes.HasValue) return false;
            if ((attributes.Value & FileAttributes.Directory) == 0)
                throw new IOException("Setup needs a folder at " + path);
            return true;
        }

        private string NewFolderName(string suffix)
        {
            return Path.Combine(programs, ProductName + suffix + Guid.NewGuid().ToString("N"));
        }

        private string[] WithLock(Func<List<string>, string[]> action)
        {
            using (var mutex = new Mutex(false, mutexName))
            {
                bool acquired;
                try { acquired = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new IOException("Close the other Doodleverse Miner Setup window and try again.");
                try { return action(new List<string>()); }
                finally { mutex.ReleaseMutex(); }
            }
        }

        private void RequireClosed(Package package, string directory)
        {
            string prefix = directory + Path.DirectorySeparatorChar;
            int session;
            using (var current = Process.GetCurrentProcess()) session = current.SessionId;
            foreach (string name in package.Files.Keys.Where(file => file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    .Select(Path.GetFileNameWithoutExtension).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                foreach (var process in Process.GetProcessesByName(name))
                {
                    using (process)
                    {
                        try
                        {
                            if (!process.HasExited && process.MainModule.FileName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                                throw new IOException("Close the installed Doodleverse Miner and any terminals running its miner. Then run Setup again.");
                        }
                        catch (InvalidOperationException) { /* The process already exited. */ }
                        catch (Win32Exception)
                        {
                            // A matching process in this session may have been started with different privileges.
                            if (!process.HasExited && process.SessionId == session)
                                throw new IOException("Close any running Doodleverse Miner and try again.");
                        }
                    }
                }
            }
        }

        private void ManageShortcut(bool install, bool inspectOnly = false)
        {
            Package.RequireUnlinked(shortcut);
            bool exists = File.Exists(shortcut);
            if (!install && !exists) return;
            if (!exists && inspectOnly) return;
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            dynamic link = null;
            try
            {
                link = shell.CreateShortcut(shortcut);
                if (exists && !String.Equals((string)link.TargetPath, Miner, StringComparison.OrdinalIgnoreCase))
                {
                    if (install) throw new IOException("A different Start menu shortcut already uses the name Doodleverse Miner.");
                    return;
                }
                if (inspectOnly) return;
                if (!install) File.Delete(shortcut);
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(shortcut));
                    link.TargetPath = Miner;
                    link.WorkingDirectory = Root;
                    link.IconLocation = Miner + ",0";
                    link.Description = ProductName;
                    link.Save();
                }
            }
            finally
            {
                if (link != null) Marshal.FinalReleaseComObject(link);
                Marshal.FinalReleaseComObject(shell);
            }
        }

        private void Register(Package package)
        {
            ManageShortcut(true);
            using (var key = Registry.CurrentUser.CreateSubKey(registryPath))
            {
                key.SetValue("DisplayName", ProductName);
                key.SetValue("DisplayVersion", package.Release);
                key.SetValue("Publisher", "Doodleverse");
                key.SetValue("InstallLocation", Root);
                key.SetValue("DisplayIcon", "\"" + Miner + "\",0");
                key.SetValue("UninstallString", "\"" + Uninstaller + "\"");
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        private void Unregister()
        {
            ManageShortcut(false);
            Registry.CurrentUser.DeleteSubKeyTree(registryPath, false);
        }

        private void PreserveOrDelete(string directory, Package package, List<string> retained)
        {
            Package.RequireUnlinked(directory);
            try
            {
                if (package.ContainsOnlyProgramFiles(directory))
                {
                    Directory.Delete(directory, true);
                    return;
                }
            }
            catch (IOException) { /* Keep a copy if a file cannot be checked or removed. */ }
            catch (UnauthorizedAccessException) { /* Keep a copy if a file is unavailable to this account. */ }
            retained.Add(directory);
        }

        private void RetireBackup(List<string> retained)
        {
            if (!ExistingFolder(Backup)) return;
            var previous = Package.ReadInstalled(Backup);
            RequireClosed(previous, Backup);
            string retired = NewFolderName(".saved-files-");
            Package.RequireUnlinked(retired);
            Directory.Move(Backup, retired);
            PreserveOrDelete(retired, previous, retained);
        }

        internal string[] Install(Stream zip, Stream uninstaller, string release)
        {
            return WithLock(retained =>
            {
                bool hasRoot = ExistingFolder(Root);
                bool hasBackup = ExistingFolder(Backup);
                var installed = hasRoot || hasBackup ? Package.ReadInstalled(hasRoot ? Root : Backup) : null;
                if (installed != null && Package.CompareReleases(release, installed.Release) < 0)
                    throw new IOException("Doodleverse Miner " + installed.Release + " is already installed. Use its setup or a newer version.");
                ManageShortcut(true, true);
                if (installed != null) RequireClosed(installed, hasRoot ? Root : Backup);
                if (!hasRoot && hasBackup)
                {
                    Directory.Move(Backup, Root);
                    hasRoot = true;
                }
                else if (hasRoot && hasBackup)
                {
                    Register(installed);
                    RetireBackup(retained);
                }

                string stage = Path.Combine(programs, ".dvc-setup-" + Guid.NewGuid().ToString("N"));
                Package.RequireUnlinked(stage);
                if (Package.Attributes(stage).HasValue) throw new IOException("Could not reserve a new staging folder.");
                Directory.CreateDirectory(stage);
                bool movedOld = false;
                bool movedNew = false;
                try
                {
                    var incoming = Package.Stage(zip, uninstaller, release, stage);
                    if (hasRoot)
                    {
                        RequireClosed(installed, Root);
                        Directory.Move(Root, Backup);
                        movedOld = true;
                    }
                    Directory.Move(stage, Root);
                    movedNew = true;
                    Register(incoming);
                }
                catch
                {
                    // If rollback is interrupted, the next run can recover the complete backup.
                    if (movedNew) Directory.Move(Root, stage);
                    if (movedOld)
                    {
                        Directory.Move(Backup, Root);
                        Register(installed);
                    }
                    else if (movedNew) Unregister();
                    throw;
                }
                finally
                {
                    if (ExistingFolder(stage)) Directory.Delete(stage, true);
                }
                RetireBackup(retained);
                return retained.ToArray();
            });
        }

        internal string[] Uninstall(string release)
        {
            return WithLock(retained =>
            {
                string active = ExistingFolder(Root) ? Root : Backup;
                if (!ExistingFolder(active)) return retained.ToArray();
                var installed = Package.ReadInstalled(active);
                if (Package.CompareReleases(release, installed.Release) != 0)
                    throw new IOException("Open the uninstall entry for the currently installed Doodleverse Miner.");
                RequireClosed(installed, active);
                if (active == Root) RetireBackup(retained);
                string retired = NewFolderName(".saved-files-");
                Package.RequireUnlinked(retired);
                Directory.Move(active, retired);
                try { Unregister(); }
                catch
                {
                    Directory.Move(retired, active);
                    Register(installed);
                    throw;
                }
                PreserveOrDelete(retired, installed, retained);
                return retained.ToArray();
            });
        }
    }
}

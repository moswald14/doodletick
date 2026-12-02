// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace DoodleverseMinerSetup
{
    internal sealed class Package
    {
        internal const string ZipResource = "Doodleverse-Miner.zip";
        internal const string UninstallerResource = "Doodleverse-Miner-Uninstaller.exe";
        internal const string MinerFile = "Doodleverse-Miner.exe";
        internal const string UninstallerFile = "Uninstall-Doodleverse-Miner.exe";
        internal const string ReceiptFile = "provenance/bundle.json";
        internal const string InstallMarker = ".doodleverse-installation";
        private const string ZipRoot = "Doodleverse-Miner/";
        private static readonly string[] RequiredFiles = {
            MinerFile, "Mine-Doodleverse.cmd", "Doodleverse-Paper-Wallet.html", "runtime/deno.exe",
            "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"
        };
        private static readonly Regex ReleasePattern = new Regex(@"\A([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})([a-z]?)\z");
        private static readonly Regex DigestPattern = new Regex(@"\A[0-9a-f]{64}\z");
        private static readonly Regex PathPart = new Regex(@"\A[a-zA-Z0-9_.-]+\z");
        private static readonly Regex ReservedName = new Regex(@"\A(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        internal readonly string Release;
        internal readonly Dictionary<string, string> Files;
        internal readonly string Marker;

        private Package(string release, Dictionary<string, string> files, string marker)
        {
            Release = release;
            Files = files;
            Marker = marker;
        }

        internal static int CompareReleases(string left, string right)
        {
            var a = ReleasePattern.Match(left);
            var b = ReleasePattern.Match(right);
            if (!a.Success || !b.Success) throw new InvalidDataException("The package version is invalid.");
            int comparison = new Version(a.Groups[1].Value).CompareTo(new Version(b.Groups[1].Value));
            if (comparison != 0) return comparison;
            string leftSuffix = a.Groups[2].Value;
            string rightSuffix = b.Groups[2].Value;
            // A stable release follows its prereleases.
            comparison = (leftSuffix.Length == 0).CompareTo(rightSuffix.Length == 0);
            return comparison == 0 ? String.CompareOrdinal(leftSuffix, rightSuffix) : comparison;
        }

        private static void ValidatePath(string name)
        {
            if (name.Length > 180 || name.Split('/').Any(part =>
                !PathPart.IsMatch(part) || part.EndsWith(".", StringComparison.Ordinal) || ReservedName.IsMatch(part)))
                throw new InvalidDataException("The package contains an invalid Windows file path.");
        }

        private static string FilePath(string directory, string relative)
        {
            return Path.Combine(directory, relative.Replace('/', Path.DirectorySeparatorChar));
        }

        internal static FileAttributes? Attributes(string path)
        {
            try { return File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        internal static void RequireUnlinked(string path)
        {
            for (string part = Path.GetFullPath(path); part != null; part = Path.GetDirectoryName(part))
            {
                var attributes = Attributes(part);
                if (attributes.HasValue && (attributes.Value & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Setup cannot use a linked file or folder at " + part);
            }
        }

        private static string Hash(Stream stream)
        {
            using (var sha = SHA256.Create())
                return Hex(sha.ComputeHash(stream));
        }

        private static string Hex(byte[] digest)
        {
            return BitConverter.ToString(digest).Replace("-", "").ToLowerInvariant();
        }

        private static string ExtractOrHash(ZipArchiveEntry entry, string file, byte[] buffer)
        {
            using (var stream = entry.Open())
            using (var sha = SHA256.Create())
            using (Stream output = file == null ? Stream.Null : new FileStream(file, FileMode.CreateNew, FileAccess.Write))
            {
                long remaining = entry.Length;
                int count;
                while ((count = stream.Read(buffer, 0, buffer.Length)) > 0)
                {
                    remaining -= count;
                    if (remaining < 0) throw new InvalidDataException("A package file exceeds its declared size.");
                    sha.TransformBlock(buffer, 0, count, buffer, 0);
                    output.Write(buffer, 0, count);
                }
                if (remaining != 0) throw new InvalidDataException("A package file is incomplete.");
                sha.TransformFinalBlock(buffer, 0, 0);
                return Hex(sha.Hash);
            }
        }

        private static string FileHash(string path)
        {
            RequireUnlinked(path);
            using (var stream = File.OpenRead(path)) return Hash(stream);
        }

        private static byte[] ReadSmall(Stream stream, long size)
        {
            if (size < 1 || size > 256 * 1024) throw new InvalidDataException("The package receipt is invalid.");
            var bytes = new byte[(int)size];
            int offset = 0;
            while (offset < bytes.Length)
            {
                int count = stream.Read(bytes, offset, bytes.Length - offset);
                if (count == 0) throw new InvalidDataException("The package receipt is incomplete.");
                offset += count;
            }
            if (stream.ReadByte() != -1) throw new InvalidDataException("The package receipt size is invalid.");
            return bytes;
        }

        private static Package ReadReceipt(byte[] bytes, string release, string marker, string uninstallerHash)
        {
            var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(bytes));
            object version, inventory;
            if (data == null || !data.TryGetValue("release", out version) || !Object.Equals(version, release) ||
                !data.TryGetValue("filesSha256", out inventory))
                throw new InvalidDataException("The bundle receipt does not match version " + release + ".");
            var checksums = inventory as Dictionary<string, object>;
            if (checksums == null || checksums.Count > 2000) throw new InvalidDataException("The package inventory is invalid.");
            var files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in checksums)
            {
                ValidatePath(file.Key);
                string hash = file.Value as string;
                if (hash == null || !DigestPattern.IsMatch(hash) || files.ContainsKey(file.Key))
                    throw new InvalidDataException("The package inventory contains an invalid checksum or duplicate path.");
                files.Add(file.Key, hash);
            }
            bool missingGpuWorker = CompareReleases(release, "0.19.13b") >= 0 &&
                (!files.ContainsKey("Doodleverse-Gpu.exe") || !files.ContainsKey("doodleverse-core/windows/desktop-gpu-round.mjs"));
            if (!RequiredFiles.All(files.ContainsKey) || missingGpuWorker || files.ContainsKey(ReceiptFile) ||
                files.ContainsKey(InstallMarker) || files.ContainsKey(UninstallerFile))
                throw new InvalidDataException("The desktop miner package inventory is incomplete or reserved.");
            using (var receipt = new MemoryStream(bytes)) files.Add(ReceiptFile, Hash(receipt));
            if (uninstallerHash != null) files.Add(UninstallerFile, uninstallerHash);
            if (marker != null)
                using (var markerBytes = new MemoryStream(Encoding.UTF8.GetBytes(marker))) files.Add(InstallMarker, Hash(markerBytes));
            foreach (string name in files.Keys)
                for (int slash = name.LastIndexOf('/'); slash >= 0; slash = name.LastIndexOf('/', slash - 1))
                    if (files.ContainsKey(name.Substring(0, slash)))
                        throw new InvalidDataException("A package path is used for both a file and a directory.");
            return new Package(release, files, marker);
        }

        internal static void VerifyZip(Stream input, string release, string stage = null)
        {
            CompareReleases(release, release);
            using (var archive = new ZipArchive(input, ZipArchiveMode.Read, true))
            {
                if (archive.Entries.Count > 2001) throw new InvalidDataException("The package contains too many files.");
                var entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
                long size = 0;
                foreach (var entry in archive.Entries)
                {
                    if (!entry.FullName.StartsWith(ZipRoot, StringComparison.Ordinal))
                        throw new InvalidDataException("The ZIP must contain a single Doodleverse-Miner folder.");
                    string relative = entry.FullName.Substring(ZipRoot.Length);
                    ValidatePath(relative);
                    if (entries.ContainsKey(relative) || entry.Length > 450000000 || (size += entry.Length) > 1000000000)
                        throw new InvalidDataException("The package exceeds its size or file bounds.");
                    entries.Add(relative, entry);
                }
                ZipArchiveEntry receiptEntry;
                if (!entries.TryGetValue(ReceiptFile, out receiptEntry))
                    throw new InvalidDataException("The desktop miner bundle receipt is missing.");
                Package receipt;
                using (var stream = receiptEntry.Open()) receipt = ReadReceipt(ReadSmall(stream, receiptEntry.Length), release, null, null);
                if (receipt.Files.Count != entries.Count) throw new InvalidDataException("The ZIP inventory does not match the bundle receipt.");
                var buffer = new byte[81920];
                foreach (var file in receipt.Files)
                {
                    ZipArchiveEntry entry;
                    if (!entries.TryGetValue(file.Key, out entry))
                        throw new InvalidDataException("The ZIP is missing a file listed in its receipt.");
                    string target = null;
                    if (stage != null)
                    {
                        target = FilePath(stage, file.Key);
                        RequireUnlinked(target);
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                    }
                    if (ExtractOrHash(entry, target, buffer) != file.Value)
                        throw new InvalidDataException("A miner package file failed its checksum.");
                }
            }
        }

        internal static Package Stage(Stream zip, Stream uninstaller, string release, string directory)
        {
            VerifyZip(zip, release, directory);
            string executable = FilePath(directory, UninstallerFile);
            using (var output = new FileStream(executable, FileMode.CreateNew, FileAccess.Write)) uninstaller.CopyTo(output);
            string marker = release + "\n" + FileHash(FilePath(directory, ReceiptFile)) + "\n" + FileHash(executable) + "\n";
            File.WriteAllText(FilePath(directory, InstallMarker), marker, new UTF8Encoding(false));
            return ReadInstalled(directory);
        }

        internal static Package ReadInstalled(string directory)
        {
            string markerPath = FilePath(directory, InstallMarker);
            RequireUnlinked(markerPath);
            if (!File.Exists(markerPath)) throw new IOException("This folder does not contain an installation managed by Doodleverse Miner Setup.");
            string marker;
            using (var stream = File.OpenRead(markerPath))
            {
                if (stream.Length > 256) throw new InvalidDataException("The existing installation marker is invalid.");
                marker = Encoding.UTF8.GetString(ReadSmall(stream, stream.Length));
            }
            string[] lines = marker.Split('\n');
            if (lines.Length != 4 || lines[3].Length != 0 || !ReleasePattern.IsMatch(lines[0]) ||
                !DigestPattern.IsMatch(lines[1]) || !DigestPattern.IsMatch(lines[2]))
                throw new InvalidDataException("The existing installation marker is invalid.");
            string path = FilePath(directory, ReceiptFile);
            RequireUnlinked(path);
            byte[] bytes;
            using (var stream = File.OpenRead(path)) bytes = ReadSmall(stream, stream.Length);
            using (var stream = new MemoryStream(bytes))
                if (Hash(stream) != lines[1]) throw new InvalidDataException("The existing installation receipt has changed.");
            return ReadReceipt(bytes, lines[0], marker, lines[2]);
        }

        internal bool ContainsOnlyProgramFiles(string directory)
        {
            var expectedFolders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in Files.Keys)
                for (int slash = file.LastIndexOf('/'); slash >= 0; slash = file.LastIndexOf('/', slash - 1))
                    expectedFolders.Add(file.Substring(0, slash));
            return ContainsOnlyProgramFiles(directory, "", expectedFolders);
        }

        private bool ContainsOnlyProgramFiles(string directory, string prefix, HashSet<string> expectedFolders)
        {
            foreach (var path in Directory.EnumerateFileSystemEntries(directory))
            {
                string relative = prefix + Path.GetFileName(path);
                var attributes = File.GetAttributes(path);
                if ((attributes & FileAttributes.ReparsePoint) != 0) return false;
                if ((attributes & FileAttributes.Directory) != 0)
                {
                    if (!expectedFolders.Contains(relative) || !ContainsOnlyProgramFiles(path, relative + "/", expectedFolders)) return false;
                }
                else
                {
                    string hash;
                    if (!Files.TryGetValue(relative, out hash) || FileHash(path) != hash) return false;
                }
            }
            return true;
        }
    }
}

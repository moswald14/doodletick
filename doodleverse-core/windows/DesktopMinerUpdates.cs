// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Runtime.Serialization.Json;
using System.Security;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;
using Microsoft.Win32.SafeHandles;

namespace DoodleverseMiner
{
    internal sealed class MinerUpdateException : Exception
    {
        internal MinerUpdateException(string message) : base(message) { }
    }

    internal sealed class MinerUpdate
    {
        private const string Repository = "https://github.com/moswald14/doodletick";
        internal readonly System.Version Number;
        internal readonly string Version, FileName, Sha256;
        internal readonly Uri ReleasePage, DownloadUri;
        internal readonly long Length;

        internal MinerUpdate(System.Version number, long length, string sha256)
        {
            Number = number;
            Version = number.ToString(3) + "b";
            FileName = SetupName(Version);
            string tag = "windows-" + Version;
            ReleasePage = new Uri(Repository + "/releases/tag/" + tag);
            DownloadUri = new Uri(Repository + "/releases/download/" + tag + "/" + FileName);
            Length = length;
            Sha256 = sha256;
        }

        internal static string SetupName(string version)
        {
            return "Doodleverse-Miner-" + version + "-win-x64-setup.exe";
        }
    }

    internal static class DesktopMinerUpdates
    {
        internal const string CurrentVersion = "0.19.14b";
        private const string ReleasesFeed = "https://api.github.com/repos/moswald14/doodletick/releases";
        private const string TagPrefix = "windows-";
        private const int ReleasesPerPage = 50;
        private const int MaxReleasePages = 8;
        private const int MaxFeedBytes = 8 * 1024 * 1024;
        private const long MaxInstallerBytes = 1024L * 1024 * 1024;
        internal const int BufferBytes = 64 * 1024;
        private static readonly Regex BetaVersion = new Regex(@"\A(?:0|[1-9][0-9]{0,9})\.(?:0|[1-9][0-9]{0,9})\.(?:0|[1-9][0-9]{0,9})b\z");
        private static readonly Regex Sha256Digest = new Regex(@"\Asha256:[0-9a-fA-F]{64}\z");
        private static readonly Regex AssetPath = new Regex(@"\A/github-production-release-asset(?:-[0-9a-f]{6})?/");
        private static readonly System.Version Installed = ParseBetaVersion(CurrentVersion);
        private static readonly HttpClient GitHub = new HttpClient(new HttpClientHandler {
            AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false,
            SslProtocols = SslProtocols.Tls12
        }) { Timeout = TimeSpan.FromSeconds(30) };

        internal static Task<MinerUpdate> CheckAsync(CancellationToken cancellation, HttpClient client = null)
        {
            return WithDeadlineAsync(TimeSpan.FromSeconds(25), cancellation, "Could not read the Windows miner releases from GitHub.",
                async token => {
                    MinerUpdate newest = null;
                    for (int page = 1; page <= MaxReleasePages; page++)
                    {
                        string query = String.Format(CultureInfo.InvariantCulture, "?per_page={0}&page={1}", ReleasesPerPage, page);
                        using (var response = await GetAsync(client ?? GitHub, new Uri(ReleasesFeed + query), true, token).ConfigureAwait(false))
                        using (var bytes = new MemoryStream())
                        {
                            RequireSuccess(response, "GitHub could not provide the Windows miner releases.");
                            await CopyBodyAsync(response, bytes, MaxFeedBytes, token).ConfigureAwait(false);
                            int count;
                            var found = ReadPage(bytes.ToArray(), newest == null ? Installed : newest.Number, out count);
                            token.ThrowIfCancellationRequested();
                            if (found != null) newest = found;
                            if (count < ReleasesPerPage) return newest;
                        }
                    }
                    throw new MinerUpdateException("GitHub returned more release pages than the miner can check.");
                });
        }

        internal static Task<VerifiedMinerInstaller> DownloadAsync(MinerUpdate update, CancellationToken cancellation, HttpClient client = null)
        {
            if (update == null || update.Number <= Installed || update.Length <= 0 || update.Length > MaxInstallerBytes ||
                !Sha256Digest.IsMatch("sha256:" + update.Sha256))
                throw new MinerUpdateException("Choose a newer Windows miner release with a verified setup download.");

            return WithDeadlineAsync(TimeSpan.FromMinutes(15), cancellation, "Could not download or prepare the Windows installer.",
                async token => {
                    string directory = Path.Combine(Path.GetTempPath(), "Doodleverse-Miner-update-" + Guid.NewGuid().ToString("N"));
                    var installer = new VerifiedMinerInstaller(update, Path.Combine(directory, update.FileName));
                    try
                    {
                        using (var response = await GetInstallerResponseAsync(client ?? GitHub, update.DownloadUri, token).ConfigureAwait(false))
                        {
                            RequireSuccess(response, "GitHub could not provide the Windows installer.");
                            long? responseLength = response.Content.Headers.ContentLength;
                            if (responseLength.HasValue && responseLength.Value != update.Length)
                                throw new MinerUpdateException("The installer size differs from the GitHub release.");

                            Directory.CreateDirectory(directory);
                            using (var partial = new FileStream(installer.PartialPath, FileMode.CreateNew, FileAccess.ReadWrite,
                                FileShare.None, BufferBytes, true))
                            {
                                await CopyBodyAsync(response, partial, update.Length, token).ConfigureAwait(false);
                                partial.Position = 0;
                                await VerifyAsync(partial, update, token).ConfigureAwait(false);
                            }
                        }
                        token.ThrowIfCancellationRequested();
                        MarkInternetDownload(installer.PartialPath, update);
                        File.Move(installer.PartialPath, installer.SetupPath);
                        token.ThrowIfCancellationRequested();
                        return installer;
                    }
                    catch
                    {
                        installer.Dispose();
                        throw;
                    }
                });
        }

        internal static MinerUpdate ReadPage(byte[] bytes, System.Version installed, out int count)
        {
            if (bytes.Length > MaxFeedBytes) throw InvalidFeed();
            var quotas = new XmlDictionaryReaderQuotas {
                MaxDepth = 32, MaxNameTableCharCount = 128 * 1024,
                MaxStringContentLength = MaxFeedBytes, MaxArrayLength = 4096, MaxBytesPerRead = BufferBytes
            };
            var document = new XmlDocument { XmlResolver = null };
            using (var json = JsonReaderWriterFactory.CreateJsonReader(bytes, 0, bytes.Length, new UTF8Encoding(false, true), quotas, null))
                document.Load(json);
            var root = document.DocumentElement;
            if (root == null || root.GetAttribute("type") != "array" || root.ChildNodes.Count > ReleasesPerPage)
                throw InvalidFeed();

            count = root.ChildNodes.Count;
            MinerUpdate newest = null;
            foreach (XmlElement release in root.ChildNodes)
            {
                if (release.GetAttribute("type") != "object" || Text(release, "draft", "boolean") != "false") continue;
                string tag = Text(release, "tag_name", "string");
                if (tag == null || !tag.StartsWith(TagPrefix, StringComparison.Ordinal)) continue;
                var number = ParseBetaVersion(tag.Substring(TagPrefix.Length));
                if (number == null || number <= installed || (newest != null && number <= newest.Number)) continue;

                var assets = Field(release, "assets", "array");
                if (assets == null) continue;
                var candidate = ReadInstaller(assets, number);
                if (candidate != null) newest = candidate;
            }
            return newest;
        }

        private static MinerUpdate ReadInstaller(XmlElement assets, System.Version number)
        {
            string expectedName = MinerUpdate.SetupName(number.ToString(3) + "b");
            XmlElement match = null;
            foreach (XmlElement asset in assets.ChildNodes)
            {
                if (Text(asset, "name", "string") != expectedName) continue;
                if (match != null) return null;
                match = asset;
            }
            if (match == null || Text(match, "state", "string") != "uploaded") return null;

            long length;
            string digest = Text(match, "digest", "string");
            if (!Int64.TryParse(Text(match, "size", "number"), NumberStyles.None, CultureInfo.InvariantCulture, out length) ||
                length <= 0 || length > MaxInstallerBytes || digest == null || !Sha256Digest.IsMatch(digest)) return null;
            var update = new MinerUpdate(number, length, digest.Substring("sha256:".Length));
            return Text(match, "browser_download_url", "string") == update.DownloadUri.AbsoluteUri ? update : null;
        }

        private static System.Version ParseBetaVersion(string text)
        {
            System.Version number;
            return BetaVersion.IsMatch(text) && System.Version.TryParse(text.Substring(0, text.Length - 1), out number) ? number : null;
        }

        private static string Text(XmlElement parent, string name, string type)
        {
            var field = Field(parent, name, type);
            return field == null ? null : field.InnerText;
        }

        private static XmlElement Field(XmlElement parent, string name, string type)
        {
            var fields = parent.SelectNodes(name);
            var field = fields.Count == 1 ? (XmlElement)fields[0] : null;
            return field != null && field.GetAttribute("type") == type ? field : null;
        }

        private static MinerUpdateException InvalidFeed()
        {
            return new MinerUpdateException("GitHub returned invalid Windows miner release information.");
        }

        private static async Task<HttpResponseMessage> GetAsync(HttpClient client, Uri uri, bool metadata, CancellationToken cancellation)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Get, uri))
            {
                request.Headers.UserAgent.ParseAdd("Doodleverse-Miner/" + CurrentVersion);
                if (metadata)
                {
                    request.Headers.Accept.ParseAdd("application/vnd.github+json");
                    request.Headers.Add("X-GitHub-Api-Version", "2026-03-10");
                }
                return await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation).ConfigureAwait(false);
            }
        }

        private static async Task<HttpResponseMessage> GetInstallerResponseAsync(HttpClient client, Uri origin, CancellationToken cancellation)
        {
            var response = await GetAsync(client, origin, false, cancellation).ConfigureAwait(false);
            int status = (int)response.StatusCode;
            if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308) return response;
            Uri target;
            using (response)
            {
                target = response.Headers.Location;
                if (!IsGitHubReleaseAsset(target))
                    throw new MinerUpdateException("GitHub redirected the installer to an unexpected download address.");
            }
            // A release URL can lead to one GitHub asset host. HTTP redirects stay disabled there as well.
            return await GetAsync(client, target, false, cancellation).ConfigureAwait(false);
        }

        private static bool IsGitHubReleaseAsset(Uri target)
        {
            return target != null && target.IsAbsoluteUri && target.Scheme == Uri.UriSchemeHttps && target.IsDefaultPort &&
                target.UserInfo.Length == 0 && target.Fragment.Length == 0 &&
                (target.Host == "release-assets.githubusercontent.com" || target.Host == "objects.githubusercontent.com") &&
                AssetPath.IsMatch(target.AbsolutePath);
        }

        private static void RequireSuccess(HttpResponseMessage response, string message)
        {
            IEnumerable<string> remaining;
            if ((int)response.StatusCode == 429 || (response.StatusCode == HttpStatusCode.Forbidden &&
                (response.Headers.RetryAfter != null || (response.Headers.TryGetValues("X-RateLimit-Remaining", out remaining) &&
                remaining.Contains("0")))))
                throw new MinerUpdateException("GitHub is limiting update checks. Try again later.");
            if (response.StatusCode != HttpStatusCode.OK || response.Content == null) throw new MinerUpdateException(message);
        }

        private static async Task CopyBodyAsync(HttpResponseMessage response, Stream destination, long limit, CancellationToken cancellation)
        {
            if (response.Content.Headers.ContentLength > limit || response.Content.Headers.ContentEncoding.Count != 0)
                throw new MinerUpdateException("The GitHub response exceeded the expected size or used an unexpected encoding.");
            // Closing the response also cancels an in-progress network read on .NET Framework.
            using (cancellation.Register(response.Dispose))
            using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
            {
                byte[] buffer = new byte[BufferBytes];
                long total = 0;
                int count;
                while ((count = await input.ReadAsync(buffer, 0, buffer.Length, cancellation).ConfigureAwait(false)) != 0)
                {
                    total += count;
                    if (total > limit) throw new MinerUpdateException("The GitHub response exceeded the expected size.");
                    await destination.WriteAsync(buffer, 0, count, cancellation).ConfigureAwait(false);
                }
            }
        }

        internal static async Task VerifyAsync(FileStream file, MinerUpdate update, CancellationToken cancellation)
        {
            if (file.Length != update.Length) throw new MinerUpdateException("The installer size differs from the GitHub release.");
            using (var hash = SHA256.Create())
            {
                byte[] buffer = new byte[BufferBytes];
                int count;
                while ((count = await file.ReadAsync(buffer, 0, buffer.Length, cancellation).ConfigureAwait(false)) != 0)
                    hash.TransformBlock(buffer, 0, count, null, 0);
                cancellation.ThrowIfCancellationRequested();
                hash.TransformFinalBlock(buffer, 0, 0);
                string digest = BitConverter.ToString(hash.Hash).Replace("-", "");
                if (!String.Equals(digest, update.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new MinerUpdateException("The installer failed its GitHub SHA-256 check.");
            }
        }

        private static async Task<T> WithDeadlineAsync<T>(TimeSpan timeout, CancellationToken cancellation, string message,
            Func<CancellationToken, Task<T>> action)
        {
            using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation))
            {
                deadline.CancelAfter(timeout);
                try
                {
                    deadline.Token.ThrowIfCancellationRequested();
                    return await action(deadline.Token).ConfigureAwait(false);
                }
                catch (Exception error)
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (deadline.IsCancellationRequested || error is OperationCanceledException)
                        throw new MinerUpdateException("The GitHub update request timed out. Try again later.");
                    if (error is HttpRequestException || error is XmlException || error is DecoderFallbackException || IsFileError(error))
                        throw new MinerUpdateException(message);
                    throw;
                }
            }
        }

        internal static bool IsFileError(Exception error)
        {
            return error is IOException || error is UnauthorizedAccessException || error is SecurityException ||
                error is Win32Exception || error is CryptographicException || error is NotSupportedException;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(string fileName, uint access, uint sharing, IntPtr security,
            uint disposition, uint flags, IntPtr template);

        private static void MarkInternetDownload(string path, MinerUpdate update)
        {
            const uint write = 0x40000000, createAlways = 2, normal = 0x80;
            // .NET Framework paths cannot name alternate data streams. Preserve Windows' internet-file checks.
            using (var handle = CreateFileW(path + ":Zone.Identifier", write, 0, IntPtr.Zero, createAlways, normal, IntPtr.Zero))
            {
                if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
                using (var zone = new FileStream(handle, FileAccess.Write))
                {
                    byte[] bytes = Encoding.ASCII.GetBytes("[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=" +
                        update.ReleasePage.AbsoluteUri + "\r\nHostUrl=" + update.DownloadUri.AbsoluteUri + "\r\n");
                    zone.Write(bytes, 0, bytes.Length);
                }
            }
        }
    }

    internal sealed class VerifiedMinerInstaller : IDisposable
    {
        private readonly MinerUpdate update;
        internal readonly string SetupPath, PartialPath;
        private bool launched, disposed;

        internal VerifiedMinerInstaller(MinerUpdate update, string setupPath)
        {
            this.update = update;
            SetupPath = setupPath;
            PartialPath = setupPath + ".part";
        }

        internal async Task<bool> LaunchAsync(CancellationToken cancellation, Func<bool> canLaunch)
        {
            if (canLaunch == null) throw new ArgumentNullException("canLaunch");
            if (disposed || launched) return false;
            cancellation.ThrowIfCancellationRequested();
            try
            {
                // The read lock keeps the checked file in place through the normal Windows shell launch.
                using (var file = new FileStream(SetupPath, FileMode.Open, FileAccess.Read, FileShare.Read, DesktopMinerUpdates.BufferBytes, true))
                {
                    await DesktopMinerUpdates.VerifyAsync(file, update, cancellation);
                    cancellation.ThrowIfCancellationRequested();
                    if (disposed || launched || !canLaunch()) return false;

                    var start = new ProcessStartInfo(SetupPath) {
                        UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(SetupPath)
                    };
                    using (var process = Process.Start(start))
                    {
                        if (process == null) throw new MinerUpdateException("Windows did not open the installer.");
                        launched = true;
                    }
                    return true;
                }
            }
            catch (Win32Exception error)
            {
                if (error.NativeErrorCode == 1223) throw new MinerUpdateException("Windows setup was canceled.");
                throw new MinerUpdateException("Windows could not open the verified installer.");
            }
            catch (Exception error)
            {
                if (DesktopMinerUpdates.IsFileError(error)) throw new MinerUpdateException("Windows could not open the verified installer.");
                throw;
            }
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            if (launched) return;
            try
            {
                File.Delete(PartialPath);
                File.Delete(SetupPath);
                Directory.Delete(Path.GetDirectoryName(SetupPath));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (SecurityException) { }
        }
    }
}

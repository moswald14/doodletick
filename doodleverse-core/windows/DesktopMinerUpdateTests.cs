// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace DoodleverseMiner
{
    internal static class DesktopMinerUpdateTests
    {
        private const string Feed = "https://api.github.com/repos/moswald14/doodletick/releases?per_page=50&page=";
        private const string Repository = "https://github.com/moswald14/doodletick/releases";
        private const string CdnUrl = "https://release-assets.githubusercontent.com/github-production-release-asset-2e65be/123/file?fixture=1";
        private const string DefaultCdnUrl = "https://release-assets.githubusercontent.com/github-production-release-asset/123/asset?fixture=1";
        private const string Digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        private static readonly Version InstalledVersion = Version.Parse(DesktopMinerUpdates.CurrentVersion.TrimEnd('b'));
        private static readonly string TestVersion = FutureVersion(1);

        private static string FutureVersion(int builds)
        {
            return new Version(InstalledVersion.Major, InstalledVersion.Minor, InstalledVersion.Build + builds).ToString(3) + "b";
        }

        private static void Require(bool condition, string message)
        {
            if (!condition) throw new InvalidOperationException(message);
        }

        private static void Reject(Action action, string reason)
        {
            try { action(); }
            catch (MinerUpdateException error)
            {
                Require(error.Message.Contains(reason), "Unexpected update error: " + error.Message);
                return;
            }
            throw new InvalidOperationException("The updater accepted a fixture that should fail.");
        }

        private static string SetupName(string version)
        {
            return "Doodleverse-Miner-" + version + "-win-x64-setup.exe";
        }

        private static string InstallerUrl(string version)
        {
            return Repository + "/download/windows-" + version + "/" + SetupName(version);
        }

        private static string Asset(string version, string name = null, string url = null,
            string digest = "\"sha256:" + Digest + "\"", string state = "uploaded", string size = "3")
        {
            return "{\"name\":\"" + (name ?? SetupName(version)) + "\",\"browser_download_url\":\"" +
                (url ?? InstallerUrl(version)) + "\",\"size\":" + size + ",\"state\":\"" + state + "\",\"digest\":" + digest + "}";
        }

        private static string Release(string version, string asset = null, string tag = null, string draft = "false")
        {
            return "{\"tag_name\":\"" + (tag ?? "windows-" + version) + "\",\"draft\":" + draft +
                ",\"prerelease\":true,\"assets\":[" + (asset ?? Asset(version)) + "]}";
        }

        private static MinerUpdate Find(params string[] releases)
        {
            byte[] json = Encoding.UTF8.GetBytes("[" + String.Join(",", releases) + "]");
            int count;
            var update = DesktopMinerUpdates.ReadPage(json, InstalledVersion, out count);
            Require(count == releases.Length, "Release page length was incorrect.");
            return update;
        }

        private static MinerUpdate CheckReleaseSelection()
        {
            Require(Find(Release("0.19.10b"), Release(DesktopMinerUpdates.CurrentVersion)) == null, "An installed or older release was selected.");
            Require(Find(Release("0.19.99b"), Release("0.19.100b"), Release("0.19.11b")).Version == "0.19.100b",
                "Release ordering must compare numbers independently of list order.");
            Require(Find(Release("0.19.99b"), Release("0.20.0b")).Version == "0.20.0b",
                "Later Windows beta version components must compare numerically.");
            Require(Find(
                Release("0.19.22b", draft: "true"),
                Release("0.19.23b", draft: "\"false\""),
                Release("0.19.24b", tag: "0.19.24b"),
                Release("0.19.25b", tag: "windows-0.19.25b "),
                Release("0.19.028b"),
                Release("0.19.2147483648b"),
                Release("0.19.29b", Asset("0.19.29b", name: "Doodleverse-Miner-win-arm64-setup.exe")),
                Release("0.19.30b", Asset("0.19.30b", url: InstallerUrl("0.19.30b").Replace("moswald14", "another-owner"))),
                Release("0.19.31b", Asset("0.19.31b", url: InstallerUrl("0.19.31b") + "?redirect=fixture")),
                Release("0.19.32b", Asset("0.19.32b", digest: "\"sha256:abc\"")),
                Release("0.19.33b", Asset("0.19.33b", size: "0")),
                Release("0.19.34b", Asset("0.19.34b", size: "1073741825")),
                Release("0.19.35b", Asset("0.19.35b", size: "\"3\"")),
                Release("0.19.36b", Asset("0.19.36b", digest: "null")),
                Release("0.19.37b", Asset("0.19.37b", state: "new")),
                Release("0.19.38b", Asset("0.19.38b") + "," + Asset("0.19.38b"))) == null,
                "The updater accepted a draft, unsupported tag, or unverified installer.");
            var update = Find(Release(TestVersion));
            Require(update.Version == TestVersion && update.FileName == SetupName(TestVersion) &&
                update.ReleasePage.AbsoluteUri == Repository + "/tag/windows-" + TestVersion,
                "The published Windows beta must use its official release page and x64 installer name.");
            return update;
        }

        private sealed class GitHubFixture : HttpMessageHandler
        {
            private readonly Queue<Func<HttpRequestMessage, HttpResponseMessage>> responses;

            internal GitHubFixture(params Func<HttpRequestMessage, HttpResponseMessage>[] responses)
            {
                this.responses = new Queue<Func<HttpRequestMessage, HttpResponseMessage>>(responses);
            }

            internal void RequireComplete()
            {
                Require(responses.Count == 0, "An expected GitHub request was skipped.");
            }

            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellation)
            {
                Require(request.Method == HttpMethod.Get && !request.Headers.Contains("Authorization") &&
                    !request.Headers.Contains("Cookie") && request.Content == null, "Update requests must be anonymous public GETs.");
                Require(responses.Count != 0, "An unexpected update request was attempted.");
                cancellation.ThrowIfCancellationRequested();
                return Task.FromResult(responses.Dequeue()(request));
            }
        }

        private static Func<HttpRequestMessage, HttpResponseMessage> Body(string url, string content, int? reportedLength = null)
        {
            return request => {
                Require(request.RequestUri.AbsoluteUri == url, "The updater requested the wrong download address.");
                var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Encoding.UTF8.GetBytes(content)) };
                if (reportedLength.HasValue) response.Content.Headers.ContentLength = reportedLength.Value;
                return response;
            };
        }

        private static Func<HttpRequestMessage, HttpResponseMessage> Redirect(string url, string target)
        {
            return request => {
                Require(request.RequestUri.AbsoluteUri == url, "The updater requested the wrong redirect address.");
                var response = new HttpResponseMessage(HttpStatusCode.Redirect);
                response.Headers.Location = new Uri(target, UriKind.RelativeOrAbsolute);
                return response;
            };
        }

        private static void CheckFeedRequests()
        {
            string firstPage = "[" + String.Join(",", Enumerable.Repeat(Release("0.19.9b"), 49)
                .Concat(new[] { Release(TestVersion) })) + "]";
            string later = FutureVersion(2);
            string lastPage = "[" + Release(later) + "]";
            var fixture = new GitHubFixture(Body(Feed + "1", firstPage), Body(Feed + "2", lastPage));
            using (var client = new HttpClient(fixture))
            {
                Require(DesktopMinerUpdates.CheckAsync(CancellationToken.None, client).GetAwaiter().GetResult().Version == later,
                    "The updater did not compare releases across pages.");
                fixture.RequireComplete();
            }

            using (var client = new HttpClient(new GitHubFixture()))
            using (var cancellation = new CancellationTokenSource())
            {
                cancellation.Cancel();
                try { DesktopMinerUpdates.CheckAsync(cancellation.Token, client).GetAwaiter().GetResult(); }
                catch (OperationCanceledException) { return; }
                throw new InvalidOperationException("Update checks must honor caller cancellation.");
            }
        }

        private static void CheckDownloadAndLaunchGuard(MinerUpdate update, string cdn)
        {
            var fixture = new GitHubFixture(Redirect(InstallerUrl(TestVersion), cdn), Body(cdn, "abc"));
            using (var client = new HttpClient(fixture))
            {
                string prepared;
                using (var installer = DesktopMinerUpdates.DownloadAsync(update, CancellationToken.None, client).GetAwaiter().GetResult())
                {
                    fixture.RequireComplete();
                    prepared = installer.SetupPath;
                    Require(File.ReadAllText(prepared) == "abc" && !File.Exists(installer.PartialPath),
                        "The verified payload must replace its partial download.");
                    int prompts = 0;
                    Require(!installer.LaunchAsync(CancellationToken.None, () => { prompts++; return false; }).GetAwaiter().GetResult() && prompts == 1,
                        "A negative consent or active mining must prevent Windows setup from opening.");

                    File.WriteAllText(prepared, "abd");
                    Reject(() => installer.LaunchAsync(CancellationToken.None, () => { prompts++; return false; }).GetAwaiter().GetResult(),
                        "SHA-256");
                    Require(prompts == 1, "A changed file must fail verification before asking to launch.");
                }
                Require(!Directory.Exists(Path.GetDirectoryName(prepared)), "A verified file declined by the user was left behind.");
            }
        }

        private static void RejectDownload(MinerUpdate update, string reason, params Func<HttpRequestMessage, HttpResponseMessage>[] responses)
        {
            var fixture = new GitHubFixture(responses);
            using (var client = new HttpClient(fixture))
            {
                Reject(() => DesktopMinerUpdates.DownloadAsync(update, CancellationToken.None, client).GetAwaiter().GetResult().Dispose(), reason);
                fixture.RequireComplete();
            }
        }

        internal static void Run()
        {
            MinerUpdate update = CheckReleaseSelection();
            CheckFeedRequests();
            CheckDownloadAndLaunchGuard(update, CdnUrl);
            CheckDownloadAndLaunchGuard(update, DefaultCdnUrl);

            string origin = InstallerUrl(TestVersion);
            foreach (string target in new[] { "/repo/redirect", "http://release-assets.githubusercontent.com/github-production-release-asset-2e65be/file",
                CdnUrl.Replace("release-assets.githubusercontent.com", "release-assets.githubusercontent.com.example.test"),
                CdnUrl.Replace("githubusercontent.com", "githubusercontent.com:444"), CdnUrl.Replace("https://", "https://name@"),
                CdnUrl + "#fragment", CdnUrl.Replace("/github-production-release-asset-2e65be/", "/other-path/"),
                CdnUrl.Replace("-2e65be/", "-unexpected/") })
                RejectDownload(update, "unexpected download address", Redirect(origin, target));
            RejectDownload(update, "could not provide", Redirect(origin, CdnUrl), Redirect(CdnUrl, CdnUrl + "&again=1"));
            RejectDownload(update, "size differs", Body(origin, "ab"));
            RejectDownload(update, "size differs", Body(origin, "ab", 3));
            RejectDownload(update, "exceeded the expected size", Body(origin, "abcd", 3));
            RejectDownload(update, "SHA-256", Body(origin, "abd"));
            RejectDownload(new MinerUpdate(InstalledVersion, 3, Digest), "newer Windows miner release");
            Console.WriteLine("Passed Windows update selection, pinned download addresses, integrity, cleanup, cancellation, and launch guard checks.");
        }
    }
}

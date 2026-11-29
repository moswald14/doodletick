// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DoodleverseMiner
{
    internal static class DesktopDvcWallet
    {
        private static DvcWalletWindow current;

        internal static void Show(IWin32Window owner, string keeperUrl, string action)
        {
            Uri origin = ParseKeeperOrigin(keeperUrl);
            if (current != null)
            {
                if (current.KeeperOrigin != origin)
                {
                    MessageBox.Show(owner, "Close the wallet window before choosing another Keeper port.",
                        "Doodleverse Wallet", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                current.OpenAction(action);
                if (current.WindowState == FormWindowState.Minimized) current.WindowState = FormWindowState.Normal;
                current.Activate();
                return;
            }

            string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Doodleverse", "wallet-webview2");
            var wallet = new DvcWalletWindow(origin, action, AppDomain.CurrentDomain.BaseDirectory, profile);
            wallet.FormClosed += (sender, args) => current = null;
            current = wallet;
            try { wallet.Show(owner); }
            catch
            {
                current = null;
                wallet.Dispose();
                throw;
            }
        }

        internal static Uri ParseKeeperOrigin(string value)
        {
            Uri origin;
            if (!Uri.TryCreate(value, UriKind.Absolute, out origin) || origin.Scheme != Uri.UriSchemeHttp ||
                origin.Port < 1 || origin.Host != "127.0.0.1")
                throw new InvalidDataException("Choose the port of your local Keeper.");
            string address = MinerCommand.KeeperUrl(origin.Port);
            if (value != address && value != address + "/")
                throw new InvalidDataException("Choose the port of your local Keeper.");
            return origin;
        }
    }

    internal sealed class DvcWalletWindow : Form
    {
        private const string Page = "/scrypt-wallet.html";
        private const string ContentPolicy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
            "img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        private static readonly Dictionary<string, string> AssetTypes = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            { Page, "text/html; charset=utf-8" },
            { "/scrypt-wallet.css", "text/css; charset=utf-8" },
            { "/scrypt-wallet-ui.mjs", "text/javascript; charset=utf-8" },
            { "/scrypt-wallet-core.mjs", "text/javascript; charset=utf-8" },
            { "/scrypt-wallet-crypto.mjs", "text/javascript; charset=utf-8" },
            { "/dvc-core.mjs", "text/javascript; charset=utf-8" },
            { "/recipient-crypto.mjs", "text/javascript; charset=utf-8" },
            { "/logo.svg", "image/svg+xml" }
        };
        private static readonly Regex BackupName = new Regex(
            @"\ADoodleverse-(?:main|test|regtest)-[1-9A-HJ-NP-Za-km-z]{26,35}-encrypted-wallet(?: \([1-9][0-9]*\))?\.json\z",
            RegexOptions.CultureInvariant);

        // The packaged wallet owns every password, key, balance and payment form.
        // These changes only adapt its presentation and disable fetch redirects in this window.
        private const string WindowScript = @"
(() => {
  if (window !== top || location.pathname !== '/scrypt-wallet.html') return;
  const fetchLocal = window.fetch.bind(window);
  window.fetch = (resource, options) => fetchLocal(resource, { ...options, redirect: 'error' });
  document.addEventListener('DOMContentLoaded', () => {
    const byId = id => document.getElementById(id);
    const intro = document.querySelector('.intro');
    const sendSection = byId('send-section');
    const receiveSection = byId('receive-section');
    const unlockForm = byId('unlock-wallet-form');
    document.querySelector('header').hidden = true;
    intro.querySelector('.eyebrow').hidden = true;
    intro.style.paddingTop = '0';
    intro.querySelector('h1').style.fontSize = '36px';
    byId('mine-link').hidden = true;
    document.querySelector('a[download]').closest('.restore').hidden = true;

    let previousFocus;
    function focusAction() {
      const send = location.hash === '#send';
      const field = send && !unlockForm.hidden ? byId('unlock-password')
        : send && !sendSection.hidden ? byId('send-address')
        : !send && !receiveSection.hidden ? byId('receiving-address') : null;
      if (field && field !== previousFocus && !field.disabled) {
        field.focus({ preventScroll: true });
        field.scrollIntoView({ block: 'center' });
      }
      previousFocus = field;
    }
    function showAction() {
      const send = location.hash === '#send';
      intro.querySelector('h1').textContent = send ? 'Send DVC' : 'Receive DVC';
      intro.querySelector('p:last-child').textContent = send
        ? 'Choose a wallet, unlock it and review the amount and network fee before sending.'
        : 'Create or restore a wallet to get a public address you can share to receive DVC.';
      sendSection.style.display = send ? '' : 'none';
      previousFocus = null;
      focusAction();
    }

    const focusObserver = new MutationObserver(focusAction);
    for (const element of [unlockForm, sendSection, receiveSection])
      focusObserver.observe(element, { attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('hashchange', showAction);
    showAction();
  }, { once: true });
})();
";

        private readonly string origin;
        private readonly string assetDirectory;
        private readonly string profileDirectory;
        private readonly Dictionary<string, byte[]> assets = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill, AllowExternalDrop = false, Visible = false };
        private readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
            Padding = new Padding(24), Text = "Opening your Windows wallet…" };
        private CoreWebView2 readyBrowser;
        private string action;

        internal Uri KeeperOrigin { get; private set; }

        internal DvcWalletWindow(Uri keeperOrigin, string action, string bundleDirectory, string profileDirectory)
        {
            KeeperOrigin = keeperOrigin;
            origin = DesktopDvcWallet.ParseKeeperOrigin(keeperOrigin.OriginalString).GetLeftPart(UriPartial.Authority);
            assetDirectory = Path.Combine(bundleDirectory, "keeper", "public");
            this.profileDirectory = profileDirectory;
            OpenAction(action);

            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            Size = new Size(850, 780);
            MinimumSize = new Size(530, 490);
            AutoScaleMode = AutoScaleMode.Dpi;
            BackColor = Color.FromArgb(18, 15, 25);
            ForeColor = Color.FromArgb(247, 237, 242);
            Font = new Font("Segoe UI", 10F);

            var help = new Label { Dock = DockStyle.Top, Height = 62, Padding = new Padding(14, 6, 14, 6),
                TextAlign = ContentAlignment.MiddleLeft, BackColor = Color.FromArgb(39, 27, 47),
                Text = "Keeper port " + KeeperOrigin.Port + ". Start Keeper to check balances or send DVC.\n" +
                    "To use an existing browser wallet here, restore its encrypted backup." };
            var content = new Panel { Dock = DockStyle.Fill };
            content.Controls.Add(view);
            content.Controls.Add(status);
            Controls.Add(content);
            Controls.Add(help);
            Shown += InitializeWallet;
            Resize += (sender, args) => {
                if (readyBrowser != null) view.Visible = WindowState != FormWindowState.Minimized;
            };
        }

        internal static string WalletPage(string origin, string action)
        {
            if (action != "send" && action != "receive") throw new ArgumentException("Choose Send DVC or Receive DVC.", "action");
            return origin + Page + "#" + action;
        }

        internal static bool AllowsNavigation(string origin, string uri)
        {
            return uri == WalletPage(origin, "send") || uri == WalletPage(origin, "receive");
        }

        internal static string LocalAssetPath(string origin, string uri, string method)
        {
            if (method != "GET" || uri == null || !uri.StartsWith(origin + "/", StringComparison.Ordinal)) return null;
            if (AllowsNavigation(origin, uri)) return Page;
            string path = uri.Substring(origin.Length);
            return AssetTypes.ContainsKey(path) ? path : null;
        }

        internal static bool AllowsKeeperRequest(string origin, string uri, string method)
        {
            return (method == "GET" && uri == origin + "/scrypt/status") ||
                (method == "POST" && (uri == origin + "/scrypt/wallet/balance" || uri == origin + "/scrypt/wallet/broadcast"));
        }

        internal static bool AllowsBackupDownload(string origin, string uri, string mimeType, string name)
        {
            string prefix = "blob:" + origin + "/";
            Guid blobId;
            return uri != null && uri.StartsWith(prefix, StringComparison.Ordinal) &&
                Guid.TryParseExact(uri.Substring(prefix.Length), "D", out blobId) &&
                mimeType == "application/json" && !string.IsNullOrEmpty(name) && BackupName.IsMatch(name);
        }

        internal void OpenAction(string nextAction)
        {
            string page = WalletPage(origin, nextAction);
            if (action == nextAction) return;
            action = nextAction;
            Text = action == "send" ? "Send DVC" : "Receive DVC";
            if (readyBrowser != null) readyBrowser.Navigate(page);
        }

        private async void InitializeWallet(object sender, EventArgs args)
        {
            try
            {
                foreach (string path in AssetTypes.Keys)
                    assets.Add(path, File.ReadAllBytes(Path.Combine(assetDirectory, path.Substring(1))));
                var options = new CoreWebView2EnvironmentOptions {
                    AreBrowserExtensionsEnabled = false,
                    AllowSingleSignOnUsingOSPrimaryAccount = false
                };
                var environment = await CoreWebView2Environment.CreateAsync(null, profileDirectory, options);
                if (IsDisposed) return;
                await view.EnsureCoreWebView2Async(environment);
                if (IsDisposed) return;

                var browser = view.CoreWebView2;
                browser.Settings.AreHostObjectsAllowed = false;
                browser.Settings.IsWebMessageEnabled = false;
                browser.Settings.AreDevToolsEnabled = false;
                browser.Settings.AreDefaultContextMenusEnabled = false;
                browser.Settings.AreDefaultScriptDialogsEnabled = false;
                browser.Settings.AreBrowserAcceleratorKeysEnabled = false;
                browser.Settings.IsBuiltInErrorPageEnabled = false;
                browser.Settings.IsStatusBarEnabled = false;
                browser.Profile.IsPasswordAutosaveEnabled = false;
                browser.Profile.IsGeneralAutofillEnabled = false;
                browser.NavigationStarting += (source, navigation) => navigation.Cancel = !AllowsNavigation(origin, navigation.Uri);
                browser.FrameNavigationStarting += (source, navigation) => navigation.Cancel = true;
                browser.NewWindowRequested += (source, request) => request.Handled = true;
                browser.LaunchingExternalUriScheme += (source, request) => request.Cancel = true;
                browser.PermissionRequested += (source, request) => {
                    request.SavesInProfile = false;
                    request.State = CoreWebView2PermissionState.Deny;
                };
                browser.DownloadStarting += SaveEncryptedBackup;
                browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                    CoreWebView2WebResourceRequestSourceKinds.All);
                browser.WebResourceRequested += ServeWalletResource;
                browser.NavigationCompleted += (source, navigation) => {
                    if (navigation.IsSuccess || navigation.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                    ShowProblem("The wallet page could not open. Close this window and try again.");
                };
                browser.ProcessFailed += (source, failure) => ShowProblem("The wallet stopped responding. Close this window and try again.");
                await browser.AddScriptToExecuteOnDocumentCreatedAsync(WindowScript);
                if (IsDisposed) return;
                readyBrowser = browser;
                status.Hide();
                view.Visible = WindowState != FormWindowState.Minimized;
                browser.Navigate(WalletPage(origin, action));
            }
            catch (WebView2RuntimeNotFoundException)
            {
                ShowProblem("Install or repair the Microsoft Edge WebView2 Runtime, then reopen the wallet.");
            }
            catch (IOException)
            {
                ShowProblem("Extract the complete Windows miner ZIP and reopen the wallet from that folder.");
            }
            catch (Exception)
            {
                if (!IsDisposed) ShowProblem("The wallet could not start. Update the Microsoft Edge WebView2 Runtime and try again.");
            }
        }

        private void ShowProblem(string message)
        {
            if (IsDisposed) return;
            readyBrowser = null;
            view.Hide();
            status.Text = message;
            status.Show();
        }

        private void ServeWalletResource(object sender, CoreWebView2WebResourceRequestedEventArgs args)
        {
            var browser = (CoreWebView2)sender;
            string uri = args.Request.Uri, method = args.Request.Method;
            string asset = LocalAssetPath(origin, uri, method);
            if (asset != null)
            {
                string headers = "Content-Type: " + AssetTypes[asset] + "\r\n" +
                    "Content-Security-Policy: " + ContentPolicy + "\r\nCache-Control: no-store\r\n" +
                    "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer";
                args.Response = browser.Environment.CreateWebResourceResponse(new MemoryStream(assets[asset], false), 200, "OK", headers);
            }
            else if (!AllowsKeeperRequest(origin, uri, method))
            {
                args.Response = browser.Environment.CreateWebResourceResponse(null, 403, "Forbidden", "Cache-Control: no-store");
            }
        }

        private void SaveEncryptedBackup(object sender, CoreWebView2DownloadStartingEventArgs args)
        {
            args.Handled = true;
            string name = Path.GetFileName(args.ResultFilePath);
            if (!AllowsBackupDownload(origin, args.DownloadOperation.Uri, args.DownloadOperation.MimeType, name))
            {
                args.Cancel = true;
                return;
            }

            // Open the file picker after WebView2's event handler has returned.
            var pending = args.GetDeferral();
            BeginInvoke((MethodInvoker)delegate {
                try
                {
                    using (var picker = new SaveFileDialog { Title = "Save your encrypted DVC wallet backup",
                        Filter = "Encrypted DVC wallet backup (*.json)|*.json", FileName = name, DefaultExt = "json",
                        AddExtension = true, OverwritePrompt = true, RestoreDirectory = true })
                    {
                        args.Cancel = picker.ShowDialog(this) != DialogResult.OK;
                        if (!args.Cancel) args.ResultFilePath = picker.FileName;
                    }
                }
                finally { pending.Complete(); }
            });
        }
    }
}

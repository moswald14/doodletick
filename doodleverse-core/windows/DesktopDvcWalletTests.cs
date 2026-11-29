// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.IO;

namespace DoodleverseMiner
{
    internal static class DesktopDvcWalletTests
    {
        private const string Origin = "http://127.0.0.1:4329";
        private const string Page = Origin + "/scrypt-wallet.html";

        private static void Require(bool condition, string message)
        {
            if (!condition) throw new InvalidOperationException(message);
        }

        internal static void Run()
        {
            Require(DesktopDvcWallet.ParseKeeperOrigin(Origin).GetLeftPart(UriPartial.Authority) == Origin &&
                DesktopDvcWallet.ParseKeeperOrigin("http://127.0.0.1:4317/").Port == 4317,
                "The native wallet must accept either local Keeper port.");
            string[] otherOrigins = { "https://127.0.0.1:4329", "http://localhost:4329", "http://127.1:4329",
                "http://[::1]:4329", "http://127.0.0.1:0", "http://127.0.0.1:4329/api", Origin + "?wallet",
                Origin + "#send", "http://user@127.0.0.1:4329", "http://example.test:4329" };
            foreach (string other in otherOrigins)
            {
                try { DesktopDvcWallet.ParseKeeperOrigin(other); }
                catch (InvalidDataException) { continue; }
                throw new InvalidOperationException("The native wallet accepted a URL outside its canonical loopback origin.");
            }

            Require(DvcWalletWindow.AllowsNavigation(Origin, Page + "#send") &&
                DvcWalletWindow.AllowsNavigation(Origin, Page + "#receive"), "The wallet actions must remain navigable.");
            foreach (string blocked in new[] { Page, Page + "#founder", Page + "?wallet#send",
                "http://127.0.0.1:4317/scrypt-wallet.html#send", "https://example.test/scrypt-wallet.html#send",
                "file:///wallet.html", "about:blank", Origin + "/scrypt.html", Origin + "/scrypt-paper-wallet.html" })
                Require(!DvcWalletWindow.AllowsNavigation(Origin, blocked), "An unrelated document could open in the wallet.");

            foreach (string asset in new[] { "/scrypt-wallet.html", "/scrypt-wallet.css", "/logo.svg", "/scrypt-wallet-ui.mjs",
                "/scrypt-wallet-core.mjs", "/scrypt-wallet-crypto.mjs", "/dvc-core.mjs", "/recipient-crypto.mjs" })
                Require(DvcWalletWindow.LocalAssetPath(Origin, Origin + asset, "GET") == asset,
                    "The installed wallet document and all of its modules must resolve to the package.");
            Require(DvcWalletWindow.LocalAssetPath(Origin, Page + "#send", "GET") == "/scrypt-wallet.html",
                "The Send link must resolve to the installed wallet document.");
            Require(DvcWalletWindow.LocalAssetPath(Origin, Page + "?wallet", "GET") == null &&
                DvcWalletWindow.LocalAssetPath(Origin, Page, "POST") == null &&
                DvcWalletWindow.LocalAssetPath(Origin, Origin + "/../scrypt-wallet-core.mjs", "GET") == null &&
                DvcWalletWindow.LocalAssetPath(Origin, Origin + "/api/status", "GET") == null,
                "Unexpected traffic must stay outside the local wallet assets.");

            Require(DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/status", "GET") &&
                DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/wallet/balance", "POST") &&
                DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/wallet/broadcast", "POST"),
                "Keeper status, balance and broadcast must go to the chosen node.");
            Require(!DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/status?wallet", "GET") &&
                !DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/wallet/balance", "GET") &&
                !DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/wallet/broadcast#send", "POST") &&
                !DvcWalletWindow.AllowsKeeperRequest(Origin, Origin + "/scrypt/template", "POST") &&
                !DvcWalletWindow.AllowsKeeperRequest(Origin, "http://127.0.0.1:4317/scrypt/status", "GET") &&
                !DvcWalletWindow.AllowsKeeperRequest(Origin, "https://example.test/scrypt/wallet/broadcast", "POST"),
                "The wallet allowed network traffic beyond its specific Keeper routes.");

            const string backup = "Doodleverse-regtest-nFXpqKGstGktjrogxmR28tu6ccJCfGSTEk-encrypted-wallet.json";
            const string blob = "blob:" + Origin + "/83b38351-03c5-4c71-9300-d0e1e22fff09";
            Require(DvcWalletWindow.AllowsBackupDownload(Origin, blob, "application/json", backup),
                "An encrypted wallet backup must be eligible for the save dialog.");
            Require(!DvcWalletWindow.AllowsBackupDownload(Origin, blob, "text/html", backup) &&
                !DvcWalletWindow.AllowsBackupDownload(Origin, blob + "?extra", "application/json", backup) &&
                !DvcWalletWindow.AllowsBackupDownload(Origin, blob.Replace("4329", "4317"), "application/json", backup) &&
                !DvcWalletWindow.AllowsBackupDownload(Origin, Origin + "/" + backup, "application/json", backup) &&
                !DvcWalletWindow.AllowsBackupDownload(Origin, blob, "application/json", "founder.json") &&
                !DvcWalletWindow.AllowsBackupDownload(Origin, blob, "application/json", "../" + backup),
                "A download outside the wallet backup format reached its save dialog.");
        }
    }
}

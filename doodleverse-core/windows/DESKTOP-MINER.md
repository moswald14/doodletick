# Doodleverse GPU Miner for Windows

1. Run the Windows setup executable and open **Doodleverse Miner** from Start. For portable use, extract the entire ZIP and open **Doodleverse-Miner.exe** in that folder. Published builds are available on [GitHub Releases](https://github.com/moswald14/doodletick/releases).
2. For a local Keeper, open **Get Windows Keeper** and download **Doodleverse-Windows-GPU-Miner-0.19.21b.zip**. Extract the whole ZIP, then select **Choose Keeper…** and choose **Start-Doodleverse.cmd** in the extracted folder. The miner remembers the folder. When the default local Keeper on port **4329** is down, the miner starts it in the background and waits for it to connect.
3. Paste your public DVC payout address, choose a saved one in **Wallet Manager**, or click **Open wallet backup** and choose your encrypted native DVC wallet JSON. The app checks the backup’s public address, network and public key, then fills in the payout address and network.
4. Check the network and address. Leave **Keeper port** at **4329** for a default portable Keeper, or enter the port of your running local Keeper.
5. Choose **GPU**, **CPU only**, or **GPU + CPU**. In a GPU mode, open **GPU cards** and check every card you want to mine with together. **Automatic** uses the system-selected GPU. Select **MINE NOW** to start and **Stop** to finish.

When Keeper is still syncing or has no peers, the miner shows **Waiting**. It starts hashing once Keeper can issue fresh work. **Stop** also cancels a waiting run. Open the miner and select **MINE NOW** when you want to start a new run after closing the app.

**Check hardware** runs the selected engines and cards offline for up to 30 seconds. GPU memory settings span 16 to 256 MiB of Scrypt working memory per card. Each GPU searches a separate range of nonces. **GPU + CPU** gives its CPU workers a separate range as well. Every engine uses DVC’s Scrypt 1024/1/1 proof. Select **Stop after one accepted block** for a single-block run.

Keeper can continue syncing after you close the miner. Run **Stop-Doodleverse.cmd** in your Keeper folder to stop it. A Keeper that was started separately on a different port can still be used by entering its port in the miner.
The updated Windows Keeper uses the Oracle public peer by default and refreshes its published addresses from the [Doodleverse peer directory](https://moswald14.github.io/doodletick/network.json).

**GPU activity** opens a small floating window. It shows live 3D and Compute engine use from Windows and the miner’s dedicated video memory when the driver reports it. The graph includes the miner and its GPU workers during a run. Clear **Miner only while running** to see other apps' activity alongside it.

Select **Share art seeds with Intaglio** before **MINE NOW** to use a sampled rejected proof in Intaglio Studio on the same PC. In Intaglio’s Photo Dither tool, choose the miner source while the run is active. The local link opens only for the selected mining run. The samples are for procedural art.

For a Doodleverse Solo Pool on your own LAN, choose **Work source → LAN Stratum pool**. Enter the pool’s private IPv4 address and TCP port, worker name and dedicated password. The miner checks the pool’s network and coinbase payout against the address you entered before searching. In this mode the Pi can build jobs while your Windows GPU computes proofs. Wallet balances and wallet tools still use local Keeper.

If the pool restarts during a mining run, the miner waits until the same pool is ready, checks the payout again, and resumes with fresh work. The Intaglio link stays open during the wait. Use **Stop** to cancel the run at any time.

Choose **Save as default** to restore your work source, payout, hardware, and Intaglio choice each time the miner opens. Windows protects the saved pool password for your account. **Load default** restores the saved settings during the current session. If Windows cannot open the saved password, enter it again. Every run starts with **MINE NOW**.

## Updates

The miner checks its official GitHub releases at startup. Use **Check for updates** for an immediate check. When setup is available, choose whether to download it. The miner checks its size and SHA-256 against GitHub before opening setup. Finish any mining run before updating. Setup provides a current-user install and an entry under **Settings → Apps → Installed apps**. Update the Windows Keeper separately by extracting the matching Keeper ZIP and choosing its launcher.

## Wallet tools

- **Wallet total** shows the selected address’s DVC at the displayed block, split into matured funds and immature mining rewards. The miner sends the public payout address to local Keeper and refreshes about every 15 seconds. Pending payments change the total when they confirm. If Keeper is offline, on a different network, or still syncing, the panel shows its status while it waits for a balance.
- **Wallet Manager** saves named public addresses on this PC. Enter an address and its network or choose **Import from file**, then name it and choose **Save address**. Select a saved wallet to copy its address, export its public JSON, remove it from the list, or choose **Use for mining** to fill the miner’s payout fields.
- **Receive DVC** opens your local wallet and its public receiving address. Create a wallet or restore your encrypted DVC backup to get started. Use **Copy address** to share the address or paste it into the miner.
- **Send DVC** opens the same wallet window. Unlock the wallet you want to spend from, enter the recipient’s native DVC address and amount, and review the fee and total. Choose **Sign and send this payment** when they are correct. Keep the transaction ID so you can check confirmation.
- **Paper wallet maker** opens the bundled offline HTML file. Use it to print a main-network paper wallet or to recover its spending key into an encrypted backup for Keeper.

The wallet window uses the Microsoft Edge WebView2 Runtime and stores its encrypted wallets in a dedicated local profile. To use your browser wallet there, first export its encrypted DVC backup in Keeper, then restore it in the desktop wallet. Each Keeper port has a separate wallet store. Save your encrypted wallet backup and its password so you can restore access after changing ports or PCs.

Wallet Manager stores names, networks and public addresses in `%LOCALAPPDATA%\Doodleverse\DesktopMiner\wallets.json`. **Export address** creates a new public-only JSON file with this shape. Replace the sample address text with your DVC address and use the matching `main`, `test` or `regtest` network if you make one by hand.

```json
{"format":"doodleverse-mining-address-v1","network":"main","address":"YOUR_PUBLIC_DVC_ADDRESS"}
```

See the [wallet format reference for Android and iPhone](MOBILE-WALLETS.md) for public QR codes, encrypted backups and paper wallet recovery.

## Build from source

Build on Windows with the .NET Framework compiler, a Visual Studio C++ toolchain and the Windows SDK. Download the Microsoft WebView2 SDK package listed in `WebView2-Sdk.lock.json`, then run these commands from the repository root. The Deno input folder contains the pinned Windows x64 `deno.exe` and `Deno-LICENSE.md` from the Deno 2.9.8 release.

```powershell
.\doodleverse-core\windows\Build-Native-Gpu.ps1 -Output .\dist\desktop\Doodleverse-Gpu.exe
.\doodleverse-core\windows\Build-Miner-Gui.ps1 -Test -WebView2Package $webView2Package -Output .\dist\desktop\Doodleverse-Miner.exe
python .\doodleverse-core\windows\package-desktop-miner.py --version 0.19.16b --build .\dist\desktop --deno-input $denoInput --output .\dist\windows-0.19.16b
.\doodleverse-core\windows\installer\Build-Installer.ps1 -Version 0.19.16b -Package .\dist\windows-0.19.16b\Doodleverse-Miner-0.19.16b-win-x64.zip -Output .\dist\windows-0.19.16b\Doodleverse-Miner-0.19.16b-win-x64-setup.exe
```

The optional `-Test` checks Keeper startup, the embedded icon, public balance lookups, address import and export, the wallet catalog, GPU counters, the miner process, and update verification with disposable fixtures. Keep the portable bundle’s relative paths intact. See the [command-line guide](COMMAND-LINE.md).

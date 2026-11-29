# Doodleverse GPU Miner for Windows

1. Extract the entire Windows desktop miner ZIP. Keep its files together.
2. Start the Doodleverse Keeper on your PC. With the portable Keeper, run **Start-Doodleverse.cmd** from its folder.
3. Open **Doodleverse-Miner.exe**. Paste your public DVC payout address, choose a saved one in **Wallet Manager**, or click **Open wallet backup** and choose your encrypted native DVC wallet JSON. The app checks the backup’s public address, network and public key, then fills in the payout address and network.
4. Check the network and address. Leave **Keeper port** at **4329** for a default portable Keeper, or enter the port of your running local Keeper.
5. Choose **GPU**, **CPU only**, or **GPU + CPU**, then select **MINE NOW**. The output shows the hash rates, block confirmations from Keeper and any errors. Select **Stop** to finish the run.

**Check hardware** runs the selected engine offline for up to 30 seconds. GPU memory settings span 16 to 256 MiB of Scrypt work space. In **GPU + CPU** mode, the GPU and up to eight CPU workers test separate sections of the same block's nonce range. Both engines use DVC’s Scrypt 1024/1/1 proof. Select **Stop after one accepted block** for a single-block run.

**GPU activity** opens a small floating window. It shows live 3D and Compute engine use from Windows and the miner’s dedicated video memory when the driver reports it. The graph follows the miner process during a run. Clear **Miner only while running** to see other apps' activity alongside it.

## Wallet tools

- **Wallet total** shows the selected address’s DVC at the displayed block, split into matured funds and immature mining rewards. The miner sends the public payout address to local Keeper and refreshes about every 15 seconds. Pending payments change the total when they confirm. If Keeper is offline, on a different network, or still syncing, the panel shows its status while it waits for a balance.
- **Wallet Manager** saves named public addresses on this PC. Enter an address and its network or choose **Import from file**, then name it and choose **Save address**. Select a saved wallet to copy its address, export its public JSON, remove it from the list, or choose **Use for mining** to fill the miner’s payout fields.
- **Open Keeper wallet** opens your native DVC wallet in the browser at the selected local Keeper port so you can create or restore encrypted wallets, unlock them, and send DVC.
- **Paper wallet maker** opens the bundled offline HTML file. Use it to print a main-network paper wallet or to recover its spending key into an encrypted backup for Keeper.

Wallet Manager stores names, networks and public addresses in `%LOCALAPPDATA%\Doodleverse\DesktopMiner\wallets.json`. **Export address** creates a new public-only JSON file with this shape. Replace the sample address text with your DVC address and use the matching `main`, `test` or `regtest` network if you make one by hand.

```json
{"format":"doodleverse-mining-address-v1","network":"main","address":"YOUR_PUBLIC_DVC_ADDRESS"}
```

See the [wallet format reference for Android and iPhone](MOBILE-WALLETS.md) for public QR codes, encrypted backups and paper wallet recovery.

## Build from source

Build on Windows with the .NET Framework compiler. Run this from the repository root and choose a new output file.

```powershell
.\doodleverse-core\windows\Build-Miner-Gui.ps1 -Test -Output .\dist\desktop\Doodleverse-Miner.exe
```

The optional `-Test` checks the embedded icon, public balance lookups, address import and export, wallet catalog, GPU counter aggregation, and miner process with disposable fixtures. The finished executable and `Doodleverse-Paper-Wallet.html` belong at the root of the miner bundle. Keep `runtime\deno.exe`, the miner command and the two Scrypt CPU modules in their bundled locations. See the [command-line guide](COMMAND-LINE.md).

# Doodleverse GPU Miner for Windows

1. Extract the entire Windows desktop miner ZIP. Keep its files together.
2. Start the Doodleverse Keeper on your PC. With the portable Keeper, run **Start-Doodleverse.cmd** from its folder.
3. Open **Doodleverse-Miner.exe**. Paste your public DVC payout address or click **Open wallet backup** and choose your encrypted native DVC wallet JSON. The app checks the backup’s public address, network and public key, then fills in the payout address and network.
4. Check the network and address. Leave **Keeper port** at **4329** for a default portable Keeper, or enter the port of your running local Keeper.
5. Select **MINE NOW**. The output shows the GPU hash rate, block confirmations from Keeper and any errors. Select **Stop** to finish the run.

**Check GPU** runs the Scrypt benchmark offline for up to 30 seconds. Try **Eco** first. All three batch sizes use the same Scrypt algorithm. Mining continues until stopped, or until Keeper accepts one block when **Stop after one accepted block** is selected.

You can also select a public-only mining address JSON with this shape. Replace the sample address text with your DVC address and use the matching `main`, `test` or `regtest` network.

```json
{"format":"doodleverse-mining-address-v1","network":"main","address":"YOUR_PUBLIC_DVC_ADDRESS"}
```

## Build from source

Build on Windows with the .NET Framework compiler. Run this from the repository root and choose a new output file.

```powershell
.\doodleverse-core\windows\Build-Miner-Gui.ps1 -Test -Output .\dist\desktop\Doodleverse-Miner.exe
```

The optional `-Test` runs address import, Windows argument handling and stop checks with disposable data. The finished executable belongs at the root of the miner bundle with `runtime\deno.exe` and `doodleverse-core\windows\mine-scrypt-cli.mjs` in their original folders. It uses the same headless WebGPU engine as the [command-line miner](COMMAND-LINE.md).

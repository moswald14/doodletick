# Doodleverse command-line miner for Windows

Use a Windows PC with a running Doodleverse Keeper. Automatic GPU selection uses WebGPU. Explicit card selection uses Direct3D 11. The miner connects to the Keeper on your PC. That Keeper’s Core node
gets block templates from its own mempool and synchronizes with full nodes.

## Start mining

1. Start Keeper using **Start-Doodleverse.cmd**. Add `--headless` to start the
   new bundle from a terminal without opening the browser. If Keeper is already
   running at `http://127.0.0.1:4329`, use that instance.
2. Copy your **public DVC receiving address** from Keeper or your DVC wallet.
3. Open PowerShell in the extracted command-line miner folder and run the miner.

   ```powershell
   .\Mine-Doodleverse.cmd --network main --address YOUR_PUBLIC_DVC_ADDRESS
   ```

The terminal prints hash rate, accepted blocks and payouts. **Ctrl+C** stops
mining. Add `--once` to stop after an accepted block. A local Keeper at a
different port can be selected with `--keeper http://127.0.0.1:PORT`.

To select several cards, list the hardware IDs with `.\Doodleverse-Gpu.exe --list`.
Pass the chosen IDs as a single comma-separated value to `--gpu-devices` in GPU
or hybrid mode. Replace the example IDs with IDs from your list.

```powershell
.\Mine-Doodleverse.cmd --network main --address YOUR_PUBLIC_DVC_ADDRESS --gpu-devices "0000000000001234,0000000000005678"
```

Add `--intaglio-entropy` to share sampled rejected Scrypt proofs with Intaglio Studio on this PC. In Photo Dither, select the miner source while the run is active. Samples travel through `http://127.0.0.1:4338/v1/dither` and are intended for procedural art.

## Mine through your LAN pool

Start with `--stratum` and supply your Solo Pool’s private IPv4 address and port. Choose the network and public DVC payout configured on that pool. The miner checks both before it starts hashing.

```powershell
$env:DVC_STRATUM_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Pool worker password' -AsSecureString)).Password
try {
  .\Mine-Doodleverse.cmd --stratum 192.168.1.50:39474 --worker YOUR_WORKER --network main --address YOUR_PUBLIC_DVC_ADDRESS --intaglio-entropy
} finally {
  Remove-Item -LiteralPath Env:DVC_STRATUM_PASSWORD
}
```

Use the pool’s live setting for this mode. This is a direct LAN connection to your own Doodleverse Solo Pool. The worker password is a dedicated Stratum credential and reaches the pool over plain TCP. Use it on a LAN you control.

An active run waits through pool restarts, reconnects to the same address, and checks the network and payout again before hashing. Ctrl+C cancels the wait.

## Check your hardware

```powershell
.\Mine-Doodleverse.cmd --benchmark
.\Mine-Doodleverse.cmd --benchmark --engine hybrid --batch 2048 --cpu-threads 2
.\Mine-Doodleverse.cmd --benchmark --engine cpu --cpu-threads 2
```

The benchmark runs offline for up to 30 seconds. Choose `--engine gpu`, `--engine cpu`, or `--engine hybrid` on a mining command as well. GPU is the default. For CPU or hybrid, `--cpu-threads` selects 1 to 8 workers and defaults to 1. GPU and CPU workers in hybrid mode test separate nonce ranges.

GPU batch sizes are 128, 256, 512, 1024 and 2048. They use 16, 32, 64, 128 and 256 MiB of Scrypt working memory per card. For automatic selection, the Windows launcher uses the DirectX 12 WebGPU backend by default and uses the Windows-supplied DXC shader compiler when it is available. DVC uses Scrypt 1024/1/1 in every mode. The miner keeps searching while the terminal is open and the PC is awake.

The bundled Deno runtime runs the included source with network permission for
`127.0.0.1`. The benchmark command runs with network permissions disabled.
Mainnet mining requires a synchronized Keeper with a connected Doodleverse
peer. Use Windows Keeper 0.19.14b with Miner 0.19.14b for automatic recovery when
Keeper is syncing or temporarily loses its peers. The terminal reports the wait
and resumes hashing once it receives fresh work. Ctrl+C also cancels the wait.
A fresh Windows Keeper uses Oracle as its default public peer and checks the [Doodleverse peer directory](https://moswald14.github.io/doodletick/network.json) for updated addresses and starter blocks.

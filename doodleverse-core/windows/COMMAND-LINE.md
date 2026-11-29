# Doodleverse command-line miner for Windows

Use a Windows PC with a running Doodleverse Keeper. GPU modes use a WebGPU-capable graphics driver. The miner connects to the Keeper on your PC. That Keeper’s Core node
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

## Check your hardware

```powershell
.\Mine-Doodleverse.cmd --benchmark
.\Mine-Doodleverse.cmd --benchmark --engine hybrid --batch 2048 --cpu-threads 2
.\Mine-Doodleverse.cmd --benchmark --engine cpu --cpu-threads 2
```

The benchmark runs offline for up to 30 seconds. Choose `--engine gpu`, `--engine cpu`, or `--engine hybrid` on a mining command as well. GPU is the default. For CPU or hybrid, `--cpu-threads` selects 1 to 8 workers and defaults to 1. GPU and CPU workers in hybrid mode test separate nonce ranges.

GPU batch sizes are 128, 256, 512, 1024 and 2048. They use 16, 32, 64, 128 and 256 MiB of Scrypt work space respectively. The Windows launcher selects DirectX 12 when no WebGPU backend is configured and uses the Windows-supplied DXC shader compiler when it is available. The selection applies to the miner process. DVC uses Scrypt 1024/1/1 on both engines. The miner keeps searching while the terminal is open and the PC is awake.

The bundled Deno runtime runs the included source with network permission for
`127.0.0.1`. The benchmark command runs with network permissions disabled.
Mainnet mining requires a synchronized Keeper with a connected Doodleverse
peer. A fresh mainnet Keeper checks the GitHub Pages directory for starter
blocks and public peer endpoints.

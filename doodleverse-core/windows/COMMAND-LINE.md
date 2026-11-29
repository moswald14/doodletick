# Doodleverse command-line miner for Windows

Use a Windows PC with a WebGPU-capable graphics driver and a running Doodleverse
Keeper. The miner connects to the Keeper on your PC. That Keeper’s Core node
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

## Check your GPU

```powershell
.\Mine-Doodleverse.cmd --benchmark
.\Mine-Doodleverse.cmd --benchmark --batch 256
```

The 30-second benchmark uses the Scrypt kernel offline. Supported batches are
128, 256 and 512. The default is 128. Batches change how the graphics card runs
the same Scrypt 1024/1/1 algorithm. The miner keeps searching while the terminal
is open and the PC is awake. GPU availability is required.

The bundled Deno runtime runs the included source with network permission for
`127.0.0.1`. The benchmark command runs with network permissions disabled.
Mainnet mining requires a synchronized Keeper with a connected Doodleverse
peer. A fresh mainnet Keeper checks the GitHub Pages directory for starter
blocks and public peer endpoints.

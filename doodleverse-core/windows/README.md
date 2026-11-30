# Doodleverse Windows GPU miner

This portable package includes Doodleverse Core, Keeper, the Scrypt WebGPU miner,
the native site wallet and its matching Node.js runtime. No system-wide install,
administrator access, CPU mining service or startup download is required.

1. Extract the whole ZIP into a folder you control. Keep its source and licenses.
2. Double-click **Start-Doodleverse.cmd**. Leave its window open.
3. In the browser, create or import your encrypted native wallet, or paste a
   receiving address. A receiving address is all mining requires.
4. Press the red **MINE NOW** button. **Keep mining** submits found blocks and
   gets fresh work until you stop. Hiding the page pauses GPU mining.
5. Use **Stop-Doodleverse.cmd** or Ctrl+C in the launcher window to stop services.

The GPU miner uses Chrome's hardware WebGPU support. Core validates blocks and
transactions; its node executable is not the GPU miner. Eco and Balanced change
GPU batch size, while Scrypt 1024/1/1 remains the network algorithm. The miner
never silently starts CPU searching if the GPU is unavailable.

Use `Start-Doodleverse.cmd --headless` to run Keeper and Core in a terminal.
The [command-line GPU miner](COMMAND-LINE.md) connects to that same Keeper and
accepts a public DVC address for payouts.

Windows Keeper bundle 0.19.14b sends the matching desktop and command-line
miners a retry hint when Core is syncing or waiting for peers. For a Windows-only
build, pass the Keeper source release as `--version` and the new Windows bundle
version as `--bundle-version` to `package-windows.py`.

The local page is `http://127.0.0.1:4329/scrypt.html`. This explicit loopback
address is a browser secure context; no public HTTP wallet endpoint is opened.
The node control port binds only to loopback, and this launcher opens no incoming
peer port or firewall rule. Saved node and Keeper data live separately under
`%LOCALAPPDATA%\Doodleverse`, so replacing an extracted package preserves them.
Keep encrypted browser-wallet backups separately: changing browser/profile or
site address does not move browser storage. No wallet key is stored in Core.

To keep an existing desktop Keeper at `http://127.0.0.1:4317/`, close its
original launcher first and set `legacyKeeperDataDir` in `miner-settings.json`
to the absolute path of its existing local data folder. The launcher then serves
both local sites through the same Core node. Each site keeps its own Keeper data
and browser storage. Omit `legacyKeeperDataDir` to run only the miner site.

`miner-settings.json` contains the selected network, explicit peers and an optional listen setting.
Set the optional `"listen": true` to let other Core nodes connect to this computer's
blockchain peer port. The host firewall and router control who can reach it.
Peers must be IP:port entries, for example `192.0.2.10:38474` (documentation only),
or bracketed IPv6 with a port. On normal mainnet startup, **Start-Doodleverse.cmd**
reads the [Doodleverse peer directory](https://moswald14.github.io/doodletick/network.json).
With an empty explicit peer list, it connects to the published peers.
Oracle is the default public peer and the bundled fallback address if the directory is unavailable at startup.
Core verifies published starter blocks before accepting them. Keeper refreshes
the directory every five minutes so it can use a replacement address.

The native `pepecoin-cli.exe` controls the already running node. From PowerShell
in the extracted package, use the launcher to start the node and check its mainnet
peer connections with its existing local RPC authentication.

```powershell
$data = "$env:LOCALAPPDATA\Doodleverse\main\core"
& .\core\bin\pepecoin-cli.exe "-datadir=$data" "-conf=$data\managed.conf" -rpcport=38473 getpeerinfo
```

There are no inherited Pepecoin seeds. Choose the live network only when the
package enables it and your peers use the exact published genesis and founder
destination. Regtest uses disposable test coins with no monetary value.

The app checks all packaged program files against its manifest at startup.
The editable settings file is validated separately. `SHA256SUMS` checks the
downloaded ZIP; retain it with the archive. The package includes the complete
fork source, patch and dependencies, Keeper source and third-party notices.
Node's official checksum signature and published signing key are retained under
`provenance/node/`. The pinned runtime and its upstream sources are described in
`provenance/node-runtime.json`.

For a disposable service check, run `runtime\node.exe launcher.mjs --check`.
That verifies the packaged files and both local Keeper connections to a single
test Core node. It checks that the legacy witness stays intact and removes its
own temporary data. Use the browser's Check GPU control to test the graphics card.

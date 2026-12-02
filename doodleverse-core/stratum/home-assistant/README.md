# Doodleverse Solo Pool for Home Assistant OS

This local app runs a separate wallet-disabled Doodleverse mainnet node on arm64. The node checks the published peer directory and uses the Oracle peer as a fallback for outbound block synchronization. The Pi creates jobs and validates submitted proofs while connected Scrypt miners search for them. TCP `39474` is the Stratum port. Core's RPC is private to the app, and the app's chain data resides in its own `/data` volume.

Build a local app bundle from a Doodle Tick checkout with `python doodleverse-core/stratum/home-assistant/package.py <new-output-directory>`. Copy the generated `dvc_solo_pool` directory into Home Assistant's local apps folder, or extract the generated `.tar.gz` archive there. Terminal & SSH mounts it at `/local_apps` on current Home Assistant releases and `/addons` on older releases. In Home Assistant, open **Settings → Apps → Install app** and reload the store. Install **Doodleverse Solo Pool** under **Local apps**. Its CLI identifier is `local_dvc_solo_pool`.

In the app's **Configuration**, enter your DVC receiving address, choose a worker name, and set a dedicated printable password of at least 16 characters. Use `mode: verify` for a NiceHash pool check. This mode gives the verifier real jobs and never submits a block. Start the app and wait in **Log** for `DVC Stratum job ready at height …`. A listening message alone means only that the port is open. The app's initial sync can take time.

For [NiceHash My Pools](https://www.nicehash.com/my/marketplace/pools), use Scrypt, your reachable public hostname or IP, port `39474`, and the worker name and password you configured. Use **Test pool** before placing an order. After verification, choose `mode: live` and restart this app to enable submission before renting hashpower. The recurring subsidy and transaction fees are paid directly to the configured address when Core confirms a block.

Stop the app before changing host port forwarding or maintaining its chain directory. The normal **Stop** action closes its Stratum listener and asks its own Core process to shut down cleanly.

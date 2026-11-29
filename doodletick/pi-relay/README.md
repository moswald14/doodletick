# Doodleverse public block relay

The Home Assistant option `dvc_relay_enabled` publishes the Pi's mainnet block service for Doodleverse Coin Node 0.4 and compatible Keepers. It uses outbound HTTPS and WebSockets. The relay identity lives in `/data/doodleverse-relay` and stays stable across ordinary restarts and updates. Preserve that directory in add-on backups.

The listing includes the public Iroh identity, the public relay URL, and expiry. It is signed by both the Iroh identity and its derived Nostr signing identity. The fixed directory services are nos.lol, relay.primal.net, and relay.damus.io. Each successful listing is refreshed after five minutes. A failed check retries after one minute, and listings expire after 15 minutes. A clean shutdown attempts to withdraw the listing immediately.

The encrypted stream uses the mainnet genesis in its application protocol identifier. The local service accepts a native version handshake and forwards block and block header requests to the wallet-disabled Core over loopback. It strips addresses from peer version messages and filters address, transaction, and mempool messages. It caps each authenticated session's duration, concurrent connections, and request count. Core supplies the blocks it has validated from its existing chain and peers. The receiving Keeper independently validates what it downloads.

## Dependency verification

`package-lock.json` pins the same Iroh FFI, noble, and ws releases as Coin Node 0.4. It records the npm registry tarballs and SHA-512 integrity for all platform bindings. The Debian aarch64 image uses the `@number0/iroh-linux-arm64-gnu` binding. Both add-on image builds install the locked dependencies with lifecycle scripts disabled and run `node pi-relay/check-runtime.mjs`. The check loads the native library, binds loopback IPv4 and IPv6, and exchanges bytes using authenticated QUIC and the block protocol identifier. The Iroh FFI release workflow builds the Linux ARM64 GNU binding and tests it with Node 24-slim. [Iroh FFI v1.1.0 release](https://github.com/n0-computer/iroh-ffi/releases/tag/v1.1.0), [release workflow](https://github.com/n0-computer/iroh-ffi/blob/v1.1.0/.github/workflows/ci_js.yml)

See the dependency packages for the noble and ws MIT notices, and [IROH-LICENSE.txt](IROH-LICENSE.txt) for the Iroh FFI MIT notice.

## Checking a Pi installation

1. Use the aarch64 image digest that passed the image checks. Check that the running Pi add-on uses mainnet and note Core's height and best block hash. Enable the public relay and wait for the add-on to report that at least one directory service accepted the announcement. Keep router forwarding off.
2. Stop the Windows publisher. Confirm its signed withdrawal or wait for its listing to expire. From a separate network, look up the Pi listing through the normal public directory and verify its proof. Record the Pi's public identity. If other publishers are present, select only the Pi's identity for this test.
3. Start an isolated receiving Keeper at the pinned mainnet genesis with LAN discovery, configured peers, and saved peers cleared. Verify that it discovers the Pi, transfers data over an Iroh relay path, and reaches the same height and hash. Require the receiver's full Core verification to pass and record the receiver's result.
4. Restart the Pi add-on with its data intact. Confirm that the same public identity reappears and repeat the receiving check. On a clean stop, look for withdrawal or expiry and use the result to distinguish publication from connectivity.

Local validation used disposable Windows Core instances. The Coin Node 0.4 reader accepted the signed listing and withdrawal and used loopback Iroh to download the 16 committed starter blocks into an isolated genesis-only Core. The receiving Core matched the fixture tip and passed verification level 4. The separate-network Pi check above remains pending.

# Doodleverse solo mining pool

An authenticated Stratum v1 worker mines DVC using Core's Scrypt 1024/1/1 templates. The pool builds the coinbase with a fixed DVC receiving address. Core selects any mempool transactions and pays their fees and the block subsidy in that coinbase. At launch height 1 the coinbase also includes the mandatory founder output. The pool needs the receiving address and Core's local RPC cookie. It holds no wallet keys.

Run `node doodleverse-core/stratum/server.mjs` with Node.js 24 and the following environment. Keep these three modules and `keeper/dvc-scrypt-node.mjs` and `keeper/dvc-scrypt-protocol.mjs` in the same relative layout.

| Variable | Value |
| --- | --- |
| `DVC_CORE_NETWORK` | Explicit `main`, `test` or `regtest` |
| `DVC_CORE_RPC_URL` | Core's private loopback URL, for example `http://127.0.0.1:38473/` |
| `DVC_CORE_RPC_COOKIE` | Absolute path to Core's cookie, readable by the pool user |
| `DVC_STRATUM_ADDRESS` | The operator's public DVC receiving address on that network |
| `DVC_STRATUM_WORKER` | The worker name entered in NiceHash |
| `DVC_STRATUM_PASSWORD_FILE` | A private file with a dedicated 16–128 character printable password without spaces |
| `DVC_STRATUM_HOST` | Listen address, `127.0.0.1` by default |
| `DVC_STRATUM_PORT` | Stratum TCP port, `39474` by default |
| `DVC_STRATUM_DIFFICULTY` | Integer share difficulty, `50000` by default and the mainnet minimum |
| `DVC_STRATUM_SUBMIT` | `verify` by default. `live` submits block candidates once and verifies active-chain acceptance. |

The service waits for a pinned Core instance to return valid work. The listening log only confirms the socket is open. Wait for the job-ready log before testing. For an external pool check, make only the Stratum listener reachable and use the pool's dedicated credential. Stratum v1 TCP carries that credential in plaintext. Use [NiceHash My Pools](https://www.nicehash.com/my/marketplace/pools) with Scrypt and the server's public host and Stratum port, then select **Test pool**. Keep `verify` mode on for this check. It can acknowledge qualifying shares and never submits a block to Core. Switch to `live` and restart the pool before giving it a paid order.

The advertised share difficulty is independent of DVC's block target. The pool can submit a valid block proof it receives even when it misses the advertised share target. Rental miners typically send only proofs meeting that share target, so pool verification alone cannot establish a block count. [NiceHash pool requirements](https://www.nicehash.com/pool-operators)

Run `node --test doodleverse-core/stratum/pool.test.mjs` for local TCP checks. The real-node check runs only when `DVC_STRATUM_TEST_REGTEST_PORT`, `DVC_STRATUM_TEST_REGTEST_COOKIE` and `DVC_STRATUM_TEST_REGTEST_ADDRESS` point to a disposable DVC regtest fixture. It finds one regtest candidate through the TCP interface and verifies Core's accepted payout and transaction list.

// SPDX-License-Identifier: GPL-3.0-only
import { readFile, stat } from 'node:fs/promises';
import { startCoreProcess } from './doodletick/core-process.mjs';
import { loadCoreNetworkDirectory } from './doodletick/core-network-directory.mjs';
import { createCoreRpc } from './keeper/dvc-scrypt-node.mjs';
import { createSoloPool } from './doodleverse-core/stratum/pool.mjs';

const fallbackPeers = ['132.226.48.187:38474'];
const stratumPort = 39474;
process.umask(0o077);

async function readOptions() {
  const file = '/data/options.json';
  let options;
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 4096) throw new Error();
    options = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error('Pool configuration could not be read. Review Configuration in Home Assistant.');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options) || !['verify', 'live'].includes(options.mode)) {
    throw new Error('Choose verify or live in the pool configuration.');
  }
  if (!options.payout_address || !options.worker_password) {
    throw new Error('Enter your DVC receiving address and a dedicated pool password in Configuration before starting.');
  }
  return options;
}

async function readPeerDirectory(options) {
  const directory = await loadCoreNetworkDirectory(options);
  if (!directory || directory.peers.length) return directory;
  return { ...directory, peers: fallbackPeers };
}

function newWorkAfterSync(rpc) {
  return async (method, params) => {
    if (method === 'getblocktemplate') {
      // A pool must follow the active public chain before it advertises work.
      // The underlying Core bootstrap exception for a local genesis node is
      // useful elsewhere, but isn't appropriate for a new public listener.
      const chain = await rpc('getblockchaininfo');
      if (!Number.isSafeInteger(chain?.blocks) || chain.blocks < 1 || chain.headers !== chain.blocks || chain.initialblockdownload !== false) {
        throw Object.assign(new Error('Waiting for a synced DVC chain.'), { rpcCode: -10 });
      }
    }
    return rpc(method, params);
  };
}

const controller = new AbortController();
const stop = () => controller.abort();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
let pool, core, request;

try {
  const options = await readOptions();
  pool = createSoloPool({
    rpc: (method, params) => request(method, params),
    network: 'main', address: options.payout_address, worker: options.worker,
    password: options.worker_password, submitBlocks: options.mode === 'live', log: console.log,
  });
  core = await startCoreProcess({
    network: 'main', dataDir: '/data/doodleverse-core/main', listen: false,
    mainnetFallbackPeers: fallbackPeers, loadDirectory: readPeerDirectory, signal: controller.signal,
    onUnexpectedExit: () => {
      console.error('DVC pool Core stopped unexpectedly. The pool is stopping.');
      process.exitCode = 1;
      stop();
    },
  });
  controller.signal.throwIfAborted();
  request = newWorkAfterSync(createCoreRpc({ url: core.rpcUrl, cookieFile: core.cookieFile }));
  await pool.listen({ host: '0.0.0.0', port: stratumPort });
  console.log(`DVC Stratum listening on TCP ${stratumPort} (main, ${options.mode}). Wait for the job-ready log.`);
  if (!controller.signal.aborted) {
    await new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true }));
  }
} catch (error) {
  if (!controller.signal.aborted) {
    console.error('DVC solo pool could not start: ' + error.message);
    process.exitCode = 1;
  }
} finally {
  stop();
  try { await pool?.close(); } catch { process.exitCode = 1; }
  try { await core?.close(); } catch { process.exitCode = 1; }
}

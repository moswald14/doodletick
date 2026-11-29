// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from 'node:crypto';
import { BlockList, isIPv4 } from 'node:net';

const DIRECTORY_URL = 'https://moswald14.github.io/doodletick/network.json';
const BOOTSTRAP_URL = new URL('bootstrap.json', DIRECTORY_URL).href;
const DIRECTORY_LIMIT = 16 * 1024;
const BOOTSTRAP_LIMIT = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5000;
export const DIRECTORY_PEER_LIMIT = 8;
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sha256 = bytes => createHash('sha256').update(bytes).digest();

// Exclude the IANA special-purpose IPv4 ranges and the multicast block.
const excludedPeers = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) excludedPeers.addSubnet(address, prefix);

function publicPeer(peer, port) {
  const suffix = ':' + port;
  if (typeof peer !== 'string' || !peer.endsWith(suffix)) return false;
  const address = peer.slice(0, -suffix.length);
  return isIPv4(address) && !excludedPeers.check(address);
}

function untilAbort(pending, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    const cleanup = () => signal.removeEventListener('abort', stop);
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(pending).then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); },
    );
    if (signal.aborted) { cleanup(); stop(); }
  });
}

async function readBytes(url, limit, fetcher, signal) {
  signal.throwIfAborted();
  const response = await untilAbort(fetcher(url, {
    cache: 'no-cache', redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' }, signal,
  }), signal);
  if (!response.ok || response.redirected || (response.url && response.url !== url) ||
      !response.body || Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Invalid network directory response.');
  }
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(limit);
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await untilAbort(reader.read(), signal);
      if (done) break;
      if (!(value instanceof Uint8Array) || !value.byteLength || size + value.byteLength > limit) {
        throw new Error('Network directory response exceeded its bounds.');
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    signal.throwIfAborted();
    return bytes.subarray(0, size);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const parseJson = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

async function readBootstrap(record, genesis, localHeight, fetcher, signal) {
  if (record?.href !== 'bootstrap.json' || !isHash(record.sha256) || !isHash(record.tip) ||
      !Number.isInteger(record.height) || record.height < 1 || record.height > 128 || record.height <= localHeight) return null;
  const bytes = await readBytes(BOOTSTRAP_URL, BOOTSTRAP_LIMIT, fetcher, signal);
  if (sha256(bytes).toString('hex') !== record.sha256) return null;
  const value = parseJson(bytes);
  if (value?.schema !== 'doodleverse-bootstrap-v1' || value.network !== 'main' ||
      value.genesis !== genesis || value.height !== record.height || value.tip !== record.tip ||
      !Array.isArray(value.blocks) || value.blocks.length !== record.height) return null;
  let previousHash = genesis;
  const blocks = [];
  for (const block of value.blocks) {
    if (!isHash(block?.hash) || typeof block.hex !== 'string' || block.hex.length < 162 ||
        block.hex.length % 2 || !/^[0-9a-f]+$/.test(block.hex)) return null;
    const header = Buffer.from(block.hex.slice(0, 160), 'hex');
    if (Buffer.from(header.subarray(4, 36)).reverse().toString('hex') !== previousHash ||
        sha256(sha256(header)).reverse().toString('hex') !== block.hash) return null;
    previousHash = block.hash;
    blocks.push({ hash: block.hash, hex: block.hex });
  }
  if (previousHash !== record.tip) return null;
  // Core still verifies consensus, transactions and Scrypt proof of work.
  return { schema: value.schema, network: 'main', genesis, height: record.height, tip: record.tip, blocks };
}

export async function loadCoreNetworkDirectory({ genesis, p2pPort, localHeight = 0, fetcher = fetch, signal } = {}) {
  if (!isHash(genesis) || !Number.isInteger(p2pPort) || p2pPort < 1024 || p2pPort > 65535) return null;
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const deadline = signal ? AbortSignal.any([timeout, signal]) : timeout;
  try {
    const directory = parseJson(await readBytes(DIRECTORY_URL, DIRECTORY_LIMIT, fetcher, deadline));
    if (directory?.schema !== 'doodleverse-node-directory-v1' || directory.network !== 'main' ||
        directory.genesis !== genesis || !Array.isArray(directory.peers) || directory.peers.length > DIRECTORY_PEER_LIMIT ||
        new Set(directory.peers).size !== directory.peers.length ||
        !directory.peers.every(peer => publicPeer(peer, p2pPort))) return null;
    const bootstrap = await readBootstrap(directory.bootstrap, genesis, localHeight, fetcher, deadline).catch(() => null);
    signal?.throwIfAborted();
    return { peers: directory.peers, bootstrap };
  } catch {
    return null;
  }
}

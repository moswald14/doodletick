// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadCoreNetworkDirectory } from '../core-network-directory.mjs';

const manifest = JSON.parse(await readFile(new URL('../../doodleverse-core/chain-manifest.json', import.meta.url), 'utf8'));
const { hash: genesis, p2p_port: p2pPort } = manifest.networks.main;
const directoryUrl = 'https://moswald14.github.io/doodletick/network.json';
const bootstrapUrl = 'https://moswald14.github.io/doodletick/bootstrap.json';
const digest = bytes => createHash('sha256').update(bytes).digest();
const peer = '8.8.8.8:' + p2pPort;
const directory = { schema: 'doodleverse-node-directory-v1', network: 'main', genesis, peers: [peer] };
const options = { genesis, p2pPort };

function syntheticBlock(previous, marker) {
  const header = Buffer.alloc(80);
  Buffer.from(previous, 'hex').reverse().copy(header, 4);
  header[76] = marker;
  return { hex: header.toString('hex') + '00', hash: digest(digest(header)).reverse().toString('hex') };
}

const first = syntheticBlock(genesis, 1);
const second = syntheticBlock(first.hash, 2);
const history = {
  schema: 'doodleverse-bootstrap-v1', network: 'main', genesis, height: 2, tip: second.hash, blocks: [first, second],
};

function bootstrapFiles(value = history, overrides = {}) {
  const body = JSON.stringify(value);
  const record = { href: 'bootstrap.json', sha256: digest(body).toString('hex'), height: 2, tip: second.hash, ...overrides };
  return [Response.json({ ...directory, bootstrap: record }), new Response(body)];
}

test('reads only the pinned same-site files and authenticates their genesis, digest and ordered headers', async () => {
  const files = bootstrapFiles();
  const expectedUrls = [directoryUrl, bootstrapUrl];
  const signals = [];
  const answer = await loadCoreNetworkDirectory({
    ...options,
    fetcher(url, init) {
      assert.equal(url, expectedUrls.shift());
      assert.equal(init.cache, 'no-cache');
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      signals.push(init.signal);
      return files.shift();
    },
  });
  assert.deepEqual(expectedUrls, []);
  assert.equal(signals[0], signals[1]);
  assert.deepEqual(answer, { peers: [peer], bootstrap: history });
});

test('rejects malformed directories and non-public, non-canonical or off-port peers', async () => {
  const wrongDirectories = [
    { network: 'test' }, { genesis: 'ab'.repeat(32) }, { schema: 1 },
    { peers: [peer, peer] }, { peers: '8.8.8.8' },
    { peers: Array.from({ length: 9 }, (_, i) => `8.8.8.${i + 1}:${p2pPort}`) },
  ];
  const excludedAddresses = [
    '0.0.0.2', '10.0.0.1', '100.127.255.255', '127.0.0.1', '169.254.169.254', '172.16.0.1',
    '192.0.0.9', '192.0.2.1', '192.31.196.1', '192.52.193.1', '192.88.99.1', '192.168.0.1',
    '192.175.48.1', '198.19.0.1', '198.51.100.2', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    '[::ffff:8.8.8.8]', '8.008.8.8', 'localhost', '8.8.8.8 ',
  ];
  for (const address of excludedAddresses) wrongDirectories.push({ peers: [address + ':' + p2pPort] });
  wrongDirectories.push({ peers: ['8.8.8.8:443'] }, { peers: ['8.8.8.8:0' + p2pPort] });
  for (const changes of wrongDirectories) {
    const fetcher = () => Response.json({ ...directory, ...changes });
    assert.equal(await loadCoreNetworkDirectory({ ...options, fetcher }), null, JSON.stringify(changes));
  }
});

test('rejects altered or malformed bootstrap data without dropping valid peers', async () => {
  const cases = [
    [history, { sha256: 'ab'.repeat(32) }],
    [{ ...history, blocks: [second, first] }],
    [{ ...history, blocks: [first, { ...second, hex: first.hex }] }],
    [{ ...history, blocks: [first, { ...second, hash: first.hash }] }],
    [{ ...history, blocks: [first, { ...second, hex: second.hex.slice(0, 160) }] }],
    [{ ...history, height: 3 }], [{ ...history, tip: first.hash }],
    [{ ...history, schema: 'unknown-bootstrap' }], [{ ...history, network: 'test' }],
    [history, { height: 129 }], [history, { href: '../bootstrap.json' }],
  ];
  for (const [value, changes] of cases) {
    const files = bootstrapFiles(value, changes);
    assert.deepEqual(await loadCoreNetworkDirectory({ ...options, fetcher: () => files.shift() }), { peers: [peer], bootstrap: null });
    assert.equal(files.length, changes?.height > 128 || changes?.href ? 1 : 0);
  }
});

test('fails closed on redirects, unavailable responses and actual or declared byte overflow', async () => {
  for (const response of [
    Response.redirect('https://example.com/network.json'),
    new Response(null, { status: 404 }),
    new Response('{}', { headers: { 'Content-Length': '16385' } }),
    new Response(new Uint8Array(16385)),
  ]) {
    assert.equal(await loadCoreNetworkDirectory({ ...options, fetcher: () => response }), null);
  }
  const [listing] = bootstrapFiles();
  const files = [listing, new Response(new Uint8Array(2 * 1024 * 1024 + 1))];
  assert.deepEqual(await loadCoreNetworkDirectory({ ...options, fetcher: () => files.shift() }), { peers: [peer], bootstrap: null });
});

test('cancels a stalled streaming body and rejects an already-aborted request before fetching', async () => {
  const controller = new AbortController();
  let cancelled = false, calls = 0;
  const stalled = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const pending = loadCoreNetworkDirectory({ ...options, signal: controller.signal, fetcher: () => stalled });
  setImmediate(() => controller.abort());
  assert.equal(await pending, null);
  assert.equal(cancelled, true);
  assert.equal(await loadCoreNetworkDirectory({
    ...options, signal: controller.signal, fetcher: () => { calls++; return Response.json(directory); },
  }), null);
  assert.equal(calls, 0);
});

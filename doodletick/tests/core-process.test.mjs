// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCoreProcess, validateCoreOptions } from '../core-process.mjs';
import { loadCoreNetworkDirectory } from '../core-network-directory.mjs';

const manifestFile = fileURLToPath(new URL('../../doodleverse-core/chain-manifest.json', import.meta.url));
const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
const mainGenesis = manifest.networks.main.hash;
const directoryUrl = 'https://moswald14.github.io/doodletick/network.json';
const bootstrapUrl = new URL('bootstrap.json', directoryUrl).href;
const refreshMs = 5 * 60 * 1000;
const sha256 = bytes => createHash('sha256').update(bytes).digest();

async function fixture(run) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dvc-process-test-'));
  try { await run(dataDir); }
  finally {
    assert.equal(path.dirname(dataDir), os.tmpdir()); assert(path.basename(dataDir).startsWith('dvc-process-test-'));
    await rm(dataDir, { recursive: true, force: true });
  }
}
function mock(dataDir, extra = {}) {
  let child, stopCount = 0, spawnCount = 0, argumentsUsed;
  return {
    options: { binary: process.execPath, manifestFile, dataDir, network: 'regtest', startupTimeoutMs: 30,
      spawnProcess(binary, args, options) {
        spawnCount++; argumentsUsed = { binary, args, options }; child = new EventEmitter(); child.pid = 12345;
        child.kill = () => { child.emit('exit', 0); return true; }; return child;
      },
      async rpcRequest(port, cookie, method) {
        if (method === 'stop') { stopCount++; queueMicrotask(() => child.emit('exit', 0)); return 'Stopping'; }
        if (method === 'getblockchaininfo') return { chain: 'regtest' };
        if (method === 'getblockhash') return manifest.networks.regtest.hash;
        if (method === 'getnetworkinfo') return { subversion: '/DoodleverseCore:1.1.0/' };
        throw Error('Unexpected test RPC');
      }, ...extra },
    get child() { return child; }, get stopCount() { return stopCount; }, get spawnCount() { return spawnCount; }, get argumentsUsed() { return argumentsUsed; }
  };
}

function mockMainnet(dataDir, options, handlers = {}) {
  const control = mock(dataDir, { network: 'main', ...options });
  const fallback = control.options.rpcRequest;
  const methods = {
    getblockchaininfo: () => ({ chain: 'main', blocks: 0, bestblockhash: mainGenesis }),
    getblockhash: () => mainGenesis,
    ...handlers,
  };
  control.options.rpcRequest = async (port, cookie, method, params) => Object.hasOwn(methods, method)
    ? methods[method](params) : fallback(port, cookie, method, params);
  return control;
}

function starterBlocks() {
  const blocks = [];
  let previous = mainGenesis;
  for (const marker of [1, 2, 3]) {
    const header = Buffer.alloc(80);
    Buffer.from(previous, 'hex').reverse().copy(header, 4);
    header[76] = marker;
    const hash = sha256(sha256(header)).reverse().toString('hex');
    blocks.push({ hex: header.toString('hex') + '00', hash });
    previous = hash;
  }
  return blocks;
}

function snapshot(peers, blocks = []) {
  const directory = { schema: 'doodleverse-node-directory-v1', network: 'main', genesis: mainGenesis, peers };
  if (!blocks.length) return { directory };
  const height = blocks.length, tip = blocks.at(-1).hash;
  const body = JSON.stringify({ schema: 'doodleverse-bootstrap-v1', network: 'main', genesis: mainGenesis, height, tip, blocks });
  directory.bootstrap = { href: 'bootstrap.json', sha256: sha256(body).toString('hex'), height, tip };
  return { directory, body };
}

async function tick(t, ms = refreshMs) {
  t.mock.timers.tick(ms);
  await new Promise(resolve => setImmediate(resolve));
}

test('managed Core only accepts bounded concrete peer endpoints and a configured main network', () => {
  assert.deepEqual(validateCoreOptions({ peers: ['10.42.0.7:38474', '[::1]:18474'] }, manifest).peers, ['10.42.0.7:38474', '[::1]:18474']);
  for (const peer of ['example.com:38474', '10.0.0.1:0', '0.0.0.0:38474', '255.255.255.255:38474', '10.0.0.1:38474 -rpcbind=0.0.0.0', '999.1.1.1:38474', 'http://127.0.0.1:38474']) {
    assert.throws(() => validateCoreOptions({ peers: [peer] }, manifest));
  }
  assert.throws(() => validateCoreOptions({ peers: Array(9).fill('10.0.0.1:38474') }, manifest));
  assert.throws(() => validateCoreOptions({ peers: ['10.0.0.1:38474', '10.0.0.1:38474'] }, manifest));
  if (!manifest.mainnet_ready) assert.throws(() => validateCoreOptions({ network: 'main' }, manifest), /not configured/);
  const configured = structuredClone(manifest); configured.mainnet_ready = true;
  configured.networks.main.founder_script = '76a914' + '12'.repeat(20) + '88ac'; configured.networks.main.founder_is_public_test_fixture = false;
  assert.equal(validateCoreOptions({ network: 'main' }, configured).network, 'main');
  configured.networks.main.founder_is_public_test_fixture = true;
  assert.throws(() => validateCoreOptions({ network: 'main' }, configured));
});

test('managed Core starts without wallet keys or remote RPC and closes exactly once', () => fixture(async dataDir => {
  const control = mock(dataDir, { peers: ['10.42.0.7:18474'] });
  const core = await startCoreProcess(control.options);
  assert(core.healthy()); assert.equal(core.rpcUrl, 'http://127.0.0.1:18473');
  assert.equal(core.cookieFile, path.join(dataDir, 'regtest', '.cookie'));
  for (const argument of ['-disablewallet=1', '-txindex=1', '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1', '-listen=0', '-connect=10.42.0.7:18474']) assert(control.argumentsUsed.args.includes(argument));
  assert.equal(control.argumentsUsed.options.shell, false); assert.equal(control.argumentsUsed.options.windowsHide, true);
  await Promise.all([core.close(), core.close()]); assert.equal(control.stopCount, 1); assert.equal(core.healthy(), false);
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'doodleverse-managed.json'), 'utf8')).genesis, manifest.networks.regtest.hash);
}));

test('the public relay can use the block service with a loopback-only native bind', () => fixture(async dataDir => {
  const control = mock(dataDir, { loopbackPeer: true, p2pPort: 31382 });
  const core = await startCoreProcess(control.options);
  try {
    assert.equal(core.blockServicePort, 31382);
    assert.equal(core.chain.hash, manifest.networks.regtest.hash);
    const args = control.argumentsUsed.args;
    assert(args.includes('-listen=1'));
    assert.deepEqual(args.filter(value => value.startsWith('-bind=')), ['-bind=127.0.0.1']);
    assert(args.includes('-rpcbind=127.0.0.1'));
  } finally { await core.close(); }
}));

test('managed default mainnet keeps Pages peers connected and permits normal peer discovery', () => fixture(async dataDir => {
  const address = '8.8.4.4:38474'; // Mock startup arguments; no network connection.
  const control = mockMainnet(dataDir, {
    listen: true,
    async loadDirectory({ genesis, p2pPort }) {
      assert.equal(genesis, manifest.networks.main.hash);
      assert.equal(p2pPort, 38474);
      return { peers: [address], bootstrap: null };
    },
  });
  const core = await startCoreProcess(control.options);
  try {
    const args = control.argumentsUsed.args;
    assert(args.includes('-addnode=' + address));
    assert(args.includes('-listen=1'));
    assert(args.includes('-rpcbind=127.0.0.1'));
    assert(!args.some(argument => argument.startsWith('-connect=')));
  } finally { await core.close(); }
}));

test('a Windows fallback peer starts an offline-directory mainnet and gives way to a published replacement', t => fixture(async dataDir => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fallback = '132.226.48.187:38474', replacement = '1.1.1.1:38474';
  const added = new Set([fallback]);
  let listing = null;
  const control = mockMainnet(dataDir, {
    mainnetFallbackPeers: [fallback],
    loadDirectory: async () => listing,
  }, {
    getaddednodeinfo: () => [...added].map(addednode => ({ addednode })),
    addnode: ([peer, action]) => {
      if (action === 'add') added.add(peer);
      else if (action === 'remove') added.delete(peer);
      else assert.fail('Unexpected peer change');
      return null;
    },
  });
  const core = await startCoreProcess(control.options);
  try {
    assert.deepEqual(control.argumentsUsed.args.filter(argument => argument.startsWith('-addnode=')), ['-addnode=' + fallback]);
    await tick(t);
    assert.deepEqual([...added], [fallback]);
    listing = { peers: [replacement], bootstrap: null };
    await tick(t);
    assert.deepEqual([...added], [replacement]);
    listing = null;
    await tick(t);
    assert.deepEqual([...added], [replacement]);
  } finally { await core.close(); }
}));

test('running mainnet resumes bootstrap validation and updates its public peers without restarting', t => fixture(async dataDir => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const initialPeer = '8.8.4.4:38474', newPeer = '1.1.1.1:38474', manualPeer = '10.42.0.7:38474';
  const blocks = starterBlocks();
  const chain = [mainGenesis];
  const added = new Set([initialPeer, manualPeer]);
  const mutations = [], submitted = [], requests = [];
  let published = snapshot([initialPeer], blocks.slice(0, 1));
  let rejectThirdBlock = true;
  const control = mockMainnet(dataDir, {
    loadDirectory: options => loadCoreNetworkDirectory({ ...options, fetcher(url) {
      requests.push(url);
      if (!published) return new Response(null, { status: 503 });
      return url === directoryUrl ? Response.json(published.directory) : new Response(published.body);
    } }),
  }, {
    getblockchaininfo: () => ({ chain: 'main', blocks: chain.length - 1, bestblockhash: chain.at(-1) }),
    getblockhash: ([height]) => chain[height],
    submitblock: ([hex]) => {
      submitted.push(hex);
      const next = blocks[chain.length - 1];
      if (hex !== next?.hex || (next === blocks[2] && rejectThirdBlock)) return 'rejected';
      chain.push(next.hash);
      return null;
    },
    getaddednodeinfo: () => [...added].map(addednode => ({ addednode })),
    addnode: ([peer, action]) => {
      mutations.push([peer, action]);
      if (action === 'remove') {
        added.delete(peer);
        return null;
      }
      added.add(peer);
      throw Error('Peer was added before the RPC connection closed.');
    },
  });
  const core = await startCoreProcess(control.options);
  try {
    assert.deepEqual(chain, [mainGenesis, blocks[0].hash]);
    assert.deepEqual(requests.splice(0), [directoryUrl, bootstrapUrl]);

    published = null;
    await tick(t);
    assert.deepEqual(requests.splice(0), [directoryUrl]);
    assert.deepEqual(mutations, []);
    assert(core.healthy());

    published = snapshot([newPeer], blocks);
    await tick(t, refreshMs - 1);
    assert.deepEqual(requests, []);
    await tick(t, 1);
    assert.deepEqual(requests.splice(0), [directoryUrl, bootstrapUrl]);
    assert.deepEqual(chain, [mainGenesis, blocks[0].hash, blocks[1].hash]);
    assert.deepEqual(mutations.splice(0), [[initialPeer, 'remove'], [newPeer, 'add']]);
    assert.deepEqual(added, new Set([manualPeer, newPeer]));

    rejectThirdBlock = false;
    await tick(t);
    assert.deepEqual(requests.splice(0), [directoryUrl, bootstrapUrl]);
    assert.deepEqual(chain, [mainGenesis, ...blocks.map(block => block.hash)]);
    assert.deepEqual(submitted, [blocks[0].hex, blocks[1].hex, blocks[2].hex, blocks[2].hex]);
    assert.deepEqual(mutations, []);

    published = snapshot([], blocks);
    await tick(t);
    assert.deepEqual(requests, [directoryUrl]);
    assert.deepEqual(mutations, [[newPeer, 'remove']]);
    assert.deepEqual(added, new Set([manualPeer]));
    assert.equal(control.spawnCount, 1);
    assert(core.healthy());
  } finally { await core.close(); }
}));

test('refresh preserves explicit peers and checks the Core prefix again after download', t => fixture(async dataDir => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const explicit = '10.42.0.7:38474';
  const blocks = starterBlocks();
  const published = snapshot(['1.1.1.1:38474'], blocks);
  let tip = blocks[0].hash, initialFetch = true;
  const requests = [], peerRpcs = [], submitted = [];
  const control = mockMainnet(dataDir, {
    peers: [explicit],
    mainnetFallbackPeers: ['132.226.48.187:38474'],
    loadDirectory: options => loadCoreNetworkDirectory({ ...options, fetcher(url) {
      requests.push(url);
      if (initialFetch) return new Response(null, { status: 503 });
      if (url === directoryUrl) return Response.json(published.directory);
      tip = 'ab'.repeat(32); // P2P changed the local tip while HTTPS was in flight.
      return new Response(published.body);
    } }),
  }, {
    getblockchaininfo: () => ({ chain: 'main', blocks: 1, bestblockhash: tip }),
    getaddednodeinfo: () => { peerRpcs.push('getaddednodeinfo'); return []; },
    addnode: params => peerRpcs.push(params),
    submitblock: params => submitted.push(params),
  });
  const core = await startCoreProcess(control.options);
  try {
    assert.deepEqual(control.argumentsUsed.args.filter(arg => /^-(connect|addnode)=/.test(arg)), ['-connect=' + explicit]);
    initialFetch = false;
    await tick(t);
    assert.deepEqual(requests, [directoryUrl, directoryUrl, bootstrapUrl]);
    assert.deepEqual(submitted, []);
    assert.deepEqual(peerRpcs, []);
    assert(core.healthy());
  } finally { await core.close(); }
}));

for (const unexpectedExit of [false, true]) {
  test(`mainnet refresh stops during ${unexpectedExit ? 'unexpected exit' : 'close'}`, t => fixture(async dataDir => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let fetches = 0, fetchSignal, finishFetch, notifications = 0;
    const control = mockMainnet(dataDir, {
      onUnexpectedExit: () => { notifications++; },
      loadDirectory: options => loadCoreNetworkDirectory({ ...options, fetcher(url, { signal }) {
        if (++fetches === 1) return Response.json(snapshot([]).directory);
        fetchSignal = signal;
        return new Promise(resolve => { finishFetch = resolve; });
      } }),
    });
    const core = await startCoreProcess(control.options);
    try {
      await tick(t);
      assert.equal(fetches, 2);
      assert.equal(fetchSignal.aborted, false);
      await tick(t, 2 * refreshMs);
      assert.equal(fetches, 2);
      if (unexpectedExit) control.child.emit('exit', 1);
      await core.close();
      assert.equal(fetchSignal.aborted, true);
      finishFetch(Response.json(snapshot(['1.1.1.1:38474']).directory));
      await tick(t, 2 * refreshMs);
      assert.equal(fetches, 2);
      assert.equal(core.healthy(), false);
      assert.equal(notifications, unexpectedExit ? 1 : 0);
      assert.equal(control.stopCount, unexpectedExit ? 0 : 1);
    } finally { await core.close(); }
  }));
}

test('a matching restart preserves data and switching networks refuses before launching', () => fixture(async dataDir => {
  const first = mock(dataDir); const core = await startCoreProcess(first.options); await core.close();
  await writeFile(path.join(dataDir, 'kept-fixture.txt'), 'test history');
  const second = mock(dataDir); const restarted = await startCoreProcess(second.options); await restarted.close();
  assert.equal(await readFile(path.join(dataDir, 'kept-fixture.txt'), 'utf8'), 'test history');
  const changed = mock(dataDir, { network: 'test' });
  await assert.rejects(startCoreProcess(changed.options), /different Doodleverse network/); assert.equal(changed.spawnCount, 0);
}));

test('unknown existing node data is preserved and never adopted implicitly', () => fixture(async dataDir => {
  await writeFile(path.join(dataDir, 'wallet-fixture.dat'), 'disposable marker only');
  const control = mock(dataDir);
  await assert.rejects(startCoreProcess(control.options), /unrecognized existing node data/); assert.equal(control.spawnCount, 0);
  assert.equal(await readFile(path.join(dataDir, 'wallet-fixture.dat'), 'utf8'), 'disposable marker only');
}));

test('a different genesis is rejected and the owned child is stopped', () => fixture(async dataDir => {
  const control = mock(dataDir); const normal = control.options.rpcRequest;
  control.options.rpcRequest = (port, cookie, method, params) => method === 'getblockhash' ? '00'.repeat(32) : normal(port, cookie, method, params);
  await assert.rejects(startCoreProcess(control.options), /does not match/); assert.equal(control.stopCount, 1);
}));

test('an unexpected child exit marks the service unhealthy and notifies its supervisor', () => fixture(async dataDir => {
  let notification;
  const control = mock(dataDir, { onUnexpectedExit: error => { notification = error; } });
  const core = await startCoreProcess(control.options);
  control.child.emit('exit', 1); assert.equal(core.healthy(), false); assert.match(notification.message, /stopped unexpectedly/);
  await core.close(); assert.equal(control.stopCount, 0);
}));

test('spawn failure is bounded and does not attempt to stop another service', () => fixture(async dataDir => {
  const control = mock(dataDir);
  const original = control.options.spawnProcess;
  control.options.spawnProcess = (...args) => { const child = original(...args); queueMicrotask(() => child.emit('error', Error('test executable unavailable'))); return child; };
  control.options.rpcRequest = async () => { throw Error('Not ready'); };
  await assert.rejects(startCoreProcess(control.options), /could not start/); assert.equal(control.stopCount, 0);
}));

test('an already aborted startup never spawns or changes node data', () => fixture(async dataDir => {
  const controller = new AbortController(); controller.abort();
  const control = mock(dataDir, { signal: controller.signal });
  await assert.rejects(startCoreProcess(control.options), { name: 'AbortError', code: 'ABORT_ERR' });
  assert.equal(control.spawnCount, 0); assert.equal(control.stopCount, 0);
  assert.deepEqual(await readdir(dataDir), []);
}));

test('aborting a pending readiness RPC promptly closes only the owned node', { timeout: 5000 }, () => fixture(async dataDir => {
  const controller = new AbortController();
  let observed, rejectPending;
  const pending = new Promise((resolve, reject) => { rejectPending = reject; });
  const attempted = new Promise(resolve => { observed = resolve; });
  const control = mock(dataDir, { signal: controller.signal, startupTimeoutMs: 60000 });
  const normal = control.options.rpcRequest;
  control.options.rpcRequest = (port, cookie, method, params) => {
    if (method === 'getblockchaininfo') { observed(); return pending; }
    return normal(port, cookie, method, params);
  };
  const startup = startCoreProcess(control.options);
  const rejected = assert.rejects(startup, { name: 'AbortError', code: 'ABORT_ERR' });
  await attempted;
  await writeFile(path.join(dataDir, 'kept-fixture.txt'), 'test history');
  controller.abort();
  await rejected;
  rejectPending(Error('late readiness failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(control.spawnCount, 1); assert.equal(control.stopCount, 1);
  assert.equal(await readFile(path.join(dataDir, 'kept-fixture.txt'), 'utf8'), 'test history');
}));

test('aborting during a startup retry does not wait for its pause', { timeout: 5000 }, () => fixture(async dataDir => {
  const controller = new AbortController();
  let observed;
  const retry = new Promise(resolve => { observed = resolve; });
  const control = mock(dataDir, { signal: controller.signal, startupTimeoutMs: 60000,
    pause: () => { observed(); return new Promise(() => {}); } });
  const normal = control.options.rpcRequest;
  control.options.rpcRequest = (port, cookie, method, params) => {
    if (method !== 'stop') throw Error('Not ready');
    return normal(port, cookie, method, params);
  };
  const rejected = assert.rejects(startCoreProcess(control.options), { name: 'AbortError', code: 'ABORT_ERR' });
  await retry;
  controller.abort();
  await rejected;
  assert.equal(control.spawnCount, 1); assert.equal(control.stopCount, 1);
}));

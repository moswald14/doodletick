// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { parseScryptCliArgs, runScryptCli, watchMinerInput } from '../../doodleverse-core/windows/mine-scrypt-cli.mjs';
import { CPU_WORKER_CANDIDATES, mineScryptCpu } from '../../doodleverse-core/windows/scrypt-cpu-round.mjs';
import { SCRYPT_NETWORKS } from '../dvc-scrypt-protocol.mjs';

const address = 'nN4Sw2htFVUvZRxFEjazTvw849rJBkNxhz';
const basicArgs = ['--network', 'regtest', '--address', address, '--once'];
const keeper = 'http://127.0.0.1:4439';
const options = parseScryptCliArgs([...basicArgs, '--keeper', keeper]);
const status = { connected: true, network: 'regtest', genesis: SCRYPT_NETWORKS.regtest.genesis };
const work = { status: 'found', nonce: 15, attempts: 128, elapsedMs: 250, backend: 'webgpu' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fixture({ fetchRoute, mineRound, cpuRound, signal, cliOptions = options, expectedNonce = work.nonce } = {}) {
  const calls = [], messages = [], waits = [];
  const jobs = [42, 43].map(height => ({
    address, network: 'regtest', id: height.toString(16).repeat(24), height, expires: 5000,
    header: '2a'.repeat(80), target: '7f' + 'ff'.repeat(31), algorithm: 'scrypt-1024-1-1', rewardAtoms: 5000226000,
  }));
  let current, jobIndex = 0;
  const fetcher = async (url, request) => {
    const route = url.replace(keeper + '/scrypt/', '');
    assert.ok(['status', 'check-address', 'job', 'submit'].includes(route));
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    const body = request.body && JSON.parse(request.body);
    calls.push({ route, body });
    if (route === 'status') assert.equal(request.method, 'GET');
    else {
      assert.equal(request.method, 'POST');
      assert.deepEqual(request.headers, { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' });
    }
    const override = await fetchRoute?.(route, request, current);
    if (override) return override;
    switch (route) {
      case 'status': return json(status);
      case 'check-address':
        assert.deepEqual(body, { address });
        return json({ network: 'regtest' });
      case 'job':
        assert.deepEqual(body, { address });
        current = jobs[jobIndex++];
        return json(current);
      case 'submit':
        assert.deepEqual(body, { id: current.id, nonce: expectedNonce });
        return json({
          accepted: true, address, network: 'regtest', hash: '09'.repeat(32), height: current.height,
          rewardAtoms: current.rewardAtoms, transactionCount: 1, feesAtoms: 226000,
        });
    }
  };
  const run = () => runScryptCli(cliOptions, {
    fetcher, mineRound: mineRound ?? (async params => {
      assert.equal(params.header.length, 80);
      assert.equal(params.cliBatchSize, 128);
      assert.equal(params.target, current.target);
      assert.equal(params.maxSeconds, 4);
      return work;
    }),
    now: () => 1000, signal, cpuRound, log: line => messages.push(line),
    wait: async ms => waits.push(ms),
  });
  return { run, calls, jobs, messages, waits };
}

test('CLI requires an explicit network and public address with a canonical local Keeper origin', () => {
  assert.equal(parseScryptCliArgs(basicArgs).keeper, 'http://127.0.0.1:4329');
  assert.deepEqual(parseScryptCliArgs([...basicArgs, '--batch', '512', '--keeper', keeper + '/']), { ...options, batchSize: 512 });
  assert.throws(() => parseScryptCliArgs([]), /network/);
  assert.throws(() => parseScryptCliArgs(['--network', 'regtest', '--address', 'key-or-password']), /public/);
  for (const url of ['https://127.0.0.1:4329', 'http://localhost:4329', 'http://127.0.0.1:65536',
    'http://127.0.0.1:4329/api', 'http://127.0.0.1:4329/?x=y', 'http://2130706433:4329', 'http://127.0.0.2:4329', 'http://127.0.0.1:4329@elsewhere']) {
    assert.throws(() => parseScryptCliArgs([...basicArgs, '--keeper', url]), /local Keeper/);
  }
  for (const extra of [['--once'], ['--wallet'], ['--batch', '4096'], ['--batch', '0128'], ['--benchmark']]) {
    assert.throws(() => parseScryptCliArgs([...basicArgs, ...extra]));
  }
});

test('CPU workers are explicit, default to one, and have a bounded thread count', () => {
  assert.equal(parseScryptCliArgs(basicArgs).engine, 'gpu');
  assert.equal(parseScryptCliArgs(basicArgs).cpuThreads, undefined);
  assert.equal(parseScryptCliArgs([...basicArgs, '--engine', 'cpu']).cpuThreads, 1);
  const hybrid = parseScryptCliArgs(['--benchmark', '--engine', 'hybrid', '--cpu-threads', '8', '--batch', '2048']);
  assert.equal(hybrid.cpuThreads, 8);
  assert.equal(hybrid.batchSize, 2048);
  for (const threads of ['0', '9', '01', '1.5', '1e0', 'Infinity']) {
    assert.throws(() => parseScryptCliArgs([...basicArgs, '--engine', 'cpu', '--cpu-threads', threads]), /whole number/);
  }
  assert.throws(() => parseScryptCliArgs([...basicArgs, '--cpu-threads', '1']), /cpu or hybrid/);
  assert.throws(() => parseScryptCliArgs([...basicArgs, '--engine', 'cpu', '--batch', '128']), /gpu or hybrid/);
  assert.throws(() => parseScryptCliArgs([...basicArgs, '--engine', 'auto']), /gpu, cpu, or hybrid/);
});

test('benchmark performs only bounded GPU work and reports throughput', async () => {
  const log = [];
  const result = await runScryptCli(parseScryptCliArgs(['--benchmark', '--batch', '256']), {
    fetcher: () => assert.fail('benchmark must not connect'),
    mineRound: async params => {
      assert.deepEqual(params.header, new Uint8Array(80));
      assert.equal(params.target, '0'.repeat(63) + '1');
      assert.equal(params.cliBatchSize, 256);
      assert.equal(params.maxSeconds, 30);
      return { status: 'exhausted', attempts: 256, elapsedMs: 500, backend: 'webgpu' };
    },
    log: line => log.push(line),
  });
  assert.equal(result.attempts, 256);
  assert.match(log[0], /512\.00 H\/s/);
});

test('an accepted receipt binds the result to the job and stops --once after one block', async () => {
  const miner = fixture(), receipt = await miner.run();
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job', 'submit']);
  assert.equal(receipt.height, 42);
  assert.ok(miner.messages.some(line => /512\.00 H\/s/.test(line)));
  assert.match(miner.messages.at(-1), /Accepted block 42 .*Reward 50\.00226000 DVC including 0\.00226000 DVC fees/);
});

test('the CPU worker hashes the exact Scrypt header nonce and checks the inclusive Core target', async () => {
  const header = Uint8Array.from({ length: 80 }, (_, i) => i);
  const candidate = Buffer.from(header);
  const nonce = 0xffffffff;
  candidate.writeUInt32LE(nonce, 76);
  const target = scryptSync(candidate, candidate, 32, { N: 1024, r: 1, p: 1 }).reverse().toString('hex');
  const below = (BigInt('0x' + target) - 1n).toString(16).padStart(64, '0');
  const equal = await mineScryptCpu({ header, target, startNonce: nonce });
  assert.equal(equal.backend, 'cpu');
  assert.equal(equal.status, 'found');
  assert.equal(equal.nonce, nonce);
  assert.equal(equal.attempts, 1);
  const exceeded = await mineScryptCpu({ header, target: below, startNonce: nonce });
  assert.equal(exceeded.status, 'exhausted');
  assert.equal(exceeded.attempts, 1);
  assert.deepEqual(header, Uint8Array.from({ length: 80 }, (_, i) => i));
});

test('CPU CLI passes the selected thread count and does not invoke WebGPU', async () => {
  const miner = fixture({
    cliOptions: { ...options, engine: 'cpu', cpuThreads: 3 },
    mineRound: () => assert.fail('CPU mode invoked WebGPU'),
    cpuRound: async params => {
      assert.equal(params.cpuThreads, 3);
      assert.equal(params.maxSeconds, 4);
      return { ...work, backend: 'cpu' };
    },
  });
  assert.equal((await miner.run()).height, 42);
  assert.match(miner.messages[0], /CPU with 3 workers/);
});

for (const winner of ['webgpu', 'cpu']) {
  test(`hybrid accepts the first ${winner} solution and stops the other engine before submission`, async () => {
    const started = Promise.withResolvers();
    const ranges = new Map();
    const low = 15, high = 1_048_590;
    let running = 0;
    async function run(backend, params) {
      ranges.set(backend, [params.startNonce, params.startNonce + params.maxCandidates]);
      assert.equal(params.cpuThreads, 2);
      if (++running === 2) started.resolve();
      try {
        await started.promise;
        if (backend === winner) return { ...work, backend, nonce: backend === 'webgpu' ? low : high };
        if (!params.signal.aborted) await new Promise(resolve => params.signal.addEventListener('abort', resolve, { once: true }));
        return { ...work, backend, status: 'stopped', nonce: null };
      } finally { running--; }
    }
    const miner = fixture({
      cliOptions: { ...options, engine: 'hybrid', cpuThreads: 2 },
      expectedNonce: winner === 'webgpu' ? low : high,
      fetchRoute(route) { if (route === 'submit') assert.equal(running, 0); },
      mineRound: params => run('webgpu', params),
      cpuRound: params => run('cpu', params),
    });
    assert.equal((await miner.run()).height, 42);
    assert.equal(ranges.get('webgpu')[0], 0);
    assert.equal(ranges.get('webgpu')[1], ranges.get('cpu')[0]);
    assert.equal(ranges.get('cpu')[1] - ranges.get('cpu')[0], 2 * CPU_WORKER_CANDIDATES);
    assert.equal(miner.calls.filter(call => call.route === 'submit').length, 1);
    assert.ok(miner.messages.some(line => /GPU .* H\/s, CPU .* H\/s.*256 hashes/.test(line)));
  });
}

test('a hybrid engine failure aborts its sibling and never posts a candidate', async () => {
  const miner = fixture({
    cliOptions: { ...options, engine: 'hybrid' },
    mineRound: async () => { throw Error('Test GPU failure'); },
    cpuRound: async ({ signal }) => {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { ...work, backend: 'cpu', status: 'stopped', nonce: null };
    },
  });
  await assert.rejects(miner.run(), /Test GPU failure/);
  assert.ok(!miner.calls.some(call => call.route === 'submit'));
});

test('stale submissions wait and use a fresh job, and foreign networks never receive a mining request', async () => {
  let submissions = 0;
  const stale = fixture({ fetchRoute: route => {
    if (route === 'submit' && ++submissions === 1) return json({ error: 'Stale work' }, 409);
  } });
  assert.equal((await stale.run()).height, 43);
  assert.deepEqual(stale.calls.filter(call => call.route === 'submit').map(call => call.body.id), stale.jobs.map(job => job.id));
  assert.equal(stale.waits.length, 1);
  const foreign = fixture({ fetchRoute: route => route === 'status' && json({ ...status, genesis: '0'.repeat(64) }) });
  await assert.rejects(foreign.run(), /different Doodleverse network/);
  assert.deepEqual(foreign.calls.map(call => call.route), ['status']);
});

test('cancellation before submission prevents posting a block', async () => {
  const controller = new AbortController();
  const before = fixture({ signal: controller.signal, mineRound: async () => { controller.abort(); return work; } });
  await before.run();
  assert.ok(before.calls.some(call => call.route === 'job'));
  assert.ok(!before.calls.some(call => call.route === 'submit'));
});

test('cancellation during submission allows a bounded confirmation without starting a new job', async () => {
  const controller = new AbortController();
  const during = fixture({ signal: controller.signal, fetchRoute: (route, request) => {
    if (route === 'submit') {
      controller.abort();
      assert.equal(request.signal.aborted, false);
    }
  } });
  assert.equal((await during.run()).height, 42);
  assert.deepEqual(during.calls.map(call => call.route), ['status', 'check-address', 'job', 'submit']);
});

test('the GUI stop pipe waits for EOF and normal cleanup cancels a pending input read', async () => {
  const options = parseScryptCliArgs([...basicArgs, '--stop-on-stdin']);
  assert.equal(options.stopOnStdin, true);
  assert.equal(parseScryptCliArgs(['--benchmark', '--stop-on-stdin']).stopOnStdin, true);
  assert.equal(parseScryptCliArgs(basicArgs).stopOnStdin, false);

  const stop = new AbortController();
  let input;
  const close = watchMinerInput(new ReadableStream({ start(controller) { input = controller; } }), stop);
  input.enqueue(new Uint8Array([1]));
  assert.equal(stop.signal.aborted, false);
  const aborted = new Promise(resolve => stop.signal.addEventListener('abort', resolve, { once: true }));
  input.close();
  await aborted;
  await close();

  const running = new AbortController();
  let cancelled = false;
  const closePending = watchMinerInput(new ReadableStream({ cancel() { cancelled = true; } }), running);
  await closePending();
  assert.equal(cancelled, true);
  assert.equal(running.signal.aborted, false);
});

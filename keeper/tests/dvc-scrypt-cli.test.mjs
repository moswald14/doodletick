// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { parseScryptCliArgs, parseStratumEndpoint, runScryptCli, watchMinerInput } from '../../doodleverse-core/windows/mine-scrypt-cli.mjs';
import { CPU_WORKER_CANDIDATES, mineScryptCpu } from '../../doodleverse-core/windows/scrypt-cpu-round.mjs';
import { SCRYPT_NETWORKS } from '../dvc-scrypt-protocol.mjs';

const address = 'nN4Sw2htFVUvZRxFEjazTvw849rJBkNxhz';
const basicArgs = ['--network', 'regtest', '--address', address, '--once'];
const keeper = 'http://127.0.0.1:4439';
const options = parseScryptCliArgs([...basicArgs, '--keeper', keeper]);
const statusOptions = parseScryptCliArgs([...basicArgs, '--keeper', keeper, '--status-lines']);
const status = { connected: true, network: 'regtest', genesis: SCRYPT_NETWORKS.regtest.genesis };
const work = { status: 'found', nonce: 15, attempts: 128, elapsedMs: 250, backend: 'webgpu' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const pendingWork = (waitReason, retryAfterSeconds = 2) => json({ error: 'Fixture work is unavailable.', waitReason, retryAfterSeconds }, 503);
const statusLines = messages => messages.filter(line => line.startsWith('DVC_MINER_STATUS '));

function fixture({ fetchRoute, mineRound, cpuRound, signal, log, now = () => 1000, realWait = false,
  cliOptions = options, expectedNonce = work.nonce, openIntaglioFeed } = {}) {
  const calls = [], messages = [], waits = [];
  const jobs = [42, 43].map(height => ({
    address, network: 'regtest', id: height.toString(16).repeat(24), height, expires: 5000,
    header: height.toString(16).repeat(80), target: '7f' + 'ff'.repeat(31), algorithm: 'scrypt-1024-1-1', rewardAtoms: 5000226000,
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
    now, signal, cpuRound, openIntaglioFeed, log: line => { messages.push(line); log?.(line); },
    ...(realWait ? {} : { wait: async ms => waits.push(ms) }),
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

const stratumArgs = ['--stratum', '10.0.0.199:39474', '--worker', 'fixture-worker'];
const stratumOptions = parseScryptCliArgs([...basicArgs, ...stratumArgs, '--status-lines', '--intaglio-entropy']);
const stratumPassword = 'fixture-password-for-pool';
const stratumJob = {
  id: 'fixture-job', network: 'regtest', address, header: new Uint8Array(80), target: '7f' + 'ff'.repeat(31),
  height: 42, rewardAtoms: 5000000000,
};
const stratumReceipt = { ...stratumJob, hash: 'ab'.repeat(32), accepted: true };

test('LAN pool options pin the endpoint and exclude the local Keeper and public hosts', () => {
  assert.deepEqual(parseStratumEndpoint('10.0.0.199:39474'), { host: '10.0.0.199', port: 39474 });
  assert.equal(stratumOptions.keeper, undefined);
  for (const endpoint of [undefined, 'localhost:12', '10.0.0.5:012', '10.0.0.5:12\n', '010.0.0.5:12',
    '10.0.0.5:65536', 'https://10.0.0.5:12', '10.0.0.5:12,example.test', '132.226.48.187:39474']) {
    assert.throws(() => parseStratumEndpoint(endpoint), /LAN DVC/);
  }
  assert.throws(() => parseScryptCliArgs([...basicArgs, ...stratumArgs, '--keeper', keeper]), /either/);
  assert.throws(() => parseScryptCliArgs([...basicArgs, '--worker', 'foo']), /LAN Stratum/);
  assert.throws(() => parseScryptCliArgs([...basicArgs, '--stratum', '10.0.0.199:39474', '--worker', 'foo\n']), /worker/);
  assert.throws(() => parseScryptCliArgs(['--benchmark', ...stratumArgs]), /Benchmark mode/);
});

test('LAN Stratum uses the same mining round and Intaglio sampler, and skips a stale solution', async () => {
  const logs = [], samples = [], waits = [], submitted = [];
  const nextJob = { ...stratumJob, id: 'fresh', height: 43, header: new Uint8Array(80).fill(7) };
  let openAttempts = 0, mined = 0, closed = 0, stale = false;
  const receipt = await runScryptCli(stratumOptions, {
    stratumPassword,
    fetcher: () => assert.fail('the LAN pool should supply work directly'),
    openStratum: async args => {
      assert.equal(args.host, '10.0.0.199');
      assert.equal(args.port, 39474);
      assert.equal(args.address, address);
      assert.equal(args.password, stratumPassword);
      assert.equal(args.worker, 'fixture-worker');
      if (openAttempts++ === 0) throw Object.assign(Error('fixture work unavailable'), { code: 'DVC_STRATUM_WAIT' });
      return {
        nextWork: async () => stale ? nextJob : stratumJob,
        isCurrent: job => job !== stratumJob || !stale,
        submit: async (job, nonce) => {
          submitted.push([job, nonce]);
          return { ...stratumReceipt, height: nextJob.height };
        },
        close: async () => { closed++; },
      };
    },
    mineRound: async args => {
      assert.equal(args.header, mined === 0 ? stratumJob.header : nextJob.header);
      assert.equal(args.target, stratumJob.target);
      args.onProgress({ phase: 'searching', backend: 'webgpu', attempts: 4, nextNonce: 4 });
      if (mined++ === 0) stale = true;
      return { ...work, nextNonce: 128 };
    },
    openIntaglioFeed: async () => ({ sample: (header, _target, nonce) => samples.push([header[0], nonce]), close: () => {} }),
    wait: async ms => waits.push(ms),
    log: line => logs.push(line),
  });
  assert.equal(receipt.height, 43);
  assert.deepEqual(submitted, [[nextJob, work.nonce]]);
  assert.deepEqual(waits, [2000]);
  assert.deepEqual(samples, [[0, 3], [0, 127], [7, 3], [7, 127]]);
  assert.deepEqual(statusLines(logs), ['DVC_MINER_STATUS waiting-pool', 'DVC_MINER_STATUS mining']);
  assert.ok(logs.every(line => !line.includes(stratumPassword)));
  assert.equal(closed, 1);
});

test('a lost block acknowledgement stops a LAN pool run without replaying the submitted proof', async () => {
  for (const code of ['DVC_STRATUM_AMBIGUOUS', 'DVC_STRATUM_CONNECTION']) {
    let opened = 0, posted = 0, closed = 0;
    const run = runScryptCli({ ...stratumOptions, intaglioEntropy: false }, {
      stratumPassword,
      openStratum: async () => {
        opened++;
        return {
          nextWork: async () => stratumJob,
          isCurrent: () => true,
          submit: async () => {
            posted++;
            throw Object.assign(Error('The pool could not confirm the submission.'), { code });
          },
          close: async () => { closed++; },
        };
      },
      mineRound: async () => work,
      wait: () => assert.fail('never reconnect after an unconfirmed submit'),
      log: () => {},
    });
    await assert.rejects(run, { code: 'DVC_STRATUM_AMBIGUOUS' });
    assert.deepEqual([opened, posted, closed], [1, 1, 1]);
  }
});

test('Stop cancels retrying an unreachable LAN pool immediately', { timeout: 1500 }, async () => {
  const stop = new AbortController();
  const firstAttempt = Promise.withResolvers();
  let attempts = 0;
  const run = runScryptCli({ ...stratumOptions, intaglioEntropy: false }, {
    stratumPassword, signal: stop.signal,
    openStratum: async () => {
      attempts++;
      firstAttempt.resolve();
      throw Object.assign(Error('Connection refused.'), { code: 'DVC_STRATUM_CONNECTION' });
    },
    mineRound: () => assert.fail('no work is available during a reconnect wait'),
    log: () => {},
  });
  await firstAttempt.promise;
  await new Promise(resolve => setImmediate(resolve));
  stop.abort();
  await run;
  assert.equal(attempts, 1);
});

test('fatal LAN pool errors during recovery stop the run', async () => {
  for (const code of ['DVC_STRATUM_IDENTITY', 'DVC_STRATUM_AUTH', 'DVC_STRATUM_PROTOCOL', 'DVC_STRATUM_VERIFY_ONLY', 'DVC_STRATUM_CONFIG']) {
    let attempts = 0;
    const delays = [];
    const run = runScryptCli({ ...stratumOptions, intaglioEntropy: false }, {
      stratumPassword,
      openStratum: async () => {
        const errorCode = attempts++ === 0 ? 'DVC_STRATUM_CONNECTION' : code;
        throw Object.assign(Error('Fixture pool error.'), { code: errorCode });
      },
      wait: async delay => delays.push(delay),
      mineRound: () => assert.fail('failed authentication cannot yield mining work'),
      log: () => {},
    });
    await assert.rejects(run, { code });
    assert.equal(attempts, 2);
    assert.deepEqual(delays, [2000]);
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

test('explicit Direct3D selection requires unique lowercase adapter IDs and a GPU engine', () => {
  const ids = ['00000000000000ab', '00000001000000cd'];
  assert.equal(options.gpuDevices, undefined);
  assert.deepEqual(parseScryptCliArgs([...basicArgs, '--gpu-devices', ids.join(',')]).gpuDevices, ids);
  assert.deepEqual(parseScryptCliArgs(['--benchmark', '--engine', 'hybrid', '--gpu-devices', ids[0]]).gpuDevices, [ids[0]]);
  for (const list of [ids[0] + ',', ids[0].toUpperCase(), `${ids[0]},${ids[0]}`, ` ${ids[0]}`, ids[0] + '\n', '1234']) {
    assert.throws(() => parseScryptCliArgs(['--benchmark', '--gpu-devices', list]), /unique 16-digit lowercase/);
  }
  const maximum = Array.from({ length: 33 }, (_, index) => index.toString(16).padStart(16, '0'));
  assert.equal(parseScryptCliArgs(['--benchmark', '--gpu-devices', maximum.slice(1).join(',')]).gpuDevices.length, 32);
  assert.throws(() => parseScryptCliArgs(['--benchmark', '--gpu-devices', maximum.join(',')]), /1 to 32/);
  assert.throws(() => parseScryptCliArgs(['--benchmark', '--engine', 'cpu', '--gpu-devices', ids[0]]), /gpu or hybrid/);
});

test('a selected-card benchmark reports Direct3D and requires work from every selected card', async () => {
  const selected = parseScryptCliArgs(['--benchmark', '--gpu-devices', '0000000000000001,0000000000000002']);
  const messages = [];
  const benchmark = { ...work, backend: 'direct3d', gpuDevicesCompleted: 2 };
  assert.equal(await runScryptCli(selected, { mineRound: async () => benchmark, log: line => messages.push(line) }), benchmark);
  assert.match(messages[0], /Direct3D \(2 selected GPUs\) benchmark/);
  await assert.rejects(runScryptCli(selected, {
    mineRound: async () => ({ ...benchmark, gpuDevicesCompleted: 1 }),
  }), /ended before every selected/);
});

test('benchmark performs only bounded GPU work and reports throughput', async () => {
  const log = [];
  const result = await runScryptCli(parseScryptCliArgs(['--benchmark', '--batch', '256', '--status-lines']), {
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
  assert.deepEqual(statusLines(log), []);
});

test('an accepted receipt binds the result to the job and stops --once after one block', async () => {
  const miner = fixture(), receipt = await miner.run();
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job', 'submit']);
  assert.equal(receipt.height, 42);
  assert.deepEqual(statusLines(miner.messages), []);
  assert.ok(miner.messages.some(line => /512\.00 H\/s/.test(line)));
  assert.match(miner.messages.at(-1), /Accepted block 42 .*Reward 50\.00226000 DVC including 0\.00226000 DVC fees/);
});

test('the optional Intaglio feed receives only completed GPU nonces and closes after mining', async () => {
  assert.throws(() => parseScryptCliArgs(['--benchmark', '--intaglio-entropy']), /Benchmark mode/);
  const events = [], cliOptions = parseScryptCliArgs([...basicArgs, '--keeper', keeper, '--intaglio-entropy']);
  const miner = fixture({
    cliOptions,
    openIntaglioFeed: async () => ({
      sample: (_header, _target, nonce) => events.push(nonce),
      close: () => events.push('closed'),
    }),
    mineRound: async ({ onProgress }) => {
      onProgress({ backend: 'webgpu', phase: 'searching', attempts: 0, nextNonce: 0 });
      onProgress({ backend: 'webgpu', phase: 'searching', attempts: 8, nextNonce: 8 });
      return { ...work, attempts: 16, nextNonce: 16 };
    },
  });
  assert.equal((await miner.run()).accepted, true);
  assert.deepEqual(events, [7, 14, 'closed']);
  assert.equal((await fixture({ openIntaglioFeed: () => assert.fail('the default is opt-out') }).run()).accepted, true);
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
  const tried = [];
  const exceeded = await mineScryptCpu({ header, target: below, startNonce: nonce, onSearchedNonce: nonce => tried.push(nonce) });
  assert.equal(exceeded.status, 'exhausted');
  assert.equal(exceeded.attempts, 1);
  assert.deepEqual(tried, [nonce]);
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

test('typed job waits back off across both reasons, report transitions once, and revalidate a fresh job', async () => {
  const reasons = ['syncing', 'syncing', 'no-peers', 'no-peers', 'no-peers'];
  const miner = fixture({
    cliOptions: statusOptions,
    fetchRoute: route => { if (route === 'job' && reasons.length) return pendingWork(reasons.shift()); },
    mineRound: async ({ header }) => {
      assert.equal(header[0], 42);
      assert.deepEqual(miner.calls.slice(-2).map(call => call.route), ['job', 'status']);
      assert.equal(miner.messages.at(-1).startsWith('Mining Doodleverse'), true);
      return work;
    },
  });
  assert.equal((await miner.run()).height, 42);
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', ...Array(6).fill('job'), 'status', 'submit']);
  assert.deepEqual(miner.waits, [2000, 4000, 8000, 10000, 10000]);
  assert.deepEqual(statusLines(miner.messages), [
    'DVC_MINER_STATUS waiting-sync', 'DVC_MINER_STATUS waiting-peers', 'DVC_MINER_STATUS mining',
  ]);
  assert.equal(miner.messages.filter(line => line.startsWith('Waiting for Keeper')).length, 2);
});

test('the bounded server hint is a minimum and a completed recovery resets the backoff', async () => {
  const jobReplies = [pendingWork('syncing', 3), pendingWork('syncing', 1), undefined, pendingWork('no-peers', 1)];
  let submissions = 0;
  const miner = fixture({
    cliOptions: statusOptions,
    fetchRoute(route) {
      if (route === 'job') return jobReplies.shift();
      if (route === 'submit' && ++submissions === 1) return json({ error: 'Stale work' }, 409);
    },
  });
  assert.equal((await miner.run()).height, 43);
  assert.deepEqual(miner.waits, [3000, 4000, 2000, 2000]);
  assert.deepEqual(miner.calls.filter(call => call.route === 'submit').map(call => call.body.id), miner.jobs.map(job => job.id));
  assert.deepEqual(statusLines(miner.messages), [
    'DVC_MINER_STATUS waiting-sync', 'DVC_MINER_STATUS mining', 'DVC_MINER_STATUS waiting-peers', 'DVC_MINER_STATUS mining',
  ]);
});

test('Stop cancels a real readiness delay and prevents any follow-up request or hashing', { timeout: 1500 }, async () => {
  const controller = new AbortController();
  const waiting = Promise.withResolvers();
  const miner = fixture({
    cliOptions: statusOptions, signal: controller.signal, realWait: true,
    fetchRoute: route => { if (route === 'job') return pendingWork('no-peers', 10); },
    mineRound: () => assert.fail('hashed while waiting for peers'),
    log: line => { if (line === 'DVC_MINER_STATUS waiting-peers') waiting.resolve(); },
  });
  const run = miner.run();
  await waiting.promise;
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job']);
  controller.abort();
  await run;
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job']);
  assert.deepEqual(statusLines(miner.messages), ['DVC_MINER_STATUS waiting-peers']);
});

test('recovery refuses a wrong Keeper genesis before announcing mining or searching', async () => {
  let jobs = 0, statuses = 0;
  const miner = fixture({
    cliOptions: statusOptions,
    fetchRoute(route) {
      if (route === 'job' && ++jobs === 1) return pendingWork('syncing');
      if (route === 'status' && ++statuses === 2) return json({ ...status, genesis: '0'.repeat(64) });
    },
    mineRound: () => assert.fail('hashed work from a different network'),
  });
  await assert.rejects(miner.run(), /different Doodleverse network/);
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job', 'job', 'status']);
  assert.deepEqual(statusLines(miner.messages), ['DVC_MINER_STATUS waiting-sync']);
});

test('a job that expires during Keeper identity revalidation is discarded before mining resumes', async () => {
  let jobs = 0, statuses = 0, clock = 1000;
  const miner = fixture({
    cliOptions: statusOptions,
    now: () => clock,
    fetchRoute(route) {
      if (route === 'job' && ++jobs === 1) return pendingWork('syncing');
      if (route === 'status' && ++statuses === 2) clock = 5000;
    },
    mineRound: async ({ header, maxSeconds }) => {
      assert.equal(header[0], 43);
      assert.equal(maxSeconds, 4);
      return work;
    },
  });
  miner.jobs[1].expires = 9000;
  assert.equal((await miner.run()).height, 43);
  assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job', 'job', 'status', 'job', 'status', 'submit']);
  assert.deepEqual(statusLines(miner.messages), ['DVC_MINER_STATUS waiting-sync', 'DVC_MINER_STATUS mining']);
});

test('only recognized job 503 replies with a bounded numeric integer delay can enter readiness waiting', async () => {
  const typed = { error: 'Keeper declined the job.', waitReason: 'syncing', retryAfterSeconds: 2 };
  for (const [body, code] of [
    [{ error: typed.error }, 503], [{ ...typed, waitReason: 'unknown' }, 503], [{ ...typed, waitReason: ['syncing'] }, 503],
    ...[undefined, '2', null, 1.5, 0, 11].map(retryAfterSeconds => [{ ...typed, retryAfterSeconds }, 503]),
    [{ ...typed, error: undefined }, 503], [typed, 502],
  ]) {
    let jobs = 0;
    const miner = fixture({
      cliOptions: statusOptions,
      fetchRoute: route => { if (route === 'job' && ++jobs === 1) return json(body, code); },
      mineRound: () => assert.fail('hashed after an invalid readiness reply'),
    });
    await assert.rejects(miner.run(), /Keeper declined the job|Keeper refused the mining request/);
    assert.deepEqual(miner.calls.map(call => call.route), ['status', 'check-address', 'job']);
    assert.deepEqual(miner.waits, []);
    assert.deepEqual(statusLines(miner.messages), []);
  }
});

test('readiness metadata on unrelated routes never retries, even after hashing a candidate', async () => {
  for (const failingRoute of ['status', 'check-address', 'submit']) {
    const miner = fixture({ cliOptions: statusOptions, fetchRoute: route => {
      if (route === failingRoute) return pendingWork('syncing');
    } });
    await assert.rejects(miner.run(), /Fixture work is unavailable/);
    const routes = ['status', 'check-address', 'job', 'submit'];
    assert.deepEqual(miner.calls.map(call => call.route), routes.slice(0, routes.indexOf(failingRoute) + 1));
    assert.deepEqual(miner.waits, []);
    assert.deepEqual(statusLines(miner.messages), failingRoute === 'submit' ? ['DVC_MINER_STATUS mining'] : []);
  }
});

test('a confirmed 429 waits for fresh work, while a lost submission reply ends the session without replay', async () => {
  let submissions = 0;
  const busy = fixture({ fetchRoute: route => {
    if (route === 'submit' && ++submissions === 1) return json({ error: 'Busy' }, 429);
  } });
  assert.equal((await busy.run()).height, 43);
  assert.deepEqual(busy.waits, [2000]);
  assert.deepEqual(busy.calls.filter(call => call.route === 'submit').map(call => call.body.id), busy.jobs.map(job => job.id));
  const lost = fixture({ fetchRoute: route => { if (route === 'submit') throw TypeError('Connection lost'); } });
  await assert.rejects(lost.run(), /did not confirm the block submission/);
  assert.deepEqual(lost.calls.map(call => call.route), ['status', 'check-address', 'job', 'submit']);
  assert.deepEqual(lost.waits, []);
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

// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { createDesktopGpuSession } from '../../doodleverse-core/windows/desktop-gpu-round.mjs';
import { parseScryptCliArgs, runScryptCli } from '../../doodleverse-core/windows/mine-scrypt-cli.mjs';
import { SCRYPT_NETWORKS } from '../dvc-scrypt-protocol.mjs';

const ids = ['0000000000000001', '0000000000000002'];
const header = Uint8Array.from({ length: 80 }, (_, index) => index);
const easyTarget = 'f'.repeat(64);
const hardTarget = '0'.repeat(63) + '1';
const nonceLimit = 0x1_0000_0000;

function fakeWorkers({ failingId } = {}) {
  const starts = [], requests = [], killed = [], waiting = new Map();
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  return {
    starts, requests, killed,
    request(index) {
      if (requests[index]) return Promise.resolve(requests[index]);
      const pending = Promise.withResolvers();
      waiting.set(index, pending.resolve);
      return pending.promise;
    },
    spawnWorker(id, batch) {
      starts.push({ id, batch });
      let stdout, stderr, active = true;
      const status = Promise.withResolvers();
      const reply = text => stdout.enqueue(encoder.encode(text));
      function exit(code) {
        if (!active) return;
        active = false;
        stdout.close();
        stderr.close();
        status.resolve({ code, success: code === 0 });
      }
      const child = {
        stdout: new ReadableStream({ start(controller) { stdout = controller; } }),
        stderr: new ReadableStream({ start(controller) { stderr = controller; } }),
        stdin: new WritableStream({ write(value) {
          const match = /^SEARCH ([0-9a-f]{160}) ([0-9a-f]{64}) ([0-9]+) ([0-9]+)\n$/.exec(decoder.decode(value));
          assert.ok(match, 'valid SEARCH record');
          const request = { id, header: match[1], target: match[2], start: Number(match[3]), count: Number(match[4]), reply };
          waiting.get(requests.push(request) - 1)?.(request);
        } }),
        status: status.promise,
        kill() { if (active) killed.push(id); exit(1); },
      };
      if (id === failingId) {
        stderr.enqueue(encoder.encode('This adapter is unavailable.\r\n'));
        exit(1);
      } else reply('READY\r\n');
      return child;
    },
  };
}

function roundFixture(t, devices = ids) {
  const workers = fakeWorkers();
  const session = createDesktopGpuSession(devices, 128, workers);
  const stop = new AbortController();
  t.after(async () => { stop.abort(); await setImmediate(); await session.close(); });
  return {
    ...workers,
    mine: options => session.mine({ header, startNonce: 0, target: easyTarget, maxSeconds: 2, signal: stop.signal, ...options }),
    stop,
  };
}

test('Direct3D devices take concurrent, disjoint batches and can return the final uint32 nonce', { timeout: 4000 }, async t => {
  const f = roundFixture(t);
  const source = header.slice(), fixed = Buffer.from(header);
  const final = nonceLimit - 1, start = nonceLimit - 260;
  fixed.writeUInt32LE(final, 76);
  const target = scryptSync(fixed, fixed, 32, { N: 1024, r: 1, p: 1 }).reverse().toString('hex');
  const samples = [];
  const round = f.mine({ header: source, target, startNonce: start, maxCandidates: 1000, onSearchedNonce: nonce => samples.push(nonce) });
  const [first, second] = await Promise.all([f.request(0), f.request(1)]);
  assert.deepEqual([first, second].map(item => [item.id, item.start, item.count]), [[ids[0], start, 128], [ids[1], start + 128, 128]]);
  assert.ok(f.requests.every(item => item.header === Buffer.from(header).toString('hex') && item.target === target));
  source.fill(0xff);
  first.reply('RESULT 128 -\n');
  second.reply('RESULT 128 -\r\n');
  const third = await f.request(2);
  assert.deepEqual([third.start, third.count], [start + 256, 4]);
  third.reply(`RESULT 4 ${final}\n`);
  const result = await round;
  assert.deepEqual({ ...result, elapsedMs: 0 }, {
    status: 'found', nonce: final, backend: 'direct3d', attempts: 260, elapsedMs: 0, gpuDevicesCompleted: 2,
  });
  assert.equal(f.requests.length, 3);
  assert.deepEqual(samples.sort((a, b) => a - b), [start, start + 128, start + 256]);
});

test('card workers persist and a late result from a winning round is drained before the next header', { timeout: 4000 }, async t => {
  const f = roundFixture(t);
  const round = f.mine({ maxCandidates: 256 });
  const [first, second] = await Promise.all([f.request(0), f.request(1)]);
  first.reply('RESULT 128 0\n');
  assert.equal((await round).nonce, 0);

  const next = f.mine({ header: new Uint8Array(80), target: hardTarget, maxCandidates: 256 });
  await setImmediate();
  assert.equal(f.requests.length, 2);
  second.reply('RESULT 128 128\n');
  const nextRequests = await Promise.all([f.request(2), f.request(3)]);
  for (const request of nextRequests) {
    assert.equal(request.header, '0'.repeat(160));
    request.reply('RESULT 128 -\n');
  }
  const result = await next;
  assert.equal(result.status, 'exhausted');
  assert.equal(result.attempts, 256);
  assert.deepEqual(f.starts, ids.map(id => ({ id, batch: 128 })));
});

test('Stop returns before an outstanding batch and discards its late candidate', { timeout: 4000 }, async t => {
  const f = roundFixture(t, [ids[0]]);
  const round = f.mine({ maxCandidates: 256 });
  const request = await f.request(0);
  f.stop.abort();
  const result = await round;
  assert.equal(result.status, 'stopped');
  assert.equal(result.attempts, 0);
  request.reply('RESULT 128 0\n');
  await setImmediate();
  assert.equal(f.requests.length, 1);
});

test('a round deadline still applies while the native helper is in flight', { timeout: 4000 }, async t => {
  const f = roundFixture(t, [ids[0]]);
  const round = f.mine({ maxCandidates: 256, maxSeconds: 0.1 });
  await f.request(0);
  const result = await round;
  assert.equal(result.status, 'exhausted');
  assert.equal(result.attempts, 0);
});

test('invalid native counts, out-of-range nonces and forged proofs fail closed', { timeout: 4000 }, async t => {
  for (const [reply, error] of [
    ['RESULT 127 -\n', /invalid batch result/],
    ['RESULT 128 128\n', /outside its nonce range/],
    ['RESULT 128 0\n', /failed independent Scrypt digest verification/],
  ]) {
    const f = roundFixture(t, [ids[0]]);
    const round = f.mine({ target: hardTarget });
    (await f.request(0)).reply(reply);
    await assert.rejects(round, error);
    assert.equal(f.requests.length, 1);
  }
});

test('an unavailable selected adapter prevents hybrid CPU work and closes the other helper', { timeout: 4000 }, async () => {
  const f = fakeWorkers({ failingId: ids[1] });
  const options = parseScryptCliArgs(['--benchmark', '--engine', 'hybrid', '--gpu-devices', ids.join(',')]);
  await assert.rejects(runScryptCli(options, {
    spawnGpuWorker: f.spawnWorker,
    fetcher: () => assert.fail('benchmark must remain offline'),
    cpuRound: () => assert.fail('CPU work started before every selected GPU was ready'),
  }), /Direct3D GPU 0000000000000002 failed.*adapter is unavailable/);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.killed, [ids[0]]);
});

test('a helper failure after its job expires stops the CLI even while Keeper is busy', { timeout: 4000 }, async () => {
  const f = fakeWorkers();
  const address = 'nN4Sw2htFVUvZRxFEjazTvw849rJBkNxhz';
  const options = parseScryptCliArgs(['--network', 'regtest', '--address', address, '--gpu-devices', ids[0]]);
  const retrying = Promise.withResolvers(), reply = Promise.withResolvers();
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  let clock = 1000, jobs = 0;
  const run = runScryptCli(options, {
    spawnGpuWorker: f.spawnWorker,
    now: () => clock,
    log() {},
    wait: () => assert.fail('a fatal GPU error should stop the retry'),
    async fetcher(url) {
      if (url.endsWith('/status')) return json({ connected: true, network: 'regtest', genesis: SCRYPT_NETWORKS.regtest.genesis });
      if (url.endsWith('/check-address')) return json({ network: 'regtest' });
      assert.ok(url.endsWith('/job'));
      if (++jobs === 1) return json({
        address, network: 'regtest', id: '01'.repeat(24), height: 42, expires: 1100,
        header: '0'.repeat(160), target: hardTarget, algorithm: 'scrypt-1024-1-1', rewardAtoms: 5000000000,
      });
      retrying.resolve();
      return reply.promise;
    },
  });
  const active = await f.request(0);
  clock = 1100;
  await retrying.promise;
  active.reply('ERROR Fixture lost the graphics device.\n');
  await setImmediate();
  reply.resolve(json({ error: 'Keeper is busy.' }, 429));
  await assert.rejects(run, /Fixture lost the graphics device/);
  assert.equal(jobs, 2);
});

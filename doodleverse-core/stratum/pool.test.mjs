// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { createCoreRpc } from '../../keeper/dvc-scrypt-node.mjs';
import { isLocalDvcStratumHost, openDvcStratum } from '../windows/dvc-stratum-client.mjs';
import { parseScryptCliArgs, runScryptCli } from '../windows/mine-scrypt-cli.mjs';
import { createSoloPool } from './pool.mjs';
import { scryptShareTarget } from './work.mjs';

const regtestGenesis = 'e410039c6dc7111cf8b680962a2fc7fdafec5878f96dce4e79043d754417a44e';
const founderScript = '76a914751e76e8199196d454941c45d1b3a323f1433bd688ac';
const payoutAddress = 'n6QoDEftSDbbBeAB9HPrH3yEQCUSttBwtL';
const payoutScript = '76a914111111111111111111111111111111111111111188ac';
const worker = 'dvc.test';
const password = 'disposable-worker';
const now = () => 1_794_873_800_000;
const digest = bytes => createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest();

function fixture() {
  const tx = Buffer.from('02000000' + '01'.repeat(32), 'hex');
  const state = {
    tip: regtestGenesis, genesis: regtestGenesis, height: 2, refusal: undefined, loseAck: false, submissions: [], block: undefined,
    transactions: [{ data: tx.toString('hex'), txid: digest(tx).reverse().toString('hex'), fee: 1_000_000 }],
  };
  const template = () => ({
    version: 0x44560004, height: state.height, curtime: now() / 1000, mintime: now() / 1000 - 10,
    previousblockhash: state.tip, bits: '207fffff', target: '7fffff' + '00'.repeat(29), rules: [], vbrequired: 0,
    transactions: state.transactions, coinbasevalue: 5_001_000_000, dvcminerreward: 5_001_000_000,
  });
  const rpc = async (method, params = []) => {
    switch (method) {
      case 'getblockhash': return state.genesis;
      case 'getnetworkinfo': return { subversion: '/DoodleverseCore:1.1.0/', connections: 1 };
      case 'getblockchaininfo': return { chain: 'regtest', blocks: state.height - 1 };
      case 'getblocktemplate':
        if (state.refusal) throw Object.assign(new Error('fixture refusal'), { rpcCode: state.refusal });
        return template();
      case 'getbestblockhash': return state.tip;
      case 'submitblock': {
        state.submissions.push(params[0]);
        state.block = digest(Buffer.from(params[0].slice(0, 160), 'hex')).reverse().toString('hex');
        if (state.loseAck) throw new Error('ack lost');
        return null;
      }
      case 'getblockheader': return { hash: state.block, height: state.height, confirmations: 1 };
      default: throw new Error('Unexpected RPC method');
    }
  };
  return { state, rpc };
}

async function connect(port) {
  const socket = createConnection({ port, host: '127.0.0.1' });
  await once(socket, 'connect');
  const input = createInterface({ input: socket, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const read = async () => {
    const line = await input.next();
    return line.done ? undefined : JSON.parse(line.value);
  };
  const send = (id, method, params = []) => {
    socket.write(JSON.stringify({ id, method, params }) + '\n');
  };
  return { socket, read, send, call: (id, method, params) => { send(id, method, params); return read(); } };
}

async function handshake(port) {
  const miner = await connect(port);
  const { result } = await miner.call(1, 'mining.subscribe', ['DVC test miner']);
  assert.equal(result[0][1][0], 'mining.notify');
  assert.match(result[1], /^[0-9a-f]{8}$/);
  assert.equal(result[2], 4);
  assert.deepEqual(await miner.call(2, 'mining.extranonce.subscribe'), { id: 2, result: true, error: null });
  assert.deepEqual(await miner.call(3, 'mining.authorize', [worker, password]), { id: 3, result: true, error: null });
  assert.deepEqual(await miner.read(), { id: null, method: 'mining.set_difficulty', params: [50_000] });
  const job = await miner.read();
  assert.equal(job.method, 'mining.notify');
  assert.equal(job.params[8], true);
  return { ...miner, extraNonce: result[1], job: job.params };
}

function solve(miner, job = miner.job, matchesTarget = true, rollTime = 0) {
  // Decode the public Stratum fields as a miner would. No server-side
  // serialization, merkle, or proof helper contributes to the candidate.
  const [id, prev, coinbase1, coinbase2, branches, version, bits, time] = job;
  const extraNonce2 = '00000001';
  const coinbase = Buffer.from(coinbase1 + miner.extraNonce + extraNonce2 + coinbase2, 'hex');
  const merkle = branches.reduce((root, branch) => digest(Buffer.concat([root, Buffer.from(branch, 'hex')])), digest(coinbase));
  const header = Buffer.alloc(80);
  header.writeUInt32LE(Number.parseInt(version, 16), 0);
  const words = Buffer.from(prev, 'hex');
  for (let offset = 0; offset < 32; offset += 4) header.writeUInt32LE(words.readUInt32BE(offset), 4 + offset);
  merkle.copy(header, 36);
  const ntime = Number.parseInt(time, 16) + rollTime;
  header.writeUInt32LE(ntime, 68);
  header.writeUInt32LE(Number.parseInt(bits, 16), 72);
  assert.equal(bits, '207fffff');
  const regtestTarget = 0x7fffffn << 232n;
  for (let nonce = 0; nonce < 100; nonce++) {
    header.writeUInt32LE(nonce, 76);
    const pow = BigInt('0x' + scryptSync(header, header, 32, { N: 1024, r: 1, p: 1 }).reverse().toString('hex'));
    if ((pow <= regtestTarget) === matchesTarget) return {
      params: [worker, id, extraNonce2, ntime.toString(16).padStart(8, '0'), nonce.toString(16).padStart(8, '0')],
      header, coinbase,
    };
  }
  throw new Error('Disposable regtest proof not found');
}

function solveWindowsJob(job, matchesTarget = true) {
  const header = Buffer.from(job.header);
  const blockTarget = BigInt('0x' + job.target);
  for (let nonce = 0; nonce < 100; nonce++) {
    header.writeUInt32LE(nonce, 76);
    const pow = BigInt('0x' + scryptSync(header, header, 32, { N: 1024, r: 1, p: 1 }).reverse().toString('hex'));
    if ((pow <= blockTarget) !== matchesTarget) continue;
    assert.ok(pow > scryptShareTarget(50_000), 'Proof should demonstrate the distinct network target.');
    return { nonce, hash: digest(header).reverse().toString('hex') };
  }
  throw new Error('Disposable regtest proof not found');
}

const openWindowsMiner = (port, options = {}) => openDvcStratum({ host: '127.0.0.1', port, worker, password, address: payoutAddress, network: 'regtest', ...options });

async function listen(t, rpc, options = {}, requestedPort = 0) {
  const pool = createSoloPool({ rpc, network: 'regtest', address: payoutAddress, worker, password, now, ...options });
  t.after(() => pool.close());
  const { port } = await pool.listen({ port: requestedPort });
  await pool.refresh();
  return { pool, port };
}

test('Stratum difficulty uses Scrypt share units and mainnet requires the NiceHash minimum', () => {
  assert.equal(scryptShareTarget(1), 0xffffn << 224n);
  assert.equal(scryptShareTarget(50_000), BigInt('0x000000014f8a0902de00d1b71758e219652bd3c36113404ea4a8c154c985f06f'));
  assert.throws(() => createSoloPool({ rpc: fixture().rpc, network: 'main', address: 'DrMNk6EFRQ8zbLS8MAktyt2PwxyYThW1tp', worker, password, difficulty: 49_999 }), /50000/);
});

test('worker authorization, verify-only reward, malformed fields and duplicate shares', { timeout: 8_000 }, async t => {
  const { state, rpc } = fixture();
  const { port } = await listen(t, rpc);
  const anonymous = await connect(port);
  assert.equal((await anonymous.call(0, 'dvc.status')).error[0], 24);
  assert.deepEqual(await anonymous.call(1, 'mining.configure', [['version-rolling', 'subscribe-extranonce'], {}]), {
    id: 1, result: { 'version-rolling': false, 'subscribe-extranonce': false }, error: null,
  });
  assert.equal((await anonymous.call(2, 'mining.authorize', [worker, password])).error[0], 25);
  await anonymous.call(3, 'mining.subscribe');
  assert.equal((await anonymous.call(4, 'mining.authorize', [worker, 'wrong-password'])).error[0], 24);
  assert.equal(await anonymous.read(), undefined);

  const miner = await handshake(port);
  const candidate = solve(miner);
  assert.equal(Buffer.from(candidate.header.subarray(4, 36)).reverse().toString('hex'), state.tip);
  assert.ok(candidate.coinbase.includes(Buffer.from(payoutScript, 'hex')));
  assert.equal(miner.job[4].length, 1);
  assert.equal((await miner.call(4, 'mining.submit', solve(miner, miner.job, false).params)).error[0], 23);
  assert.equal((await miner.call(5, 'mining.submit', [worker, miner.job[0], '00000001', '00000000', '00000000'])).error[0], 20);
  assert.deepEqual(await miner.call(6, 'mining.submit', candidate.params), { id: 6, result: true, error: null });
  assert.equal((await miner.call(7, 'mining.submit', candidate.params)).error[0], 22);
  assert.equal(state.submissions.length, 0);
});

test('Windows miner pins the actual payout, rejects verify mode, and uses LAN addresses only', { timeout: 8_000 }, async t => {
  const { rpc } = fixture();
  const { port } = await listen(t, rpc);
  await assert.rejects(openWindowsMiner(port), { code: 'DVC_STRATUM_VERIFY_ONLY' });
  await assert.rejects(openWindowsMiner(port, { address: 'nFXpqKGstGktjrogxmR28tu6ccJCfGSTEk' }), { code: 'DVC_STRATUM_IDENTITY' });
  await assert.rejects(openWindowsMiner(port, { password: 'disposable-wrong-password' }), { code: 'DVC_STRATUM_AUTH' });
  await assert.rejects(openWindowsMiner(port, { host: '198.51.100.1' }), { code: 'DVC_STRATUM_CONFIG' });
  assert.ok(isLocalDvcStratumHost('10.0.0.199'));
  assert.ok(!isLocalDvcStratumHost('172.32.1.1'));
  assert.ok(!isLocalDvcStratumHost('localhost'));
});

test('Windows miner rotates its coinbase nonce and submits an actual DVC block proof', { timeout: 8_000 }, async t => {
  const { state, rpc } = fixture();
  state.height = 339;
  const { port } = await listen(t, rpc, { submitBlocks: true });
  const miner = await openWindowsMiner(port);
  t.after(() => miner.close());
  assert.equal(miner.status.height, 339);
  assert.equal(miner.status.genesis, regtestGenesis);
  const first = await miner.nextWork();
  const second = await miner.nextWork();
  assert.equal(first.target, '7fffff' + '00'.repeat(29));
  assert.notEqual(first.id, second.id);
  assert.notDeepEqual(first.header.slice(36, 68), second.header.slice(36, 68));
  assert.ok(miner.isCurrent(second));
  await assert.rejects(miner.submit(second, solveWindowsJob(second, false).nonce), { code: 'DVC_STRATUM_PROOF' });
  assert.equal(state.submissions.length, 0);
  const { hash, nonce } = solveWindowsJob(second);
  const receipt = await miner.submit(second, nonce);
  assert.equal(receipt.hash, hash);
  assert.equal(receipt.address, payoutAddress);
  assert.equal(receipt.rewardAtoms, 5_001_000_000);
  assert.equal(receipt.height, 339);
  assert.equal(state.submissions.length, 1);
  assert.equal(state.block, hash);
  assert.ok(!miner.isCurrent(first));
  assert.ok(!miner.isCurrent(second));
  await assert.rejects(miner.submit(second, nonce), { code: 'DVC_STRATUM_STALE' });
  const fresh = await miner.nextWork();
  assert.notEqual(fresh.id.split(':')[0], second.id.split(':')[0]);
});

test('Windows miner ends an unconfirmed submission without retrying', { timeout: 8_000 }, async t => {
  const { state, rpc } = fixture();
  state.loseAck = true;
  const { port } = await listen(t, rpc, { submitBlocks: true });
  const miner = await openWindowsMiner(port);
  t.after(() => miner.close());
  const job = await miner.nextWork();
  await assert.rejects(miner.submit(job, solveWindowsJob(job).nonce), { code: 'DVC_STRATUM_AMBIGUOUS' });
  await assert.rejects(miner.nextWork(), { code: 'DVC_STRATUM_AMBIGUOUS' });
  assert.equal(state.submissions.length, 1);
});

test('an active Windows run survives a pool shutdown, warmup, and restart', { timeout: 15_000 }, async t => {
  const { state, rpc } = fixture();
  const { port, pool } = await listen(t, rpc, { submitBlocks: true });
  const options = parseScryptCliArgs(['--network', 'regtest', '--address', payoutAddress, '--once', '--stratum', `127.0.0.1:${port}`,
    '--worker', worker, '--intaglio-entropy', '--status-lines']);
  const attempts = [], delays = [], sampleGroups = new Set(), log = [];
  let rounds = 0, openedFeeds = 0, closedFeeds = 0, restarted;
  const receipt = await runScryptCli(options, {
    stratumPassword: password,
    fetcher: () => assert.fail('the Stratum run must stay on its configured endpoint'),
    openStratum: async settings => {
      try {
        const session = await openDvcStratum(settings);
        assert.equal(session.status.genesis, regtestGenesis);
        assert.equal(session.status.address, payoutAddress);
        assert.equal(session.status.mode, 'live');
        attempts.push('connected');
        return session;
      } catch (error) {
        attempts.push(error.code);
        throw error;
      }
    },
    wait: async delay => {
      delays.push(delay);
      if (delays.length === 3) {
        state.height++;
        state.tip = 'b5'.repeat(32);
        state.refusal = -10;
        restarted = (await listen(t, rpc, { submitBlocks: true }, port)).pool;
      }
      if (delays.length === 5) {
        state.refusal = undefined;
        await restarted.refresh();
      }
    },
    mineRound: async ({ header, target, signal, onProgress }) => {
      rounds++;
      onProgress({ phase: 'searching', backend: 'webgpu', attempts: 4, nextNonce: 4, elapsedMs: 15 });
      if (rounds === 1) {
        const interrupted = once(signal, 'abort');
        await pool.close();
        await interrupted;
        return { backend: 'webgpu', status: 'stopped', attempts: 4 };
      }
      const { nonce } = solveWindowsJob({ header, target });
      return { status: 'found', nonce, backend: 'webgpu', attempts: 128, nextNonce: 128, elapsedMs: 15 };
    },
    openIntaglioFeed: async () => {
      openedFeeds++;
      return {
        sample: header => sampleGroups.add(Buffer.from(header.subarray(4, 36)).toString('hex')),
        close: () => { closedFeeds++; },
      };
    },
    log: message => log.push(message),
  });
  assert.deepEqual(attempts, ['connected', 'DVC_STRATUM_CONNECTION', 'DVC_STRATUM_CONNECTION', 'DVC_STRATUM_WAIT', 'DVC_STRATUM_WAIT', 'connected']);
  assert.deepEqual(delays, [2000, 4000, 8000, 10000, 10000]);
  assert.deepEqual([rounds, openedFeeds, closedFeeds, sampleGroups.size], [2, 1, 1, 2]);
  assert.equal(receipt.height, 3);
  assert.equal(state.submissions.length, 1);
  assert.equal(Buffer.from(state.submissions[0].slice(8, 72), 'hex').reverse().toString('hex'), state.tip);
  assert.deepEqual(log.filter(message => message.startsWith('DVC_MINER_STATUS ')), [
    'DVC_MINER_STATUS waiting-pool', 'DVC_MINER_STATUS mining', 'DVC_MINER_STATUS waiting-pool', 'DVC_MINER_STATUS mining',
  ]);
  assert.ok(log.every(message => !message.includes(password)));
});

test('a lost block acknowledgement retires the job without a replay', { timeout: 8_000 }, async t => {
  const { state, rpc } = fixture();
  state.loseAck = true;
  const { port } = await listen(t, rpc, { submitBlocks: true });
  const miner = await handshake(port);
  const candidate = solve(miner, miner.job, true, 2);
  assert.equal((await miner.call(4, 'mining.submit', candidate.params)).error[0], 20);
  const next = await miner.read();
  assert.equal(next.method, 'mining.notify');
  assert.equal(next.params[8], true);
  assert.notEqual(next.params[0], miner.job[0]);
  assert.equal((await miner.call(5, 'mining.submit', candidate.params)).error[0], 21);
  assert.equal(state.submissions.length, 1);
  assert.equal(state.submissions[0], Buffer.concat([candidate.header, Buffer.from([2]), candidate.coinbase, Buffer.from(state.transactions[0].data, 'hex')]).toString('hex'));
});

test('tip changes, Core readiness and wrong genesis retire stale work', { timeout: 8_000 }, async t => {
  const { state, rpc } = fixture();
  const { port, pool } = await listen(t, rpc);
  const first = await handshake(port);
  state.tip = 'ab'.repeat(32);
  state.height++;
  await pool.refresh();
  const next = await first.read();
  assert.equal(next.method, 'mining.notify');
  assert.equal(next.params[8], true);
  assert.equal((await first.call(4, 'mining.submit', solve(first).params)).error[0], 21);

  state.refusal = -9;
  await pool.refresh();
  assert.equal(await first.read(), undefined);
  state.refusal = undefined;
  state.genesis = 'cd'.repeat(32);
  await pool.refresh();
  const second = await connect(port);
  await second.call(1, 'mining.subscribe');
  assert.equal((await second.call(2, 'mining.authorize', [worker, password])).error[0], 20);
  state.genesis = regtestGenesis;
  await pool.refresh();
  const third = await handshake(port);
  assert.notEqual(third.extraNonce, first.extraNonce);
});

test('real disposable Core accepts Stratum coinbase and selected transactions', {
  skip: !process.env.DVC_STRATUM_TEST_REGTEST_PORT, timeout: 30_000,
}, async t => {
  const rpc = createCoreRpc({ url: 'http://127.0.0.1:' + process.env.DVC_STRATUM_TEST_REGTEST_PORT + '/', cookieFile: process.env.DVC_STRATUM_TEST_REGTEST_COOKIE });
  assert.equal((await rpc('getblockchaininfo')).chain, 'regtest');
  assert.equal(await rpc('getblockhash', [0]), regtestGenesis);
  const address = process.env.DVC_STRATUM_TEST_REGTEST_ADDRESS;
  const template = await rpc('getblocktemplate', [{ rules: ['segwit'] }]);
  const { port } = await listen(t, rpc, { address, now: Date.now, submitBlocks: true });
  const miner = await openWindowsMiner(port, { address });
  t.after(() => miner.close());
  const job = await miner.nextWork();
  const { nonce, hash } = solveWindowsJob(job);
  assert.equal((await miner.submit(job, nonce)).hash, hash);
  const block = await rpc('getblock', [hash, 2]);
  assert.equal(block.height, template.height);
  assert.deepEqual(block.tx.slice(1).map(tx => tx.txid), template.transactions.map(tx => tx.txid));
  const [payout, founder] = block.tx[0].vout;
  assert.ok(payout.scriptPubKey.address === address || payout.scriptPubKey.addresses?.includes(address));
  assert.equal(Math.round(payout.value * 100_000_000), template.dvcminerreward);
  if (block.height === 1) {
    assert.equal(founder.scriptPubKey.hex, founderScript);
    assert.equal(founder.value, 1_000_000);
  } else {
    assert.equal(block.tx[0].vout.length, 1);
  }
});

// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { SCRYPT_NETWORKS, addressScript, createScryptWork, solveScryptCandidate, targetFromBits, compactSize, sha256d } from '../dvc-scrypt-protocol.mjs';
import { createCoreRpc, createScryptBridge, scryptBridgeFromEnvironment } from '../dvc-scrypt-node.mjs';
import { createScryptHttpHandler } from '../dvc-scrypt-http.mjs';
import { verifyFounderRecipientRecord } from '../public/scrypt-wallet-core.mjs';

const hash = bytes => createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest();
function encodeAddress(prefix, payload = Buffer.alloc(20, 17)) {
  const data = Buffer.concat([Buffer.from([prefix]), payload]);
  const checked = Buffer.concat([data, hash(data).subarray(0, 4)]);
  let n = BigInt('0x' + checked.toString('hex')), result = '';
  while (n) { result = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)] + result; n /= 58n; }
  return result;
}
const address = encodeAddress(112), founder = SCRYPT_NETWORKS.regtest.founder;
const base = () => ({ version: 0x44560004, height: 2, curtime: 1794873800, mintime: 1794873721,
  previousblockhash: '11'.repeat(32), bits: '207fffff', target: '7fffff' + '00'.repeat(29),
  rules: [], vbrequired: 0, transactions: [], coinbasevalue: 5000000000, dvcminerreward: 5000000000 });
function nonceFor(header, target) {
  for (let nonce = 0; nonce < 100; nonce++) {
    const candidate = Buffer.from(header); candidate.writeUInt32LE(nonce, 76);
    const proof = scryptSync(candidate, candidate, 32, { N: 1024, r: 1, p: 1, maxmem: 1024 * 1024 });
    if (BigInt('0x' + Buffer.from(proof).reverse().toString('hex')) <= BigInt('0x' + target)) return nonce;
  }
  throw Error('Disposable regtest nonce search failed');
}
function fixture(overrides = {}) {
  const state = { tip: '11'.repeat(32), submitted: [], block: null, ...overrides };
  const rpc = async (method, params = []) => {
    if (method === 'getblockhash') return state.genesis ?? SCRYPT_NETWORKS.regtest.genesis;
    if (method === 'getnetworkinfo') return { subversion: '/DoodleverseCore:1.1.0/', connections: 1 };
    if (method === 'getblockchaininfo') return { chain: 'regtest', blocks: 1 };
    if (method === 'getblocktemplate') return state.template ?? base();
    if (method === 'getmempoolinfo') return state.mempool ?? { size: 0, bytes: 0 };
    if (method === 'getbestblockhash') return state.tip;
    if (method === 'submitblock') { state.submitted.push(params[0]); state.block = hash(Buffer.from(params[0].slice(0, 160), 'hex')).reverse().toString('hex'); return state.reject ?? null; }
    if (method === 'getblockheader') return state.header ?? { hash: state.block, height: 2, confirmations: 1 };
    throw Error('Unexpected RPC method');
  };
  return { state, rpc };
}

test('all pinned chain identifiers, Scrypt proofs and merkle roots match the independent Core manifest', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../doodleverse-core/chain-manifest.json', import.meta.url), 'utf8'));
  for (const [name, item] of Object.entries(manifest.networks)) {
    assert.equal(SCRYPT_NETWORKS[name].genesis, item.hash);
    assert.equal(SCRYPT_NETWORKS[name].p2pkh, item.pubkey_address_prefix);
    assert.equal(SCRYPT_NETWORKS[name].founder, item.founder_script);
    const header = Buffer.from(item.header, 'hex');
    assert.equal(hash(header).reverse().toString('hex'), item.hash);
    assert.equal(hash(Buffer.from(item.transaction, 'hex')).reverse().toString('hex'), item.merkle_root);
    const pow = scryptSync(header, header, 32, { N: 1024, r: 1, p: 1, maxmem: 1024 * 1024 });
    assert.equal(Buffer.from(pow).reverse().toString('hex'), item.scrypt_pow);
    assert.ok(BigInt('0x' + item.scrypt_pow) <= BigInt('0x' + targetFromBits(item.bits.slice(2))));
  }
});

test('receiving addresses require checksum and exact new-chain network prefix', () => {
  assert.equal(addressScript(address, 'regtest').toString('hex'), '76a914' + '11'.repeat(20) + '88ac');
  assert.equal(addressScript(encodeAddress(123), 'regtest').toString('hex'), 'a914' + '11'.repeat(20) + '87');
  for (const bad of [address.slice(0, -1) + (address.endsWith('1') ? '2' : '1'), encodeAddress(31), encodeAddress(56), '0x' + '11'.repeat(20), '__proto__']) assert.throws(() => addressScript(bad, 'regtest'));
  assert.throws(() => createScryptWork(base(), address, 'main'));
});

test('mainnet founder pin matches the signed public native recipient record', async () => {
  const raw = await readFile(new URL('../../doodleverse-core/founder-recipient.json', import.meta.url), 'utf8');
  const record = verifyFounderRecipientRecord(raw);
  assert.equal(record.scriptPubKey, SCRYPT_NETWORKS.main.founder);
  assert.equal(addressScript(record.address, 'main').toString('hex'), SCRYPT_NETWORKS.main.founder);
  assert.notEqual(SCRYPT_NETWORKS.main.founder, SCRYPT_NETWORKS.regtest.founder);
});

test('coinbase wire amounts, BIP34 height, merkle bytes and header fields are serialized for Core', () => {
  const t = { ...base(), height: 1, coinbasevalue: 100005000000000, dvcfoundation: { required: true, value: 100000000000000, scriptPubKey: founder } };
  const work = createScryptWork(t, address, 'regtest', Buffer.alloc(12, 7));
  assert.equal(work.header.length, 80); assert.equal(work.header.readUInt32LE(0), 0x44560004);
  assert.equal(work.header.readUInt32LE(68), t.curtime); assert.equal(work.header.readUInt32LE(72), 0x207fffff);
  const tx = work.body.subarray(1); assert.equal(tx[0], 1); assert.equal(tx[4], 1);
  const sigLength = tx[41]; assert.equal(tx[42], 0x51); // minimal height 1 opcode
  let offset = 42 + sigLength + 4; assert.equal(tx[offset++], 2);
  assert.equal(tx.readBigUInt64LE(offset), 5000000000n); offset += 8;
  const firstSize = tx[offset++]; offset += firstSize;
  assert.equal(tx.readBigUInt64LE(offset), 100000000000000n); offset += 8;
  const founderSize = tx[offset++]; assert.equal(tx.subarray(offset, offset + founderSize).toString('hex'), founder);
  assert.deepEqual(work.header.subarray(36, 68), hash(tx));
  const nonce = nonceFor(work.header, work.target), solved = solveScryptCandidate(work, nonce);
  assert.equal(solved.block.slice(160), work.body.toString('hex'));
  assert.equal(solved.hash, hash(Buffer.from(solved.block.slice(0, 160), 'hex')).reverse().toString('hex'));
});

test('template rules, reward sums, target encodings and transaction commitments fail closed', () => {
  for (const change of [ { rules: ['!new-rule'] }, { rules: undefined }, { vbrequired: 1 }, { default_witness_commitment: '' },
    { version: 4 }, { version: 0x44560104 }, { target: 'ff'.repeat(32) }, { bits: '20800001' }, { bits: '23000001' },
    { dvcminerreward: -1 }, { coinbasevalue: 5000000001 }, { curtime: 1 }, { height: 0 },
    { dvcfoundation: { required: true, value: 100000000000000, scriptPubKey: founder } },
    { transactions: [{ data: '00', txid: '00'.repeat(32) }] } ]) assert.throws(() => createScryptWork({ ...base(), ...change }, address, 'regtest'));
  const first = { ...base(), height: 1, coinbasevalue: 100005000000000, dvcfoundation: { required: true, value: 100000000000000, scriptPubKey: founder } };
  for (const change of [{ value: 1 }, { required: false }, { scriptPubKey: '51' }]) assert.throws(() => createScryptWork({ ...first, dvcfoundation: { ...first.dvcfoundation, ...change } }, address, 'regtest'));
  // A founder who also mines receives a separate ordinary mining output; the
  // fixed allocation is still one exact 1m output, without burning miner funds.
  const sameRecipient = createScryptWork(first, 'nFXpqKGstGktjrogxmR28tu6ccJCfGSTEk', 'regtest');
  assert.equal(sameRecipient.reward, 5000000000);
  assert.equal(sameRecipient.body.toString('hex').split(founder).length - 1, 2);
  assert.equal(compactSize(253).toString('hex'), 'fdfd00'); assert.equal(compactSize(65536).toString('hex'), 'fe00000100');
});

test('fee metadata follows the selected template transactions and leaves the payout intact', () => {
  const data = '01000000000000000000';
  const txid = hash(Buffer.from(data, 'hex')).reverse().toString('hex');
  const template = { ...base(), coinbasevalue: 5000020000, dvcminerreward: 5000020000 };
  const work = fee => createScryptWork({ ...template, transactions: [{ data, txid, fee }] }, address, 'regtest', Buffer.alloc(12));
  const known = work(20000);
  assert.equal(known.transactionCount, 1);
  assert.equal(known.feesAtoms, 20000);
  assert.equal(known.reward, template.dvcminerreward);
  assert.equal(work(undefined).feesAtoms, null);
  assert.deepEqual(work(undefined).body, known.body);
  assert.equal(createScryptWork(base(), address, 'regtest').feesAtoms, 0);
  assert.throws(() => work(-1), /Invalid integer/);
  assert.throws(() => work(template.dvcminerreward + 1), /Invalid integer/);
});

test('mempool data comes from the pinned node even when mining has not started', async () => {
  const { rpc, state } = fixture();
  const bridge = createScryptBridge({ rpc });
  assert.deepEqual(await bridge.mempool(), { network: 'regtest', transactionCount: 0, virtualBytes: 0 });
  state.mempool = { size: 2, bytes: 480, usage: 9936 };
  assert.deepEqual(await bridge.mempool(), { network: 'regtest', transactionCount: 2, virtualBytes: 480 });
  state.mempool.loaded = false;
  await assert.rejects(bridge.mempool(), /loading pending/);
  state.mempool = { size: -1, bytes: 480 };
  await assert.rejects(bridge.mempool(), /invalid mempool/);
  state.genesis = '00'.repeat(32);
  await assert.rejects(bridge.mempool(), /pinned/);
});

test('accepted submissions are independently verified, committed by Core and usable only once', async () => {
  const { rpc, state } = fixture(), bridge = createScryptBridge({ rpc });
  assert.equal((await bridge.status()).height, 1);
  const job = await bridge.job(address), nonce = nonceFor(Buffer.from(job.header, 'hex'), job.target);
  const accepted = await bridge.submit(job.id, nonce);
  assert.equal(accepted.accepted, true); assert.equal(accepted.hash, state.block); assert.equal(state.submitted.length, 1);
  assert.equal(job.transactionCount, 0); assert.equal(accepted.transactionCount, 0);
  assert.equal(job.feesAtoms, 0); assert.equal(accepted.feesAtoms, 0);
  await assert.rejects(bridge.submit(job.id, nonce), /expired|already/);
});

test('foreign genesis, stale/rejected work and incomplete confirmation replies cannot award rewards', async () => {
  await assert.rejects(createScryptBridge({ rpc: fixture({ genesis: '00'.repeat(32) }).rpc }).job(address), /pinned/);
  for (const change of [{ stale: true }, { reject: 'bad-cb-amount' }, { header: { height: 2 } },
    { header: { height: 2, confirmations: 1, hash: '00'.repeat(32) } }, { header: { height: 2, confirmations: -1 } }]) {
    const { rpc, state } = fixture(change), bridge = createScryptBridge({ rpc });
    const job = await bridge.job(address), nonce = nonceFor(Buffer.from(job.header, 'hex'), job.target);
    if (change.stale) state.tip = '33'.repeat(32);
    await assert.rejects(bridge.submit(job.id, nonce));
  }
});

test('job capacity and expiration are bounded and mainnet requires a matching node', async () => {
  let time = 1000; const { rpc } = fixture(), bridge = createScryptBridge({ rpc, now: () => time, maxJobs: 1 });
  const job = await bridge.job(address); await assert.rejects(bridge.job(address), /limit/);
  time += 120001; await assert.rejects(bridge.submit(job.id, 0), /expired/);
  await bridge.job(address);
  assert.equal((await createScryptBridge().status()).connected, false);
  await assert.rejects(createScryptBridge({ rpc, network: 'main' }).status(), /pinned/);
  await assert.rejects(scryptBridgeFromEnvironment({ DVC_CORE_RPC_URL: 'http://evil.example' }).status(), /settings/);
});

test('address checks run without Core and mining distinguishes invalid addresses from a syncing node', async () => {
  const mainAddress = encodeAddress(SCRYPT_NETWORKS.main.p2pkh);
  assert.deepEqual(createScryptBridge({ network: 'main' }).checkAddress(mainAddress), { network: 'main' });
  assert.throws(() => createScryptBridge().checkAddress(mainAddress), /different network/);

  const { rpc } = fixture();
  let templateRequests = 0;
  let bootstrap = false;
  const bridge = createScryptBridge({ network: 'main', rpc: async (method, params) => {
    if (method === 'getblockchaininfo') return { chain: 'main', blocks: bootstrap ? 0 : 8, initialblockdownload: true };
    if (method === 'getblockhash') return SCRYPT_NETWORKS.main.genesis;
    if (method === 'getblocktemplate') {
      templateRequests++;
      if (bootstrap) return { ...base(), height: 1, previousblockhash: SCRYPT_NETWORKS.main.genesis,
        coinbasevalue: 100005000000000,
        dvcfoundation: { required: true, value: 100000000000000, scriptPubKey: SCRYPT_NETWORKS.main.founder } };
      throw Object.assign(new Error('Core detail'), { rpcCode: -10 });
    }
    return rpc(method, params);
  } });
  assert.equal((await bridge.status()).syncing, true);
  await assert.rejects(bridge.job(address), /different network/);
  assert.equal(templateRequests, 0);
  await assert.rejects(bridge.job(mainAddress), error => error.status === 503 && /syncing.*recent block/.test(error.message));
  assert.equal(templateRequests, 1);
  bootstrap = true;
  assert.equal((await bridge.status()).syncing, true);
  assert.equal((await bridge.job(mainAddress)).height, 1);
  assert.equal(templateRequests, 2);
});

test('RPC authenticates only to explicit loopback and exposes no wallet or arbitrary methods', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'dvc-rpc-test-')); t.after(() => rm(temp, { recursive: true, force: true }));
  const cookieFile = path.join(temp, '.cookie'); await writeFile(cookieFile, '__cookie__:' + 'a'.repeat(64));
  const seen = [];
  const rpc = createCoreRpc({ url: 'http://127.0.0.1:18473/', cookieFile, fetcher: async (url, options) => {
    seen.push({ url, options }); return new Response(JSON.stringify({ id: 1, error: null, result: { blocks: 2 } }));
  } });
  assert.deepEqual(await rpc('getblockchaininfo'), { blocks: 2 });
  assert.ok(seen[0].options.headers.Authorization.startsWith('Basic '));
  await assert.rejects(rpc('dumpprivkey', ['address']), /not exposed/); assert.equal(seen.length, 1);
  for (const url of ['http://example.com/', 'http://localhost/', 'https://127.0.0.1/', 'http://127.0.0.1/other', 'http://user:pass@127.0.0.1/']) assert.throws(() => createCoreRpc({ url, cookieFile }));
  await writeFile(cookieFile, 'bad'); await assert.rejects(rpc('getblockchaininfo'), /unavailable/);
});

test('HTTP serves read-only mempool data and protects mining requests', async t => {
  const { rpc } = fixture({ mempool: { size: 2, bytes: 480, usage: 9936 } });
  const handler = createScryptHttpHandler({ bridge: createScryptBridge({ rpc }) });
  const server = http.createServer(async (req, res) => { if (!await handler(req, res, new URL(req.url, 'http://localhost'))) { res.writeHead(404); res.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(url + '/scrypt/status')).status, 200);
  const pool = await fetch(url + '/scrypt/mempool');
  assert.equal(pool.status, 200);
  assert.equal(pool.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await pool.json(), { network: 'regtest', transactionCount: 2, virtualBytes: 480 });
  assert.equal((await fetch(url + '/scrypt/mempool', { method: 'POST' })).status, 400);
  const post = (body, extra = {}, endpoint = 'job') => fetch(url + '/scrypt/' + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body });
  assert.equal((await post(JSON.stringify({ address }))).status, 403);
  assert.equal((await post('{"address":"x","address":"y"}', { 'X-Keeper-Request': '1' })).status, 400);
  assert.equal((await post(JSON.stringify({ address, rpc: 'dumpwallet' }), { 'X-Keeper-Request': '1' })).status, 400);
  const response = await post(JSON.stringify({ address }), { 'X-Keeper-Request': '1' }); assert.equal(response.status, 200);
  const job = await response.json(); assert.equal(job.header.length, 160); assert.equal(job.address, address); assert.equal(job.network, 'regtest');
  assert.equal((await post(JSON.stringify({ address }), {}, 'check-address')).status, 403);
  const checked = await post(JSON.stringify({ address }), { 'X-Keeper-Request': '1' }, 'check-address');
  assert.equal(checked.status, 200);
  assert.deepEqual(await checked.json(), { network: 'regtest' });
});

test('HTTP exposes bounded waits only for the two Core refusals of new templates', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'dvc-rpc-template-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cookieFile = path.join(temp, '.cookie');
  await writeFile(cookieFile, '__cookie__:' + 'c'.repeat(64));
  const { rpc: fixtureRpc } = fixture();
  let refusal;
  const rpc = createCoreRpc({ url: 'http://127.0.0.1:18473/', cookieFile, fetcher: async (_url, options) => {
    const { method, params } = JSON.parse(options.body);
    if (method === refusal?.method) return Response.json({ id: 1, result: null,
      error: { code: refusal.code, message: 'private internal detail', waitReason: 'no-peers', retryAfterSeconds: 99 } }, { status: 500 });
    return Response.json({ id: 1, result: await fixtureRpc(method, params), error: null });
  } });
  const handler = createScryptHttpHandler({ bridge: createScryptBridge({ rpc, maxJobs: 1 }) });
  const server = http.createServer((req, res) => void handler(req, res, new URL(req.url, 'http://localhost')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const read = async (route, body) => {
    const response = await fetch(url + '/scrypt/' + route, body ? { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' }, body: JSON.stringify(body) } : undefined);
    return { status: response.status, body: await response.json() };
  };
  const genericError = { status: 400, body: { error: 'The Doodleverse node could not accept this request.' } };
  for (const [code, waitReason, error] of [
    [-10, 'syncing', 'The node is syncing and cannot issue mining work until it has a recent block.'],
    [-9, 'no-peers', 'Connect to a Doodleverse peer before mining.'],
  ]) {
    refusal = { method: 'getblocktemplate', code };
    assert.deepEqual(await read('job', { address }), { status: 503, body: { error, waitReason, retryAfterSeconds: 2 } });
  }
  refusal = { method: 'getblocktemplate', code: -11 };
  assert.deepEqual(await read('job', { address }), genericError);
  refusal = { method: 'getblocktemplate', code: '-10' };
  assert.deepEqual(await read('job', { address }), { status: 503,
    body: { error: 'Doodleverse Core is unavailable. Check its local connection and cookie settings.' } });
  refusal = { method: 'getblockchaininfo', code: -10 };
  assert.deepEqual(await read('job', { address }), genericError);
  assert.deepEqual(await read('status'), genericError);
  assert.deepEqual(await read('mempool'), genericError);
  refusal = undefined;
  const { status, body: job } = await read('job', { address });
  assert.equal(status, 200);
  assert.equal(Object.hasOwn(job, 'waitReason'), false);
  const nonce = nonceFor(Buffer.from(job.header, 'hex'), job.target);
  refusal = { method: 'submitblock', code: -9 };
  assert.deepEqual(await read('submit', { id: job.id, nonce }), genericError);
  const retry = await read('submit', { id: job.id, nonce });
  assert.equal(retry.status, 409);
  assert.deepEqual(Object.keys(retry.body), ['error']);
});

test('Core errors preserve numeric retry codes without disclosing raw RPC messages', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'dvc-rpc-error-')); t.after(() => rm(temp, { recursive: true, force: true }));
  const cookieFile = path.join(temp, '.cookie'); await writeFile(cookieFile, '__cookie__:' + 'b'.repeat(64));
  let code = -5;
  const rpc = createCoreRpc({ url: 'http://127.0.0.1:18473/', cookieFile, fetcher: async () => new Response(JSON.stringify({ id: 1, result: null, error: { code, message: 'private internal detail' } }), { status: 500 }) });
  for (code of [-5, -25, -26, -27]) {
    await assert.rejects(rpc('getrawtransaction', ['00'.repeat(32)]), error => error.rpcCode === code && !error.message.includes('private internal detail'));
  }
  code = 'untrusted';
  await assert.rejects(rpc('getrawtransaction', ['00'.repeat(32)]), error => !Object.hasOwn(error, 'rpcCode') && /unavailable/.test(error.message));
  for (const method of ['sendtoaddress', 'signrawtransaction', 'importprivkey', 'walletpassphrase', 'stop']) await assert.rejects(rpc(method), /not exposed/);
});

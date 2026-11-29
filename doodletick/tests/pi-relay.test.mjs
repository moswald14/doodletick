// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startPiBlockRelay } from '../pi-relay/index.mjs';
import { loadRelaySeed } from '../pi-relay/identity.mjs';
import { serveBlockStream } from '../pi-relay/blocks.mjs';

const chain = { network: 'main', hash: '01'.repeat(32), magic: 'aabbccdd' };
const magic = Buffer.from(chain.magic, 'hex');
const relayUrl = 'https://use1-1.relay.n0.iroh.link/';

async function disposable(t) {
  const base = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(base, 'dvc-pi-relay-test-'));
  assert.equal(path.dirname(path.resolve(directory)), base);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('initializing a relay concurrently preserves one complete identity', async t => {
  const directory = await disposable(t);
  const [first, second, third] = await Promise.all(Array.from({ length: 3 }, () => loadRelaySeed(directory)));
  assert.equal(first.length, 32);
  assert.deepEqual([second, third, await loadRelaySeed(directory)], [first, first, first]);
  assert.deepEqual(await readdir(directory), ['relay.key']);
});

test('an invalid existing relay identity is preserved', async t => {
  const directory = await disposable(t);
  const file = path.join(directory, 'relay.key');
  await writeFile(file, Buffer.alloc(31), { mode: 0o600 });
  await assert.rejects(loadRelaySeed(directory), /identity file is invalid/);
  assert.deepEqual(await readFile(file), Buffer.alloc(31));
});

test('only a managed mainnet block listener can start the public relay', () => {
  const core = { network: 'main', healthy: () => true, blockServicePort: 38474 };
  for (const options of [
    { core: { ...core, network: 'test' }, chain },
    { core: { ...core, blockServicePort: null }, chain },
    { core, chain: { ...chain, magic: '0000' } },
  ]) assert.throws(() => startPiBlockRelay(options), /managed mainnet block service/);
});

test('relay publishes when ready and withdraws the same identity on close', async t => {
  const directory = await disposable(t);
  const announcements = [], observations = [];
  let stopAccept, closed = 0;
  const accepting = new Promise(resolve => { stopAccept = resolve; });
  const endpoint = {
    acceptNext: () => accepting,
    online: async () => {},
    async close() { closed++; stopAccept(null); },
  };
  const relay = startPiBlockRelay({
    chain, core: { network: 'main', healthy: () => true, blockServicePort: 38474 },
    identityDir: directory, startupMs: 0, onState: next => observations.push(next),
    async createTransport({ seed }) {
      assert.equal(seed.length, 32);
      return {
        endpoint, relayUrl: () => relayUrl,
        async announce(url, at) { announcements.push({ url, at }); return 2; },
      };
    },
  });
  t.after(() => relay.close());
  for (let i = 0; i < 50 && relay.status().phase !== 'announced'; i++) await delay(10);
  assert.deepEqual(relay.status(), { phase: 'announced', services: 2 });
  const closing = relay.close();
  assert.equal(relay.close(), closing);
  await closing;
  assert.deepEqual(announcements.map(entry => entry.url), [relayUrl, '']);
  assert(announcements[1].at > announcements[0].at);
  assert.equal(closed, 1);
  assert.deepEqual(observations, [{ phase: 'announced', services: 2 }, { phase: 'closed', services: 0 }]);
});

function encode(command, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(24);
  magic.copy(header);
  header.write(command, 4, 12, 'ascii');
  header.writeUInt32LE(payload.length, 16);
  const hash = bytes => createHash('sha256').update(bytes).digest();
  hash(hash(payload)).copy(header, 20, 0, 4);
  return Buffer.concat([header, payload]);
}

function version() {
  const payload = Buffer.alloc(86);
  payload.writeInt32LE(70016);
  payload.writeBigUInt64LE(9n, 4);
  payload.fill(0x9a, 28, 46);
  payload.fill(0x9b, 54, 72);
  return encode('version', payload);
}

function inventory(type, byte) {
  const item = Buffer.alloc(36, byte);
  item.writeUInt32LE(type);
  return item;
}

function reader(socket) {
  const sequence = socket[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0);
  const read = async size => {
    while (buffer.length < size) {
      const next = await sequence.next();
      if (next.done) throw Error('Fixture stream ended.');
      buffer = Buffer.concat([buffer, next.value]);
    }
    const result = buffer.subarray(0, size);
    buffer = buffer.subarray(size);
    return result;
  };
  return {
    read,
    async message() {
      const header = await read(24);
      return {
        command: header.toString('ascii', 4, 16).replace(/\0+$/, ''),
        payload: await read(header.readUInt32LE(16)),
      };
    },
  };
}

async function runFixture(t) {
  const toRelay = new PassThrough();
  const fromRelay = new PassThrough();
  const input = reader(toRelay), output = reader(fromRelay);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { toRelay.destroy(); fromRelay.destroy(); server.close(); });
  let connections = 0;
  server.on('connection', socket => {
    connections++;
    t.after(() => socket.destroy());
  });
  const core = once(server, 'connection');
  const controller = new AbortController();
  t.after(() => controller.abort());
  const relay = serveBlockStream({
    magic, port: server.address().port, signal: controller.signal,
    stream: {
      recv: { readExact: input.read },
      send: { async writeAll(bytes) { fromRelay.write(Buffer.from(bytes)); } },
    },
  });
  const done = relay.catch(error => error);
  return { toRelay, output, core, done, connections: () => connections };
}

test('block relay filters private addresses and transaction traffic in both directions', { timeout: 8000 }, async t => {
  const fixture = await runFixture(t);
  const hello = version();
  fixture.toRelay.write(hello.subarray(0, 10));
  fixture.toRelay.write(hello.subarray(10));
  const [socket] = await fixture.core;
  const core = reader(socket);
  const sent = await core.message();
  assert.equal(sent.command, 'version');
  assert.deepEqual(sent.payload.subarray(28, 46), Buffer.alloc(18));
  assert.deepEqual(sent.payload.subarray(54, 72), Buffer.alloc(18));

  socket.write(Buffer.concat([version(), encode('verack'), encode('addr', Buffer.alloc(31))]));
  const received = await fixture.output.message();
  assert.equal(received.command, 'version');
  assert.deepEqual(received.payload.subarray(28, 46), Buffer.alloc(18));
  assert.deepEqual(received.payload.subarray(54, 72), Buffer.alloc(18));
  assert.equal((await fixture.output.message()).command, 'verack');

  fixture.toRelay.write(Buffer.concat([encode('verack'), encode('getaddr'), encode('tx', Buffer.alloc(8)), encode('getblocks', Buffer.alloc(69, 1))]));
  assert.equal((await core.message()).command, 'verack');
  assert.equal((await core.message()).command, 'getblocks');
  const tx = inventory(1, 0xa1), block = inventory(2, 0xb1);
  socket.write(encode('inv', Buffer.concat([Buffer.from([2]), tx, block])));
  assert.deepEqual(await fixture.output.message(), { command: 'inv', payload: Buffer.concat([Buffer.from([1]), block]) });

  fixture.toRelay.write(encode('getdata', Buffer.concat([Buffer.from([1]), block])));
  assert.equal((await core.message()).command, 'getdata');
  const payload = Buffer.alloc(65_537, 0x29);
  socket.write(encode('block', payload));
  assert.deepEqual(await fixture.output.message(), { command: 'block', payload });

  fixture.toRelay.write(encode('getdata', Buffer.concat([Buffer.from([1]), tx])));
  assert.match((await fixture.done).message, /Invalid Doodleverse peer message/);
  await assert.rejects(core.message(), /Fixture stream ended/);
});

test('invalid peer handshake cannot open a Core connection', { timeout: 8000 }, async t => {
  const fixture = await runFixture(t);
  const invalid = version();
  invalid[20] ^= 1;
  fixture.toRelay.write(invalid);
  assert.match((await fixture.done).message, /Invalid Doodleverse peer message/);
  assert.equal(fixture.connections(), 0);
});

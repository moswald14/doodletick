// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import iroh from '@number0/iroh/index.js';
import { blockProtocol, bindBlockEndpoint, createAnnouncement } from './transport.mjs';
import { waitFor } from './deadline.mjs';

const dependencies = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')).dependencies;
for (const [name, version] of Object.entries(dependencies)) {
  const manifest = JSON.parse(await readFile(new URL('./node_modules/' + name + '/package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.version, version, name);
}

// A working native library matters even for a platform marked optional in npm.
// This check exercises the installed binding's TLS and QUIC with loopback only.
const { EndpointAddr, RelayMode } = iroh;
const genesis = '00'.repeat(32);
const endpoint = await bindBlockEndpoint(genesis, randomBytes(32), RelayMode.disabled());
try {
  const sockets = endpoint.boundSockets();
  assert.equal(sockets.length, 2);
  assert(sockets.every(addr => /^(127\.0\.0\.1|\[::1\]):\d+$/.test(addr)));
  const event = createAnnouncement(genesis, Buffer.from(endpoint.secretKey().toBytes()), '', 1);
  assert.equal(JSON.parse(event.content).key, Buffer.from(endpoint.id().toBytes()).toString('hex'));
  const connection = new EndpointAddr(endpoint.id(), null, sockets);
  const other = await bindBlockEndpoint(genesis, randomBytes(32), RelayMode.disabled());
  try {
    const deadline = AbortSignal.timeout(10_000);
    const inbound = endpoint.acceptNext().then(async incoming => {
      const accepting = await incoming.accept();
      const peer = await accepting.connect();
      try {
        const stream = await peer.acceptBi();
        const value = await stream.recv.readExact(3);
        await stream.send.writeAll(value);
        await stream.send.finish();
      } finally {
        // The client keeps this connection open until it reads the reply.
        await peer.closed();
      }
    });
    const outbound = (async () => {
      const peer = await other.connect(connection, blockProtocol(genesis));
      try {
        const stream = await peer.openBi();
        await stream.send.writeAll([10, 20, 30]);
        assert.deepEqual(await stream.recv.readExact(3), [10, 20, 30]);
      } finally {
        peer.close(0n, []);
      }
    })();
    await waitFor(Promise.all([inbound, outbound]), deadline);
  } finally {
    await other.close();
  }
} finally {
  await endpoint.close();
}
console.log('Doodleverse relay dependencies and native loopback QUIC are ready on ' + process.platform + '/' + process.arch + '.');

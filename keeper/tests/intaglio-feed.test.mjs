// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { startIntaglioFeed } from '../../doodleverse-core/windows/intaglio-feed.mjs';

test('Intaglio receives a fresh verified rejected digest on the native loopback route', async t => {
  let now = 0;
  const feed = await startIntaglioFeed(() => {}, { port: 0, now: () => now });
  assert.ok(feed, 'the fixture listener should start');
  t.after(() => feed.close());
  const route = 'http://127.0.0.1:' + feed.port + '/v1/dither';
  const header = new Uint8Array(80);
  const hash = '694b3a55a61339b43c01421b13f710e22e33a7eabda1cd48103bb9f376081d16';
  const target = '0'.repeat(63) + '1';
  assert.equal((await fetch(route)).status, 503);
  feed.sample(header, hash, 0);
  now = 999;
  feed.sample(header, target, 0);
  assert.equal((await fetch(route)).status, 503);
  now = 1000;
  feed.sample(header, target, 0);
  const response = await fetch(route);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { format: 'doodleverse-failed-scrypt-v1', session: 'mining', hash, target });
  assert.equal((await fetch(route, { headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await fetch(route, { method: 'POST' })).status, 405);
  assert.equal((await fetch(route + '/wallet')).status, 404);
  now += 120_000;
  feed.sample(header, target, 0);
  assert.equal((await fetch(route)).status, 503, 'repeating the same proof cannot refresh stale work');
});

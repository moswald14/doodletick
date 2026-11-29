// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createIngressServer } from '../gateway.mjs';
import { createMiningAddressHandler } from '../mining-address.mjs';
import { privateKeyIdentity } from '../keeper/public/scrypt-wallet-core.mjs';

const first = 'a'.repeat(32), second = 'b'.repeat(32);
const address = privateKeyIdentity(new Uint8Array(32).fill(31), 'main').address;
const testAddress = privateKeyIdentity(new Uint8Array(32).fill(31), 'regtest').address;
const endpoint = '/addon-api/mining-address';

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dvc-ha-mining-address-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function launch(ingressIP = '127.0.0.1', network = 'main') {
    // A test-side trusted socket stands in for Home Assistant Supervisor.
    const service = createIngressServer({
      keeperPort: 9,
      ingressIP,
      miningAddress: createMiningAddressHandler({ dataDir: dir, network }),
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { service.closeAllConnections(); service.close(resolve); }));
    return 'http://127.0.0.1:' + service.address().port + endpoint;
  }
  return { launch, dir };
}

async function request(url, { user = first, method = 'GET', body, protect = true } = {}) {
  const headers = {};
  if (user) headers['X-Remote-User-Id'] = user;
  if (protect) headers['X-Keeper-Request'] = '1';
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(url, { method, headers, body: body && JSON.stringify(body) });
}
const saved = { network: 'main', address };
const empty = { network: 'main', address: null };

test('only trusted authenticated ingress can read or modify the public payout address', async t => {
  const { launch } = await fixture(t);
  const denied = await launch('172.30.32.2');
  assert.equal((await request(denied)).status, 403);
  assert.equal((await request(denied, { method: 'POST', body: saved })).status, 403);
  const allowed = await launch();
  for (const user of ['', 'local-user-name', first + ', ' + second]) {
    assert.equal((await request(allowed, { user })).status, 401);
  }
  assert.equal((await request(allowed, { method: 'POST', body: saved, protect: false })).status, 403);
  assert.equal((await request(allowed, { method: 'DELETE', protect: false })).status, 403);
  assert.equal((await request(allowed, { method: 'PATCH' })).status, 405);
  assert.equal((await request(allowed + '?user=' + second)).status, 404);
  const permitted = await request(allowed);
  assert.equal(permitted.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await permitted.json(), empty);
});

test('an address persists across gateway instances, is scoped to one HA account and network, and can be unlinked', async t => {
  const { launch, dir } = await fixture(t);
  const url = await launch();
  assert.deepEqual(await (await request(url, { method: 'POST', body: saved })).json(), saved);
  assert.deepEqual(await (await request(url, { user: second })).json(), empty);
  for (const body of [
    { network: 'main', address: testAddress },
    { network: 'regtest', address },
    { ...saved, password: 'test-value-not-for-storage' },
    { network: 'main', address: 'x'.repeat(280) },
  ]) {
    const invalid = await request(url, { method: 'POST', body });
    assert.equal(invalid.status, 400);
    assert(!JSON.stringify(await invalid.json()).includes('test-value-not-for-storage'));
  }
  const next = await launch();
  assert.deepEqual(await (await request(next)).json(), saved);
  const onRegtest = await launch('127.0.0.1', 'regtest');
  assert.deepEqual(await (await request(onRegtest)).json(), { network: 'regtest', address: null });
  const [file] = await readdir(path.join(dir, 'ha-mining-addresses'));
  assert(!file.includes(first));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'ha-mining-addresses', file), 'utf8')), saved);
  assert.deepEqual(await (await request(next, { user: second, method: 'DELETE' })).json(), empty);
  assert.deepEqual(await (await request(next)).json(), saved);
  assert.deepEqual(await (await request(next, { method: 'DELETE' })).json(), empty);
  assert.deepEqual(await (await request(url)).json(), empty);
});

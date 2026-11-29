import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createDvcAccountTotal, readDvcTotal } from '../public/dvc-account-total.mjs';
import { trackDvcAddress } from '../public/dvc-account-addresses.mjs';
import { privateKeyIdentity, WALLET_NETWORKS } from '../public/scrypt-wallet-core.mjs';

const network = 'main';
const genesis = WALLET_NETWORKS.main.genesis;
const addressFor = n => privateKeyIdentity(new Uint8Array(32).fill(n), network).address;
const a = addressFor(1), b = addressFor(2);
const scopeA = 'a'.repeat(22), scopeB = 'b'.repeat(22);
const totals = {
  network, genesis, height: 53, syncing: false, addressCount: 2,
  confirmedAtoms: '400000000', immatureAtoms: '2',
  balances: [
    { address: a, confirmedAtoms: '400000000', immatureAtoms: '0' },
    { address: b, confirmedAtoms: '0', immatureAtoms: '2' },
  ],
};

test('DVC total checks network and deduplication and keeps precise atom amounts', () => {
  const result = readDvcTotal(totals, network, [a, b]);
  assert.equal(result.confirmed + result.immature, 400000002n);
  assert.deepEqual(result.rows.get(b), { confirmed: 0n, immature: 2n });
  assert.throws(() => readDvcTotal({ ...totals, genesis: WALLET_NETWORKS.test.genesis }, network, [a, b]));
  assert.throws(() => readDvcTotal({ ...totals, confirmedAtoms: '400000001' }, network, [a, b]));
  assert.throws(() => readDvcTotal({ ...totals, balances: [totals.balances[0], totals.balances[0]] }, network, [a, b]));
});

class Field extends EventTarget {
  constructor() { super(); this.children = []; this.textContent = ''; this.value = ''; }
  replaceChildren() { this.children = []; }
  append(...fields) { this.children.push(...fields); }
  setAttribute() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  reset() {}
}

test('header shows holdings for the unlocked vault and drops delayed results on lock', async t => {
  const fields = new Map();
  const field = key => {
    if (!fields.has(key)) fields.set(key, new Field());
    return fields.get(key);
  };
  globalThis.document = new EventTarget();
  document.getElementById = id => field(id.replace(/^dvc-account-/, ''));
  document.createElement = () => new Field();
  globalThis.window = new EventTarget();
  const store = new Map();
  const local = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local });
  trackDvcAddress(scopeA, network, a, local);
  trackDvcAddress(scopeA, network, b, local);
  let delayResponse;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/status')) return Response.json({ network, genesis, connected: true });
    const { addresses } = JSON.parse(options.body);
    assert.deepEqual(addresses, [a, b]);
    assert.equal(options.headers['X-Keeper-Request'], '1');
    if (delayResponse) await delayResponse;
    return Response.json(totals);
  });
  const ui = createDvcAccountTotal();
  try {
    ui.setScope(scopeA);
    await setImmediate();
    assert.equal(field('open').hidden, false);
    assert.equal(field('amount').textContent, '4.00000002 DVC');
    assert.equal(field('addresses').children.length, 2);
    assert.match(field('status').textContent, /Block 53/);
    let respond;
    delayResponse = new Promise(resolve => { respond = resolve; });
    field('open').dispatchEvent(new Event('click'));
    await setImmediate();
    assert.equal(field('dialog').open, true);
    const held = requests.at(-1);
    ui.setScope(null);
    assert.equal(held.options.signal.aborted, true);
    assert.equal(field('dialog').open, false);
    assert.equal(field('open').hidden, true);
    respond();
    await setImmediate();
    assert.equal(field('amount').textContent, '');
    assert.equal(field('addresses').children.length, 0);
    ui.setScope(scopeB);
    await setImmediate();
    assert.equal(field('amount').textContent, 'Add addresses');
    assert.equal(field('addresses').children.length, 0);
    assert.equal(requests.filter(({ url }) => url.endsWith('/total')).length, 2);
  } finally {
    ui.setScope(null);
  }
});

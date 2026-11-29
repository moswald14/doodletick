// SPDX-License-Identifier: GPL-3.0-only
// Runs the shipped controller with disposable DOM/RPC/miner fixtures. This tests
// user controls and request boundaries, not GPU execution or node consensus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { b64, deriveKey, encryptVault, newIdentity, random } from '../public/core.mjs';
import { DVC_SCRYPT_GPU_PROFILES } from '../public/dvc-scrypt-miner.mjs';
import { encryptWallet, privateKeyIdentity, WALLET_NETWORKS } from '../public/scrypt-wallet-core.mjs';
import { KEEPER_VAULT_STORAGE, localKeeperScope, dvcAddressBookKey, getDvcAddressBook, saveDvcRewardAddress } from '../public/dvc-account-addresses.mjs';

const html = readFileSync(new URL('../public/scrypt.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../public/scrypt-ui.mjs', import.meta.url), 'utf8');
const minerImport = "import { DVC_SCRYPT_GPU_PROFILES, mineScryptGpu } from './dvc-scrypt-miner.mjs';";
const addressBookImport = "import { KEEPER_VAULT_STORAGE, localKeeperScope, dvcAddressBookKey, getDvcAddressBook, saveDvcRewardAddress } from './dvc-account-addresses.mjs';";
assert.equal(source.split(minerImport).length, 2, 'The fixture replaces exactly the declared miner import.');
assert.equal(source.split(addressBookImport).length, 2, 'The fixture binds the shipped address book to its local storage.');
// Run the shipped controller with a simulated GPU, DOM and browser storage.
const controllerSource = source.replace(minerImport, '').replace(addressBookImport, '');
assert.doesNotMatch(controllerSource, /^\s*(?:import|export)\s/m, 'New module dependencies need an explicit fixture binding.');
const ADDRESS = 'nFXpqKGstGktjrogxmR28tu6ccJCfGSTEk';
const VAULT = 'doodletick-vault-v1', NATIVE_WALLET = 'doodleverse.native-wallet.v1.';
const preference = (network, salt) => `doodleverse.miner.reward.v1.${network}.${salt}`;
const walletSeed = Uint8Array.of(...Array(31).fill(0), 2);
const OTHER_ADDRESS = privateKeyIdentity(walletSeed, 'regtest').address;
const MAIN_ADDRESS = privateKeyIdentity(walletSeed, 'main').address;
const PASSWORD = 'disposable-fixture-password';
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flush = () => new Promise(resolve => setImmediate(resolve));
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const found = (nonce = 7, attempts = 64) => ({ status: 'found', nonce, attempts, elapsedMs: 100, hash: '42'.repeat(32), header: new Uint8Array(80), backend: 'webgpu', algorithm: 'scrypt' });
const exhausted = attempts => ({ status: 'exhausted', nonce: null, attempts, elapsedMs: 60000, hash: null, header: null });

async function disposableVault(username) {
  const salt = b64(random(16)), key = await deriveKey(PASSWORD, salt);
  const vault = { version: 1, identity: await newIdentity(username), entries: [], createdAt: new Date().toISOString(),
    draft: { title: '', body: '', kind: 'Idea', revisionOf: null } };
  return { salt, backup: JSON.stringify(await encryptVault(vault, key, salt)),
    edit: async () => JSON.stringify(await encryptVault({ ...vault, draft: { ...vault.draft, title: 'Test edit' } }, key, salt)) };
}

class Element extends EventTarget {
  constructor(tag = 'div', attributes = '') {
    super(); this.tagName = tag.toUpperCase(); this.value = ''; this.textContent = ''; this.scrollTop = this.scrollHeight = 0;
    this.disabled = /(?:^|\s)disabled(?:\s|$)/.test(attributes); this.checked = /(?:^|\s)checked(?:\s|$)/.test(attributes);
    this.attributes = new Map();
    const classes = new Set(); this.classList = { toggle(name, force) { const enabled = force ?? !classes.has(name); enabled ? classes.add(name) : classes.delete(name); return enabled; }, contains: name => classes.has(name) };
  }
  fire(name) { const event = new Event(name, { cancelable: true }); this.dispatchEvent(event); return event; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  click() { if (this.disabled) return false; this.fire('click'); return true; }
  focus() { this.focused = true; }
  select() { this.selection = this.value; }
}

function fixture({ connected = true, serverHook, candidate = { transactionCount: 0, feesAtoms: 0 }, storage = new Map(), hash = '',
  homeAssistant = false, network = 'regtest', savedAddress = null, clipboardBlocked = false } = {}) {
  const elements = new Map(), calls = [], miners = [], jobs = [], timers = new Map(), copied = [], downloads = [], storageReads = [];
  const downloadUrls = new Map();
  let downloadSequence = 0;
  let clock = 0, timerId = 0, hook = serverHook;
  let nodeStatus = { connected, network, genesis: WALLET_NETWORKS[network].genesis, height: 1, peers: 0, message: 'No Core node configured.' };
  const linked = new Map([[network, savedAddress]]);
  let mempool = { transactionCount: 0, virtualBytes: 0 };
  for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    assert.equal(elements.has(match[3]), false, 'Shipped element IDs must be unique.');
    const element = new Element(match[1], match[2]), after = html.slice(match.index + match[0].length);
    element.textContent = after.match(/^[^<]*/)[0];
    if (match[1] === 'select') element.value = after.match(/<option\b[^>]*\bvalue="([^"]+)"/)[1];
    else element.value = match[2].match(/\bvalue="([^"]*)"/)?.[1] || '';
    elements.set(match[3], element);
  }
  const doc = new EventTarget(), win = new EventTarget(); doc.hidden = false; doc.body = new Element('body');
  doc.documentElement = { dataset: homeAssistant ? { keeperHost: 'home-assistant' } : {} };
  doc.getElementById = id => { assert.ok(elements.has(id), 'Controller requested a missing shipped ID: ' + id); return elements.get(id); };
  doc.createElement = tag => {
    assert.equal(tag, 'a');
    const link = new Element(tag);
    link.addEventListener('click', () => {
      const blob = downloadUrls.get(link.href);
      assert.ok(blob, 'The exported file comes from a generated local blob.');
      downloads.push({ name: link.download, blob });
    });
    return link;
  };
  // Wallet discovery is forbidden in this address-only UI fixture.
  Object.defineProperty(win, 'ethereum', { get() { assert.fail('Mining must not access an Ethereum wallet.'); } });
  const fetchImpl = async (url, options = {}) => {
    assert.match(url, /^\.\/(?:scrypt\/(?:status|mempool|check-address|job|submit)|addon-api\/mining-address)$/);
    const path = url.split('/').at(-1), body = options.body ? JSON.parse(options.body) : undefined;
    const call = { url, path, body, options }; calls.push(call);
    if (hook) { const reply = hook(call); if (reply !== undefined) return reply; }
    if (path === 'mining-address') {
      assert.equal(homeAssistant, true, 'Only Home Assistant should use its signed-in reward profile.');
      if (options.method === 'POST') {
        assert.equal(body.network, nodeStatus.network);
        linked.set(body.network, body.address);
      } else if (options.method === 'DELETE') linked.delete(nodeStatus.network);
      else assert.equal(options.method, 'GET');
      return json({ network: nodeStatus.network, address: linked.get(nodeStatus.network) ?? null });
    }
    if (path === 'status') return json(nodeStatus);
    if (path === 'mempool') return json({ network: nodeStatus.network, ...mempool });
    if (path === 'check-address') return json({ network: nodeStatus.network });
    if (path === 'job') {
      const sequence = jobs.length + 1;
      const job = { id: sequence.toString(16).padStart(48, '0'), expires: Date.now() + 120000, network: nodeStatus.network,
        header: sequence.toString(16).padStart(2, '0').repeat(80), target: '7f' + 'ff'.repeat(31), height: sequence + 1,
        address: body.address, rewardAtoms: 5000000000, algorithm: 'scrypt-1024-1-1', ...candidate };
      jobs.push(job); return json(job);
    }
    const job = jobs.find(item => item.id === body.id); assert.ok(job, 'Submission must reference a job from this fixture.');
    return json({ accepted: true, hash: 'ab'.repeat(32), height: job.height, address: job.address, rewardAtoms: job.rewardAtoms, maturity: 30,
      network: job.network, transactionCount: job.transactionCount, feesAtoms: job.feesAtoms });
  };
  const mineScryptGpu = options => { const pending = deferred(); miners.push({ options, ...pending }); return pending.promise; };
  const localStorage = {
    getItem(key) { storageReads.push(key); return storage.get(key) ?? null; },
    setItem: (key, value) => storage.set(key, value),
  };
  const context = vm.createContext({ document: doc, window: win, fetch: fetchImpl, mineScryptGpu, DVC_SCRYPT_GPU_PROFILES,
    Uint8Array, AbortController, AbortSignal, DOMException, location: { hash }, localStorage,
    Blob,
    URL: {
      createObjectURL(blob) { const href = 'blob:fixture/' + ++downloadSequence; downloadUrls.set(href, blob); return href; },
      revokeObjectURL(href) { downloadUrls.delete(href); },
    },
    navigator: { clipboard: { async writeText(value) {
      if (clipboardBlocked) throw Error('Clipboard access denied');
      copied.push(value);
    } } },
    KEEPER_VAULT_STORAGE, dvcAddressBookKey,
    localKeeperScope: () => localKeeperScope(localStorage),
    getDvcAddressBook: (scope, network) => getDvcAddressBook(scope, network, localStorage),
    saveDvcRewardAddress: (scope, network, address) => saveDvcRewardAddress(scope, network, address, localStorage),
    setTimeout(callback, ms) { const id = ++timerId; timers.set(id, { callback, ms, due: clock + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(controllerSource, context, { filename: 'keeper/public/scrypt-ui.mjs' });
  const field = id => doc.getElementById(id);
  const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };
  const until = async predicate => {
    for (let i = 0; i < 100; i++) { if (predicate()) return; await flush(); }
    assert.fail('Controller did not settle: ' + field('mining-status').textContent + '\n' + field('console').textContent);
  };
  return {
    calls, miners, jobs, field, doc, win, until, settle, copied, downloads, storageReads,
    repeatTimers: () => [...timers.values()].filter(timer => timer.ms === 2500).length,
    click: id => field(id).click(),
    typeAddress(value) { field('address').value = value; field('address').fire('input'); },
    submit() { return field('mining-form').fire('submit'); },
    command(value) { field('command-input').value = value; return field('command-form').fire('submit'); },
    repeat(enabled) { field('keep-mining').checked = enabled; field('keep-mining').fire('change'); },
    hide() { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); },
    show() { doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange')); },
    pagehide() { win.dispatchEvent(new Event('pagehide')); },
    pageshow() { win.dispatchEvent(new Event('pageshow')); },
    hookServer(fn) { hook = fn; },
    linked(network, address) { linked.set(network, address); },
    status(value) { nodeStatus = { ...nodeStatus, ...value }; nodeStatus.genesis = WALLET_NETWORKS[nodeStatus.network].genesis; },
    mempool(value) { mempool = value; },
    setStored(key, value) {
      if (value === null) storage.delete(key); else storage.set(key, value);
      win.dispatchEvent(Object.assign(new Event('storage'), { key }));
    },
    finish(result, index = miners.length - 1) { assert.ok(miners[index], 'There must be an active fake miner.'); miners[index].resolve(result); },
    async ready(fillAddress = true) {
      await until(() => calls.some(call => call.path === 'status') && field('network').textContent !== 'Checking your node…');
      if (fillAddress) field('address').value = ADDRESS;
    },
    async advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers]) if (timer.due <= clock) { timers.delete(id); timer.callback(); }
      await settle();
    },
    async cleanup() { win.dispatchEvent(new Event('pagehide')); for (const miner of miners) miner.resolve({ status: 'stopped', attempts: 0, elapsedMs: 0 }); await settle(); timers.clear(); },
  };
}

test('loading, checking the node and opting into Keep mining never start mining', async () => {
  const f = fixture();
  try {
    await f.ready(); assert.equal(f.field('intensity').value, 'eco'); assert.equal(f.field('algorithm').value, 'scrypt');
    assert.equal(f.miners.length, 0); assert.deepEqual(f.calls.map(call => call.path), ['status', 'mempool']);
    f.repeat(true); f.click('refresh'); await f.settle(); await f.advance(10000);
    assert.equal(f.miners.length, 0); assert.deepEqual(f.calls.map(call => call.path), ['status', 'mempool', 'status', 'mempool']);
    assert.equal(f.field('mine').disabled, false); assert.equal(f.field('stop').disabled, true);
  } finally { await f.cleanup(); }
});

test('the page gives a reload path and keeps actions disabled if its browser modules cannot load', () => {
  assert.match(html, /id="network" role="status">Waiting for miner controls to load/);
  assert.match(html, /id="miner-startup-help"[^>]*>[^<]+<a href="\.\/scrypt\.html">reload Mushroom Miner<\/a>/);
  for (const id of ['mine', 'refresh', 'check-gpu', 'check-address', 'command-run']) {
    assert.match(html, new RegExp(`<button id="${id}"[^>]* disabled>`));
  }
});

test('an unanswered node status has a deadline, allows a fresh check and ignores a late reply', async () => {
  const gate = deferred(), f = fixture({ serverHook: call => call.path === 'status' ? gate.promise : undefined });
  try {
    await f.until(() => f.calls.some(call => call.path === 'status'));
    const initial = f.calls[0];
    assert.equal(f.field('miner-startup-help').hidden, true);
    assert.equal(f.field('network').textContent, 'Checking your node…');
    f.typeAddress(ADDRESS);
    await f.advance(11999);
    assert.equal(f.field('refresh').disabled, true);
    await f.advance(1);
    assert.equal(initial.options.signal.aborted, true);
    assert.match(f.field('network').textContent, /timed out.*Check node to retry/);
    assert.equal(f.field('mine').disabled, true);
    assert.equal(f.field('refresh').disabled, false);
    assert.equal(f.field('address').value, ADDRESS);

    f.status({ height: 17 }); f.hookServer(undefined);
    f.click('refresh');
    await f.until(() => f.field('network').textContent.includes('block 17'));
    gate.resolve(json({ connected: true, network: 'regtest', height: 2, peers: 1 }));
    await f.settle();
    assert.match(f.field('network').textContent, /block 17/);
    assert.equal(f.field('address').value, ADDRESS);
    assert.equal(f.miners.length, 0);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('an expired Home Assistant session shows a sign-in instruction for a non-JSON status response', async () => {
  const f = fixture({ homeAssistant: true,
    serverHook: call => ['status', 'mining-address'].includes(call.path)
      ? new Response('<html>Unrelated sign-in page</html>', { status: 401, headers: { 'Content-Type': 'text/html' } })
      : undefined });
  try {
    await f.ready(false);
    await f.until(() => f.field('reward-profile').textContent.includes('Sign in'));
    assert.match(f.field('network').textContent, /Sign in to Home Assistant and reopen Mushroom Miner/);
    assert.doesNotMatch(f.field('console').textContent, /Unrelated sign-in page/);
    assert.equal(f.field('save-address').disabled, true);
    assert.equal(f.field('mine').disabled, true);
  } finally { await f.cleanup(); }
});

test('the mempool polls at a bounded cadence and discards a late read when the tab is hidden', async () => {
  const f = fixture(), gate = deferred();
  const reads = () => f.calls.filter(call => call.path === 'mempool');
  try {
    await f.ready(); await f.until(() => f.field('mempool-status').textContent === 'No pending transactions.');
    assert.equal(reads()[0].options.method, 'GET'); assert.equal(reads()[0].body, undefined);
    assert.equal(reads()[0].options.cache, 'no-store');
    f.mempool({ transactionCount: 1, virtualBytes: 235 });
    await f.advance(11999); assert.equal(reads().length, 1);
    await f.advance(1); assert.equal(reads().length, 2);
    assert.match(f.field('mempool-status').textContent, /1 pending transaction · 235 virtual bytes/);

    f.hookServer(call => call.path === 'mempool' ? gate.promise : undefined);
    await f.advance(12000); assert.equal(reads().length, 3);
    f.hide(); assert.equal(reads()[2].options.signal.aborted, true);
    gate.resolve(json({ network: 'regtest', transactionCount: 99, virtualBytes: 999 }));
    await f.advance(60000); assert.equal(reads().length, 3);
    assert.match(f.field('mempool-status').textContent, /1 pending transaction/);

    f.hookServer(undefined); f.mempool({ transactionCount: 0, virtualBytes: 0 });
    f.show(); await f.until(() => f.field('mempool-status').textContent === 'No pending transactions.');
    assert.equal(reads().length, 4);
    f.pagehide(); await f.advance(12000); assert.equal(reads().length, 4);
    f.pageshow(); await f.until(() => reads().length === 5);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('a failed mempool read leaves mining available and accepted blocks report included fees', async () => {
  const f = fixture({ candidate: { transactionCount: 2, feesAtoms: 1234567 },
    serverHook: call => call.path === 'mempool' ? json({ error: 'Pool read failed.' }, 503) : undefined });
  try {
    await f.ready(); await f.until(() => f.field('mempool-status').textContent === 'Mempool unavailable.');
    assert.equal(f.field('mine').disabled, false);
    f.hookServer(undefined); f.mempool({ transactionCount: 5, virtualBytes: 400 });
    await f.advance(12000);
    assert.match(f.field('mempool-status').textContent, /5 pending transactions/);
    f.submit(); await f.until(() => f.miners.length === 1);
    assert.match(f.field('mining-status').textContent, /Candidate includes 2 transactions · 0\.01234567 test DVC in fees/);
    assert.match(f.field('mempool-status').textContent, /5 pending transactions/);
    f.mempool({ transactionCount: 3, virtualBytes: 200 });
    f.finish(found()); await f.until(() => f.field('mempool-status').textContent.includes('3 pending transactions'));
    assert.match(f.field('mining-status').textContent, /Block 2 accepted\. Included 2 transactions · 0\.01234567 test DVC in fees/);
    assert.match(f.field('console').textContent, /Included 2 transactions · 0\.01234567 test DVC in fees/);
  } finally { await f.cleanup(); }
});

test('checking a receiving address is independent of mining and paper keys stay out of requests and logs', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.status({ network: 'main', syncing: true, height: 8 });
    f.click('refresh');
    await f.until(() => f.field('node-readiness').hidden === false);
    f.field('address').value = MAIN_ADDRESS;
    f.click('check-address');
    await f.until(() => f.field('address-status').textContent.includes('verified'));
    assert.equal(f.field('address-status').textContent, 'Receiving address verified for the Doodleverse main network.');
    assert.deepEqual(f.calls.at(-1).body, { address: MAIN_ADDRESS });
    assert.equal(f.calls.at(-1).path, 'check-address');
    assert.equal(f.miners.length, 0);

    const placeholderKey = 'Q'.repeat(52);
    const initialCalls = f.calls.length;
    for (const action of [() => f.click('check-address'), () => f.submit()]) {
      f.field('address').value = placeholderKey;
      f.field('address').fire('input');
      action();
      assert.equal(f.field('address').value, '');
      assert.match(f.field('address-status').textContent, /private key.*public receiving address/);
      assert.equal(f.field('address').attributes.get('aria-invalid'), 'true');
    }
    assert.equal(f.calls.length, initialCalls);
    assert.ok(!f.field('console').textContent.includes(placeholderKey.slice(0, 35)));
  } finally { await f.cleanup(); }
});

test('reward preferences follow the local Keeper vault and network, and a refresh preserves pasted edits', async () => {
  const [first, second] = await Promise.all([disposableVault('first-test'), disposableVault('second-test')]);
  const firstRegtest = preference('regtest', first.salt), firstMain = preference('main', first.salt);
  const secondRegtest = preference('regtest', second.salt);
  const storage = new Map([[VAULT, first.backup], [firstRegtest, ADDRESS], [firstMain, MAIN_ADDRESS], [secondRegtest, ADDRESS]]);
  const f = fixture({ storage });
  try {
    await f.ready(false);
    assert.equal(f.field('address').value, ADDRESS);
    assert.match(f.field('reward-profile').textContent, /Saved for this Keeper vault/);
    assert.match(f.field('network').textContent, /^Doodleverse Core full node · regtest/);
    assert.equal(f.miners.length, 0);

    f.field('address').value = ` ${OTHER_ADDRESS} `; f.field('address').fire('input');
    f.setStored(VAULT, await first.edit());
    f.click('refresh'); await f.settle();
    assert.equal(f.field('address').value.trim(), OTHER_ADDRESS);
    assert.match(f.field('reward-profile').textContent, /Unsaved address/);
    assert.equal(storage.get(firstRegtest), ADDRESS);
    f.click('save-address');
    await f.until(() => f.field('address-status').textContent.includes('Reward address saved'));
    assert.deepEqual(f.calls.find(call => call.path === 'check-address').body, { address: OTHER_ADDRESS });
    assert.equal(storage.get(firstRegtest), ADDRESS);
    assert.deepEqual(JSON.parse(storage.get(dvcAddressBookKey(first.salt, 'regtest'))),
      { addresses: [ADDRESS, OTHER_ADDRESS], rewardAddress: OTHER_ADDRESS });
    assert.equal(storage.get(firstMain), MAIN_ADDRESS);
    assert.notEqual(storage.get(VAULT), first.backup);

    f.status({ network: 'main' }); f.click('refresh');
    await f.until(() => f.field('address').value === MAIN_ADDRESS);
    f.setStored(VAULT, second.backup);
    assert.equal(f.field('address').value, '');
    f.status({ network: 'regtest' }); f.click('refresh');
    await f.until(() => f.field('address').value === ADDRESS);
    f.setStored(VAULT, null);
    assert.equal(f.field('save-address').disabled, true);
    assert.equal(f.field('address').value, '');
    assert.match(f.field('reward-profile').textContent, /For this visit/);
    assert.equal(f.calls.some(call => call.path === 'job'), false);
  } finally { await f.cleanup(); }
});

test('the explicit native wallet choice uses only its public address and a vault switch cancels mining', async () => {
  const [first, second, wallet] = await Promise.all([
    disposableVault('first-test'), disposableVault('second-test'), encryptWallet(walletSeed, 'regtest', PASSWORD),
  ]);
  const walletKey = NATIVE_WALLET + 'regtest', walletRecord = JSON.stringify(wallet);
  const storage = new Map([[VAULT, first.backup], [walletKey, walletRecord]]);
  const f = fixture({ storage });
  try {
    await f.ready(false);
    assert.equal(f.field('address').value, '');
    assert.equal(f.field('use-wallet-address').hidden, false);
    f.click('use-wallet-address');
    await f.until(() => f.field('address-status').textContent.includes('verified'));
    assert.equal(f.field('address').value, wallet.address);
    assert.deepEqual(f.calls.find(call => call.path === 'check-address').body, { address: wallet.address });
    assert.equal(storage.get(walletKey), walletRecord);
    assert.equal(storage.has(preference('regtest', first.salt)), false);
    assert.equal(storage.has(dvcAddressBookKey(first.salt, 'regtest')), false);
    assert.equal(f.miners.length, 0);

    f.repeat(true); f.submit(); await f.until(() => f.miners.length === 1);
    f.setStored(VAULT, second.backup);
    assert.equal(f.miners[0].options.signal.aborted, true);
    assert.equal(f.field('address').value, '');
    f.finish(found()); await f.until(() => f.field('stop').disabled);
    await f.advance(12000);
    assert.equal(f.calls.some(call => call.path === 'submit'), false);
    assert.equal(f.jobs.length, 1);
    f.status({ network: 'main' }); f.click('refresh'); await f.settle();
    assert.equal(f.field('use-wallet-address').hidden, true);
  } finally { await f.cleanup(); }
});

test('a delayed address check cannot save an earlier pasted value or override a wallet link', async () => {
  const account = await disposableVault('wallet-link-test');
  const key = preference('regtest', account.salt), gate = deferred();
  const storage = new Map([[VAULT, account.backup], [key, ADDRESS]]);
  const f = fixture({ storage, hash: '#address=' + OTHER_ADDRESS });
  try {
    await f.ready(false);
    assert.equal(f.field('address').value, OTHER_ADDRESS);
    assert.equal(storage.get(key), ADDRESS);
    f.hookServer(call => call.path === 'check-address' ? gate.promise : undefined);
    f.click('save-address'); await f.until(() => f.calls.some(call => call.path === 'check-address'));
    f.field('address').value = ADDRESS; f.field('address').fire('input');
    gate.resolve(json({ network: 'regtest' })); await f.until(() => !f.field('save-address').disabled);
    assert.equal(storage.get(key), ADDRESS);
    assert.equal(f.field('address').value, ADDRESS);
    assert.equal(storage.has(dvcAddressBookKey(account.salt, 'regtest')), false);
    assert.doesNotMatch(f.field('address-status').textContent, /saved/);
    assert.equal(f.miners.length, 0);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('removing the saved address in another tab cancels unfinished work and clears the reward field', async () => {
  const account = await disposableVault('reward-remove-test');
  const key = dvcAddressBookKey(account.salt, 'regtest');
  const storage = new Map([[VAULT, account.backup], [key, JSON.stringify({ addresses: [ADDRESS, OTHER_ADDRESS], rewardAddress: ADDRESS })]]);
  const f = fixture({ storage });
  try {
    await f.ready(false);
    assert.equal(f.field('address').value, ADDRESS);
    f.repeat(true); f.submit(); await f.until(() => f.miners.length === 1);
    f.setStored(key, JSON.stringify({ addresses: [OTHER_ADDRESS], rewardAddress: null }));
    assert.equal(f.field('address').value, '');
    assert.equal(f.miners[0].options.signal.aborted, true);
    f.finish(found()); await f.until(() => f.field('stop').disabled);
    assert.equal(f.calls.some(call => call.path === 'submit'), false);
    assert.equal(f.jobs.length, 1);
  } finally { await f.cleanup(); }
});

test('copy and download use only a checked public address and the exact Windows network argument', async () => {
  const f = fixture({ network: 'main' });
  try {
    await f.ready(false);
    f.typeAddress(' ' + MAIN_ADDRESS + ' ');
    f.click('copy-address');
    await f.until(() => f.copied.length === 1 && !f.field('copy-windows-command').disabled);
    assert.equal(f.copied[0], MAIN_ADDRESS);
    const command = `.\\Mine-Doodleverse.cmd --network main --address ${MAIN_ADDRESS}`;
    assert.equal(f.field('windows-command').value, command);
    f.click('copy-windows-command');
    await f.until(() => f.copied.length === 2 && !f.field('download-mining-address').disabled);
    assert.equal(f.copied[1], command);
    f.click('download-mining-address');
    await f.until(() => f.downloads.length === 1);
    assert.equal(f.downloads[0].name, 'Doodleverse-Mining-Address.json');
    assert.deepEqual(JSON.parse(await f.downloads[0].blob.text()),
      { format: 'doodleverse-mining-address-v1', network: 'main', address: MAIN_ADDRESS });
    const checks = f.calls.filter(call => call.path === 'check-address');
    assert.equal(checks.length, 1, 'Repeated copies use the same checked address and network.');
    assert.equal(checks[0].options.headers['X-Keeper-Request'], '1');
    assert.deepEqual(checks[0].body, { address: MAIN_ADDRESS });
    f.typeAddress(MAIN_ADDRESS + '; get-help');
    assert.equal(f.field('windows-command').value, '');
    assert.equal(f.click('copy-address'), false);
    assert.equal(f.click('copy-windows-command'), false);
    assert.equal(f.click('download-mining-address'), false);
    assert.equal(f.calls.some(call => call.path === 'mining-address'), false);
    assert.equal(f.miners.length, 0);
  } finally { await f.cleanup(); }
});

test('clipboard denial selects the exact verified value and a network mismatch leaves no command', async () => {
  const f = fixture({ clipboardBlocked: true });
  try {
    await f.ready(false);
    f.typeAddress(ADDRESS);
    f.click('copy-windows-command');
    await f.until(() => f.field('windows-command').focused);
    assert.equal(f.field('windows-command').selection, `.\\Mine-Doodleverse.cmd --network regtest --address ${ADDRESS}`);
    assert.match(f.field('address-status').textContent, /Press Ctrl\+C/);
    f.typeAddress(OTHER_ADDRESS);
    f.hookServer(call => call.path === 'check-address' ? json({ network: 'main' }) : undefined);
    f.click('copy-windows-command');
    await f.until(() => f.field('address-status').textContent.includes('network changed'));
    assert.equal(f.field('windows-command').value, '');
    assert.equal(f.copied.length, 0);
    assert.equal(f.downloads.length, 0);
    assert.equal(f.miners.length, 0);
  } finally { await f.cleanup(); }
});

test('Home Assistant loads and copies the signed-in reward address with Core offline, without reading a local vault', async () => {
  const vault = await disposableVault('other-browser-account');
  const wallet = await encryptWallet(walletSeed, 'regtest', PASSWORD);
  const storage = new Map([[VAULT, vault.backup], [preference('regtest', vault.salt), OTHER_ADDRESS],
    [NATIVE_WALLET + 'regtest', JSON.stringify(wallet)]]);
  const f = fixture({ homeAssistant: true, storage, savedAddress: ADDRESS, connected: false });
  try {
    await f.ready(false);
    await f.until(() => f.field('address').value === ADDRESS);
    assert.equal(f.field('link-help').hidden, false);
    assert.match(f.field('reward-profile').textContent, /Saved for your Home Assistant sign-in/);
    assert.equal(f.field('mine').disabled, true);
    assert.equal(f.storageReads.includes(VAULT), false);
    assert.equal(f.storageReads.some(key => key.startsWith(NATIVE_WALLET)), false);
    f.click('copy-address');
    await f.until(() => f.copied.length === 1);
    assert.deepEqual(f.copied, [ADDRESS]);
    const [get] = f.calls.filter(call => call.path === 'mining-address');
    assert.equal(get.options.cache, 'no-store');
    assert.equal(get.options.credentials, 'same-origin');
    assert.equal(get.options.method, 'GET');
    assert.equal(get.body, undefined);
    assert.equal(f.miners.length, 0);
  } finally { await f.cleanup(); }
});

test('a delayed Home Assistant default leaves edits alone and an explicit browser wallet choice requires Save', async () => {
  const gate = deferred(), wallet = await encryptWallet(walletSeed, 'regtest', PASSWORD);
  const storage = new Map([[NATIVE_WALLET + 'regtest', JSON.stringify(wallet)]]);
  const f = fixture({ homeAssistant: true, savedAddress: ADDRESS, storage,
    serverHook: call => call.path === 'mining-address' ? gate.promise : undefined });
  try {
    await f.ready(false);
    f.typeAddress(OTHER_ADDRESS);
    f.typeAddress('');
    gate.resolve(json({ network: 'regtest', address: ADDRESS }));
    await f.until(() => !f.field('use-linked-address').hidden);
    assert.equal(f.field('address').value, '');
    f.click('use-linked-address');
    assert.equal(f.field('address').value, ADDRESS);
    assert.equal(f.field('use-wallet-address').hidden, false);
    f.hookServer(undefined);
    f.click('use-wallet-address');
    await f.until(() => f.field('address-status').textContent.includes('verified'));
    assert.equal(f.field('address').value, wallet.address);
    assert.equal(f.calls.filter(call => call.path === 'mining-address').length, 1);
    assert.equal(f.calls.some(call => call.path === 'job'), false);
    f.click('save-address');
    await f.until(() => f.field('address-status').textContent.includes('saved for your Home Assistant'));
    const post = f.calls.find(call => call.path === 'mining-address' && call.options.method === 'POST');
    assert.deepEqual(post.body, { network: 'regtest', address: wallet.address });
    assert.equal(post.options.headers['X-Keeper-Request'], '1');
    assert.equal(storage.size, 1);
    f.click('unlink-address');
    await f.until(() => f.field('unlink-address').hidden);
    const remove = f.calls.find(call => call.path === 'mining-address' && call.options.method === 'DELETE');
    assert.equal(remove.options.headers['X-Keeper-Request'], '1');
    assert.equal(remove.body, undefined);
    assert.equal(f.field('address').value, '');
    assert.equal(f.field('windows-command').value, '');
    assert.equal(f.miners.length, 0);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('a Home Assistant save response never replaces a newer edit or lets it silently use the saved address', async () => {
  const gate = deferred(), f = fixture({ homeAssistant: true, savedAddress: ADDRESS,
    serverHook: call => call.path === 'mining-address' && call.options.method === 'POST' ? gate.promise : undefined });
  try {
    await f.ready(false);
    await f.until(() => f.field('address').value === ADDRESS);
    f.typeAddress(OTHER_ADDRESS);
    f.click('save-address');
    await f.until(() => f.calls.some(call => call.path === 'mining-address' && call.options.method === 'POST'));
    f.typeAddress('');
    gate.resolve(json({ network: 'regtest', address: OTHER_ADDRESS }));
    await f.until(() => !f.field('save-address').disabled);
    assert.equal(f.field('address').value, '');
    assert.equal(f.field('windows-command').value, '');
    assert.equal(f.field('use-linked-address').hidden, false);
    f.click('use-linked-address');
    assert.equal(f.field('address').value, OTHER_ADDRESS);
    assert.equal(f.miners.length, 0);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('a stale Home Assistant read does not survive navigation, authorization failure, or a network change', async () => {
  const gate = deferred();
  const f = fixture({ homeAssistant: true, savedAddress: ADDRESS });
  try {
    await f.ready(false);
    await f.until(() => f.field('address').value === ADDRESS);
    f.hookServer(call => call.path === 'mining-address' ? gate.promise : undefined);
    f.hide(); f.show();
    const oldRead = f.calls.filter(call => call.path === 'mining-address').at(-1);
    assert.equal(oldRead.options.signal.aborted, false);
    f.pagehide();
    assert.equal(oldRead.options.signal.aborted, true);
    assert.equal(f.field('address').value, '');
    f.hookServer(call => call.path === 'mining-address' ? json({ error: 'Different user' }, 401) : undefined);
    f.pageshow();
    await f.until(() => f.field('reward-profile').textContent.includes('Sign in'));
    gate.resolve(json({ network: 'regtest', address: ADDRESS }));
    await f.settle();
    assert.equal(f.field('address').value, '');
    assert.equal(f.field('save-address').disabled, true);
    assert.equal(f.field('use-linked-address').hidden, true);
    assert.equal(f.field('windows-command').value, '');
    f.status({ network: 'main' });
    f.linked('main', MAIN_ADDRESS);
    f.hookServer(undefined);
    f.click('refresh');
    await f.until(() => f.field('address').value === MAIN_ADDRESS);
    assert.match(f.field('windows-command').value, /--network main --address/);
    assert.equal(f.miners.length, 0);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('an address-only job leads to an id-and-nonce-only submission with no wallet access', async () => {
  const f = fixture();
  try {
    await f.ready(); f.field('address').value = '  ' + ADDRESS + '  ';
    const event = f.submit(); assert.equal(event.defaultPrevented, true);
    await f.until(() => f.miners.length === 1);
    assert.deepEqual(f.calls.find(call => call.path === 'job').body, { address: ADDRESS });
    assert.equal(f.field('stop').disabled, false); assert.equal(f.field('mine').disabled, true);
    for (const id of ['address', 'intensity', 'check-gpu', 'refresh']) assert.equal(f.field(id).disabled, true);
    const options = f.miners[0].options;
    assert.equal(Buffer.from(options.header).toString('hex'), f.jobs[0].header);
    assert.equal(options.target, f.jobs[0].target); assert.equal(options.intensity, 'eco'); assert.equal(options.maxSeconds, 60);
    assert.equal(options.signal.aborted, false); assert.equal(options.isVisible(), true);
    f.finish(found(27)); await f.until(() => !f.field('mine').disabled);
    const submission = f.calls.find(call => call.path === 'submit');
    assert.deepEqual(submission.body, { id: f.jobs[0].id, nonce: 27 });
    for (const call of f.calls.filter(call => !['status', 'mempool'].includes(call.path))) {
      assert.equal(call.options.method, 'POST'); assert.equal(call.options.headers['Content-Type'], 'application/json');
      assert.equal(call.options.headers['X-Keeper-Request'], '1'); assert.equal(call.options.cache, 'no-store'); assert.ok(call.options.signal instanceof AbortSignal);
    }
    assert.equal(f.field('accepted').textContent, '1'); assert.match(f.field('mining-status').textContent, /Block 2 accepted/);
    assert.match(f.field('console').textContent, /50\.00000000 test DVC/);
    await f.advance(10000); assert.equal(f.jobs.length, 1); assert.equal(f.miners.length, 1);
  } finally { await f.cleanup(); }
});

test('Keep mining starts only after MINE NOW and gets a fresh job after an accepted round', async () => {
  const f = fixture();
  try {
    await f.ready(); f.repeat(true); await f.advance(10000); assert.equal(f.jobs.length, 0);
    f.submit(); await f.until(() => f.miners.length === 1); f.finish(found());
    await f.until(() => f.field('accepted').textContent === '1' && f.repeatTimers() === 1);
    assert.equal(f.jobs.length, 1); await f.advance(2500); await f.until(() => f.miners.length === 2);
    assert.equal(f.jobs.length, 2); assert.notEqual(f.jobs[0].id, f.jobs[1].id);
    assert.notDeepEqual(f.miners[0].options.header, f.miners[1].options.header);
    f.click('stop'); assert.equal(f.miners[1].options.signal.aborted, true); f.finish(found(9));
    await f.until(() => !f.field('mine').disabled); await f.advance(10000);
    assert.equal(f.calls.filter(call => call.path === 'submit').length, 1); assert.equal(f.jobs.length, 2);
    assert.equal(f.field('accepted').textContent, '1'); assert.match(f.field('mining-status').textContent, /Stopped by you/);
  } finally { await f.cleanup(); }
});

test('Stop preserves the receipt of a block already submitted and never starts another job', async () => {
  const f = fixture(), receipt = deferred();
  try {
    await f.ready(); f.repeat(true);
    f.hookServer(call => call.path === 'submit' ? receipt.promise : undefined);
    f.submit(); await f.until(() => f.miners.length === 1); f.finish(found());
    await f.until(() => f.calls.some(call => call.path === 'submit'));
    const submission = f.calls.find(call => call.path === 'submit');
    f.click('stop');
    assert.equal(f.miners[0].options.signal.aborted, true);
    assert.equal(submission.options.signal.aborted, false, 'the bounded receipt remains readable after GPU cancellation');
    receipt.resolve(json({ accepted: true, hash: 'ab'.repeat(32), height: 2, address: ADDRESS, rewardAtoms: 5000000000, maturity: 30, network: 'regtest' }));
    await f.until(() => !f.field('mine').disabled); await f.advance(10000);
    assert.equal(f.field('accepted').textContent, '1');
    assert.match(f.field('mining-status').textContent, /Mining stopped.*block 2 accepted/);
    assert.match(f.field('network').textContent, /block 2/);
    assert.equal(f.jobs.length, 1); assert.equal(f.miners.length, 1);
  } finally { receipt.resolve(json({})); await f.cleanup(); }
});

for (const action of ['Stop', 'hidden tab', 'page exit', 'Keep mining off']) test(`${action} cancels GPU work and rejects its late result without restarting`, async () => {
  const f = fixture();
  try {
    await f.ready(); f.repeat(true); f.submit(); await f.until(() => f.miners.length === 1);
    if (action === 'Stop') f.click('stop');
    else if (action === 'hidden tab') { f.hide(); assert.equal(f.miners[0].options.isVisible(), false); }
    else if (action === 'page exit') f.pagehide();
    else f.repeat(false);
    assert.equal(f.miners[0].options.signal.aborted, true);
    f.finish(found()); await f.until(() => f.field('stop').disabled); f.show(); await f.advance(10000);
    assert.equal(f.calls.some(call => call.path === 'submit'), false); assert.equal(f.jobs.length, 1); assert.equal(f.miners.length, 1);
    assert.equal(f.field('accepted').textContent, '0'); assert.equal(f.doc.body.classList.contains('mining'), false);
    assert.equal(f.field('mine').disabled, false);
  } finally { await f.cleanup(); }
});

for (const action of ['Stop', 'hidden tab']) test(`${action} during job acquisition cannot start a late GPU round`, async () => {
  const gate = deferred(), f = fixture();
  try {
    await f.ready(); f.repeat(true); f.hookServer(call => call.path === 'job' ? gate.promise : undefined);
    f.submit(); await f.until(() => f.calls.some(call => call.path === 'job'));
    const request = f.calls.find(call => call.path === 'job');
    if (action === 'Stop') f.click('stop'); else f.hide();
    assert.equal(request.options.signal.aborted, true);
    gate.resolve(json({ id: '01'.repeat(24), header: '00'.repeat(80), target: '7f' + 'ff'.repeat(31), height: 2 }));
    await f.until(() => f.field('stop').disabled); f.show(); await f.advance(10000);
    assert.equal(f.miners.length, 0); assert.equal(f.calls.filter(call => call.path === 'job').length, 1);
    assert.equal(f.calls.some(call => call.path === 'submit'), false);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('Stop during the repeat delay cancels the scheduled round and does not resume itself', async () => {
  const f = fixture();
  try {
    await f.ready(); f.repeat(true); f.submit(); await f.until(() => f.miners.length === 1);
    f.finish(exhausted(64)); await f.until(() => f.repeatTimers() === 1);
    f.click('stop'); await f.until(() => f.field('stop').disabled);
    assert.equal(f.repeatTimers(), 0); await f.advance(10000);
    assert.equal(f.jobs.length, 1); assert.equal(f.miners.length, 1); assert.equal(f.calls.some(call => call.path === 'submit'), false);
    f.submit(); await f.until(() => f.miners.length === 2); assert.equal(f.jobs.length, 2, 'Explicit MINE NOW can begin a new round after Stop.');
  } finally { await f.cleanup(); }
});

for (const repeat of [false, true]) test(`stale 409 submissions ${repeat ? 'get fresh work only with Keep mining enabled' : 'stop without requesting fresh work'}`, async () => {
  const f = fixture();
  try {
    await f.ready(); f.repeat(repeat);
    f.hookServer(call => call.path === 'submit' ? json({ error: 'Another block arrived first. Request fresh work.' }, 409) : undefined);
    f.submit(); await f.until(() => f.miners.length === 1); f.finish(found());
    if (repeat) {
      await f.until(() => f.repeatTimers() === 1); assert.equal(f.jobs.length, 1); assert.equal(f.field('accepted').textContent, '0');
      assert.match(f.field('console').textContent, /getting fresh work/);
      await f.advance(2500); await f.until(() => f.miners.length === 2);
      assert.equal(f.jobs.length, 2); assert.notEqual(f.jobs[0].id, f.jobs[1].id);
      assert.equal(Buffer.from(f.miners[1].options.header).toString('hex'), f.jobs[1].header);
      f.click('stop'); f.finish(found()); await f.until(() => f.field('stop').disabled);
      assert.equal(f.calls.filter(call => call.path === 'submit').length, 1);
    } else {
      await f.until(() => !f.field('mine').disabled); await f.advance(10000);
      assert.equal(f.repeatTimers(), 0); assert.equal(f.jobs.length, 1); assert.equal(f.miners.length, 1);
      assert.match(f.field('mining-status').textContent, /Mining stopped.*Another block arrived/);
    }
    assert.equal(f.field('accepted').textContent, '0');
  } finally { await f.cleanup(); }
});

test('a disconnected or rejected node disables MINE NOW and cannot be bypassed by form submission', async () => {
  const f = fixture({ connected: false });
  try {
    await f.ready(); assert.equal(f.field('mine').disabled, true); assert.equal(f.field('check-gpu').disabled, false);
    f.repeat(true); f.submit(); await f.advance(10000);
    assert.equal(f.miners.length, 0); assert.equal(f.calls.some(call => call.path === 'job'), false);
    f.status({ connected: true }); f.click('refresh'); await f.until(() => !f.field('mine').disabled);
    assert.equal(f.miners.length, 0); assert.equal(f.calls.some(call => call.path === 'job'), false);
    f.hookServer(call => call.path === 'status' ? json({ error: 'The connected node is not the pinned Doodleverse test network.' }, 503) : undefined);
    f.click('refresh'); await f.until(() => f.field('mine').disabled);
    f.submit(); await f.settle(); assert.equal(f.miners.length, 0); assert.equal(f.calls.some(call => call.path === 'job'), false);
    assert.match(f.field('network').textContent, /not the pinned/);
  } finally { await f.cleanup(); }
});

for (const [intensity, batch] of [['eco', 64], ['balanced', 128], ['128mib', 1024], ['256mib', 2048]]) test(`${intensity} GPU check rejects timeout, incomplete work and stopped/unknown results`, async () => {
  for (const result of [exhausted(0), exhausted(batch - 1), { ...exhausted(batch), status: 'stopped' }, { ...exhausted(batch), status: 'unknown' }]) {
    const f = fixture({ connected: false });
    try {
      await f.ready(); f.field('intensity').value = intensity; f.click('check-gpu'); await f.until(() => f.miners.length === 1);
      assert.equal(f.miners[0].options.maxCandidates, batch);
      f.finish(result); await f.until(() => f.field('stop').disabled);
      assert.doesNotMatch(f.field('mining-status').textContent, /self-tests passed|can run this miner/);
      assert.doesNotMatch(f.field('console').textContent, /self-tests passed/);
      assert.equal(f.field('accepted').textContent, '0'); assert.equal(f.calls.some(call => call.path !== 'status'), false);
    } finally { await f.cleanup(); }
  }
});

for (const [intensity, batch, status] of [['eco', 64, 'found'], ['balanced', 128, 'exhausted'], ['128mib', 1024, 'exhausted'], ['256mib', 2048, 'found']]) test(`${intensity} completed GPU check reports success without requesting or submitting a block`, async () => {
  const f = fixture({ connected: false });
  try {
    await f.ready(); f.field('intensity').value = intensity; f.repeat(true); f.click('check-gpu'); await f.until(() => f.miners.length === 1);
    assert.deepEqual(f.miners[0].options.header, new Uint8Array(80)); assert.equal(f.miners[0].options.maxCandidates, batch);
    f.finish({ ...found(0, batch), status }); await f.until(() => f.field('stop').disabled); await f.advance(10000);
    assert.match(f.field('mining-status').textContent, /GPU Scrypt self-tests passed/);
    assert.equal(f.calls.some(call => call.path !== 'status'), false); assert.equal(f.miners.length, 1); assert.equal(f.field('accepted').textContent, '0');
  } finally { await f.cleanup(); }
});

test('typing a command stays inert until the shared Run/Enter form submission', async () => {
  const f = fixture();
  try {
    await f.ready();
    assert.match(html, /<label for="command-input">Command<\/label>/);
    assert.match(html, /id="command-input"[^>]*maxlength="80"[^>]*aria-describedby="command-help"/);
    assert.match(html, /id="command-run" type="submit"/);
    f.field('command-input').value = 'mine'; f.field('command-input').fire('input');
    await f.advance(10000); assert.equal(f.jobs.length, 0); assert.equal(f.miners.length, 0);
    // Native Enter and the Run submit button both emit this same form event.
    const event = f.field('command-form').fire('submit'); assert.equal(event.defaultPrevented, true);
    await f.until(() => f.miners.length === 1); assert.equal(f.field('command-input').value, '');
    assert.deepEqual(f.calls.find(call => call.path === 'job').body, { address: ADDRESS });
    f.finish(found(34)); await f.until(() => f.field('stop').disabled);
    assert.deepEqual(f.calls.find(call => call.path === 'submit').body, { id: f.jobs[0].id, nonce: 34 });
  } finally { await f.cleanup(); }
});

test('help, status, intensity and Keep commands use the visible settings without starting work', async () => {
  const f = fixture();
  try {
    await f.ready(); f.command(' \t HELP  '); assert.match(f.field('console').textContent, /Commands: help.*check node.*keep off.*intensity balanced.*intensity 128mib.*intensity 256mib.*clear/);
    assert.match(html, /<option value="128mib">128 MiB.*<option value="256mib">256 MiB/);
    f.command('intensity 256mib'); assert.equal(f.field('intensity').value, '256mib');
    f.command('  InTensity\tBalanced '); assert.equal(f.field('intensity').value, 'balanced');
    f.command('KeEp\tON'); assert.equal(f.field('keep-mining').checked, true);
    f.command('status'); assert.match(f.field('console').textContent, /Mining: stopped.*balanced.*Keep mining: on/);
    f.command('intensity eco'); f.command('keep off');
    assert.equal(f.field('intensity').value, 'eco'); assert.equal(f.field('keep-mining').checked, false);
    await f.advance(10000); assert.equal(f.miners.length, 0); assert.deepEqual(f.calls.map(call => call.path), ['status', 'mempool']);
  } finally { await f.cleanup(); }
});

test('unknown, multiline, oversized, RPC, address and key commands are cleared without echo or execution', async () => {
  const f = fixture(), secret = 'private-fixture-value-that-must-not-be-logged';
  try {
    await f.ready();
    for (const raw of ['', '   ', 'mine;stop', 'mine\nstop', 'mine\r', 'stop\0', 'keep true', 'intensity fast', 'check wallet',
      'rpc submitblock', 'address ' + ADDRESS, 'importprivkey ' + secret, 'status ' + secret, '<script>private-marker</script>',
      'eval(private-marker)', 'fetch(private-marker)', 'help ' + 'x'.repeat(100000)]) {
      f.command(raw); assert.equal(f.field('command-input').value, ''); assert.match(f.field('console').textContent, /ERROR Unknown command/);
    }
    await f.advance(10000); assert.equal(f.jobs.length, 0); assert.equal(f.miners.length, 0); assert.deepEqual(f.calls.map(call => call.path), ['status', 'mempool']);
    assert.doesNotMatch(f.field('console').textContent, /private-fixture|private-marker|importprivkey|submitblock|<script>|xxxxxxxx/);
    assert.equal(f.field('console').textContent.includes(ADDRESS), false);
  } finally { await f.cleanup(); }
});

test('mine commands require the same connected node and a receiving address from the visible field', async () => {
  const f = fixture({ connected: false });
  try {
    await f.ready(); f.command('mine'); assert.match(f.field('console').textContent, /Connect your Doodleverse test node before mining/);
    assert.equal(f.jobs.length, 0); assert.equal(f.miners.length, 0);
    f.status({ connected: true }); f.command('check node'); await f.until(() => !f.field('mine').disabled);
    for (const address of ['', '  ', '0x' + '12'.repeat(20), '<invalid-address>']) {
      f.field('address').value = address; f.command('mine'); assert.match(f.field('console').textContent, /Enter a Doodleverse receiving address/);
    }
    await f.settle(); assert.equal(f.jobs.length, 0); assert.equal(f.miners.length, 0);
    f.field('address').value = ADDRESS; f.hide(); f.command('mine'); f.show(); await f.advance(10000);
    assert.equal(f.jobs.length, 0); assert.match(f.field('console').textContent, /Return to this tab/);
  } finally { await f.cleanup(); }
});

test('a pending command node check is bounded to one request and disables the matching button', async () => {
  const gate = deferred(), f = fixture();
  try {
    await f.ready(); f.hookServer(call => call.path === 'status' ? gate.promise : undefined);
    f.command('check node'); await f.until(() => f.calls.length === 3);
    assert.equal(f.field('refresh').disabled, true); assert.equal(f.click('refresh'), false);
    f.command('check node'); f.command('check node');
    assert.equal(f.calls.length, 3); assert.match(f.field('console').textContent, /node check is already running/);
    f.command('status'); assert.equal(f.calls.length, 3);
    gate.resolve(json({ connected: true, network: 'regtest', height: 9, peers: 1 }));
    await f.until(() => !f.field('refresh').disabled); assert.match(f.field('network').textContent, /block 9/); assert.equal(f.miners.length, 0);
  } finally { gate.resolve(json({ connected: false, message: 'Fixture stopped.' })); await f.cleanup(); }
});

test('busy commands cannot change intensity, check the node, or launch extra miners, while Stop stays available', async () => {
  const f = fixture();
  try {
    await f.ready(); f.command('intensity balanced'); f.command('mine'); await f.until(() => f.miners.length === 1);
    assert.equal(f.miners[0].options.intensity, 'balanced');
    for (const command of ['mine', 'check gpu', 'check node', 'intensity eco']) f.command(command);
    assert.equal(f.field('intensity').value, 'balanced'); assert.match(f.field('console').textContent, /Mining is busy/);
    assert.equal(f.miners.length, 1); assert.equal(f.calls.filter(call => call.path === 'status').length, 1); assert.equal(f.jobs.length, 1);
    assert.equal(f.field('command-input').disabled, false); assert.equal(f.field('command-run').disabled, false); assert.equal(f.field('stop').disabled, false);
    f.command('status'); f.command('help'); f.command('stop');
    assert.equal(f.miners[0].options.signal.aborted, true); f.finish(found()); await f.until(() => f.field('stop').disabled);
    await f.advance(10000); assert.equal(f.calls.some(call => call.path === 'submit'), false); assert.equal(f.miners.length, 1);
  } finally { await f.cleanup(); }
});

test('Keep off command cancels a pending repeated round through the same checkbox path', async () => {
  const f = fixture();
  try {
    await f.ready(); f.command('keep on'); assert.equal(f.field('keep-mining').checked, true); assert.equal(f.jobs.length, 0);
    f.command('mine'); await f.until(() => f.miners.length === 1); f.finish(exhausted(64)); await f.until(() => f.repeatTimers() === 1);
    f.command('keep off'); assert.equal(f.field('keep-mining').checked, false); await f.until(() => f.field('stop').disabled);
    assert.equal(f.repeatTimers(), 0); await f.advance(10000); assert.equal(f.jobs.length, 1); assert.equal(f.miners.length, 1);
    assert.match(f.field('mining-status').textContent, /Keep mining turned off/);
  } finally { await f.cleanup(); }
});

test('Stop command interrupts job acquisition and tab hiding cancels a command-started GPU check', async () => {
  const gate = deferred(), f = fixture();
  try {
    await f.ready(); f.hookServer(call => call.path === 'job' ? gate.promise : undefined);
    f.command('mine'); await f.until(() => f.calls.some(call => call.path === 'job')); f.command('stop');
    assert.equal(f.calls.find(call => call.path === 'job').options.signal.aborted, true);
    gate.resolve(json({ id: '01'.repeat(24), header: '00'.repeat(80), target: '7f' + 'ff'.repeat(31), height: 2 }));
    await f.until(() => f.field('stop').disabled); assert.equal(f.miners.length, 0);
    f.command('check gpu'); await f.until(() => f.miners.length === 1);
    assert.equal(f.miners[0].options.maxCandidates, 64); f.hide(); assert.equal(f.miners[0].options.signal.aborted, true);
    f.finish(found()); await f.until(() => f.field('stop').disabled); f.show(); await f.advance(10000);
    assert.equal(f.miners.length, 1); assert.equal(f.calls.some(call => call.path === 'submit'), false);
    assert.doesNotMatch(f.field('console').textContent, /self-tests passed/);
  } finally { gate.resolve(json({})); await f.cleanup(); }
});

test('Clear removes a bounded transcript without changing or canceling active mining', async () => {
  const f = fixture();
  try {
    await f.ready(); for (let i = 0; i < 100; i++) f.command('help');
    assert.equal(f.field('console').textContent.split(/\n(?=\S.*(?:GITTIT|GODDIT|ERROR) )/).length <= 80, true);
    f.command('mine'); await f.until(() => f.miners.length === 1);
    f.command('clear'); assert.match(f.field('console').textContent, /GODDIT Console cleared\.$/);
    assert.doesNotMatch(f.field('console').textContent, /Commands:|MINE NOW|GITTIT/);
    assert.equal(f.miners[0].options.signal.aborted, false); assert.equal(f.field('stop').disabled, false); assert.equal(f.miners.length, 1);
    f.command('stop'); f.finish(found()); await f.until(() => f.field('stop').disabled);
    assert.equal(f.calls.some(call => call.path === 'submit'), false);
  } finally { await f.cleanup(); }
});

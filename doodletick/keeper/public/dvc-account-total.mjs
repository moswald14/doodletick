// SPDX-License-Identifier: GPL-3.0-only
import {
  addOtherAddress, dvcAddressBookKey, getDvcAddressBook, getOtherAddresses,
  KEEPER_VAULT_STORAGE, localKeeperScope, otherAddressBookKey, removeDvcAddress,
  removeOtherAddress, trackDvcAddress,
} from './dvc-account-addresses.mjs';
import { formatAtoms, MAX_ATOMS, validateEncryptedWallet, WALLET_NETWORKS } from './scrypt-wallet-core.mjs';

const labels = { main: 'Doodleverse mainnet', test: 'Doodleverse testnet', regtest: 'Doodleverse local test' };
const addressPattern = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const walletKey = network => 'doodleverse.native-wallet.v1.' + network;
const integers = new Intl.NumberFormat('en-US');

function readAtoms(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(value)) throw Error('Invalid DVC balance.');
  const atoms = BigInt(value);
  if (atoms > MAX_ATOMS) throw Error('Invalid DVC balance.');
  return atoms;
}

export function readDvcTotal(response, network, addresses) {
  const { balances, confirmedAtoms, immatureAtoms, height } = response ?? {};
  const expected = new Set(addresses);
  if (response?.network !== network || response.genesis !== WALLET_NETWORKS[network]?.genesis ||
      response.syncing !== false || !Number.isSafeInteger(height) || height < 0 ||
      response.addressCount !== expected.size || !Array.isArray(balances) || balances.length !== expected.size) {
    throw Error('The node returned unexpected balance data.');
  }
  let confirmed = 0n;
  let immature = 0n;
  const rows = new Map();
  for (const row of balances) {
    if (!expected.delete(row?.address)) throw Error('The node returned unexpected wallet addresses.');
    const settled = readAtoms(row.confirmedAtoms);
    const maturing = readAtoms(row.immatureAtoms);
    confirmed += settled;
    immature += maturing;
    rows.set(row.address, { confirmed: settled, immature: maturing });
  }
  if (confirmed !== readAtoms(confirmedAtoms) || immature !== readAtoms(immatureAtoms) || confirmed + immature > MAX_ATOMS) {
    throw Error('The node returned an inconsistent DVC total.');
  }
  return { confirmed, immature, rows, height };
}

function amountText(atoms, network) {
  const [whole, fraction] = formatAtoms(atoms).split('.');
  const decimals = fraction.replace(/0+$/, '');
  const amount = integers.format(BigInt(whole)) + (decimals ? '.' + decimals : '');
  return amount + (network === 'main' ? ' DVC' : ' test DVC');
}

async function request(path, signal, body) {
  const options = { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) };
  if (body) Object.assign(options, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' },
    body: JSON.stringify(body),
  });
  const response = await fetch('./scrypt/' + path, options);
  const value = await response.json();
  if (!response.ok) {
    if (value?.syncing === true) return { syncing: true };
    throw Error(value?.error || 'Keeper could not reach the Doodleverse node.');
  }
  return value;
}

function readActiveAddress(network) {
  try {
    const raw = localStorage.getItem(walletKey(network));
    return raw && raw.length <= 8192 ? validateEncryptedWallet(JSON.parse(raw), network).address : null;
  } catch { return null; }
}

export function createDvcAccountTotal() {
  const get = suffix => document.getElementById('dvc-account-' + suffix);
  const chip = get('open'), amount = get('amount'), dialog = get('dialog');
  const address = get('address'), currentWallet = get('track-current'), lookup = get('lookup');
  const status = get('status'), error = get('error'), list = get('addresses'), otherList = get('other-list');
  let session = null;
  let refresh = null;
  let node = null;
  let timer;
  let renderedBook;
  let rows = new Map();

  function rowFor(wallet, subtitle, remove, balance) {
    const item = document.createElement('li');
    const detail = document.createElement('div');
    const label = document.createElement('code');
    const meta = document.createElement('small');
    const action = document.createElement('button');
    label.textContent = wallet;
    meta.textContent = subtitle;
    detail.append(label, meta);
    if (balance) detail.append(balance);
    action.type = 'button';
    action.className = 'button quiet';
    action.textContent = 'Remove';
    action.setAttribute('aria-label', 'Remove ' + wallet);
    action.addEventListener('click', remove);
    item.append(detail, action);
    return item;
  }

  function renderBook(book) {
    const key = JSON.stringify(book);
    if (renderedBook === key) return;
    renderedBook = key;
    rows = new Map();
    list.replaceChildren();
    for (const wallet of book.addresses) {
      const balance = document.createElement('small');
      balance.textContent = 'Balance unavailable';
      rows.set(wallet, balance);
      list.append(rowFor(wallet, wallet === book.rewardAddress ? 'Mining payout address' : 'Tracked address', () => {
        if (!session || !node) return;
        try {
          removeDvcAddress(session.scope, node.network, wallet);
          error.textContent = '';
          beginRefresh(true);
        } catch (problem) { error.textContent = problem.message; }
      }, balance));
    }
  }

  function renderOther() {
    otherList.replaceChildren();
    if (!session) return;
    for (const entry of getOtherAddresses(session.scope)) {
      otherList.append(rowFor(entry.address, entry.network, () => {
        try { removeOtherAddress(session.scope, entry); get('other-error').textContent = ''; renderOther(); }
        catch (problem) { get('other-error').textContent = problem.message; }
      }));
    }
  }

  function render(network, book, balance, message) {
    const available = balance !== null;
    amount.textContent = available ? amountText(balance.confirmed + balance.immature, network) : message;
    if (available) {
      const settled = amountText(balance.confirmed, network);
      const immature = amountText(balance.immature, network);
      status.textContent = `${labels[network]} · Block ${balance.height} · ${settled} matured · ${immature} maturing`;
    } else {
      status.textContent = network ? `${labels[network]} · ${message}` : message;
    }
    renderBook(book);
    for (const [wallet, field] of rows) {
      const result = balance?.rows.get(wallet);
      field.textContent = result
        ? amountText(result.confirmed + result.immature, network) + (result.immature ? ` · ${amountText(result.immature, network)} maturing` : '')
        : 'Balance unavailable';
    }
    const active = node?.connected && readActiveAddress(network);
    currentWallet.disabled = !active || book.addresses.includes(active);
    get('track').disabled = get('check').disabled = !node?.connected;
  }

  const empty = { addresses: [], rewardAddress: null };
  async function update(expected, controller, reset) {
    if (reset) render(node?.network, node ? getDvcAddressBook(expected.scope, node.network) : empty, null, 'Checking balances…');
    const isCurrent = () => session === expected && !controller.signal.aborted;
    try {
      const info = await request('status', controller.signal);
      if (!isCurrent()) return;
      const { network, connected, genesis } = info;
      if (!Object.hasOwn(WALLET_NETWORKS, network) || (connected && genesis !== WALLET_NETWORKS[network].genesis)) {
        throw Error('Doodleverse network identity could not be verified.');
      }
      if (node?.network !== network) lookup.textContent = '';
      node = { network, connected: connected === true };
      const book = getDvcAddressBook(expected.scope, network);
      if (!node.connected) { render(network, book, null, 'Node offline'); return; }
      if (!book.addresses.length) { render(network, book, null, 'Add addresses'); return; }
      const response = await request('wallet/total', controller.signal, { addresses: book.addresses });
      if (!isCurrent()) return;
      if (response.syncing === true) { render(network, book, null, 'Syncing balances…'); return; }
      render(network, book, readDvcTotal(response, network, book.addresses), '');
    } catch {
      if (!isCurrent()) return;
      if (node) node.connected = false;
      render(node?.network, node ? getDvcAddressBook(expected.scope, node.network) : empty, null, 'Balance unavailable');
    }
  }

  function beginRefresh(reset = false) {
    if (!session || document.hidden) return;
    refresh?.abort();
    refresh = new AbortController();
    void update(session, refresh, reset);
  }

  async function inspectAddress(value, track) {
    const expected = session;
    const network = node?.network;
    if (!expected || !node?.connected) return;
    const requested = value?.trim();
    if (!addressPattern.test(requested ?? '')) { error.textContent = 'Enter a public Doodleverse receiving address.'; return; }
    expected.action?.abort();
    const action = new AbortController();
    expected.action = action;
    const isCurrent = () => session === expected && network === node?.network && !action.signal.aborted;
    lookup.textContent = '';
    error.textContent = '';
    try {
      if (track) {
        const response = await request('check-address', action.signal, { address: requested });
        if (!isCurrent()) return;
        if (response.network !== network) throw Error('Keeper is connected to a different Doodleverse network.');
        trackDvcAddress(expected.scope, network, requested);
        if (address.value.trim() === requested) address.value = '';
        beginRefresh(true);
        return;
      }
      const response = await request('wallet/total', action.signal, { addresses: [requested] });
      if (!isCurrent()) return;
      if (response.syncing === true) { lookup.textContent = 'The node is syncing its balance index.'; return; }
      const balance = readDvcTotal(response, network, [requested]);
      lookup.textContent = `${requested} · ${amountText(balance.confirmed + balance.immature, network)} at block ${balance.height}`;
    } catch (problem) {
      if (isCurrent()) error.textContent = problem.message;
    }
  }

  chip.addEventListener('click', () => {
    if (!session) return;
    dialog.showModal();
    beginRefresh();
  });
  get('close').addEventListener('click', () => dialog.close());
  get('form').addEventListener('submit', event => {
    event.preventDefault();
    void inspectAddress(address.value, event.submitter === get('track'));
  });
  currentWallet.addEventListener('click', () => void inspectAddress(readActiveAddress(node?.network), true));
  get('other-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!session) return;
    const network = get('other-network');
    const otherAddress = get('other-address');
    try {
      addOtherAddress(session.scope, { network: network.value, address: otherAddress.value });
      otherAddress.value = '';
      get('other-error').textContent = '';
      renderOther();
    } catch (problem) { get('other-error').textContent = problem.message; }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) refresh?.abort();
    else beginRefresh(true);
  });
  window.addEventListener('storage', event => {
    if (!session) return;
    if ((event.key === null || event.key === KEEPER_VAULT_STORAGE) && localKeeperScope() !== session.scope) {
      setScope(null);
    } else if (event.key === otherAddressBookKey(session.scope)) {
      renderOther();
    } else if (event.key === dvcAddressBookKey(session.scope, node?.network) || event.key === walletKey(node?.network)) {
      beginRefresh(true);
    }
  });

  function setScope(scope) {
    if (scope === (session?.scope ?? null)) return;
    refresh?.abort();
    session?.action?.abort();
    clearInterval(timer);
    if (dialog.open) dialog.close();
    get('form').reset();
    get('other-form').reset();
    error.textContent = lookup.textContent = get('other-error').textContent = '';
    session = scope ? { scope } : null;
    node = null;
    chip.hidden = !session;
    render(null, empty, null, session ? 'Checking balances…' : '');
    renderOther();
    if (session) {
      beginRefresh();
      timer = setInterval(beginRefresh, 30000);
    }
  }
  return { setScope };
}

// SPDX-License-Identifier: GPL-3.0-only
// Local preferences. Only public addresses and watch labels belong in these books.
export const KEEPER_VAULT_STORAGE = 'doodletick-vault-v1';
const LEGACY_REWARD_PREFIX = 'doodleverse.miner.reward.v1.';
const BOOK_PREFIX = 'doodleverse.account.dvc-addresses.v1.';
const OTHER_PREFIX = 'doodleverse.account.other-addresses.v1.';
const NETWORKS = new Set(['main', 'test', 'regtest']);
const VAULT_SALT = /^[A-Za-z0-9_-]{22}$/;
const DVC_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const WATCH_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._()+/-]{0,31}$/;
const WATCH_BASE58 = /^[1-9A-HJ-NP-Za-km-z]{26,44}$/;
const WATCH_HEX = /^0x[0-9a-f]{40}$/i;
const WATCH_BECH32 = /^[a-z][a-z0-9]{0,29}1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{7,120}$/;
const SECRET_PREFIX = /^(?:nsec|ncryptsec|seed|priv(?:ate)?|sk)1/i;
const SECRET_HEX = /^(?:0x)?[0-9a-f]{64}$/i;
const SECRET_BASE58 = /^[1-9A-HJ-NP-Za-km-z]{51,52}$/;
const MAX_ENTRIES = 64;

function browserStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}
const validScope = scope => typeof scope === 'string' && VAULT_SALT.test(scope);
const validDvcAddress = address => typeof address === 'string' && DVC_ADDRESS.test(address);
const emptyBook = () => ({ addresses: [], rewardAddress: null });

export function localKeeperScope(storage = browserStorage()) {
  try {
    const raw = storage?.getItem(KEEPER_VAULT_STORAGE);
    if (!raw || raw.length > 4500000) return null;
    // Keeper's public KDF salt is stable for each saved vault. The creator
    // identity and the rest of the ciphertext are never opened by this module.
    const { format, salt } = JSON.parse(raw);
    return format === KEEPER_VAULT_STORAGE && validScope(salt) ? salt : null;
  } catch { return null; }
}

export function dvcAddressBookKey(scope, network) {
  return validScope(scope) && NETWORKS.has(network) ? `${BOOK_PREFIX}${network}.${scope}` : null;
}
export function otherAddressBookKey(scope) {
  return validScope(scope) ? OTHER_PREFIX + scope : null;
}

function readBook(scope, network, key, storage) {
  const raw = storage?.getItem(key);
  if (raw == null) {
    const legacy = storage?.getItem(`${LEGACY_REWARD_PREFIX}${network}.${scope}`);
    // Use the old value until the first edit writes the complete address book.
    // An explicitly emptied book then takes precedence over the old preference.
    return validDvcAddress(legacy) ? { addresses: [legacy], rewardAddress: legacy } : emptyBook();
  }
  if (raw.length > 4096) throw Error('The saved Doodleverse address book could not be read.');
  const { addresses, rewardAddress } = JSON.parse(raw);
  if (!Array.isArray(addresses) || addresses.length > MAX_ENTRIES || !addresses.every(validDvcAddress) ||
      new Set(addresses).size !== addresses.length || (rewardAddress !== null && !addresses.includes(rewardAddress))) {
    throw Error('The saved Doodleverse address book could not be read.');
  }
  return { addresses, rewardAddress };
}

export function getDvcAddressBook(scope, network, storage = browserStorage()) {
  const key = dvcAddressBookKey(scope, network);
  if (!key) return emptyBook();
  try { return readBook(scope, network, key, storage); } catch { return emptyBook(); }
}

function write(storage, key, value) {
  try { storage.setItem(key, JSON.stringify(value)); }
  catch { throw Error('Browser storage could not save these addresses.'); }
  return value;
}

function editDvcBook(scope, network, address, storage, edit) {
  const key = dvcAddressBookKey(scope, network);
  if (!key) throw Error('Choose a Doodleverse network and open a local Keeper vault to save addresses.');
  const cleaned = typeof address === 'string' ? address.trim() : '';
  if (!validDvcAddress(cleaned)) throw Error('Enter a public Doodleverse receiving address.');
  let book;
  try { book = readBook(scope, network, key, storage); }
  catch { throw Error('The saved Doodleverse address book could not be read.'); }
  // Save the preferred address and its tracked entry together.
  return write(storage, key, edit(book, cleaned));
}

function withTrackedAddress(book, address) {
  if (book.addresses.includes(address)) return book.addresses;
  if (book.addresses.length >= MAX_ENTRIES) throw Error('This network already has 64 tracked addresses. Remove one before adding another.');
  return [...book.addresses, address];
}

// Callers confirm checksum and network with the native node before tracking.
// This format check also retains legacy P2SH reward addresses.
export function trackDvcAddress(scope, network, address, storage = browserStorage()) {
  return editDvcBook(scope, network, address, storage, (book, value) =>
    ({ addresses: withTrackedAddress(book, value), rewardAddress: book.rewardAddress }));
}
export function saveDvcRewardAddress(scope, network, address, storage = browserStorage()) {
  return editDvcBook(scope, network, address, storage, (book, value) =>
    ({ addresses: withTrackedAddress(book, value), rewardAddress: value }));
}
export function removeDvcAddress(scope, network, address, storage = browserStorage()) {
  return editDvcBook(scope, network, address, storage, (book, value) => ({
    addresses: book.addresses.filter(item => item !== value),
    rewardAddress: book.rewardAddress === value ? null : book.rewardAddress,
  }));
}

function watchAddress(value) {
  const network = typeof value?.network === 'string' ? value.network.trim().replace(/ {2,}/g, ' ') : '';
  const address = typeof value?.address === 'string' ? value.address.trim() : '';
  if (!WATCH_LABEL.test(network)) throw Error('Enter a short network label using letters, numbers, spaces, or common punctuation.');
  const folded = address.toLowerCase();
  const bech32Style = WATCH_BECH32.test(folded) && (address === folded || address === address.toUpperCase());
  if (address.length > 128 || SECRET_PREFIX.test(address) || SECRET_HEX.test(address) || SECRET_BASE58.test(address) ||
      !(WATCH_HEX.test(address) || WATCH_BASE58.test(address) || bech32Style)) {
    throw Error('Enter a supported public address. Keep private keys and recovery phrases offline.');
  }
  return { network, address };
}
function watchKey({ network, address }) {
  return `${network.toLowerCase()} ${WATCH_HEX.test(address) ? address.toLowerCase() : address}`;
}
function readOther(key, storage) {
  const raw = storage?.getItem(key);
  if (raw == null) return [];
  if (raw.length > 16384) throw Error('The watch list could not be read.');
  const items = JSON.parse(raw);
  if (!Array.isArray(items) || items.length > MAX_ENTRIES) throw Error('The watch list could not be read.');
  const values = items.map(watchAddress);
  if (new Set(values.map(watchKey)).size !== values.length) throw Error('The watch list could not be read.');
  return values;
}
export function getOtherAddresses(scope, storage = browserStorage()) {
  const key = otherAddressBookKey(scope);
  if (!key) return [];
  try { return readOther(key, storage); } catch { return []; }
}
function editOther(scope, value, storage, edit) {
  const key = otherAddressBookKey(scope);
  if (!key) throw Error('Open a local Keeper vault to save watch-only addresses.');
  const entry = watchAddress(value);
  let items;
  try { items = readOther(key, storage); } catch { throw Error('The saved watch list could not be read.'); }
  return write(storage, key, edit(items, entry));
}
export function addOtherAddress(scope, value, storage = browserStorage()) {
  return editOther(scope, value, storage, (items, entry) => {
    if (items.some(item => watchKey(item) === watchKey(entry))) return items;
    if (items.length >= MAX_ENTRIES) throw Error('This watch list already has 64 addresses. Remove one before adding another.');
    return [...items, entry];
  });
}
export function removeOtherAddress(scope, value, storage = browserStorage()) {
  return editOther(scope, value, storage, (items, entry) => items.filter(item => watchKey(item) !== watchKey(entry)));
}

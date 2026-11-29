// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyIdentity, privateKeyToWif } from '../public/scrypt-wallet-core.mjs';
import {
  KEEPER_VAULT_STORAGE, localKeeperScope, dvcAddressBookKey, otherAddressBookKey,
  getDvcAddressBook, trackDvcAddress, removeDvcAddress, saveDvcRewardAddress,
  getOtherAddresses, addOtherAddress, removeOtherAddress,
} from '../public/dvc-account-addresses.mjs';

const FIRST = 'A'.repeat(22), SECOND = 'A'.repeat(21) + 'Q';
const key = scalar => Uint8Array.of(...Array(31).fill(0), scalar);
const address = (scalar, network = 'regtest') => privateKeyIdentity(key(scalar), network).address;
const first = address(1), second = address(2);
const legacy = (scope, network) => `doodleverse.miner.reward.v1.${network}.${scope}`;
function fixture(initial = []) {
  const map = new Map(initial), writes = [];
  const storage = {
    getItem: entry => map.get(entry) ?? null,
    setItem(entry, value) { map.set(entry, value); writes.push(entry); },
  };
  return { storage, writes, map };
}

test('a vault supplies a stable local scope and inaccessible or malformed storage stays unscoped', () => {
  const { storage } = fixture();
  assert.equal(localKeeperScope(storage), null);
  storage.setItem(KEEPER_VAULT_STORAGE, JSON.stringify({ format: KEEPER_VAULT_STORAGE, salt: FIRST, ciphertext: 'sealed' }));
  assert.equal(localKeeperScope(storage), FIRST);
  storage.setItem(KEEPER_VAULT_STORAGE, JSON.stringify({ format: KEEPER_VAULT_STORAGE, salt: FIRST, ciphertext: 'edited' }));
  assert.equal(localKeeperScope(storage), FIRST);
  storage.setItem(KEEPER_VAULT_STORAGE, '{invalid');
  assert.equal(localKeeperScope(storage), null);
  assert.equal(localKeeperScope({ getItem() { throw Error('disabled'); } }), null);
  assert.throws(() => trackDvcAddress(null, 'regtest', first, storage), /local Keeper vault/);
  assert.throws(() => trackDvcAddress(FIRST, 'ethereum', first, storage), /Doodleverse network/);
});

test('repeated reward saves retain earlier addresses and removals do not restore a legacy preference', () => {
  const mainAddress = address(1, 'main');
  const { storage, writes } = fixture([[legacy(FIRST, 'regtest'), first], [legacy(FIRST, 'main'), mainAddress]]);
  assert.deepEqual(getDvcAddressBook(FIRST, 'regtest', storage), { addresses: [first], rewardAddress: first });
  assert.deepEqual(getDvcAddressBook(FIRST, 'main', storage), { addresses: [mainAddress], rewardAddress: mainAddress });
  assert.deepEqual(getDvcAddressBook(SECOND, 'regtest', storage), { addresses: [], rewardAddress: null });
  const bookKey = dvcAddressBookKey(FIRST, 'regtest');
  assert.deepEqual(saveDvcRewardAddress(FIRST, 'regtest', ` ${second} `, storage), { addresses: [first, second], rewardAddress: second });
  assert.deepEqual(writes, [bookKey]);
  assert.deepEqual(trackDvcAddress(FIRST, 'regtest', second, storage), { addresses: [first, second], rewardAddress: second });
  assert.deepEqual(removeDvcAddress(FIRST, 'regtest', second, storage), { addresses: [first], rewardAddress: null });
  assert.deepEqual(removeDvcAddress(FIRST, 'regtest', first, storage), { addresses: [], rewardAddress: null });
  assert.deepEqual(getDvcAddressBook(FIRST, 'regtest', storage), { addresses: [], rewardAddress: null });
  assert.equal(storage.getItem(legacy(FIRST, 'regtest')), first);
});

test('the 64-address limit and malformed saved books leave previous data intact', () => {
  const { storage, map } = fixture();
  for (let scalar = 1; scalar <= 64; scalar++) trackDvcAddress(FIRST, 'regtest', address(scalar), storage);
  const bookKey = dvcAddressBookKey(FIRST, 'regtest'), full = map.get(bookKey);
  assert.throws(() => saveDvcRewardAddress(FIRST, 'regtest', address(65), storage), /64 tracked/);
  assert.equal(map.get(bookKey), full);
  assert.equal(saveDvcRewardAddress(FIRST, 'regtest', first, storage).rewardAddress, first);
  storage.setItem(bookKey, '{broken');
  assert.deepEqual(getDvcAddressBook(FIRST, 'regtest', storage), { addresses: [], rewardAddress: null });
  assert.throws(() => trackDvcAddress(FIRST, 'regtest', second, storage), /could not be read/);
  assert.equal(map.get(bookKey), '{broken');
});

test('watch entries are scoped, bounded public-address labels and can be removed idempotently', () => {
  const { storage } = fixture();
  const ethereum = '0x' + 'aB'.repeat(20), solana = '9'.repeat(44), segwit = 'bc1q' + 'w'.repeat(38);
  const label = { network: 'Ethereum (L1)', address: ethereum };
  assert.deepEqual(addOtherAddress(FIRST, { network: ' Ethereum  (L1) ', address: ` ${ethereum} ` }, storage), [label]);
  assert.deepEqual(addOtherAddress(FIRST, { network: 'ethereum (l1)', address: ethereum.toLowerCase() }, storage), [label]);
  addOtherAddress(FIRST, { network: 'Solana', address: solana }, storage);
  addOtherAddress(FIRST, { network: 'Bitcoin', address: segwit }, storage);
  assert.deepEqual(getOtherAddresses(SECOND, storage), []);
  assert.equal(getOtherAddresses(FIRST, storage).length, 3);
  const invalid = [privateKeyToWif(key(3), 'main'), 'ab'.repeat(32), '0x' + 'bc'.repeat(32), 'nsec1' + 'q'.repeat(58), 'word word word word', 'https://wallet.example'];
  for (const value of invalid) assert.throws(() => addOtherAddress(FIRST, { network: 'Watch', address: value }, storage), /public address/);
  for (const network of ['', '<script>', 'network\nother', 'x'.repeat(33)]) {
    assert.throws(() => addOtherAddress(FIRST, { network, address: ethereum }, storage), /network label/);
  }
  assert.equal(getOtherAddresses(FIRST, storage).length, 3);
  assert.equal(removeOtherAddress(FIRST, { network: 'ethereum (l1)', address: ethereum.toLowerCase() }, storage).length, 2);
  assert.equal(removeOtherAddress(FIRST, label, storage).length, 2);
  assert.deepEqual(JSON.parse(storage.getItem(otherAddressBookKey(FIRST))), [{ network: 'Solana', address: solana }, { network: 'Bitcoin', address: segwit }]);
  assert.deepEqual(getDvcAddressBook(FIRST, 'main', storage), { addresses: [], rewardAddress: null });
});

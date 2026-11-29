// SPDX-License-Identifier: GPL-3.0-only
import { WALLET_NETWORKS, generatePrivateKey, encryptWallet, decryptWallet, validateEncryptedWallet,
  validateWalletBalance, createTransactionPlan, signTransactionPlan, verifyPlanStillSpendable, formatAtoms,
  createFounderRecipientRecord, verifyFounderRecipientRecord } from './scrypt-wallet-core.mjs';
const $ = id => document.getElementById(id), founderMode = location.hash === '#founder';
const PREFIX = 'doodleverse.native-wallet.v1.', LOCK_MS = 5 * 60 * 1000;
const ARCHIVE_PREFIX = 'doodleverse.native-wallet-book.v1.';
let network = founderMode ? 'main' : 'regtest', record = null, secret = null, node = null, plan = null, networkChosen = founderMode;
let busy = false, generation = 0, idleTimer = null, request = null, backupDownloaded = false, pendingBroadcast = null;
let activeRaw = null, restoreCandidate = null;
$('wallet-network').value = network;
$('founder-intro').hidden = !founderMode;
if (founderMode) $('wallet-network').disabled = true;
function say(id, message) { $(id).textContent = message; }
function matchingNode() { return !!node?.connected && node.network === network && node.genesis === WALLET_NETWORKS[network].genesis; }
function spendEnabled() { return matchingNode() && (network !== 'main' || node.mainnetEnabled === true); }
function clearPasswords() { for (const id of ['new-password', 'repeat-password', 'unlock-password']) $(id).value = ''; }
function clearPlan() { plan = null; $('payment-review').hidden = true; }
function controls() {
  $('create-section').hidden = !!restoreCandidate || (founderMode && !!record);
  $('unlock-wallet-form').hidden = !restoreCandidate && (!record || !!secret);
  $('cancel-restore-wallet').hidden = !restoreCandidate;
  say('unlock-password-label', restoreCandidate ? 'Backup password' : 'Wallet password');
  say('unlock-wallet', restoreCandidate ? 'Restore and unlock wallet' : 'Unlock wallet');
  $('receive-section').hidden = !record; $('send-section').hidden = !record || founderMode;
  $('founder-section').hidden = !record || network !== 'main' || !founderMode;
  for (const id of ['new-password','repeat-password','create-wallet','unlock-password','unlock-wallet','restore-wallet','copy-address','backup-wallet','send-address','send-amount']) $(id).disabled = busy;
  $('cancel-restore-wallet').disabled = busy;
  $('wallet-network').disabled = busy || founderMode;
  $('wallet-source').disabled = busy;
  $('lock-wallet').disabled = !secret && !busy && !restoreCandidate;
  $('refresh-balance').disabled = busy || !record || !spendEnabled();
  $('review-payment').disabled = busy || !secret || !spendEnabled();
  $('send-payment').disabled = busy || !secret || !plan || !spendEnabled();
  $('cancel-payment').disabled = busy;
  $('export-founder').disabled = busy || !secret || !backupDownloaded || !$('backup-confirmed').checked;
  $('receiving-address').value = record?.address || '';
  $('send-from').value = record?.address || '';
  if (record) {
    $('mine-link').href = './scrypt.html#address=' + encodeURIComponent(record.address);
    $('mine-link').setAttribute('aria-disabled', matchingNode() ? 'false' : 'true');
  }
}
function activity() { clearTimeout(idleTimer); if (secret) idleTimer = setTimeout(() => lock('Wallet locked after five minutes without activity.'), LOCK_MS); }
function lock(message = 'Wallet locked. Your encrypted backup and receiving address are preserved.') {
  if (pendingBroadcast) say('payment-status','Wallet locked. A payment was submitted and its result may be pending. Keep the transaction ID and refresh before retrying.');
  generation++; request?.abort(); request = null; busy = false; secret?.fill(0); secret = null;
  restoreCandidate = null;
  clearTimeout(idleTimer); idleTimer = null; clearPasswords(); clearPlan();
  say('wallet-status', message); controls();
}
function storageKey() { return PREFIX + network; }
function archivePrefix() { return ARCHIVE_PREFIX + network + '.'; }
function paymentKey(address) { return storageKey() + '.last-payment.' + address; }
function storedWallets() {
  const wallets = new Map(), prefix = archivePrefix();
  for (let index = 0; index < localStorage.length; index++) {
    const name = localStorage.key(index);
    if (!name?.startsWith(prefix)) continue;
    try {
      const wallet = validateEncryptedWallet(localStorage.getItem(name), network);
      if (name === prefix + wallet.address) wallets.set(wallet.address, wallet);
    } catch { /* Leave unreadable encrypted data in storage for recovery. */ }
  }
  if (record) wallets.set(record.address, record);
  return wallets;
}
function showWallets() {
  const list = $('wallet-source'), addresses = [...storedWallets().keys()].sort();
  const placeholder = document.createElement('option');
  placeholder.value = ''; placeholder.disabled = true; placeholder.textContent = 'Choose a saved wallet';
  list.replaceChildren(placeholder);
  for (const address of addresses) {
    const option = document.createElement('option'); option.value = address; option.textContent = address; list.append(option);
  }
  list.value = record?.address || '';
  $('wallet-source-section').hidden = !addresses.length;
}
function resetWalletView() {
  backupDownloaded = false; $('backup-confirmed').checked = false;
  $('send-address').value = ''; $('send-amount').value = '';
  $('create-section').open = !record;
  say('confirmed-balance', '—'); say('immature-balance', '—'); say('balance-status', 'Balance has not been checked.');
  say('payment-status', 'No payment submitted in this session.'); say('last-transaction', '');
  say('founder-status', 'No founder message signed.');
  try {
    const last = record && JSON.parse(localStorage.getItem(paymentKey(record.address)) || localStorage.getItem(storageKey() + '.last-payment') || 'null');
    if (last && /^[0-9a-f]{64}$/.test(last.txid || '') && last.address === record.address) say('last-transaction', 'Last submitted transaction: ' + last.txid + '. Refresh your balance before making another payment.');
  } catch { /* A damaged receipt does not prevent unlocking. */ }
  controls();
}
function load() {
  lock(); record = null; activeRaw = null;
  try {
    activeRaw = localStorage.getItem(storageKey());
    if (activeRaw !== null) record = validateEncryptedWallet(activeRaw, network);
    showWallets();
    say('wallet-status', record ? 'Encrypted wallet found. Unlock to send coins or sign a founder message.' : 'Select a saved wallet, create one, or restore an encrypted backup.');
  } catch {
    $('wallet-source-section').hidden = true;
    say('wallet-status', 'The saved wallet could not be opened. Its encrypted data is unchanged. Restore a valid backup in another browser if needed.');
  }
  resetWalletView();
}
function assertStoredWallet() {
  if (localStorage.getItem(storageKey()) !== activeRaw) throw Error('The selected wallet changed in another tab. Reopen it before continuing.');
}
function persist(value) {
  const checked = validateEncryptedWallet(value, network), serialized = JSON.stringify(checked);
  assertStoredWallet();
  // Archive the previous encrypted envelope before moving the active key used by the miner.
  if (activeRaw !== null && !record) throw Error('The saved wallet is unreadable. Keep its encrypted data and restore in another browser.');
  if (record && record.address !== checked.address) localStorage.setItem(archivePrefix() + record.address, activeRaw);
  localStorage.setItem(archivePrefix() + checked.address, serialized);
  localStorage.setItem(storageKey(), serialized);
  if (localStorage.getItem(storageKey()) !== serialized) throw Error('The browser did not save the encrypted wallet.');
  activeRaw = serialized; record = checked;
  showWallets(); resetWalletView();
}
async function api(path, body, signal) {
  const response = await fetch('./scrypt/' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type':'application/json','X-Keeper-Request':'1' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), cache:'no-store', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(15000) });
  if (!response.body) throw Error('The node returned an empty reply.');
  const reader = response.body.getReader(), parts = []; let length = 0;
  try { for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > 5242880) throw Error('The node reply exceeded the wallet limit.'); parts.push(part.value); } }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const bytes = new Uint8Array(length); let at = 0; for (const part of parts) { bytes.set(part,at); at += part.length; }
  const text = new TextDecoder().decode(bytes);
  let result; try { result = JSON.parse(text); } catch { throw Error('The node returned an unreadable reply.'); }
  if (!response.ok) throw Error(typeof result.error === 'string' ? result.error : 'The node could not complete that request.'); return result;
}
async function refreshNode() {
  try {
    node = await api('status');
    if (!node?.connected || !Object.hasOwn(WALLET_NETWORKS,node.network) || node.genesis !== WALLET_NETWORKS[node.network].genesis) { node = null; say('node-status','No matching Doodleverse node is connected. Wallet creation, backup and founder setup still work.'); }
    else {
      if (!networkChosen && !record && !secret && !busy && !$('new-password').value && !$('repeat-password').value) { networkChosen = true; network = node.network; $('wallet-network').value = network; load(); }
      say('node-status', `${node.network} network · block ${node.height} · ${network === node.network ? (spendEnabled() ? 'Ready for wallet requests.' : 'Main network spending is not enabled.') : 'Choose the matching network to mine or spend.'}`);
    }
  } catch { node = null; say('node-status','Node connection unavailable. Encrypted wallet setup and backups remain local.'); }
  controls();
}
async function balance(signal) {
  if (!record || !spendEnabled()) throw Error('Connect a matching enabled Doodleverse node to check or spend coins.');
  assertStoredWallet();
  const address = record.address, walletNetwork = network;
  return validateWalletBalance(await api('wallet/balance', { address }, signal), address, walletNetwork);
}
function displayBalance(value) { say('confirmed-balance',formatAtoms(value.confirmedAtoms) + ' DVC'); say('immature-balance',formatAtoms(value.immatureAtoms) + ' DVC'); say('balance-status',`${network} network · checked at block ${value.height}. Pending or immature coins cannot be spent.`); }
async function operation(action, statusId = 'wallet-status') {
  if (busy) return; const ownGeneration = ++generation, controller = new AbortController(); request = controller; busy = true; controls();
  try { await action(() => generation === ownGeneration && !controller.signal.aborted, controller.signal); }
  catch (error) { if (generation === ownGeneration) say(statusId, error.message || 'The wallet operation could not complete.'); }
  finally { if (generation === ownGeneration) { busy = false; request = null; controls(); activity(); } }
}
$('create-wallet-form').addEventListener('submit', event => {
  event.preventDefault(); if (busy || restoreCandidate || (founderMode && record)) return;
  const password = $('new-password').value, repeat = $('repeat-password').value; clearPasswords();
  if (password !== repeat) { say('wallet-status','The two passwords do not match.'); return; }
  operation(async current => {
    say('wallet-status','Creating and encrypting your native wallet…'); const key = generatePrivateKey();
    try {
      const saved = await encryptWallet(key,network,password);
      if (!current()) return;
      secret?.fill(0); secret = null; clearPlan();
      persist(saved); secret = key.slice(); say('wallet-status','Wallet created and unlocked. Download its encrypted backup.');
    }
    finally { key.fill(0); }
  });
});
$('unlock-wallet-form').addEventListener('submit', event => {
  event.preventDefault();
  const candidate = restoreCandidate || record;
  if (!candidate || secret || busy) return;
  const password = $('unlock-password').value; clearPasswords();
  operation(async current => {
    assertStoredWallet(); say('wallet-status','Unlocking locally…');
    const key = await decryptWallet(candidate,password,network);
    try {
      if (!current()) return;
      assertStoredWallet();
      if (restoreCandidate) { persist(candidate); restoreCandidate = null; }
      secret = key;
      say('wallet-status','Wallet unlocked in this page. It will lock when hidden or after five idle minutes.');
    } finally { if (secret !== key) key.fill(0); }
  });
});
$('lock-wallet').addEventListener('click', () => lock());
$('wallet-network').addEventListener('change', () => { if (busy || founderMode) { $('wallet-network').value = network; return; } if (!Object.hasOwn(WALLET_NETWORKS,$('wallet-network').value)) return; networkChosen = true; network = $('wallet-network').value; load(); refreshNode(); });
$('wallet-source').addEventListener('change', () => {
  const selected = $('wallet-source').value;
  $('wallet-source').value = record?.address || '';
  if (busy || !selected || selected === record?.address) return;
  operation(async () => {
    const wallet = storedWallets().get(selected);
    if (!wallet) throw Error('This saved wallet is no longer available.');
    secret?.fill(0); secret = null; restoreCandidate = null; clearPasswords(); clearPlan();
    persist(wallet);
    say('wallet-status','Wallet selected. Unlock this wallet to sign.');
  });
});
$('restore-wallet').addEventListener('change', () => {
  const file = $('restore-wallet').files?.[0]; $('restore-wallet').value = ''; if (!file || busy) return;
  lock('Checking encrypted wallet backup…');
  operation(async current => {
    if (file.size > 4096) throw Error('Choose an encrypted native DVC wallet backup smaller than 4 KB.');
    const value = validateEncryptedWallet(await file.text(),network);
    if (!current()) return;
    restoreCandidate = value;
    say('wallet-status', `Enter the backup password to restore ${value.address}.`);
  });
});
$('cancel-restore-wallet').addEventListener('click', () => { if (!busy) lock('Restore cancelled. Unlock a saved wallet when ready.'); });
function download(value, filename) { const blob = new Blob([JSON.stringify(value,null,2) + '\n'], { type:'application/json' }), url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url),1000); }
$('backup-wallet').addEventListener('click', () => { if (!record || busy) return; download(record,`Doodleverse-${network}-${record.address}-encrypted-wallet.json`); backupDownloaded = true; say('wallet-status','Encrypted backup download requested. Keep the file and its password safe.'); controls(); });
$('copy-address').addEventListener('click', async () => { if (!record || busy) return; try { await navigator.clipboard.writeText(record.address); say('wallet-status','Receiving address copied.'); } catch { say('wallet-status','Select and copy the receiving address shown above.'); } });
$('mine-link').addEventListener('click', event => { if (!record || !matchingNode()) { event.preventDefault(); say('wallet-status','Connect a matching Doodleverse node before opening the miner.'); } });
$('refresh-balance').addEventListener('click', () => operation(async (current,signal) => { const value = await balance(signal); if (current()) displayBalance(value); },'balance-status'));
for (const id of ['send-address','send-amount']) $(id).addEventListener('input', () => { clearPlan(); controls(); });
$('send-form').addEventListener('submit', event => {
  event.preventDefault(); if (busy || !secret || !spendEnabled()) return;
  const recipient = $('send-address').value.trim(), amount = $('send-amount').value.trim(); clearPlan();
  operation(async (current,signal) => {
    const value = await balance(signal); if (!current()) return; displayBalance(value);
    plan = createTransactionPlan({ network,address:record.address,recipient,amount,balance:value });
    say('review-network',network); say('review-sender',plan.address); say('review-recipient',plan.recipient); say('review-amount',formatAtoms(plan.amountAtoms) + ' DVC'); say('review-fee',formatAtoms(plan.feeAtoms) + ' DVC'); say('review-total',formatAtoms(plan.totalDebitAtoms) + ' DVC'); say('review-change',formatAtoms(plan.changeAtoms) + ' DVC');
    $('payment-review').hidden = false; say('payment-status','Review the sender, recipient, amount and fee before signing.');
  },'payment-status');
});
$('cancel-payment').addEventListener('click', () => { if (!busy) { clearPlan(); controls(); say('payment-status','Payment review cancelled. Nothing was sent.'); } });
$('send-payment').addEventListener('click', () => {
  if (busy || !secret || !plan || !spendEnabled()) return; const reviewed = plan;
  operation(async (current,signal) => {
    const currentBalance = await balance(signal); if (!current() || plan !== reviewed) return;
    assertStoredWallet(); verifyPlanStillSpendable(reviewed,currentBalance);
    const payment = signTransactionPlan(reviewed,secret); clearPlan();
    localStorage.setItem(paymentKey(reviewed.address),JSON.stringify({ address:reviewed.address,txid:payment.expectedTxid }));
    say('last-transaction','Transaction: ' + payment.expectedTxid); say('payment-status','Submitting the reviewed signed payment…');
    let submitted; const ownBroadcast = { txid:payment.expectedTxid }; pendingBroadcast = ownBroadcast;
    try { submitted = await api('wallet/broadcast',{ rawTransaction:payment.rawTransaction,expectedTxid:payment.expectedTxid },signal); }
    catch { if (current()) say('payment-status','Submission result is unknown. Keep the transaction ID and refresh your balance before retrying. No automatic retry was made.'); return; }
    finally { if (pendingBroadcast === ownBroadcast) pendingBroadcast = null; }
    if (!current()) return;
    if (submitted.accepted !== true || submitted.txid !== payment.expectedTxid || submitted.network !== network) throw Error('The node did not confirm the reviewed transaction. Check its ID before retrying.');
    say('payment-status','Payment accepted by the node. It is pending until included in a block.');
    try { const updated = await balance(signal); if (current()) displayBalance(updated); } catch {}
  },'payment-status');
});
$('backup-confirmed').addEventListener('change',controls);
$('export-founder').addEventListener('click', () => {
  if (busy || !secret || network !== 'main' || !founderMode || !backupDownloaded || !$('backup-confirmed').checked) return;
  try { assertStoredWallet(); const enrollment = createFounderRecipientRecord(secret); verifyFounderRecipientRecord(enrollment); download(enrollment,`Doodleverse-founder-recipient-${record.address}.json`); say('founder-status','Public recipient record signed and download requested. It approves this address for the disclosed allocation; no payment was sent.'); activity(); }
  catch (error) { say('founder-status',error.message); }
});
for (const type of ['pointerdown','keydown']) document.addEventListener(type,activity,{ passive:true });
document.addEventListener('visibilitychange', () => { if (document.hidden) lock('Wallet locked because this page was hidden.'); });
window.addEventListener('pagehide', () => lock());
window.addEventListener('storage', event => {
  if (event.key === null || (event.key === storageKey() && localStorage.getItem(storageKey()) !== activeRaw)) {
    load(); say('wallet-status','Wallet storage changed in another tab. Reopen it before signing.');
  } else if (event.key?.startsWith(archivePrefix())) showWallets();
});
load(); refreshNode();

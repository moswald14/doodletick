// SPDX-License-Identifier: GPL-3.0-only
import { mineScryptGpu } from './dvc-scrypt-miner.mjs';
const $ = id => document.getElementById(id);
let connected = false, controller = null, checkingNode = false, checkingAddress = false, count = 0, nodeStatus = null;
let mempoolTimer = null, mempoolRequest = null, activePage = true;
let rewardVault = null, rewardNetwork = null, rewardRevision = 0, miningReward = false;
const MEMPOOL_POLL_MS = 12000;
const lines = [];
const COMMANDS = new Set(['help', 'status', 'check node', 'check gpu', 'mine', 'stop', 'keep on', 'keep off', 'intensity eco', 'intensity balanced', 'clear']);
const RECEIVING_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const PAPER_KEY = /^[1-9A-HJ-NP-Za-km-z]{51,52}$/;
const NETWORK_NAMES = { main: 'Doodleverse main network', test: 'Doodleverse testnet', regtest: 'local Doodleverse test network' };
const VAULT_STORAGE = 'doodletick-vault-v1', WALLET_PREFIX = 'doodleverse.native-wallet.v1.';
const REWARD_PREFIX = 'doodleverse.miner.reward.v1.';
// Wallet links transfer a public receiving address only. They never start work.
if (typeof location !== 'undefined') {
  const match = location.hash.match(/^#address=([1-9A-HJ-NP-Za-km-z]{26,35})$/);
  if (match) $('address').value = match[1];
}
const coinName = () => nodeStatus?.network === 'main' ? 'DVC' : 'test DVC';
function transactionSummary({ transactionCount, feesAtoms }) {
  if (!Number.isSafeInteger(transactionCount) || transactionCount < 0) return '';
  const transactions = `${transactionCount.toLocaleString()} transaction${transactionCount === 1 ? '' : 's'}`;
  if (!Number.isSafeInteger(feesAtoms) || feesAtoms < 0) return transactions;
  return `${transactions} · ${(feesAtoms / 1e8).toFixed(8)} ${coinName()} in fees`;
}
function showNode() {
  $('node-readiness').hidden = !nodeStatus?.connected || !nodeStatus.syncing || nodeStatus.height === 0 || nodeStatus.network === 'regtest';
  if (!nodeStatus?.connected) return;
  const { network, height, peers } = nodeStatus;
  $('network').textContent = `Doodleverse Core full node · ${network} · block ${height.toLocaleString()} · ${peers.toLocaleString()} peer${peers === 1 ? '' : 's'}`;
  $('network-tag').textContent = nodeStatus.network === 'main' ? 'DVC MAIN NETWORK · BETA' : 'SCRYPT TEST NETWORK';
  $('network-description').textContent = nodeStatus.network === 'main'
    ? 'Your Doodleverse Core node checks transactions and verifies mined blocks. This page uses your GPU to mine DVC.'
    : 'Your Doodleverse Core node checks transactions and verifies mined blocks. This network uses disposable test DVC.';
}
function stored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function vaultProfile() {
  const raw = stored(VAULT_STORAGE);
  if (!raw || raw.length > 4500000) return null;
  try {
    // The saved envelope's public KDF salt is stable across edits of this vault.
    // The creator identity inside the ciphertext is never unlocked here.
    const { format, salt } = JSON.parse(raw);
    if (format === VAULT_STORAGE && typeof salt === 'string' && /^[A-Za-z0-9_-]{22}$/.test(salt)) return salt;
  } catch {}
  return null;
}
function rewardKey() {
  return rewardVault && rewardNetwork ? `${REWARD_PREFIX}${rewardNetwork}.${rewardVault}` : null;
}
function nativeWalletAddress() {
  if (!connected || !rewardNetwork || !nodeStatus.genesis) return null;
  const raw = stored(WALLET_PREFIX + rewardNetwork);
  if (!raw || raw.length > 4096) return null;
  try {
    const { format, version, network, genesis, address } = JSON.parse(raw);
    if (format === 'doodleverse-scrypt-wallet-v1' && version === 1 && network === rewardNetwork &&
        genesis === nodeStatus.genesis && typeof address === 'string' && RECEIVING_ADDRESS.test(address)) return address;
  } catch {}
  return null;
}
function syncRewardContext(network = rewardNetwork) {
  const vault = vaultProfile(), previousNetwork = rewardNetwork;
  if (vault === rewardVault && network === previousNetwork) return false;
  rewardVault = vault;
  rewardNetwork = network;
  rewardRevision++;
  if (miningReward) stop('Keeper vault or network changed. Review the reward address before mining again.');
  const key = rewardKey(), saved = key && stored(key);
  if (previousNetwork || !$('address').value.trim()) $('address').value = RECEIVING_ADDRESS.test(saved || '') ? saved : '';
  showAddressStatus(previousNetwork ? 'Keeper vault or network changed. Review the reward address.' : '');
  controls();
  return true;
}
function log(kind, message) {
  const text = String(message).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 1024);
  lines.push(`${new Date().toLocaleTimeString()} ${kind} ${text}`);
  if (lines.length > 80) lines.shift();
  $('console').textContent = lines.join('\n'); $('console').scrollTop = $('console').scrollHeight;
}
function controls() {
  $('mine').disabled = !!controller || checkingAddress || !connected;
  $('check-address').disabled = !!controller || checkingAddress;
  const key = rewardKey(), address = $('address').value.trim(), wallet = $('use-wallet-address');
  $('save-address').disabled = !!controller || checkingAddress || !connected || !key;
  wallet.hidden = !nativeWalletAddress();
  wallet.disabled = !!controller || checkingAddress;
  if (key) {
    const label = !address ? 'This Keeper vault' : address === stored(key) ? 'Saved for this Keeper vault' : 'Unsaved address';
    $('reward-profile').textContent = `${label} · ${NETWORK_NAMES[rewardNetwork]}`;
  } else {
    $('reward-profile').textContent = rewardVault ? 'Connect a node to choose a network.' : 'For this visit. A local Keeper vault is needed to save an address.';
  }
  $('stop').disabled = !controller;
  for (const id of ['address', 'intensity', 'check-gpu', 'refresh']) $(id).disabled = !!controller;
  $('refresh').disabled = !!controller || checkingNode;
  document.body.classList.toggle('mining', !!controller);
}
async function api(path, body, signal) {
  const response = await fetch('./scrypt/' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error || 'Node connection failed.'), { status: response.status });
  return result;
}
function pauseMempool() {
  clearTimeout(mempoolTimer);
  mempoolTimer = null;
  mempoolRequest?.abort();
  mempoolRequest = null;
}
async function refreshMempool() {
  pauseMempool();
  if (!activePage || document.hidden || checkingNode) return;
  const status = $('mempool-status');
  if (!connected) {
    status.textContent = 'Connect your node to see pending transactions.';
    return;
  }
  const current = new AbortController();
  mempoolRequest = current;
  let summary = 'Mempool unavailable.';
  try {
    const { network, transactionCount, virtualBytes } = await api('mempool', undefined, current.signal);
    if (network === nodeStatus?.network && Number.isSafeInteger(transactionCount) && transactionCount >= 0 &&
        Number.isSafeInteger(virtualBytes) && virtualBytes >= 0) {
      summary = transactionCount === 0 ? 'No pending transactions.' :
        `${transactionCount.toLocaleString()} pending transaction${transactionCount === 1 ? '' : 's'} · ${virtualBytes.toLocaleString()} virtual bytes`;
    }
  } catch {
    // Mempool reads have no effect on the node connection or mining progress.
  }
  if (mempoolRequest !== current) return;
  mempoolRequest = null;
  if (status.textContent !== summary) status.textContent = summary;
  mempoolTimer = setTimeout(refreshMempool, MEMPOOL_POLL_MS);
}
async function refresh() {
  if (controller || checkingNode) return;
  checkingNode = true; controls();
  pauseMempool();
  try {
    const status = await api('status'); connected = status.connected && Object.hasOwn(NETWORK_NAMES, status.network); nodeStatus = status;
    syncRewardContext(connected ? status.network : rewardNetwork);
    showNode();
    if (!connected) $('network').textContent = status.message;
    log('GODDIT', connected ? 'Pinned Doodleverse node connected.' : status.message);
  } catch (error) {
    connected = false; nodeStatus = null; showNode();
    $('network').textContent = error.message; log('ERROR', error.message);
  }
  checkingNode = false; controls();
  void refreshMempool();
}
function showAddressStatus(message, invalid = false) {
  $('address-status').textContent = message;
  $('address').setAttribute('aria-invalid', String(invalid));
}
function readAddress() {
  const input = $('address');
  const address = input.value.trim();
  if (PAPER_KEY.test(address)) {
    input.value = '';
    controls();
    showAddressStatus('That looks like a private key. Paste the public receiving address.', true);
    return;
  }
  if (!RECEIVING_ADDRESS.test(address)) {
    showAddressStatus('Enter a Doodleverse receiving address to continue.', true);
    return;
  }
  return address;
}
async function checkAddress(save = false) {
  if (controller || checkingAddress) return;
  if (syncRewardContext()) return;
  const key = rewardKey();
  if (save && (!connected || !key)) return;
  const address = readAddress();
  if (!address) return;
  const revision = rewardRevision;
  checkingAddress = true; controls();
  showAddressStatus('Checking receiving address…');
  try {
    const { network } = await api('check-address', { address });
    if (syncRewardContext() || rewardRevision !== revision || $('address').value.trim() !== address) return;
    if (!Object.hasOwn(NETWORK_NAMES, network) || (rewardNetwork && network !== rewardNetwork)) throw Error('The node network changed. Check the node and review the reward address.');
    if (save) {
      try {
        localStorage.setItem(key, address);
        if (stored(key) !== address) throw Error();
      } catch { throw Error('Browser storage could not save this address. You can still use it for this visit.'); }
    }
    showAddressStatus(save ? 'Reward address saved for this Keeper vault and network.' : `Receiving address verified for the ${NETWORK_NAMES[network]}.`);
  } catch (error) {
    if (!syncRewardContext() && rewardRevision === revision && $('address').value.trim() === address) showAddressStatus(error.message, error.status === 400);
  } finally {
    checkingAddress = false; controls();
  }
}
function stop(reason = 'Stopped by you.') { controller?.abort(); $('mining-status').textContent = reason; log('GITTIT', reason); }
function rewardEdited() {
  rewardRevision++;
  if (miningReward) stop('Reward address changed. Review it before mining again.');
  showAddressStatus('');
  controls();
}
function setKeepMining(enabled) {
  $('keep-mining').checked = enabled;
  if (controller && !enabled) stop('Keep mining turned off.');
  else log('GODDIT', enabled ? (controller ? 'Keep mining is on for this session.' : 'Keep mining is on. Press MINE NOW or run mine to start.') : 'Keep mining is off.');
}
$('stop').addEventListener('click', () => stop());
$('refresh').addEventListener('click', refresh);
$('check-address').addEventListener('click', () => checkAddress());
$('save-address').addEventListener('click', () => checkAddress(true));
$('use-wallet-address').addEventListener('click', () => {
  if (controller || checkingAddress || syncRewardContext()) return;
  const address = nativeWalletAddress();
  if (address) {
    $('address').value = address;
    rewardEdited();
    void checkAddress();
  }
});
$('address').addEventListener('input', rewardEdited);
window.addEventListener('storage', event => {
  if (event.key === null || event.key === VAULT_STORAGE) syncRewardContext();
  if (event.key === null || event.key === WALLET_PREFIX + rewardNetwork || event.key === rewardKey()) controls();
});
$('keep-mining').addEventListener('change', () => setKeepMining($('keep-mining').checked));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseMempool();
    if (controller) stop('Tab hidden. Press MINE NOW to resume.');
  } else {
    syncRewardContext();
    void refreshMempool();
  }
});
window.addEventListener('pagehide', () => {
  activePage = false;
  pauseMempool();
  controller?.abort();
});
window.addEventListener('pageshow', () => {
  if (activePage) return;
  activePage = true;
  syncRewardContext();
  void refreshMempool();
});
const delay = (signal, ms) => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(new DOMException('Stopped', 'AbortError')); return; }
  const abort = () => { clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  signal.addEventListener('abort', abort, { once: true });
});
async function run(checkOnly) {
  if (controller || document.hidden || (!checkOnly && (checkingAddress || !connected))) return;
  if (!checkOnly && syncRewardContext()) return;
  const address = checkOnly ? null : readAddress(), intensity = $('intensity').value;
  if (!checkOnly && !address) {
    log('ERROR', $('address-status').textContent);
    return;
  }
  const current = new AbortController(); controller = current; miningReward = !checkOnly; controls();
  log('GITTIT', checkOnly ? 'CHECK GPU — disposable self-test; no block submission.' : `MINE NOW — Scrypt, ${intensity}`);
  try {
    do {
      if (!checkOnly && syncRewardContext()) break;
      let job;
      if (checkOnly) job = { header: '00'.repeat(80), target: '7f' + 'ff'.repeat(31) };
      else job = await api('job', { address }, current.signal);
      if (current.signal.aborted || (!checkOnly && syncRewardContext())) break;
      if (!checkOnly && (job.network !== rewardNetwork || job.address !== address)) throw Error('The node changed the network or reward address. Check the node before mining again.');
      const transactions = transactionSummary(job);
      $('mining-status').textContent = checkOnly ? 'Checking Scrypt on your GPU…' :
        `Mining ${coinName()} block ${job.height}…${transactions ? ` Candidate includes ${transactions}.` : ''}`;
      const result = await mineScryptGpu({ header: Uint8Array.from(job.header.match(/../g), byte => parseInt(byte, 16)), target: job.target,
        signal: current.signal, isVisible: () => !document.hidden, intensity, maxSeconds: 60, ...(checkOnly ? { maxCandidates: intensity === 'eco' ? 64 : 128 } : {}),
        onProgress: progress => { $('hashrate').textContent = Math.round(progress.attempts / Math.max(.001, progress.elapsedMs / 1000)).toLocaleString(); } });
      if (current.signal.aborted || (!checkOnly && syncRewardContext())) break;
      if (result.status === 'stopped') { $('mining-status').textContent = 'Mining stopped before the round completed. Press again to retry.'; log('GODDIT', 'GPU round stopped without a submission.'); break; }
      $('hashrate').textContent = Math.round(result.attempts / Math.max(.001, result.elapsedMs / 1000)).toLocaleString();
      if (checkOnly) {
        if (!['found', 'exhausted'].includes(result.status) || result.attempts !== (intensity === 'eco' ? 64 : 128)) throw Error('The GPU check did not finish. No successful check was recorded.');
        $('mining-status').textContent = 'GPU Scrypt self-tests passed. Your GPU can run this miner.'; log('GODDIT', `GPU Scrypt self-tests passed; ${result.attempts} disposable candidates checked.`); break;
      }
      if (!result.attempts) throw Error('The GPU round ended before any mining work was completed.');
      if (result.status === 'found') {
        let accepted;
        // Once a valid block is sent, stopping GPU work cannot revoke its node
        // acceptance. Keep the bounded receipt request alive so Stop never hides
        // an already accepted reward; no further job starts after cancellation.
        try { accepted = await api('submit', { id: job.id, nonce: result.nonce }); }
        catch (error) {
          if (error.status === 409 && $('keep-mining').checked && !current.signal.aborted) {
            log('GODDIT', 'Chain changed before acceptance; getting fresh work.');
            await delay(current.signal, 2500); continue;
          }
          throw error;
        }
        count++; $('accepted').textContent = String(count);
        if (nodeStatus) {
          nodeStatus.height = accepted.height;
          showNode();
        }
        const included = transactionSummary(accepted);
        const receipt = included ? ` Included ${included}.` : '';
        $('mining-status').textContent = `${current.signal.aborted ? 'Mining stopped. Last submitted b' : 'B'}lock ${accepted.height} accepted.${receipt} Reward matures after ${accepted.maturity} confirmations.`;
        log('GODDIT', `Node accepted block ${accepted.hash}; reward ${(accepted.rewardAtoms / 1e8).toFixed(8)} ${coinName()} to ${accepted.address}.${receipt}`);
        void refreshMempool();
      } else { $('mining-status').textContent = 'Round finished without a block.'; log('GODDIT', `Round finished: ${result.attempts} hashes.`); }
      if (!$('keep-mining').checked) break;
      await delay(current.signal, 2500);
    } while (!current.signal.aborted && !document.hidden);
  } catch (error) {
    if (!current.signal.aborted) {
      $('mining-status').textContent = 'Mining stopped. ' + error.message; log('ERROR', error.message);
    }
  } finally { controller = null; miningReward = false; controls(); }
}
$('mining-form').addEventListener('submit', event => { event.preventDefault(); run(false); });
$('check-gpu').addEventListener('click', () => run(true));
function submitCommand() {
  const raw = $('command-input').value; $('command-input').value = '';
  // No shell, arbitrary RPC, address or key arguments. Never echo rejected text.
  const command = /^[a-z \t]{1,80}$/i.test(raw) ? raw.trim().toLowerCase().replace(/[ \t]+/g, ' ') : '';
  if (!COMMANDS.has(command)) { log('ERROR', 'Unknown command. Type help for the command list.'); return; }
  if (command === 'clear') { lines.length = 0; log('GODDIT', 'Console cleared.'); return; }
  log('GITTIT', command);
  if (document.hidden && !['help', 'status', 'stop', 'keep off'].includes(command)) { log('ERROR', 'Return to this tab before running that command.'); return; }
  if (controller && (command === 'mine' || command.startsWith('check ') || command.startsWith('intensity '))) { log('ERROR', 'Mining is busy. Stop the current round before running that command.'); return; }
  if (command === 'help') {
    log('GODDIT', 'Commands: help · status · check node · check gpu · mine · stop · keep on · keep off · intensity eco · intensity balanced · clear.\nMine uses the receiving address above. Keep on never starts mining by itself.');
  } else if (command === 'status') {
    log('GODDIT', `${$('network').textContent}\nMining: ${controller ? 'running' : 'stopped'} · Scrypt · ${$('intensity').value} · Keep mining: ${$('keep-mining').checked ? 'on' : 'off'}.`);
  } else if (command === 'check node') {
    if (checkingNode) log('ERROR', 'A node check is already running.'); else refresh();
  } else if (command === 'check gpu') run(true);
  else if (command === 'mine') {
    if (!connected) log('ERROR', 'Connect your Doodleverse test node before mining. Use check node to check its connection.'); else run(false);
  } else if (command === 'stop') stop();
  else if (command === 'keep on' || command === 'keep off') setKeepMining(command === 'keep on');
  else if (command === 'intensity eco' || command === 'intensity balanced') {
    $('intensity').value = command.slice('intensity '.length); log('GODDIT', `GPU intensity is ${$('intensity').value}.`);
  }
}
$('command-form').addEventListener('submit', event => { event.preventDefault(); submitCommand(); });
syncRewardContext();
refresh();

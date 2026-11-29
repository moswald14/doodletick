// SPDX-License-Identifier: GPL-3.0-only
import { DVC_SCRYPT_GPU_PROFILES, mineScryptGpu } from './dvc-scrypt-miner.mjs';
import { KEEPER_VAULT_STORAGE, localKeeperScope, dvcAddressBookKey, getDvcAddressBook, saveDvcRewardAddress } from './dvc-account-addresses.mjs';
const $ = id => document.getElementById(id);
const homeAssistant = document.documentElement.dataset.keeperHost === 'home-assistant';
let connected = false, controller = null, checkingNode = false, checkingAddress = false, count = 0, nodeStatus = null;
let mempoolTimer = null, mempoolRequest = null, activePage = true;
let rewardVault = null, rewardNetwork = null, savedReward = null, rewardRevision = 0, miningReward = false;
let rewardSource = null, verifiedReward = null;
let linkedReward = null, linkedState = 'checking', linkedRequest = null;
const MEMPOOL_POLL_MS = 12000;
const REQUEST_TIMEOUT_MS = 12000;
const lines = [];
const INTENSITY_COMMANDS = Object.keys(DVC_SCRYPT_GPU_PROFILES).map(name => 'intensity ' + name);
const COMMANDS = new Set(['help', 'status', 'check node', 'check gpu', 'mine', 'stop', 'keep on', 'keep off', ...INTENSITY_COMMANDS, 'clear']);
const RECEIVING_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const PAPER_KEY = /^[1-9A-HJ-NP-Za-km-z]{51,52}$/;
const NETWORK_NAMES = { main: 'Doodleverse main network', test: 'Doodleverse testnet', regtest: 'local Doodleverse test network' };
const isRewardNetwork = network => typeof network === 'string' && Object.hasOwn(NETWORK_NAMES, network);
const WALLET_PREFIX = 'doodleverse.native-wallet.v1.';
// Wallet links transfer a public receiving address only. They never start work.
if (typeof location !== 'undefined') {
  const match = location.hash.match(/^#address=([1-9A-HJ-NP-Za-km-z]{26,35})$/);
  if (match) {
    $('address').value = match[1];
    rewardSource = 'manual';
  }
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
  if (homeAssistant) {
    if (network === rewardNetwork) return false;
    const previousNetwork = rewardNetwork;
    rewardNetwork = network;
    resetLinkedReward(!!previousNetwork);
    if (previousNetwork) showAddressStatus('Doodleverse network changed. Review the reward address.');
    controls();
    return true;
  }
  const vault = localKeeperScope(), previousNetwork = rewardNetwork;
  const { rewardAddress } = getDvcAddressBook(vault, network);
  const contextChanged = vault !== rewardVault || network !== previousNetwork;
  if (!contextChanged && rewardAddress === savedReward) return false;
  const input = $('address'), address = input.value.trim();
  const loadSaved = !address || (contextChanged ? !!previousNetwork : address === savedReward);
  const selectionChanged = loadSaved && address !== (rewardAddress ?? '');
  savedReward = rewardAddress;
  rewardVault = vault;
  rewardNetwork = network;
  if (contextChanged || selectionChanged) {
    rewardRevision++;
    verifiedReward = null;
    if (loadSaved) input.value = savedReward ?? '';
    const message = contextChanged ? 'Keeper vault or network changed. Review the reward address.' : 'Saved reward address changed. Review the reward address.';
    if (miningReward) stop(message);
    showAddressStatus(previousNetwork ? message : '');
  }
  controls();
  return contextChanged || selectionChanged;
}
function selectLinkedReward(address) {
  const input = $('address'), value = address ?? '';
  if (input.value !== value) {
    rewardRevision++;
    input.value = value;
    if (miningReward) stop('Saved reward address changed. Review the address before mining again.');
    showAddressStatus('');
  }
  rewardSource = address ? 'linked' : null;
  verifiedReward = address ? { network: rewardNetwork, address } : null;
}
function resetLinkedReward(clearField = false) {
  linkedRequest?.abort();
  linkedRequest = null;
  linkedReward = null;
  linkedState = 'checking';
  rewardRevision++;
  verifiedReward = null;
  if (clearField || rewardSource === 'linked') selectLinkedReward(null);
  showAddressStatus('');
}
async function linkedRewardApi(method, body, signal) {
  const headers = method === 'GET' ? {} : { 'X-Keeper-Request': '1' };
  if (body) headers['Content-Type'] = 'application/json';
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch('./addon-api/mining-address', {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw Object.assign(Error('The saved Home Assistant reward address is unavailable.'), { status: response.status });
  const result = await response.json();
  if (!result || !isRewardNetwork(result.network) ||
      !(result.address === null || (typeof result.address === 'string' && result.address === result.address.trim() && RECEIVING_ADDRESS.test(result.address)))) {
    throw Error('Home Assistant returned an invalid reward address.');
  }
  return result;
}
function markLinkedUnavailable(error) {
  resetLinkedReward();
  linkedState = [401, 403].includes(error.status) ? 'sign-in' : 'unavailable';
}
async function loadLinkedReward() {
  if (!homeAssistant || !activePage || document.hidden || checkingNode || checkingAddress || linkedRequest) return;
  const current = new AbortController(), revision = rewardRevision;
  linkedRequest = current;
  controls();
  try {
    const result = await linkedRewardApi('GET', undefined, current.signal);
    if (linkedRequest !== current) return;
    if (rewardNetwork && result.network !== rewardNetwork) throw Error('The saved address belongs to another network.');
    rewardNetwork = result.network;
    linkedReward = result.address;
    linkedState = 'ready';
    const input = $('address');
    if (rewardRevision === revision && (rewardSource === 'linked' || (!rewardSource && !input.value.trim()))) {
      selectLinkedReward(linkedReward);
    }
  } catch (error) {
    if (linkedRequest === current) markLinkedUnavailable(error);
  } finally {
    if (linkedRequest === current) linkedRequest = null;
    controls();
  }
}
function log(kind, message) {
  const text = String(message).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 1024);
  lines.push(`${new Date().toLocaleTimeString()} ${kind} ${text}`);
  if (lines.length > 80) lines.shift();
  $('console').textContent = lines.join('\n'); $('console').scrollTop = $('console').scrollHeight;
}
function matchingVerification(address) {
  return verifiedReward?.address === address && (!rewardNetwork || verifiedReward.network === rewardNetwork) ? verifiedReward : null;
}
const windowsCommand = ({ network, address }) => `.\\Mine-Doodleverse.cmd --network ${network} --address ${address}`;
function canSaveReward() {
  return homeAssistant ? linkedState === 'ready' : connected && !!dvcAddressBookKey(rewardVault, rewardNetwork);
}
function controls() {
  const busy = !!controller || checkingAddress, address = $('address').value.trim();
  $('mine').disabled = busy || checkingNode || !connected;
  $('check-address').disabled = busy || checkingNode;
  const scoped = !!dvcAddressBookKey(rewardVault, rewardNetwork), wallet = $('use-wallet-address');
  const availableLink = homeAssistant && linkedState === 'ready';
  const verification = matchingVerification(address);
  $('save-address').disabled = busy || checkingNode || !canSaveReward();
  $('save-address').textContent = homeAssistant ? 'Save to Home Assistant' : 'Save address';
  $('link-help').hidden = !homeAssistant;
  $('unlink-address').hidden = !availableLink || !linkedReward;
  $('use-linked-address').hidden = !availableLink || !linkedReward || address === linkedReward;
  $('unlink-address').disabled = $('use-linked-address').disabled = busy || checkingNode;
  wallet.hidden = (homeAssistant && !availableLink) || !nativeWalletAddress();
  wallet.disabled = busy || checkingNode;
  for (const id of ['copy-address', 'copy-windows-command', 'download-mining-address']) {
    $(id).disabled = busy || checkingNode || !RECEIVING_ADDRESS.test(address);
  }
  $('windows-command').value = verification ? windowsCommand(verification) : '';
  if (homeAssistant) {
    const networkName = NETWORK_NAMES[rewardNetwork];
    if (availableLink) {
      const label = address && address === linkedReward ? 'Saved for your Home Assistant sign-in' :
        address ? 'Address for this visit' : 'No selected reward address';
      $('reward-profile').textContent = `${label} · ${networkName}`;
    } else {
      $('reward-profile').textContent = {
        checking: 'Checking your Home Assistant sign-in…',
        'sign-in': 'Sign in to Home Assistant to load your saved address.',
        unavailable: 'Saved address unavailable. Use Check node to try again.',
      }[linkedState];
    }
  } else if (scoped) {
    const label = !address ? 'This Keeper vault' : address === savedReward ? 'Saved for this Keeper vault' : 'Unsaved address';
    $('reward-profile').textContent = `${label} · ${NETWORK_NAMES[rewardNetwork]}`;
  } else {
    $('reward-profile').textContent = rewardVault ? 'Connect a node to choose a network.' : 'For this visit. A local Keeper vault is needed to save an address.';
  }
  $('stop').disabled = !controller;
  for (const id of ['address', 'intensity', 'check-gpu', 'refresh']) $(id).disabled = !!controller;
  $('refresh').disabled = busy || checkingNode;
  document.body.classList.toggle('mining', !!controller);
}
async function api(path, body, signal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch('./scrypt/' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  let result;
  try { result = await response.json(); }
  catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw error;
    throw Object.assign(Error('Keeper returned an unreadable response.'), { status: response.status });
  }
  if (!response.ok) {
    const message = typeof result?.error === 'string' && result.error ? result.error : 'Node connection failed.';
    throw Object.assign(Error(message), { status: response.status });
  }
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
  if (controller || checkingNode || checkingAddress) return;
  if (homeAssistant) resetLinkedReward();
  else verifiedReward = null;
  checkingNode = true; controls();
  $('network').textContent = 'Checking your node…';
  pauseMempool();
  const request = new AbortController();
  let timer;
  try {
    const deadline = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = new DOMException('Node status check timed out.', 'TimeoutError');
        reject(error);
        request.abort(error);
      }, REQUEST_TIMEOUT_MS);
    });
    const status = await Promise.race([api('status', undefined, request.signal), deadline]);
    if (typeof status?.connected !== 'boolean') throw Error('Keeper returned invalid node status.');
    const configuredNetwork = isRewardNetwork(status.network) ? status.network : null;
    connected = status.connected && !!configuredNetwork;
    nodeStatus = status;
    if (configuredNetwork && (connected || homeAssistant)) syncRewardContext(configuredNetwork);
    showNode();
    const disconnected = typeof status.message === 'string' && status.message ? status.message : 'Keeper could not verify its Doodleverse node.';
    if (!connected) $('network').textContent = disconnected;
    log('GODDIT', connected ? 'Pinned Doodleverse node connected.' : disconnected);
  } catch (error) {
    connected = false; nodeStatus = null; showNode();
    let message = error.status ? error.message : 'Keeper did not return node status.';
    if (error.name === 'TimeoutError') message = 'The node status check timed out.';
    if (homeAssistant && [401, 403].includes(error.status)) message = 'Sign in to Home Assistant and reopen Mushroom Miner.';
    else message += ' Use Check node to retry.';
    $('network').textContent = message; log('ERROR', message);
  } finally {
    clearTimeout(timer);
    checkingNode = false; controls();
  }
  void loadLinkedReward();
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
const sameReward = (revision, address) => activePage && !document.hidden &&
  rewardRevision === revision && $('address').value.trim() === address;
async function copyRewardText(field, value, label, revision, address) {
  try {
    await navigator.clipboard.writeText(value);
    if (sameReward(revision, address)) showAddressStatus(label + ' copied.');
  } catch {
    if (!sameReward(revision, address)) return;
    field.focus();
    field.select();
    showAddressStatus(label + ' selected. Press Ctrl+C to copy it.');
  }
}
function downloadReward({ network, address }) {
  const record = { format: 'doodleverse-mining-address-v1', network, address };
  const blob = new Blob([JSON.stringify(record, null, 2) + '\n'], { type: 'application/json' });
  const link = document.createElement('a'), url = URL.createObjectURL(blob);
  link.href = url;
  link.download = 'Doodleverse-Mining-Address.json';
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function checkAddress(action = 'check') {
  if (controller || checkingNode || checkingAddress || !activePage || document.hidden) return;
  if (syncRewardContext()) return;
  if (action === 'save' && !canSaveReward()) return;
  const address = readAddress();
  if (!address) return;
  const revision = rewardRevision;
  if (action === 'check') verifiedReward = null;
  checkingAddress = true; controls();
  try {
    let verification = action === 'check' ? null : matchingVerification(address);
    if (!verification) {
      showAddressStatus('Checking receiving address…');
      const { network } = await api('check-address', { address });
      if (syncRewardContext() || !sameReward(revision, address)) return;
      if (!isRewardNetwork(network) || (rewardNetwork && network !== rewardNetwork)) throw Error('The node network changed. Check the node and review the reward address.');
      verification = { network, address };
    }
    verifiedReward = verification;
    controls();
    const { network } = verification;
    if (action === 'copy-address') return await copyRewardText($('address'), address, 'Public reward address', revision, address);
    if (action === 'copy-command') return await copyRewardText($('windows-command'), windowsCommand(verification), 'Windows command', revision, address);
    if (action === 'download') {
      downloadReward(verification);
      showAddressStatus('Public mining address download prepared.');
      return;
    }
    if (action === 'save') {
      if (homeAssistant) {
        const saved = await linkedRewardApi('POST', { network, address });
        if (!activePage || document.hidden || linkedState !== 'ready' || rewardNetwork !== network) return;
        if (saved.network !== network || saved.address !== address) throw Error('The saved address could not be confirmed. Use Check node to try again.');
        linkedReward = saved.address;
        if (sameReward(revision, address)) {
          selectLinkedReward(address);
          showAddressStatus('Reward address saved for your Home Assistant sign-in on this network.');
        }
      } else {
        savedReward = saveDvcRewardAddress(rewardVault, network, address).rewardAddress;
        showAddressStatus('Reward address saved for this Keeper vault and network.');
      }
      return;
    }
    showAddressStatus(`Receiving address verified for the ${NETWORK_NAMES[network]}.`);
  } catch (error) {
    if (!syncRewardContext() && sameReward(revision, address)) {
      if (homeAssistant && [401, 403].includes(error.status)) markLinkedUnavailable(error);
      showAddressStatus(error.message, error.status === 400);
    }
  } finally {
    checkingAddress = false; controls();
    if (linkedState === 'checking') void loadLinkedReward();
  }
}
async function unlinkReward() {
  if (!homeAssistant || linkedState !== 'ready' || !linkedReward || controller || checkingNode ||
      checkingAddress || !activePage || document.hidden) return;
  const network = rewardNetwork;
  checkingAddress = true; controls();
  try {
    const removed = await linkedRewardApi('DELETE');
    if (!activePage || document.hidden || linkedState !== 'ready' || rewardNetwork !== network) return;
    if (removed.network !== network || removed.address !== null) throw Error('The unlink could not be confirmed. Use Check node to try again.');
    linkedReward = null;
    if (rewardSource === 'linked') selectLinkedReward(null);
    showAddressStatus('Saved reward address unlinked from your Home Assistant sign-in.');
  } catch (error) {
    if (activePage && !document.hidden && rewardNetwork === network) {
      if ([401, 403].includes(error.status)) markLinkedUnavailable(error);
      showAddressStatus(error.message);
    }
  } finally {
    checkingAddress = false; controls();
    if (linkedState === 'checking') void loadLinkedReward();
  }
}
function stop(reason = 'Stopped by you.') { controller?.abort(); $('mining-status').textContent = reason; log('GITTIT', reason); }
function rewardEdited() {
  rewardRevision++;
  rewardSource = 'manual';
  verifiedReward = null;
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
$('save-address').addEventListener('click', () => checkAddress('save'));
$('copy-address').addEventListener('click', () => checkAddress('copy-address'));
$('copy-windows-command').addEventListener('click', () => checkAddress('copy-command'));
$('download-mining-address').addEventListener('click', () => checkAddress('download'));
$('unlink-address').addEventListener('click', unlinkReward);
$('use-linked-address').addEventListener('click', () => {
  if (!homeAssistant || linkedState !== 'ready' || !linkedReward || controller || checkingNode || checkingAddress) return;
  selectLinkedReward(linkedReward);
  controls();
});
$('use-wallet-address').addEventListener('click', () => {
  if (controller || checkingNode || checkingAddress || (homeAssistant && linkedState !== 'ready') || syncRewardContext()) return;
  const address = nativeWalletAddress();
  if (address) {
    $('address').value = address;
    rewardEdited();
    void checkAddress();
  }
});
$('address').addEventListener('input', rewardEdited);
window.addEventListener('storage', event => {
  if (event.key === null || event.key === KEEPER_VAULT_STORAGE || event.key === dvcAddressBookKey(rewardVault, rewardNetwork)) syncRewardContext();
  if (event.key === null || event.key === WALLET_PREFIX + rewardNetwork) controls();
});
$('keep-mining').addEventListener('change', () => setKeepMining($('keep-mining').checked));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseMempool();
    if (homeAssistant) { resetLinkedReward(); controls(); }
    if (controller) stop('Tab hidden. Press MINE NOW to resume.');
  } else {
    syncRewardContext();
    void loadLinkedReward();
    void refreshMempool();
  }
});
window.addEventListener('pagehide', () => {
  activePage = false;
  pauseMempool();
  controller?.abort();
  if (homeAssistant) { resetLinkedReward(true); controls(); }
});
window.addEventListener('pageshow', () => {
  if (activePage) return;
  activePage = true;
  syncRewardContext();
  void loadLinkedReward();
  void refreshMempool();
});
const delay = (signal, ms) => new Promise((resolve, reject) => {
  if (signal.aborted) { reject(new DOMException('Stopped', 'AbortError')); return; }
  const abort = () => { clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
  signal.addEventListener('abort', abort, { once: true });
});
async function run(checkOnly) {
  if (controller || !activePage || document.hidden || (!checkOnly && (checkingNode || checkingAddress || !connected))) return;
  if (!checkOnly && syncRewardContext()) return;
  const address = checkOnly ? null : readAddress(), intensity = $('intensity').value;
  const batchSize = DVC_SCRYPT_GPU_PROFILES[intensity].batchSize;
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
        signal: current.signal, isVisible: () => !document.hidden, intensity, maxSeconds: 60, ...(checkOnly ? { maxCandidates: batchSize } : {}),
        onProgress: progress => { $('hashrate').textContent = Math.round(progress.attempts / Math.max(.001, progress.elapsedMs / 1000)).toLocaleString(); } });
      if (current.signal.aborted || (!checkOnly && syncRewardContext())) break;
      if (result.status === 'stopped') { $('mining-status').textContent = 'Mining stopped before the round completed. Press again to retry.'; log('GODDIT', 'GPU round stopped without a submission.'); break; }
      $('hashrate').textContent = Math.round(result.attempts / Math.max(.001, result.elapsedMs / 1000)).toLocaleString();
      if (checkOnly) {
        if (!['found', 'exhausted'].includes(result.status) || result.attempts !== batchSize) throw Error('The GPU check did not finish. No successful check was recorded.');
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
  const command = /^[a-z0-9 \t]{1,80}$/i.test(raw) ? raw.trim().toLowerCase().replace(/[ \t]+/g, ' ') : '';
  if (!COMMANDS.has(command)) { log('ERROR', 'Unknown command. Type help for the command list.'); return; }
  if (command === 'clear') { lines.length = 0; log('GODDIT', 'Console cleared.'); return; }
  log('GITTIT', command);
  if (document.hidden && !['help', 'status', 'stop', 'keep off'].includes(command)) { log('ERROR', 'Return to this tab before running that command.'); return; }
  if (controller && (command === 'mine' || command.startsWith('check ') || command.startsWith('intensity '))) { log('ERROR', 'Mining is busy. Stop the current round before running that command.'); return; }
  if (command === 'help') {
    log('GODDIT', 'Commands: ' + Array.from(COMMANDS).join(' · ') + '.\nMine uses the receiving address above. Keep on never starts mining by itself.');
  } else if (command === 'status') {
    log('GODDIT', `${$('network').textContent}\nMining: ${controller ? 'running' : 'stopped'} · Scrypt · ${$('intensity').value} · Keep mining: ${$('keep-mining').checked ? 'on' : 'off'}.`);
  } else if (command === 'check node') {
    if (checkingNode) log('ERROR', 'A node check is already running.'); else refresh();
  } else if (command === 'check gpu') run(true);
  else if (command === 'mine') {
    if (!connected) log('ERROR', 'Connect your Doodleverse test node before mining. Use check node to check its connection.'); else run(false);
  } else if (command === 'stop') stop();
  else if (command === 'keep on' || command === 'keep off') setKeepMining(command === 'keep on');
  else if (INTENSITY_COMMANDS.includes(command)) {
    $('intensity').value = command.slice('intensity '.length); log('GODDIT', `GPU intensity is ${$('intensity').value}.`);
  }
}
$('command-form').addEventListener('submit', event => { event.preventDefault(); submitCommand(); });
syncRewardContext();
$('miner-startup-help').hidden = true;
$('command-input').disabled = $('command-run').disabled = false;
refresh();

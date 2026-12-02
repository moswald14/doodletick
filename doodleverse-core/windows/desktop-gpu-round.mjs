// SPDX-License-Identifier: GPL-3.0-only
import {
  DVC_SCRYPT_CLI_BATCHES, encodeScryptHeaderNonce, hashScryptHeader, scryptHashMeetsTarget,
} from '../../keeper/public/dvc-scrypt-miner.mjs';

export const DESKTOP_GPU_BACKEND = 'direct3d';
export const GPU_ROUND_CANDIDATES = 1_048_576;
const NONCE_SPACE = 0x1_0000_0000;
const MAX_SECONDS = 60;
const MAX_GPU_DEVICES = 32;
const READY_TIMEOUT = 30_000;
const BATCH_TIMEOUT = 15_000;
const REPLY_LIMIT = 1024;
const DIAGNOSTIC_LIMIT = 240;
const HELPER = new URL('../../Doodleverse-Gpu.exe', import.meta.url);

export function checkDesktopGpuDevices(devices) {
  if (!Array.isArray(devices) || !devices.length || devices.length > MAX_GPU_DEVICES || new Set(devices).size !== devices.length
      || [...devices].some(id => typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id))) {
    throw Error(`Use --gpu-devices with a comma-separated list of 1 to ${MAX_GPU_DEVICES} unique 16-digit lowercase hexadecimal adapter IDs.`);
  }
}

function spawnDesktopGpuWorker(id, batchSize) {
  return new Deno.Command(HELPER, {
    args: ['--worker', id, String(batchSize)], stdin: 'piped', stdout: 'piped', stderr: 'piped',
  }).spawn();
}

function startWorker(id, batchSize, spawnWorker, rememberFailure) {
  let child;
  try { child = spawnWorker(id, batchSize); }
  catch (cause) { throw Error(`Could not start Direct3D GPU ${id} using the bundled Doodleverse-Gpu.exe.`, { cause }); }
  const input = child.stdin.getWriter();
  const output = child.stdout.getReader();
  const errors = child.stderr.getReader();
  const status = child.status;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let diagnostic = '', killed = false;

  // Drain stderr so an error report cannot block the child. Retain only enough
  // of it to explain a failure if the helper exits before replying.
  const readDiagnostics = (async () => {
    try {
      for (;;) {
        const { value, done } = await errors.read();
        if (done) break;
        const remaining = DIAGNOSTIC_LIMIT - diagnostic.length;
        if (remaining > 0) diagnostic += decoder.decode(value.subarray(0, remaining));
      }
    } catch { /* Preserve the protocol failure if the diagnostic stream breaks. */ }
  })();

  function fail(message, cause) {
    const detail = message.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, DIAGNOSTIC_LIMIT);
    const error = Error(`Direct3D GPU ${id} failed. ${detail}`, { cause });
    rememberFailure(error);
    return error;
  }

  // A worker may exit while the CLI is requesting a new job from Keeper.
  // Remember the failure even when the miner has no outstanding pipe read.
  void status.then(async () => {
    await readDiagnostics;
    if (!killed) fail(diagnostic || 'The helper exited unexpectedly.');
  }, cause => {
    if (!killed) fail(cause?.message || 'The helper status could not be read.', cause);
  });

  function kill() {
    if (killed) return;
    killed = true;
    try { child.kill('SIGKILL'); } catch { /* The helper may have already exited. */ }
  }

  async function readReply() {
    let text = '';
    for (;;) {
      const { done, value } = await output.read();
      if (done) {
        await readDiagnostics;
        throw Error(diagnostic || 'The helper exited without a reply.');
      }
      if (text.length + value.length > REPLY_LIMIT) throw Error('The helper returned an oversized reply.');
      text += decoder.decode(value);
      const newline = text.indexOf('\n');
      if (newline < 0) continue;
      if (newline !== text.length - 1) throw Error('The helper returned extra output.');
      const line = text.slice(0, newline).replace(/\r$/, '');
      if (line.startsWith('ERROR ')) throw Error(line.slice(6));
      return line;
    }
  }

  async function exchange(operation, timeout, inactiveMessage) {
    let timer;
    try {
      return await Promise.race([operation(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(inactiveMessage)), timeout);
      })]);
    } catch (cause) {
      kill();
      throw fail(cause?.message || 'The helper failed while exchanging work.', cause);
    } finally { clearTimeout(timer); }
  }

  return {
    ready: exchange(async () => {
      if (await readReply() !== 'READY') throw Error('The helper returned an invalid readiness reply.');
    }, READY_TIMEOUT, 'The helper did not finish initializing.'),
    search(header, target, start, count) {
      return exchange(async () => {
        await input.write(encoder.encode(`SEARCH ${header} ${target} ${start} ${count}\n`));
        const match = /^RESULT ([1-9][0-9]{0,3}) (-|0|[1-9][0-9]{0,9})$/.exec(await readReply());
        if (!match || Number(match[1]) !== count) throw Error('The helper returned an invalid batch result.');
        if (match[2] === '-') return null;
        const nonce = Number(match[2]);
        if (nonce < start || nonce >= start + count) throw Error('The helper returned a candidate outside its nonce range.');
        return nonce;
      }, BATCH_TIMEOUT, 'The helper did not finish its batch.');
    },
    async close() {
      kill();
      await Promise.allSettled([status, input.abort(), output.cancel(), errors.cancel(), readDiagnostics]);
      input.releaseLock();
      output.releaseLock();
      errors.releaseLock();
    },
  };
}

export function createDesktopGpuSession(devices, batchSize, { spawnWorker = spawnDesktopGpuWorker } = {}) {
  checkDesktopGpuDevices(devices);
  if (!DVC_SCRYPT_CLI_BATCHES.includes(batchSize)) throw Error('Choose a supported Direct3D GPU batch size.');
  const cards = devices.map(id => ({ id, worker: undefined, pending: undefined }));
  let readiness, failure, busy = false, closed = false;
  function rememberFailure(error) { if (!closed) failure ??= error; }
  function checkHealth() { if (failure) throw failure; }

  async function mine({ header, target, signal, startNonce, maxCandidates = GPU_ROUND_CANDIDATES,
    maxSeconds = MAX_SECONDS, onProgress = () => {}, onSearchedNonce }) {
    if (closed || busy) throw Error('The Direct3D GPU session is closed or already mining.');
    if (!(header instanceof Uint8Array) || header.length !== 80) throw Error('Scrypt work needs an 80-byte block header.');
    if (typeof target !== 'string' || !/^[0-9a-f]{64}$/.test(target) || /^0+$/.test(target)) {
      throw Error('Scrypt work needs a nonzero, lowercase 256-bit hex target.');
    }
    const fixedHeader = new Uint8Array(header);
    let nextNonce = startNonce ?? new DataView(fixedHeader.buffer).getUint32(76, true);
    if (!Number.isSafeInteger(nextNonce) || nextNonce < 0 || nextNonce >= NONCE_SPACE) throw Error('Scrypt nonce must be an unsigned 32-bit integer.');
    if (!Number.isSafeInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > GPU_ROUND_CANDIDATES) {
      throw Error('A Scrypt GPU round may search at most 1,048,576 candidates.');
    }
    if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || maxSeconds > MAX_SECONDS) throw Error('A Scrypt GPU round must last at most 60 seconds.');

    const startedAt = performance.now();
    const timeLimit = maxSeconds * 1000;
    const endNonce = Math.min(NONCE_SPACE, nextNonce + maxCandidates);
    const headerHex = Array.from(fixedHeader, byte => byte.toString(16).padStart(2, '0')).join('');
    const round = new AbortController();
    const ending = Promise.withResolvers();
    const completed = new Set();
    let attempts = 0;
    const stats = () => ({
      backend: DESKTOP_GPU_BACKEND, attempts, elapsedMs: performance.now() - startedAt, gpuDevicesCompleted: completed.size,
    });
    const progress = () => onProgress({ phase: 'searching', ...stats() });
    function finish(status, nonce = null) {
      if (round.signal.aborted) return;
      ending.resolve({ status, nonce });
      round.abort();
    }
    const stop = () => finish('stopped');
    function active() {
      if (signal?.aborted) stop();
      if (round.signal.aborted) return false;
      checkHealth();
      if (performance.now() - startedAt >= timeLimit) finish('exhausted');
      return !round.signal.aborted;
    }

    async function scan(card) {
      while (active() && nextNonce < endNonce) {
        // Reserve the full batch before yielding so another card can only
        // acquire a different range in this round.
        const start = nextNonce;
        const count = Math.min(batchSize, endNonce - start);
        nextNonce += count;
        card.pending = card.worker.search(headerHex, target, start, count);
        const nonce = await card.pending;
        card.pending = undefined;
        if (!active()) return;
        attempts += count;
        completed.add(card.id);
        if (nonce !== start) onSearchedNonce?.(start);
        else if (count > 1) onSearchedNonce?.(start + 1);
        if (nonce === null) { progress(); continue; }

        const candidate = encodeScryptHeaderNonce(fixedHeader, nonce);
        const hash = await hashScryptHeader(candidate, { signal: round.signal });
        if (!active()) return;
        if (!scryptHashMeetsTarget(hash, target)) {
          const error = Error(`Direct3D GPU ${card.id} returned a candidate that failed independent Scrypt digest verification.`);
          rememberFailure(error);
          throw error;
        }
        finish('found', nonce);
        return;
      }
    }

    async function searchAll() {
      readiness ??= Promise.all(cards.map(async card => {
        card.worker = startWorker(card.id, batchSize, spawnWorker, rememberFailure);
        await card.worker.ready;
      })).catch(error => {
        rememberFailure(error);
        throw error;
      });
      await readiness;
      // A previous round may have ended while the GPUs were finishing their
      // dispatches. Drain those replies before sending the next header.
      await Promise.all(cards.map(card => card.pending));
      if (active()) {
        progress();
        await Promise.all(cards.map(scan));
      }
      if (active()) finish('exhausted');
      return ending.promise;
    }

    if (!active()) return { ...await ending.promise, ...stats() };
    busy = true;
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => finish('exhausted'), timeLimit);
    try { return { ...await Promise.race([ending.promise, searchAll()]), ...stats() }; }
    finally {
      round.abort();
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      busy = false;
    }
  }

  return {
    mine, checkHealth,
    async close() {
      if (busy) throw Error('Wait for the Direct3D GPU round to stop before closing its session.');
      if (closed) return;
      closed = true;
      await Promise.all(cards.map(card => card.worker?.close()));
    },
  };
}

// SPDX-License-Identifier: GPL-3.0-only
import { Worker } from 'node:worker_threads';

export const DEFAULT_CPU_THREADS = 1;
export const MAX_CPU_THREADS = 8;
export const CPU_WORKER_CANDIDATES = 1_048_576;
const NONCE_SPACE = 0x1_0000_0000;
const WORKER_SCRIPT = new URL('./scrypt-cpu-worker.mjs', import.meta.url);

export async function mineScryptCpu({
  header, target, signal, startNonce = 0, maxSeconds = 60,
  cpuThreads = DEFAULT_CPU_THREADS, maxCandidates = cpuThreads * CPU_WORKER_CANDIDATES, onProgress = () => {}, onSearchedNonce,
}) {
  if (!(header instanceof Uint8Array) || header.length !== 80) throw Error('Scrypt work needs an 80-byte block header.');
  if (typeof target !== 'string' || !/^[0-9a-f]{64}$/.test(target) || /^0+$/.test(target)) throw Error('Scrypt work needs a nonzero, lowercase 256-bit hex target.');
  if (!Number.isSafeInteger(startNonce) || startNonce < 0 || startNonce >= NONCE_SPACE) throw Error('Scrypt nonce must be an unsigned 32-bit integer.');
  if (!Number.isInteger(cpuThreads) || cpuThreads < 1 || cpuThreads > MAX_CPU_THREADS) throw Error('Invalid number of Scrypt CPU workers.');
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > cpuThreads * CPU_WORKER_CANDIDATES) {
    throw Error('The Scrypt CPU round exceeds its per-worker candidate limit.');
  }
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || maxSeconds > 60) throw Error('A Scrypt CPU round must last at most 60 seconds.');

  const workers = [];
  const counters = new Int32Array(new SharedArrayBuffer(cpuThreads * Int32Array.BYTES_PER_ELEMENT));
  const startedAt = performance.now();
  const timeLimit = maxSeconds * 1000;
  const deadline = Date.now() + timeLimit;
  const stats = () => {
    let attempts = 0;
    for (let index = 0; index < counters.length; index++) attempts += Atomics.load(counters, index);
    return { attempts, elapsedMs: performance.now() - startedAt, backend: 'cpu' };
  };
  const limit = Math.min(NONCE_SPACE, startNonce + maxCandidates);
  const count = Math.ceil((limit - startNonce) / CPU_WORKER_CANDIDATES);
  function sampleCompleted() {
    if (!onSearchedNonce || signal?.aborted) return;
    for (let index = 0; index < count; index++) {
      const attempts = Atomics.load(counters, index);
      if (attempts === 0) continue;
      // The worker stops at its first solution. The penultimate attempt
      // is a rejected proof even when the final attempt was the solution.
      onSearchedNonce(startNonce + index * CPU_WORKER_CANDIDATES + Math.max(0, attempts - 2));
      return;
    }
  }
  let removeAbortListener, timer, progressTimer, result;
  try {
    result = await new Promise((resolve, reject) => {
      const stop = () => resolve({ status: 'stopped', nonce: null });
      const exhaust = () => resolve({ status: 'exhausted', nonce: null });
      if (signal?.aborted) { stop(); return; }
      signal?.addEventListener('abort', stop, { once: true });
      removeAbortListener = () => signal?.removeEventListener('abort', stop);
      timer = setTimeout(exhaust, timeLimit);
      progressTimer = setInterval(() => {
        try {
          onProgress({ phase: 'searching', ...stats() });
          sampleCompleted();
        }
        catch (error) { reject(error); }
      }, 250);

      let remaining = count;
      for (let index = 0; index < count; index++) {
        const start = startNonce + index * CPU_WORKER_CANDIDATES;
        const end = Math.min(limit, start + CPU_WORKER_CANDIDATES);
        let worker;
        try {
          worker = new Worker(WORKER_SCRIPT, { workerData: {
            header, target, counters: counters.buffer, index, startNonce: start, endNonce: end, deadline,
          } });
        } catch (error) {
          if (error.name !== 'NotCapable') throw error;
          throw Error('CPU mining needs read permission for the bundled scrypt-cpu-worker.mjs file.', { cause: error });
        }
        workers.push(worker);
        let answered = false;
        worker.once('message', nonce => {
          answered = true;
          if (nonce === null) {
            if (--remaining === 0) exhaust();
          } else if (!Number.isSafeInteger(nonce) || nonce < start || nonce >= end) {
            reject(Error('A Scrypt CPU worker returned an out-of-range nonce.'));
          } else if (performance.now() - startedAt >= timeLimit) {
            exhaust();
          } else {
            resolve({ status: 'found', nonce });
          }
        });
        worker.once('error', reject);
        worker.once('exit', () => {
          if (!answered) reject(Error('A Scrypt CPU worker stopped before returning a result.'));
        });
      }
    });
  } finally {
    removeAbortListener?.();
    clearTimeout(timer);
    clearInterval(progressTimer);
    await Promise.all(workers.map(worker => worker.terminate()));
  }
  sampleCompleted();
  return { ...result, ...stats() };
}

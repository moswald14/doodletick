// SPDX-License-Identifier: GPL-3.0-only
import { DVC_SCRYPT_CLI_BATCHES, createScryptGpuSession } from '../../keeper/public/dvc-scrypt-miner.mjs';
import { addressScript, SCRYPT_NETWORKS } from '../../keeper/dvc-scrypt-protocol.mjs';
import { DESKTOP_GPU_BACKEND, GPU_ROUND_CANDIDATES, checkDesktopGpuDevices, createDesktopGpuSession } from './desktop-gpu-round.mjs';
import { CPU_WORKER_CANDIDATES, DEFAULT_CPU_THREADS, MAX_CPU_THREADS, mineScryptCpu } from './scrypt-cpu-round.mjs';
import { startIntaglioFeed } from './intaglio-feed.mjs';
import { isLocalDvcStratumHost, openDvcStratum } from './dvc-stratum-client.mjs';

const DEFAULT_KEEPER = 'http://127.0.0.1:4329';
const POOL_SECRET = 'DVC_STRATUM_PASSWORD';
const REQUEST_TIMEOUT = 12000;
const REPLY_LIMIT = 8192;
const RETRY_MS = 2000;
const MAX_WAIT_SECONDS = 10;
const POOL_RETRY_ERRORS = new Set(['DVC_STRATUM_CONNECTION', 'DVC_STRATUM_WAIT']);
const JOB_WAIT = Symbol('keeper-job-wait');
const WAIT_REASONS = new Map([
  ['syncing', { state: 'waiting-sync', message: 'Waiting for Keeper to finish syncing.' }],
  ['no-peers', { state: 'waiting-peers', message: 'Waiting for Keeper to connect to a Doodleverse peer.' }],
]);
const BENCHMARK_SECONDS = 30;
const ATOMS_PER_DVC = 100000000n;
const MAX_ATOMS = Number(21000000n * ATOMS_PER_DVC);
const RECEIVING_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const HEX256 = /^[0-9a-f]{64}$/;
const BACKENDS = Object.freeze({ gpu: 'webgpu', cpu: 'cpu', hybrid: 'hybrid' });
const GPU_BATCHES = DVC_SCRYPT_CLI_BATCHES.join('|');
const GPU_BATCH_ERROR = 'Choose a GPU batch size with --batch ' + GPU_BATCHES + '.';
const CPU_THREADS_ERROR = 'Choose a whole number from 1 to ' + MAX_CPU_THREADS + ' for --cpu-threads.';
const values = new Map([
  ['--network', 'network'], ['--address', 'address'], ['--keeper', 'keeper'], ['--batch', 'batchSize'],
  ['--engine', 'engine'], ['--cpu-threads', 'cpuThreads'], ['--gpu-devices', 'gpuDevices'],
  ['--stratum', 'stratum'], ['--worker', 'worker'],
]);
const switches = new Map([
  ['--benchmark', 'benchmark'], ['--once', 'once'], ['--stop-on-stdin', 'stopOnStdin'],
  ['--intaglio-entropy', 'intaglioEntropy'],
  ['--status-lines', 'statusLines'], ['--help', 'help'], ['-h', 'help'],
]);

const helpText = `Doodleverse Scrypt command-line miner

Mine to a public address
  --network main|test|regtest --address ADDRESS [--once] [--intaglio-entropy]
  [--keeper http://127.0.0.1:PORT] [--engine gpu|cpu|hybrid]
  [--batch ${GPU_BATCHES}] [--gpu-devices ID[,ID...]] [--cpu-threads 1-${MAX_CPU_THREADS}]

Connect to your DVC LAN pool
  --stratum PRIVATE_IPV4:PORT --worker NAME --network main|test|regtest --address ADDRESS
  Set ${POOL_SECRET} for this process.

Benchmark offline
  --benchmark [--engine gpu|cpu|hybrid] [--batch ${GPU_BATCHES}]
  [--gpu-devices ID[,ID...]] [--cpu-threads 1-${MAX_CPU_THREADS}]

Default Keeper is ${DEFAULT_KEEPER}. Default engine is gpu with batch size 128.
Use --batch with gpu or hybrid. Use --cpu-threads with cpu or hybrid, which default to one CPU worker.
Use --gpu-devices with gpu or hybrid to select Direct3D adapters by their lowercase 16-digit hexadecimal IDs.
GPU modes use one WebGPU adapter by default.
Use Ctrl+C to stop. A benchmark runs for up to 30 seconds.
Use --stop-on-stdin to let a launcher stop the miner by closing its input pipe.
Use --status-lines to send mining status changes to a launcher.
Use --intaglio-entropy to share rejected Scrypt proofs with Intaglio on this PC for artwork.
`;

function keeperOrigin(value) {
  const match = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(value);
  if (!match || Number(match[1]) > 65535) throw Error('Use a local Keeper URL in the form http://127.0.0.1:PORT.');
  return 'http://127.0.0.1:' + match[1];
}

export function parseStratumEndpoint(value) {
  const [host, rawPort, ...extra] = typeof value === 'string' ? value.split(':') : [];
  const port = Number(rawPort);
  if (extra.length || !isLocalDvcStratumHost(host) || !Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== rawPort) {
    throw Error('Use a LAN DVC pool address in the form PRIVATE_IPV4:PORT.');
  }
  return { host, port };
}

function checkStratumWorker(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 64 || /[^A-Za-z0-9_.-]/.test(value)) {
    throw Error('Enter the configured Stratum worker name.');
  }
}

export function parseScryptCliArgs(args) {
  const options = { keeper: DEFAULT_KEEPER, engine: 'gpu', batchSize: 128, benchmark: false, once: false, stopOnStdin: false, statusLines: false, help: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i], key = switches.get(flag) ?? values.get(flag);
    if (!key || seen.has(key)) throw Error('Unknown or repeated option. Use --help for the miner options.');
    seen.add(key);
    if (switches.has(flag)) options[key] = true;
    else {
      const value = args[++i];
      if (!value || value.startsWith('-')) throw Error('A miner option is missing its value. Use --help for the miner options.');
      options[key] = value;
    }
  }
  if (!Object.hasOwn(BACKENDS, options.engine)) throw Error('Choose --engine gpu, cpu, or hybrid.');
  if (typeof options.batchSize === 'string') {
    if (options.engine === 'cpu') throw Error('Use --batch with the gpu or hybrid engine.');
    if (!DVC_SCRYPT_CLI_BATCHES.map(String).includes(options.batchSize)) throw Error(GPU_BATCH_ERROR);
    options.batchSize = Number(options.batchSize);
  }
  if (seen.has('gpuDevices')) {
    options.gpuDevices = options.gpuDevices.split(',');
    checkGpuSelection(options.engine, options.gpuDevices);
  }
  if (seen.has('cpuThreads')) {
    if (options.engine === 'gpu') throw Error('Use --cpu-threads with the cpu or hybrid engine.');
    const threads = Number(options.cpuThreads);
    if (!integer(threads, MAX_CPU_THREADS) || threads < 1 || String(threads) !== options.cpuThreads) throw Error(CPU_THREADS_ERROR);
    options.cpuThreads = threads;
  } else if (options.engine !== 'gpu') options.cpuThreads = DEFAULT_CPU_THREADS;
  if (options.help) return options;
  if (options.benchmark) {
    if (['network', 'address', 'keeper', 'stratum', 'worker', 'once', 'intaglioEntropy'].some(key => seen.has(key))) throw Error('Benchmark mode accepts --engine, --cpu-threads, --batch, --gpu-devices, --stop-on-stdin, and --status-lines.');
  } else {
    if (!Object.hasOwn(SCRYPT_NETWORKS, options.network)) throw Error('Choose --network main, test, or regtest before mining.');
    if (!RECEIVING_ADDRESS.test(options.address || '')) throw Error('Use --address with a public Doodleverse receiving address.');
    if (options.stratum) {
      parseStratumEndpoint(options.stratum);
      checkStratumWorker(options.worker);
      if (seen.has('keeper')) throw Error('Choose either a local Keeper or a LAN Stratum pool.');
      delete options.keeper;
    } else {
      if (seen.has('worker')) throw Error('Use --worker with a LAN Stratum pool.');
      options.keeper = keeperOrigin(options.keeper);
    }
  }
  return options;
}

function checkGpuSelection(engine, devices) {
  if (engine === 'cpu') throw Error('Use --gpu-devices with the gpu or hybrid engine.');
  checkDesktopGpuDevices(devices);
}

async function replyJSON(response) {
  if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) throw Error('Keeper returned an invalid mining reply.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let text = '', size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > REPLY_LIMIT) throw Error('Keeper returned an oversized mining reply.');
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const data = JSON.parse(text + decoder.decode());
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Keeper returned an invalid mining reply.');
  return data;
}

async function requestKeeper(keeper, route, payload, signal, fetcher) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response, data;
  try {
    response = await fetcher(keeper + '/scrypt/' + route, {
      method: payload ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', signal: requestSignal,
      ...(payload ? { headers: { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' }, body: JSON.stringify(payload) } : {}),
    });
    data = await replyJSON(response);
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    if (route === 'submit') throw Error('Keeper did not confirm the block submission. Check the node before retrying.');
    if (timeout.aborted) throw Error('Keeper timed out. Check that the local node is running.');
    if (!response) throw Error('Could not reach the local Keeper at ' + keeper + '.');
    throw error instanceof SyntaxError ? Error('Keeper returned an invalid mining reply.') : error;
  }
  signal?.throwIfAborted();
  if (!response.ok) {
    const detail = typeof data.error === 'string' ? data.error.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 240) : '';
    if (route === 'job' && response.status === 503 && detail && WAIT_REASONS.has(data.waitReason)
        && integer(data.retryAfterSeconds, MAX_WAIT_SECONDS) && data.retryAfterSeconds >= 1) {
      return { [JOB_WAIT]: { ...WAIT_REASONS.get(data.waitReason), delayMs: data.retryAfterSeconds * 1000 } };
    }
    throw Object.assign(Error(detail || 'Keeper refused the mining request.'), { status: response.status, keeperRoute: route });
  }
  return data;
}

const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
function checkJob(job, address, network) {
  if (job.network !== network || job.address !== address || job.algorithm !== 'scrypt-1024-1-1'
      || typeof job.id !== 'string' || !/^[0-9a-f]{48}$/.test(job.id)
      || typeof job.header !== 'string' || !/^[0-9a-f]{160}$/.test(job.header)
      || typeof job.target !== 'string' || !HEX256.test(job.target) || /^0+$/.test(job.target)
      || !integer(job.height) || !integer(job.expires) || !integer(job.rewardAtoms, MAX_ATOMS)) {
    throw Error('Keeper returned invalid work for the selected network and address.');
  }
}

function logAcceptedBlock(log, receipt, job, source = 'Keeper') {
  if (receipt.accepted !== true || receipt.network !== job.network || receipt.address !== job.address
      || receipt.height !== job.height || receipt.rewardAtoms !== job.rewardAtoms
      || typeof receipt.hash !== 'string' || !HEX256.test(receipt.hash)) {
    throw Error(source + ' did not return a matching block receipt. Check the node before retrying.');
  }
  const count = integer(receipt.transactionCount) ? `, ${receipt.transactionCount} transactions` : '';
  const fees = integer(receipt.feesAtoms, receipt.rewardAtoms) ? ` including ${formattedCoins(receipt.feesAtoms)} fees` : '';
  log(`Accepted block ${receipt.height} ${receipt.hash}${count}. Reward ${formattedCoins(receipt.rewardAtoms)}${fees}.`);
}

function waitForRetry(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

function formattedCoins(atoms) {
  const units = BigInt(atoms), fraction = String(units % ATOMS_PER_DVC).padStart(8, '0');
  return `${units / ATOMS_PER_DVC}.${fraction} DVC`;
}

const rate = (attempts, elapsedMs) => (attempts * 1000 / Math.max(1, elapsedMs)).toFixed(2);
function formattedRate({ attempts, elapsedMs, gpuAttempts, cpuAttempts }) {
  const combined = `${rate(attempts, elapsedMs)} H/s`;
  if (gpuAttempts === undefined) return combined;
  return `${combined} (GPU ${rate(gpuAttempts, elapsedMs)} H/s, CPU ${rate(cpuAttempts, elapsedMs)} H/s)`;
}

function roundProgress(log) {
  let nextReport = 1000;
  return event => {
    if (event.phase !== 'searching' || event.attempts === 0 || event.elapsedMs < nextReport) return;
    log(`${formattedRate(event)}, ${event.attempts} hashes this round`);
    nextReport = event.elapsedMs + 2000;
  };
}

function logRound(log, job, work, backend, label) {
  if (work.backend !== backend || !integer(work.attempts) || work.attempts === 0) throw Error(`The ${label} round ended before a search completed.`);
  log(`${formattedRate(work)}, ${work.attempts} hashes for block ${job.height}`);
  if (work.status === 'exhausted') return null;
  if (work.status !== 'found' || !integer(work.nonce, 0xffffffff)) throw Error('The mining engine did not return a valid result.');
  return work.nonce;
}

async function mineHybridRound(args, gpuRound, cpuRound, cpuThreads, gpuBackend, waitForGpu) {
  const startedAt = performance.now();
  const stop = new AbortController();
  const signal = AbortSignal.any([args.signal, stop.signal]);
  const gpuReady = waitForGpu ? Promise.withResolvers() : null;
  let gpuAttempts = 0, cpuAttempts = 0, gpuDevicesCompleted, winner;
  const stats = () => ({
    backend: 'hybrid', attempts: gpuAttempts + cpuAttempts, gpuAttempts, cpuAttempts,
    ...(gpuDevicesCompleted !== undefined ? { gpuDevicesCompleted } : {}),
    elapsedMs: performance.now() - startedAt,
  });

  async function search(round, backend, startNonce, maxCandidates, maxSeconds, updateAttempts) {
    try {
      const work = await round({
        ...args, signal, startNonce, maxCandidates, maxSeconds, cpuThreads,
        onProgress(event) {
          if (event.phase !== 'searching') return;
          if (backend === gpuBackend) gpuReady?.resolve(true);
          updateAttempts(event);
          args.onProgress({ ...stats(), phase: 'searching' });
        },
      });
      if (work.backend !== backend || !integer(work.attempts) || !['found', 'exhausted', 'stopped'].includes(work.status)) {
        throw Error('A hybrid mining engine returned invalid work.');
      }
      updateAttempts(work);
      if (work.status === 'stopped' && !signal.aborted) throw Error('A hybrid mining engine stopped unexpectedly.');
      if (work.status !== 'found') return;
      if (!integer(work.nonce) || work.nonce < startNonce || work.nonce >= startNonce + maxCandidates || work.attempts === 0) {
        throw Error('A hybrid mining engine returned a candidate outside its nonce range.');
      }
      if (!winner) {
        winner = work;
        stop.abort();
      }
    } catch (error) {
      stop.abort();
      throw error;
    }
  }

  // GPU and CPU own disjoint ranges for this header. Each CPU worker has
  // a separate contiguous slice within the CPU range.
  const searchGpu = search(gpuRound, gpuBackend, 0, GPU_ROUND_CANDIDATES, args.maxSeconds, event => {
    gpuAttempts = event.attempts;
    gpuDevicesCompleted = event.gpuDevicesCompleted;
  }).finally(() => gpuReady?.resolve(false));
  async function searchCpu() {
    // Explicitly selected adapters must initialize before hybrid search can
    // start. An unavailable card must never go unnoticed in a CPU-only round.
    if (gpuReady && !(await gpuReady.promise)) return;
    const remaining = gpuReady ? args.maxSeconds - (performance.now() - startedAt) / 1000 : args.maxSeconds;
    if (remaining <= 0 || signal.aborted) return;
    await search(cpuRound, 'cpu', GPU_ROUND_CANDIDATES, cpuThreads * CPU_WORKER_CANDIDATES, remaining, event => {
      cpuAttempts = event.attempts;
    });
  }
  const results = await Promise.allSettled([
    searchGpu, searchCpu(),
  ]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  if (winner) return { ...stats(), status: 'found', nonce: winner.nonce };
  return { ...stats(), status: args.signal.aborted ? 'stopped' : 'exhausted', nonce: null };
}

function sampleIntaglioWork(round, feed) {
  if (!round || !feed) return round;
  return async args => {
    const { header, target, signal, onProgress } = args;
    const sampleNonce = nonce => {
      if (!signal?.aborted) feed.sample(header, target, nonce);
    };
    function sampleWebGpu(work) {
      if (work.backend !== 'webgpu' || work.status === 'stopped' || !integer(work.attempts) || work.attempts < 1) return;
      if (work.nextNonce !== null && (!integer(work.nextNonce, 0xffffffff) || work.nextNonce === 0)) return;
      const last = work.nextNonce === null ? 0xffffffff : work.nextNonce - 1;
      // WebGPU reports the end of its completed contiguous range. Stay within
      // that range and leave any reported winning nonce out of art sampling.
      if (work.nonce !== last) sampleNonce(last);
      else if (work.attempts > 1) sampleNonce(last - 1);
    }
    const work = await round({
      ...args,
      onSearchedNonce: sampleNonce,
      onProgress(event) {
        onProgress(event);
        if (event.phase === 'searching') sampleWebGpu(event);
      },
    });
    sampleWebGpu(work);
    return work;
  };
}

export async function runScryptCli(options, runtime = {}) {
  const log = runtime.log ?? console.log;
  if (options.help) { log(helpText); return; }
  const { engine = 'gpu', cpuThreads = DEFAULT_CPU_THREADS, gpuDevices } = options;
  if (!Object.hasOwn(BACKENDS, engine)) throw Error('Choose --engine gpu, cpu, or hybrid.');
  if (engine !== 'cpu' && !DVC_SCRYPT_CLI_BATCHES.includes(options.batchSize)) throw Error(GPU_BATCH_ERROR);
  if (engine !== 'gpu' && (!integer(cpuThreads, MAX_CPU_THREADS) || cpuThreads < 1)) throw Error(CPU_THREADS_ERROR);
  if (gpuDevices !== undefined) checkGpuSelection(engine, gpuDevices);
  const gpuBackend = gpuDevices ? DESKTOP_GPU_BACKEND : BACKENDS.gpu;
  const backend = engine === 'gpu' ? gpuBackend : BACKENDS[engine];
  const desktopSession = gpuDevices && !runtime.mineRound
    ? createDesktopGpuSession(gpuDevices, options.batchSize, { spawnWorker: runtime.spawnGpuWorker }) : null;
  const gpuSession = desktopSession ?? (engine === 'cpu' || runtime.mineRound ? null : createScryptGpuSession());
  const cpuLabel = `CPU with ${cpuThreads} worker${cpuThreads === 1 ? '' : 's'}`;
  const gpuLabel = gpuDevices ? `Direct3D (${gpuDevices.length} selected GPU${gpuDevices.length === 1 ? '' : 's'})` : 'WebGPU';
  const label = { gpu: gpuLabel, cpu: cpuLabel, hybrid: `${gpuLabel} + ${cpuLabel}` }[engine];
  let intaglio;
  try {
    runtime.signal?.throwIfAborted();
    if (options.intaglioEntropy && !options.benchmark) intaglio = await (runtime.openIntaglioFeed ?? startIntaglioFeed)(log);
    const gpuRound = sampleIntaglioWork(runtime.mineRound ?? gpuSession?.mine, intaglio);
    const cpuRound = sampleIntaglioWork(runtime.cpuRound ?? mineScryptCpu, intaglio);
    const mineRound = {
      gpu: gpuRound,
      cpu: args => cpuRound({ ...args, cpuThreads }),
      hybrid: args => mineHybridRound(args, gpuRound, cpuRound, cpuThreads, gpuBackend, Boolean(desktopSession)),
    }[engine];
    return await runWithEngine(options, { ...runtime, log, mineRound, engine, backend, label, checkEngine: desktopSession?.checkHealth });
  } finally {
    intaglio?.close();
    await gpuSession?.close();
  }
}

async function runWithEngine(options, {
  fetcher = fetch, mineRound, engine, backend, label, signal = new AbortController().signal,
  log, wait = waitForRetry, now = Date.now, checkEngine = () => {}, openStratum = openDvcStratum, stratumPassword,
} = {}) {
  const { batchSize, network, address, gpuDevices } = options;
  signal.throwIfAborted();
  if (options.benchmark) {
    const benchmark = await mineRound({
      header: new Uint8Array(80), target: '0'.repeat(63) + '1', cliBatchSize: batchSize,
      signal, maxSeconds: BENCHMARK_SECONDS, onProgress: roundProgress(log),
    });
    signal.throwIfAborted();
    checkEngine();
    if (gpuDevices && benchmark.gpuDevicesCompleted !== gpuDevices.length) {
      throw Error(`The ${label} benchmark ended before every selected GPU completed work.`);
    }
    if (benchmark.backend !== backend || !integer(benchmark.attempts) || benchmark.attempts === 0
        || (engine === 'hybrid' && (benchmark.gpuAttempts === 0 || benchmark.cpuAttempts === 0))) {
      throw Error(`The ${label} benchmark ended before every selected engine completed work.`);
    }
    log(`${label} benchmark finished at ${formattedRate(benchmark)} across ${benchmark.attempts} hashes.`);
    return benchmark;
  }
  if (options.stratum) return runWithStratum(options, { openStratum, stratumPassword, signal, mineRound, backend, label, checkEngine, log, wait });
  const keeper = keeperOrigin(options.keeper);
  if (!Object.hasOwn(SCRYPT_NETWORKS, network) || !RECEIVING_ADDRESS.test(address || '')) throw Error('Choose a Doodleverse network and a public receiving address.');
  async function checkNetwork() {
    const status = await requestKeeper(keeper, 'status', null, signal, fetcher);
    if (status.connected !== true) throw Error('Start the local Doodleverse Keeper before mining.');
    if (status.network !== network || status.genesis !== SCRYPT_NETWORKS[network].genesis) throw Error('The local Keeper is connected to a different Doodleverse network.');
  }
  await checkNetwork();
  const checked = await requestKeeper(keeper, 'check-address', { address }, signal, fetcher);
  if (checked.network !== network) throw Error('Keeper could not verify the receiving address on the selected network.');
  const stopHint = options.stopOnStdin ? 'Use Stop in the launcher.' : 'Press Ctrl+C to stop.';
  const batchLabel = engine === 'cpu' ? '' : ` at ${batchSize} hashes per GPU batch`;
  const miningMessage = `Mining Doodleverse ${network} using ${label}${batchLabel}.`;
  let minerState, retryDelay = RETRY_MS;
  function transition(state, message) {
    if (minerState === state) return;
    minerState = state;
    if (options.statusLines) log(`DVC_MINER_STATUS ${state}`);
    log(`${message} ${stopHint}`);
  }

  while (!signal.aborted) {
    checkEngine();
    let submitted = false;
    try {
      const job = await requestKeeper(keeper, 'job', { address }, signal, fetcher);
      checkEngine();
      const pending = job[JOB_WAIT];
      if (pending) {
        transition(pending.state, pending.message);
        const delay = Math.max(retryDelay, pending.delayMs);
        retryDelay = Math.min(MAX_WAIT_SECONDS * 1000, retryDelay * 2);
        await wait(delay, signal);
        continue;
      }
      checkJob(job, address, network);
      let seconds = Math.min(60, (job.expires - now()) / 1000);
      if (seconds > 0 && minerState && minerState !== 'mining') {
        // This job is newly issued. Verify Keeper's identity again before using
        // it, and deduct the time spent verifying it from its remaining life.
        await checkNetwork();
        checkEngine();
        seconds = Math.min(60, (job.expires - now()) / 1000);
      }
      if (seconds <= 0) { await wait(RETRY_MS, signal); continue; }
      signal.throwIfAborted();
      transition('mining', miningMessage);
      retryDelay = RETRY_MS;
      signal.throwIfAborted();
      const work = await mineRound({
        header: Uint8Array.from(job.header.match(/../g), pair => Number.parseInt(pair, 16)),
        target: job.target, cliBatchSize: batchSize, signal, maxSeconds: seconds,
        onProgress: roundProgress(log),
      });
      signal.throwIfAborted();
      checkEngine();
      if (job.expires <= now()) continue;
      const nonce = logRound(log, job, work, backend, label);
      if (nonce === null) continue;
      if (job.expires <= now()) continue;

      // After posting a candidate, allow the node to acknowledge it even if
      // Ctrl+C arrives. The request timeout bounds this final wait.
      signal.throwIfAborted();
      submitted = true;
      const receipt = await requestKeeper(keeper, 'submit', { id: job.id, nonce }, undefined, fetcher);
      logAcceptedBlock(log, receipt, job);
      if (options.once) return receipt;
    } catch (error) {
      if ((error.keeperRoute === 'job' || error.keeperRoute === 'submit') && (error.status === 409 || error.status === 429)) {
        if (signal.aborted) return;
        checkEngine();
        log(error.status === 409 ? 'Work changed. Requesting a fresh block template.' : 'Keeper is busy. Waiting briefly for more work.');
        await wait(RETRY_MS, signal);
      } else if (!signal.aborted || submitted) throw error;
    }
  }
}

async function runWithStratum(options, { openStratum, stratumPassword, signal, mineRound, backend, label, checkEngine, log, wait }) {
  const { host, port } = parseStratumEndpoint(options.stratum);
  const { address, network, worker } = options;
  addressScript(address, network);
  checkStratumWorker(worker);
  if (typeof stratumPassword !== 'string' || stratumPassword.length < 16 || stratumPassword.length > 128 || /[^!-~]/.test(stratumPassword)) {
    throw Error(`Set ${POOL_SECRET} to the dedicated 16–128 character pool password.`);
  }
  let minerState, retryDelay = RETRY_MS;
  function transition(state, message) {
    if (minerState === state) return;
    minerState = state;
    if (options.statusLines) log(`DVC_MINER_STATUS ${state}`);
    log(message);
  }
  while (!signal.aborted) {
    let pool;
    try {
      transition('waiting-pool', 'Waiting for live work from the LAN DVC pool.');
      pool = await openStratum({ host, port, worker, password: stratumPassword, network, address, signal });
      while (!signal.aborted) {
        checkEngine();
        const job = await pool.nextWork(signal);
        signal.throwIfAborted();
        checkEngine();
        if (!pool.isCurrent(job)) continue;
        transition('mining', `Mining Doodleverse ${network} using ${label} and the LAN DVC pool.`);
        retryDelay = RETRY_MS;
        const changed = new AbortController();
        const watcher = setInterval(() => { if (!pool.isCurrent(job)) changed.abort(); }, 250);
        let work;
        try {
          work = await mineRound({
            header: job.header, target: job.target, cliBatchSize: options.batchSize,
            signal: AbortSignal.any([signal, changed.signal]), maxSeconds: 60, onProgress: roundProgress(log),
          });
        } finally { clearInterval(watcher); }
        signal.throwIfAborted();
        checkEngine();
        if (!pool.isCurrent(job)) continue;
        const nonce = logRound(log, job, work, backend, label);
        if (nonce === null) continue;
        signal.throwIfAborted();
        let receipt;
        try { receipt = await pool.submit(job, nonce); }
        catch (error) {
          if (error.code === 'DVC_STRATUM_STALE') continue;
          if (POOL_RETRY_ERRORS.has(error.code)) {
            throw Object.assign(Error('The pool could not confirm the submission. Check the node before starting another run.'), { code: 'DVC_STRATUM_AMBIGUOUS' });
          }
          throw error;
        }
        logAcceptedBlock(log, receipt, job, 'The LAN DVC pool');
        if (options.once) return receipt;
      }
      return;
    } catch (error) {
      if (!POOL_RETRY_ERRORS.has(error.code)) throw error;
      if (signal.aborted) return;
    } finally {
      await pool?.close();
    }
    transition('waiting-pool', 'Reconnecting to the LAN DVC pool for fresh work.');
    await wait(retryDelay, signal);
    retryDelay = Math.min(MAX_WAIT_SECONDS * 1000, retryDelay * 2);
  }
}

export function watchMinerInput(readable, stop) {
  const reader = readable.getReader();
  let disposed = false;
  const watch = (async () => {
    try { while (!(await reader.read()).done) { /* Only EOF is a stop request. */ } }
    catch { /* A broken input pipe also ends launcher ownership. */ }
    finally {
      reader.releaseLock();
      if (!disposed) stop.abort();
    }
  })();
  return async () => {
    disposed = true;
    await reader.cancel().catch(() => {});
    await watch;
  };
}

async function main(runtime) {
  const stop = new AbortController(), interrupt = () => stop.abort();
  let closeInput;
  runtime.addSignalListener('SIGINT', interrupt);
  try {
    const options = parseScryptCliArgs(runtime.args);
    if (options.stopOnStdin && !options.help) {
      if (runtime.stdin.isTerminal()) throw Error('Redirect standard input to use --stop-on-stdin.');
      closeInput = watchMinerInput(runtime.stdin.readable, stop);
    }
    let stratumPassword;
    if (options.stratum && !options.help) {
      try {
        stratumPassword = runtime.env.get(POOL_SECRET);
        if (stratumPassword !== undefined) runtime.env.delete(POOL_SECRET);
      } catch {
        throw Error(`Allow the miner to read ${POOL_SECRET} when using a LAN DVC pool.`);
      }
    }
    await runScryptCli(options, { signal: stop.signal, stratumPassword });
    if (stop.signal.aborted) logStopped();
    return stop.signal.aborted ? 130 : 0;
  } catch (error) {
    if (stop.signal.aborted && error?.name === 'AbortError') { logStopped(); return 130; }
    console.error(error.message);
    return 1;
  } finally {
    await closeInput?.();
    runtime.removeSignalListener('SIGINT', interrupt);
  }
}

const logStopped = () => console.log('Mining stopped.');
if (import.meta.main) {
  if (globalThis.Deno) Deno.exitCode = await main(Deno);
  else { console.error('Run the command-line miner with the bundled Windows Deno runtime.'); process.exitCode = 1; }
}

// SPDX-License-Identifier: GPL-3.0-only
import { DVC_SCRYPT_CLI_BATCHES, createScryptGpuSession } from '../../keeper/public/dvc-scrypt-miner.mjs';
import { SCRYPT_NETWORKS } from '../../keeper/dvc-scrypt-protocol.mjs';

const DEFAULT_KEEPER = 'http://127.0.0.1:4329';
const REQUEST_TIMEOUT = 12000;
const REPLY_LIMIT = 8192;
const RETRY_MS = 2000;
const BENCHMARK_SECONDS = 30;
const ATOMS_PER_DVC = 100000000n;
const MAX_ATOMS = Number(21000000n * ATOMS_PER_DVC);
const RECEIVING_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,35}$/;
const HEX256 = /^[0-9a-f]{64}$/;
const values = new Map([
  ['--network', 'network'], ['--address', 'address'], ['--keeper', 'keeper'], ['--batch', 'batchSize'],
]);
const switches = new Map([['--benchmark', 'benchmark'], ['--once', 'once'], ['--stop-on-stdin', 'stopOnStdin'], ['--help', 'help'], ['-h', 'help']]);

const helpText = `Doodleverse Scrypt GPU command-line miner

Mine to a public address:
  --network main|test|regtest --address ADDRESS [--once]
  [--keeper http://127.0.0.1:PORT] [--batch 128|256|512]

Benchmark GPU hashing:
  --benchmark [--batch 128|256|512]

Default Keeper is ${DEFAULT_KEEPER}. Default batch size is 128.
Use Ctrl+C to stop. A benchmark runs for up to 30 seconds.
Use --stop-on-stdin to let a launcher stop the miner by closing its input pipe.
`;

function keeperOrigin(value) {
  const match = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(value);
  if (!match || Number(match[1]) > 65535) throw Error('Use a local Keeper URL in the form http://127.0.0.1:PORT.');
  return 'http://127.0.0.1:' + match[1];
}

export function parseScryptCliArgs(args) {
  const options = { keeper: DEFAULT_KEEPER, batchSize: 128, benchmark: false, once: false, stopOnStdin: false, help: false };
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
  if (typeof options.batchSize === 'string') {
    if (!DVC_SCRYPT_CLI_BATCHES.map(String).includes(options.batchSize)) throw Error('Use --batch 128, 256, or 512.');
    options.batchSize = Number(options.batchSize);
  }
  if (options.help) return options;
  if (options.benchmark) {
    if (['network', 'address', 'keeper', 'once'].some(key => seen.has(key))) throw Error('Benchmark mode accepts only --batch and --stop-on-stdin.');
  } else {
    if (!Object.hasOwn(SCRYPT_NETWORKS, options.network)) throw Error('Choose --network main, test, or regtest before mining.');
    if (!RECEIVING_ADDRESS.test(options.address || '')) throw Error('Use --address with a public Doodleverse receiving address.');
    options.keeper = keeperOrigin(options.keeper);
  }
  return options;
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
  if (!response.ok) {
    const detail = typeof data.error === 'string' ? data.error.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 240) : '';
    throw Object.assign(Error(detail || 'Keeper refused the mining request.'), { status: response.status });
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

function checkReceipt(receipt, job) {
  if (receipt.accepted !== true || receipt.network !== job.network || receipt.address !== job.address
      || receipt.height !== job.height || receipt.rewardAtoms !== job.rewardAtoms
      || typeof receipt.hash !== 'string' || !HEX256.test(receipt.hash)) {
    throw Error('Keeper did not return a matching block receipt. Check the node before retrying.');
  }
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

const rate = ({ attempts, elapsedMs }) => (attempts * 1000 / Math.max(1, elapsedMs)).toFixed(2);
function roundProgress(log) {
  let nextReport = 1000;
  return event => {
    if (event.phase !== 'searching' || event.attempts === 0 || event.elapsedMs < nextReport) return;
    log(`${rate(event)} H/s, ${event.attempts} hashes this round`);
    nextReport = event.elapsedMs + 2000;
  };
}

export async function runScryptCli(options, runtime = {}) {
  const session = runtime.mineRound ? null : createScryptGpuSession();
  try { return await runWithGpu(options, { ...runtime, mineRound: runtime.mineRound ?? session.mine }); }
  finally { session?.close(); }
}

async function runWithGpu(options, {
  fetcher = fetch, mineRound, signal = new AbortController().signal,
  log = console.log, wait = waitForRetry, now = Date.now,
} = {}) {
  if (options.help) { log(helpText); return; }
  const { batchSize, network, address } = options;
  if (!DVC_SCRYPT_CLI_BATCHES.includes(batchSize)) throw Error('Use --batch 128, 256, or 512.');
  signal.throwIfAborted();
  if (options.benchmark) {
    const benchmark = await mineRound({
      header: new Uint8Array(80), target: '0'.repeat(63) + '1', cliBatchSize: batchSize,
      signal, maxSeconds: BENCHMARK_SECONDS, onProgress: roundProgress(log),
    });
    signal.throwIfAborted();
    if (benchmark.backend !== 'webgpu' || !integer(benchmark.attempts) || benchmark.attempts === 0) throw Error('The GPU benchmark ended before a search batch completed.');
    log(`WebGPU benchmark finished at ${rate(benchmark)} H/s across ${benchmark.attempts} hashes.`);
    return benchmark;
  }
  const keeper = keeperOrigin(options.keeper);
  if (!Object.hasOwn(SCRYPT_NETWORKS, network) || !RECEIVING_ADDRESS.test(address || '')) throw Error('Choose a Doodleverse network and a public receiving address.');
  const status = await requestKeeper(keeper, 'status', null, signal, fetcher);
  if (status.connected !== true) throw Error('Start the local Doodleverse Keeper before mining.');
  if (status.network !== network || status.genesis !== SCRYPT_NETWORKS[network].genesis) throw Error('The local Keeper is connected to a different Doodleverse network.');
  const checked = await requestKeeper(keeper, 'check-address', { address }, signal, fetcher);
  if (checked.network !== network) throw Error('Keeper could not verify the receiving address on the selected network.');
  const stopHint = options.stopOnStdin ? 'Use Stop in the launcher.' : 'Press Ctrl+C to stop.';
  log(`Mining Doodleverse ${network} using WebGPU with ${batchSize} hashes per batch. ${stopHint}`);

  while (!signal.aborted) {
    let submitted = false;
    try {
      const job = await requestKeeper(keeper, 'job', { address }, signal, fetcher);
      checkJob(job, address, network);
      const seconds = Math.min(60, (job.expires - now()) / 1000);
      if (seconds <= 0) { await wait(RETRY_MS, signal); continue; }
      const work = await mineRound({
        header: Uint8Array.from(job.header.match(/../g), pair => Number.parseInt(pair, 16)),
        target: job.target, cliBatchSize: batchSize, signal, maxSeconds: seconds,
        onProgress: roundProgress(log),
      });
      signal.throwIfAborted();
      if (work.backend !== 'webgpu' || !integer(work.attempts) || work.attempts === 0) throw Error('The GPU round ended before a search batch completed.');
      log(`${rate(work)} H/s, ${work.attempts} hashes for block ${job.height}`);
      if (work.status === 'exhausted') continue;
      if (work.status !== 'found' || !integer(work.nonce, 0xffffffff)) throw Error('WebGPU did not return a valid mining result.');
      if (job.expires <= now()) continue;

      // After posting a candidate, allow the node to acknowledge it even if
      // Ctrl+C arrives. The request timeout bounds this final wait.
      signal.throwIfAborted();
      submitted = true;
      const receipt = await requestKeeper(keeper, 'submit', { id: job.id, nonce: work.nonce }, undefined, fetcher);
      checkReceipt(receipt, job);
      const count = integer(receipt.transactionCount) ? `, ${receipt.transactionCount} transactions` : '';
      const fees = integer(receipt.feesAtoms, receipt.rewardAtoms) ? ` including ${formattedCoins(receipt.feesAtoms)} fees` : '';
      log(`Accepted block ${receipt.height} ${receipt.hash}${count}. Reward ${formattedCoins(receipt.rewardAtoms)}${fees}.`);
      if (options.once) return receipt;
    } catch (error) {
      if (error.status === 409 || error.status === 429) {
        if (signal.aborted) return;
        log(error.status === 409 ? 'Work changed. Requesting a fresh block template.' : 'Keeper is busy. Waiting briefly for more work.');
        await wait(RETRY_MS, signal);
      } else if (!signal.aborted || submitted) throw error;
    }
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
    await runScryptCli(options, { signal: stop.signal });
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
  else { console.error('Run the command-line miner with Deno and WebGPU enabled.'); process.exitCode = 1; }
}

// SPDX-License-Identifier: GPL-3.0-only
import { createConnection, isIPv4 } from 'node:net';
import { addressScript, scryptProofValue, sha256d, SCRYPT_NETWORKS, targetFromBits } from '../../keeper/dvc-scrypt-protocol.mjs';

const maxAtoms = 2_100_000_000_000_000n;
const maxLine = 4096;
const maxJobAge = 120_000;
const waitForJobMs = 35_000;
const replyTimeoutMs = 12_000;
const socketIdleMs = 60_000;
const retryableSocketErrors = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'EHOSTDOWN',
  'ENETDOWN', 'ENETRESET', 'ENETUNREACH', 'ENOTCONN',
]);
const coinbaseInput = Buffer.from('0100000001' + '00'.repeat(32) + 'ffffffff', 'hex');
const coinbaseSuffix = Buffer.from('03445643ffffffff', 'hex');
const failure = (code, message) => Object.assign(new Error(message), { code: 'DVC_STRATUM_' + code });
const protocolError = () => failure('PROTOCOL', 'The pool sent an invalid Doodleverse Stratum response.');
const disconnected = () => failure('CONNECTION', 'The DVC pool connection closed.');
const stale = () => failure('STALE', 'The pool moved on to another job. Waiting for fresh work.');
const ambiguous = () => failure('AMBIGUOUS', 'The pool could not confirm the submission. Check the node before starting another run.');
const waitingForWork = () => failure('WAIT', 'The pool is waiting for fresh Doodleverse Core work.');
const uint32 = value => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff;
const fixedHex = (value, bytes) => typeof value === 'string' && value.length === bytes * 2 && /^[0-9a-f]+$/i.test(value);
const boundedHex = (value, maxBytes) => typeof value === 'string' && value.length > 0 && value.length <= maxBytes * 2 && /^(?:[0-9a-f]{2})+$/i.test(value);

function socketFailure(error) {
  if (retryableSocketErrors.has(error?.code)) return disconnected();
  if (error?.name === 'NotCapable' || ['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'].includes(error?.code)) {
    return failure('CONFIG', 'The miner is not permitted to connect to this LAN DVC pool. Check the launcher’s network settings.');
  }
  return failure('NETWORK', 'The miner could not open or maintain the LAN DVC pool socket.');
}

export function isLocalDvcStratumHost(host) {
  if (typeof host !== 'string' || !isIPv4(host)) return false;
  const [first, second] = host.split('.').map(Number);
  return host === '127.0.0.1' || first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function measureCoinbase(prefix, suffix, network, expectedScript) {
  if (prefix.length < 48 || !prefix.subarray(0, 41).equals(coinbaseInput) || !suffix.subarray(0, 8).equals(coinbaseSuffix)) throw protocolError();
  const scriptLength = prefix[41];
  const heightOpcode = prefix[42];
  let height;
  let heightSize = 1;
  if (heightOpcode >= 0x51 && heightOpcode <= 0x60) {
    height = heightOpcode - 0x50;
  } else {
    if (heightOpcode < 1 || heightOpcode > 4 || prefix.length < 48 + heightOpcode) throw protocolError();
    heightSize += heightOpcode;
    const last = prefix[42 + heightOpcode];
    if (last >= 0x80 || (heightOpcode > 1 && last === 0 && prefix[41 + heightOpcode] < 0x80)) throw protocolError();
    height = prefix.readUIntLE(43, heightOpcode);
    if (height < 17) throw protocolError();
  }
  // The split has four bytes of pool salt before the two four-byte extranonces.
  if (prefix.length !== 47 + heightSize || prefix[42 + heightSize] !== 12 || scriptLength !== heightSize + 17) throw protocolError();
  if (suffix[8] !== (height === 1 ? 2 : 1)) throw protocolError();
  let offset = 9;
  const readOutput = () => {
    if (offset + 9 > suffix.length) throw protocolError();
    const amount = suffix.readBigUInt64LE(offset);
    const size = suffix[offset + 8];
    offset += 9;
    if (offset + size > suffix.length || amount > maxAtoms) throw protocolError();
    const script = suffix.subarray(offset, offset + size);
    offset += size;
    return { amount, script };
  };
  const payout = readOutput();
  if (!payout.script.equals(expectedScript)) throw failure('IDENTITY', 'The pool job pays a different DVC receiving address.');
  if (height === 1) {
    const founder = readOutput();
    if (founder.amount !== 100_000_000_000_000n || founder.script.toString('hex') !== SCRYPT_NETWORKS[network].founder) throw protocolError();
  }
  if (offset + 4 !== suffix.length || suffix.readUInt32LE(offset) !== 0) throw protocolError();
  return { height, rewardAtoms: Number(payout.amount) };
}

function parseWork(parameters, network, expectedScript) {
  if (!Array.isArray(parameters) || parameters.length !== 9) throw protocolError();
  const [id, previous, first, last, merkle, versionHex, bits, timeHex, clean] = parameters;
  if (!fixedHex(id, 8) || !fixedHex(previous, 32) || !boundedHex(first, 64) || !boundedHex(last, 128)
    || !Array.isArray(merkle) || merkle.length > 14 || !merkle.every(hash => fixedHex(hash, 32))
    || !fixedHex(versionHex, 4) || !fixedHex(bits, 4) || !fixedHex(timeHex, 4) || typeof clean !== 'boolean') throw protocolError();
  const version = Number.parseInt(versionHex, 16);
  const time = Number.parseInt(timeHex, 16);
  if ((version >>> 16) !== 0x4456 || (version & 0x100) || time === 0) throw protocolError();
  let target;
  try { target = targetFromBits(bits.toLowerCase()); } catch { throw protocolError(); }
  const targetLimit = (1n << (network === 'regtest' ? 255n : 240n)) - 1n;
  if (BigInt('0x' + target) > targetLimit) throw protocolError();
  const previousBytes = Buffer.from(previous, 'hex').swap32();
  const tip = Buffer.from(previousBytes).reverse().toString('hex');
  const prefix = Buffer.from(first, 'hex');
  const suffix = Buffer.from(last, 'hex');
  const { height, rewardAtoms } = measureCoinbase(prefix, suffix, network, expectedScript);
  if (height === 1 && tip !== SCRYPT_NETWORKS[network].genesis) throw protocolError();
  return {
    id: id.toLowerCase(), previousBytes, tip, prefix, suffix, version, time, timeHex: timeHex.toLowerCase(),
    bits: Number.parseInt(bits, 16), target, merkle: merkle.map(hash => Buffer.from(hash, 'hex')),
    height, rewardAtoms, received: performance.now(),
  };
}

function makeHeader(template, extraNonce1, extraNonce2) {
  const coinbase = Buffer.concat([template.prefix, extraNonce1, extraNonce2, template.suffix]);
  const root = template.merkle.reduce((hash, branch) => sha256d(Buffer.concat([hash, branch])), sha256d(coinbase));
  const header = Buffer.alloc(80);
  header.writeUInt32LE(template.version, 0);
  template.previousBytes.copy(header, 4);
  root.copy(header, 36);
  header.writeUInt32LE(template.time, 68);
  header.writeUInt32LE(template.bits, 72);
  return header;
}

export async function openDvcStratum({ host, port, worker, password, network, address, signal }) {
  if (!isLocalDvcStratumHost(host) || !Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw failure('CONFIG', 'Use a private LAN IPv4 address and TCP port for the DVC pool.');
  }
  if (!Object.hasOwn(SCRYPT_NETWORKS, network)) throw failure('CONFIG', 'Select the Doodleverse network before connecting.');
  const payoutScript = addressScript(address, network);
  if (typeof worker !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(worker) || typeof password !== 'string' || !/^[!-~]{16,128}$/.test(password)) {
    throw failure('CONFIG', 'Use the configured pool worker and dedicated 16–128 character password.');
  }
  signal?.throwIfAborted();

  let socket;
  try { socket = createConnection({ host, port }); } catch (error) { throw socketFailure(error); }
  let connectWaiting, workWaiting, pending, terminal, current, extraNonce1;
  let nextRequestId = 0;
  let extraNonceCounter = 0;
  let buffer = '';
  let frames = 0;
  let frameWindow = performance.now();
  const minedJobs = new WeakMap();
  const socketClosed = new Promise(resolve => socket.once('close', resolve));

  function stop(error = disconnected()) {
    if (terminal) return;
    terminal = error;
    current = undefined;
    socket.destroy();
    connectWaiting?.(error);
    workWaiting?.(error);
    if (pending) pending.finish(pending.submission ? ambiguous() : error);
  }

  function receive(line) {
    const frame = JSON.parse(line);
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw protocolError();
    if (frame.id === null && frame.method === 'mining.notify') {
      current = parseWork(frame.params, network, payoutScript);
      workWaiting?.();
      return;
    }
    if (frame.id === null && frame.method === 'mining.set_difficulty') {
      // Rental shares use a pool difficulty. The desktop searches against the
      // block target encoded in the DVC job's nBits, including easy networks.
      if (!Array.isArray(frame.params) || frame.params.length !== 1 || !Number.isFinite(frame.params[0]) || frame.params[0] <= 0) throw protocolError();
      return;
    }
    if (!pending || frame.id !== pending.id || !Object.hasOwn(frame, 'result')
      || !(frame.error === null || (Array.isArray(frame.error) && Number.isSafeInteger(frame.error[0])))) throw protocolError();
    pending.finish(undefined, { result: frame.result, error: frame.error, snapshot: current });
  }

  socket.setNoDelay();
  socket.setEncoding('utf8');
  socket.on('error', error => stop(socketFailure(error)));
  socket.on('close', () => stop(disconnected()));
  socket.on('timeout', () => stop(failure('CONNECTION', 'The LAN DVC pool stopped sending work.')));
  socket.on('data', chunk => {
    buffer += chunk;
    while (!terminal) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) {
        if (buffer.length > maxLine) stop(protocolError());
        return;
      }
      const now = performance.now();
      if (now - frameWindow >= 1000) { frameWindow = now; frames = 0; }
      if (newline > maxLine || ++frames > 128) { stop(protocolError()); return; }
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try { receive(line); }
      catch (error) { stop(error.code?.startsWith('DVC_STRATUM_') ? error : protocolError()); }
    }
  });
  const connected = new Promise((resolve, reject) => {
    const timer = setTimeout(() => stop(failure('CONNECTION', 'The DVC pool did not accept a connection in time.')), replyTimeoutMs);
    const finish = error => {
      clearTimeout(timer);
      connectWaiting = undefined;
      if (error) reject(error); else resolve();
    };
    connectWaiting = finish;
    socket.once('connect', () => finish());
  });

  function request(method, params, submission = false) {
    if (terminal) return Promise.reject(terminal);
    if (pending) return Promise.reject(protocolError());
    return new Promise((resolve, reject) => {
      const id = ++nextRequestId;
      const timer = setTimeout(() => stop(failure('CONNECTION', 'The DVC pool response timed out.')), replyTimeoutMs);
      pending = { id, submission, finish(error, message) {
        clearTimeout(timer);
        pending = undefined;
        if (error) reject(error); else resolve(message);
      } };
      try { socket.write(JSON.stringify({ id, method, params }) + '\n'); }
      catch (error) { stop(socketFailure(error)); }
    });
  }

  function waitForWork(waitSignal) {
    if (workWaiting) return Promise.reject(protocolError());
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(waitingForWork()), waitForJobMs);
      const abort = () => finish(waitSignal.reason ?? new DOMException('Mining stopped.', 'AbortError'));
      const finish = error => {
        clearTimeout(timeout);
        waitSignal?.removeEventListener('abort', abort);
        workWaiting = undefined;
        if (error) reject(error); else resolve();
      };
      workWaiting = finish;
      waitSignal?.addEventListener('abort', abort, { once: true });
      if (waitSignal?.aborted) abort();
    });
  }

  const isFresh = template => Boolean(template && performance.now() - template.received < maxJobAge);
  const isCurrent = job => !terminal && isFresh(current) && current === minedJobs.get(job)?.template;

  async function nextWork(workSignal) {
    workSignal?.throwIfAborted();
    if (terminal) throw terminal;
    while (!isFresh(current)) {
      await waitForWork(workSignal);
      workSignal?.throwIfAborted();
      if (terminal) throw terminal;
    }
    if (!uint32(extraNonceCounter)) throw failure('CONNECTION', 'The DVC pool connection has exhausted its work range.');
    const extraNonce2 = Buffer.alloc(4);
    extraNonce2.writeUInt32BE(extraNonceCounter++);
    const header = makeHeader(current, extraNonce1, extraNonce2);
    const { id, target, height, rewardAtoms } = current;
    const nonceHex = extraNonce2.toString('hex');
    const job = { id: `${id}:${nonceHex}`, header: new Uint8Array(header), target, height, rewardAtoms, address, network, transactionCount: null, feesAtoms: null };
    minedJobs.set(job, { template: current, header, nonceHex });
    return job;
  }

  async function submit(job, nonce) {
    if (!isCurrent(job)) throw stale();
    if (!uint32(nonce)) throw failure('PROOF', 'The miner returned an invalid DVC nonce.');
    const { header, template, nonceHex } = minedJobs.get(job);
    header.writeUInt32LE(nonce, 76);
    if (scryptProofValue(header) > BigInt('0x' + template.target)) throw failure('PROOF', 'The miner proof does not satisfy the DVC network target.');
    current = undefined;
    const response = await request('mining.submit', [worker, template.id, nonceHex, template.timeHex, nonce.toString(16).padStart(8, '0')], true);
    if (response.error?.[0] === 21) throw stale();
    if (response.error?.[2] === 'block-unconfirmed') {
      const error = ambiguous();
      stop(error);
      throw error;
    }
    if (response.error || response.result !== true) throw failure('REJECTED', 'The DVC pool rejected the submitted block.');
    return { accepted: true, hash: sha256d(header).reverse().toString('hex'), height: template.height,
      rewardAtoms: template.rewardAtoms, address, network, transactionCount: null, feesAtoms: null, maturity: 30 };
  }

  const abortOpen = () => stop(signal.reason ?? new DOMException('Mining stopped.', 'AbortError'));
  signal?.addEventListener('abort', abortOpen, { once: true });
  try {
    await connected;
    const subscription = await request('mining.subscribe', ['Doodleverse Windows Miner']);
    if (subscription.error || !Array.isArray(subscription.result) || !Array.isArray(subscription.result[0])
      || !subscription.result[0].some(item => Array.isArray(item) && item[0] === 'mining.notify')
      || !fixedHex(subscription.result[1], 4) || subscription.result[2] !== 4) throw protocolError();
    extraNonce1 = Buffer.from(subscription.result[1], 'hex');
    const authorization = await request('mining.authorize', [worker, password]);
    if (authorization.error?.[0] === 20) throw waitingForWork();
    if (authorization.error || authorization.result !== true) throw failure('AUTH', 'The DVC pool rejected the worker name or password.');
    const { result: status, error: statusError, snapshot } = await request('dvc.status', []);
    if (statusError?.[2] === 'work-unavailable') throw waitingForWork();
    if (statusError || !status || status.protocol !== 'dvc-stratum-v1') throw failure('PROTOCOL', 'The pool needs an update that supports DVC status.');
    if (status.network !== network || status.genesis !== SCRYPT_NETWORKS[network].genesis || status.address !== address) {
      throw failure('IDENTITY', 'The pool network, genesis, or DVC payout address does not match this miner.');
    }
    if (status.mode === 'verify') throw failure('VERIFY_ONLY', 'The DVC pool is in verification mode. Select live mode on the pool before mining.');
    if (status.mode !== 'live' || !snapshot || status.jobId !== snapshot.id || status.height !== snapshot.height || status.tip !== snapshot.tip) throw protocolError();
    signal?.throwIfAborted();
    if (terminal) throw terminal;
    socket.setTimeout(socketIdleMs);
    return Object.freeze({
      status: Object.freeze({ network, genesis: status.genesis, address, mode: 'live', height: status.height, tip: status.tip }),
      isCurrent, nextWork, submit,
      close() { stop(); return socketClosed; },
    });
  } catch (error) {
    stop(error);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortOpen);
  }
}

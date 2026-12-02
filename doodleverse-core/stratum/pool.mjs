// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:net';
import { addressScript, scryptBlockBody, sha256d, SCRYPT_NETWORKS } from '../../keeper/dvc-scrypt-protocol.mjs';
import { verifyScryptCoreIdentity } from '../../keeper/dvc-scrypt-node.mjs';
import { buildStratumJob, checkStratumProof, EXTRANONCE_BYTES, NICEHASH_SCRYPT_DIFFICULTY, scryptShareTarget } from './work.mjs';

const maxSessions = 32;
const maxLine = 4096;
const maxJobs = 8;
const maxSharesPerJob = 8192;
const jobAgeMs = 120_000;
const jobRenewalMs = 20_000;
const hashText = value => createHash('sha256').update(value).digest();
const validHex = (value, size) => typeof value === 'string' && value.length === size * 2 && /^[0-9a-f]+$/i.test(value);
const validId = id => id === null || id === undefined || Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 64);

function rateLimit(perSecond, now) {
  let remaining = perSecond;
  let started = now();
  return () => {
    const elapsed = now() - started;
    if (elapsed >= 1000 || elapsed < 0) {
      started = now();
      remaining = perSecond;
    }
    if (remaining <= 0) return false;
    remaining--;
    return true;
  };
}

export function createSoloPool({
  rpc, network, address, worker, password, difficulty = NICEHASH_SCRYPT_DIFFICULTY,
  submitBlocks = false, log = () => {}, now = Date.now, pollMs = 3000,
}) {
  if (typeof rpc !== 'function') throw new Error('Configure the pool with a private Core RPC connection.');
  if (!['main', 'test', 'regtest'].includes(network)) throw new Error('Select the exact Doodleverse pool network.');
  if (typeof submitBlocks !== 'boolean') throw new Error('Choose verify-only or live submissions explicitly.');
  addressScript(address, network);
  if (typeof worker !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(worker)) throw new Error('Configure a Stratum worker name.');
  if (typeof password !== 'string' || !/^[!-~]{16,128}$/.test(password)) throw new Error('Configure a dedicated 16–128 character Stratum password.');
  const shareTarget = scryptShareTarget(difficulty);
  if (network === 'main' && difficulty < NICEHASH_SCRYPT_DIFFICULTY) throw new Error('The mainnet port requires NiceHash Scrypt difficulty of at least 50000.');
  const passwordHash = hashText(password);

  const sessions = new Set();
  const jobs = new Map();
  const canVerifyShare = rateLimit(256, now);
  let nextExtranonce = randomBytes(EXTRANONCE_BYTES).readUInt32BE();
  let current;
  let workRevision = 0;
  let workStatus;
  let lastAuthorized = -Infinity;
  let refreshing;
  let submitting = false;
  let timer;
  let closed = false;

  function reportWorkStatus(key, message) {
    if (workStatus === key) return;
    workStatus = key;
    log(message);
  }

  function retireJobs() {
    workRevision++;
    jobs.clear();
    current = undefined;
  }

  function send(session, message) {
    if (session.socket.destroyed || session.socket.writableEnded) return;
    if (session.socket.writableLength > 16_384) {
      session.socket.destroy();
      return;
    }
    session.socket.write(JSON.stringify(message) + '\n');
  }

  function reply(session, id, result, error = null) {
    send(session, { id: id ?? null, result, error });
  }

  function reject(session, id, code, message, data = null) {
    reply(session, id, false, [code, message, data]);
  }

  function notify(session, job, clean) {
    send(session, { id: null, method: 'mining.notify', params: [...job.notify, clean] });
  }

  async function refreshWork(revision) {
    try {
      await verifyScryptCoreIdentity(rpc, network);
      if (closed || submitting || workRevision !== revision) return;
      const template = await rpc('getblocktemplate', [{ rules: ['segwit'] }]);
      if (closed || submitting || workRevision !== revision) return;
      const next = buildStratumJob(template, address, network, now());
      const clean = !current || current.work.previous !== next.work.previous || current.work.height !== next.work.height
        || current.notify[5] !== next.notify[5] || current.notify[6] !== next.notify[6];
      const sameTransactions = !clean && current.notify[4].join(',') === next.notify[4].join(',') && current.work.reward === next.work.reward;
      if (sameTransactions && next.created - current.created < jobRenewalMs) return;
      if (clean) jobs.clear();
      for (const [id, job] of jobs) {
        if (now() - job.created >= jobAgeMs) jobs.delete(id);
      }
      if (jobs.size >= maxJobs) jobs.delete(jobs.keys().next().value);
      current = next;
      jobs.set(next.id, next);
      reportWorkStatus(`${next.work.height}/${next.work.previous}`, `DVC Stratum job ready at height ${next.work.height}.`);
      for (const session of sessions) {
        if (session.authorized) notify(session, next, clean);
      }
    } catch (error) {
      if (closed || submitting || workRevision !== revision) return;
      retireJobs();
      const reason = error.rpcCode === -9 ? 'Core has no peers' : error.rpcCode === -10 ? 'Core is syncing' : 'Core work is unavailable';
      reportWorkStatus(reason, `DVC Stratum waiting for jobs (${reason}).`);
      // Stratum v1 has no pause message. Disconnect so clients do not mine an old job.
      for (const session of sessions) {
        if (session.authorized) session.socket.destroy();
      }
    }
  }

  function refresh() {
    if (closed || submitting) return Promise.resolve();
    refreshing ??= refreshWork(workRevision).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  function authorize(session, id, params) {
    if (!session.extranonce) return reject(session, id, 25, 'Subscribe before authorizing.');
    const [name, secret] = params;
    if (name !== worker || typeof secret !== 'string' || !timingSafeEqual(hashText(secret), passwordHash)) {
      reject(session, id, 24, 'Worker credentials were rejected.');
      session.socket.end();
      return;
    }
    if (!current || now() - current.created >= jobAgeMs) {
      reject(session, id, 20, 'Pool is waiting for fresh Core work.');
      session.socket.end();
      return;
    }
    reply(session, id, true);
    if (session.authorized) return;
    session.authorized = true;
    clearTimeout(session.authDeadline);
    session.socket.setTimeout(180_000);
    send(session, { id: null, method: 'mining.set_difficulty', params: [difficulty] });
    notify(session, current, true);
    if (now() - lastAuthorized >= 1000) {
      lastAuthorized = now();
      log('DVC Stratum worker authorized.');
    }
  }

  function status(session, id) {
    if (!session.authorized) return reject(session, id, 24, 'Authorize this worker before requesting pool status.');
    if (!current || now() - current.created >= jobAgeMs) return reject(session, id, 20, 'Pool is waiting for fresh Core work.', 'work-unavailable');
    session.dvcStatus = true;
    reply(session, id, {
      protocol: 'dvc-stratum-v1', network, genesis: SCRYPT_NETWORKS[network].genesis, address,
      mode: submitBlocks ? 'live' : 'verify', jobId: current.id, height: current.work.height, tip: current.work.previous,
    });
  }

  function unconfirmedBlock(session, id) {
    reject(session, id, 20, 'Block status is unconfirmed. Wait for fresh work.', session.dvcStatus ? 'block-unconfirmed' : null);
  }

  async function submitBlock(session, id, job, header, coinbase) {
    submitting = true;
    // Retire all jobs before checking the tip and sending one block. An unclear
    // acknowledgement always requires new work, never an automatic replay.
    retireJobs();
    try {
      if (await rpc('getbestblockhash') !== job.work.previous) return reject(session, id, 21, 'The Core tip changed. Wait for fresh work.');
      if (closed) return;
      const hash = sha256d(header).reverse().toString('hex');
      const block = Buffer.concat([header, scryptBlockBody(job.work, coinbase)]).toString('hex');
      if (await rpc('submitblock', [block]) !== null) return reject(session, id, 21, 'Core rejected the block. Wait for fresh work.');
      const confirmed = await rpc('getblockheader', [hash]);
      if (confirmed?.hash !== hash || confirmed?.height !== job.work.height || !Number.isSafeInteger(confirmed?.confirmations) || confirmed.confirmations < 1) {
        return unconfirmedBlock(session, id);
      }
      log(`DVC Stratum block accepted at height ${job.work.height}: ${hash}.`);
      reply(session, id, true);
    } catch {
      log('DVC Stratum could not confirm the block submission. Requesting fresh work.');
      unconfirmedBlock(session, id);
    } finally {
      submitting = false;
      await refresh();
    }
  }

  function submitShare(session, id, params) {
    const [name, jobId, extranonce2, timeHex, nonceHex] = params;
    if (!session.authorized || name !== worker) return reject(session, id, 24, 'Authorize this worker before submitting.');
    if (params.length !== 5 || !validHex(jobId, 8) || !validHex(extranonce2, EXTRANONCE_BYTES) || !validHex(timeHex, 4) || !validHex(nonceHex, 4)) {
      return reject(session, id, 20, 'Invalid Stratum share fields.');
    }
    const job = jobs.get(jobId.toLowerCase());
    if (!job || now() - job.created >= jobAgeMs) return reject(session, id, 21, 'Unknown or stale job.');
    const time = Number.parseInt(timeHex, 16);
    const nonce = Number.parseInt(nonceHex, 16);
    if (time < job.time || time > Math.max(job.time, Math.floor(now() / 1000)) + 120) return reject(session, id, 20, 'Share time is outside the job window.');
    const shareId = `${session.extranonce.toString('hex')}/${extranonce2.toLowerCase()}/${time}/${nonce}`;
    if (job.shares.has(shareId)) return reject(session, id, 22, 'Duplicate share.');
    if (job.shares.size >= maxSharesPerJob || !canVerifyShare()) return reject(session, id, 20, 'Share verification limit reached.');
    job.shares.add(shareId);
    const { proof, header, coinbase } = checkStratumProof(job, session.extranonce, extranonce2, time, nonce);
    const isBlock = proof <= job.blockTarget;
    if (!isBlock && proof > shareTarget) return reject(session, id, 23, 'Low difficulty share.');
    if (isBlock && submitBlocks) {
      void submitBlock(session, id, job, header, coinbase);
      return;
    }
    reply(session, id, true);
  }

  function handle(session, message) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || !validId(message.id) || typeof message.method !== 'string') {
      session.socket.destroy();
      return;
    }
    const { id, method, params = [] } = message;
    if (!Array.isArray(params) || params.length > 8) return reject(session, id, 20, 'Invalid Stratum request parameters.');
    switch (method) {
      case 'mining.configure': {
        const names = params[0];
        if (!Array.isArray(names) || names.length > 8 || !names.every(name => typeof name === 'string' && /^[a-z0-9-]{1,32}$/.test(name))) {
          return reject(session, id, 20, 'Invalid Stratum extensions.');
        }
        return reply(session, id, Object.fromEntries(names.map(name => [name, false])));
      }
      case 'mining.subscribe':
        if (!session.extranonce) {
          session.extranonce = Buffer.alloc(EXTRANONCE_BYTES);
          session.extranonce.writeUInt32BE(nextExtranonce);
          nextExtranonce = (nextExtranonce + 1) >>> 0;
        }
        return reply(session, id, [[['mining.set_difficulty', session.id], ['mining.notify', session.id]], session.extranonce.toString('hex'), EXTRANONCE_BYTES]);
      case 'mining.extranonce.subscribe':
        return reply(session, id, Boolean(session.extranonce));
      case 'mining.authorize':
        return authorize(session, id, params);
      case 'dvc.status':
        return status(session, id);
      case 'mining.submit':
        return submitShare(session, id, params);
      case 'mining.suggest_difficulty':
      case 'mining.suggest_target':
        return reply(session, id, false);
      default:
        return reject(session, id, 20, 'Unsupported Stratum method.');
    }
  }

  const server = createServer(socket => {
    if (sessions.size >= maxSessions) return socket.destroy();
    const session = { socket, id: randomBytes(8).toString('hex'), authorized: false };
    const canRead = rateLimit(128, now);
    let pending = '';
    session.authDeadline = setTimeout(() => socket.destroy(), 15_000);
    session.authDeadline.unref();
    sessions.add(session);
    socket.setEncoding('utf8');
    socket.setNoDelay();
    socket.on('timeout', () => socket.destroy());
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(session.authDeadline);
      sessions.delete(session);
    });
    socket.on('data', chunk => {
      pending += chunk;
      while (!socket.destroyed && !socket.writableEnded) {
        const end = pending.indexOf('\n');
        if (end === -1) {
          if (pending.length > maxLine) socket.destroy();
          return;
        }
        if (end > maxLine || !canRead()) return socket.destroy();
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        if (!line) continue;
        try {
          handle(session, JSON.parse(line));
        } catch {
          socket.destroy();
        }
      }
    });
  });

  return {
    refresh,
    listen({ host = '127.0.0.1', port = 39474 } = {}) {
      return new Promise((resolve, rejectListen) => {
        server.once('error', rejectListen);
        server.listen({ host, port, backlog: maxSessions }, () => {
          server.off('error', rejectListen);
          timer = setInterval(() => void refresh(), pollMs);
          void refresh();
          resolve(server.address());
        });
      });
    },
    close() {
      closed = true;
      clearInterval(timer);
      for (const session of sessions) session.socket.destroy();
      return server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
    },
  };
}

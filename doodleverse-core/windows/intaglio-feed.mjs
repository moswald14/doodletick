// SPDX-License-Identifier: GPL-3.0-only
import { Buffer } from 'node:buffer';
import { scryptSync } from 'node:crypto';
import { createServer } from 'node:http';

const HOST = '127.0.0.1';
const PORT = 4338;
const SAMPLE_INTERVAL_MS = 1_000;
const SAMPLE_LIFETIME_MS = 120_000;
const HEX256 = /^[0-9a-f]{64}$/;

export async function startIntaglioFeed(log, { port = PORT, now = () => performance.now() } = {}) {
  let latest, updated = -Infinity, lastAttempt = -Infinity;
  const server = createServer({
    maxHeaderSize: 4096, headersTimeout: 3000, requestTimeout: 3000, keepAliveTimeout: 1000,
  }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Connection', 'close');
    if (request.headers.host !== `${HOST}:${server.address()?.port}` || request.headers.origin !== undefined) {
      response.writeHead(403).end('{}');
    } else if (request.url !== '/v1/dither') {
      response.writeHead(404).end('{}');
    } else if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end('{}');
    } else if (!latest || now() - updated >= SAMPLE_LIFETIME_MS) {
      response.writeHead(503).end('{}');
    } else {
      response.end(JSON.stringify(latest));
    }
  });
  server.maxConnections = 8;
  server.setTimeout(5000, socket => socket.destroy());
  const listening = await new Promise(resolve => {
    server.on('error', () => resolve(false));
    try { server.listen(port, HOST, () => resolve(true)); }
    catch { resolve(false); }
  });
  if (!listening) {
    log('The Intaglio link could not open. Mining can continue.');
    return null;
  }
  log('Intaglio link ready. Waiting for a rejected Scrypt proof.');
  return {
    port: server.address().port,
    sample(header, target, nonce) {
      const time = now();
      if (time - lastAttempt < SAMPLE_INTERVAL_MS) return;
      lastAttempt = time;
      if (!(header instanceof Uint8Array) || header.length !== 80 || typeof target !== 'string' || !HEX256.test(target)
          || /^0+$/.test(target) || !Number.isSafeInteger(nonce) || nonce < 0 || nonce > 0xffffffff) return;
      try {
        // This nonce was searched by the miner. Recompute just the sampled digest
        // and compare it in the same big-endian order as Core's target.
        const proof = Buffer.from(header);
        proof.writeUInt32LE(nonce, 76);
        const hash = scryptSync(proof, proof, 32, { N: 1024, r: 1, p: 1 }).reverse().toString('hex');
        if (hash <= target || (latest?.hash === hash && latest.target === target)) return;
        latest = { format: 'doodleverse-failed-scrypt-v1', session: 'mining', hash, target };
        updated = time;
      } catch {
        // An unavailable art sample must never interrupt mining or submission.
      }
    },
    close() {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

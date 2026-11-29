// SPDX-License-Identifier: GPL-3.0-only
import { scryptSync } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { parentPort, workerData } from 'node:worker_threads';

const { header: source, target: threshold, startNonce, endNonce, deadline, counters, index } = workerData;
const header = Buffer.from(source);
const target = Buffer.from(threshold, 'hex');
const attempts = new Int32Array(counters);
const params = { N: 1024, r: 1, p: 1 };

let candidate = null;
for (let nonce = startNonce; nonce < endNonce && Date.now() < deadline; nonce++) {
  header.writeUInt32LE(nonce, 76);
  // Core treats the raw Scrypt digest as a little-endian uint256.
  const digest = scryptSync(header, header, 32, params);
  Atomics.add(attempts, index, 1);
  if (digest.reverse().compare(target) <= 0) {
    candidate = nonce;
    break;
  }
}
parentPort.postMessage(candidate);

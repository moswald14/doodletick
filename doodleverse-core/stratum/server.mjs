// SPDX-License-Identifier: GPL-3.0-only
import { readFile, stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { createCoreRpc } from '../../keeper/dvc-scrypt-node.mjs';
import { createSoloPool } from './pool.mjs';
import { NICEHASH_SCRYPT_DIFFICULTY } from './work.mjs';

async function readPassword(path) {
  try {
    if (!path) throw new Error();
    const info = await stat(path);
    if (!info.isFile() || info.size > 130) throw new Error();
    return (await readFile(path, 'utf8')).replace(/\r?\n$/, '');
  } catch {
    throw new Error('Set DVC_STRATUM_PASSWORD_FILE to a readable file containing only the worker password.');
  }
}

try {
  const config = process.env;
  const network = config.DVC_CORE_NETWORK;
  const host = config.DVC_STRATUM_HOST ?? '127.0.0.1';
  const port = Number(config.DVC_STRATUM_PORT ?? 39474);
  const mode = config.DVC_STRATUM_SUBMIT ?? 'verify';
  const difficulty = Number(config.DVC_STRATUM_DIFFICULTY ?? NICEHASH_SCRYPT_DIFFICULTY);
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Set an IP address and valid TCP port for DVC Stratum.');
  if (!['verify', 'live'].includes(mode)) throw new Error('DVC_STRATUM_SUBMIT must be verify or live.');
  if (!config.DVC_CORE_RPC_URL || !config.DVC_CORE_RPC_COOKIE) throw new Error('Set the local Core RPC URL and cookie file.');
  const pool = createSoloPool({
    rpc: createCoreRpc({ url: config.DVC_CORE_RPC_URL, cookieFile: config.DVC_CORE_RPC_COOKIE }),
    network, address: config.DVC_STRATUM_ADDRESS, worker: config.DVC_STRATUM_WORKER,
    password: await readPassword(config.DVC_STRATUM_PASSWORD_FILE),
    difficulty, submitBlocks: mode === 'live', log: console.log,
  });
  await pool.listen({ host, port });
  console.log(`DVC Stratum listening on TCP ${port} at ${host} (${network}, ${mode}).`);
  const stop = () => void pool.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  console.error(`DVC Stratum startup failed: ${error.message}`);
  process.exitCode = 1;
}

// SPDX-License-Identifier: GPL-3.0-only
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { addressScript } from './keeper/dvc-scrypt-protocol.mjs';
import { parseStrictJSON } from './keeper/public/dvc-core.mjs';

const MAX_BYTES = 256;
const HA_USER_ID = /^[0-9a-f]{32}$/i;

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) {
      req.resume();
      throw Error('Request exceeded its limit.');
    }
    chunks.push(chunk);
  }
  return parseStrictJSON(Buffer.concat(chunks).toString('utf8'), { maxBytes: MAX_BYTES });
}

async function loadAddress(file, network) {
  const handle = await open(file, 'r').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES) throw Error('Invalid saved mining address.');
    const state = parseStrictJSON(await handle.readFile('utf8'), { maxBytes: MAX_BYTES });
    if (state.network !== network) throw Error('Invalid saved mining network.');
    if (state.address !== null) addressScript(state.address, network);
    return state.address;
  } finally { await handle.close(); }
}

async function saveAddress(directory, file, value) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = path.join(directory, '.' + randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value)); }
    finally { await handle.close(); }
    await rename(temp, file);
  } finally { await unlink(temp).catch(() => {}); }
}

export function createMiningAddressHandler({ dataDir, network }) {
  const directory = path.join(dataDir, 'ha-mining-addresses');
  return async (req, reply) => {
    // Called only after the gateway has verified the source socket is
    // Supervisor. Supervisor inserts this ID after authenticating ingress.
    const user = req.headers['x-remote-user-id'];
    if (typeof user !== 'string' || !HA_USER_ID.test(user)) {
      return reply(401, { error: 'Open Keeper through your signed-in Home Assistant account.' });
    }
    const scope = createHash('sha256').update('doodleverse-ha-mining-address-v1\0' + user.toLowerCase()).digest('hex');
    const file = path.join(directory, scope + '.' + network + '.json');
    if (req.method === 'GET') return reply(200, { network, address: await loadAddress(file, network) });
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply(405, { error: 'Method not allowed.' });
    let address = null;
    if (req.method === 'POST') {
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json' || req.headers['content-encoding']) {
        return reply(415, { error: 'JSON required.' });
      }
      try {
        const value = await readJson(req);
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
            Object.keys(value).sort().join(',') !== 'address,network' || value.network !== network) {
          return reply(400, { error: 'Choose a public receiving address on this Keeper’s Doodleverse network.' });
        }
        addressScript(value.address, network);
        address = value.address;
      } catch {
        return reply(400, { error: 'Enter a valid public Doodleverse receiving address.' });
      }
    } else {
      req.resume();
    }
    const value = { network, address };
    await saveAddress(directory, file, value);
    return reply(200, value);
  };
}

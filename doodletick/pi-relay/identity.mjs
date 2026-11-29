// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises';
import path from 'node:path';

const invalid = () => Error('The Doodleverse relay identity file is invalid.');

async function readSeed(file) {
  const entry = await lstat(file);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size !== 32) throw invalid();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== 32 || (process.platform !== 'win32' && (info.mode & 0o077))) throw invalid();
    const seed = Buffer.alloc(32);
    const { bytesRead } = await handle.read(seed, 0, seed.length, 0);
    if (bytesRead !== seed.length) throw invalid();
    return seed;
  } finally {
    await handle.close();
  }
}

export async function loadRelaySeed(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const entry = await lstat(directory);
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw invalid();
  const file = path.join(directory, 'relay.key');
  try { return await readSeed(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  const candidate = path.join(directory, 'relay-' + randomUUID() + '.tmp');
  const handle = await open(candidate, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(randomBytes(32));
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Link a complete seed without replacing one created by another start.
    try { await link(candidate, file); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally {
    await unlink(candidate).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  return readSeed(file);
}

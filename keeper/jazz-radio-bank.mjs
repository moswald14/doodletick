// SPDX-License-Identifier: GPL-3.0-only
import { spawn } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { djMakeBank } from './public/jazz/jazz-core.mjs?v=19';
import { makeJazzScatBank } from './public/jazz/jazz-scat.mjs';
import { JAZZ_DRUM_SLOTS, JAZZ_DRUM_TAKES } from './public/jazz/jazz-drum-sounds.mjs';

const defaultAssets = fileURLToPath(new URL('./public/jazz/sounds/', import.meta.url));
const packs = Object.freeze({
  piano: { notes: Array.from({ length: 12 }, (_, index) => 51 + 3 * index), seconds: 1.7, layers: 2 },
  bass: { notes: [33, 36, 39, 42, 48, 51, 54], seconds: 1.65, layers: 1 },
  sax: { notes: Array.from({ length: 12 }, (_, index) => 54 + 2 * index), seconds: 1.35, layers: 2 }
});
const extras = new Map();
const unavailable = () => new Error('The bundled recording could not be prepared.');

async function decode(part, { assetDir, rate, spawnImpl, timeoutMs, signal }) {
  if (signal?.aborted) throw unavailable();
  const directory = await lstat(assetDir), filename = path.join(assetDir, part + '.flac');
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw unavailable();
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 4 || info.size > 8 * 1024 * 1024) throw unavailable();
  const input = await readFile(filename); if (input.length !== info.size || signal?.aborted) throw unavailable();
  const channels = part === 'drums' ? 2 : 1;
  const seconds = part === 'drums' ? Object.values(JAZZ_DRUM_SLOTS).reduce((sum, duration) => sum + duration * JAZZ_DRUM_TAKES, 0)
    : packs[part].notes.length * packs[part].layers * packs[part].seconds;
  const count = Math.round(seconds * rate), limit = (count + 2) * channels * 4;
  // Only bundled, bounded bytes enter FFmpeg. No URL, file protocol, shell,
  // microphone, executable path or decoder arguments come from an HTTP request.
  const child = spawnImpl('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1', '-protocol_whitelist', 'pipe',
    '-f', 'flac', '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-sn', '-dn', '-acodec', 'pcm_f32le', '-ar', String(rate),
    '-ac', String(channels), '-f', 'f32le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true });
  const bytes = await new Promise((resolve, reject) => {
    let size = 0, settled = false; const chunks = [];
    const aborted = () => finish(unavailable());
    const finish = (error, result) => {
      if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', aborted);
      if (error) { child.stdin.destroy(); child.kill('SIGKILL'); reject(error); } else resolve(result);
    };
    const timer = setTimeout(aborted, timeoutMs);
    child.on('error', aborted); child.stdin.on('error', aborted); child.stdout.on('error', aborted);
    child.stdout.on('data', chunk => { size += chunk.length; if (size > limit) finish(unavailable()); else chunks.push(chunk); });
    child.on('close', code => {
      if (code !== 0 || size % (channels * 4) || Math.abs(size / channels / 4 - count) > 2) return finish(unavailable());
      finish(null, Buffer.concat(chunks, size));
    });
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted(); else child.stdin.end(input);
  });
  const audio = Array.from({ length: channels }, () => new Float32Array(count));
  for (let index = 0; index < Math.min(count, bytes.length / channels / 4); index++) for (let channel = 0; channel < channels; channel++) {
    const value = bytes.readFloatLE((index * channels + channel) * 4);
    if (!Number.isFinite(value) || Math.abs(value) > 4) throw unavailable();
    audio[channel][index] = value;
  }
  if (part === 'drums') {
    let elapsed = 0;
    const hits = Object.fromEntries(Object.entries(JAZZ_DRUM_SLOTS).map(([kind, duration]) => [kind,
      Array.from({ length: JAZZ_DRUM_TAKES }, () => {
        const first = Math.round(elapsed * rate); elapsed += duration; const last = Math.round(elapsed * rate);
        return { data: audio[0].subarray(first, last), right: audio[1].subarray(first, last) };
      })]));
    return { rate, hits };
  }
  const { notes, layers, seconds: duration } = packs[part], offset = index => Math.round(index * rate * duration);
  return notes.map((note, index) => ({ note, rate,
    data: audio[0].subarray(offset(index * layers + layers - 1), offset(index * layers + layers)),
    ...(layers === 2 ? { soft: audio[0].subarray(offset(index * layers), offset(index * layers + 1)) } : {}) }));
}

/** Internal trusted factory. Fixtures can replace the decoder, never the HTTP client. */
export async function createJazzRadioBank({ rate = 24000, bankFactory = djMakeBank, recordings = true,
  assetDir = defaultAssets, spawnImpl = spawn, timeoutMs = 15000, signal } = {}) {
  if (!Number.isInteger(rate) || rate < 8000 || rate > 48000 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw unavailable();
  const base = await bankFactory(rate);
  if (!extras.has(rate)) extras.set(rate, makeJazzScatBank(rate));
  const bank = { ...base, accordion: base.accordion ?? base.piano, sax: base.sax ?? base.accordion ?? base.piano,
    scat: base.scat ?? extras.get(rate) };
  const recordedParts = [], fallbackParts = [];
  // One decoder at a time keeps startup memory/CPU bounded on a small Pi.
  for (const part of ['piano', 'bass', 'drums', 'sax']) {
    try {
      if (!recordings) throw unavailable();
      const samples = await decode(part, { assetDir, rate, spawnImpl, timeoutMs, signal });
      bank[part === 'drums' ? 'drumKit' : part] = samples; recordedParts.push(part);
    } catch { fallbackParts.push(part); }
  }
  return { bank, recordedParts, fallbackParts };
}

/** Keep recorded unassigned players when a persisted Dot Wave voice changes. */
export function mergeJazzRadioBank(original, prepared, assignments) {
  const bank = { ...original };
  for (const part of ['piano', 'bass', 'drums']) if (assignments[part]) bank[part] = prepared[part];
  if (assignments.piano) delete bank.accordion;
  if (assignments.drums) delete bank.drumKit;
  return bank;
}

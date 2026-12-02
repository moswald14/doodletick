// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createJazzRadioBank, mergeJazzRadioBank } from '../jazz-radio-bank.mjs';
import { JAZZ_DRUM_SLOTS, JAZZ_DRUM_TAKES } from '../public/jazz/jazz-drum-sounds.mjs';

const parts = ['piano', 'bass', 'drums', 'sax'], rate = 8000;
const sample = () => new Float32Array([0, .2, -.1, 0]);
const base = { rate, piano: [{ note: 60, data: sample() }], bass: [{ note: 36, data: sample() }],
  drums: Object.fromEntries(['ride', 'brush', 'kick', 'hat', 'stick'].map(kind => [kind, sample()])) };
async function fixture(t) {
  const assetDir = await mkdtemp(path.join(os.tmpdir(), 'jazz-recording-fixture-'));
  for (const part of parts) await writeFile(path.join(assetDir, part + '.flac'), 'fLaC' + part);
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(assetDir)), path.resolve(os.tmpdir())); assert(path.basename(assetDir).startsWith('jazz-recording-fixture-'));
    await rm(assetDir, { recursive: true, force: true });
  });
  return assetDir;
}
function decoder({ fail, malformed, hang = false } = {}) {
  const calls = [];
  const spawnImpl = (program, args, options) => {
    const child = new EventEmitter(), input = [];
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.killed = false;
    child.kill = () => { child.killed = true; queueMicrotask(() => child.emit('close', 1)); return true; };
    child.stdin.on('data', chunk => input.push(chunk));
    child.stdin.on('finish', () => {
      const part = Buffer.concat(input).toString().slice(4); calls.push({ program, args, options, part, child });
      if (hang) return;
      if (part === fail) { queueMicrotask(() => child.emit('error', new Error('Fixture decoder unavailable'))); return; }
      const channels = part === 'drums' ? 2 : 1;
      const seconds = part === 'piano' ? 12 * 2 * 1.7 : part === 'bass' ? 7 * 1.65 : part === 'sax' ? 12 * 2 * 1.35
        : Object.values(JAZZ_DRUM_SLOTS).reduce((sum, duration) => sum + duration * JAZZ_DRUM_TAKES, 0);
      const pcm = new Float32Array(Math.round(seconds * rate) * channels);
      pcm.fill(.125);
      if (channels === 2) for (let index = 1; index < pcm.length; index += 2) pcm[index] = -.0625;
      if (part === malformed) pcm[0] = NaN;
      queueMicrotask(() => { child.stdout.emit('data', Buffer.from(pcm.buffer)); child.emit('close', 0); });
    });
    return child;
  };
  return { spawnImpl, calls };
}

test('bundled packs become layered pitch banks and a stereo round-robin kit with bounded fixed decoder arguments', async t => {
  const assetDir = await fixture(t), fake = decoder();
  const result = await createJazzRadioBank({ assetDir, rate, bankFactory: () => base, spawnImpl: fake.spawnImpl });
  assert.deepEqual(result.recordedParts, parts); assert.deepEqual(result.fallbackParts, []);
  assert.equal(result.bank.piano.length, 12); assert.equal(result.bank.piano[0].note, 51); assert.equal(result.bank.piano[0].rate, rate);
  assert.equal(result.bank.piano[0].soft.length, 1.7 * rate); assert.equal(result.bank.piano[0].data[0], .125);
  assert.equal(result.bank.bass[0].note, 33); assert.equal(result.bank.sax.at(-1).note, 76);
  assert.equal(result.bank.drumKit.hits.sweep.length, 4); assert.equal(result.bank.drumKit.hits.ride[0].right[0], -.0625);
  assert(result.bank.scat); assert.equal(fake.calls.length, 4);
  for (const call of fake.calls) {
    assert.equal(call.program, 'ffmpeg'); assert.equal(call.options.shell, false); assert.equal(call.options.windowsHide, true);
    assert.equal(call.args[call.args.indexOf('-protocol_whitelist') + 1], 'pipe');
    assert.equal(call.args[call.args.indexOf('-i') + 1], 'pipe:0'); assert(!call.args.includes(assetDir));
  }
});

test('missing, invalid or oversized recordings preserve a safe per-player synthesized fallback', async t => {
  const assetDir = await fixture(t), fake = decoder({ fail: 'piano', malformed: 'sax' });
  await writeFile(path.join(assetDir, 'bass.flac'), Buffer.alloc(8 * 1024 * 1024 + 1));
  const result = await createJazzRadioBank({ assetDir, rate, bankFactory: () => base, spawnImpl: fake.spawnImpl });
  assert.deepEqual(result.recordedParts, ['drums']); assert.deepEqual(result.fallbackParts, ['piano', 'bass', 'sax']);
  assert.equal(result.bank.piano, base.piano); assert.equal(result.bank.bass, base.bass); assert.equal(result.bank.sax, base.piano);
  assert(!fake.calls.some(call => call.part === 'bass'));
});

test('decoder hangs are killed within the bounded timeout and aborted startup spawns nothing', async t => {
  const assetDir = await fixture(t), fake = decoder({ hang: true });
  const result = await createJazzRadioBank({ assetDir, rate, bankFactory: () => base, spawnImpl: fake.spawnImpl, timeoutMs: 5 });
  assert.equal(result.fallbackParts.length, 4); assert(fake.calls.every(call => call.child.killed));
  const stopped = new AbortController(); stopped.abort(); const noCalls = decoder();
  assert.equal((await createJazzRadioBank({ assetDir, rate, bankFactory: () => base, spawnImpl: noCalls.spawnImpl, signal: stopped.signal })).fallbackParts.length, 4);
  assert.equal(noCalls.calls.length, 0);
});

test('Dot Wave assignment overlays only assigned players and clearing a recipe restores recorded originals', () => {
  const original = { ...base, accordion: base.piano, sax: base.piano, scat: { doo: base.piano }, drumKit: { rate, hits: {} } };
  const prepared = { ...base, piano: [{ note: 63, data: sample() }], drums: { kick: sample() } };
  const custom = mergeJazzRadioBank(original, prepared, { piano: {}, bass: null, drums: {} });
  assert.equal(custom.piano, prepared.piano); assert.equal(custom.bass, original.bass); assert.equal(custom.sax, original.sax);
  assert.equal(custom.drumKit, undefined); assert.equal(custom.accordion, undefined);
  const cleared = mergeJazzRadioBank(original, prepared, { piano: null, bass: null, drums: null });
  assert.equal(cleared.piano, original.piano); assert.equal(cleared.drumKit, original.drumKit); assert(original.accordion);
});

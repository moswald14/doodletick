// SPDX-License-Identifier: GPL-3.0-only
// Shared real renderer/storage, disposable identities, and injected I/O only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createJazzRadio } from '../jazz-radio.mjs';
import { djMakeBank, DJComposer, JAZZ_SOLO_INTERVAL } from '../public/jazz/jazz-core.mjs?v=17';
import { DJ_GENRE_IDS, genreMeter } from '../public/jazz/jazz-genres.mjs?v=2';
import { JAZZ_DEFAULT_SETTINGS, validateRadioSettings } from '../public/jazz-radio-contract.mjs';
import { newIdentity, sign } from '../public/core.mjs';

const owner = await newIdentity('radio_parity_fixture');
const signer = { publicKey: owner.publicKey, sign: record => sign(record, owner.privateKey) };
const bank = djMakeBank(24000), START = Date.parse('2026-12-02T12:00:00Z');
const flush = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  const deadline = performance.now() + 5000;
  while (!predicate()) { if (performance.now() > deadline) assert.fail('The fixture operation did not finish.'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
async function fixture(t, { freshAnnouncer = false } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'jazz-radio-parity-')), services = [], voiceCalls = [], newsCalls = [], encoded = [];
  let radio, at = START;
  t.after(async () => {
    for (const service of services) await service.close();
    assert.equal(path.dirname(path.resolve(dataDir)), path.resolve(os.tmpdir())); assert(path.basename(dataDir).startsWith('jazz-radio-parity-'));
    await rm(dataDir, { recursive: true, force: true });
  });
  async function open() {
    radio = await createJazzRadio({ dataDir, signer, enabled: true, automatic: false, now: () => at, bankFactory: () => bank,
      transportFactory: () => ({ async start() {}, writeFrame() { return true; }, async stop() {} }),
      monitorFactory: async () => ({ writeFrame() {}, async close() {} }),
      encoder: async samples => { encoded.push(samples.slice()); return Buffer.from('ID3' + '0'.repeat(253)); },
      world: { async brief() { newsCalls.push(at); return { text: 'Fixture world news.', sourceUrls: [] }; }, close() {} },
      voice: { async synthesize(text) { voiceCalls.push(text); return { samples: new Int16Array(960).fill(12000) }; },
        status: () => ({ available: true }), close() {} } });
    services.push(radio);
    if (services.length === 1 && !freshAnnouncer) await radio.announcer({ enabled: false });
    return radio;
  }
  await open();
  return { dataDir, open, radio: () => radio, voiceCalls, newsCalls, encoded,
    at(value) { at = value; },
    advance(seconds) { let frames = Math.round(seconds * 100); while (frames) { const count = Math.min(500, frames); at += count * 10; radio.advance(count); frames -= count; } }
  };
}

test('fresh stations enable Chad without work before playback; explicit saved off survives restart', async t => {
  const f = await fixture(t, { freshAnnouncer: true }), radio = f.radio();
  assert.equal(radio.status().voice, true); assert.equal(radio.status().announcer.enabled, true);
  assert.equal(f.voiceCalls.length, 0); assert.equal(f.newsCalls.length, 0);
  await radio.start(); await until(() => radio.status().announcer.speaking);
  assert.match(f.voiceCalls[0], /This is Chad with Doodle Jazz\./);
  assert.equal(radio.status().samples.ready, true);
  await radio.announcer({ enabled: false, news: false, oneLiners: false, volume: 42, signoff: 'Good night.' });
  await radio.stop(); await radio.close(); const restored = await f.open();
  const expected = { enabled: false, news: false, oneLiners: false, volume: 42, signoff: 'Good night.',
    preparing: false, speaking: false, newsPending: false, lastLine: '' };
  for (const [key, value] of Object.entries(expected)) assert.equal(restored.status().announcer[key], value);
});

test('contemporary settings accept every canonical genre and preserve strict old defaults and free tempo edits', async t => {
  const f = await fixture(t), radio = f.radio();
  assert.equal(DJ_GENRE_IDS.length, 12); assert.equal(JAZZ_SOLO_INTERVAL, 120);
  for (const style of DJ_GENRE_IDS) {
    const result = await radio.settings({ style, beatsPerBar: genreMeter(style), pianoStyle: 'cool', bassStyle: 'polka',
      beatPattern: 'secondline', singer: true, sax: true, pianoSolos: false, bassSolos: false, drumFills: true });
    assert.equal(result.settings.style, style); assert.equal(result.settings.beatPattern, 'secondline');
  }
  await radio.settings({ mood: 'sleepy' }); await radio.settings({ tempo: 173 }); assert.equal(radio.status().settings.tempo, 173);
  for (const patch of [{ sax: 'yes' }, { shuffleMinutes: null }, { trackMutes: { piano: null } }, { bassStyle: 'unknown' }, { singer: 1 }]) {
    await assert.rejects(radio.settings(patch), error => error.status === 400);
  }
  const legacy = { style: 'swing', tempo: 112, swing: 64, room: 35, piano: 82, bass: 90, drums: 68 };
  assert.equal(validateRadioSettings(legacy).bassSolos, false); assert.equal(validateRadioSettings(legacy).sax, true);
});

test('a lightweight like learns only the audible progression, writes no recording and deduplicates after restart', async t => {
  const f = await fixture(t), radio = f.radio(); await radio.start(); f.advance(.1);
  assert(radio.status().canLike); const requestId = randomUUID(), first = await radio.like({ requestId });
  assert.deepEqual(first.like, { requestId, learned: true, duplicate: false });
  assert.equal(first.learning.liked, 1); assert.equal(first.learning.saved, 0); assert.equal(radio.library().count, 0); assert.equal(f.encoded.length, 0);
  assert.equal(radio.station().progressions.length, 1);
  await assert.rejects(radio.like({ requestId: randomUUID(), passage: { wallet: 'must-not-be-trusted' } }), error => error.status === 400);
  await radio.stop(); assert.equal((await radio.like({ requestId })).like.duplicate, true);
  await radio.close(); const restored = await f.open();
  assert.equal(restored.status().learning.liked, 1); assert.equal((await restored.like({ requestId })).like.duplicate, true);
  const raw = await readFile(path.join(f.dataDir, 'jazz-learning', 'memory.json'), 'utf8'), state = JSON.parse(raw);
  assert(!raw.includes(requestId)); assert(!raw.includes('wallet'));
  assert.equal(state.counts.named + state.counts.saved, state.seen.length, 'the original v1 rollback invariant remains true');
});

test('a failed like save leaves playback, existing feedback and recordings intact', async t => {
  const f = await fixture(t), radio = f.radio(); await radio.start(); f.advance(.1);
  await mkdir(path.join(f.dataDir, 'jazz-learning', 'memory.json'));
  await assert.rejects(radio.like({ requestId: randomUUID() }), error => error.status === 503);
  assert.equal(radio.status().learning.likes, 0); assert.equal(radio.status().running, true); assert.equal(radio.library().count, 0);
});

test('station recall preserves exact seed and weighted progressions without importing them into global learning', async t => {
  const f = await fixture(t), radio = f.radio(); await radio.start(); f.advance(.1); await radio.like({ requestId: randomUUID() });
  const memoryPath = path.join(f.dataDir, 'jazz-learning', 'memory.json'), before = await readFile(memoryPath, 'utf8');
  const input = { seed: 0xdecafbad, settings: { ...JAZZ_DEFAULT_SETTINGS, style: 'manouche', mood: 'uppy', tempo: 71,
    pianoStyle: 'polka', bassStyle: 'bossa', beatPattern: 'secondline', beatsPerBar: 5, keyRoot: 5, singer: true, featuredPlayer: 'bass',
    trackMutes: { piano: true, bass: false, drums: false } },
    progressions: [{ style: 'manouche', tonic: 9, weight: 73, chords: [{ root: 9, quality: 'm6' }, { root: 4, quality: '7' }], wallet: 'discard-me' }] };
  await radio.recallStation(input);
  assert.equal(radio.status().settings.tempo, 71, 'exact recall bypasses mood shaping');
  assert.equal(radio.station().seed, input.seed); assert.equal(radio.station().progressions[0].weight, 73);
  assert.equal(radio.station().progressions[0].wallet, undefined); assert.equal(await readFile(memoryPath, 'utf8'), before);
  f.advance(10); assert.equal(radio.status().info.seed, input.seed); assert.equal(radio.status().info.pianoStyle, 'polka');
  assert.equal(radio.status().info.featuredPlayer, 'bass');
  await radio.settings({ featuredPlayer: 'drums' });
  await radio.settings({ room: 40 });
  assert.equal(radio.status().settings.featuredPlayer, 'drums');
  assert.equal(radio.status().info.featuredPlayer, 'bass', 'the star takes effect at a bar line');
  f.advance(5);
  assert.equal(radio.status().info.featuredPlayer, 'drums');
  await radio.stop(); await radio.close(); const restored = await f.open();
  assert.equal(restored.station().seed, input.seed); assert.equal(restored.station().progressions[0].weight, 73);
  assert.equal(restored.station().settings.featuredPlayer, 'drums');
  assert.equal(restored.status().learning.liked, 1);
  for (const seed of [0, -1, 0x100000000]) await assert.rejects(restored.recallStation({ ...input, seed }), error => error.status === 400);
});

test('shuffle timing survives an unlocked transport while a legacy lock can still supply its hourly default', async t => {
  const f = await fixture(t), radio = f.radio(); await radio.settings({ shuffleMinutes: 5 });
  const deadline = radio.status().nextShuffleAt;
  await radio.neverStop(true); await radio.neverStop(false);
  assert.equal(radio.status().settings.shuffleMinutes, 5); assert.equal(radio.status().nextShuffleAt, deadline);
  const revision = radio.status().revision; f.at(deadline); radio.advance(1); assert.equal(radio.status().revision, revision + 1);
  await radio.settings({ shuffleMinutes: 0 }); await radio.neverStop(true);
  assert.equal(radio.status().settings.shuffleMinutes, 60); await radio.neverStop(false); assert.equal(radio.status().settings.shuffleMinutes, 0);
  await radio.stop(); await radio.close();
  const filename = path.join(f.dataDir, 'jazz-radio', 'station.json'), state = JSON.parse(await readFile(filename, 'utf8'));
  state.neverStop = true; state.voice = false; state.nextShuffleAt = START + 3600000;
  delete state.settings.shuffleMinutes; delete state.shuffleFromLock; delete state.announcer; delete state.progressions;
  await writeFile(filename, JSON.stringify(state)); const legacy = await f.open();
  assert.equal(legacy.status().voice, false); assert.equal(legacy.status().settings.shuffleMinutes, 60);
  await legacy.neverStop(false); assert.equal(legacy.status().settings.shuffleMinutes, 0);
});

test('odd meters capture the canonical 3+2 chord boundaries and retain two-minute solo defaults', async t => {
  const f = await fixture(t), radio = f.radio(); await radio.settings({ beatsPerBar: 5, tempo: 180 }); await radio.start(); f.advance(15);
  const chords = radio.status().recentChords;
  assert(chords.some(chord => chord.beat === 3));
  for (let index = 0; index < chords.length - 1; index++) {
    const current = chords[index], next = chords[index + 1];
    const beats = next.bar === current.bar ? next.beat - current.beat : 5 - current.beat + next.beat;
    assert(Math.abs(current.durationMs - beats * 1000 / 3) <= 1);
  }
  await radio.saxSolo(); assert.equal(radio.status().saxQueued, true);
  const composer = new DJComposer({ ...JAZZ_DEFAULT_SETTINGS, swing: .64, seed: 717 });
  let solo;
  for (let bar = 0; bar < 100; bar++) { const next = composer.nextBar(); if (next.info.soloStarted) { solo = next.info; break; } }
  assert(solo); assert(composer.playedSeconds >= 120); assert.notEqual(solo.solo, 'bass');
  await radio.settings({ sax: false }); await assert.rejects(async () => radio.saxSolo(), error => error.status === 409);
  await radio.announcer({ enabled: true, news: false, oneLiners: false }); radio.readNews(); await until(() => f.newsCalls.length > 0); await flush();
});

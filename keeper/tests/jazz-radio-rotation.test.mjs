import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createJazzRadio } from '../jazz-radio.mjs';
import { newIdentity, sign } from '../public/core.mjs';
import { djMakeBank } from '../public/jazz/jazz-core.mjs';
import { chooseJazzRadioRotation, decodeJazzRadioStations,
  JAZZ_RADIO_MAX_STATIONS, JAZZ_RADIO_STATION_CODE_MAX_LENGTH } from '../jazz-radio-rotation.mjs';
import { makeJazzStationLink } from '../public/jazz/jazz-station-link.mjs';
import { encodeJazzNumber, makeJazzSettingsLink } from '../public/jazz/jazz-share.mjs';
import { JAZZ_DEFAULT_SETTINGS } from '../public/jazz/jazz-radio-contract.mjs';

const address = 'https://doodle-jazz.invalid/';
const settings = tempo => ({ ...JAZZ_DEFAULT_SETTINGS, tempo, volume: 78,
  shuffleMinutes: 0, shuffleMode: 'random', shuffleKey: false, shuffleMeter: false,
  muted: false, night: false, neverStop: false, voice: true,
  trackMutes: { piano: false, bass: false, drums: false } });

async function code(tempo, seed = tempo, name = 'Station ' + tempo, progressions = []) {
  return new URL(await makeJazzStationLink(address, settings(tempo), seed, progressions, name)).search.slice(1);
}

const base62 = bytes => encodeJazzNumber(bytes.reduce((number, byte) => number << 8n | BigInt(byte), 1n));
function compactCode(payload) {
  const checksum = createHash('sha256').update(payload).digest().subarray(0, 8);
  return 'S2' + base62([...checksum, ...payload]);
}

test('saved codes decode completely in order without contacting an endpoint', async () => {
  const codes = [await code(70, 1, 'Sleepy'), await code(100, 2, 'Focus')];
  const decoded = await decodeJazzRadioStations(codes);
  assert.deepEqual(decoded.map(entry => entry.code), codes);
  assert.deepEqual(decoded.map(entry => [entry.station.name, entry.station.seed, entry.station.settings.tempo]),
    [['Sleepy', 1, 70], ['Focus', 2, 100]]);
  assert.deepEqual(await decodeJazzRadioStations([]), []);
  assert.deepEqual(decoded, JSON.parse(JSON.stringify(decoded)));
  const pending = decodeJazzRadioStations(codes);
  codes.push('https://example.com');
  assert.equal((await pending).length, 2, 'The input is snapshotted before decoding yields.');
});

test('only bounded exact codes are accepted, including before asynchronous decoding', async () => {
  const valid = await code(100);
  const maximum = await Promise.all(Array.from({ length: JAZZ_RADIO_MAX_STATIONS }, (_, index) => code(100, index + 1, 'Saved ' + index)));
  assert.equal((await decodeJazzRadioStations(maximum)).length, 20);
  for (const value of [null, {}, 'not an array', Array(1), [valid, valid], [...maximum, await code(100, 21)],
    [address + '?' + valid], ['?' + valid], [valid + '\n'], [valid + '#fragment'], [valid + '&url=https://example.com'],
    ['S2' + 'z'.repeat(721)], ['S1' + 'a'.repeat(JAZZ_RADIO_STATION_CODE_MAX_LENGTH)], [42], [valid.slice(0, -1)]]) {
    await assert.rejects(decodeJazzRadioStations(value), error => error.status === 400);
  }
});

test('legacy S1 links keep their exact code and settings', async () => {
  const shared = new URL(makeJazzSettingsLink(address, { ...settings(96), bassSolos: true }, 'band')).search.slice(1);
  const title = [...new TextEncoder().encode('Legacy station')];
  const bytes = [shared.length, ...new TextEncoder().encode(shared), 0, 0, 0, 17, 0, title.length, ...title];
  const checksum = createHash('sha256').update(Uint8Array.from(bytes)).digest('hex').slice(0, 32);
  const legacy = 'S1' + checksum + base62(bytes);
  const [decoded] = await decodeJazzRadioStations([legacy]);
  assert.equal(decoded.code, legacy);
  assert.equal(decoded.station.seed, 17);
  assert.equal(decoded.station.name, 'Legacy station');
  assert.equal(decoded.station.settings.tempo, 96);
});

test('compressed stations retain all favorites and oversized decompression is rejected', async () => {
  const progressions = Array.from({ length: 32 }, (_, index) => ({ style: 'swing', tonic: index % 12, weight: index + 1,
    chords: Array.from({ length: 8 }, (_, step) => ({ root: step, quality: 'maj9' })) }));
  const saved = await code(96, 19, 'Complete station', progressions);
  const [decoded] = await decodeJazzRadioStations([saved]);
  assert.deepEqual(decoded.station.progressions, progressions);
  const bomb = compactCode(Buffer.concat([Buffer.from([0x80]), deflateSync(Buffer.alloc(4096))]));
  await assert.rejects(decodeJazzRadioStations([bomb]), error => error.status === 400);
});

test('saved rotation advances, wraps and skips the exact currently playing code', async () => {
  const stations = await decodeJazzRadioStations([await code(70), await code(100), await code(130)]);
  const original = structuredClone(stations);
  const first = chooseJazzRadioRotation({ source: 'stations', stations });
  assert.equal(first.code, stations[0].code);
  const second = chooseJazzRadioRotation({ source: 'stations', stations, ...first, currentCode: first.code });
  assert.equal(second.code, stations[1].code);
  const wrapped = chooseJazzRadioRotation({ source: 'stations', stations, cursor: 2, currentCode: stations[0].code });
  assert.equal(wrapped.code, stations[1].code);
  assert.deepEqual(stations, original);
  assert.deepEqual(wrapped, JSON.parse(JSON.stringify(wrapped)));
});

test('selected moods filter stations without changing their saved musical settings', async () => {
  const tempos = [55, 82, 83, 84, 112, 113, 117, 118, 156, 157, 180];
  const stations = await decodeJazzRadioStations(await Promise.all(tempos.map(tempo => code(tempo))));
  for (const [mood, expected] of [['sleepy', [55, 82]], ['focus', [84, 112]], ['uppy', [118, 156]], ['balanced', tempos]]) {
    const found = [];
    let cursor = -1;
    for (let index = 0; index < expected.length; index++) {
      const choice = chooseJazzRadioRotation({ source: 'stations', stations, cursor, mood });
      found.push(choice.station.settings.tempo);
      cursor = choice.cursor;
    }
    assert.deepEqual(found, expected);
  }
});

test('mixed alternates saved and random choices using JSON-persisted state', async () => {
  const stations = await decodeJazzRadioStations([await code(90), await code(100)]);
  const first = chooseJazzRadioRotation({ source: 'mixed', stations });
  assert.equal(first.kind, 'station');
  assert.equal(first.nextIsStation, false);
  const random = chooseJazzRadioRotation({ source: 'mixed', stations, ...JSON.parse(JSON.stringify(first)), currentCode: first.code });
  assert.deepEqual(random, { kind: 'random', cursor: 0, nextIsStation: true });
  const next = chooseJazzRadioRotation({ source: 'mixed', stations, ...random, currentCode: first.code });
  assert.equal(next.code, stations[1].code);
  assert.equal(next.nextIsStation, false);
});

test('no eligible alternative waits for saved-only and falls back to random for mixed', async () => {
  const stations = await decodeJazzRadioStations([await code(100)]);
  for (const filter of [{ mood: 'sleepy' }, { currentCode: stations[0].code }]) {
    const input = { stations, cursor: 0, nextIsStation: true, ...filter };
    assert.deepEqual(chooseJazzRadioRotation({ ...input, source: 'stations' }), { kind: 'wait', cursor: 0, nextIsStation: true });
    assert.deepEqual(chooseJazzRadioRotation({ ...input, source: 'mixed' }), { kind: 'random', cursor: 0, nextIsStation: true });
  }
  assert.deepEqual(chooseJazzRadioRotation({ source: 'stations' }), { kind: 'wait', cursor: -1, nextIsStation: true });
  assert.deepEqual(chooseJazzRadioRotation({ source: 'mixed' }), { kind: 'random', cursor: -1, nextIsStation: true });
  assert.deepEqual(chooseJazzRadioRotation(), { kind: 'random', cursor: -1, nextIsStation: true });
});

test('rotation clamps a removed saved index and rejects invalid persistent options', async () => {
  const stations = await decodeJazzRadioStations([await code(100)]);
  assert.equal(chooseJazzRadioRotation({ source: 'stations', stations, cursor: 19 }).cursor, 0);
  for (const options of [{ source: 'https://example.com' }, { mood: 'unknown' }, { cursor: -2 }, { cursor: 20 },
    { cursor: 1.5 }, { nextIsStation: 1 }, { stations: [null] }, { stations: Array(1) }, { stations: [stations[0], stations[0]] },
    { currentCode: 'https://example.com' }]) {
    assert.throws(() => chooseJazzRadioRotation(options), error => error.status === 400);
  }
});

test('the Pi resumes a saved and random rotation after a restart with no listener', async t => {
  const temp = path.resolve(tmpdir());
  const dataDir = await mkdtemp(path.join(temp, 'jazz-pi-rotation-'));
  const owner = await newIdentity('rotation_fixture');
  const signer = { publicKey: owner.publicKey, sign: record => sign(record, owner.privateKey) };
  const bank = djMakeBank(24000);
  let current, now = Date.parse('2026-12-02T16:00:00Z');
  t.after(async () => {
    await current?.close();
    assert.equal(path.dirname(dataDir), temp);
    assert.match(path.basename(dataDir), /^jazz-pi-rotation-/);
    await rm(dataDir, { recursive: true, force: true });
  });
  async function open() {
    return createJazzRadio({ dataDir, signer, enabled: true, automatic: false, now: () => now,
      transportFactory: () => ({ async start() {}, async stop() {}, writeFrame() {} }),
      monitorFactory: async () => ({ writeFrame() {}, async close() {} }),
      bankFactory: () => bank,
      world: { async brief() { assert.fail('The announcer is off.'); }, close() {} }
    });
  }
  current = await open();
  await current.announcer({ enabled: false });
  await current.rotation({ source: 'mixed', codes: [await code(143, 111, 'Too fast'), await code(70, 222, 'Quiet room')] });
  await current.settings({ mood: 'sleepy', shuffleMinutes: 5 });
  await current.start();
  now += 5 * 60000;
  current.advance();
  assert.equal(current.status().rotation.name, 'Quiet room');
  assert.equal(current.status().seed, 222);
  assert.equal(current.status().settings.tempo, 70);
  await current.close();
  current = await open();
  await current.start();
  assert.equal(current.status().rotation.name, 'Quiet room');
  assert.equal(current.status().settings.shuffleMode, 'mixed');
  now += 5 * 60000;
  current.advance();
  assert.equal(current.status().rotation.name, '');
  assert.ok(current.status().settings.tempo >= 55 && current.status().settings.tempo <= 82);
  assert.equal(current.status().settings.shuffleMinutes, 5);
});

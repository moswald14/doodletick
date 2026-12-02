// SPDX-License-Identifier: GPL-3.0-only
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DJRenderer, DJ_STYLES, djMakeBank, djValidateFavoriteProgressions } from './public/jazz/jazz-core.mjs?v=19';
import { djShuffleSettings, djTimeSeed, jazzCurrentMoodMix } from './public/jazz/jazz-settings.mjs?v=13';
import { createChadLines } from './public/jazz/jazz-chad.mjs?v=1';
import { JAZZ_DEFAULT_SETTINGS, JAZZ_ANNOUNCER_DEFAULTS, JAZZ_NOW_FORMAT, JAZZ_SHUFFLE_MODES,
  validJazzRequestId, validateJazzArrangement, validateJazzAnnouncer, validateRadioSettings } from './public/jazz-radio-contract.mjs';
import { tickAt } from './public/core.mjs';
import { validateJazzContext, validateJazzResult } from './public/jazz-name-contract.mjs';
import { createJazzLibrary, atomicJazzJson, readJazzJson } from './jazz-library.mjs';
import { createJazzMonitor, encodeJazzClip } from './jazz-media.mjs';
import { createJazzNodeCast } from './jazz-node-cast.mjs';
import { createJazzWorld } from './jazz-world.mjs';
import { JazzVoice } from './jazz-voice.mjs';
import { createJazzLearning, jazzLearningPassage } from './jazz-learning.mjs';
import { createJazzVoices } from './jazz-voices.mjs';
import { createJazzRadioBank, mergeJazzRadioBank } from './jazz-radio-bank.mjs';
import { chooseJazzRadioRotation, decodeJazzRadioStations } from './jazz-radio-rotation.mjs';

const rate = 48000, frameSize = 480, speechFade = Math.round(rate * 0.02);
const newsInterval = 2 * 60 * 60000, spotInterval = 15 * 60;
const tipSpot = 'Enjoying the music? You can tip the creator of Doodle Jazz using the Tip link at the top of the page. Thanks for listening.';
const emptyRotation = () => ({ codes: [], cursor: -1, nextIsStation: true, currentCode: '' });
const error = (message, status = 400) => Object.assign(new Error(message), { status });
function stationProgressions(input) {
  try {
    if (!Array.isArray(input) || input.length > 32) throw new Error();
    return djValidateFavoriteProgressions(input.map(entry => ({ style: entry?.style, tonic: entry?.tonic, chords: entry?.chords,
      ...(entry && Object.hasOwn(entry, 'weight') ? { weight: entry.weight } : {}) })));
  } catch { throw error('Choose up to 32 valid musical progressions.'); }
}
function makeInvitation() {
  const streamID = 'DoodleJazz' + randomBytes(16).toString('hex'), password = randomBytes(16).toString('hex');
  const query = new URLSearchParams({ view: streamID, password, wss2: 'apibackup.vdo.ninja', novideo: '1', stereo: '1', proaudio: '1', audiobitrate: '128', label: 'Doodle Jazz' });
  return { streamID, password, url: 'https://vdo.ninja/alpha/?' + query };
}
async function validateState(value) {
  if (!value || value.format !== 'doodle-jazz-station-v1' || !Number.isInteger(value.seed) || value.seed < 1 || value.seed > 0xffffffff
    || !['running', 'neverStop', 'voice'].every(key => typeof value[key] === 'boolean')
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || value.revision > Number.MAX_SAFE_INTEGER - 1000
    || !(value.nextShuffleAt === null || Number.isSafeInteger(value.nextShuffleAt))
    || value.shuffleFromLock !== undefined && typeof value.shuffleFromLock !== 'boolean'
    || !/^DoodleJazz[a-f0-9]{32}$/.test(value.invitation?.streamID) || !/^[a-f0-9]{32}$/.test(value.invitation?.password)) throw new Error('Jazz station settings need recovery.');
  const invitation = makeInvitation();
  const url = new URL(invitation.url); url.searchParams.set('view', value.invitation.streamID); url.searchParams.set('password', value.invitation.password);
  const settings = validateRadioSettings({ ...value.settings,
    ...(!Object.hasOwn(value.settings, 'shuffleMinutes') && value.neverStop ? { shuffleMinutes: 60 } : {}) });
  const rotation = value.rotation === undefined ? emptyRotation() : value.rotation;
  const stations = await decodeJazzRadioStations(rotation.codes);
  if (rotation.currentCode && !rotation.codes.includes(rotation.currentCode)) throw error('Invalid saved Jazz rotation.');
  chooseJazzRadioRotation({ stations, source: settings.shuffleMode, cursor: rotation.cursor,
    nextIsStation: rotation.nextIsStation, currentCode: rotation.currentCode, mood: settings.mood });
  return { stations, state: { ...value, settings, announcer: validateJazzAnnouncer(value.announcer === undefined ? JAZZ_ANNOUNCER_DEFAULTS : value.announcer),
    shuffleFromLock: value.shuffleFromLock ?? (value.neverStop && !Object.hasOwn(value.settings, 'shuffleMinutes')),
    progressions: value.progressions == null ? null : stationProgressions(value.progressions),
    nextShuffleAt: settings.shuffleMinutes ? value.nextShuffleAt : null,
    rotation: { ...emptyRotation(), ...rotation },
    invitation: { streamID: value.invitation.streamID, password: value.invitation.password, url: url.href } } };
}

// A bounded stereo room effect, independent of any browser or listening volume.
class JazzRoom {
  constructor() { this.lines = [1429, 1789, 2081, 2371].map((n, i) => ({ l: new Float32Array(n), r: new Float32Array(n + 97 + i * 17), at: 0, bt: 0, dampL: 0, dampR: 0 })); this.amount = 0.35; }
  sample(l, r, room) {
    this.amount += (room - this.amount) * 0.001;
    let wetL = 0, wetR = 0;
    for (const d of this.lines) {
      const a = d.l[d.at], b = d.r[d.bt];
      d.dampL += (a - d.dampL) * 0.32; d.dampR += (b - d.dampR) * 0.32;
      d.l[d.at] = l * 0.15 + d.dampL * 0.61; d.r[d.bt] = r * 0.15 + d.dampR * 0.61;
      d.at = (d.at + 1) % d.l.length; d.bt = (d.bt + 1) % d.r.length; wetL += a; wetR += b;
    }
    return [Math.tanh(l + wetL * this.amount * 0.7), Math.tanh(r + wetR * this.amount * 0.7)];
  }
}

export async function createJazzRadio({ dataDir, signer, enabled = false, now = Date.now,
  transportFactory = createJazzNodeCast, monitorFactory = createJazzMonitor, encoder = encodeJazzClip,
  world, voice = new JazzVoice(), automatic = true, bankFactory,
  getNamedFeedback = () => [], homeAssistant = false, dotBankFactory } = {}) {
  world ??= createJazzWorld({ now, sharedBulletin: homeAssistant });
  const freshSeed = () => djTimeSeed(now());
  const openingSeed = freshSeed();
  const opening = homeAssistant ? djShuffleSettings(JAZZ_DEFAULT_SETTINGS, openingSeed) : JAZZ_DEFAULT_SETTINGS;
  const privateDir = path.join(dataDir, 'jazz-radio'); await mkdir(privateDir, { recursive: true, mode: 0o700 });
  const statePath = path.join(privateDir, 'station.json'), library = await createJazzLibrary({ dataDir, signer });
  const learning = await createJazzLearning({ dataDir, now });
  const voiceBuild = new AbortController();
  const playerVoices = await createJazzVoices({dataDir,signal:voiceBuild.signal,...(dotBankFactory?{buildBank:dotBankFactory}:{})});
  let saved = { format: 'doodle-jazz-station-v1', settings: validateRadioSettings({ ...JAZZ_DEFAULT_SETTINGS, ...opening }), seed: openingSeed, running: false,
    announcer: { ...JAZZ_ANNOUNCER_DEFAULTS }, progressions: null,
    neverStop: false, voice: true, shuffleFromLock: false, revision: 1, nextShuffleAt: null, invitation: makeInvitation(),
    rotation: emptyRotation() };
  let rotationStations = [];
  let storageError = null;
  try {
    const restored = await validateState(await readJazzJson(statePath));
    saved = restored.state;
    rotationStations = restored.stations;
  }
  catch (e) { if (e.code !== 'ENOENT') storageError = 'Jazz station settings need recovery. Your saved files have been preserved.'; }
  const unreadableStation = storageError !== null;
  let renderer, bank, originalBank, monitor, room, timer, castTimer, announceTimer, transport = null, castReady = false;
  let samplesStatus = { ready: false, recordedParts: [], fallbackParts: ['piano', 'bass', 'drums', 'sax'] };
  const chadLine = createChadLines();
  let nextLineAt = 120, nextSpotAt = spotInterval, pendingAnnouncement = null, lastAnnouncement = '', speechEpoch = 0, newsPending = false, newsToken = null;
  let running = false, starting = false, closing = false;
  let generation = 0, lastInfo = null, namingEvent = null, namingSequence = 0, infoEvents = [], recent = [], current = null, ordinal = 0;
  let audibleVoices = null, queuedVoices = null, previousBeatOnly = false;
  let voiceBootError = null;
  let startedAt = null, renderedFrames = 0, nextFrameAt = 0, lastWorldAt = 0, lastBrief = null, voiceSamples = null, voiceAt = 0, speaking = false, pendingSpeech = null;
  const left = new Float32Array(frameSize), right = new Float32Array(frameSize), music = new Int16Array(frameSize * 2);
  let musicGain = speechFade;
  let lastError = storageError, transportState = { phase: 'off' }, chain = Promise.resolve(), persistence = Promise.resolve(), captureChain = Promise.resolve();
  const jobs = new Map(), tasks = new Set();
  const serialized = task => { const result = chain.then(task); chain = result.catch(() => {}); return result; };
  const remember = promise => { tasks.add(promise); promise.catch(() => {}).finally(() => tasks.delete(promise)); return promise; };
  function requireEnabled(allowStorageFailure = false) { if (!enabled) throw error('Home Assistant broadcasting is not enabled on this Keeper.', 503); if (closing || (storageError && !allowStorageFailure)) throw error(storageError || 'Keeper is closing.', 503); }
  function persist() {
    const copy = structuredClone(saved);
    const result = persistence.then(async () => {
      if (unreadableStation) throw error('The unreadable station file has been preserved for recovery.', 503);
      await atomicJazzJson(statePath, copy);
      if (lastError === storageError) lastError = null;
      storageError = null;
    });
    persistence = result.catch(() => { storageError = 'Jazz could not save its station settings. Check Keeper storage before changing the broadcast.'; lastError = storageError; });
    return result;
  }
  function announce(text) {
    if (!saved.voice || !saved.announcer.volume || !running || closing) return Promise.resolve();
    if (speaking || voiceSamples) { pendingSpeech = text; return; }
    const token = generation, epoch = speechEpoch; speaking = true;
    return remember((async () => {
      try {
        const result = await voice.synthesize([text, saved.announcer.signoff].filter(Boolean).join(' '));
        if (result?.samples instanceof Int16Array && result.samples.length > 0 && result.samples.length % 2 === 0
          && result.samples.length <= rate * 2 * 60 && running && saved.voice && generation === token && epoch === speechEpoch) {
          voiceSamples = result.samples; voiceAt = 0; lastAnnouncement = text;
        }
      }
      catch { /* Voice is optional. Its failure must never interrupt the music. */ }
      finally { speaking = false; }
    })());
  }
  function composition() {
    return { ...validateJazzArrangement(saved.settings), style: saved.settings.style, tempo: saved.settings.tempo, swing: saved.settings.swing / 100,
      favoriteProgressions: saved.settings.favorLikes === false ? [] : saved.progressions ?? learning.favorites() };
  }
  async function learn(eventId, source, info, chords) {
    const passage = jazzLearningPassage(info, chords);
    const result = await learning.remember({ eventId, source, passage });
    if (result.learned) {
      if (saved.progressions) {
        const matches = entry => entry.style === passage.style && entry.chords.length === passage.chords.length
          && entry.chords.every((chord, index) => (chord.root - entry.tonic + 12) % 12 === (passage.chords[index].root - passage.tonic + 12) % 12
            && chord.quality === passage.chords[index].quality);
        const previous = saved.progressions.find(matches);
        saved.progressions = [{ ...passage, weight: Math.min(100, (previous?.weight ?? 0) + 1) }, ...saved.progressions.filter(entry => !matches(entry))].slice(0, 32);
        try { await persist(); } catch { /* The feedback journal is already durable. */ }
      }
      renderer?.configure({ composition: { favoriteProgressions: composition().favoriteProgressions } });
    }
    return result;
  }
  function learnSaved(receipt) {
    const { id, chords } = receipt.record;
    const anchor = chords[4];
    const matching = chords.filter(chord => chord.style === anchor.style && chord.key === anchor.key);
    return learn(id, 'saved', anchor, matching);
  }
  function settingsAnnouncement(reason) {
    clearTimeout(announceTimer);
    pendingAnnouncement = reason;
  }
  function worldAnnouncement(force = false) {
    if (!saved.voice || !running || speaking || newsPending || (!saved.announcer.news && !force)) return;
    lastWorldAt = now(); const token = generation; newsToken = token; newsPending = true;
    remember((async () => {
      try { const brief = await world.brief(); if (generation !== token || !running) return; lastBrief = brief; announce(brief.text); }
      catch { if (generation === token && running) announce('World updates are unavailable at the moment.'); }
      finally { if (newsToken === token) newsPending = false; }
    })());
  }
  const levels = () => Object.fromEntries(['piano', 'bass', 'drums'].map(key => [key, saved.settings.trackMutes[key] ? 0 : saved.settings[key] / 100]));
  function applySettings(settings, newSet = false, phrase = false, seed) {
    saved.rotation.currentCode = '';
    const previousInterval = saved.settings.shuffleMinutes;
    saved.settings = validateRadioSettings(settings); saved.revision++;
    if (newSet) saved.seed = seed ?? freshSeed();
    if (previousInterval !== saved.settings.shuffleMinutes) saved.nextShuffleAt = saved.settings.shuffleMinutes ? now() + saved.settings.shuffleMinutes * 60000 : null;
    const next = { ...composition(), ...(newSet ? { seed: saved.seed, newSet: true } : {}) };
    if (phrase) renderer?.configure({ scene: { id: 'radio-' + saved.revision, composition: next, levels: levels() } });
    else renderer?.configure({ composition: next, levels: levels() });
  }
  function shuffle(reason) {
    const mix = djShuffleSettings(saved.settings, freshSeed(), { varyKey: saved.settings.shuffleKey,
      varyMeter: saved.settings.shuffleMeter, tonic: lastInfo?.tonic });
    applySettings({ ...saved.settings, ...mix }, false, true);
    settingsAnnouncement(reason); return persist();
  }
  function timedShuffle() {
    const choice = chooseJazzRadioRotation({ stations: rotationStations, source: saved.settings.shuffleMode,
      cursor: saved.rotation.cursor, nextIsStation: saved.rotation.nextIsStation,
      currentCode: saved.rotation.currentCode, mood: saved.settings.mood });
    saved.rotation.cursor = choice.cursor;
    saved.rotation.nextIsStation = choice.nextIsStation;
    if (choice.kind === 'random') return shuffle('It is time for a player shuffle.');
    if (choice.kind === 'station') {
      const { settings, seed, progressions, name } = choice.station;
      const timing = Object.fromEntries(['mood', 'shuffleMinutes', 'shuffleMode', 'shuffleKey', 'shuffleMeter'].map(key => [key, saved.settings[key]]));
      saved.progressions = progressions;
      applySettings({ ...settings, ...timing }, true, true, seed);
      saved.rotation.currentCode = choice.code;
      settingsAnnouncement(name ? 'Up next, ' + name + '.' : 'A saved station is up next.');
    }
    return persist();
  }
  function finishChord() {
    if (!current) return;
    current.meta.durationMs = Math.round(current.samples / 2 / rate * 1000);
    recent.push(current); if (recent.length > 20) recent.shift(); current = null;
    for (const job of jobs.values()) {
      if (job.status !== 'collecting' || recent.at(-1).meta.ordinal < job.end) continue;
      const chords = recent.filter(c => c.meta.ordinal >= job.begin && c.meta.ordinal <= job.end);
      if (chords.length !== 8) { job.status = 'failed'; job.message = 'The eight-chord passage was interrupted. Try again while Jazz is playing.'; continue; }
      job.status = 'saving'; job.message = 'Signing and saving eight chords…';
      const task = captureChain.then(async () => {
        const size = chords.reduce((n, c) => n + c.samples, 0), samples = new Int16Array(size); let at = 0;
        for (const chord of chords) for (const chunk of chord.chunks) { samples.set(chunk, at); at += chunk.length; }
        try {
          const audio = await encoder(samples);
          const receipt = await library.save({ id: job.id, requestId: job.requestId, chords: chords.map(c => c.meta), samples: size, audio,
            capturedAt: job.capturedAt, tick: job.tick });
          job.status = 'saved'; job.message = 'Eight chords saved on your Doodlechain.'; job.receipt = receipt;
          try { await learnSaved(receipt); }
          catch { job.message = 'Eight chords saved. Band memory could not update. Your recording is safe.'; }
        } catch (e) { job.status = 'failed'; job.message = e.status ? e.message : 'The audio could not be saved. Your existing recordings are unchanged; try again.'; }
      });
      captureChain = task.catch(() => {}); remember(task);
    }
  }
  function recordPcm(pcm, marks, frameStart) {
    let begin = 0;
    for (const mark of marks) {
      const at = Math.max(0, Math.min(frameSize, mark.frame - frameStart));
      if (current && at > begin) { const copy = pcm.slice(begin * 2, at * 2); current.chunks.push(copy); current.samples += copy.length; }
      finishChord();
      const i = mark.info;
      current = { samples: 0, chunks: [], meta: { ordinal: ++ordinal, chord: i.chord, root: i.chordRoot, quality: i.chordQuality,
        seed: i.seed, set: i.set, style: i.style, tempo: i.tempo, swing: i.swing, key: i.key, bar: i.bar, chorus: i.chorus, beat: i.beat,
        ...(i.tonic === undefined ? {} : { tonic: i.tonic, beatsPerBar: i.beatsPerBar, beatPattern: i.beatPattern, beatOnly: i.beatOnly }),
        voices: Object.fromEntries(Object.entries(i.playerVoices||{}).map(([part,value])=>[part,value?{digest:value.digest}:null])),
        startedAt: new Date(startedAt + (renderedFrames + mark.frame - frameStart) / rate * 1000).toISOString() } };
      begin = at;
    }
    if (current && begin < frameSize) { const copy = pcm.slice(begin * 2); current.chunks.push(copy); current.samples += copy.length; }
  }
  function renderFrame() {
    if (!renderer || !running) return;
    const output = new Int16Array(frameSize * 2);
    if (voiceSamples && musicGain === 0) {
      // Preparation never holds the music. Only a complete local speech clip
      // pauses the renderer; continuous stream frames still reach all listeners.
      // No announcer frame enters the eight-chord musical recording.
      for (let index = 0; index < frameSize && voiceAt < voiceSamples.length; index++) {
        const edge = Math.min(voiceAt / 2, (voiceSamples.length - voiceAt - 2) / 2, speechFade);
        const level = edge / speechFade * saved.announcer.volume / 100;
        output[index * 2] = Math.round(voiceSamples[voiceAt++] * level);
        output[index * 2 + 1] = Math.round(voiceSamples[voiceAt++] * level);
      }
      if (voiceAt >= voiceSamples.length) { voiceSamples = null; voiceAt = 0; }
    } else {
      infoEvents = []; const frameStart = renderer.frame; renderer.render(left, right);
      const roomResetAt = infoEvents.find(mark => mark.resetRoom)?.frame;
      for (let i = 0; i < frameSize; i++) {
        musicGain = voiceSamples ? Math.max(0, musicGain - 1) : Math.min(speechFade, musicGain + 1);
        if (roomResetAt === frameStart + i) room = new JazzRoom();
        const stereo = room.sample(left[i], right[i], saved.settings.room / 100);
        for (let channel = 0; channel < 2; channel++) {
          const j = i * 2 + channel; music[j] = Math.round(Math.max(-1, Math.min(1, stereo[channel])) * 32767);
          output[j] = Math.round(music[j] * musicGain / speechFade);
        }
      }
      recordPcm(music, infoEvents, frameStart);
    }
    renderedFrames += frameSize;
    if (!speaking && !voiceSamples && pendingSpeech) { const next = pendingSpeech; pendingSpeech = null; announce(next); }
    monitor?.writeFrame(output);
    if (castReady) {
      const active = transport;
      try { if (active.writeFrame(output) === false) reconnectCast(generation, active); }
      catch { reconnectCast(generation, active); }
    }
  }
  function periodic() {
    const interval = saved.settings.shuffleMinutes * 60000;
    if (interval && saved.nextShuffleAt !== null && now() >= saved.nextShuffleAt) {
      // A jump over several hours makes one new choice; never replay a backlog.
      const missed = Math.floor((now() - saved.nextShuffleAt) / interval) + 1;
      saved.nextShuffleAt += missed * interval;
      remember(timedShuffle().catch(() => {}));
    }
    if (saved.voice && saved.announcer.news && now() - lastWorldAt >= newsInterval) worldAnnouncement();
  }
  function schedule(token) {
    if (!automatic || !running || generation !== token || closing) return;
    timer = setTimeout(() => {
      if (!running || generation !== token || closing) return;
      try {
        const time = performance.now(); let frames = 0;
        while (time >= nextFrameAt && frames++ < 3) { renderFrame(); nextFrameAt += 10; }
        if (time - nextFrameAt > 100) nextFrameAt = time + 10;
        periodic(); schedule(token);
      } catch { remember(recover('The audio source is restarting.')); }
    }, Math.max(1, Math.min(10, nextFrameAt - performance.now())));
  }
  async function haltResources() {
    running = false; generation++; clearTimeout(timer); clearTimeout(castTimer); clearTimeout(announceTimer);
    castReady = false; voiceSamples = null; pendingSpeech = null; pendingAnnouncement = null; speechEpoch++; newsPending = false; newsToken = null;
    for (const job of jobs.values()) if (job.status === 'collecting') { job.status = 'failed'; job.message = 'The passage ended before eight chords were recorded. Your saved recordings are safe.'; }
    const activeTransport = transport, activeMonitor = monitor; transport = null; monitor = null; renderer = null;
    await Promise.allSettled([activeTransport?.stop(), activeMonitor?.close()]);
  }
  function reconnectCast(token, active) {
    if (closing || !running || generation !== token || transport !== active) return;
    castReady = false; transport = null;
    transportState = { phase: 'offline', advertised: false, message: 'Local Jazz is playing. Online casting will retry when available.' };
    if (active) remember(Promise.resolve().then(() => active.stop()));
    if (automatic) {
      castTimer = setTimeout(() => startCast(token), 15000);
      castTimer.unref?.();
    }
  }
  function startCast(token) {
    if (!running || closing || generation !== token) return;
    remember((async () => {
      let active = null;
      try {
        active = transportFactory({ invitation: saved.invitation });
        transport = active;
        await active.start({ onstate: state => {
          if (token !== generation || transport !== active) return;
          if (state.phase === 'error') reconnectCast(token, active); else transportState = state;
        } });
        if (token === generation && transport === active) castReady = true;
      } catch { reconnectCast(token, active); }
    })());
  }
  async function startSource() {
    requireEnabled(); if (running || starting) return; starting = true; lastError = null;
    try {
      if (!bank) {
        await prepareOriginalBank();
        try {
          const prepared = await playerVoices.initialBank();
          bank = prepared ? mergeJazzRadioBank(originalBank, prepared, playerVoices.recipes().assignments) : originalBank;
        }
        catch {
          if (closing) throw error('Keeper is closing.', 503);
          voiceBootError = 'The saved voices could not be prepared. Jazz is playing with the original trio.';
        }
        bank ||= originalBank;
      }
      if (closing) throw error('Keeper is closing.', 503);
      room = new JazzRoom(); recent = []; current = null; ordinal = 0; renderedFrames = 0; lastInfo = null;
      audibleVoices = voiceBootError ? { piano: null, bass: null, drums: null } : playerVoices.status().parts;
      queuedVoices = null; previousBeatOnly = false;
      nextLineAt = 120; nextSpotAt = spotInterval; musicGain = speechFade;
      renderer = new DJRenderer(rate, bank, { ...composition(), seed: saved.seed }, info => {
        if (info.partApplied || info.partRejected) { namingEvent = { sequence: ++namingSequence, info }; return; }
        if (typeof info.beat !== 'number') return;
        if (queuedVoices && renderer.bank === bank) {
          audibleVoices = queuedVoices;
          queuedVoices = null;
        }
        const resetRoom = info.beatOnly && !previousBeatOnly;
        previousBeatOnly = info.beatOnly;
        lastInfo = { ...info, playerVoices: audibleVoices };
        if (info.chords.some(c => c.beat === info.beat)) infoEvents.push({ frame: Math.round(info.seconds * rate), info:lastInfo, resetRoom });
        if (info.beat === 0 && saved.voice) {
          const solo = { sax: 'Take it away, tenor.', piano: 'Let’s give the keys a little room.', bass: 'The bass has the floor.',
            scat: 'A few words without words from our singer.', drums: 'A little room for the drummer.' }[info.solo];
          if (pendingAnnouncement && info.style === saved.settings.style && info.tempo === saved.settings.tempo) {
            const reason = pendingAnnouncement; pendingAnnouncement = null;
            announce(`${reason} ${DJ_STYLES[info.style].name}, ${info.tempo} beats per minute.`);
          } else if (saved.announcer.oneLiners && info.soloStarted && solo) announce(solo);
          else if (saved.announcer.spots && info.seconds >= nextSpotAt && !speaking && !voiceSamples) {
            nextSpotAt = info.seconds + spotInterval; announce(tipSpot);
          }
          else if (saved.announcer.oneLiners && info.seconds >= nextLineAt) { nextLineAt = info.seconds + 120; announce(chadLine()); }
        }
      });
      renderer.configure({ levels: levels() });
      const token = ++generation; let monitorFailed = false;
      monitor = await monitorFactory({ onFailure: () => {
        if (generation !== token) return; monitorFailed = true;
        if (running && !starting) remember(recover('The listening encoder is restarting.'));
      } });
      if (monitorFailed) throw new Error('The listening encoder stopped during startup.');
      running = true; startedAt = now(); nextFrameAt = performance.now();
      startCast(token);
      if (monitorFailed) throw new Error('The listening encoder stopped during startup.');
      saved.running = true; if (saved.settings.shuffleMinutes && saved.nextShuffleAt === null) saved.nextShuffleAt = now() + saved.settings.shuffleMinutes * 60000;
      await persist();
      if (monitorFailed) throw new Error('The listening encoder stopped during startup.');
      schedule(token); if (saved.voice) worldAnnouncement();
    } catch { await haltResources(); lastError = 'Jazz could not start its server broadcast. Check the app connection and audio dependencies, then try Start again.'; throw error(lastError, 503); }
    finally { starting = false; }
  }
  async function prepareOriginalBank() {
    if (!originalBank) {
      const prepared = await createJazzRadioBank({ bankFactory: bankFactory ?? djMakeBank,
        recordings: bankFactory === undefined, signal: voiceBuild.signal });
      originalBank = prepared.bank;
      samplesStatus = { ready: true, recordedParts: prepared.recordedParts, fallbackParts: prepared.fallbackParts };
    }
    return originalBank;
  }
  let recoveryPending = false;
  async function recover(message) {
    if (recoveryPending || closing) return; recoveryPending = true; lastError = message;
    await haltResources();
    if (automatic && saved.running && !closing) {
      timer = setTimeout(() => { recoveryPending = false; if (saved.running && !closing) remember(serialized(startSource).catch(() => { if (saved.running && !closing) remember(recover('Jazz is retrying its server connection.')); })); }, 15000);
      timer.unref?.();
    } else recoveryPending = false;
  }
  const service = {
    status() {
      return { enabled, running, starting, neverStop: saved.neverStop, voice: saved.voice, revision: saved.revision, seed: saved.seed, settings: structuredClone(saved.settings),
        startedAt, seconds: Math.floor(renderedFrames / rate), nextShuffleAt: saved.nextShuffleAt,
        musicSeconds: renderer ? renderer.frame / rate : lastInfo?.seconds ?? 0,
        canLike: running && Boolean(lastInfo) && !lastInfo.beatOnly && learning.status().available,
        rotation: { count: rotationStations.length,
          name: rotationStations.find(entry => entry.code === saved.rotation.currentCode)?.station.name ?? '' },
        saxQueued: Boolean(renderer?.composer.saxQueued), samples: structuredClone(samplesStatus),
        announcer: { enabled: saved.voice, ...saved.announcer, preparing: speaking, speaking: Boolean(voiceSamples), newsPending, lastLine: lastAnnouncement },
        listenerUrl: running ? saved.invitation.url : null, transport: transportState, error: lastError,
        info: lastInfo, namingEvent, color: tickAt(now()), canDig: running && recent.length >= 4 && library.status().available,
        recentChords: [...recent.slice(-7).map(c => c.meta), ...(current ? [current.meta] : [])],
        jobs: [...jobs.values()].map(({ id, requestId, status, message }) => ({ id, requestId, status, message })),
        library: library.status(), learning: learning.status(), voiceStatus: voice.status(), brief: lastBrief,
        playerVoices: { ...playerVoices.status(), ...(voiceBootError ? { error: voiceBootError } : {}) },
        runtime: { host: homeAssistant ? 'Home Assistant' : 'Keeper', platform: process.platform } };
    },
    start() { return serialized(async () => { if (!running) { recoveryPending = false; clearTimeout(timer); await startSource(); } return service.status(); }); },
    stop() { return serialized(async () => {
      requireEnabled(true); if (saved.neverStop) throw error('Never stop is on. Turn it off before stopping the broadcast.', 423);
      saved.running = false; await haltResources(); transportState = { phase: 'off' };
      try { await persist(); }
      catch { lastError = 'The broadcast is stopped for this run, but Keeper could not save that choice. It may resume after a restart. Free storage and press Stop again; existing recordings are preserved.'; throw error(lastError, 503); }
      return service.status();
    }); },
    settings(input) { return serialized(async () => {
      requireEnabled();
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw error('Choose valid Jazz settings.');
      const merged = { ...saved.settings, ...input };
      if (merged.shuffleMode !== saved.settings.shuffleMode) throw error('Choose the shuffle source from the station rotation control.');
      if (Object.hasOwn(input, 'trackMutes') && input.trackMutes && typeof input.trackMutes === 'object' && !Array.isArray(input.trackMutes)) merged.trackMutes = { ...saved.settings.trackMutes, ...input.trackMutes };
      const next = validateRadioSettings(merged);
      if (Object.hasOwn(input, 'shuffleMinutes')) saved.shuffleFromLock = false;
      const changeMood = next.mood !== saved.settings.mood && next.mood !== 'balanced';
      applySettings(changeMood ? { ...next, ...jazzCurrentMoodMix(next, freshSeed()) } : next, false, changeMood);
      await persist(); settingsAnnouncement('The Jazz settings changed.'); return service.status();
    }); },
    shuffle() { return serialized(async () => { requireEnabled(); await shuffle('The players have a new arrangement.'); return service.status(); }); },
    rotation(input) { return serialized(async () => {
      requireEnabled();
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['source', 'codes'].includes(key))
        || !JAZZ_SHUFFLE_MODES.includes(input.source)) throw error('Choose a valid shuffle source.');
      const stations = await decodeJazzRadioStations(input.codes);
      if (input.source !== 'random' && !stations.length) throw error('Save a station before choosing a saved rotation.');
      saved.settings.shuffleMode = input.source;
      saved.rotation = { ...emptyRotation(), codes: stations.map(entry => entry.code) };
      rotationStations = stations; saved.revision++;
      await persist(); return service.status();
    }); },
    newSet() { return serialized(async () => { requireEnabled(); applySettings(saved.settings, true, true); await persist(); settingsAnnouncement('A fresh improvisation is beginning.'); return service.status(); }); },
    station() { return { settings: structuredClone(saved.settings), seed: saved.seed, progressions: structuredClone(saved.progressions ?? learning.favorites()) }; },
    recallStation(input) { return serialized(async () => {
      requireEnabled();
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['settings','seed','progressions'].includes(key))
        || !Number.isInteger(input.seed) || input.seed < 1 || input.seed > 0xffffffff) throw error('Choose a valid shared station.');
      const next = validateRadioSettings(input.settings), progressions = stationProgressions(input.progressions);
      next.shuffleMode = saved.settings.shuffleMode;
      if (!Object.hasOwn(input.settings, 'mood')) next.mood = saved.settings.mood;
      saved.progressions = progressions;
      saved.shuffleFromLock = false;
      applySettings(next, true, true, input.seed); await persist(); settingsAnnouncement('Your shared station is ready.'); return service.status();
    }); },
    like(input) { return serialized(async () => {
      requireEnabled();
      if (!input || typeof input !== 'object' || Object.keys(input).some(key => key !== 'requestId') || !validJazzRequestId(input.requestId)) throw error('A fresh like request is required.');
      if (learning.hasEvent(input.requestId, 'liked')) return { ...service.status(), like: { requestId: input.requestId, learned: false, duplicate: true } };
      if (!running || !lastInfo || lastInfo.beatOnly) throw error('Let a chord play before liking this progression.', 409);
      const matching = [...recent.map(chord => chord.meta), ...(current ? [current.meta] : [])]
        .filter(chord => chord.style === lastInfo.style && chord.key === lastInfo.key && chord.set === lastInfo.set && chord.seed === lastInfo.seed).slice(-8);
      const chords = matching.length ? matching : lastInfo.chords.filter(chord => chord.beat <= lastInfo.beat);
      const result = await learn(input.requestId, 'liked', lastInfo, chords);
      return { ...service.status(), like: { requestId: input.requestId, ...result } };
    }); },
    neverStop(value) { return serialized(async () => {
      requireEnabled(value === false); if (typeof value !== 'boolean') throw error('Choose whether Never stop is on.');
      const locking = value && !saved.neverStop;
      saved.neverStop = value; if (value) saved.running = true;
      // Preserve the old hourly lock default while allowing an explicit timer
      // to run independently from transport locking.
      if (locking && !saved.settings.shuffleMinutes) {
        saved.settings = { ...saved.settings, shuffleMinutes: 60 }; saved.shuffleFromLock = true;
      } else if (!value && saved.shuffleFromLock) {
        saved.settings = { ...saved.settings, shuffleMinutes: 0 }; saved.shuffleFromLock = false;
      }
      saved.nextShuffleAt = saved.settings.shuffleMinutes ? saved.nextShuffleAt ?? now() + saved.settings.shuffleMinutes * 60000 : null; saved.revision++;
      try { await persist(); }
      catch { lastError = value ? storageError : 'Never stop is unlocked for this run. Keeper could not save the change; press Stop to end the broadcast here, then repair storage before restarting.'; throw error(lastError, 503); }
      if (value && !running) await startSource(); settingsAnnouncement(value ? 'Listen forever is on.' : 'Listen forever is off. The broadcast can be stopped.');
      return service.status();
    }); },
    voice(value) { return serialized(async () => {
      requireEnabled(); if (typeof value !== 'boolean') throw error('Choose whether voice updates are on.'); saved.voice = value; saved.revision++;
      if (!value) { voiceSamples = null; pendingSpeech = null; speechEpoch++; clearTimeout(announceTimer); } await persist(); if (value) worldAnnouncement(); return service.status();
    }); },
    announcer(input) { return serialized(async () => {
      requireEnabled();
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['enabled', ...Object.keys(JAZZ_ANNOUNCER_DEFAULTS)].includes(key))
        || Object.hasOwn(input, 'enabled') && typeof input.enabled !== 'boolean') throw error('Choose valid announcer settings.');
      const next = validateJazzAnnouncer({ ...saved.announcer, ...input });
      if (Object.hasOwn(input, 'enabled')) saved.voice = input.enabled;
      saved.announcer = next; saved.revision++;
      if (!saved.voice || !next.volume) { voiceSamples = null; pendingSpeech = null; speechEpoch++; }
      await persist(); return service.status();
    }); },
    readNews() {
      requireEnabled(); if (!running || !saved.voice) throw error('Start Jazz and switch the announcer on before reading news.', 409);
      if (speaking || voiceSamples || newsPending) throw error('An announcement is already playing or being prepared.', 409);
      worldAnnouncement(true); return service.status();
    },
    saxSolo() {
      requireEnabled(); if (!running || !saved.settings.sax || saved.settings.beatOnly) throw error('Start Jazz with the tenor sax enabled before cueing a solo.', 409);
      renderer.configure({ cueSaxSolo: true }); return service.status();
    },
    testVoice() { return serialized(async () => {
      requireEnabled(); if (!running || !saved.voice) throw error('Start Jazz and switch voice on before testing it.', 409);
      if (speaking || voiceSamples) throw error('An announcement is already playing. Try the voice test again shortly.', 409);
      announce(`The Jazz voice is ready. The band is playing ${DJ_STYLES[saved.settings.style].name}.`);
      return service.status();
    }); },
    testSpot() {
      requireEnabled();
      if (!running || !saved.voice || !saved.announcer.volume) throw error('Start Jazz and switch the announcer on before previewing the tip break.', 409);
      if (speaking || voiceSamples || newsPending) throw error('An announcement is already playing or being prepared.', 409);
      announce(tipSpot); return service.status();
    },
    async learnNamed({ id, context }) {
      if (!enabled || closing) return;
      if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw error('Invalid named feedback.');
      const musical = validateJazzContext(context);
      return learn(id, 'named', musical, musical.progression || musical.chords);
    },
    voices() { return playerVoices.recipes(); },
    assignVoice(input) { return serialized(async () => {
      requireEnabled();
      let prepared;
      try { prepared = await playerVoices.assign(input.part, input.voice); }
      catch (failure) { if (failure.status) throw failure; throw error('Keeper could not prepare that player voice. Try another sound.', 503); }
      await prepareOriginalBank();
      bank = mergeJazzRadioBank(originalBank, prepared.bank, playerVoices.recipes().assignments); queuedVoices = prepared.parts; voiceBootError = null;
      renderer?.configure({ bank }); saved.revision++;
      settingsAnnouncement('A player has a new voice.'); return service.status();
    }); },
    dig(requestId) { return serialized(async () => {
      requireEnabled(); if (!validJazzRequestId(requestId)) throw error('A fresh keepsake request is required.');
      const existing = library.findRequest(requestId); if (existing) return { id: existing.record.id, requestId, status: 'saved', receipt: existing };
      const previousJob = jobs.get(requestId); if (previousJob) return { ...previousJob, receipt: previousJob.receipt || null };
      if (!running || recent.length < 4 || !current) throw error('Let four chords play before saving this moment.', 409);
      if (!library.status().available) throw error(library.status().error || 'The chord library is unavailable.', 503);
      if ([...jobs.values()].filter(j => ['collecting', 'saving'].includes(j.status)).length >= 2) throw error('Two passages are already being saved. Wait for them to finish.', 429);
      while (jobs.size >= 20) { const key = [...jobs.keys()].find(key => !['collecting','saving'].includes(jobs.get(key).status)); if (!key) break; jobs.delete(key); }
      const job = { id: randomUUID(), requestId, status: 'collecting', message: 'Keeping four chords before this moment and the four starting here…',
        begin: current.meta.ordinal - 4, end: current.meta.ordinal + 3, capturedAt: new Date(now()).toISOString(), tick: tickAt(now()) };
      jobs.set(requestId, job); return { id: job.id, requestId, status: job.status, message: job.message };
    }); },
    library(offset = 0) {
      if (!Number.isInteger(offset) || offset < 0 || offset > 1999) throw error('Invalid library page.');
      const status = library.status(); return { ...status, receipts: library.list(offset), offset, nextOffset: offset + 50 < status.count ? offset + 50 : null };
    },
    audio(sha256) { return library.audio(sha256); },
    listen(res) { if (!running || !monitor) throw error('Start broadcasting, then press Listen here.', 409); return monitor.subscribe(res); },
    async receipt() {
      requireEnabled(); if (!lastInfo) throw error('Start Jazz before making a chord receipt.', 409);
      const record = { format: JAZZ_NOW_FORMAT, issuedAt: new Date(now()).toISOString(), tick: tickAt(now()), info: lastInfo,
        settings: { ...saved.settings }, message: 'A signed chord snapshot. Use I dig this! to save eight chords with replay audio.' };
      return { record, publicKey: signer.publicKey, signature: await signer.sign(record) };
    },
    context() {
      requireEnabled(); if (!lastInfo) throw error('Start Jazz before naming this set.', 409);
      const matching = [...recent.map(c => c.meta), ...(current ? [current.meta] : [])]
        .filter(c => c.style === lastInfo.style && c.key === lastInfo.key).slice(-8);
      return validateJazzContext({ ...lastInfo, motif: renderer.events.filter(e => e.role === 'melody').map(e => e.note).slice(0, 8),
        ...(matching.length ? { progression: matching.map(c => ({ root: c.root, quality: c.quality })) } : {}) });
    },
    beat(input) {
      requireEnabled();
      if (!running || !renderer?.info || input.targetSet !== renderer.info.set || input.targetSeed !== renderer.info.seed || typeof input.requestId !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(input.requestId)) throw error('The set changed. Your paid title and beat remain saved; apply them to the current set when ready.', 409);
      let result; try { result = validateJazzResult(input.result); } catch { throw error('The saved beat was invalid.'); }
      renderer.configure({ jazzPart: { ...input, result } }); return { queued: true };
    },
    // Deterministic clock/audio advancement is injected in tests; production uses schedule().
    advance(frames = 1) { if (automatic || !Number.isInteger(frames) || frames < 1 || frames > 500) throw new Error('Manual rendering is disabled.'); for (let i = 0; i < frames; i++) renderFrame(); periodic(); },
    async close() {
      closing = true; voiceBuild.abort(); playerVoices.close(); clearTimeout(timer); clearTimeout(announceTimer); world.close?.();
      const voiceCleanup = voice.close();
      await chain; await haltResources();
      await Promise.allSettled([...tasks, voiceCleanup]); await captureChain; await persistence; await library.close(); await learning.close();
    }
  };
  if (enabled) {
    let history = [];
    try {
      const values = getNamedFeedback();
      if (Array.isArray(values)) history = values.slice(-32);
    } catch {}
    for (const item of history) {
      try { await service.learnNamed(item); } catch { /* Keep processing other completed feedback. */ }
    }
    for (const receipt of library.list().slice(0, 32).reverse()) {
      try { await learnSaved(receipt); } catch { /* Older verified receipts may omit preference data. */ }
    }
  }
  if (enabled && saved.running && !storageError) remember(serialized(startSource).catch(() => { if (automatic) remember(recover('Jazz is retrying its server connection.')); }));
  return service;
}

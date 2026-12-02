// SPDX-License-Identifier: GPL-3.0-only
import { DJ_NOTES, DJ_STYLES, DJRandom, djClamp, djMakeBank } from './jazz-core.mjs?v=19';
import { genreMeter } from './jazz-genres.mjs?v=2';
import { loadJazzRecordings } from './jazz-acoustic.mjs?v=3';
import { JAZZ_MAX_VOLUME, JAZZ_MOODS, JAZZ_OPENING_MIX_FIELDS, JAZZ_PART_STYLE_FIELDS, JAZZ_SHUFFLE_FIELDS, JAZZ_SHUFFLE_MODES,
  djShuffleSettings, djTimeSeed, jazzCurrentMoodMix, jazzInstrumentGenres, jazzMood, jazzMoodStationFits,
  jazzShuffleMinutes, jazzStageGenre, jazzStageTitle } from './jazz-settings.mjs?v=13';
import { makeJazzSettingsLink, readJazzSettingsLink } from './jazz-share.mjs?v=11';
import { makeJazzStationLink, readJazzStationLink } from './jazz-station-link.mjs?v=10';
import { createJazzStations, loadLastJazzStation } from './jazz-stations.mjs?v=13';
import { createJazzBandUI } from './jazz-band-ui.mjs?v=15';
import { createJazzAnnouncer, createJazzVoiceSettings } from './jazz-announcer.mjs?v=10';
import { createJazzBroadcast } from './jazz-broadcast.mjs?v=6';
import { makeJazzScatBank } from './jazz-scat.mjs';
import { createJazzAudioPath } from './jazz-audio-path.mjs?v=3';
import { parseJazzDotVoice } from './jazz-dot-voices.mjs';
import { JAZZ_DEFAULT_SETTINGS, validateJazzArrangement } from './jazz-radio-contract.mjs?v=7';
import { loadLearnedProgressions, readLegacyProgressions, rememberLikedProgression, showEarlierRecordings } from './jazz-library.mjs?v=11';
import { createListenerCounter } from './listener-analytics.mjs';
import { prepareBeatmap } from './beatmap/render-request.mjs?v=9';
import { loadBeatmapProjects } from './beatmap/live-project.mjs';

void (async () => {
  const $ = id => document.getElementById(id), storageKey = 'doodle-jazz-browser-v1';
  const android = window.doodleJazzAndroid;
  const shareAddress = 'https://moswald14.github.io/doodle-jazz/';
  if (android) document.documentElement.classList.add('android-app');
  $('desktop-download').hidden = typeof window.doodleJazzDesktopVoice !== 'function' || Boolean(window.doodleJazzDesktopUpdates);
  const parts = ['piano', 'bass', 'drums'];
  const guestPlayers = [['tenor-sax', 'sax'], ['scat-singer', 'singer']];
  const leadSwitches = [['piano-solos', 'pianoSolos'], ['bass-solos', 'bassSolos'], ['drum-solos', 'drumFills'], ...guestPlayers];
  const soloLabels = { sax: 'Tenor sax solo', piano: 'Piano solo', drums: 'Drum solo', bass: 'Bass solo', scat: 'Scat solo' };
  const defaults = { ...JAZZ_DEFAULT_SETTINGS, sax: true, volume: 45, muted: false, night: false, neverStop: false,
    voice: true, mood: 'balanced', shuffleMinutes: 0, shuffleMode: 'random', shuffleKey: false, shuffleMeter: false,
    trackMutes: { piano: false, bass: false, drums: false } };
  const prefs = { ...defaults, trackMutes: { ...defaults.trackMutes } };
  let learnedProgressions = readLegacyProgressions();
  let favoriteProgressions = learnedProgressions;
  let likeTarget = null, likesPending = 0;
  let assignments = {};
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (stored && typeof stored === 'object') {
      if (Object.hasOwn(DJ_STYLES, stored.style)) prefs.style = stored.style;
      for (const [id, lo, hi] of [['tempo',55,180],['swing',50,72],['volume',0,JAZZ_MAX_VOLUME],['room',0,100],['piano',0,100],['bass',0,100],['drums',0,100]]) {
        if (Number.isFinite(stored[id])) prefs[id] = Math.round(djClamp(stored[id], lo, hi));
      }
      for (const id of ['muted', 'night', 'neverStop', 'voice', 'shuffleKey', 'shuffleMeter']) if (typeof stored[id] === 'boolean') prefs[id] = stored[id];
      prefs.shuffleMinutes = jazzShuffleMinutes(stored.shuffleMinutes, prefs.neverStop);
      if (JAZZ_SHUFFLE_MODES.includes(stored.shuffleMode)) prefs.shuffleMode = stored.shuffleMode;
      prefs.mood = jazzMood(stored.mood);
      for (const id of parts) if (typeof stored.trackMutes?.[id] === 'boolean') prefs.trackMutes[id] = stored.trackMutes[id];
      Object.assign(prefs, validateJazzArrangement({ sax: defaults.sax, ...stored }));
    }
  } catch (_) { /* Playback also works when browser storage is unavailable. */ }
  let sharedStation, sharedSource, invalidSettingsLink = false;
  try {
    sharedStation = await readJazzStationLink(location.href);
    const shared = sharedStation?.settings ?? readJazzSettingsLink(location.href);
    if (shared) {
      const { drumSource, ...settings } = shared;
      sharedSource = drumSource;
      Object.assign(prefs, settings);
    }
    if (sharedStation) favoriteProgressions = sharedStation.progressions;
  } catch { invalidSettingsLink = true; }
  let activeStation = sharedStation ?? (sharedSource ? null : await loadLastJazzStation());
  if (activeStation && !sharedStation) {
    Object.assign(prefs, validateJazzArrangement(activeStation.settings),
      Object.fromEntries(JAZZ_SHUFFLE_FIELDS.map(key => [key, activeStation.settings[key]])),
      { trackMutes: { ...activeStation.settings.trackMutes } });
    favoriteProgressions = activeStation.progressions;
  }
  let openingSeed = djTimeSeed(), nextOpeningSeed = null;
  let nextMixedStation = true;
  try {
    const stored = sharedStation ? null : JSON.parse(localStorage.getItem('jazz-player-voices'));
    if (stored) for (const part of parts) if (stored[part]) assignments[part] = parseJazzDotVoice(stored[part]);
  } catch {}
  const save = () => { if (!sharedSource) try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch {} };
  const openingOverrides = new Set();
  let context = null, node = null, master = null, wet = null, analyser = null, musicGate = null;
  const previousMixes = [];
  let movingStation = false, navigationVersion = 0;
  let state = 'idle', busy = false, sessionToken = 0, meterData;
  const listenerCounter = createListenerCounter(() =>
    state === 'playing' && context?.state === 'running' && !prefs.muted && prefs.volume > 0 && outputRms() > 0.00003);
  let pendingChange = false;
  let lastInfo = null;
  let pendingShuffle = null, previousSettings = null, announceScene = null;
  let nextShuffleAt;
  const drumSourceKey = 'doodle-jazz-drum-source-v1';
  let drumSelection = { beatmap: null, beatmapRevision: 0 };
  const voiceSettings = createJazzVoiceSettings();
  if (android) {
    voiceSettings.news = false;
    voiceSettings.spots = false;
  }
  const announcer = createJazzAnnouncer({
    getContext: () => state === 'playing' ? context : null,
    volume: preview => (preview || prefs.voice) && !prefs.muted ? prefs.volume * voiceSettings.volume / 10000 : 0,
    selectedVoice: () => voiceSettings.voice,
    signoff: () => voiceSettings.signoff,
    fadeOut: fadeBand,
    fadeIn: wakeBand,
    onStatus(message, speaking) {
      $('voice-status').textContent = message;
      $('announce-preview').disabled = speaking;
      broadcast.speaking(speaking);
      updateLiveLabel();
      const holding = announcer.holds(context);
      if (holding) $('signal').value = 0;
    },
    onResumeFailure() {
      paintState('paused');
      notice('Press Resume jazz to continue after the announcement.');
    }
  });
  const broadcast = createJazzBroadcast({ announcer, settings: voiceSettings,
    enabled: () => state === 'playing' && prefs.voice && !prefs.muted && prefs.volume > 0 && voiceSettings.volume > 0 });
  const getStation = () => ({
    info: lastInfo,
    beatmap: Boolean(drumSelection.beatmap || lastInfo?.rememberedGrooveId),
    learning: { patterns: favoriteProgressions.length }
  });
  const band = createJazzBandUI({
    getSettings: () => prefs,
    getStation,
    changeSettings(patch) {
      if (!node && Object.hasOwn(patch, 'beatsPerBar')) openingOverrides.add('beatsPerBar');
      if (!node && JAZZ_PART_STYLE_FIELDS.some(field => Object.hasOwn(patch, field))) openingOverrides.add('style');
      if (Object.hasOwn(patch, 'beatPattern')) selectBandDrums();
      Object.assign(prefs, validateJazzArrangement({ ...prefs, ...patch }));
      paintPrefs();
      save();
      composition(patch);
    }
  });
  function playbackBank(bank, recordings) {
    const voices = { ...bank, scat: makeJazzScatBank(bank.rate), sax: recordings.sax ?? bank.accordion };
    for (const part of ['piano', 'bass']) if (!assignments[part] && recordings[part]) voices[part] = recordings[part];
    if (!assignments.drums && recordings.drums) voices.drumKit = recordings.drums;
    if (assignments.piano) delete voices.accordion;
    return voices;
  }
  function prepareBank(voices) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./jazz-voice-worker.mjs?v=3', import.meta.url), { type: 'module' });
      const timer = setTimeout(() => finish(null, 'The sound took too long to prepare. Try a simpler sound.'), 20000);
      function finish(result, error) {
        clearTimeout(timer);
        worker.terminate();
        if (error) reject(new Error(error));
        else resolve(result);
      }
      worker.onmessage = ({ data }) => finish(data.bank, data.error);
      worker.onerror = () => finish(null, 'This browser could not prepare the Dot Wave sound.');
      worker.postMessage(voices);
    });
  }
  function paintBand() {
    band.paint(getStation(), prefs, state === 'starting');
  }

  async function openSavedDrums() {
    let source = sharedSource;
    if (!source) try { source = localStorage.getItem(drumSourceKey); } catch {}
    if (source !== 'beatmap') return;
    const { draft, applied } = loadBeatmapProjects();
    const choices = [
      draft && { project: draft, program: draft.editor?.jazzProgram === true },
      applied, { project: null, program: false }
    ];
    for (const option of choices) if (option) {
      try {
        const map = await prepareBeatmap({ action: 'band', ...option });
        if (!drumSelection.beatmapRevision) {
          drumSelection = { beatmap: map, beatmapRevision: 1 };
          paintBand();
        }
        return;
      } catch {}
    }
  }

  function selectBandDrums() {
    if (!drumSelection.beatmap && !lastInfo?.rememberedGrooveId) return;
    drumSelection = { beatmap: null, beatmapRevision: drumSelection.beatmapRevision + 1 };
    if (!sharedSource) try { localStorage.setItem(drumSourceKey, 'band'); } catch {}
    node?.port.postMessage(drumSelection);
  }
  async function prepareSavedDrums(id, groove) {
    const map = await prepareBeatmap({ action: 'band', project: groove.project, program: groove.program });
    return { id, map, startIndex: groove.startIndex };
  }

  function progressionMemory(station = activeStation) {
    if (!station) return learnedProgressions;
    const unique = new Map();
    for (const item of [...station.progressions, ...learnedProgressions]) {
      const key = JSON.stringify([item.style, item.tonic, item.chords]);
      const earlier = unique.get(key);
      unique.set(key, earlier ? { ...earlier, weight: Math.max(earlier.weight, item.weight) } : item);
    }
    return [...unique.values()].slice(0, 32);
  }

  function learn(progressions) {
    learnedProgressions = progressions;
    favoriteProgressions = progressionMemory();
    node?.port.postMessage({ composition: { favoriteProgressions } });
    paintBand();
  }

  async function playSavedGroove(entry) {
    const groove = entry.receipt.groove, token = sessionToken;
    const startup = play({ savedGroove: true }); // Resume from the button gesture before waiting for the drum renderer.
    const source = await prepareSavedDrums(entry.id, groove);
    await startup;
    if (!node || token !== sessionToken || state !== 'playing') throw new Error('Start Jazz to play this groove with the band.');
    const anchor = entry.receipt.chords[4];
    const tonic = entry.progression?.tonic ?? DJ_NOTES.indexOf(anchor.key.split(' ')[0]);
    const progression = { style: anchor.style, tonic, chords: entry.receipt.chords.map(({ root, quality }) => ({ root, quality })) };
    const beatOnly = entry.receipt.rhythmOnly === true;
    const arrangement = validateJazzArrangement({ ...groove, beatOnly, phraseBars: 8, keyRoot: progression.tonic,
      favorLikes: prefs.favorLikes });
    Object.assign(prefs, { style: progression.style, tempo: groove.tempo, swing: Math.round(groove.swing * 100),
      ...arrangement });
    paintPrefs();
    save();
    pendingShuffle = null;
    announceScene = null;
    paintShuffle();
    node.port.postMessage({ playGroove: { source, progression, tempo: groove.tempo, swing: groove.swing,
      ...arrangement } });
    $('earlier-recording-status').textContent = `${groove.project.name} starts on the next bar.`;
  }
  function bandAnnouncement(info, previous, scene) {
    if (!prefs.voice || !previous) return [];
    if (scene?.station?.name) return ['You’re tuned to ' + scene.station.name + '.'];
    if (info.soloStarted) return [{ sax: 'Take it away, tenor.', piano: 'Let’s give the keys a little room.',
      drums: 'The drummer has the floor.', bass: 'Here’s the bass on its own.', scat: 'Let’s hear from the singer.' }[info.solo]].filter(Boolean);
    if (info.beatOnly && !previous.beatOnly) return ['Here comes a drum break.'];
    if (!info.beatOnly && info.singer && !previous.singer) return ['Our scat singer is joining us.'];
    if (!info.beatOnly && info.sax && !previous.sax) return ['There’s the tenor sax joining the band.'];
    return scene || info.style !== previous.style ? ['Here’s ' + $('track-name').textContent + '.'] : [];
  }
  function paintLike() {
    const like = $('dig-this');
    like.disabled = state !== 'playing' || !likeTarget;
    like.title = 'Teach the band this progression';
  }
  async function rememberLike() {
    if (!likeTarget || state !== 'playing') return;
    const target = likeTarget;
    likesPending++;
    try {
      learn(await rememberLikedProgression(target));
      if (likesPending === 1) notice('The band will remember that progression.');
    } catch {
      notice('Your browser could not save this like.', true);
    } finally {
      likesPending--;
    }
  }
  function notice(text, error = false) { $('status').textContent = text; $('status').classList.toggle('error', error); }
  function updateLiveLabel() {
    $('live-label').textContent = state === 'playing' ? (announcer.holds(context) ? 'ON THE MIC' : 'ON & ON')
      : state === 'paused' ? 'TAKING FIVE' : state === 'starting' ? 'TUNING UP' : 'TAKE A SEAT';
  }
  function paintShuffle() {
    $('shuffle-settings').disabled = state === 'starting' || Boolean(pendingShuffle);
    paintNavigation();
  }
  function paintLeadSwitches() {
    for (const [id, field] of leadSwitches) {
      $(id).checked = prefs[field];
      $(id).disabled = prefs.beatOnly && field !== 'drumFills';
    }
    $('sax-solo').disabled = state !== 'playing' || !prefs.sax || prefs.beatOnly;
  }
  function setShuffleDeadline(seconds = lastInfo?.seconds ?? 0) {
    nextShuffleAt = prefs.shuffleMinutes ? seconds + prefs.shuffleMinutes * 60 : Infinity;
  }
  function paintState(next) {
    const changed = state !== next;
    state = next;
    const playing = next === 'playing';
    if (changed) {
      if (playing) listenerCounter?.start();
      else listenerCounter?.stop();
    }
    document.body.classList.toggle('playing', playing);
    document.body.dataset.audioState = next;
    if (changed) android?.state(next, $('track-name').textContent);
    $('play-text').textContent = playing ? 'Pause jazz' : next === 'starting' ? 'Warming up…' : next === 'paused' ? 'Resume jazz' : 'Play jazz';
    $('play').setAttribute('aria-label', $('play-text').textContent);
    $('play-icon').innerHTML = playing ? '<path d="M5 3h3v14H5Zm7 0h3v14h-3Z"/>' : '<path d="M5 2.7L17 10 5 17.3Z"/>';
    $('play').disabled = next === 'starting' || playing && prefs.neverStop;
    $('stop').disabled = next === 'idle' || prefs.neverStop;
    updateLiveLabel();
    paintShuffle();
    paintLeadSwitches();
    if (!playing) { $('signal').value = 0; document.querySelectorAll('.beat-dots i').forEach(e => e.classList.remove('active')); }
    if (!android && 'mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : next === 'paused' ? 'paused' : 'none';
    paintBand();
    paintLike();
  }
  function paintPrefs() {
    for (const id of ['volume', 'tempo', 'swing', 'room', 'piano', 'bass', 'drums']) $(id).value = prefs[id];
    for (const id of ['volume', 'swing', 'room', 'piano', 'bass', 'drums']) $(id + '-value').textContent = prefs[id] + '%';
    $('tempo-value').textContent = prefs.tempo + ' BPM';
    $('tempo').setAttribute('aria-valuetext', prefs.tempo + ' beats per minute');
    document.documentElement.classList.toggle('night', prefs.night);
    $('night').setAttribute('aria-pressed', prefs.night);
    $('mute').setAttribute('aria-pressed', prefs.muted);
    $('mute').setAttribute('aria-label', prefs.muted ? 'Unmute jazz' : 'Mute jazz');
    $('mute').textContent = prefs.muted ? 'Unmute' : 'Mute';
    $('never-stop').setAttribute('aria-pressed', prefs.neverStop);
    $('never-stop-status').textContent = prefs.neverStop ? 'Playback locked' : '';
    $('shuffle-interval').value = prefs.shuffleMinutes;
    $('shuffle-mode').value = prefs.shuffleMode;
    $('shuffle-mode').disabled = !prefs.shuffleMinutes;
    $('mood').value = prefs.mood;
    $('shuffle-key').checked = prefs.shuffleKey;
    $('shuffle-meter').checked = prefs.shuffleMeter;
    paintLeadSwitches();
    $('voice-updates').checked = prefs.voice;
    paintBand();
    document.querySelectorAll('[data-mute]').forEach(e => {
      const role = e.dataset.mute, muted = prefs.trackMutes[role];
      e.setAttribute('aria-pressed', muted); e.setAttribute('aria-label', (muted ? 'Unmute ' : 'Mute ') + role);
      e.title = e.getAttribute('aria-label'); e.textContent = muted ? 'Unmute' : 'Mute';
    });
    if (!context) {
      paintStage(prefs, activeStation?.seed ?? openingSeed);
      const pianoStyle = prefs.pianoStyle === 'genre' ? prefs.style : prefs.pianoStyle;
      const keyboard = pianoStyle === 'polka' && !assignments.piano ? 'Accordion' : 'Piano';
      $('track-info').textContent = prefs.beatOnly ? 'Drums' : [keyboard, 'upright bass', 'drums',
        ...(prefs.sax ? ['tenor sax'] : []), ...(prefs.singer ? ['scat singer'] : [])].join(' · ');
    }
  }
  function paintStage(settings, seed = settings.seed) {
    const genre = jazzStageGenre(settings), title = settings.namedTitle || jazzStageTitle(settings, seed);
    if ($('player').dataset.genre !== genre) $('player').dataset.genre = genre;
    if ($('track-name').textContent !== title) $('track-name').textContent = title;
    const name = title.slice(0, 48).trimEnd();
    if ($('station-name').placeholder !== name) $('station-name').placeholder = name;
  }
  function sendLevels() {
    const levels = {};
    for (const role of ['piano', 'bass', 'drums']) levels[role] = prefs.trackMutes[role] ? 0 : prefs[role] / 100;
    node?.port.postMessage({ levels });
  }
  function masterVolume() {
    const volume = prefs.volume / 100;
    const level = volume <= 1 ? Math.pow(volume, 1.7) : volume;
    if (context && master) master.gain.setTargetAtTime(prefs.muted ? 0 : level * 1.25, context.currentTime, 0.025);
    if (prefs.muted || !prefs.volume) announcer.cancel();
  }
  function composition(change) {
    node?.port.postMessage({ composition: change });
    if (node) { pendingChange = true; notice('The trio will pick up your changes at a bar line.'); }
  }
  function makeRoom(ctx) {
    const length = Math.floor(ctx.sampleRate * 1.05), impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    const rng = new DJRandom(31415);
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel); let smooth = 0;
      for (let i = 0; i < length; i++) {
        smooth += ((rng.next() * 2 - 1) - smooth) * 0.45;
        samples[i] = smooth * Math.pow(1 - i / length, 3.5) * (i < ctx.sampleRate * 0.015 ? i / (ctx.sampleRate * 0.015) : 1);
      }
    }
    const convolver = ctx.createConvolver(); convolver.buffer = impulse; return convolver;
  }
  function receive(info, token) {
    if (token !== sessionToken || !context) return;
    if (info.grooveError) { $('earlier-recording-status').textContent = info.grooveError; return; }
    if (info.beatmapError) { notice(info.beatmapError, true); return; }
    if (info.sceneApplied) {
      if (info.sceneApplied === pendingShuffle?.id) {
        const { station, bandDrumRevision, label } = pendingShuffle;
        announceScene = pendingShuffle;
        pendingShuffle = null; pendingChange = false;
        if (station) applyStation(station, bandDrumRevision);
        paintShuffle();
        wet?.gain.setTargetAtTime(prefs.room / 100 * 0.45, context.currentTime, 0.12);
        notice(station ? label + ' is on the air.' : 'The trio has picked up your new settings.');
      }
      return;
    }
    if (info.jazzBuffer) {
      if (info.jazzBuffer === 'filling') notice(info.underruns ? 'Refilling the audio buffer…' : 'Buffering jazz…');
      if (info.jazzBuffer === 'ready') notice('The band is playing.');
      return;
    }
    if (!Number.isInteger(info.chordIndex)) return;
    if (info.beatOnly || info.like) {
      likeTarget = info.beatOnly ? null : info.like;
      paintLike();
    }
    const previouslyPlaying = lastInfo;
    lastInfo = info;
    if (info.beat === 0) {
      paintStage(info);
      if (info.tonic !== previouslyPlaying?.tonic || info.beatsPerBar !== previouslyPlaying?.beatsPerBar ||
        info.rememberedGrooveId !== previouslyPlaying?.rememberedGrooveId) paintBand();
      if (announceScene?.timed) setShuffleDeadline(info.seconds);
      broadcast.tick(info.seconds, {
        lines: bandAnnouncement(info, previouslyPlaying, announceScene),
        setChanged: Boolean(announceScene), atHead: !info.solo && info.phraseRole === 'call'
      });
      announceScene = null;
    }
    if (state === 'playing' && info.seconds >= nextShuffleAt && !$('shuffle-settings').disabled) void timedShuffle(info.seconds);
    if (pendingChange && !pendingShuffle && info.beat === 0 && info.style === prefs.style && info.tempo === prefs.tempo && Math.abs(info.swing - prefs.swing / 100) < 0.001) {
      pendingChange = false;
      notice('The trio is finding a new way. Stay awhile.');
    }
    const beatLabel = info.beatmapName ? ` · ${info.beatmapName} ${info.beatmapFinished ? 'finished' : `M${info.beatmapMeasure}`}` : '';
    const keyLabel = info.beatOnly ? '' : info.key + ' · ';
    $('track-info').textContent = keyLabel + info.tempo + ' BPM' + beatLabel;
    $('position').textContent = soloLabels[info.solo] ?? (info.beatOnly ? 'DRUM BREAK' : 'ON AIR');
    const s = Math.floor(info.seconds), h = Math.floor(s / 3600);
    $('elapsed').textContent = (h ? h + ':' : '') + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    if (document.querySelector('.beat-dots').children.length !== info.beatsPerBar) paintBand();
    document.querySelectorAll('.beat-dots i').forEach((e, i) => e.classList.toggle('active', state === 'playing' && i === info.beat));
  }
  function applyOpeningMix(seed) {
    const keepStyle = openingOverrides.has('style') || jazzInstrumentGenres(prefs).some(genre => genre !== prefs.style);
    const fields = JAZZ_OPENING_MIX_FIELDS.filter(field => !openingOverrides.has(field) && (field !== 'style' || !keepStyle));
    if (!fields.length) return;
    const settings = djShuffleSettings(keepStyle ? prefs : { mood: prefs.mood }, seed);
    const useGenreMeter = !openingOverrides.has('beatsPerBar') && prefs.beatsPerBar === genreMeter(prefs.style);
    for (const field of fields) prefs[field] = settings[field];
    if (useGenreMeter) prefs.beatsPerBar = genreMeter(prefs.style);
    $('shuffle-info').textContent = '';
    paintPrefs();
  }

  async function play({ savedGroove = false } = {}) {
    if (busy || state === 'playing') return;
    busy = true;
    announcer.cancel(false);
    const token = sessionToken;
    const freshSeed = djTimeSeed();
    try {
      if (context) {
        await context.resume();
        if (token !== sessionToken) return;
        if (context.state !== 'running') throw new Error('Playback was interrupted. Press Resume jazz to try again.');
        wakeBand(context);
        paintState('playing'); notice('The band is playing.');
        return;
      }
      broadcast.reset();
      paintState('starting'); notice('Getting the trio together…');
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) throw new Error('Open Doodle Jazz in a current version of Chrome, Edge, Firefox or Safari.');
      const ctx = new Audio({ latencyHint: 'playback' }); context = ctx;
      // Resume directly from the Play gesture before any asynchronous preparation.
      await ctx.resume();
      if (token !== sessionToken) return;
      if (!ctx.audioWorklet) throw new Error('Open the HTTPS address for Doodle Jazz, then press Play.');
      const recordingLoad = loadJazzRecordings(ctx);
      let bank;
      if (parts.some(part => assignments[part])) {
        try { bank = await prepareBank(assignments); }
        catch { assignments = {}; }
      }
      const [recordings] = await Promise.all([recordingLoad, initialDrums, initialMemory]);
      if (token !== sessionToken) return;
      const seed = activeStation?.seed ?? nextOpeningSeed ?? freshSeed;
      openingSeed = seed;
      nextOpeningSeed = null;
      if (!savedGroove && !sharedSource && !activeStation) applyOpeningMix(seed);
      const created = await createJazzAudioPath(ctx, {
        bank: playbackBank(bank ?? djMakeBank(), recordings), ...drumSelection, config: {
          ...validateJazzArrangement(prefs), seed, style: prefs.style, tempo: prefs.tempo, swing: prefs.swing / 100, favoriteProgressions
        }
      });
      if (token !== sessionToken) { created.port.close(); created.disconnect(); return; }
      node = created;
      node.port.onmessage = e => receive(e.data, token);
      node.onprocessorerror = () => { if (token === sessionToken) { stop(); notice('The trio was interrupted. Press Play jazz to start a fresh session.', true); } };
      master = ctx.createGain(); master.gain.value = 0;
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -12; compressor.knee.value = 10; compressor.ratio.value = 3;
      compressor.attack.value = 0.006; compressor.release.value = 0.18;
      analyser = ctx.createAnalyser(); analyser.fftSize = 512; meterData = new Float32Array(analyser.fftSize);
      const room = makeRoom(ctx); wet = ctx.createGain(); wet.gain.value = prefs.room / 100 * 0.45;
      const dry = ctx.createGain(); dry.gain.value = 0.92;
      node.connect(dry).connect(compressor); node.connect(room).connect(wet).connect(compressor);
      musicGate = ctx.createGain();
      compressor.connect(analyser).connect(master).connect(musicGate).connect(ctx.destination);
      sendLevels(); masterVolume();
      ctx.onstatechange = () => {
        if (token !== sessionToken || ctx !== context) return;
        if (!busy && state === 'playing' && ctx.state !== 'running' && !announcer.holds(ctx)) {
          paintState('paused');
          notice('Playback paused. Press Resume jazz when you are ready.');
        }
      };
      if (!android && 'mediaSession' in navigator) {
        if ('MediaMetadata' in window) navigator.mediaSession.metadata = new MediaMetadata({ title: 'Doodle Jazz', artist: 'Doodleverse', album: 'The everlasting trio' });
      }
      openingOverrides.clear();
      paintState('playing'); notice(node.jazzBuffered ? 'Buffering jazz…' : 'The band is playing.');
    } catch (error) {
      if (token === sessionToken) { stop(); notice(error.message || 'Could not start playback. Reload Doodle Jazz, then press Play.', true); }
    } finally { busy = false; }
  }
  function fadeBand(ctx) {
    if (!musicGate || ctx !== context || ctx?.state !== 'running') return Promise.resolve();
    musicGate.gain.setTargetAtTime(0, ctx.currentTime, 0.007);
    return new Promise(resolve => setTimeout(resolve, 50));
  }
  function wakeBand(ctx) {
    if (musicGate && ctx === context && ctx?.state === 'running') {
      musicGate.gain.setTargetAtTime(1, ctx.currentTime, 0.018);
    }
  }
  async function pause(force = false) {
    if (force && state === 'starting') { stop(); return; }
    if (busy || !context || state !== 'playing' || (prefs.neverStop && !force)) return;
    busy = true;
    try {
      announcer.cancel(false);
      const ctx = context; await fadeBand(ctx);
      if (ctx === context) await ctx.suspend();
      if (ctx === context) { paintState('paused'); notice('Taking five. Resume whenever you like.'); }
    } catch (_) { notice('Could not pause. Use Stop to end this session.', true); }
    finally { busy = false; }
  }
  function stop() {
    sessionToken++;
    pendingShuffle = null;
    announceScene = null;
    lastInfo = null;
    openingSeed = djTimeSeed();
    setShuffleDeadline(0);
    likeTarget = null;
    nextOpeningSeed = null;
    announcer.cancel(false);
    broadcast.reset();
    const old = context, oldNode = node;
    const quiet = fadeBand(old);
    if (oldNode) oldNode.port.onmessage = null;
    context = node = master = wet = analyser = musicGate = null;
    pendingChange = false;
    if (old) old.onstatechange = null;
    void quiet.finally(() => {
      if (oldNode) { oldNode.port.close(); oldNode.disconnect(); }
      if (old && old.state !== 'closed') old.close().catch(() => {});
    });
    paintState('idle'); paintPrefs(); $('elapsed').textContent = '00:00'; $('position').textContent = 'THE ROOM IS YOURS';
    notice('The room is quiet. Come back anytime.');
  }
  $('play').addEventListener('click', () => state === 'playing' ? pause() : play());
  const stopPlayback = () => { if (!prefs.neverStop) stop(); };
  $('stop').addEventListener('click', stopPlayback);
  $('never-stop').addEventListener('click', () => {
    prefs.neverStop = !prefs.neverStop;
    if (prefs.neverStop && !prefs.shuffleMinutes) {
      prefs.shuffleMinutes = 60;
      setShuffleDeadline();
    }
    paintPrefs();
    paintState(state);
    save();
    if (prefs.neverStop && state !== 'playing') void play();
  });
  $('shuffle-interval').addEventListener('change', () => {
    prefs.shuffleMinutes = jazzShuffleMinutes(Number($('shuffle-interval').value), prefs.neverStop);
    setShuffleDeadline();
    $('shuffle-mode').disabled = !prefs.shuffleMinutes;
    save();
  });
  $('shuffle-mode').addEventListener('change', () => {
    if (!JAZZ_SHUFFLE_MODES.includes($('shuffle-mode').value)) return;
    prefs.shuffleMode = $('shuffle-mode').value;
    nextMixedStation = true;
    setShuffleDeadline();
    save();
  });
  $('mood').addEventListener('change', () => {
    const mood = jazzMood($('mood').value);
    $('mood').value = mood;
    if (mood === prefs.mood) return;
    prefs.mood = mood;
    setShuffleDeadline();
    save();
    if (mood === 'balanced') {
      notice('Balanced leaves your mix as it is and opens the full range for future shuffles.');
      return;
    }
    previousSettings = musicalSettings();
    // Choosing a mood changes the current feel, retaining the station's chart,
    // players, beatMAP, key and meter. It never requests a new set or seed.
    applySettings({ ...previousSettings, ...jazzCurrentMoodMix(prefs, djTimeSeed()) },
      JAZZ_MOODS[mood].label + ' mix');
    $('undo-shuffle').hidden = false;
  });
  $('voice-updates').addEventListener('change', () => {
    prefs.voice = $('voice-updates').checked;
    save();
    if (prefs.voice) $('voice-status').textContent = 'Speaks when the band changes.';
    else announcer.cancel();
  });
  $('announce-preview').addEventListener('click', () => {
    announcer.say('You’re listening to Doodle Jazz.', { preview: true });
  });
  $('announce-volume').addEventListener('input', () => {
    if (!voiceSettings.volume) announcer.cancel();
  });
  for (const [id, field] of [['shuffle-key', 'shuffleKey'], ['shuffle-meter', 'shuffleMeter']]) $(id).addEventListener('change', () => {
    prefs[field] = $(id).checked;
    save();
  });
  for (const [id, field] of leadSwitches) $(id).addEventListener('change', () => {
    prefs[field] = $(id).checked;
    if (!node) paintPrefs();
    else paintLeadSwitches();
    save();
    composition({ [field]: prefs[field] });
  });
  $('sax-solo').addEventListener('click', () => {
    if (!node || state !== 'playing' || !prefs.sax || prefs.beatOnly) return;
    node.port.postMessage({ cueSaxSolo: true });
    notice('The tenor sax is queued for the next solo spot.');
  });
  $('dig-this').addEventListener('click', () => void rememberLike());

  function paintNavigation() {
    $('next-station').disabled = state === 'starting' || movingStation || Boolean(pendingShuffle?.navigation);
    $('previous-station').disabled = $('next-station').disabled || (!stations.hasAlternate(activeStation?.name) && !previousMixes.length);
  }

  async function moveStation(direction) {
    if ($('next-station').disabled) return;
    const token = sessionToken, version = ++navigationVersion;
    movingStation = true;
    paintNavigation();
    try {
      const station = await stations.next(activeStation?.name, { direction, skipCurrent: true });
      if (token !== sessionToken || version !== navigationVersion) return;
      if (station) { openStation(station, false, true); return; }
      if (direction < 0) {
        const previous = previousMixes.pop();
        if (previous) openStation(previous, false, true);
        return;
      }
      const currentSeed = lastInfo?.seed ?? activeStation?.seed ?? nextOpeningSeed ?? openingSeed;
      previousMixes.push({ name: activeStation?.name ?? '', seed: currentSeed,
        settings: { ...prefs, trackMutes: { ...prefs.trackMutes } }, progressions: favoriteProgressions });
      if (previousMixes.length > 8) previousMixes.shift();
      nextOpeningSeed = openingSeed = djTimeSeed();
      const next = { name: '', seed: openingSeed, settings: { ...prefs, trackMutes: { ...prefs.trackMutes } }, progressions: [] };
      if (node) queueScene('The next set', { newSet: true, seed: openingSeed, favoriteProgressions: progressionMemory(next) }, next, false, true);
      else {
        applyStation(next, drumSelection.beatmapRevision + 1);
        notice('The next set is ready. Press Play jazz.');
      }
    } finally {
      movingStation = false;
      paintNavigation();
    }
  }
  $('previous-station').addEventListener('click', () => void moveStation(-1));
  $('next-station').addEventListener('click', () => void moveStation(1));
  const musicalSettings = () => Object.fromEntries(JAZZ_SHUFFLE_FIELDS.map(key => [key, prefs[key]]));
  function queueScene(label, change = {}, station = null, timed = false, navigation = false) {
    const settings = station?.settings ?? prefs;
    const levels = Object.fromEntries(parts.map(role => [role, settings.trackMutes[role] ? 0 : settings[role] / 100]));
    const id = crypto.randomUUID(), bandDrumRevision = station ? drumSelection.beatmapRevision + 1 : undefined;
    pendingShuffle = { id, label, station, bandDrumRevision, timed: timed || pendingShuffle?.timed, navigation };
    paintShuffle();
    const { style, tempo, swing } = settings;
    const composition = { ...validateJazzArrangement(settings), style, tempo, swing: swing / 100, ...change };
    node.port.postMessage({ scene: { id, composition, levels, bandDrumRevision } });
    notice(label + (state === 'paused' ? ' starts at the next available phrase after you resume.' : ' starts at the next phrase.'));
  }
  function applyStation(station, bandDrumRevision) {
    activeStation = station;
    favoriteProgressions = progressionMemory(station);
    stations.remember(station.name);
    drumSelection = { beatmap: null, beatmapRevision: bandDrumRevision };
    Object.assign(prefs, validateJazzArrangement(station.settings),
      Object.fromEntries(JAZZ_SHUFFLE_FIELDS.map(key => [key, station.settings[key]])),
      { trackMutes: { ...station.settings.trackMutes } });
    previousSettings = null;
    $('undo-shuffle').hidden = true;
    $('shuffle-info').textContent = '';
    paintStationName();
    paintPrefs();
  }
  function openStation(station, timed = false, navigation = false) {
    navigationVersion++;
    const label = station.name ? 'Station “' + station.name + '”' : 'The previous set';
    if (node) {
      queueScene(label, { newSet: true, seed: station.seed, favoriteProgressions: progressionMemory(station) }, station, timed, navigation);
    } else {
      applyStation(station, drumSelection.beatmapRevision + 1);
      if (state === 'idle') notice(label + ' is ready. Press Play jazz.');
    }
  }
  function paintShuffleInfo(label) {
    const genreName = choice => DJ_STYLES[choice === 'genre' ? prefs.style : choice].label;
    const drums = drumSelection.beatmap ? 'Saved beatMAP' : genreName(prefs.beatPattern);
    $('shuffle-info').textContent = [label, prefs.tempo + ' BPM', 'Piano ' + genreName(prefs.pianoStyle),
      'Bass ' + genreName(prefs.bassStyle), 'Drums ' + drums].join(' · ');
  }
  function applySettings(settings, label, timed = false) {
    for (const key of JAZZ_SHUFFLE_FIELDS) prefs[key] = settings[key];
    paintPrefs(); save();
    paintShuffleInfo(label);
    if (node) queueScene(label, {}, null, timed);
    else {
      for (const key of JAZZ_SHUFFLE_FIELDS) openingOverrides.add(key);
      notice(label + ' is ready. Press Play jazz.');
    }
  }
  function shuffleBand(timed = false) {
    previousSettings = musicalSettings();
    const shuffled = djShuffleSettings(prefs, djTimeSeed(), {
      keepDrums: getStation().beatmap, varyKey: prefs.shuffleKey, varyMeter: prefs.shuffleMeter, tonic: lastInfo?.tonic
    });
    applySettings(shuffled, shuffled.label, timed);
    $('undo-shuffle').hidden = false;
  }
  $('shuffle-settings').addEventListener('click', () => shuffleBand());
  async function timedShuffle(seconds) {
    setShuffleDeadline(seconds);
    const mode = prefs.shuffleMode, mood = prefs.mood, deadline = nextShuffleAt, token = sessionToken;
    if (mode !== 'random' && (mode === 'stations' || nextMixedStation)) {
      const station = await stations.next(activeStation?.name, { accepts: station => jazzMoodStationFits(station.settings, mood) });
      if (token !== sessionToken || state !== 'playing' || pendingShuffle || deadline !== nextShuffleAt || mode !== prefs.shuffleMode || mood !== prefs.mood) return;
      if (station) {
        openStation(station, true);
        nextMixedStation = false;
        return;
      }
      if (mode === 'stations') {
        notice(mood === 'balanced' ? 'Save a station to use Auto-shuffle for saved stations.' :
          'No saved station fits this mood. Save one at this mood’s tempo, choose Balanced, or shuffle random mixes.');
        return;
      }
    }
    nextMixedStation = true;
    shuffleBand(true);
  }
  $('undo-shuffle').addEventListener('click', () => {
    if (!previousSettings) return;
    applySettings(previousSettings, 'Your previous settings'); previousSettings = null; $('undo-shuffle').hidden = true;
  });
  async function copyLink(label, buildLink) {
    const field = $('settings-link'), status = $('settings-link-status');
    let link;
    try {
      link = await buildLink();
    } catch {
      status.textContent = 'Could not make the ' + label.toLowerCase() + ' link.';
      return;
    }
    const share = document.querySelector('.jazz-share-options');
    share.open = false;
    field.value = link;
    try {
      if (android) android.copy(link);
      else await navigator.clipboard.writeText(link);
      field.hidden = true;
      status.textContent = label + ' link copied.';
      share.querySelector('summary').focus({ preventScroll: true });
    } catch {
      field.hidden = false;
      field.focus();
      field.select();
      status.textContent = 'Copy the selected ' + label.toLowerCase() + ' link.';
    }
  }
  $('copy-settings').addEventListener('click', () =>
    void copyLink('Settings', async () => {
      await initialDrums;
      return makeJazzSettingsLink(shareAddress, prefs, drumSelection.beatmap ? 'beatmap' : 'band');
    }));
  function stationLink(name = activeStation?.name || $('station-name').placeholder) {
    const seed = lastInfo?.seed ?? activeStation?.seed ?? openingSeed;
    const settings = { ...prefs, trackMutes: { ...prefs.trackMutes } };
    return initialMemory.then(() => makeJazzStationLink(shareAddress, settings, seed, favoriteProgressions, name));
  }
  $('copy-station').addEventListener('click', () => void copyLink('Station', () => stationLink()));
  $('mute').addEventListener('click', () => { prefs.muted = !prefs.muted; masterVolume(); paintPrefs(); save(); });
  $('night').addEventListener('click', () => { prefs.night = !prefs.night; paintPrefs(); save(); });
  for (const id of ['volume', 'tempo', 'swing', 'room', 'piano', 'bass', 'drums']) $(id).addEventListener('input', () => {
    if (!node && id !== 'volume') openingOverrides.add(id);
    prefs[id] = Number($(id).value); paintPrefs(); save();
    if (id === 'volume') masterVolume();
    else if (id === 'room' && context) wet?.gain.setTargetAtTime(prefs.room / 100 * 0.45, context.currentTime, 0.05);
    else if (id === 'tempo') composition({ tempo: prefs.tempo });
    else if (id === 'swing') composition({ swing: prefs.swing / 100 });
    else sendLevels();
  });
  document.querySelectorAll('[data-style]').forEach(button => button.addEventListener('click', () => {
    if (!node) for (const key of ['style', 'tempo', 'swing']) openingOverrides.add(key);
    const useGenreMeter = (node || !openingOverrides.has('beatsPerBar')) && prefs.beatsPerBar === genreMeter(prefs.style);
    prefs.style = button.dataset.style;
    if (useGenreMeter) prefs.beatsPerBar = genreMeter(prefs.style);
    prefs.tempo = DJ_STYLES[prefs.style].tempo; prefs.swing = Math.round(DJ_STYLES[prefs.style].swing * 100);
    const genres = { pianoStyle: 'genre', bassStyle: 'genre', beatPattern: 'genre' };
    Object.assign(prefs, genres);
    $('shuffle-info').textContent = '';
    paintPrefs(); save();
    composition({ style: prefs.style, tempo: prefs.tempo, swing: prefs.swing / 100, beatsPerBar: prefs.beatsPerBar, ...genres });
    if (!node) notice(DJ_STYLES[prefs.style].name + ' is ready. Press Play jazz.');
  }));
  document.querySelectorAll('[data-mute]').forEach(button => button.addEventListener('click', () => {
    const role = button.dataset.mute; prefs.trackMutes[role] = !prefs.trackMutes[role];
    sendLevels(); paintPrefs(); save();
  }));
  window.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || /INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY/.test(event.target.tagName) || event.target.isContentEditable) return;
    if (event.code === 'Space') { event.preventDefault(); state === 'playing' ? pause() : play(); }
    else if (event.key.toLowerCase() === 'm') $('mute').click();
    else if (event.key.toLowerCase() === 'n') void moveStation(1);
  });
  if (!android && 'mediaSession' in navigator) for (const [action, handler] of [['play', play], ['pause', () => pause()], ['stop', stopPlayback], ['nexttrack', () => moveStation(1)], ['previoustrack', () => moveStation(-1)]]) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch (_) {}
  }
  window.addEventListener('pagehide', stop);
  function outputRms() {
    if (!analyser) return 0;
    analyser.getFloatTimeDomainData(meterData);
    let square = 0;
    for (const sample of meterData) square += sample * sample;
    return Math.sqrt(square / meterData.length) * master.gain.value * musicGate.gain.value;
  }
  let meterAt = 0;
  function meterTick(now) {
    if (now - meterAt >= 80 && state === 'playing' && context?.state === 'running' && analyser && !document.hidden) {
      meterAt = now;
      const rms = outputRms();
      $('signal').value = Math.min(1, rms * 9);
    }
    requestAnimationFrame(meterTick);
  }
  setShuffleDeadline(0);
  const initialDrums = openSavedDrums();
  const initialMemory = loadLearnedProgressions().then(learn, () => {});
  const stations = createJazzStations({ buildLink: stationLink, openStation, onChange: paintNavigation });
  function paintStationName() {
    const name = activeStation?.name || '';
    $('stations-heading').textContent = name;
    $('stations-heading').title = name;
    $('stations-heading').hidden = !name;
  }
  paintStationName();
  showEarlierRecordings(playSavedGroove);
  paintPrefs(); paintState('idle'); requestAnimationFrame(meterTick);
  android?.connect({
    pause: () => pause(true),
    stop,
    next: () => moveStation(1),
    previous: () => moveStation(-1),
    async open(url) {
      try {
        const station = await readJazzStationLink(url);
        const settings = station?.settings ?? readJazzSettingsLink(url);
        if (!settings) throw new Error('Missing station');
        openStation(station ?? { name: '', seed: djTimeSeed(), settings, progressions: [] });
      } catch { notice('That Doodle Jazz link could not be opened.', true); }
    }
  });
  if (android) $('android-station-link').addEventListener('click', android.openStation);
  if (sharedStation) notice((sharedStation.name ? 'Station “' + sharedStation.name + '” loaded.' : 'Shared station loaded.') + ' Press Play jazz to start.');
  else if (sharedSource) notice('Shared settings loaded. Press Play jazz to start.');
  if (invalidSettingsLink) notice('This settings link could not be loaded. Press Play jazz to start with your usual settings.', true);
})();

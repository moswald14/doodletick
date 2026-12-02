// SPDX-License-Identifier: GPL-3.0-only
import { createJazzBandUI } from './jazz-band-ui.mjs';
import { DJ_GENRES, genreMeter } from './jazz-genres.mjs';
import { JAZZ_DEFAULT_SETTINGS } from './jazz-radio-contract.mjs';
import { djTimeSeed, JAZZ_MAX_VOLUME, jazzStageGenre, jazzStageTitle } from './jazz-settings.mjs';
import { makeJazzSettingsLink, readJazzSettingsLink } from './jazz-share.mjs';
import { makeJazzStationLink, readJazzStationLink } from './jazz-station-link.mjs';
import { createJazzStations } from './jazz-stations.mjs';

const endpoint = new URL('../api/jazz-radio/', import.meta.url);
const publicJazz = 'https://moswald14.github.io/doodle-jazz/';
const audioFields = ['tempo', 'swing', 'room', 'piano', 'bass', 'drums'];
const parts = ['piano', 'bass', 'drums'];
const switches = {
  'piano-solos': 'pianoSolos', 'bass-solos': 'bassSolos', 'drum-solos': 'drumFills',
  'tenor-sax': 'sax', 'scat-singer': 'singer', 'shuffle-key': 'shuffleKey', 'shuffle-meter': 'shuffleMeter',
};
const voiceFields = {
  'voice-updates': 'enabled', 'announce-news': 'news', 'announce-one-liners': 'oneLiners', 'announce-spots': 'spots',
};
const soloLabels = { piano: 'Piano solo', bass: 'Bass solo', drums: 'Drum solo', sax: 'Tenor sax solo', scat: 'Scat solo' };
const $ = id => document.getElementById(id);
const on = (id, type, handler) => $(id).addEventListener(type, handler);
const put = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
const setValue = (id, value) => { if (document.activeElement !== $(id)) $(id).value = value; };
const clock = seconds => [Math.floor(seconds / 60), seconds % 60].map(x => String(x).padStart(2, '0')).join(':');

async function request(action, body) {
  const response = await fetch(new URL(action, endpoint), {
    cache: 'no-store', signal: AbortSignal.timeout(35000),
    ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Keeper-Request': '1' }, body: JSON.stringify(body),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Keeper is unavailable. Try again shortly.');
  return result;
}

export function initializeKeeperRadio(initial) {
  let station = initial, settings = station.settings;
  let queue = Promise.resolve(), actionCount = 0, outstanding = 0, pageVersion = 0, pausedPage = false, tickTimer;
  let noticeText = '', noticeError = false, reconnecting = false, listening = false, starting = false, captureId = null;
  let moving = false;
  let currentName = '', currentNameSeed = null, undo = null, stageSeed = djTimeSeed();
  let local = {}, volume = 45, muted = false, night = false, graph, gain;
  try { local = JSON.parse(localStorage.getItem('doodle-jazz-v1')) ?? {}; } catch {}
  if (Number.isFinite(local.volume)) volume = Math.round(Math.max(0, Math.min(JAZZ_MAX_VOLUME, local.volume)));
  muted = local.muted === true;
  night = local.night === true;
  const previousMixes = [];
  const audio = new Audio();
  audio.preload = 'none';
  $('signal').hidden = true;
  $('never-stop').title = 'Keep the Pi playing when you close this page and lock Stop';
  $('stop').title = 'Stop the Pi broadcast';
  const updateRotation = document.createElement('button');
  updateRotation.type = 'button';
  updateRotation.textContent = 'Update saved rotation';
  $('shuffle-mode').closest('label').after(updateRotation);
  $('announce-voice').replaceChildren(new Option('Piper Joe · offline', 'piper'));
  $('announce-voice').disabled = true;

  const help = document.querySelector('footer details p');
  document.querySelector('footer p br').nextSibling.textContent = 'Sound made on your Keeper. ';
  help.textContent = 'Listen here plays the Pi broadcast. You can pause, mute, or close this page while the Pi keeps playing. Stop ends the broadcast.';
  help.nextElementSibling.textContent = 'The Pi arranges the band and stores liked progressions and earlier recordings. Your named stations and local volume are saved in this browser.';

  function notice(message = '', failed = false) {
    noticeText = message;
    noticeError = failed;
    paint();
  }

  function applyOutput() {
    const level = muted ? 0 : volume / 100;
    if (gain) gain.gain.setTargetAtTime(level, graph.currentTime, 0.025);
    else audio.volume = Math.min(1, level);
    for (const player of $('earlier-recording-list').querySelectorAll('audio')) player.volume = Math.min(1, level);
    $('volume').value = volume;
    put('volume-value', volume + '%');
    $('mute').setAttribute('aria-pressed', muted);
    $('mute').setAttribute('aria-label', muted ? 'Unmute local listening' : 'Mute local listening');
    put('mute', muted ? 'Unmute' : 'Mute');
    $('night').setAttribute('aria-pressed', night);
    document.documentElement.classList.toggle('night', night);
  }
  function saveOutput() {
    try { localStorage.setItem('doodle-jazz-v1', JSON.stringify({ ...local, volume, muted, night })); } catch {}
  }
  function releaseAudio() {
    listening = false;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  async function play() {
    if (starting) return;
    if (listening) {
      releaseAudio();
      notice();
      return;
    }
    if (!graph && typeof AudioContext === 'function') {
      try {
        graph = new AudioContext();
        gain = graph.createGain();
        graph.createMediaElementSource(audio).connect(gain).connect(graph.destination);
        audio.volume = 1;
      } catch {
        void graph?.close().catch(() => {});
        graph = gain = null;
      }
    }
    applyOutput();
    starting = true;
    notice();
    try {
      await graph?.resume();
      if (!station.running) await run('start');
      if (!station.running || pausedPage) return;
      audio.src = new URL('stream', endpoint).href;
      await audio.play();
      listening = true;
    } catch (error) {
      releaseAudio();
      if (station.running) notice('Tap Listen here to reconnect to the Pi.', true);
      else notice(error.message || 'The Pi could not start Jazz.', true);
    } finally {
      starting = false;
      paint();
    }
  }

  function accept(next) {
    if (!next.settings || !Number.isInteger(next.revision)) throw new Error('The Pi returned incomplete Jazz settings.');
    if (next.revision < station.revision) return;
    station = next;
    settings = next.settings;
    if (!station.running && listening) releaseAudio();
  }
  function run(action, body = {}) {
    outstanding++;
    actionCount++;
    const task = queue.then(async () => {
      let result;
      try {
        result = await request(action, body);
        accept(result);
        noticeText = '';
        noticeError = false;
        return result;
      } finally {
        outstanding--;
        paint();
      }
    });
    queue = task.catch(error => notice(error.message, true));
    return task;
  }
  const act = (action, body) => void run(action, body).catch(() => {});
  const setMix = patch => act('settings', patch);
  const band = createJazzBandUI({ getSettings: () => settings, getStation: () => station, changeSettings: setMix });

  function linkSettings(mix = settings) {
    return { ...mix, volume, muted, night, voice: station.voice, neverStop: station.neverStop,
      trackMutes: Object.fromEntries(parts.map(part => [part, mix.trackMutes?.[part] === true])) };
  }
  async function stationLink(name = currentName) {
    const context = await request('station');
    return makeJazzStationLink(publicJazz, linkSettings(context.settings), context.seed, context.progressions, name);
  }
  async function snapshot() {
    return { ...await request('station'), name: currentName };
  }
  async function copy(label, value) {
    try {
      const url = await value();
      try {
        await navigator.clipboard.writeText(url);
        $('settings-link').hidden = true;
        put('settings-link-status', label + ' link copied.');
      } catch {
        const field = $('settings-link');
        field.value = url;
        field.hidden = false;
        field.select();
        put('settings-link-status', 'Copy this ' + label.toLowerCase() + ' link.');
      }
    } catch (error) { put('settings-link-status', error.message); }
  }

  function exactMix(value) {
    const mix = Object.fromEntries(Object.keys(JAZZ_DEFAULT_SETTINGS).map(key => [key, value[key]]));
    return { ...mix, mood: value.mood, shuffleMinutes: value.shuffleMinutes,
      shuffleKey: value.shuffleKey, shuffleMeter: value.shuffleMeter,
      trackMutes: Object.fromEntries(parts.map(part => [part, value.trackMutes?.[part] === true])) };
  }
  async function openStation(value, rememberPrevious = true) {
    try {
      const previous = rememberPrevious ? await snapshot() : null;
      const result = await run('station', { settings: exactMix(value.settings), seed: value.seed,
        progressions: value.progressions || [] });
      if (previous) {
        previousMixes.push(previous);
        if (previousMixes.length > 30) previousMixes.shift();
      }
      currentName = value.name || '';
      currentNameSeed = result.seed ?? result.info?.seed ?? value.seed;
      if (currentName) stations.remember(currentName);
      notice(currentName ? '“' + currentName + '” is queued for the next bar.' : 'The station mix is queued.');
      return true;
    } catch (error) { notice(error.message, true); return false; }
  }
  const stations = createJazzStations({ buildLink: stationLink, openStation: value => void openStation(value), onChange: () => paint() });
  async function move(direction) {
    if (outstanding || moving) return;
    moving = true;
    paint();
    try {
      const saved = await stations.next(currentName, { direction, skipCurrent: true });
      if (saved) await openStation(saved);
      else if (direction < 0) {
        const last = previousMixes.at(-1);
        if (last && await openStation(last, false)) previousMixes.pop();
      } else {
        const previous = await snapshot();
        await run('new-set');
        previousMixes.push(previous);
        if (previousMixes.length > 30) previousMixes.shift();
        currentName = '';
      }
    } catch {} finally { moving = false; paint(); }
  }

  let lastBrief = null;
  function paintVoice() {
    const announce = station.announcer || { enabled: station.voice };
    for (const [id, field] of Object.entries(voiceFields)) $(id).checked = announce[field] === true;
    setValue('announce-volume', announce.volume ?? 100);
    put('announce-volume-value', (announce.volume ?? 100) + '%');
    setValue('announce-signoff', announce.signoff ?? '');
    const blocked = !station.running || !announce.enabled || announce.preparing || announce.speaking;
    for (const id of ['announce-preview', 'announce-headlines', 'announce-preview-spot']) $(id).disabled = blocked;
    const voice = station.voiceStatus || {};
    put('voice-status', voice.error || (announce.speaking ? 'Chad is on the air.' : announce.preparing ? 'Chad is preparing an announcement.' :
      announce.enabled ? voice.fallback || 'Chad · ' + (voice.model || 'Piper Joe') : ''));
    if (station.brief?.generatedAt === lastBrief) return;
    lastBrief = station.brief?.generatedAt;
    put('announce-news-status', station.brief?.text || '');
    const sources = $('announce-news-sources');
    sources.replaceChildren();
    for (const entry of station.brief?.sourceUrls || []) {
      try {
        const url = new URL(entry.url);
        if (url.protocol !== 'https:' || url.username || url.password) continue;
        const link = document.createElement('a');
        link.href = url.href;
        link.textContent = entry.label;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        sources.append(link);
      } catch {}
    }
    sources.hidden = !sources.childElementCount;
  }

  let lastBand = '';
  function paint() {
    const { running, info, neverStop } = station;
    const seed = station.seed ?? info?.seed ?? stageSeed;
    const title = info?.namedTitle || station.rotation?.name || (currentNameSeed === seed && currentName) || jazzStageTitle(settings, seed);
    $('player').dataset.genre = jazzStageGenre(settings);
    put('track-name', title);
    $('station-name').placeholder = title.slice(0, 48).trimEnd();
    put('track-info', settings.beatOnly ? 'Drums' :
      [(settings.pianoStyle === 'polka' || settings.pianoStyle === 'genre' && settings.style === 'polka') ? 'Accordion' : 'Piano',
        'upright bass', 'drums', ...(settings.sax ? ['tenor sax'] : []), ...(settings.singer ? ['scat singer'] : [])].join(' · '));
    document.body.classList.toggle('playing', running);
    document.body.dataset.audioState = running ? 'broadcasting' : 'idle';
    put('live-label', running ? 'ON AIR · ON THE PI' : station.starting ? 'TUNING UP' : 'READY ON THE PI');
    put('position', soloLabels[info?.solo] ?? (running ? 'ON AIR' : 'THE ROOM IS YOURS'));
    put('elapsed', clock(station.seconds || 0));
    put('play-text', starting ? 'Connecting…' : listening ? 'Pause listening' : running ? 'Listen here' : 'Play jazz');
    $('play').disabled = starting;
    const icon = listening ? 'M5 3h3v14H5Zm7 0h3v14h-3Z' : 'M5 2.7L17 10 5 17.3Z';
    $('play-icon').firstElementChild.setAttribute('d', icon);
    $('stop').disabled = !running || neverStop;
    $('dig-this').disabled = !station.canLike;
    $('sax-solo').disabled = !running || !settings.sax || settings.beatOnly || station.saxQueued;
    put('sax-solo', station.saxQueued ? 'Sax solo queued' : 'Cue sax solo');
    $('never-stop').setAttribute('aria-pressed', neverStop);
    const nextTime = running && station.nextShuffleAt ? 'Next shuffle at ' + new Date(station.nextShuffleAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.' : '';
    put('never-stop-status', [neverStop ? 'The Pi keeps playing with this page closed. Stop is locked.' : '', nextTime].filter(Boolean).join(' '));
    $('previous-station').disabled = moving || !previousMixes.length && !stations.hasAlternate(currentName);
    $('next-station').disabled = moving;
    $('undo-shuffle').hidden = !undo;
    $('shuffle-key').checked = settings.shuffleKey === true;
    $('shuffle-meter').checked = settings.shuffleMeter === true;
    $('mood').value = settings.mood ?? 'balanced';
    $('shuffle-interval').value = settings.shuffleMinutes ?? 0;
    $('shuffle-mode').value = settings.shuffleMode ?? 'random';
    $('shuffle-mode').disabled = !settings.shuffleMinutes;
    updateRotation.hidden = settings.shuffleMode === 'random' || !settings.shuffleMinutes;
    for (const id of audioFields) {
      setValue(id, settings[id]);
      if (document.activeElement !== $(id)) put(id + '-value', settings[id] + (id === 'tempo' ? ' BPM' : '%'));
    }
    $('swing').disabled = DJ_GENRES[settings.style].straight;
    for (const [id, field] of Object.entries(switches)) $(id).checked = settings[field] === true;
    for (const button of document.querySelectorAll('[data-mute]')) {
      const role = button.dataset.mute, quiet = settings.trackMutes?.[role] === true;
      button.setAttribute('aria-pressed', quiet);
      button.setAttribute('aria-label', (quiet ? 'Unmute ' : 'Mute ') + role);
      button.textContent = quiet ? 'Unmute' : 'Mute';
    }
    const bandKey = JSON.stringify([settings, info?.tonic, info?.beatsPerBar, station.learning?.patterns]);
    if (bandKey !== lastBand) { lastBand = bandKey; band.paint(station, settings, false); }
    const beat = info?.beatNumber === undefined ? Math.floor(info?.beat ?? -1) : info.beatNumber - 1;
    document.querySelectorAll('.beat-dots i').forEach((dot, index) => dot.classList.toggle('active', running && index === beat));
    paintVoice();
    $('status').classList.toggle('error', reconnecting || noticeError || Boolean(station.error));
    put('status', (reconnecting ? 'Reconnecting to the Pi…' : noticeText) || station.error || (running ? (listening ? 'Listening here.' : 'The Pi is playing. Listen here to join.') :
      'Press Play jazz. The Pi can keep playing after you close this page.'));
    const job = captureId && station.jobs?.find(item => item.requestId === captureId);
    if (job && ['saved', 'failed'].includes(job.status)) {
      captureId = null;
      if ($('earlier-recordings').open) void loadRecordings();
    }
    record.disabled = !station.canDig || captureId !== null;
    if (job) captureStatus.textContent = job.message;
  }

  const library = $('earlier-recordings'), list = $('earlier-recording-list');
  const record = document.createElement('button'), more = document.createElement('button'), captureStatus = document.createElement('p');
  record.type = more.type = 'button';
  record.textContent = 'Record eight chords';
  more.textContent = 'Load older recordings';
  more.hidden = true;
  captureStatus.setAttribute('role', 'status');
  list.before(record, captureStatus);
  list.after(more);
  let nextOffset = null, reading = false;
  async function loadRecordings(offset = 0) {
    if (reading) return;
    reading = true;
    try {
      const page = await request('library?offset=' + offset);
      if (offset === 0) list.replaceChildren();
      for (const { record: clip } of page.receipts) {
        const item = document.createElement('li'), label = document.createElement('strong'), player = document.createElement('audio');
        const download = document.createElement('a');
        label.textContent = (DJ_GENRES[clip.chords[0].style]?.label || 'Jazz') + ' · ' + new Date(clip.capturedAt).toLocaleString();
        player.controls = true;
        player.preload = 'none';
        player.volume = muted ? 0 : Math.min(1, volume / 100);
        player.src = new URL('audio/' + clip.audio.sha256 + '.mp3', endpoint).href;
        player.setAttribute('aria-label', 'Replay saved passage');
        download.href = player.src;
        download.download = 'doodle-jazz-' + clip.id + '.mp3';
        download.textContent = 'Download audio';
        item.append(label, player, download);
        list.append(item);
      }
      nextOffset = page.nextOffset;
      more.hidden = nextOffset === null;
      put('earlier-recording-status', page.error || (page.count ? page.count + ' saved on Keeper' : 'No earlier recordings.'));
    } catch (error) { put('earlier-recording-status', error.message); }
    finally { reading = false; }
  }
  library.addEventListener('toggle', () => { if (library.open) void loadRecordings(); });
  more.addEventListener('click', () => { if (nextOffset !== null) void loadRecordings(nextOffset); });
  record.addEventListener('click', async () => {
    if (captureId) return;
    captureId = crypto.randomUUID();
    record.disabled = true;
    try { captureStatus.textContent = (await request('dig', { requestId: captureId })).message; }
    catch (error) { captureId = null; captureStatus.textContent = error.message; paint(); }
  });

  for (const button of document.querySelectorAll('[data-style]')) button.addEventListener('click', () => {
    const style = button.dataset.style, genre = DJ_GENRES[style];
    setMix({ style, tempo: genre.tempo, swing: Math.round(genre.swing * 100), beatsPerBar: genreMeter(style),
      pianoStyle: 'genre', bassStyle: 'genre', beatPattern: 'genre' });
  });
  for (const button of document.querySelectorAll('[data-mute]')) button.addEventListener('click', () => {
    const part = button.dataset.mute;
    setMix({ trackMutes: { [part]: !settings.trackMutes?.[part] } });
  });
  for (const id of audioFields) {
    on(id, 'input', () => put(id + '-value', $(id).value + (id === 'tempo' ? ' BPM' : '%')));
    on(id, 'change', () => setMix({ [id]: Number($(id).value) }));
  }
  for (const [id, field] of Object.entries(switches)) on(id, 'change', () => setMix({ [field]: $(id).checked }));
  for (const [id, field] of Object.entries(voiceFields)) on(id, 'change', () => act('announcer', { [field]: $(id).checked }));
  on('announce-volume', 'input', () => put('announce-volume-value', $('announce-volume').value + '%'));
  on('announce-volume', 'change', () => act('announcer', { volume: Number($('announce-volume').value) }));
  on('announce-signoff', 'change', () => act('announcer', { signoff: $('announce-signoff').value }));
  on('announce-preview', 'click', () => act('voice-test'));
  on('announce-headlines', 'click', () => act('news'));
  on('announce-preview-spot', 'click', () => act('spot'));
  on('mood', 'change', () => setMix({ mood: $('mood').value }));
  on('shuffle-interval', 'change', () => setMix({ shuffleMinutes: Number($('shuffle-interval').value) }));
  async function setRotation(source) {
    try {
      const codes = source === 'random' ? [] : stations.rotationCodes();
      const result = await run('rotation', { source, codes });
      const count = result.rotation.count;
      put('shuffle-info', source === 'random' ? 'The Pi will shuffle random mixes.' :
        count + ' saved station' + (count === 1 ? '' : 's') + ' ready to rotate on the Pi.');
    } catch (error) { put('shuffle-info', error.message); }
  }
  on('shuffle-mode', 'change', () => void setRotation($('shuffle-mode').value));
  updateRotation.addEventListener('click', () => void setRotation(settings.shuffleMode));
  on('shuffle-settings', 'click', async () => {
    try {
      const previous = await snapshot();
      await run('shuffle');
      undo = previous;
      put('shuffle-info', 'New mix queued for the next bar.');
      paint();
    } catch (error) { notice(error.message, true); }
  });
  on('undo-shuffle', 'click', async () => {
    if (!undo) return;
    if (await openStation(undo, false)) { undo = null; put('shuffle-info', 'Previous mix restored.'); paint(); }
  });
  on('volume', 'input', () => { volume = Number($('volume').value); applyOutput(); });
  on('volume', 'change', saveOutput);
  on('mute', 'click', () => { muted = !muted; applyOutput(); saveOutput(); });
  on('night', 'click', () => { night = !night; applyOutput(); saveOutput(); });
  on('play', 'click', () => void play());
  on('stop', 'click', () => act('stop'));
  on('never-stop', 'click', () => act('never-stop', { enabled: !station.neverStop }));
  on('sax-solo', 'click', () => act('sax-solo'));
  on('previous-station', 'click', () => void move(-1));
  on('next-station', 'click', () => void move(1));
  on('copy-settings', 'click', () => void copy('Settings', () => makeJazzSettingsLink(publicJazz, linkSettings(), 'band')));
  on('copy-station', 'click', () => void copy('Station', () => stationLink()));

  const share = document.querySelector('.jazz-share-options');
  const importButton = document.createElement('button');
  const importForm = document.createElement('form');
  const importField = document.createElement('input');
  const importSubmit = document.createElement('button');
  importButton.type = 'button';
  importButton.textContent = 'Open station link';
  importForm.className = 'jazz-station-row';
  importForm.hidden = true;
  importField.type = 'text';
  importField.setAttribute('aria-label', 'Station link or code');
  importField.placeholder = 'Paste a Jazz link';
  importField.autocomplete = 'off';
  importField.spellcheck = false;
  importField.maxLength = 4096;
  importSubmit.type = 'submit';
  importSubmit.textContent = 'Apply mix';
  share.querySelector('.jazz-share-choices').append(importButton);
  importForm.append(importField, importSubmit);
  $('settings-link').after(importForm);
  importButton.addEventListener('click', () => {
    share.open = false;
    importForm.hidden = false;
    importField.focus();
  });
  importForm.addEventListener('submit', async event => {
    event.preventDefault();
    importSubmit.disabled = true;
    try {
      const value = importField.value.trim();
      const url = new URL(publicJazz);
      if (/^[JS][0-9A-Za-z]+$/.test(value)) url.search = value;
      else url.search = new URL(value).search;
      const savedMix = await readJazzStationLink(url.href);
      if (savedMix) {
        if (!await openStation(savedMix)) return;
      } else {
        const mix = readJazzSettingsLink(url.href);
        if (!mix) throw new Error('This link has no Jazz settings.');
        await run('settings', exactMix(mix));
      }
      importForm.hidden = true;
      importForm.reset();
      put('settings-link-status', 'Linked mix applied.');
    } catch { put('settings-link-status', 'This Jazz link could not be opened.'); }
    finally { importSubmit.disabled = false; }
  });
  if (location.search) {
    importField.value = publicJazz + location.search;
    importForm.hidden = false;
    put('settings-link-status', 'Apply the linked mix to the Pi band.');
  }
  on('dig-this', 'click', async () => {
    try {
      const result = await run('like', { requestId: crypto.randomUUID() });
      if (result.like?.learned) notice('The band will remember this progression.');
    } catch {}
  });
  function streamEnded() {
    if (!listening) return;
    releaseAudio();
    notice('The local stream was interrupted. Tap Listen here to reconnect.', true);
  }
  audio.addEventListener('error', streamEnded);
  audio.addEventListener('ended', streamEnded);
  document.addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.target.closest?.('button, input, select, a, summary, textarea, [contenteditable]')) return;
    const shortcut = { ' ': 'play', m: 'mute', n: 'next-station' }[event.key.toLowerCase()];
    if (shortcut) { event.preventDefault(); $(shortcut).click(); }
  });
  async function poll() {
    const before = actionCount, version = pageVersion;
    try {
      const result = await request('status');
      if (!pausedPage && version === pageVersion && !outstanding && before === actionCount) {
        reconnecting = false;
        accept(result);
        paint();
      }
    } catch {
      if (!pausedPage && version === pageVersion && !outstanding && before === actionCount) {
        reconnecting = true;
        paint();
      }
    } finally {
      if (!pausedPage && version === pageVersion) tickTimer = setTimeout(poll, document.hidden ? 4000 : 1200);
    }
  }
  window.addEventListener('pagehide', () => {
    pausedPage = true;
    pageVersion++;
    clearTimeout(tickTimer);
    releaseAudio();
  });
  window.addEventListener('pageshow', () => {
    if (pausedPage) { pausedPage = false; void poll(); }
  });
  applyOutput();
  paint();
  void poll();
}

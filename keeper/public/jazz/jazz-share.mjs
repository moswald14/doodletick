// SPDX-License-Identifier: GPL-3.0-only
import { JAZZ_FEATURED_PLAYERS, validateRadioSettings } from './jazz-radio-contract.mjs?v=7';
import { JAZZ_MAX_VOLUME, JAZZ_SHUFFLE_INTERVALS, JAZZ_SHUFFLE_MODES, jazzShuffleMinutes } from './jazz-settings.mjs?v=11';

const parameter = 'settings';
const playback = ['muted', 'night', 'neverStop', 'voice'];
const parts = ['piano', 'bass', 'drums'];
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const originalGenres = ['swing', 'blues', 'bossa', 'bebop', 'cool', 'modal', 'latin', 'funk'];
const allGenres = [...originalGenres, 'polka', 'waltz', 'secondline', 'manouche'];
const originalDrumPatterns = ['genre', 'swing', 'cool', 'bossa', 'latin', 'funk'];
const partGenres = ['genre', ...allGenres];
export const jazzSettingsCodeLength = 16;
const settingsCode = /^J(?:[12][0-9A-Za-z]{1,12}|[34][0-9A-Za-z]{1,14}|5[0-9A-Za-z]{1,15}|[6789][0-9A-Za-z]{1,16})$/;
const range = (start, length) => Array.from({ length }, (_, i) => start + i);
const percent = range(0, 101), toggle = [false, true];
// Link formats depend on this order and these ranges.
const fields = format => [
  ['style', format === 'J1' ? originalGenres : allGenres],
  ['tempo', range(55, 126)], ['swing', range(50, 23)],
  ...['room', 'piano', 'bass', 'drums'].map(key => [key, percent]),
  ['volume', format >= 'J5' ? range(0, JAZZ_MAX_VOLUME + 1) : percent],
  ['beatsPerBar', range(2, 6)], ['phraseBars', ['genre', 4, 8, 16, 32]],
  ['keyRoot', ['auto', ...range(0, 12)]], ['beatPattern', format >= 'J3' ? partGenres : originalDrumPatterns],
  ...['beatOnly', 'favorLikes', ...playback, 'pianoMuted', 'bassMuted', 'drumsMuted'].map(key => [key, toggle]),
  ['drumSource', ['beatmap', 'band']],
  ...(format >= 'J3' ? [['pianoStyle', partGenres], ['bassStyle', partGenres]] : []),
  ...(format >= 'J4' ? [['shuffleMinutes', JAZZ_SHUFFLE_INTERVALS]] : []),
  ...(format >= 'J5' ? [['shuffleMode', JAZZ_SHUFFLE_MODES]] : []),
  ...(format >= 'J6' ? ['singer', 'shuffleKey', 'shuffleMeter'].map(key => [key, toggle]) : []),
  ...(format >= 'J7' ? [['sax', toggle]] : []),
  ...(format >= 'J8' ? ['pianoSolos', 'bassSolos', 'drumFills'].map(key => [key, toggle]) : []),
  ...(format >= 'J9' ? [['featuredPlayer', JAZZ_FEATURED_PLAYERS]] : [])
];

function validateSettings(value) {
  if (value?.version !== 1) throw new Error('Unknown settings link version.');
  const settings = validateRadioSettings(value);
  if (!Number.isInteger(value.volume) || value.volume < 0 || value.volume > JAZZ_MAX_VOLUME ||
      !['beatmap', 'band'].includes(value.drumSource) ||
      playback.some(key => typeof value[key] !== 'boolean') ||
      (value.shuffleMinutes !== undefined && !JAZZ_SHUFFLE_INTERVALS.includes(value.shuffleMinutes)) ||
      (value.shuffleMode !== undefined && !JAZZ_SHUFFLE_MODES.includes(value.shuffleMode)) ||
      ['shuffleKey', 'shuffleMeter'].some(key => value[key] !== undefined && typeof value[key] !== 'boolean') ||
      parts.some(key => typeof value.trackMutes?.[key] !== 'boolean')) {
    throw new Error('Invalid playback settings.');
  }

  return {
    ...settings,
    // Preserve the browser slider even in a genre that normally starts straight.
    swing: value.swing,
    volume: value.volume,
    shuffleMinutes: jazzShuffleMinutes(value.shuffleMinutes, value.neverStop),
    shuffleMode: value.shuffleMode ?? 'random',
    shuffleKey: value.shuffleKey ?? false,
    shuffleMeter: value.shuffleMeter ?? false,
    ...Object.fromEntries(playback.map(key => [key, value[key]])),
    trackMutes: Object.fromEntries(parts.map(key => [key, value.trackMutes[key]])),
    drumSource: value.drumSource
  };
}

export function encodeJazzNumber(number) {
  let code = '';
  do {
    code = alphabet[Number(number % 62n)] + code;
    number /= 62n;
  } while (number);
  return code;
}

export function decodeJazzNumber(text) {
  let number = 0n;
  for (const digit of text) number = number * 62n + BigInt(alphabet.indexOf(digit));
  return number;
}

export function readJazzSettingsLink(address) {
  const params = new URL(address).searchParams;
  const older = params.get(parameter);
  if (older !== null) {
    if (older.length > 2048) throw new Error('This settings link is too large.');
    return validateSettings({ bassSolos: true, ...JSON.parse(older) });
  }
  const code = [...params.keys()].find(key => /^J[1-9]/.test(key));
  if (!code) return null;
  if (!settingsCode.test(code)) throw new Error('Invalid settings code.');

  let number = decodeJazzNumber(code.slice(2));
  const unpacked = {};
  const format = fields(code.slice(0, 2));
  for (let i = format.length - 1; i >= 0; i--) {
    const [key, options] = format[i], radix = BigInt(options.length);
    unpacked[key] = options[Number(number % radix)];
    number /= radix;
  }
  if (number !== 0n) throw new Error('Invalid settings code.');
  const { pianoMuted, bassMuted, drumsMuted, ...settings } = unpacked;
  return validateSettings({ bassSolos: true, ...settings, version: 1, trackMutes: { piano: pianoMuted, bass: bassMuted, drums: drumsMuted } });
}

export function makeJazzSettingsLink(address, prefs, drumSource) {
  const { trackMutes, ...settings } = validateSettings({ ...prefs, version: 1, drumSource });
  const values = { ...settings, pianoMuted: trackMutes.piano, bassMuted: trackMutes.bass, drumsMuted: trackMutes.drums };
  const mixedGenres = settings.pianoStyle !== 'genre' || settings.bassStyle !== 'genre'
    || !originalDrumPatterns.includes(settings.beatPattern);
  const timedShuffle = settings.shuffleMinutes !== jazzShuffleMinutes(undefined, settings.neverStop);
  const expanded = settings.volume > 100 || settings.shuffleMode !== 'random';
  const newArrangement = settings.singer || settings.shuffleKey || settings.shuffleMeter;
  const customSolos = !settings.pianoSolos || !settings.bassSolos || !settings.drumFills;
  const prefix = settings.featuredPlayer !== 'none' ? 'J9' : customSolos ? 'J8' : settings.sax ? 'J7' : newArrangement ? 'J6' : expanded ? 'J5' : timedShuffle ? 'J4'
    : mixedGenres ? 'J3' : originalGenres.includes(settings.style) ? 'J1' : 'J2';
  let number = 0n;
  for (const [key, options] of fields(prefix)) {
    const digit = options.indexOf(values[key]);
    if (digit < 0) throw new Error('This setting is outside this link format.');
    number = number * BigInt(options.length) + BigInt(digit);
  }
  const url = new URL(address);
  url.search = prefix + encodeJazzNumber(number);
  url.hash = '';
  return url.href;
}

// SPDX-License-Identifier: GPL-3.0-only
import { DJ_GENRES, DJ_GENRE_IDS } from './jazz/jazz-genres.mjs?v=2';
import { JAZZ_ARRANGEMENT_DEFAULTS as SHARED_ARRANGEMENT, JAZZ_PART_GENRES,
  validateJazzArrangement as validateSharedArrangement } from './jazz/jazz-radio-contract.mjs?v=7';
export { JAZZ_PART_GENRES };

export const JAZZ_RECEIPT_FORMAT = 'doodle-jazz-chord-receipt-v1';
export const JAZZ_NOW_FORMAT = 'doodle-jazz-now-v1';
export const JAZZ_HOUR = 3600000;
export const JAZZ_CLIP_MAX_SECONDS = 64;
export const JAZZ_METERS = Object.freeze([2, 3, 4, 5, 6, 7]);
export const JAZZ_PHRASE_BARS = Object.freeze(['genre', 4, 8, 16, 32]);
export const JAZZ_BEAT_PATTERNS = JAZZ_PART_GENRES;
export const JAZZ_ARRANGEMENT_DEFAULTS = Object.freeze({ ...SHARED_ARRANGEMENT, sax: true });
export const JAZZ_SHUFFLE_INTERVALS = Object.freeze([0, 5, 15, 30, 60]);
export const JAZZ_SHUFFLE_MODES = Object.freeze(['random', 'stations', 'mixed']);
export const JAZZ_ANNOUNCER_DEFAULTS = Object.freeze({ news: true, oneLiners: true, spots: true, volume: 100, signoff: 'This is Chad with Doodle Jazz.' });
export const JAZZ_MOODS = Object.freeze({
  balanced: Object.freeze({ label: 'Balanced', description: 'All tempos and mix styles' }),
  sleepy: Object.freeze({ label: 'Sleepy', low: 55, high: 82, spread: 7, description: '55–82 BPM, softer drums and a smoother room' }),
  focus: Object.freeze({ label: 'Focus', low: 84, high: 112, spread: 5, description: '84–112 BPM, a steady groove and smaller tempo changes' }),
  uppy: Object.freeze({ label: 'Uppy', low: 118, high: 156, spread: 9, description: '118–156 BPM, a brighter and stronger beat' })
});
export const JAZZ_DEFAULT_SETTINGS = Object.freeze({ style: 'swing', mood: 'balanced', tempo: 112, swing: 64, room: 35, piano: 82, bass: 90, drums: 68,
  shuffleMinutes: 0, shuffleMode: 'random', shuffleKey: false, shuffleMeter: false,
  trackMutes: Object.freeze({ piano: false, bass: false, drums: false }), ...JAZZ_ARRANGEMENT_DEFAULTS });
export const validJazzRequestId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const invalid = message => Object.assign(new Error(message), { status: 400 });
export function validateJazzArrangement(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Choose valid Jazz arrangement settings.');
  return validateSharedArrangement({ ...JAZZ_ARRANGEMENT_DEFAULTS, ...value });
}
export function validateJazzAnnouncer(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('Choose valid announcer settings.');
  const out = { ...JAZZ_ANNOUNCER_DEFAULTS, ...value };
  if (['news', 'oneLiners', 'spots'].some(key => typeof out[key] !== 'boolean')
    || !Number.isInteger(out.volume) || out.volume < 0 || out.volume > 100
    || typeof out.signoff !== 'string' || out.signoff.length > 100 || /[\x00-\x1f\x7f]/.test(out.signoff)) throw invalid('The announcer settings are outside their range.');
  return Object.fromEntries(Object.keys(JAZZ_ANNOUNCER_DEFAULTS).map(key => [key, out[key]]));
}
export function validateRadioSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !DJ_GENRE_IDS.includes(value.style)) throw invalid('Choose a Jazz genre.');
  const mood = Object.hasOwn(value, 'mood') ? value.mood : JAZZ_DEFAULT_SETTINGS.mood;
  if (typeof mood !== 'string' || !Object.hasOwn(JAZZ_MOODS, mood)) throw invalid('Choose a Jazz mood.');
  const out = { style: value.style, mood };
  for (const [key, lo, hi] of [['tempo',55,180], ['swing',50,72], ['room',0,100], ['piano',0,100], ['bass',0,100], ['drums',0,100]]) {
    if (!Number.isInteger(value[key]) || value[key] < lo || value[key] > hi) throw invalid('The Jazz settings are outside their range.');
    out[key] = value[key];
  }
  // These grooves keep their straight pulse even after a manual adjustment.
  if (DJ_GENRES[out.style].straight) out.swing = 50;
  const shuffleMinutes = Object.hasOwn(value, 'shuffleMinutes') ? value.shuffleMinutes : 0;
  const shuffleMode = Object.hasOwn(value, 'shuffleMode') ? value.shuffleMode : 'random';
  if (!JAZZ_SHUFFLE_INTERVALS.includes(shuffleMinutes)) throw invalid('Choose a supported shuffle interval.');
  if (!JAZZ_SHUFFLE_MODES.includes(shuffleMode)) throw invalid('Choose a supported shuffle source.');
  const toggles = {};
  for (const key of ['shuffleKey', 'shuffleMeter']) {
    if (Object.hasOwn(value, key) && typeof value[key] !== 'boolean') throw invalid('Choose valid random-mix options.');
    toggles[key] = value[key] ?? false;
  }
  if (Object.hasOwn(value, 'trackMutes') && (!value.trackMutes || typeof value.trackMutes !== 'object' || Array.isArray(value.trackMutes))) throw invalid('Choose valid player mutes.');
  const trackMutes = {};
  for (const part of ['piano', 'bass', 'drums']) {
    const muted = value.trackMutes && Object.hasOwn(value.trackMutes, part) ? value.trackMutes[part] : false;
    if (typeof muted !== 'boolean') throw invalid('Choose valid player mutes.');
    trackMutes[part] = muted;
  }
  return { ...out, shuffleMinutes, shuffleMode, ...toggles, trackMutes, ...validateJazzArrangement(value) };
}

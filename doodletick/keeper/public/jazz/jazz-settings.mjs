// SPDX-License-Identifier: GPL-3.0-only
import { DJ_GENRES as DJ_STYLES, genreMeter } from './jazz-genres.mjs?v=2';
import { validateJazzArrangement } from './jazz-radio-contract.mjs?v=6';

const styles = Object.freeze(Object.keys(DJ_STYLES));
export const JAZZ_OPENING_MIX_FIELDS = Object.freeze(['style', 'tempo', 'swing', 'room', 'piano', 'bass', 'drums']);
export const JAZZ_PART_STYLE_FIELDS = Object.freeze(['pianoStyle', 'bassStyle', 'beatPattern']);
export const JAZZ_SHUFFLE_FIELDS = Object.freeze([...JAZZ_OPENING_MIX_FIELDS, 'beatsPerBar', 'keyRoot', ...JAZZ_PART_STYLE_FIELDS]);
export const JAZZ_SHUFFLE_INTERVALS = Object.freeze([0, 5, 15, 30, 60]);
export const JAZZ_SHUFFLE_MODES = Object.freeze(['random', 'stations', 'mixed']);
export const JAZZ_MAX_VOLUME = 110;
export const JAZZ_MOODS = Object.freeze({
  balanced: Object.freeze({ label: 'Balanced', minTempo: 55, maxTempo: 180 }),
  sleepy: Object.freeze({ label: 'Sleepy', minTempo: 55, maxTempo: 82 }),
  focus: Object.freeze({ label: 'Focus', minTempo: 84, maxTempo: 112 }),
  uppy: Object.freeze({ label: 'Uppy', minTempo: 118, maxTempo: 156 })
});

// Mood guides future random choices; an explicitly opened station stays exact.
export const jazzMood = value => Object.hasOwn(JAZZ_MOODS, value) ? value : 'balanced';
export function jazzMoodStationFits(settings, mood) {
  const { minTempo, maxTempo } = JAZZ_MOODS[jazzMood(mood)];
  return Number.isInteger(settings?.tempo) && settings.tempo >= minTempo && settings.tempo <= maxTempo;
}

export function jazzCurrentMoodMix(settings, seed) {
  const mix = djShuffleSettings(settings, seed, { keepDrums: true });
  return Object.fromEntries(JAZZ_OPENING_MIX_FIELDS.map(field => [field, mix[field]]));
}

export function jazzShuffleMinutes(minutes, neverStop) {
  return JAZZ_SHUFFLE_INTERVALS.includes(minutes) ? minutes : neverStop === true ? 60 : 0;
}

export function jazzInstrumentGenres(settings) {
  return JAZZ_PART_STYLE_FIELDS.map(field =>
    !settings[field] || settings[field] === 'genre' ? settings.style : settings[field]);
}

export function jazzStageGenre(settings) {
  return jazzInstrumentGenres(settings).find(genre => genre !== settings.style) ?? settings.style;
}

const titleEndings = {
  swing: ['Swing', 'After Hours', 'Roundabout', 'Five Spot', 'Soft Shoe', 'Stomp', 'Blue Note'],
  blues: ['Blues', 'Blue Hour', 'Turnaround', 'Slow Train', 'Last Call', 'Shuffle', 'Crossroads'],
  bossa: ['Bossa', 'Veranda', 'Boardwalk', 'Sea Breeze', 'Sundial', 'Samba', 'Postcard'],
  bebop: ['Bebop', 'Upstairs', 'Side Street', 'Chase', 'Flight', 'Last Train', 'Head Change'],
  cool: ['Nocturne', 'Window', 'Reverie', 'Still Life', 'Interlude', 'Fog', 'Daydream'],
  modal: ['Vamp', 'Horizon', 'Daybreak', 'Dorian Walk', 'Tide', 'Mirage', 'Drift'],
  latin: ['Clave', 'Courtyard', 'Rumba', 'Mambo', 'Dance', 'Sundown', 'Montuno'],
  funk: ['Pocket', 'Backbeat', 'Groove', 'Strut', 'Bounce', 'Break', 'Step'],
  polka: ['Polka', 'Dance Hall', 'Two-Step', 'Spin', 'Hop', 'Pavilion', 'Heel Tap'],
  waltz: ['Waltz', 'Promenade', 'Carousel', 'Turning Room', 'Late Dance', 'Glide', 'Three-Step'],
  secondline: ['Parade', 'Procession', 'Porch', 'March', 'Street Party', 'Brass Walk', 'Loose Step'],
  manouche: ['Swing', 'Caravan', 'Café', 'Ballade', 'Valse', 'Trot', 'Courtyard']
};
const titleOpeners = [
  ['Velvet', 'Lamplit', 'Indigo', 'Quiet', 'Moonlit', 'Midnight', 'Soft Rain', 'Last Light', 'Silver', 'Sunday'],
  ['Amber', 'Jade', 'Copper', 'Paper', 'Maple', 'Satin', 'Marigold', 'Coffeehouse', 'Cloud Nine', 'Apricot'],
  ['Neon', 'Electric', 'Golden', 'Scarlet', 'Wild', 'Bright', 'Tin Roof', 'Rocket', 'Pepper', 'Firefly']
];
const titlePlaces = ['the Blue Room', 'Pier Six', 'the Lantern', 'Cedar Street', 'the Side Door',
  'the Greenhouse', 'the River Steps', 'the Back Room', 'the Sundial', 'Dawn', 'the Night Market', 'the Corner'];

export function jazzStageTitle(settings, seed) {
  const tempo = settings.titleTempo ?? settings.tempo;
  const key = settings.keyRoot === 'auto' ? DJ_STYLES[settings.style].tonic : settings.keyRoot;
  const pulse = settings.swing <= 1 ? Math.round(settings.swing * 100) : settings.swing;
  const mix = [settings.style, ...jazzInstrumentGenres(settings), key, settings.beatsPerBar,
    settings.phraseBars, tempo, pulse, settings.singer && !settings.beatOnly, settings.beatOnly,
    settings.pianoSolos, settings.bassSolos, settings.drumFills];
  if (settings.sax && !settings.beatOnly) mix.push('tenor sax');
  let hash = seed >>> 0;
  for (const char of mix.join('/')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const random = seededRandom(hash);
  const pick = values => values[Math.floor(random() * values.length)];
  const openers = titleOpeners[tempo < 96 ? 0 : tempo < 132 ? 1 : 2];
  const endings = settings.beatOnly ? ['Break', 'Drum Circle', 'Backbeat', 'Pocket', 'Brushwork', 'Rhythm'] : titleEndings[jazzStageGenre(settings)];
  const opener = pick(openers), ending = pick(endings), place = pick(titlePlaces);
  return pick([opener + ' ' + ending, ending + ' at ' + place]);
}

const shuffleMeters = {
  swing: [3, 4, 5], blues: [3, 4], bossa: [2, 4], bebop: [3, 4, 5],
  cool: [3, 4, 5], modal: [3, 4, 5, 7], latin: [2, 4], funk: [2, 4],
  polka: [2, 4], waltz: [3, 6], secondline: [2, 4], manouche: [3, 4]
};

// Piano, bass, drums. Keep at least one part in the band's style. Straight
// grooves share a subdivision, and a dance keeps its pulse in the rhythm section
// or in the comping even when another player borrows from a neighboring style.
const trios = {
  swing: [
    ['cool', 'swing', 'bebop'], ['bebop', 'manouche', 'swing'],
    ['swing', 'modal', 'cool'], ['blues', 'swing', 'secondline']
  ],
  blues: [
    ['cool', 'blues', 'swing'], ['blues', 'modal', 'cool'], ['blues', 'swing', 'secondline']
  ],
  bossa: [
    ['bossa', 'latin', 'bossa'], ['latin', 'bossa', 'bossa'], ['bossa', 'bossa', 'funk']
  ],
  bebop: [
    ['bebop', 'swing', 'cool'], ['swing', 'manouche', 'bebop'], ['cool', 'bebop', 'swing']
  ],
  cool: [
    ['cool', 'modal', 'swing'], ['modal', 'cool', 'cool'], ['blues', 'swing', 'cool']
  ],
  modal: [
    ['cool', 'modal', 'cool'], ['modal', 'manouche', 'swing'], ['bebop', 'cool', 'modal']
  ],
  latin: [
    ['latin', 'bossa', 'latin'], ['bossa', 'latin', 'latin'], ['latin', 'latin', 'bossa']
  ],
  funk: [
    ['funk', 'bossa', 'funk'], ['bossa', 'funk', 'funk'], ['funk', 'funk', 'bossa']
  ],
  polka: [
    ['polka', 'polka', 'bossa'], ['polka', 'bossa', 'polka'], ['bossa', 'polka', 'polka']
  ],
  waltz: [
    ['cool', 'waltz', 'waltz'], ['waltz', 'modal', 'waltz'], ['waltz', 'waltz', 'cool']
  ],
  secondline: [
    ['blues', 'swing', 'secondline'], ['secondline', 'modal', 'swing'], ['swing', 'secondline', 'cool']
  ],
  manouche: [
    ['manouche', 'swing', 'bebop'], ['swing', 'manouche', 'cool'], ['bebop', 'manouche', 'swing']
  ]
};

const allTrios = Object.values(trios).flat();

function mixInstruments(style, previous, changeCount, random, keepDrums) {
  const playing = jazzInstrumentGenres({ ...previous, style });
  const candidates = lineups => lineups.map(parts => keepDrums ? [parts[0], parts[1], playing[2]] : parts)
    .map(parts => ({ parts, changes: parts.filter((genre, index) => genre !== playing[index]).length }))
    .filter(({ changes }) => changes === 1 || changes === 2);
  const nearby = candidates(trios[style]);
  // A handmade mix can be outside the band's usual palette. Find a curated
  // lineup that keeps one of its parts rather than replacing all three.
  const available = nearby.length ? nearby : candidates(allTrios);
  const preferred = available.filter(({ changes }) => changes === changeCount);
  const choices = preferred.length ? preferred : available;
  const { parts } = choices[Math.floor(random() * choices.length)];
  return Object.fromEntries(JAZZ_PART_STYLE_FIELDS.map((field, index) => {
    const genre = parts[index];
    if (genre === playing[index]) return [field, previous[field] ?? 'genre'];
    return [field, genre === style ? 'genre' : genre];
  }));
}

const families = Object.freeze([
  Object.freeze({ name: 'Mellow', ending: 'room', tempo: -18, spread: 6, swing: 3, room: 53, piano: 78, bass: 84, drums: 45 }),
  Object.freeze({ name: 'Warm', ending: 'trio', tempo: 0, spread: 6, swing: 0, room: 35, piano: 84, bass: 86, drums: 60 }),
  Object.freeze({ name: 'Bright', ending: 'conversation', tempo: 17, spread: 7, swing: -4, room: 22, piano: 90, bass: 86, drums: 71 })
]);
const bounded = (value, low, high) => Math.min(high, Math.max(low, Math.round(value)));

export function djTimeSeed(time = Date.now()) {
  // The composer and song naming use nonzero 32-bit seeds.
  return ((time ^ Math.floor(time / 0x100000000)) >>> 0) || 1;
}

function seededRandom(seed) {
  // A zero seed is valid too. Advancing before mixing avoids an absorbing zero
  // state, and no shared random state or browser clock affects the result.
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Make one coherent musical choice in the player's UI units. Swing is a whole
 * percentage (50 is straight); room and instrument levels are whole percentages.
 * For an existing station, change one or two parts around its current chord
 * chart. A fresh opening can still choose a band genre from the time seed.
 */
export function djShuffleSettings(current, seed, { keepDrums = false, varyKey = false, varyMeter = false, tonic } = {}) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError('Jazz shuffle seed must be an unsigned 32-bit integer.');
  }
  const previous = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  const random = seededRandom(seed >>> 0);
  const changeCount = random() < .5 ? 1 : 2;
  const style = styles.includes(previous.style) ? previous.style : styles[Math.floor(random() * styles.length)];
  const preset = DJ_STYLES[style];
  const family = families[Math.floor(random() * families.length)];
  const gesture = random() * 2 - 1;
  const detail = () => random() * 2 - 1;

  // The families keep blues unhurried and bossa lighter and quicker. A livelier
  // gesture within a family nudges tempo/drums up while reducing room and swing.
  const lowTempo = Math.max(55, preset.tempo - (style === 'bossa' ? 28 : 26));
  const highTempo = Math.min(180, preset.tempo + (style === 'blues' ? 26 : 28));
  const tempo = bounded(preset.tempo + family.tempo + gesture * family.spread, lowTempo, highTempo);
  const room = bounded(family.room - gesture * 5 + detail() * 3, 14, 64);
  const piano = bounded(family.piano + detail() * 5, 70, 96);
  const bass = bounded(family.bass + detail() * 5, 76, 96);
  const drums = bounded(family.drums + gesture * 3 + detail() * 3, 38,
    Math.min(76, Math.floor((piano + bass) * 0.44)));
  const arrangement = validateJazzArrangement(previous);
  if (arrangement.beatsPerBar === genreMeter(previous.style)) arrangement.beatsPerBar = genreMeter(style);
  const lineup = mixInstruments(style, previous, changeCount, random, keepDrums);
  if (varyKey && !arrangement.beatOnly) {
    arrangement.keyRoot = djSuggestKey({ ...arrangement, style, tonic }, (seed ^ 0x143926bd) >>> 0).root;
  }
  if (varyMeter) {
    const meters = shuffleMeters[style].filter(meter => meter !== arrangement.beatsPerBar);
    arrangement.beatsPerBar = meters[Math.floor(random() * meters.length)];
  }
  const settings = {
    style,
    tempo,
    swing: preset.straight ? 50 : bounded(preset.swing * 100 + family.swing - gesture * 1.5, 54, 70),
    room,
    piano,
    bass,
    drums,
    ...arrangement,
    ...lineup,
    label: `${family.name} ${preset.label.toLowerCase()} ${family.ending}`
  };

  return moodMix(settings, previous, seed);
}

function moodMix(settings, previous, seed) {
  const mood = jazzMood(previous.mood);
  if (mood === 'balanced') return settings;
  const profile = JAZZ_MOODS[mood], random = seededRandom((seed ^ 0x517cc1b7) >>> 0);
  const energy = Math.min(1, Math.max(0, (settings.drums - 38) / 38));
  const pulse = energy * .8 + random() * .2;
  const nudge = (value, low, high, width) => bounded(value + (random() * 2 - 1) * width, low, high);
  const steady = (field, low, high, width) => nudge(
    Number.isFinite(previous[field]) ? bounded(previous[field], low, high) : bounded(settings[field], low, high), low, high, width);
  const out = { ...settings, label: profile.label + ' · ' + settings.label };
  if (mood === 'focus') {
    const tempo = Number.isInteger(previous.tempo) && jazzMoodStationFits(previous, mood) ? previous.tempo : 98;
    Object.assign(out, { tempo: nudge(tempo, 84, 112, 3), room: steady('room', 20, 44, 3),
      piano: steady('piano', 72, 94, 3), bass: steady('bass', 76, 96, 3), drums: steady('drums', 42, 66, 3),
      swing: DJ_STYLES[out.style].straight ? 50 : steady('swing', 56, 66, 1) });
  } else {
    const sleepy = mood === 'sleepy';
    Object.assign(out, {
      tempo: bounded(profile.minTempo + (profile.maxTempo - profile.minTempo) * pulse, profile.minTempo, profile.maxTempo),
      room: nudge(sleepy ? 49 - pulse * 5 : 27 - pulse * 6, sleepy ? 40 : 16, sleepy ? 58 : 34, 3),
      piano: nudge(sleepy ? 79 : 88, sleepy ? 72 : 80, sleepy ? 88 : 96, 4),
      bass: nudge(sleepy ? 83 : 89, 76, 96, 4),
      drums: nudge(sleepy ? 31 + pulse * 9 : 65 + pulse * 12, sleepy ? 28 : 62, sleepy ? 43 : 80, 2),
      swing: DJ_STYLES[out.style].straight ? 50 : nudge(sleepy ? 65 : 58, sleepy ? 62 : 54, sleepy ? 68 : 62, 2)
    });
  }
  out.drums = Math.min(out.drums, Math.floor((out.piano + out.bass) * .44));
  return out;
}

/** Suggest a neighboring key while retaining the selected genre's major/minor mode. */
export function djSuggestKey(current, seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Jazz key seed must be an unsigned 32-bit integer.');
  const names = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  const previous = current && typeof current === 'object' ? current : {}, genre = DJ_STYLES[previous.style] || DJ_STYLES.swing;
  const keyFromLabel = names.findIndex(note => typeof previous.key === 'string' && previous.key.startsWith(note + ' '));
  const base = Number.isInteger(previous.keyRoot) && previous.keyRoot >= 0 && previous.keyRoot < 12 ? previous.keyRoot :
    Number.isInteger(previous.tonic) && previous.tonic >= 0 && previous.tonic < 12 ? previous.tonic : keyFromLabel >= 0 ? keyFromLabel : genre.tonic;
  const move = seededRandom(seed >>> 0)() < 0.5 ? 5 : 7, root = (base + move) % 12;
  const mode = previous.style === 'modal' ? 'Dorian' : genre.mode === 'minor' ? 'minor' : 'major';
  return { root, label: names[root] + ' ' + mode, reason: `A ${move === 5 ? 'fourth' : 'fifth'} above ${names[base]} keeps a nearby key color in this genre.` };
}

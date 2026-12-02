// SPDX-License-Identifier: GPL-3.0-only
/* Doodle Jazz. Original procedural composition and synthesized instruments. */
import { validateJazzContext, validateJazzResult, validateJazzProgression } from './jazz-name-contract.mjs?v=4';
import { DJ_GENRES, djGenreChart, genreMeter } from './jazz-genres.mjs?v=2';
import { validJazzRequestId, validateJazzArrangement } from './jazz-radio-contract.mjs?v=7';
import { BEATMAP_RATE, validateBandBeatmap } from './beatmap/band-beatmap.mjs?v=6';
import { JAZZ_DRUM_SLOTS, JAZZ_DRUM_TAKES } from './jazz-drum-sounds.mjs';
const DJ_NOTES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const DJ_CHORDS = {
  maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], '13': [0, 4, 7, 10, 14, 21],
  '7': [0, 4, 7, 10], '7♭9': [0, 4, 7, 10, 13], 'ø7': [0, 3, 6, 10],
  '6/9': [0, 4, 7, 9, 14], m6: [0, 3, 7, 9], '9': [0, 4, 7, 10, 14]
};
const DJ_STYLES = DJ_GENRES;
const DJ_DRUM_FALLBACK = { foot: 'hat', snare: 'brush', sweep: 'brush' };
const DJ_COMPOSITION_FIELDS = ['style', 'tempo', 'swing', 'seed', 'newSet', 'beatsPerBar', 'phraseBars',
  'pianoStyle', 'bassStyle', 'beatPattern', 'beatOnly', 'keyRoot', 'favorLikes', 'singer', 'sax',
  'pianoSolos', 'bassSolos', 'drumFills', 'featuredPlayer', 'favoriteProgressions'];
const djClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const djFreq = n => 440 * Math.pow(2, (n - 69) / 12);
const DJ_MOTIFS = [[0, 2, 4, 2], [0, 3, 5, 3], [0, -2, -3, 0], [0, 2, 0, -2], [0, -1, 2, 0]];
const DJ_CALL_RHYTHMS = [[0, 0.5, 1.5, 2], [0, 1, 1.5, 2.5], [0.5, 1, 2, 2.5]];
// Four-bar solo phrases leave room at the start, develop a rhythmic idea,
// then resolve with a longer note and a rest before the next player.
const DJ_SOLO_RHYTHMS = [
  [[.5, 1.5, 2, 3], [0, .5, 1.5, 2.5, 3.25], [.75, 1.5, 2.5, 3], [0, .75, 1.5]],
  [[0, 1.5, 2.75], [.5, 1, 1.75, 2.75, 3.5], [0, .75, 1.5, 2.5], [.5, 1, 2]],
  [[.75, 1.25, 2, 2.75], [.5, 1.25, 2.5, 3.5], [0, .5, 1.25, 2, 2.75], [0, 1, 1.5]]
];
const DJ_SOLO_RANGE = { sax: [54, 76, 64], bass: [43, 65, 53], scat: [57, 76, 67], piano: [60, 84, 72] };
export const JAZZ_SOLO_INTERVAL = 120;
const saxSoloRhythm = [[.5, 1.5, 2, 3.5], [0, 1.25, 2.5], [1, 1.5, 2, 2.75, 3.5], [.5, 2]];
const pianoSoloRhythm = [[0, .75, 1.5, 2.5], [.5, 1.5, 1.75, 2, 3.5], [0, .5, 1, 2, 2.5, 3], [.5, 1.25, 2]];
const drumSoloRhythm = [
  [['kick', 0, .48], ['ride', .5, .31], ['brush', 1.25, .25], ['snare', 1.75, .6], ['kick', 2.5, .36], ['snare', 3, .47]],
  [['kick', 0, .43], ['foot', .75, .32], ['snare', 1.5, .45], ['brush', 2, .22], ['snare', 2.25, .5], ['ride', 3.5, .4]],
  [['kick', 0, .45], ['stick', .75, .33], ['snare', 1.25, .46], ['brush', 1.5, .23], ['snare', 1.75, .56],
    ['kick', 2.5, .41], ['ride', 3, .42], ['snare', 3.5, .66]],
  [['kick', 0, .47], ['snare', .5, .39], ['brush', 1.25, .27], ['snare', 1.5, .6], ['kick', 2.25, .42], ['ride', 2.5, .58]]
];
const DJ_LEAD_ACCENTS = [1, .72, .9, .64, .81];
const DJ_GENRE_RHYTHMS = {
  bebop: [[0, 0.5, 1.5, 2.5], [0.5, 1, 1.5, 2.5], [0, 0.5, 1, 2.5]],
  cool: [[0, 1.5, 2.5], [0.5, 1.5, 2.75], [0, 1, 2.5]],
  modal: [[0, 1.5, 3], [0.5, 1.5, 2.75], [0, 1, 2.5]],
  latin: [[0, 0.75, 1.5, 2.75], [0.5, 1, 2.5, 3.5], [0, 1.5, 2, 3.25]],
  funk: [[0, 0.75, 1.75, 2.5], [0.25, 1, 2.5, 3.25], [0, 1.25, 2, 3.5]],
  polka: [[0, 1, 2, 3], [0, 1, 2.5, 3.5], [0, .5, 1.5, 2.5]],
  waltz: [[0, 1, 2.5, 3.3], [.67, 1.33, 2.67, 3.33], [0, 1.33, 2.67]],
  secondline: [[0, .75, 1.5, 2.75], [.5, 1.75, 2.5, 3.25], [0, 1, 2.5, 3.5]],
  manouche: [[0, .5, 1.5, 2.5], [.5, 1, 1.5, 3.5], [0, .5, 1.5, 3]]
};
const DJ_DANCE_FEELS = {
  polka: {
    cycle: 2, comp: [1], bass: [0], compLength: .32, bassLength: .62,
    drums: [['kick', [0], .35], ['snare', [1], .38], ['hat', [1], .23]]
  },
  waltz: {
    cycle: 3, comp: [1, 2], bass: [0], compLength: .65, bassLength: 1.65,
    drums: [['kick', [0], .19], ['brush', [1, 2], .28], ['ride', [0, 2.5], .28], ['foot', [2], .24]]
  },
  secondline: {
    cycle: 4, comp: [.5, 1.75, 2.5, 3.25], bass: [0, 1.5, 2.5, 3.5], compLength: .34, bassLength: .5,
    drums: [['kick', [0, 1.5, 3], .35], ['snare', [1, 2.75, 3.5], .49],
      ['stick', [.75, 2.5, 3.25], .23], ['hat', [0, 1, 2, 3], .27]]
  },
  manouche: {
    cycle: 4, comp: [0, 1, 2, 3], bass: [0, 2], compLength: .18, bassLength: .95,
    drums: [['brush', [1, 3], .2], ['foot', [1, 3], .16]]
  }
};
const DJ_COMP_LENGTHS = { cool: 1.3, modal: 1.4, funk: .28, latin: .4, bossa: .56 };
const DJ_BASS_LENGTHS = { cool: 1.7, modal: 1.7, funk: .45, bossa: 1.12 };

// Thirds and sevenths (sixths on sixth chords) carry the harmony. Enumerate
// nearby rootless shapes and keep common tones instead of jumping to fixed
// registers. One color tone leaves room for the bass and the melody.
function djVoiceLead(root, quality, previous = []) {
  const intervals = DJ_CHORDS[quality];
  if (!intervals) throw new Error('Unknown jazz chord quality.');
  const pitchClass = n => (n % 12 + 12) % 12;
  const candidates = interval => Array.from({ length: 25 }, (_, i) => i + 55)
    .filter(note => pitchClass(note) === pitchClass(root + interval));
  const colors = quality === '13' ? [14, 21] : [intervals[4] ?? intervals[2]];
  const target = previous.length === 3 ? previous : [55, 60, 65];
  let best = null, bestCost = Infinity;
  for (const third of candidates(intervals[1])) for (const seventh of candidates(intervals[3])) {
    for (const color of colors) for (const extension of candidates(color)) {
      const notes = [third, seventh, extension].sort((a, b) => a - b);
      if (notes[1] - notes[0] < 2 || notes[2] - notes[1] < 2 || notes[2] - notes[0] > 17) continue;
      const motion = notes.reduce((sum, note, i) => sum + Math.abs(note - target[i]), 0);
      const cost = motion + Math.abs(notes[1] - 61) * 0.08 + (notes[2] - notes[0]) * 0.025;
      if (cost < bestCost) { best = notes; bestCost = cost; }
    }
  }
  if (!best) throw new Error('No playable jazz voicing.');
  return best;
}

class DJRandom {
  constructor(seed) { this.state = (seed >>> 0) || 1; }
  next() {
    let v = this.state;
    v ^= v << 13; v ^= v >>> 17; v ^= v << 5;
    this.state = v >>> 0;
    return this.state / 4294967296;
  }
  pick(a) { return a[Math.floor(this.next() * a.length)]; }
}

function djValidateFavoriteProgressions(input) {
  if (!Array.isArray(input) || input.length > 32) throw new Error('Invalid favorite Jazz progressions.');
  return input.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(DJ_STYLES, entry.style)
      || !Number.isInteger(entry.tonic) || entry.tonic < 0 || entry.tonic > 11) throw new Error('Invalid favorite Jazz progression.');
    const weight = Object.hasOwn(entry, 'weight') ? entry.weight : 1;
    if (!Number.isInteger(weight) || weight < 1 || weight > 100) throw new Error('Invalid favorite Jazz weight.');
    return { style: entry.style, tonic: entry.tonic, chords: validateJazzProgression(entry.chords), weight,
      ...(entry.part ? { part: validateJazzResult(entry.part) } : {}),
      ...(validJazzRequestId(entry.grooveId) ? { grooveId: entry.grooveId } : {}) };
  });
}

function savedDrumSource(source) {
  const map = validateBandBeatmap(source.map);
  if (!validJazzRequestId(source.id) || !Number.isInteger(source.startIndex) || source.startIndex < 0 || source.startIndex >= map.order.length) {
    throw new Error('Invalid saved Jazz groove.');
  }
  return { id: source.id, map, startIndex: source.startIndex };
}

function djMakeReedBank(rate) {
  const partials = [.58, .24, .26, .11, .09, .04, .03], length = Math.round(rate * 1.3);
  return [55, 61, 67, 73, 79, 85].map(note => {
    const data = new Float32Array(length), frequency = djFreq(note);
    partials.forEach((amplitude, i) => {
      const harmonic = frequency * (i + 1);
      if (harmonic * 1.006 > rate * .44) return;
      const phase = Math.PI * 2 * harmonic / rate;
      for (let frame = 0; frame < length; frame++) {
        data[frame] += amplitude * (Math.sin(frame * phase) + .55 * Math.sin(frame * phase * 1.006));
      }
    });
    for (let frame = 0; frame < length; frame++) {
      const t = frame / rate, bellows = .78 + .22 * (1 - Math.exp(-t * 14));
      data[frame] *= .4 * bellows * Math.min(1, t / .018, (length - frame) / (rate * .08));
    }
    return { note, data };
  });
}

// Small, reusable sample banks keep rendering work and memory bounded indefinitely.
function djMakeBank(rate = 24000) {
  const random = new DJRandom(271828);
  const bank = { rate, piano: [], bass: [], accordion: djMakeReedBank(rate), drums: {} };
  for (let note = 45; note <= 87; note += 3) {
    const length = Math.ceil(rate * 3.8), data = new Float32Array(length), f = djFreq(note);
    for (let harmonic = 1; harmonic <= 9; harmonic++) {
      const amplitude = [0, 0.73, 0.31, 0.18, 0.085, 0.055, 0.027, 0.018, 0.012, 0.007][harmonic];
      const decay = Math.exp(-1 / (rate * (2.1 / Math.pow(harmonic, 0.74))));
      const stretch = Math.sqrt(1 + 0.000045 * harmonic * harmonic);
      const w = 2 * Math.PI * f * harmonic * stretch / rate;
      if (f * harmonic > rate * 0.43) continue;
      const cs = Math.cos(w), sn = Math.sin(w);
      const cs2 = Math.cos(w * 1.0007), sn2 = Math.sin(w * 1.0007);
      let x = 0, y = 1, x2 = 0, y2 = 1, env = amplitude;
      for (let i = 0; i < length; i++) {
        data[i] += (x * 0.72 + x2 * 0.28) * env;
        const nx = x * cs + y * sn; y = y * cs - x * sn; x = nx;
        const nx2 = x2 * cs2 + y2 * sn2; y2 = y2 * cs2 - x2 * sn2; x2 = nx2;
        env *= decay;
      }
    }
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      const attack = Math.min(1, t / 0.004);
      data[i] = (data[i] + (random.next() * 2 - 1) * 0.055 * Math.exp(-t * 105)) * attack * 0.65;
      if (i > length - rate * 0.1) data[i] *= (length - i) / (rate * 0.1);
    }
    bank.piano.push({ note, data });
  }
  for (let note = 30; note <= 57; note += 3) {
    const data = new Float32Array(Math.ceil(rate * 1.6));
    const period = rate / djFreq(note), size = Math.floor(period), fraction = period - size;
    const string = new Float32Array(size + 1);
    for (let i = 0; i < string.length; i++) string[i] = (random.next() * 2 - 1) * 0.85;
    let at = 0, body = 0;
    for (let i = 0; i < data.length; i++) {
      const next = (at + 1) % string.length, next2 = (at + 2) % string.length;
      const average = (string[at] + string[next]) * 0.5;
      string[at] = (average * fraction + (string[next] + string[next2]) * 0.5 * (1 - fraction)) * 0.994;
      body += (string[at] - body) * 0.14;
      data[i] = body * Math.min(1, i / (rate * 0.005));
      at = next;
      if (i > data.length - rate * 0.08) data[i] *= (data.length - i) / (rate * 0.08);
    }
    bank.bass.push({ note, data });
  }
  for (const kind of ['ride', 'brush', 'kick', 'hat', 'stick']) {
    const duration = kind === 'ride' ? 0.62 : kind === 'brush' ? 0.30 : 0.19;
    const data = new Float32Array(Math.ceil(rate * duration));
    let low = 0, last = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / rate, noise = random.next() * 2 - 1;
      low += 0.24 * (noise - low);
      const high = noise - low;
      if (kind === 'ride') {
        data[i] = (Math.sin(t * 2 * Math.PI * 2123) * 0.14 + Math.sin(t * 2 * Math.PI * 3517) * 0.08 +
          Math.sin(t * 2 * Math.PI * 5411) * 0.035 + high * 0.15) * Math.exp(-t * 10) * Math.min(1, t * 1800);
      } else if (kind === 'brush') {
        last += (high - last) * 0.48;
        data[i] = last * 0.32 * Math.exp(-t * 14) * Math.min(1, t * 500);
      } else if (kind === 'hat') {
        data[i] = high * 0.25 * Math.exp(-t * 65) * Math.min(1, t * 2500);
      } else if (kind === 'stick') {
        data[i] = (Math.sin(t * 2 * Math.PI * 740) * 0.4 + high * 0.25) * Math.exp(-t * 58) * Math.min(1, t * 3000);
      } else {
        data[i] = (Math.sin(2 * Math.PI * (46 * t + 2.6 * (1 - Math.exp(-t * 35)))) * 0.65 + low * 0.06) *
          Math.exp(-t * 24) * Math.min(1, t * 1400);
      }
      data[i] *= Math.min(1, (data.length - i) / (rate * 0.008));
    }
    bank.drums[kind] = data;
  }
  return bank;
}

class DJComposer {
  constructor(config = {}) {
    const seed = config.seed || 7;
    this.rng = new DJRandom(seed);
    this.drumFeel = new DJRandom(seed ^ 0x44d735ad);
    this.config = { style: 'swing', tempo: 112, swing: 0.64, ...config,
      ...validateJazzArrangement({ beatsPerBar: genreMeter(config.style), ...config }),
      favoriteProgressions: Object.hasOwn(config, 'favoriteProgressions') ? djValidateFavoriteProgressions(config.favoriteProgressions) : [] };
    this.pending = null;
    this.barIndex = 0; this.chordIndex = 0;
    this.bar = 0; this.chorus = 0; this.set = 1; this.lastMelody = 72; this.lastBass = 41;
    this.tonic = this.config.keyRoot === 'auto' ? DJ_STYLES[this.config.style].tonic : this.config.keyRoot;
    this.motif = [...DJ_MOTIFS[(seed >>> 0) % DJ_MOTIFS.length]];
    this.phrase = null; this.lastVoicing = [];
    this.solo = null; this.soloCursor = 0; this.saxQueued = false;
    this.playedSeconds = 0; this.nextSoloAt = JAZZ_SOLO_INTERVAL;
    this.favorite = null;
    this.favoriteForWholeChart = false;
    this.requestedProgression = null;
  }
  configure(change) {
    const arrangement = validateJazzArrangement({ ...this.config, ...this.pending, ...change });
    this.pending = { ...this.pending, ...change, ...arrangement,
      ...(Object.hasOwn(change, 'favoriteProgressions') ? { favoriteProgressions: djValidateFavoriteProgressions(change.favoriteProgressions) } : {}) };
  }
  applyPending() {
    if (!this.pending) return;
    const change = this.pending; this.pending = null;
    const reset = (change.style && change.style !== this.config.style) || change.newSet
      || ['beatsPerBar', 'phraseBars', 'keyRoot'].some(key => Object.hasOwn(change, key) && change[key] !== this.config[key]);
    if (change.pianoStyle !== this.config.pianoStyle) this.phrase = null;
    if (change.seed) {
      this.rng = new DJRandom(change.seed);
      this.drumFeel = new DJRandom(change.seed ^ 0x44d735ad);
      this.config.seed = change.seed;
    }
    if (change.style && DJ_STYLES[change.style]) this.config.style = change.style;
    if (Number.isFinite(change.tempo)) this.config.tempo = djClamp(change.tempo, 55, 180);
    if (Number.isFinite(change.swing)) this.config.swing = djClamp(change.swing, 0.5, 0.72);
    Object.assign(this.config, validateJazzArrangement({ ...this.config, ...change }));
    if (Object.hasOwn(change, 'favoriteProgressions')) {
      this.config.favoriteProgressions = change.favoriteProgressions;
    }
    if (reset) {
      this.bar = 0; this.chorus = 0; this.set++;
      this.tonic = this.config.keyRoot === 'auto' ? DJ_STYLES[this.config.style].tonic : this.config.keyRoot;
      this.motif = [...this.rng.pick(DJ_MOTIFS)];
      this.phrase = null; this.favorite = null;
      this.requestedProgression = change.playProgression || null;
    }
  }
  genreChart() {
    const extra = djGenreChart(this.config.style);
    if (extra) return extra;
    const one = (root, quality) => [{ root, quality, start: 0, beats: 4 }];
    const two = (a, aq, b, bq) => [{ root: a, quality: aq, start: 0, beats: 2 }, { root: b, quality: bq, start: 2, beats: 2 }];
    if (this.config.style === 'blues') return [
      one(0, '9'), one(5, '9'), one(0, '9'), one(0, '13'), one(5, '9'), one(5, '9'),
      one(0, '9'), one(9, '7'), one(2, 'm9'), one(7, '13'), two(0, '9', 9, '7'), two(2, 'm9', 7, '13')
    ];
    if (this.config.style === 'bossa') return [
      one(0, 'm9'), one(0, 'm6'), one(2, 'ø7'), one(7, '7♭9'), one(0, 'm9'), one(0, 'm9'), one(5, 'm9'), one(10, '13'),
      one(3, 'maj9'), one(8, 'maj9'), one(2, 'ø7'), one(7, '7♭9'), one(0, 'm9'), one(8, '7'), two(2, 'ø7', 7, '7♭9'), two(0, 'm6', 7, '7♭9')
    ];
    const a = [one(0, 'maj9'), one(9, '7'), one(2, 'm9'), one(7, '13'), two(4, 'm9', 9, '7'),
      two(2, 'm9', 7, '13'), two(0, '6/9', 9, '7'), two(2, 'm9', 7, '13')];
    const bridge = [one(4, '7'), one(4, '13'), one(9, '7'), one(9, '13'), one(2, '7'), one(2, '13'), one(7, '7'), one(7, '13')];
    return [...a, ...a, ...bridge, ...a];
  }
  chooseProgression() {
    this.favorite = null;
    this.favoriteForWholeChart = false;
    const choices = this.config.favorLikes ? this.config.favoriteProgressions.filter(entry => entry.style === this.config.style) : [];
    // Feedback nudges future choruses without forcing over the current tune.
    if (this.requestedProgression) {
      this.favorite = this.requestedProgression;
      this.favoriteForWholeChart = true;
      this.requestedProgression = null;
    } else if (!choices.length || this.rng.next() >= 0.23) return;
    else {
      let position = this.rng.next() * choices.reduce((sum, entry) => sum + Math.sqrt(entry.weight), 0);
      this.favorite = choices.find(entry => (position -= Math.sqrt(entry.weight)) < 0) || choices.at(-1);
    }
    this.motif = [...this.rng.pick(DJ_MOTIFS)]; this.phrase = null;
  }
  favoriteLength(length) {
    if (!this.favorite) return 0;
    return this.favoriteForWholeChart ? length : Math.min(Math.floor(length / 2), this.favorite.chords.length);
  }
  chart() {
    const base = this.genreChart();
    const length = this.config.phraseBars === 'genre' ? DJ_STYLES[this.config.style].bars : this.config.phraseBars;
    const learned = this.favorite?.chords.map(chord => [{ root: (chord.root - this.favorite.tonic + 12) % 12,
      quality: chord.quality, start: 0, beats: 4 }]);
    const from = length - this.favoriteLength(length);
    if (from === length && length === base.length) return base;
    return Array.from({ length }, (_, index) => index < from ? base[index % base.length] : learned[(index - from) % learned.length]);
  }
  absoluteChord(c) { return { ...c, root: (c.root + this.tonic) % 12 }; }
  nearestPitch(pc, previous, low, high) {
    let best = low, distance = Infinity;
    for (let n = low; n <= high; n++) if ((n % 12 + 12) % 12 === (pc % 12 + 12) % 12 && Math.abs(n - previous) < distance) {
      best = n; distance = Math.abs(n - previous);
    }
    return best;
  }
  nextBar({ drumTrackTaken = false } = {}) {
    this.applyPending();
    if (this.bar === 0) this.chooseProgression();
    const meter = this.config.beatsPerBar;
    const source = this.chart(), chart = meter === 4 ? source : source.map(bar => bar.map((chord, index) => ({ ...chord,
      start: index ? Math.ceil(meter / 2) : 0, beats: bar.length === 1 ? meter : index ? Math.floor(meter / 2) : Math.ceil(meter / 2) })));
    const chords = chart[this.bar].map(c => this.absoluteChord(c));
    const nextChord = this.absoluteChord(chart[(this.bar + 1) % chart.length][0]);
    const phase = ['The melody', 'Piano wandering', 'A little breathing room', 'All together'][this.chorus % 4];
    const style = this.config.style, genre = DJ_STYLES[style];
    const { pianoStyle: pianoChoice, bassStyle: bassChoice, beatPattern, swing } = this.config;
    const pianoStyle = pianoChoice === 'genre' ? style : pianoChoice;
    const bassStyle = bassChoice === 'genre' ? style : bassChoice;
    const drumStyle = beatPattern === 'genre' ? style : beatPattern;
    const pianoSwing = pianoChoice === 'genre' ? swing : DJ_STYLES[pianoStyle].swing;
    const bassSwing = bassChoice === 'genre' ? swing : DJ_STYLES[bassStyle].swing;
    const drumSwing = beatPattern === 'genre' ? swing : DJ_STYLES[drumStyle].swing;
    const events = [], rng = this.rng, seconds = 60 / this.config.tempo;
    const pianoFeel = DJ_DANCE_FEELS[pianoStyle], bassFeel = DJ_DANCE_FEELS[bassStyle];
    const compLength = pianoFeel?.compLength ?? DJ_COMP_LENGTHS[pianoStyle] ?? .72;
    const bassLength = bassFeel?.bassLength ?? DJ_BASS_LENGTHS[bassStyle] ?? .9;
    const keyboard = pianoStyle === 'polka' ? 'accordion' : 'piano';
    const callRhythms = DJ_GENRE_RHYTHMS[pianoStyle] || DJ_CALL_RHYTHMS;
    const expand = (rhythm, cycle = 4) => {
      if (meter === cycle) return rhythm;
      const out = [];
      for (let offset = 0; offset < meter; offset += cycle) for (const beat of rhythm) if (offset + beat < meter) out.push(offset + beat);
      return out;
    };
    const phraseBar = this.bar % 4, phraseRole = ['call', 'repeat', 'answer', 'cadence'][phraseBar];
    const phraseNumber = this.chorus * chart.length / 4 + Math.floor(this.bar / 4);
    const melodic = !this.config.beatOnly;
    const fromFavorite = this.bar >= chart.length - this.favoriteLength(chart.length);
    const drumsAvailable = !drumTrackTaken && !(fromFavorite && this.favorite?.part && this.config.beatPattern === 'genre');
    const soloists = { sax: melodic && this.config.sax, piano: melodic && this.config.pianoSolos,
      drums: drumsAvailable && this.config.drumFills, bass: melodic && this.config.bassSolos, scat: melodic && this.config.singer };
    const soloStarted = phraseBar === 0 && this.playedSeconds >= this.nextSoloAt && Object.values(soloists).some(Boolean);
    if (phraseBar === 0) {
      this.solo = null;
      if (soloStarted) {
        const players = Object.keys(soloists).filter(player => soloists[player]);
        this.solo = this.saxQueued && soloists.sax ? 'sax' : players[this.soloCursor % players.length];
        this.soloCursor = (players.indexOf(this.solo) + 1) % players.length;
        this.nextSoloAt = this.playedSeconds + JAZZ_SOLO_INTERVAL;
        if (this.solo === 'sax') this.saxQueued = false;
      }
    }
    if (!soloists[this.solo]) this.solo = null;
    const solo = this.solo;
    const singer = solo === 'scat' || !solo && this.config.singer && !this.config.beatOnly &&
      (phraseRole === 'repeat' || this.bar % 8 === 7);
    if (phraseBar === 0 || !this.phrase) {
      const rhythm = rng.pick(callRhythms);
      this.phrase = { rhythm: [...rhythm], callNotes: [], anchor: djClamp(this.lastMelody + rng.pick([-2, 0, 2]), 65, 75),
        delay: Math.min(0.018, seconds * (0.018 + rng.next() * 0.012)), level: 0.92 + rng.next() * 0.08 };
      if (pianoStyle === 'cool') this.phrase.anchor = djClamp(this.phrase.anchor, 67, 72);
    }
    const when = (beat, feel) => {
      const whole = Math.floor(beat), frac = beat - whole;
      return (whole + (frac <= 0.5 ? frac * 2 * feel : feel + (frac - 0.5) * 2 * (1 - feel))) * seconds;
    };
    const add = (instrument, note, beat, beats, velocity, role = instrument, roll = 0, syllable) => {
      // The rhythm section anchors the pulse. Swing/blues melody downbeats sit
      // a little behind it, consistently through a phrase; offbeats line up.
      // Bossa keeps its straight grid. These are compositional choices, not a
      // claim that one timing offset reproduces every musician's swing.
      if (beat >= meter) return;
      const delay = !DJ_STYLES[pianoStyle].straight && role === 'melody' && Number.isInteger(beat) ? this.phrase.delay : 0;
      const time = when(beat, role === 'bass' ? bassSwing : pianoSwing) + delay + roll;
      const duration = meter === 4 ? Math.max(0.05, beats * seconds) : Math.min(Math.max(0.05, beats * seconds), meter * seconds - time);
      if (duration > 0) events.push({ instrument, role, note, beat, time, duration, velocity, ...(syllable ? { syllable } : {}) });
    };
    const at = beat => chords.findLast(c => c.start <= beat) || chords[0];
    // Sparse accompaniment answers in the lead's rests. The bossa pattern
    // retains its own interlocking rhythm rather than borrowing swing comping.
    let compRhythm = [[0.5, 3], [1, 3.5], [0, 2.75], [2, 3]][phraseBar];
    if (pianoStyle === 'bossa') compRhythm = [0, 0.75, 1.5, 2.5, 3.25];
    else if (pianoStyle === 'bebop') compRhythm = [[0.5, 1.5, 2.5, 3.5], [0, 1.5, 3], [0.5, 2, 3.5], [1, 2.5, 3.5]][phraseBar];
    else if (pianoStyle === 'cool') compRhythm = [[0.5], [2.5], [0, 3], [2.5]][phraseBar];
    else if (pianoStyle === 'modal') compRhythm = [0, 2.5];
    else if (pianoStyle === 'latin') compRhythm = this.bar % 2 ? [0.5, 1, 1.5, 2.5, 3, 3.5] : [0, 0.5, 1.5, 2, 2.5, 3.5];
    else if (pianoStyle === 'funk') compRhythm = [0.25, 0.75, 1.75, 2.5, 3.25];
    compRhythm = expand(pianoFeel?.comp ?? compRhythm, pianoFeel?.cycle);
    if (solo === 'drums') compRhythm = phraseBar % 2 ? [] : compRhythm.slice(0, 1);
    else if (solo) compRhythm = compRhythm.filter((_, index) => index % 2 === 0);
    for (const c of chords) {
      const rhythm = compRhythm.filter(b => b >= c.start && b < c.start + c.beats);
      if (!rhythm.length) continue;
      const root = pianoStyle === 'polka' ? this.nearestPitch(c.root, 59, 53, 64) : null;
      const voicing = root === null ? djVoiceLead(c.root, c.quality, this.lastVoicing) :
        [root, root + DJ_CHORDS[c.quality][1], root + DJ_CHORDS[c.quality][2]];
      this.lastVoicing = voicing;
      for (const beat of rhythm) {
        let level = (beat >= 3 ? 0.21 : 0.16) * (this.chorus % 4 === 2 ? 0.8 : 1);
        if (solo) level *= .82;
        if (pianoStyle === 'cool') level *= 0.7;
        else if (pianoStyle === 'modal') level *= 0.78;
        else if (pianoStyle === 'manouche' && beat % 2) level *= 1.4;
        voicing.forEach((note, i) => add(keyboard, note, beat, compLength,
          level * [0.88, 1, 0.8][i], 'piano', i * (pianoStyle === 'manouche' ? .009 : .003)));
      }
    }
    // Keep the walking pulse during an answer. Give the bass one or two late pickups in the lower register.
    const replyBeats = !solo && bassStyle !== 'polka' && phraseRole === 'answer' && this.phrase.callNotes.length > 1
      ? [meter - 1.5, meter - .5].filter(beat => beat >= meter / 2) : [];
    const replyNotes = this.phrase.callNotes.slice(-replyBeats.length - 1);
    const bassPattern = bassFeel?.bass ?? (bassStyle === 'cool' || bassStyle === 'modal' ? [0, 2] : bassStyle === 'latin' ? [0, 1.5, 2.5, 3.5] :
      bassStyle === 'funk' ? [0, 0.75, 1.5, 2.75, 3.5] : bassStyle === 'bossa' ? [0, 1.5, 2, 3.5] : [0, 1, 2, 3]);
    const bassPulse = expand(bassPattern, bassFeel?.cycle);
    const bassBeats = replyBeats.length ? [...new Set([...bassPulse, ...replyBeats])].sort((a, b) => a - b) : bassPulse;
    (solo === 'bass' ? [] : solo === 'drums' ? bassBeats.slice(0, 1) : bassBeats).forEach((beat, i) => {
      const pulseIndex = bassPulse.indexOf(beat), step = pulseIndex % bassPattern.length;
      const c = at(beat), intervals = DJ_CHORDS[c.quality];
      const span = (bassBeats[i + 1] ?? meter) - beat;
      const reply = replyBeats.indexOf(beat);
      if (reply >= 0) {
        const previous = replyNotes[reply]?.note ?? this.lastBass;
        const echoed = replyNotes[reply + 1]?.note ?? previous;
        const target = djClamp(this.lastBass + djClamp(echoed - previous, -4, 4), 39, 51);
        const notes = intervals.map(tone => this.nearestPitch(c.root + tone, target, 39, 51));
        const note = notes.reduce((nearest, candidate) => Math.abs(candidate - target) < Math.abs(nearest - target) ? candidate : nearest);
        this.lastBass = note;
        add('bass', note, beat, Math.min(.58, span * .8), .49);
        return;
      }
      let pc = c.root;
      if (bassStyle === 'modal') pc += i ? (style === 'modal' ? 7 : intervals[2]) : 0;
      else if (bassStyle === 'cool') pc += i ? intervals[2] : 0;
      else if (bassStyle === 'latin') pc = i === 3 ? nextChord.root : c.root + (i % 2 ? intervals[2] : 0);
      else if (bassStyle === 'funk') pc += [0, 0, intervals[2], intervals[3], 12][step];
      else if (bassStyle === 'polka') pc += (this.bar * bassPulse.length + pulseIndex) % 2 ? intervals[2] : 0;
      else if (bassStyle === 'secondline') pc += [0, intervals[2], intervals[3], intervals[2]][step];
      else if (bassStyle === 'manouche') pc += step ? intervals[2] : 0;
      else if (bassStyle === 'bossa') pc += i % 2 ? intervals[2] : 0;
      else if (!bassFeel) {
        if (meter === 4 ? pulseIndex === 3 : pulseIndex === bassPulse.length - 1) pc = nextChord.root + rng.pick([-1, 1]);
        else if (step === 1) pc += rng.pick([intervals[1], intervals[2]]);
        else if (step === 2) pc += rng.pick([0, intervals[2], intervals[3]]);
      }
      let note = this.nearestPitch(pc, i === 0 ? 38 : this.lastBass, 33, 52);
      if (i === 0 && note > 45) note -= 12;
      this.lastBass = note;
      add('bass', note, beat, replyBeats.length ? Math.min(bassLength, span * .86) : bassLength, [.76, .58, .68, .56, .64][pulseIndex % 5]);
    });
    // Four related bars: call, repeat its rhythm with a new ending, answer in
    // another direction/register, then a guide-tone cadence and real silence.
    // The motif remains recognizable during the solo and sparse choruses too.
    let leadBeats;
    if (solo === 'drums') leadBeats = [];
    else if (solo === 'sax') leadBeats = saxSoloRhythm[phraseBar];
    else if (solo === 'piano') leadBeats = pianoSoloRhythm[phraseBar];
    else if (solo) {
      const rhythm = ((this.config.seed || 7) + phraseNumber) % DJ_SOLO_RHYTHMS.length;
      leadBeats = DJ_SOLO_RHYTHMS[rhythm][phraseBar];
    } else {
      leadBeats = this.phrase.rhythm;
      if (phraseRole === 'answer') {
        const call = callRhythms.findIndex(rhythm => rhythm.every((beat, index) => beat === leadBeats[index]));
        leadBeats = callRhythms[(call + 1) % callRhythms.length];
      }
      if (phraseRole === 'cadence') leadBeats = leadBeats.filter(b => b <= 1.5).slice(0, 2);
      else if (this.chorus % 4 === 2) leadBeats = leadBeats.slice(0, 3);
    }
    if (meter !== 4) leadBeats = [...new Set(leadBeats.map(beat => Math.round(beat * meter) / 4).filter(beat => beat < meter))];
    if (replyBeats.length) leadBeats = leadBeats.filter(beat => beat <= replyBeats[0] - .5);
    leadBeats.forEach((beat, i) => {
      const c = at(beat), intervals = DJ_CHORDS[c.quality], last = i === leadBeats.length - 1;
      const answer = phraseRole === 'answer';
      const contour = (answer ? -1 : 1) * this.motif[i % this.motif.length];
      const [low, high, center] = solo ? DJ_SOLO_RANGE[solo] : [60, 84, this.phrase.anchor];
      const lift = solo ? [0, 3, 5, -2][phraseBar] : (answer ? 3 : 0);
      const target = djClamp(solo ? this.lastMelody * .58 + (center + lift) * .42 + contour : center + lift + contour, low, high - 2);
      const tones = last && (solo || phraseRole === 'repeat' || phraseRole === 'cadence') ? [intervals[1], intervals[3]] :
        pianoStyle === 'modal' ? (style === 'modal' ? [0, 2, 3, 5, 7, 9, 10] : [0, 2, intervals[1], 5, intervals[2], 9, intervals[3]]) :
          pianoStyle === 'funk' ? (style === 'funk' ? [0, 3, 5, 7, 10] : [0, intervals[1], 5, intervals[2], intervals[3]]) : intervals;
      let choices = tones.map(t => this.nearestPitch(c.root + t, target, low, high));
      if (phraseRole === 'repeat' && last) {
        const endings = choices.filter(note => note !== this.phrase.callNotes[i]?.note);
        if (endings.length) choices = endings;
      }
      let note = choices.sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)[0];
      if (pianoStyle === 'bebop' && !last && i % 2 === 1) {
        note = Math.min(high, this.nearestPitch(c.root + intervals[1], target, low, high - 1) + 1);
      }
      if (phraseRole === 'call') this.phrase.callNotes[i] = { beat, note };
      this.lastMelody = note;
      let energy = [0.94, 1, 0.72, 0.9][this.chorus % 4];
      if (pianoStyle === 'cool') energy *= 0.72;
      else if (pianoStyle === 'modal') energy *= 0.85;
      const accent = DJ_LEAD_ACCENTS[i % DJ_LEAD_ACCENTS.length];
      const length = phraseRole === 'cadence' && last ? 0.65 : pianoStyle === 'cool' ? 0.68 : pianoStyle === 'modal' ? 0.95 :
        pianoStyle === 'funk' ? 0.25 : Number.isInteger(beat) ? 0.46 : 0.32;
      const level = energy * accent * this.phrase.level * (phraseRole === 'cadence' ? 0.82 : 1);
      const gap = (leadBeats[i + 1] ?? meter) - beat;
      if (singer) {
        const syllable = last ? 'ah' : (beat % 1 ? 'bah' : 'doo');
        const phrasing = Math.min(last ? 1.1 : .68, gap * .8);
        const pitch = this.nearestPitch(note, note > 76 ? note - 12 : note, 57, 76);
        add('scat', pitch, beat, phrasing, .52 * level, 'melody', 0, syllable);
      } else if (solo === 'sax') {
        const accent = [1, .76, .88, .68][i % 4];
        const phrasing = Math.min(phraseBar === 3 && last ? 1.55 : i % 2 ? .52 : .91, gap * (last ? .92 : .82));
        add('sax', note, beat, phrasing, (.50 + .12 * (phraseBar === 2)) * accent, 'melody');
      } else if (solo === 'bass') {
        add('bass', note, beat, Math.min(last ? 1.1 : .62, gap * .84), .7 * level);
      } else {
        const pianoLength = solo ? Math.min(last ? 1.1 : i % 2 ? .34 : .68, gap * .83) : length;
        add(keyboard, note, beat, pianoLength, (solo ? .65 : .52) * level, 'melody');
        if (solo === 'piano' && phraseBar === 3 && last) {
          const harmony = this.nearestPitch(c.root + intervals[1], note - 5, low - 10, note - 2);
          add(keyboard, harmony, beat, pianoLength * .82, .29, 'melody');
        }
      }
    });
    // A short sax lick leaves the first half of the closing bar to the melody.
    const saxPickup = !solo && this.config.sax && !this.config.beatOnly && phraseRole === 'cadence' && phraseNumber % 4 === 2;
    if (saxPickup) {
      const chord = at(meter - 1), tones = DJ_CHORDS[chord.quality];
      const first = this.nearestPitch(chord.root + tones[phraseNumber % 4 === 0 ? 2 : 0], 66, 54, 76);
      const last = this.nearestPitch(chord.root + tones[3], first + 2, 54, 76);
      add('sax', first, meter - 1, .29, .32, 'melody');
      add('sax', last, meter - .5, .34, .41, 'melody');
    }
    const drum = (instrument, beat, level) => {
      const mistiming = beat === 0 ? 0 : (this.drumFeel.next() * 2 - 1) * Math.min(.008, seconds * .014);
      const time = djClamp(when(beat, drumSwing) + mistiming, 0, meter * seconds - .002);
      const velocity = level * (.9 + this.drumFeel.next() * .2);
      events.push({ instrument, role: 'drums', note: 0, beat, time, duration: 0, velocity });
    };
    const percussion = DJ_DANCE_FEELS[drumStyle];
    const pattern = (instrument, beats, level) => expand(beats, percussion?.cycle).forEach(beat => drum(instrument, beat, level));
    if (solo === 'drums') {
      const brushed = ['cool', 'waltz'].includes(drumStyle);
      for (const [voice, beat, level] of drumSoloRhythm[phraseBar]) {
        drum(brushed && voice === 'snare' ? 'brush' : voice, beat * meter / 4, level * (brushed ? .73 : 1));
      }
      if (meter >= 4 && phraseBar < 3) drum('foot', meter * .75, .23);
    } else if (percussion) {
      for (const [instrument, beats, level] of percussion.drums) pattern(instrument, beats, level);
    } else if (drumStyle === 'cool') {
      pattern('sweep', [0, 2], .37);
      pattern('foot', [1, 3], .3);
      pattern('brush', [1, 3], .25);
      drum('kick', 0, .16);
    } else if (drumStyle === 'modal') {
      pattern('ride', [0, 1, 2, 3], .38);
      pattern('ride', [2.5], .2);
      pattern('foot', [1, 3], .3);
      pattern('brush', phraseRole === 'answer' ? [1.5] : [3], .24);
      pattern('kick', [0, 2], .17);
    } else if (drumStyle === 'latin') {
      // Son clave has two attacks in one bar and three in the other. Keep its
      // direction stable while bass and comping interlock around it.
      pattern('stick', this.bar % 2 ? [0, 1.5, 3] : [1, 2], .47);
      pattern('ride', [0, .5, 1.5, 2, 2.5, 3.5], .26);
      pattern('foot', [1, 3], .29);
      pattern('kick', [0, 2.5], .25);
    } else if (drumStyle === 'funk') {
      for (let step = 0; step < meter * 4; step++) drum('hat', step / 4, step % 4 === 0 ? .48 : step % 2 === 0 ? .31 : .18);
      pattern('snare', [1, 3], .63);
      pattern('snare', [1.75, 3.25], .15);
      pattern('kick', [0, .75, 2, 2.75], .45);
    } else if (drumStyle === 'bossa') {
      for (let step = 0; step < meter * 2; step++) drum('hat', step / 2, step % 2 ? .25 : .42);
      pattern('stick', [0, 1.5, 2.5, 3], .4);
      pattern('kick', [0, 2], .26);
    } else {
      // Ride and foot keep time. The other hand answers the lead in its rests.
      for (let beat = 0; beat < meter; beat++) {
        const backbeat = beat % 2 === 1;
        drum('ride', beat, backbeat ? .56 : .37);
        drum('kick', beat, beat === 0 ? .19 : .105);
        if (backbeat) {
          drum('foot', beat, .37);
          drum('ride', beat + .5, .24);
        }
      }
      const foreground = [...leadBeats, ...replyBeats];
      const gaps = Array.from({ length: meter }, (_, beat) => beat + .5)
        .filter(beat => foreground.every(lead => Math.abs(lead - beat) > .27));
      if (gaps.length && (phraseRole !== 'call' || drumStyle === 'bebop')) {
        drum(drumStyle === 'bebop' ? 'snare' : 'brush', this.drumFeel.pick(gaps), .24);
      }
    }
    const featuredPlayer = this.config.featuredPlayer ?? 'none';
    const feature = !solo && ['piano', 'bass', 'drums'].includes(featuredPlayer)
      && (melodic || featuredPlayer === 'drums') && (featuredPlayer !== 'drums' || drumsAvailable);
    if (feature) {
      // Ornament the existing phrase without advancing its melody, harmony or
      // drum random streams. Turning the star off returns to the same score.
      const extra = new DJRandom((this.config.seed || 7) ^ Math.imul(this.barIndex + 1, 0x9e3779b1));
      const support = featuredPlayer === 'piano' ? { bass: .94, drums: .78 }
        : featuredPlayer === 'bass' ? { piano: .8, drums: .8 } : { piano: .84, bass: .9 };
      for (const event of events) {
        const player = event.role === 'drums' ? 'drums' : event.instrument === 'bass' ? 'bass'
          : ['piano', 'accordion'].includes(event.instrument) ? 'piano' : null;
        if (support[player]) event.velocity *= support[player];
      }
      const spots = [];
      for (let beat = .25; beat < meter; beat += .5) spots.push(beat);
      const first = Math.floor(extra.next() * spots.length);
      const candidates = [...spots.slice(first), ...spots.slice(0, first)];
      const maximum = featuredPlayer === 'drums' ? Math.min(4, Math.ceil(meter / 2) + 1)
        : featuredPlayer === 'piano' && (singer || pianoStyle === 'cool' || phraseRole === 'cadence') ? 1 : 2;
      let added = 0;
      for (const beat of candidates) {
        if (added >= maximum) break;
        if (featuredPlayer === 'drums') {
          const instrument = ['cool', 'waltz', 'manouche'].includes(drumStyle) ? 'brush'
            : ['bossa', 'latin', 'polka'].includes(drumStyle) ? 'stick' : 'snare';
          if (events.some(event => event.instrument === instrument && Math.abs(event.beat - beat) < .2)) continue;
          events.push({ instrument, role: 'drums', note: 0, beat, time: when(beat, drumSwing), duration: 0,
            velocity: (.11 + extra.next() * .07) * (instrument === 'brush' ? .8 : 1) });
        } else {
          const bass = featuredPlayer === 'bass', feel = bass ? bassSwing : pianoSwing;
          const belongs = event => bass ? event.role === 'bass' : ['piano', 'accordion'].includes(event.instrument) || event.role === 'melody';
          if (events.some(event => belongs(event) && Math.abs(event.beat - beat) < .23)) continue;
          const time = when(beat, feel), tail = bass || keyboard === 'accordion' ? .07 : .23;
          const end = !bass && phraseRole === 'cadence' ? Math.min(2.8, meter - 1) * seconds : meter * seconds;
          const next = events.filter(event => belongs(event) && event.time > time).sort((a, b) => a.time - b.time)[0];
          const room = Math.min(end - time - tail, (next?.time ?? end) - time - (bass ? tail : .01)) - .005;
          if (room < .05) continue;
          const chord = at(beat), tones = DJ_CHORDS[chord.quality];
          const previous = events.filter(event => belongs(event) && event.time < time).sort((a, b) => b.time - a.time)[0];
          const degree = [1, 2, 3, 4][Math.floor(extra.next() * 4)];
          const note = this.nearestPitch(chord.root + (tones[degree] ?? tones[2]),
            previous?.note ?? (bass ? this.lastBass : this.phrase.anchor), bass ? 33 : 60, bass ? 55 : 84);
          if (bass && previous) previous.duration = Math.min(previous.duration, Math.max(.05, (time - previous.time) * .78));
          add(bass ? 'bass' : keyboard, note, beat, Math.min(bass ? .3 : .22, room / seconds),
            (bass ? .43 : .35) + extra.next() * .055, bass ? 'bass' : singer ? 'piano' : 'melody');
        }
        added++;
      }
      if (!added && featuredPlayer === 'piano') {
        // A quick two-beat bebop line may already occupy every subdivision.
        // Roll one quiet inner chord tone behind an existing attack instead
        // of forcing another rhythmic entrance into that crowded measure.
        const end = phraseRole === 'cadence' ? Math.min(2.8, meter - 1) * seconds : meter * seconds;
        const tail = keyboard === 'accordion' ? .07 : .23;
        const anchor = events.find(event => event.instrument === keyboard && event.time + .02 + tail + .055 < end);
        if (anchor) {
          const chord = at(anchor.beat), tones = DJ_CHORDS[chord.quality];
          const choices = tones.map(tone => this.nearestPitch(chord.root + tone, anchor.note + 3, 60, 84))
            .filter(note => !events.some(event => event.instrument === keyboard && event.note === note && Math.abs(event.time - anchor.time) < .04))
            .sort((a, b) => Math.abs(a - anchor.note) - Math.abs(b - anchor.note));
          if (choices.length) {
            const time = anchor.time + .02, room = end - time - tail - .005;
            add(keyboard, choices[0], anchor.beat, Math.min(.22, room / seconds), .29, 'piano', time - when(anchor.beat, pianoSwing));
          }
        }
      }
    }
    events.sort((a, b) => a.time - b.time);
    const info = { seed: this.config.seed || 7, style: this.config.style, tempo: this.config.tempo, swing: this.config.swing,
      beatsPerBar: meter, phraseBars: this.config.phraseBars, beatPattern: this.config.beatPattern,
      beatOnly: this.config.beatOnly, keyRoot: this.config.keyRoot, favorLikes: this.config.favorLikes, tonic: this.tonic,
      singer: this.config.singer, sax: this.config.sax, pianoSolos: this.config.pianoSolos,
      bassSolos: this.config.bassSolos, drumFills: this.config.drumFills, featuredPlayer, solo, soloStarted, saxPickup,
      fromFavorite,
      phase: phase + ' · ' + phraseRole, phraseRole,
      lead: this.config.beatOnly ? 'drums' : solo ?? (singer && leadBeats.length ? 'scat' : replyBeats.length ? 'bass' : 'piano'),
      keyboard, pianoStyle, bassStyle, drumStyle, partSwing: { piano: pianoSwing, bass: bassSwing, drums: drumSwing },
      key: DJ_NOTES[this.tonic] + (style === 'modal' ? ' Dorian' : genre.mode === 'minor' ? ' minor' : ' major'), bar: this.bar + 1, bars: chart.length,
      chorus: this.chorus + 1, set: this.set,
      barIndex: this.barIndex++,
      chords: chords.map(c => ({ beat: c.start, text: DJ_NOTES[c.root] + c.quality,
        root: c.root, quality: c.quality, index: this.chordIndex++ })) };
    this.bar++;
    this.playedSeconds += seconds * meter;
    if (this.bar === chart.length) {
      this.bar = 0; this.chorus++;
      if (this.chorus % 4 === 0) {
        this.set++;
        this.motif = [...rng.pick(DJ_MOTIFS)];
      }
    }
    return { events: this.config.beatOnly ? events.filter(event => event.role === 'drums') : events, info, duration: seconds * meter };
  }
}

function validDrumKit(kit) {
  return Number.isInteger(kit?.rate) && kit.rate >= 8000 && kit.rate <= 192000
    && Object.keys(JAZZ_DRUM_SLOTS).every(kind => {
      const takes = kit.hits?.[kind];
      return Array.isArray(takes) && takes.length === JAZZ_DRUM_TAKES
        && takes.every(take => take?.data instanceof Float32Array && take.data.length >= 2
          && take.right instanceof Float32Array && take.right.length === take.data.length);
    });
}

// The renderer owns the sample clock, independent of the page and its timers.
class DJRenderer {
  constructor(rate, bank, config, notify = () => {}) {
    this.rate = rate; this.bank = bank; this.composer = new DJComposer(config); this.notify = notify;
    this.voices = []; this.frame = 0; this.nextBar = 0; this.events = []; this.eventIndex = 0;
    this.nextBeat = 0; this.beat = 0; this.info = null;
    this.levels = { piano: 0.82, bass: 0.9, drums: 0.68 };
    this.targets = { ...this.levels }; this.maxVoices = 0;
    this.drumStrokes = Object.create(null);
    this.pendingPart = null; this.activePart = null;
    this.pendingScene = null;
    this.tempoGlide = null;
    this.pendingBank = null;
    this.pendingBeatmap = undefined;
    this.baseBeatmap = null;
    this.drumSource = null;
    this.grooveMemory = new Map();
    this.manualGroove = null;
    this.skippedFavorite = null;
    this.beatmap = null;
    this.beatmapBar = 0;
    this.beatmapRevision = 0;
    this.beatmapStepOffsets = null;
    this.nextBeatmapStep = Infinity;
  }
  configure(data) {
    if (data.cueSaxSolo === true) this.composer.saxQueued = true;
    if (Object.hasOwn(data, 'beatmap')) {
      const revision = data.beatmapRevision ?? 0;
      try {
        const map = data.beatmap === null ? null : validateBandBeatmap(data.beatmap);
        this.pendingBeatmap = { map, revision };
        this.manualGroove = null;
      } catch { this.notify({ beatmapError: 'This beatMAP could not be played.', beatmapRevision: revision }); }
    }
    if (Array.isArray(data.grooveMemory) && data.grooveMemory.length <= 4) {
      try {
        const choices = data.grooveMemory.map(savedDrumSource);
        this.grooveMemory = new Map(choices.map(source => [source.id, source]));
      } catch { /* Keep the current drum sources when a memory update is invalid. */ }
    }
    if (data.bank) {
      const bank = data.bank;
      const pitchedRoles = bank.accordion === undefined ? ['piano', 'bass'] : ['piano', 'bass', 'accordion'];
      if (Number.isInteger(bank.rate) && bank.rate >= 8000 && bank.rate <= 96000
        && pitchedRoles.every(role => Array.isArray(bank[role]) && bank[role].length > 0
          && bank[role].every(sample => Number.isInteger(sample.note) && sample.note >= 0 && sample.note <= 127 && sample.data instanceof Float32Array && sample.data.length >= 2
            && (sample.soft === undefined || sample.soft instanceof Float32Array && sample.soft.length >= 2)
            && (sample.rate === undefined || Number.isInteger(sample.rate) && sample.rate >= 8000 && sample.rate <= 192000)))
        && ['ride', 'brush', 'kick', 'hat', 'stick'].every(kind => bank.drums?.[kind] instanceof Float32Array && bank.drums[kind].length >= 2)
        && (bank.drumKit === undefined || validDrumKit(bank.drumKit))) this.pendingBank = bank;
    }
    if (data.levels) for (const role of ['piano', 'bass', 'drums']) {
      if (Number.isFinite(data.levels[role])) {
        this.targets[role] = djClamp(data.levels[role], 0, 1);
        if (this.pendingScene && this.pendingScene.bandDrumRevision === undefined) this.pendingScene.levels[role] = this.targets[role];
      }
    }
    if (data.composition) {
      const change = data.composition;
      if (change.newSet) this.manualGroove = null;
      if (Object.hasOwn(change, 'tempo')) this.tempoGlide = null;
      this.composer.configure(change);
      if (this.pendingScene && this.pendingScene.bandDrumRevision === undefined) for (const key of Object.keys(this.pendingScene.composition)) {
        if (Object.hasOwn(change, key)) this.pendingScene.composition[key] = change[key];
      }
    }
    if (data.scene && typeof data.scene.id === 'string' && /^[a-z0-9-]{1,64}$/i.test(data.scene.id)) {
      const scene = data.scene, c = scene.composition, levels = scene.levels;
      if (c && Object.hasOwn(DJ_STYLES, c.style) && Number.isFinite(c.tempo) && c.tempo >= 55 && c.tempo <= 180
        && Number.isFinite(c.swing) && c.swing >= 0.5 && c.swing <= 0.72 && levels
        && ['piano', 'bass', 'drums'].every(role => Number.isFinite(levels[role]) && levels[role] >= 0 && levels[role] <= 1)) {
        try {
          const composition = Object.fromEntries(DJ_COMPOSITION_FIELDS.filter(key => Object.hasOwn(c, key)).map(key => [key, c[key]]));
          validateJazzArrangement({ ...this.composer.config, ...composition });
          if (Object.hasOwn(composition, 'favoriteProgressions')) djValidateFavoriteProgressions(composition.favoriteProgressions);
          const bandDrumRevision = Number.isSafeInteger(scene.bandDrumRevision) && scene.bandDrumRevision > 0 ? scene.bandDrumRevision : undefined;
          this.pendingScene = { id: scene.id, composition, bandDrumRevision, levels: { piano: levels.piano, bass: levels.bass, drums: levels.drums } };
        } catch { /* A malformed scene cannot partially replace a queued arrangement. */ }
      }
    }
    if (typeof data.nameSnapshot === 'string' && /^[a-z0-9-]{1,64}$/i.test(data.nameSnapshot)) {
      let context = null;
      if (this.info) try {
        const lead = this.info.lead === 'bass'
          ? this.events.filter(event => event.role === 'bass' && event.beat > 0)
          : this.events.filter(event => event.role === 'melody');
        context = validateJazzContext({ ...this.info, motif: lead.slice(0, 8).map(event => event.note) });
      } catch {}
      this.notify({ nameSnapshot: data.nameSnapshot, context, error: context ? null : 'NOT_READY' });
    }
    if (data.jazzPart) {
      const part = data.jazzPart;
      try {
        if (typeof part.requestId !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(part.requestId) || !this.info
          || part.targetSet !== this.info.set || part.targetSeed !== this.info.seed) throw new Error('SET_CHANGED');
        const result = validateJazzResult(part.result);
        this.pendingPart = { requestId: part.requestId, targetSet: part.targetSet, targetSeed: part.targetSeed, result };
      } catch { this.notify({ partRejected: typeof part.requestId === 'string' ? part.requestId.slice(0, 64) : '', reason: 'SET_CHANGED_OR_INVALID' }); }
    }
    if (data.playGroove) {
      try {
        const { source, progression: requested, tempo, swing } = data.playGroove;
        const drumSource = savedDrumSource(source);
        const [progression] = djValidateFavoriteProgressions([{ ...requested, grooveId: drumSource.id }]);
        const arrangement = validateJazzArrangement({ ...data.playGroove, phraseBars: 8, keyRoot: progression.tonic,
          favorLikes: this.composer.config.favorLikes });
        this.composer.configure({ ...arrangement, newSet: true, playProgression: progression, style: progression.style, tempo, swing });
        this.pendingScene = null;
        this.tempoGlide = null;
        this.manualGroove = drumSource;
      } catch { this.notify({ grooveError: 'This saved groove could not start.' }); }
    }
  }
  updateDrumTrack() {
    const favorite = this.composer.favorite;
    if (this.pendingBeatmap !== undefined) {
      this.baseBeatmap = this.pendingBeatmap;
      this.pendingBeatmap = undefined;
      if (this.info) this.skippedFavorite = favorite;
    }
    const grooveId = favorite?.grooveId;
    const remembered = grooveId && this.baseBeatmap?.map && favorite !== this.skippedFavorite
      ? this.grooveMemory.get(grooveId) : null;
    const manual = grooveId && this.manualGroove?.id === grooveId ? this.manualGroove : null;
    const source = manual || remembered || this.baseBeatmap;
    if (source === this.drumSource) return;
    const map = source?.map || null, prior = this.beatmap;
    if (map || prior) this.voices = this.voices.filter(voice => voice.role !== 'drums');
    const sameRoute = map && prior && !source.id && !this.drumSource?.id && map.loop === prior.loop
      && map.order.length === prior.order.length && map.order.every((measure, index) => measure === prior.order[index]);
    if (!sameRoute || this.beatmapBar >= map.order.length) this.beatmapBar = source?.startIndex ?? 0;
    this.drumSource = source;
    this.beatmap = map;
    this.beatmapRevision = source?.revision ?? 0;
    if (map && !source.id) this.notify({ beatmapApplied: map.name, beatmapRevision: this.beatmapRevision });
  }
  trigger(e) {
    let data, rightData, speed = this.bank.rate / this.rate;
    const singing = e.instrument === 'scat';
    const sax = e.instrument === 'sax';
    let gain = e.instrument === 'bass' ? 1.9 : singing || sax ? .9 : .66;
    const pitched = singing || sax || e.instrument === 'piano' || e.instrument === 'bass' || e.instrument === 'accordion';
    if (e.sample) {
      data = e.sample;
      speed = BEATMAP_RATE / this.rate;
    } else if (pitched) {
      const samples = (singing ? this.bank.scat?.[e.syllable] : this.bank[e.instrument]) ??
        (sax ? this.bank.accordion : null) ?? this.bank.piano;
      const sample = samples.reduce((a, b) => Math.abs(b.note - e.note) < Math.abs(a.note - e.note) ? b : a);
      data = e.velocity < (sax ? .45 : .3) && sample.soft ? sample.soft : sample.data;
      speed = (sample.rate ?? this.bank.rate) / this.rate * Math.pow(2, (e.note - sample.note) / 12);
    } else {
      const kit = this.bank.drumKit;
      const takes = kit?.hits[e.instrument];
      if (takes) {
        const layer = e.velocity >= .46 ? 2 : 0;
        const key = e.instrument + layer, alternate = this.drumStrokes[key] ?? 0;
        this.drumStrokes[key] = 1 - alternate;
        const take = takes[layer + alternate];
        data = take.data; rightData = take.right;
        speed = kit.rate / this.rate;
        gain = .84;
      } else data = this.bank.drums[DJ_DRUM_FALLBACK[e.instrument] ?? e.instrument];
    }
    if (!data) return;
    const pan = rightData ? 0 : e.role === 'melody' ? 0.15 : e.role === 'piano' ? -0.27 : e.instrument === 'bass' ? -0.06 : 0.32;
    if (this.voices.length >= 72) this.voices.shift();
    const shortChop = this.info?.pianoStyle === 'manouche' && e.role === 'piano';
    this.voices.push({ data, rightData, speed, position: 0, age: 0, duration: Math.floor(e.duration * this.rate),
      tail: Math.floor(this.rate * (sax ? .115 : singing ? .095 : e.instrument === 'piano' && !shortChop ? .23 : .07)),
      gain: e.velocity * gain, pitched, attack: Math.ceil(this.rate * (pitched ? .0025 : .0007)),
      endFade: Math.max(1, this.rate * .003 * speed),
      role: singing || sax ? e.instrument : e.role === 'melody' ? 'piano' : e.role,
      left: Math.sqrt((1 - pan) * 0.5), right: Math.sqrt((1 + pan) * 0.5) });
    this.maxVoices = Math.max(this.maxVoices, this.voices.length);
  }
  render(left, right) {
    const fadeFrames = this.rate * 0.005;
    for (let i = 0; i < left.length; i++, this.frame++) {
      if (this.frame >= this.nextBar) {
        if (this.pendingBank) { this.bank = this.pendingBank; this.pendingBank = null; }
        if (this.pendingScene && this.composer.bar % 4 === 0) {
          const scene = this.pendingScene;
          this.pendingScene = null;
          if (scene.composition.newSet) this.manualGroove = null;
          if (scene.bandDrumRevision !== undefined) this.pendingBeatmap = { map: null, revision: scene.bandDrumRevision };
          this.composer.configure(scene.composition);
          const from = this.composer.config.tempo, to = scene.composition.tempo;
          this.tempoGlide = Math.abs(to - from) >= 12 ? { from, to, bar: 0 } : null;
          this.targets = { ...this.targets, ...scene.levels };
          this.notify({ sceneApplied: scene.id });
        }
        if (this.tempoGlide) {
          const glide = this.tempoGlide;
          this.composer.configure({ tempo: Math.round(glide.from + (glide.to - glide.from) * ++glide.bar / 3) });
          if (glide.bar === 3) this.tempoGlide = null;
        }
        const bar = this.composer.nextBar({ drumTrackTaken: Boolean((this.pendingBeatmap ? this.pendingBeatmap.map : this.beatmap) || this.activePart || this.pendingPart) });
        bar.info.titleTempo = this.tempoGlide?.to ?? bar.info.tempo;
        this.updateDrumTrack();
        const matches = part => part.targetSet === bar.info.set && part.targetSeed === bar.info.seed;
        if (this.activePart && (!matches(this.activePart) || this.info?.beatPattern !== bar.info.beatPattern)) this.activePart = null;
        if (this.pendingPart) {
          const part = this.pendingPart; this.pendingPart = null;
          if (this.beatmap) this.notify({ partRejected: part.requestId, reason: 'BEATMAP_ACTIVE' });
          else if (matches(part)) {
            this.activePart = part;
            this.notify({ partApplied: part.requestId, set: bar.info.set });
          }
          else this.notify({ partRejected: part.requestId, reason: 'SET_CHANGED' });
        }
        const playedPart = this.activePart?.result || (bar.info.fromFavorite && bar.info.beatPattern === 'genre' ? this.composer.favorite?.part : null);
        if (this.beatmap) {
          const map = this.beatmap;
          const measure = map.order[this.beatmapBar];
          bar.events = bar.events.filter(event => event.role !== 'drums');
          bar.info.drumFill = false;
          bar.info.beatmapName = map.name;
          bar.info.beatmapRevision = this.beatmapRevision;
          if (this.drumSource.id) bar.info.rememberedGrooveId = this.drumSource.id;
          if (measure === undefined) {
            bar.info.beatmapFinished = true;
            if (this.info?.beatmapMeasure) this.voices = this.voices.filter(voice => voice.role !== 'drums');
          } else {
            for (const hit of map.bars[measure]) bar.events.push({
              sample: map.samples[hit.sample], instrument: 'beatmap', role: 'drums',
              time: hit.at * bar.duration, duration: 0, velocity: hit.level
            });
            bar.events.sort((a, b) => a.time - b.time);
            bar.info.beatmapMeasure = measure + 1;
            bar.info.beatmapOrderIndex = this.beatmapBar;
            this.beatmapBar++;
            if (map.loop && this.beatmapBar === map.order.length) this.beatmapBar = 0;
          }
        } else if (playedPart) {
          const seconds = 60 / bar.info.tempo, swing = bar.info.swing;
          bar.events = bar.events.filter(e => e.role !== 'drums');
          bar.info.drumFill = false;
          for (const hit of playedPart.pattern) {
            const beat = hit.step * bar.info.beatsPerBar / 16, whole = Math.floor(beat), frac = beat - whole;
            const time = (whole + (frac <= 0.5 ? frac * 2 * swing : swing + (frac - 0.5) * 2 * (1 - swing))) * seconds;
            const duration = bar.info.beatsPerBar === 4 ? 0.25 * seconds : Math.min(bar.info.beatsPerBar / 16 * seconds, bar.duration - time);
            bar.events.push({ instrument: hit.instrument, role: 'drums', note: 0, beat, time, duration, velocity: hit.velocity });
          }
          bar.events.sort((a, b) => a.time - b.time);
          bar.info.namedTitle = playedPart.title;
        }
        if (bar.info.beatOnly) this.voices = this.voices.filter(voice => voice.role === 'drums');
        this.events = bar.events; this.eventIndex = 0; this.barStart = this.nextBar;
        const stepOffsets = bar.info.beatmapMeasure ? this.beatmap.stepOffsets : null;
        if (!stepOffsets && this.beatmapStepOffsets) this.notify({ beatmapPlayhead: null });
        this.beatmapStepOffsets = stepOffsets;
        this.beatmapStep = 0;
        this.barDuration = bar.duration;
        this.nextBeatmapStep = stepOffsets ? this.barStart : Infinity;
        this.nextBar += bar.duration * this.rate; this.info = bar.info;
        this.beat = 0; this.nextBeat = this.frame;
      }
      if (this.frame >= this.nextBeat && this.beat < this.info.beatsPerBar) {
        const chord = this.info.chords.findLast(c => c.beat <= this.beat);
        this.notify({ ...this.info, beat: this.beat, beatNumber: this.beat + 1, seconds: this.frame / this.rate,
          chord: chord.text, chordIndex: chord.index, chordRoot: chord.root, chordQuality: chord.quality });
        this.beat++; this.nextBeat = this.barStart + this.beat * (60 / this.info.tempo) * this.rate;
      }
      if (this.frame >= this.nextBeatmapStep) {
        const steps = this.beatmapStepOffsets;
        this.notify({ beatmapPlayhead: { measure: this.info.beatmapMeasure, step: ++this.beatmapStep, steps: steps.length,
          ...(this.info.rememberedGrooveId ? { saved: true } : {}) } });
        this.nextBeatmapStep = this.beatmapStep < steps.length
          ? this.barStart + steps[this.beatmapStep] * this.barDuration * this.rate : Infinity;
      }
      while (this.eventIndex < this.events.length && this.barStart + this.events[this.eventIndex].time * this.rate <= this.frame) {
        this.trigger(this.events[this.eventIndex++]);
      }
      this.levels.piano += (this.targets.piano - this.levels.piano) * 0.002;
      this.levels.bass += (this.targets.bass - this.levels.bass) * 0.002;
      this.levels.drums += (this.targets.drums - this.levels.drums) * 0.002;
      const toBar = this.nextBar - this.frame;
      // Fade the outgoing drum tails before changing sources at the bar line.
      const fadeDrums = toBar < fadeFrames && (
        this.pendingBeatmap && (this.pendingBeatmap.map || this.beatmap) ||
        this.beatmap && !this.beatmap.loop && this.beatmapBar === this.beatmap.order.length && this.info.beatmapMeasure
      );
      const drumGain = this.levels.drums * (fadeDrums ? toBar / fadeFrames : 1);
      const leaveMelody = !this.info.beatOnly && toBar < fadeFrames &&
        (this.pendingScene?.composition.beatOnly || this.composer.pending?.beatOnly);
      const melodyGain = leaveMelody ? Math.max(0, toBar / fadeFrames) : 1;
      let l = 0, r = 0;
      for (let j = this.voices.length - 1; j >= 0; j--) {
        const v = this.voices[j], at = Math.floor(v.position);
        const release = v.pitched ? djClamp(1 - (v.age - v.duration) / v.tail, 0, 1) : 1;
        if (at >= v.data.length - 1 || release <= 0) { this.voices.splice(j, 1); continue; }
        const fraction = v.position - at;
        const gain = v.role === 'drums' ? drumGain : melodyGain * (v.role === 'scat' || v.role === 'sax' ? .75 : this.levels[v.role]);
        const edge = Math.min(1, v.age / v.attack, (v.data.length - at - 1) / v.endFade);
        const envelope = v.gain * release * gain * edge;
        const value = v.data[at] + (v.data[at + 1] - v.data[at]) * fraction;
        const other = v.rightData ? v.rightData[at] + (v.rightData[at + 1] - v.rightData[at]) * fraction : value;
        l += value * envelope * v.left; r += other * envelope * v.right;
        v.age++; v.position += v.speed;
      }
      left[i] = Math.tanh(l * 1.1) * 0.8; right[i] = Math.tanh(r * 1.1) * 0.8;
    }
  }
}

export { DJ_NOTES, DJ_STYLES, DJRandom, DJComposer, DJRenderer, djVoiceLead, djClamp, djMakeBank, djValidateFavoriteProgressions };

// SPDX-License-Identifier: GPL-3.0-only
import { JAZZ_DRUM_SLOTS, JAZZ_DRUM_TAKES } from './jazz-drum-sounds.mjs';

// Each pack contains equal-length takes in pitch order, with quiet layers first.
const packs = {
  piano: { notes: Array.from({ length: 12 }, (_, index) => 51 + 3 * index), seconds: 1.7, layers: 2 },
  bass: { notes: [33, 36, 39, 42, 48, 51, 54], seconds: 1.65, layers: 1 },
  sax: { notes: Array.from({ length: 12 }, (_, index) => 54 + 2 * index), seconds: 1.35, layers: 2 }
};

async function decodePack(context, part) {
  const response = await fetch(new URL(`./sounds/${part}.flac`, import.meta.url), { signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error(`Could not load the recorded ${part}.`);
  return context.decodeAudioData(await response.arrayBuffer());
}

async function loadPack(context, part, { notes, seconds, layers }) {
  const decoded = await decodePack(context, part);
  const rate = decoded.sampleRate;
  const offset = index => Math.round(index * rate * seconds);
  if (decoded.numberOfChannels !== 1 || Math.abs(decoded.length - offset(notes.length * layers)) > 2) {
    throw new Error(`Invalid recorded ${part} bank.`);
  }
  const audio = decoded.getChannelData(0);
  const take = index => audio.subarray(offset(index), offset(index + 1));
  return notes.map((note, index) => {
    const slot = index * layers;
    return { note, rate, data: take(slot + layers - 1), ...(layers === 2 ? { soft: take(slot) } : {}) };
  });
}

async function loadDrumKit(context) {
  const decoded = await decodePack(context, 'drums');
  const rate = decoded.sampleRate, slots = Object.entries(JAZZ_DRUM_SLOTS);
  const duration = slots.reduce((total, [, seconds]) => total + seconds * JAZZ_DRUM_TAKES, 0);
  if (decoded.numberOfChannels !== 2 || Math.abs(decoded.length - Math.round(duration * rate)) > 2) {
    throw new Error('Invalid recorded drum kit.');
  }
  const left = decoded.getChannelData(0), right = decoded.getChannelData(1);
  let elapsed = 0;
  const hits = Object.fromEntries(slots.map(([kind, seconds]) => [kind, Array.from({ length: JAZZ_DRUM_TAKES }, () => {
    const first = Math.round(elapsed * rate);
    elapsed += seconds;
    const last = Math.round(elapsed * rate);
    return { data: left.subarray(first, last), right: right.subarray(first, last) };
  })]));
  return { rate, hits };
}

export async function loadJazzRecordings(context, available = {}) {
  const parts = ['piano', 'bass', 'drums', 'sax'];
  const results = await Promise.allSettled(parts.map(part => available[part] ?? (part === 'drums'
    ? loadDrumKit(context) : loadPack(context, part, packs[part]))));
  return Object.fromEntries(results.flatMap((result, index) => result.status === 'fulfilled' ? [[parts[index], result.value]] : []));
}

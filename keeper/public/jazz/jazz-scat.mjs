// SPDX-License-Identifier: GPL-3.0-only
// Original, wordless vocal samples. The voiced harmonics pass through
// vowel-specific resonances, with a little breath on the consonant.
const vowels = {
  doo: { attack: .036, puff: .095, formants: [[330, 112, .75], [860, 188, .41], [2270, 360, .22]] },
  bah: { attack: .025, puff: .145, formants: [[710, 172, 1.1], [1210, 216, .68], [2580, 350, .28]] },
  ah: { attack: .057, puff: .045, formants: [[760, 194, .94], [1350, 237, .64], [2860, 420, .3]] }
};

function sing(note, shape, rate) {
  const hz = 440 * 2 ** ((note - 69) / 12), tau = Math.PI * 2;
  const samples = new Float32Array(Math.ceil(rate * 1.65));
  const harmonics = Array.from({ length: Math.min(22, Math.floor(6100 / hz)) }, (_, index) => {
    const partial = index + 1;
    const resonance = shape.formants.reduce((sum, [center, width, strength]) =>
      sum + strength * Math.exp(-.5 * ((hz * partial - center) / width) ** 2), 0);
    return (.18 + resonance) / partial ** 1.12;
  });
  const cycle = Float32Array.from({ length: 1024 }, (_, i) => {
    const angle = tau * i / 1024;
    return harmonics.reduce((sum, level, index) => sum + level * Math.sin(angle * (index + 1) + index * .076), 0);
  });
  let phase = 0, breath = 0, noise = (note * 13697) ^ 0x53ac7, peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const release = Math.min(1, (samples.length - i - 1) / (rate * .11));
    const swell = Math.min(1, t / shape.attack) * (.82 + .18 * Math.min(1, t / .18));
    const vibrato = Math.min(1, Math.max(0, (t - .12) / .25)) * (.011 * Math.sin(tau * 5.45 * t));
    phase = (phase + cycle.length * hz * (1 - .026 * Math.exp(-t / .029) + vibrato) / rate) % cycle.length;
    const index = Math.floor(phase), mix = phase - index;
    const voiced = cycle[index] + mix * (cycle[(index + 1) % cycle.length] - cycle[index]);
    noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
    breath += .22 * (noise / 0x80000000 - 1 - breath);
    const onset = shape.puff * Math.exp(-t / .036) + .013;
    const value = (voiced * swell + breath * onset * Math.min(1, t / .006)) * release;
    samples[i] = value;
    peak = Math.max(peak, Math.abs(value));
  }
  const gain = .78 / peak;
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  return { note, data: samples };
}

export function makeJazzScatBank(rate) {
  return Object.fromEntries(Object.entries(vowels).map(([syllable, shape]) =>
    [syllable, [57, 62, 67, 72, 76].map(note => sing(note, shape, rate))]));
}

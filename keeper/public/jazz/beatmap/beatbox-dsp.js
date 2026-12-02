// SPDX-License-Identifier: GPL-3.0-only
(function (root) {
  'use strict';

  const voices = {
    kick: {
      id: 'stock-beatbox-kick', name: 'Beatbox lip kick', fallback: 'stock-sine', pitch: 52, decay: .42,
      pop: { hz: 1650, tail: .007, gain: .73 }, air: { hz: 2850, delay: .005, tail: .016, gain: .3 },
      mouth: { hz: 390, tail: .038, gain: .78 }
    },
    snare: {
      id: 'stock-beatbox-snare', name: 'Beatbox breath snare', fallback: 'stock-triangle', pitch: 185, decay: .2,
      pop: { hz: 3100, tail: .012, gain: 1.1 }, air: { hz: 5200, delay: .012, tail: .034, gain: 1.15 },
      mouth: { hz: 1240, tail: .023, gain: .25 }
    },
    hat: {
      id: 'stock-beatbox-hat', name: 'Beatbox ts hat', fallback: 'stock-square', pitch: 1200, decay: .065,
      pop: { hz: 3700, tail: .005, gain: .66 }, air: { hz: 7600, delay: .003, tail: .018, gain: 1.35 },
      mouth: { hz: 2450, tail: .008, gain: .07 }
    },
    perc: {
      id: 'stock-beatbox-perc', name: 'Beatbox tongue click', fallback: 'stock-triangle', pitch: 350, decay: .16,
      pop: { hz: 2380, tail: .004, gain: 1.6 }, air: { hz: 4100, delay: .006, tail: .009, gain: .4 },
      mouth: { hz: 1560, tail: .015, gain: .38 }
    }
  };
  const byId = new Map(Object.values(voices).map(voice => [voice.id, voice]));

  function bandPass(hz, q, rate) {
    const angle = 2 * Math.PI * Math.min(hz, rate * .44) / rate;
    const alpha = Math.sin(angle) / (2 * q);
    const gain = alpha / (1 + alpha);
    const feedback = 2 * Math.cos(angle) / (1 + alpha);
    const damping = (1 - alpha) / (1 + alpha);
    let z1 = 0, z2 = 0;
    return input => {
      const output = gain * input + z1;
      z1 = feedback * output + z2;
      z2 = -gain * input - damping * output;
      return output;
    };
  }

  function render(profile, voice, rate, output, seed) {
    const length = Math.sqrt(voice.decay / profile.decay);
    const size = Math.sqrt(voice.pitch / profile.pitch);
    const { pop, air, mouth } = profile;
    const popBand = bandPass(pop.hz * size, .8, rate);
    const airBand = bandPass(air.hz * size, .7, rate);
    const mouthBand = bandPass(mouth.hz * size, 2.3, rate);
    const tone = 1 - Math.exp(-2 * Math.PI * Math.min(voice.tone, rate * .45) / rate);
    const airAmount = .45 + .55 * voice.noise;
    // Model the consonant release, the air behind it, and the short pitched mouth resonance separately.
    const delay = air.delay * Math.min(length, 1.6);
    const popTail = pop.tail * length;
    const airTail = air.tail * length;
    const mouthTail = mouth.tail * length;
    const tailFrames = Math.min(rate * .008, output.length / 4);
    const pitchTime = Math.max(.004, mouthTail * .4);
    let phase = 0, filtered = 0;
    for (let i = 1; i < output.length - 1; i++) {
      const time = i / rate;
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const noise = (seed >>> 0) / 2147483648 - 1;
      const puff = popBand(noise) * pop.gain * Math.exp(-time / popTail);
      const airAge = Math.max(0, time - delay);
      const breath = airBand(noise) * air.gain * (1 - Math.exp(-airAge / .002)) * Math.exp(-airAge / airTail);

      const pitch = Math.min(rate * .15, voice.pitch * 2 ** (voice.sweep * Math.exp(-time / pitchTime) / 12));
      phase = (phase + pitch / rate) % 1;
      const angle = phase * 2 * Math.PI;
      const pulse = .72 * Math.sin(angle) + .23 * Math.sin(2 * angle) + .14 * Math.sin(3 * angle);
      const resonance = .74 * pulse + .6 * mouthBand(noise + pulse);
      const body = resonance * mouth.gain * (1 - .55 * voice.noise) * Math.exp(-time / mouthTail);

      filtered += tone * ((puff + breath) * airAmount + body - filtered);
      const attack = Math.min(1, time / .0014);
      const release = Math.min(1, (output.length - 1 - i) / tailFrames);
      output[i] = Math.max(-1, Math.min(1, filtered * attack * release * voice.level));
    }
  }

  const api = { voices, profile: id => byId.get(id), render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BeatboxDSP = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

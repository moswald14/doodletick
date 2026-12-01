// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { JazzVoice } from '../keeper/jazz-voice.mjs';
const voice = new JazzVoice();
try {
  const output = await voice.synthesize('Doodle Jazz is ready. Joe says every word from the first sentence through the last.');
  assert(output, 'The bundled offline voice must synthesize audio.');
  assert.equal(voice.status().model, 'Piper Joe', 'A basic-voice fallback cannot pass the neural voice package check.');
  assert.equal(voice.status().fallbackCode, null);
  assert.equal(output.sampleRate, 48000);
  assert.equal(output.channels, 2);
  assert(output.samples.length > 48000 && output.samples.length <= 48000 * 2 * 60);
  assert(output.samples.some((value) =>Math.abs(value) > 500));
  console.log(JSON.stringify({
    jazzPiperJoe: true,
    sampleRate: output.sampleRate,
    channels: output.channels,
    seconds: output.samples.length / (48000 * 2)
  }));
} finally {
  voice.close();
}

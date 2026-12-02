// SPDX-License-Identifier: GPL-3.0-only
import { DJRenderer } from './jazz-core.mjs?v=19';

class DoodleJazzProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { bank, config, beatmap = null, beatmapRevision = 0 } }) {
    super();
    this.renderer = new DJRenderer(sampleRate, bank, config, info => this.update(info));
    this.progression = [];
    this.anchor = null;
    this.renderer.configure({ beatmap, beatmapRevision });
    this.port.onmessage = ({ data }) => this.renderer.configure(data);
  }

  update(info) {
    if (info.nameSnapshot && info.context && this.anchor?.set === info.context.set && this.progression.length) {
      info.context.progression = this.progression.map(({ root, quality }) => ({ root, quality }));
    }
    if (Number.isInteger(info.chordIndex) && this.anchor?.index !== info.chordIndex) {
      if (info.beatOnly || this.anchor?.set !== info.set || this.anchor?.style !== info.style || this.anchor?.tonic !== info.tonic) {
        this.progression.length = 0;
      }
      this.anchor = { index: info.chordIndex, set: info.set, style: info.style, tonic: info.tonic };
      if (!info.beatOnly) {
        this.progression.push({ root: info.chordRoot, quality: info.chordQuality });
        if (this.progression.length > 8) this.progression.shift();
        info.like = { style: info.style, tonic: info.tonic, chords: this.progression.slice() };
      }
    }
    this.port.postMessage(info);
  }

  process(_inputs, [[left, right] = []]) {
    if (right) this.renderer.render(left, right);
    return true;
  }
}
registerProcessor('doodle-jazz-live', DoodleJazzProcessor);

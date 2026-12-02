// SPDX-License-Identifier: GPL-3.0-only
const chunkFrames = 4096;
const bufferSeconds = 8;
const startSeconds = 2.5;

class BufferedJazzOutput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = Math.ceil(sampleRate * bufferSeconds / chunkFrames);
    this.queue = new Array(this.capacity);
    this.head = this.tail = this.count = this.queued = 0;
    this.offset = this.frame = this.eventIndex = 0;
    this.fadeFrames = Math.ceil(sampleRate * .012);
    this.fade = 0;
    this.buffering = true;
    this.underruns = 0;
    this.port.onmessage = ({ data }) => {
      if (data.rendererPort) {
        this.renderer = data.rendererPort;
        this.renderer.onmessage = ({ data: message }) => this.receive(message);
        this.status('filling');
      } else if (this.renderer) {
        this.renderer.postMessage({ control: data });
        if (data.levels && !this.primed) {
          this.primed = true;
          this.renderer.postMessage({ prime: this.capacity, frames: chunkFrames });
        }
      }
    };
  }

  status(state) {
    this.port.postMessage({ jazzBuffer: state, frames: this.queued, capacity: this.capacity * chunkFrames,
      rate: sampleRate, underruns: this.underruns });
  }

  receive({ left, right, events, event }) {
    if (!left) { this.port.postMessage(event); return; }
    if (this.count === this.capacity) return;
    this.queue[this.tail] = { left, right, events };
    this.tail = (this.tail + 1) % this.capacity;
    this.count++;
    this.queued += left.length;
    if (!this.filled && this.queued >= this.capacity * chunkFrames - 2 * chunkFrames) {
      this.filled = true;
      this.status('full');
    }
    if (this.buffering && this.queued >= sampleRate * (this.underruns ? 4 : startSeconds)) {
      this.buffering = false;
      this.fade = 0;
      this.status('ready');
    }
  }

  process(_inputs, [[left, right] = []]) {
    if (!right || this.buffering) return true;
    let written = 0;
    while (written < left.length && this.count) {
      const block = this.queue[this.head];
      const count = Math.min(left.length - written, block.left.length - this.offset);
      if (this.fade === this.fadeFrames && this.queued - count >= this.fadeFrames) {
        for (let i = 0; i < count; i++) {
          left[written + i] = block.left[this.offset + i];
          right[written + i] = block.right[this.offset + i];
        }
      } else {
        for (let i = 0; i < count; i++) {
          this.fade = Math.min(this.fade + 1, this.fadeFrames, this.queued - i - 1);
          const gain = this.fade / this.fadeFrames;
          left[written + i] = block.left[this.offset + i] * gain;
          right[written + i] = block.right[this.offset + i] * gain;
        }
      }
      this.offset += count;
      this.frame += count;
      this.queued -= count;
      written += count;
      while (block.events[this.eventIndex]?.frame < this.frame) {
        this.port.postMessage(block.events[this.eventIndex++].data);
      }
      if (this.offset === block.left.length) {
        this.offset = this.eventIndex = 0;
        this.queue[this.head] = null;
        this.head = (this.head + 1) % this.capacity;
        this.count--;
        this.renderer.postMessage({ left: block.left, right: block.right }, [block.left.buffer, block.right.buffer]);
      }
    }
    if (!this.count) {
      this.buffering = true;
      this.underruns++;
      this.status('filling');
    }
    return true;
  }
}

registerProcessor('doodle-jazz-buffered', BufferedJazzOutput);

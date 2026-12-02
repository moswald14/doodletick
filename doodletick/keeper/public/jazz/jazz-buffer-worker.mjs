// SPDX-License-Identifier: GPL-3.0-only
self.onmessage = ({ data }) => initialize(data).catch(() => self.postMessage({ failed: true }));

async function initialize({ module, rate, processorOptions, port }) {
  let Processor, engine, events;
  globalThis.sampleRate = rate;
  globalThis.registerProcessor = (_, implementation) => { Processor = implementation; };
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.port = { postMessage: data => {
        if (events) events.push({ frame: engine.renderer.frame, data });
        else port.postMessage({ event: data });
      } };
    }
  };
  await import(module);
  engine = new Processor({ processorOptions });
  port.onmessage = ({ data }) => {
    try {
      if (data.prime) {
        // Queue initial blocks in short batches and let newer controls in between.
        let remaining = data.prime;
        const primeBatch = () => {
          for (let count = 0; count < 4 && remaining > 0; count++, remaining--) {
            render(new Float32Array(data.frames), new Float32Array(data.frames));
          }
          if (remaining) setTimeout(primeBatch, 0);
        };
        primeBatch();
      } else if (data.left) render(data.left, data.right);
      else engine.port.onmessage({ data: data.control });
    } catch { self.postMessage({ failed: true }); }
  };
  self.postMessage({ ready: true });

  function render(left, right) {
    events = [];
    engine.process([], [[left, right]]);
    port.postMessage({ left, right, events }, [left.buffer, right.buffer]);
    events = null;
  }
}

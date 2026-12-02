// SPDX-License-Identifier: GPL-3.0-only
const directModule = new URL('./jazz-worklet.mjs?v=21', import.meta.url);
const bufferedModule = new URL('./jazz-buffer-output.mjs?v=2', import.meta.url);
const workerModule = new URL('./jazz-buffer-worker.mjs?v=1', import.meta.url);

function sampleBuffers(value, buffers = new Set()) {
  if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) buffers.add(value.buffer);
  else if (value && typeof value === 'object') for (const child of Object.values(value)) sampleBuffers(child, buffers);
  return buffers;
}

export async function createJazzAudioPath(context, processorOptions) {
  const output = { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] };
  async function live() {
    await context.audioWorklet.addModule(directModule);
    return new AudioWorkletNode(context, 'doodle-jazz-live', { ...output, processorOptions });
  }
  if (typeof Worker !== 'function' || typeof MessageChannel !== 'function') return live();

  let node, worker;
  try {
    await context.audioWorklet.addModule(bufferedModule);
    node = new AudioWorkletNode(context, 'doodle-jazz-buffered', output);
    worker = new Worker(workerModule, { type: 'module', name: 'Doodle Jazz audio renderer' });
  } catch (error) {
    node?.port.close();
    if (context.state === 'closed') throw error;
    return live();
  }
  node.jazzBuffered = true;
  const { port1, port2 } = new MessageChannel();
  let startup;
  const dispose = () => { clearTimeout(startup); worker.terminate(); };
  const fail = () => { dispose(); node.dispatchEvent(new Event('processorerror')); };
  context.addEventListener('statechange', () => { if (context.state === 'closed') dispose(); });
  worker.onerror = fail;
  worker.onmessage = ({ data }) => {
    if (data.ready) clearTimeout(startup);
    if (data.failed) fail();
  };
  startup = setTimeout(fail, 15000);
  try {
    node.port.postMessage({ rendererPort: port1 }, [port1]);
    worker.postMessage({ module: directModule.href, rate: context.sampleRate, processorOptions, port: port2 },
      [port2, ...sampleBuffers(processorOptions.bank)]);
  } catch (error) {
    dispose();
    throw error;
  }
  return node;
}

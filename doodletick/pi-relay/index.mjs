// SPDX-License-Identifier: GPL-3.0-only
import { serveBlockStream } from './blocks.mjs';
import { waitFor } from './deadline.mjs';
import { loadRelaySeed } from './identity.mjs';

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const MAX_PEERS = 6;
const MAX_PER_ID = 2;
const quiet = () => {};
const unixNow = () => Math.floor(Date.now() / 1000);
const openTransport = async options => (await import('./transport.mjs')).openRelayTransport(options);

export function startPiBlockRelay({ core, chain, identityDir = '/data/doodleverse-relay', onState = quiet,
  createTransport = openTransport, startupMs = 2100 } = {}) {
  const port = core?.blockServicePort;
  if (core?.network !== 'main' || chain?.network !== 'main' || !/^[0-9a-f]{64}$/.test(chain.hash)
    || !/^[0-9a-f]{8}$/.test(chain.magic) || !Number.isInteger(port) || port < 1024 || port > 65535
    || typeof core.healthy !== 'function') throw Error('Doodleverse relay needs a managed mainnet block service.');

  const controller = new AbortController(), { signal } = controller;
  const magic = Buffer.from(chain.magic, 'hex');
  const peers = new Set(), peersById = new Map();
  let phase = 'starting', services = 0;
  let seed, lastPublished = 0, transport, retiring, listedOn, round, timer, closeTask;
  const ready = () => !signal.aborted && core.healthy();
  const status = () => ({ phase, services });

  function update(next, count = 0) {
    if (phase === next && services === count) return;
    phase = next;
    services = count;
    onState(status());
  }

  async function accept(raw) {
    let connection, id, counted = false;
    const handshake = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    try {
      const remote = await waitFor(raw.remoteAddr(), handshake);
      if (remote.kind !== 'relay' || !ready()) {
        await waitFor(raw.refuse(), handshake);
        return;
      }
      const connecting = (async () => {
        const pending = await raw.accept();
        const connected = await pending.connect();
        if (handshake.aborted) {
          connected.close(0n, []);
          throw handshake.reason;
        }
        return connected;
      })();
      connection = await waitFor(connecting, handshake);
      id = connection.remoteId().toString();
      const count = peersById.get(id) || 0;
      if (count >= MAX_PER_ID || !ready()) return;
      peersById.set(id, count + 1);
      counted = true;
      connection.setMaxConcurrentUniStreams(0n);
      connection.setMaxConcurrentBiStreams(1n);
      connection.setReceiveWindow(128n * 1024n);
      const stream = await waitFor(connection.acceptBi(), handshake);
      if (ready()) await serveBlockStream({ stream, magic, port, signal });
    } catch { /* Refuse malformed, unavailable or stalled handshakes. */ }
    finally {
      connection?.close(0n, []);
      if (counted) {
        const count = peersById.get(id);
        if (count > 1) peersById.set(id, count - 1);
        else peersById.delete(id);
      }
    }
  }

  async function listen(active) {
    while (!signal.aborted && transport === active) {
      const raw = await active.endpoint.acceptNext();
      if (!raw) break;
      if (!ready() || peers.size >= MAX_PEERS) {
        await waitFor(raw.refuse(), AbortSignal.timeout(2000)).catch(quiet);
        continue;
      }
      const task = accept(raw);
      peers.add(task);
      void task.then(() => peers.delete(task), () => peers.delete(task));
    }
  }

  function closeTransport(active) {
    if (!active) return;
    if (transport === active) transport = null;
    retiring = active.closing ||= Promise.resolve().then(() => active.endpoint.close()).catch(quiet);
    return retiring;
  }

  async function bind() {
    seed ||= await loadRelaySeed(identityDir);
    signal.throwIfAborted();
    const active = { ...await createTransport({ chain, seed }), closing: null };
    if (signal.aborted) {
      await closeTransport(active);
      throw signal.reason;
    }
    transport = active;
    void listen(active).catch(quiet).then(async () => {
      if (signal.aborted || transport !== active) return;
      await closeTransport(active);
      if (!signal.aborted) {
        update('retrying');
        if (!round) schedule(RETRY_MS);
      }
    }).catch(quiet);
    return active;
  }

  async function publish() {
    if (!ready()) throw Error('Doodleverse Core is unavailable.');
    const active = transport || await bind();
    const onlineDeadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    let url;
    try {
      await waitFor(active.endpoint.online(), onlineDeadline);
      url = active.relayUrl();
      if (!url) throw Error('Public block relay is unavailable.');
    } catch (error) {
      await closeTransport(active);
      throw error;
    }
    if (!ready() || transport !== active) throw Error('Doodleverse block service is unavailable.');
    lastPublished = Math.max(lastPublished + 1, unixNow());
    listedOn = active;
    const count = await active.announce(url, lastPublished, signal);
    if (!signal.aborted && transport === active) update(count ? 'announced' : 'retrying', count);
  }

  function schedule(delay) {
    if (signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      round = publish().catch(() => { if (!signal.aborted) update('retrying'); }).finally(() => {
        round = null;
        schedule(phase === 'announced' ? REFRESH_MS : RETRY_MS);
      });
    }, delay);
    timer.unref();
  }

  function close() {
    if (closeTask) return closeTask;
    const previous = transport;
    controller.abort();
    clearTimeout(timer);
    closeTask = (async () => {
      await Promise.allSettled([closeTransport(previous), retiring, round, ...peers]);
      if (listedOn) {
        const withdrawal = AbortSignal.timeout(2000);
        await waitFor(listedOn.announce('', Math.max(lastPublished + 1, unixNow()), withdrawal), withdrawal).catch(quiet);
      }
      seed?.fill(0);
      seed = listedOn = null;
      update('closed');
    })();
    return closeTask;
  }

  schedule(startupMs);
  return { status, close };
}

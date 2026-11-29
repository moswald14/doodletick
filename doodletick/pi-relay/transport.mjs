// SPDX-License-Identifier: GPL-3.0-only
import { createHash, createHmac, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { getCACertificates } from 'node:tls';
import iroh from '@number0/iroh/index.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import WebSocket from 'ws';

const { Endpoint, RelayMode } = iroh;
const SERVICES = ['wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.damus.io'];
const normalizeRelay = url => typeof url === 'string' ? url.replace('./', '/') : null;
const officialRelays = new Set(RelayMode.defaultMode().relayMap().urls().map(normalizeRelay));
const sha256 = value => createHash('sha256').update(JSON.stringify(value)).digest();
const keyPrefix = Buffer.from('302e020100300506032b657004220420', 'hex');
let trust;

// Keep the v1 signed record byte-compatible with Doodleverse Coin Node 0.4.
export function createAnnouncement(genesis, seed, relay, at) {
  const signingKey = createPrivateKey({ key: Buffer.concat([keyPrefix, seed]), format: 'der', type: 'pkcs8' });
  const key = createPublicKey(signingKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const authorKey = createHmac('sha256', seed).update('Doodleverse Keeper bulletin signing v1').digest();
  const pubkey = Buffer.from(schnorr.getPublicKey(authorKey)).toString('hex');
  const proofHash = sha256(['Doodleverse Keeper routes v1', genesis, key, relay, pubkey, at]);
  const proof = sign(null, proofHash, signingKey).toString('hex');
  const tags = [['d', 'doodleverse-keeper-v1-' + genesis], ['expiration', String(at + 900)]];
  const content = JSON.stringify({ key, relay, proof });
  const kind = 38374;
  const id = sha256([0, pubkey, at, kind, tags, content]);
  return { kind, pubkey, created_at: at, tags, content, id: id.toString('hex'), sig: Buffer.from(schnorr.sign(id, authorKey)).toString('hex') };
}

function publish(url, event, signal) {
  if (signal.aborted) return Promise.resolve(false);
  trust ||= [...getCACertificates('bundled'), ...getCACertificates('system')];
  const socket = new WebSocket(url, { ca: trust, maxPayload: 32_768, perMessageDeflate: false, handshakeTimeout: 8000 });
  return new Promise(resolve => {
    const limit = setTimeout(cancel, 12_000);
    let done = false;
    function complete(success) {
      if (done) return;
      done = true;
      clearTimeout(limit);
      signal.removeEventListener('abort', cancel);
      socket.terminate();
      resolve(success);
    }
    function cancel() { complete(false); }
    signal.addEventListener('abort', cancel, { once: true });
    socket.on('error', cancel);
    socket.once('close', cancel);
    socket.once('open', () => socket.send(JSON.stringify(['EVENT', event]), error => { if (error) cancel(); }));
    socket.on('message', (raw, binary) => {
      if (binary || done) return;
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (Array.isArray(message) && message[0] === 'OK' && message[1] === event.id) complete(message[2] === true);
    });
  });
}

export const blockProtocol = genesis => Array.from(Buffer.from('doodleverse/blocks/1/' + genesis));

export function bindBlockEndpoint(genesis, seed, relayMode = RelayMode.defaultMode()) {
  const builder = Endpoint.builder();
  builder.applyMinimal();
  builder.bindAddr('127.0.0.1:0');
  builder.bindAddr('[::1]:0');
  builder.relayMode(relayMode);
  builder.alpns([blockProtocol(genesis)]);
  builder.secretKey(Array.from(seed));
  return builder.bind();
}

export async function openRelayTransport({ chain, seed }) {
  const endpoint = await bindBlockEndpoint(chain.hash, seed);
  return {
    endpoint,
    relayUrl() {
      const url = normalizeRelay(endpoint.addr().relayUrl());
      return officialRelays.has(url) ? url : null;
    },
    async announce(relay, at, signal) {
      if (relay !== '' && !officialRelays.has(relay)) throw Error('Unsupported Doodleverse relay.');
      const event = createAnnouncement(chain.hash, seed, relay, at);
      const result = await Promise.allSettled(SERVICES.map(url => publish(url, event, signal)));
      return result.filter(entry => entry.status === 'fulfilled' && entry.value).length;
    },
  };
}

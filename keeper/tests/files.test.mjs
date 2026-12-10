import { rtcDescription } from './rtc-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { newIdentity, sign, hash, b64, random } from '../public/core.mjs';
import { LICENSES, createManifest, verifyManifest, verifyFile, adaptationLicenses, canUse, attributionText, safeName, MAX_FILE } from '../public/licenses.mjs';
import { zip, unzip, crc32 } from '../public/archive.mjs';
import { parsePeerCode, PeerLink } from '../public/peers.mjs';
const a = await newIdentity('creator_one'), b = await newIdentity('creator_two');
const data = new TextEncoder().encode('A little universe. 🌱\nAttribution stays with this file.');
const file = { name: 'universe.txt', type: 'text/plain' };
const credits = { title: 'Little universe', creator: 'Creator One & collaborators', source: 'https://example.com/universe', notices: 'Copyright 2026 Creator One. Supplied disclaimer: no warranties.', changes: '' };
const originals = Object.fromEntries(await Promise.all(Object.keys(LICENSES).map(async id => [id, await createManifest(a, data, file, credits, id)])));
test('all six CC 4.0 licenses and CC0 bind bytes, license and attribution to a signature', async () => {
  for (const manifest of Object.values(originals)) { assert.equal(await verifyManifest(manifest), true); assert.equal(await verifyFile(manifest, data), true); assert(attributionText(manifest).includes(credits.notices)); }
});
test('modified bytes, credit, source, notices, or license fail integrity checks', async () => {
  assert.equal(await verifyFile(originals['CC-BY-4.0'], new TextEncoder().encode('stolen edit')), false);
  for (const field of ['creator', 'source', 'notices', 'title']) { const bad = structuredClone(originals['CC-BY-4.0']); bad.record.credits[field] += ' changed'; assert.equal(await verifyManifest(bad), false); }
  const bad = structuredClone(originals['CC-BY-4.0']); bad.record.license = 'CC0-1.0'; bad.record.licenseUrl = LICENSES['CC0-1.0'].url; assert.equal(await verifyManifest(bad), false);
});
test('NonCommercial blocks declared commercial use and rejects unknown purposes', () => {
  for (const [id, manifest] of Object.entries(originals)) { assert.equal(canUse(manifest, 'commercial'), !LICENSES[id].nc); assert.equal(canUse(manifest, 'noncommercial'), true); assert.equal(canUse(manifest, 'anything'), false); }
});
test('NoDerivatives original copies verify but adaptation creation is blocked', async () => {
  for (const id of ['CC-BY-ND-4.0', 'CC-BY-NC-ND-4.0']) {
    assert.equal(await verifyFile(originals[id], data), true); assert.deepEqual(adaptationLicenses(originals[id]), []);
    await assert.rejects(createManifest(b, data, file, { ...credits, changes: 'New ending' }, id, originals[id]), /adaptation/);
  }
});
test('ShareAlike preserves its license and signed upstream credit; changes required', async () => {
  const source = originals['CC-BY-SA-4.0'];
  await assert.rejects(createManifest(b, data, file, credits, 'CC-BY-SA-4.0', source), /Describe/);
  await assert.rejects(createManifest(b, data, file, { ...credits, changes: 'Revised' }, 'CC-BY-4.0', source), /adaptation/);
  const adapted = await createManifest(b, data, file, { ...credits, creator: 'Creator Two', changes: 'A different ending.' }, 'CC-BY-SA-4.0', source);
  assert.equal(await verifyManifest(adapted), true); assert.equal(adapted.record.parent.id, source.id);
  const text = attributionText(adapted); assert(text.includes('Creator Two')); assert(text.includes('Creator One & collaborators')); assert(text.includes('A different ending.')); assert(text.includes(credits.source));
  const forged = structuredClone(adapted); forged.record.license = 'CC-BY-4.0'; forged.record.licenseUrl = LICENSES['CC-BY-4.0'].url; forged.signature = await sign(forged.record, b.privateKey); forged.id = await hash({ record: forged.record, signature: forged.signature });
  assert.equal(await verifyManifest(forged), false, 'a valid adapter signature cannot bypass the inherited license rule');
});
test('NC inheritance, CC0 notice, invalid schemes and oversized files are handled', async () => {
  assert(adaptationLicenses(originals['CC-BY-NC-4.0']).every(id => LICENSES[id].nc));
  assert.match(attributionText(originals['CC0-1.0']), /does not require attribution/);
  await assert.rejects(createManifest(a, data, file, { ...credits, source: 'javascript:alert(1)' }, 'CC-BY-4.0'));
  const bad = structuredClone(originals['CC-BY-4.0']); bad.record.file.size = MAX_FILE + 1; assert.equal(await verifyManifest(bad), false);
  const proto = structuredClone(originals['CC-BY-4.0']); proto.record.license = 'constructor'; delete proto.record.licenseUrl; proto.signature = await sign(proto.record, a.privateKey); proto.id = await hash({ record: proto.record, signature: proto.signature }); assert.equal(await verifyManifest(proto), false);
});
test('licensed ZIP preserves exact bytes and credits, catches damage and unsafe paths', async () => {
  const manifest = originals['CC-BY-4.0'];
  const bundle = await zip([['files/universe.txt', data], ['ATTRIBUTION.txt', attributionText(manifest)], ['doodletick.json', JSON.stringify(manifest)]]).arrayBuffer();
  const parts = unzip(bundle); assert.deepEqual(parts.get('files/universe.txt'), data); assert.equal(parts.size, 3);
  const parsed = JSON.parse(new TextDecoder().decode(parts.get('doodletick.json'))); assert.equal(await verifyFile(parsed, parts.get('files/universe.txt')), true);
  const changed = new Uint8Array(bundle.slice(0)); changed[60] ^= 1; assert.throws(() => unzip(changed.buffer));
  assert.throws(() => zip([['../secret.txt', 'bad']])); assert.throws(() => zip([['same', '1'], ['same', '2']]));
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926); assert(!safeName('../../file.exe').includes('/'));
});
test('pairing codes require a valid signature, type, expiry, and a private DTLS fingerprint', async () => {
  const record = { format: 'doodletick-peer-v3', type: 'offer', session: b64(random(16)), replyTo: null, expires: Date.now() + 3600000, username: a.username, publicKey: a.publicKey, transport: rtcDescription('doodletick-files-v1') };
  const packet = { record, signature: await sign(record, a.privateKey) };
  assert.deepEqual(await parsePeerCode(JSON.stringify(packet), 'offer'), packet);
  await assert.rejects(parsePeerCode(JSON.stringify(packet), 'answer'));
  const changed = structuredClone(packet); changed.record.transport.sdp += 'a=changed:value\r\n'; await assert.rejects(parsePeerCode(JSON.stringify(changed), 'offer'));
  for (const update of [{ expires: Date.now() - 1 }, { transport: { ...record.transport, iceComplete: false } }]) { const r = { ...record, ...update }; await assert.rejects(parsePeerCode(JSON.stringify({ record: r, signature: await sign(r, a.privateKey) }), 'offer')); }
});

const fileChunk = 16 * 1024;
function transferLink(t, store = {}) {
  let peer;
  const savedRtc = globalThis.RTCPeerConnection;
  const sent = [], stored = [], errors = [];
  try {
    globalThis.RTCPeerConnection = class extends EventTarget { close() {} };
    peer = new PeerLink({
      identity: b,
      store: { list: async () => [], put: async (...entry) => stored.push(entry), ...store },
      onError: message => errors.push(message)
    });
  } finally {
    if (savedRtc === undefined) delete globalThis.RTCPeerConnection;
    else globalThis.RTCPeerConnection = savedRtc;
  }
  peer.auth = { verified: true, begin() {}, receive: () => false, close() {} };
  const channel = {
    label: 'doodletick-files-v1', readyState: 'open', bufferedAmount: 0,
    send: raw => sent.push(typeof raw === 'string' ? JSON.parse(raw) : raw),
    close() { this.readyState = 'closed'; this.onclose(); }
  };
  peer.attach(channel);
  t.after(() => peer.close());
  async function deliver(message) {
    channel.onmessage({ data: message instanceof ArrayBuffer ? message : JSON.stringify(message) });
    await peer.queue;
  }
  return { peer, deliver, sent, stored, errors };
}

async function startIncoming(fixture, manifest) {
  const { peer, deliver } = fixture;
  await deliver({ type: 'catalog-file', manifest });
  peer.request(manifest.id, 'noncommercial', true);
  const { request } = peer.waiting;
  await deliver({ type: 'file-start', request, manifest });
  return request;
}

test('received files use one manifest-sized buffer from empty to the supported limit', async t => {
  const fixture = transferLink(t);
  const { peer, deliver, sent, stored, errors } = fixture;
  for (const size of [0, 1, fileChunk, fileChunk + 17, MAX_FILE]) {
    const bytes = new Uint8Array(size);
    if (size) { bytes[0] = 97; bytes[size - 1] = 42; }
    const manifest = await createManifest(a, bytes, file, credits, 'CC-BY-4.0');
    const request = await startIncoming(fixture, manifest);
    const allocation = peer.incoming.data;
    assert.equal(allocation.byteLength, size);
    for (let offset = 0; offset < size; offset += fileChunk) {
      await deliver(bytes.slice(offset, offset + fileChunk).buffer);
      assert.equal(peer.incoming.data, allocation);
    }
    await deliver({ type: 'file-end', request });
    assert.deepEqual(stored.at(-1), [manifest, bytes, true]);
    assert(sent.some(reply => reply.type === 'stored' && reply.id === manifest.id && reply.request === request));
    assert.equal(peer.incoming, null);
    assert.equal(peer.waiting, null);
  }
  assert.deepEqual(errors, []);
});

test('a malformed fragment or incomplete file clears the receive buffer without storage', async t => {
  const manifest = originals['CC-BY-4.0'];
  for (const bad of ['empty chunk', 'short chunk', 'end before data']) {
    const fixture = transferLink(t);
    const request = await startIncoming(fixture, manifest);
    const frame = bad === 'end before data' ? { type: 'file-end', request } : new ArrayBuffer(bad === 'empty chunk' ? 0 : 1);
    await fixture.deliver(frame);
    assert.equal(fixture.peer.closed, true, bad);
    assert.equal(fixture.peer.incoming, null, bad);
    assert.equal(fixture.peer.waiting, null, bad);
    assert.equal(fixture.peer.jobs, 0, bad);
    assert.equal(fixture.stored.length, 0, bad);
    assert.equal(fixture.errors.length, 1, bad);
  }
});

test('receipts require a completed outbound send and clear when acknowledged or closed', async t => {
  const manifest = originals['CC-BY-4.0'];
  let releaseFile;
  const entry = new Promise(resolve => { releaseFile = () => resolve({ manifest, data, shared: true }); });
  const { peer, deliver } = transferLink(t, { get: () => entry });
  const request = b64(random(16));
  const receipt = { type: 'stored', id: manifest.id, request };
  await deliver(receipt);
  assert.equal(peer.copies.size, 0);
  assert.equal(peer.pendingCopy, null);
  const send = peer.sendFile({ id: manifest.id, request, purpose: 'noncommercial' });
  await deliver(receipt);
  assert.equal(peer.copies.size, 0);
  releaseFile();
  await send;
  await deliver({ ...receipt, request: b64(random(16)) });
  assert.equal(peer.copies.size, 0);
  assert.deepEqual(peer.pendingCopy, { id: manifest.id, request });
  await deliver(receipt);
  assert.deepEqual([...peer.copies], [manifest.id]);
  assert.equal(peer.pendingCopy, null);
  await deliver(receipt);
  assert.equal(peer.copies.size, 1);
  await peer.sendFile({ id: manifest.id, request: b64(random(16)), purpose: 'noncommercial' });
  assert(peer.pendingCopy);
  peer.close();
  assert.equal(peer.pendingCopy, null);
  assert.equal(peer.copies.size, 0);
});

test('legacy receipts add only recently sent files and stay within the connection limit', async t => {
  const empty = new Uint8Array();
  let manifest;
  const { peer, deliver } = transferLink(t, { get: async () => ({ manifest, data: empty, shared: true }) });
  const receipts = [];
  for (let i = 0; i < 101; i++) {
    manifest = await createManifest(a, empty, file, { ...credits, title: 'Fixture file ' + i }, 'CC-BY-4.0');
    const id = manifest.id, request = b64(random(16));
    await peer.sendFile({ id, request, purpose: 'noncommercial' });
    await deliver({ type: 'stored', id });
    assert.equal(peer.pendingCopy, null);
    receipts.push(id);
  }
  assert.deepEqual([...peer.copies], receipts.slice(1));
  await deliver({ type: 'stored', id: receipts[0] });
  assert.deepEqual([...peer.copies], receipts.slice(1));
});

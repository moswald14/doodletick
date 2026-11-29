// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { waitFor } from './deadline.mjs';

const HEADER_SIZE = 24;
const BLOCK_MAX = 4_000_000;
const PUBLIC_MSG_MAX = 5_000;
const QUIC_CHUNK = 32_768;
const MIN_PROTOCOL = 70_003;
const VERSION_MAX = 1_024;
const SESSION_MS = 4 * 60_000;
const IDLE_MS = 60_000;
const HELLO_MS = 20_000;
const MAX_REQUESTS = 320;
const MAX_BLOCK_REQUESTS = 128;
const blockTypes = new Set([2, 0x40000002]);
const frameError = () => Error('Invalid Doodleverse peer message.');

const hash = bytes => createHash('sha256').update(bytes).digest();
const checksum = bytes => hash(hash(bytes)).subarray(0, 4);

function message(magic, command, payload) {
  const header = Buffer.alloc(HEADER_SIZE);
  magic.copy(header);
  header.write(command, 4, 12, 'ascii');
  header.writeUInt32LE(payload.length, 16);
  checksum(payload).copy(header, 20);
  return { command, header, payload };
}

async function readMessage(read, magic, max) {
  const header = await read(HEADER_SIZE);
  if (!header.subarray(0, 4).equals(magic)) throw frameError();
  const length = header.readUInt32LE(16);
  const command = header.toString('latin1', 4, 16).replace(/\0+$/, '');
  if (length > max || !/^[a-z0-9]+$/.test(command)) throw frameError();
  const payload = length ? await read(length) : Buffer.alloc(0);
  if (!checksum(payload).equals(header.subarray(20))) throw frameError();
  return { command, header, payload };
}

function redactVersion(magic, frame) {
  const { payload } = frame;
  if (frame.command !== 'version' || payload.length < 85 || payload.length > VERSION_MAX
    || payload.readInt32LE(0) < MIN_PROTOCOL) throw frameError();
  // The version message contains two P2P addresses. The public relay needs
  // neither of them, and removing them does not alter protocol capabilities.
  payload.fill(0, 28, 46);
  payload.fill(0, 54, 72);
  return message(magic, 'version', payload);
}

function readFromSocket(socket) {
  const input = socket[Symbol.asyncIterator]();
  let left = Buffer.alloc(0);
  return async size => {
    const bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      if (!left.length) {
        const { done, value } = await input.next();
        if (done) throw Error('Doodleverse Core closed the peer stream.');
        left = value;
      }
      const take = left.copy(bytes, offset, 0, size - offset);
      left = left.subarray(take);
      offset += take;
    }
    return bytes;
  };
}

function publicInventory(magic, frame) {
  const { payload } = frame;
  const marker = payload[0];
  const offset = marker === 253 ? 3 : 1;
  if (payload.length < offset || marker > 253) throw frameError();
  const count = offset === 1 ? marker : payload.readUInt16LE(1);
  if (payload.length !== offset + count * 36) throw frameError();
  const items = [];
  for (let at = offset; at < payload.length; at += 36) {
    if (blockTypes.has(payload.readUInt32LE(at))) items.push(payload.subarray(at, at + 36));
  }
  if (!items.length) return null;
  if (items.length === count) return frame;
  const prefix = items.length < 253 ? Buffer.from([items.length]) : Buffer.from([253, items.length & 255, items.length >>> 8]);
  return message(magic, frame.command, Buffer.concat([prefix, ...items]));
}

function getDataCount(payload) {
  const count = payload[0];
  if (!count || count > 64 || payload.length !== 1 + count * 36) throw frameError();
  for (let i = 0; i < count; i++) {
    if (!blockTypes.has(payload.readUInt32LE(1 + i * 36))) throw frameError();
  }
  return count;
}

function validLocator(payload) {
  // Standard compact-size count, 101 locator hashes at most, plus stop hash.
  const count = payload[4];
  return count >= 0 && count <= 101 && payload.length === 5 + count * 32 + 32;
}

export async function serveBlockStream({ stream, magic, port, signal }) {
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(SESSION_MS)]);
  const readPublic = async size => Buffer.from(await stream.recv.readExact(size));
  let socket;

  const readOnlyRequests = async () => {
    let verack = false, lists = 0, blocks = 0;
    for (let i = 0; i < MAX_REQUESTS; i++) {
      const frame = await readMessage(readPublic, magic, PUBLIC_MSG_MAX);
      const { command, payload } = frame;
      if (command === 'verack') {
        if (verack || payload.length) throw frameError();
        verack = true;
      } else if (command === 'getblocks' || command === 'getheaders') {
        if (!verack || !validLocator(payload) || ++lists > 8) throw frameError();
      } else if (command === 'getdata') {
        blocks += getDataCount(payload);
        if (!verack || blocks > MAX_BLOCK_REQUESTS) throw frameError();
      } else if (command === 'ping' || command === 'pong') {
        if (payload.length !== 8) throw frameError();
      } else {
        continue;
      }
      await writeCore(frame);
    }
  };

  const sendBlocks = async () => {
    const read = readFromSocket(socket);
    for (;;) {
      let frame = await readMessage(read, magic, BLOCK_MAX);
      switch (frame.command) {
        case 'version':
          frame = redactVersion(magic, frame);
          break;
        case 'inv':
        case 'notfound':
          frame = publicInventory(magic, frame);
          if (!frame) continue;
          break;
        case 'block':
        case 'headers':
        case 'verack':
        case 'ping':
        case 'pong':
          break;
        default:
          continue;
      }
      await stream.send.writeAll(Array.from(frame.header));
      for (let offset = 0; offset < frame.payload.length; offset += QUIC_CHUNK) {
        await stream.send.writeAll(Array.from(frame.payload.subarray(offset, offset + QUIC_CHUNK)));
      }
    }
  };

  async function writeCore({ header, payload }) {
    await new Promise((resolve, reject) => {
      socket.write(Buffer.concat([header, payload]), error => error ? reject(error) : resolve());
    });
  }

  const exchange = async () => {
    lifetime.throwIfAborted();
    const handshake = AbortSignal.any([lifetime, AbortSignal.timeout(HELLO_MS)]);
    const hello = await waitFor(readMessage(readPublic, magic, VERSION_MAX), handshake);
    const version = redactVersion(magic, hello);
    handshake.throwIfAborted();
    socket = createConnection({ host: '127.0.0.1', port, signal: lifetime });
    socket.on('error', () => {});
    socket.setNoDelay(true);
    socket.setTimeout(IDLE_MS, () => socket.destroy());
    await waitFor(once(socket, 'connect'), handshake);
    await writeCore(version);
    await Promise.race([readOnlyRequests(), sendBlocks()]);
  };
  try { await waitFor(exchange(), lifetime); }
  finally { socket?.destroy(); }
}

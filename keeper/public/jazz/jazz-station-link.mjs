// SPDX-License-Identifier: GPL-3.0-only
import { decodeJazzNumber, encodeJazzNumber, jazzSettingsCodeLength,
  makeJazzSettingsLink, readJazzSettingsLink } from './jazz-share.mjs?v=11';
import { validateJazzProgression } from './jazz-name-contract.mjs?v=4';

const compactPrefix = 'S2';
const checksumSize = 8;
const legacyDigestLength = 32;
const maxFavorites = 32;
const compressedMarker = 0x80;
const maxSettingsBytes = 12;
const maxStationBytes = 1 + maxSettingsBytes + 4 + 1 + maxFavorites * (3 + 8) + 48 * 3;
// These indexes are part of the station link format.
const styles = ['swing', 'blues', 'bossa', 'bebop', 'cool', 'modal', 'latin', 'funk',
  'polka', 'waltz', 'secondline', 'manouche'];
const qualities = ['maj9', 'm9', '13', '7', '7♭9', 'ø7', '6/9', 'm6', '9'];
const invalid = () => new Error('Invalid Jazz station link.');
export const stationCode = /^(?:S1[0-9a-f]{32}|S2)[0-9A-Za-z]{1,720}$/;

export function normalizeStationName(value) {
  if (typeof value !== 'string') throw new Error('Enter a station name.');
  const name = value.trim().normalize('NFC');
  if (name.length > 48 || /\p{Cc}/u.test(name)) throw new Error('Use a station name of up to 48 characters.');
  return name;
}

function bytesToNumber(bytes, number = 0n) {
  for (const byte of bytes) number = (number << 8n) | BigInt(byte);
  return number;
}

function numberToBytes(number, sentinel = 0n) {
  const bytes = [];
  do {
    bytes.push(Number(number & 255n));
    number >>= 8n;
  } while (number > sentinel);
  if (number !== sentinel) throw invalid();
  return bytes.reverse();
}

function encode(bytes) {
  // Keep leading zero bytes in a single alphanumeric code.
  return encodeJazzNumber(bytesToNumber(bytes, 1n));
}

async function digest(bytes, length) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)));
  return Array.from(hash.subarray(0, length));
}

async function transformBytes(bytes, transform) {
  const result = [];
  const stream = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(transform);
  for await (const chunk of stream) {
    if (result.length + chunk.byteLength > maxStationBytes) throw invalid();
    result.push(...chunk);
  }
  return result;
}

export async function makeJazzStationLink(address, settings, seed, favorites, name = '') {
  if (!Number.isInteger(seed) || seed < 1 || seed > 0xffffffff) throw invalid();
  const url = new URL(makeJazzSettingsLink(address, settings, 'band'));
  const settingsCode = url.search.slice(1);
  const packed = numberToBytes(decodeJazzNumber(settingsCode.slice(2)));
  if (packed.length > maxSettingsBytes) throw invalid();
  // J9 occupies 0x81..0x8c: the nonempty packed value cannot collide with
  // the reserved 0x80 prefix used for compressed station payloads.
  const header = (Number(settingsCode[1]) - 1) * 16 + packed.length;
  const progressions = favorites.slice(0, maxFavorites);
  const bytes = [header, ...packed, seed >>> 24, seed >>> 16 & 255, seed >>> 8 & 255, seed & 255, progressions.length];
  for (const { style, tonic, chords, weight = 1 } of progressions) {
    const genre = styles.indexOf(style);
    if (genre < 0 || !Number.isInteger(tonic) || tonic < 0 || tonic > 11 ||
        !Number.isInteger(weight) || weight < 1 || weight > 100) throw invalid();
    const progression = validateJazzProgression(chords);
    bytes.push(genre * 16 + tonic, weight, progression.length);
    for (const { root, quality } of progression) bytes.push(root * 16 + qualities.indexOf(quality));
  }
  bytes.push(...new TextEncoder().encode(normalizeStationName(name)));
  let payload = bytes;
  if (bytes.length >= 56 && typeof CompressionStream === 'function') try {
    const compressed = await transformBytes(bytes, new CompressionStream('deflate'));
    if (compressed.length + 1 < bytes.length) payload = [compressedMarker, ...compressed];
  } catch { /* The uncompressed code carries the same station. */ }
  url.search = compactPrefix + encode([...(await digest(payload, checksumSize)), ...payload]);
  return url.href;
}

export async function readJazzStationLink(address) {
  const url = new URL(address);
  const code = [...url.searchParams.keys()].find(key => /^S[12]/.test(key));
  if (!code) return null;
  if (!stationCode.test(code)) throw invalid();
  const compact = code.startsWith(compactPrefix);
  const payload = code.slice(compact ? 2 : 2 + legacyDigestLength);
  const decoded = numberToBytes(decodeJazzNumber(payload), 1n);
  if (encode(decoded) !== payload) throw invalid();
  let bytes = compact ? decoded.slice(checksumSize) : decoded;
  if (compact) {
    const checksum = await digest(bytes, checksumSize);
    if (checksum.some((byte, index) => byte !== decoded[index])) throw invalid();
    if (bytes[0] === compressedMarker) bytes = await transformBytes(bytes.slice(1), new DecompressionStream('deflate'));
  } else {
    const checksum = (await digest(bytes, legacyDigestLength / 2)).map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (checksum !== code.slice(2, 2 + legacyDigestLength)) throw invalid();
  }
  let offset = 0;
  const next = () => {
    if (offset >= bytes.length) throw invalid();
    return bytes[offset++];
  };
  const header = next();
  if (compact) {
    const format = (header >> 4) + 1, size = header & 15;
    if (format > 9 || size < 1 || size > maxSettingsBytes) throw invalid();
    url.search = 'J' + format + encodeJazzNumber(bytesToNumber(Array.from({ length: size }, next)));
  } else {
    if (header < 3 || header > jazzSettingsCodeLength) throw invalid();
    url.search = String.fromCharCode(...Array.from({ length: header }, next));
  }
  const settings = readJazzSettingsLink(url);
  const seed = (next() << 24 | next() << 16 | next() << 8 | next()) >>> 0, count = next();
  if (!settings || settings.drumSource !== 'band' || !seed || count > maxFavorites) throw invalid();
  const progressions = [];
  for (let i = 0; i < count; i++) {
    const header = next(), style = styles[header >> 4], tonic = header & 15;
    const weight = next(), length = next();
    if (!style || tonic > 11 || weight < 1 || weight > 100 || length < 1 || length > 8) throw invalid();
    const chords = Array.from({ length }, () => {
      const chord = next();
      return { root: chord >> 4, quality: qualities[chord & 15] };
    });
    progressions.push({ style, tonic, weight, chords: validateJazzProgression(chords) });
  }
  let name = '';
  if (offset < bytes.length) {
    if (!compact) {
      const titleLength = next();
      if (!titleLength || titleLength !== bytes.length - offset) throw invalid();
    }
    const title = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes.slice(offset)));
    name = normalizeStationName(title);
    if (!name || name !== title) throw invalid();
  }
  return { settings, seed, progressions, name };
}

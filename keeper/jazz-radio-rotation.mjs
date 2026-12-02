// SPDX-License-Identifier: GPL-3.0-only
import { readJazzStationLink, stationCode } from './public/jazz/jazz-station-link.mjs';
import { JAZZ_MOODS, jazzMoodStationFits } from './public/jazz/jazz-settings.mjs';

export const JAZZ_RADIO_MAX_STATIONS = 20;
// S1 has a two-character prefix, 32 checksum characters and up to 720 payload
// characters. The vendored expression imposes S2's smaller limit separately.
export const JAZZ_RADIO_STATION_CODE_MAX_LENGTH = 754;
const stationAddress = 'https://doodle-jazz.invalid/';
const invalid = message => Object.assign(new Error(message), { status: 400 });

function validCode(code) {
  return typeof code === 'string' && code.length <= JAZZ_RADIO_STATION_CODE_MAX_LENGTH
    && !/[^0-9A-Za-z]/.test(code) && stationCode.test(code);
}

function snapshotCodes(codes) {
  if (!Array.isArray(codes) || codes.length > JAZZ_RADIO_MAX_STATIONS) {
    throw invalid('Choose up to 20 different valid saved Jazz station codes.');
  }
  const copy = Array.from(codes);
  if (copy.some(code => !validCode(code)) || new Set(copy).size !== copy.length) {
    throw invalid('Choose up to 20 different valid saved Jazz station codes.');
  }
  return copy;
}

/** Decode raw saved codes once when configuring or reopening the server radio.
 * URLs are never accepted or fetched. The vendored reader checks canonical
 * encoding, checksums and bounded decompression using this fixed inert address.
 * Decode sequentially so at most one decompression stream is active at a time.
 */
export async function decodeJazzRadioStations(codes) {
  const saved = snapshotCodes(codes);
  const stations = [];
  for (const code of saved) {
    try {
      const station = await readJazzStationLink(stationAddress + '?' + code);
      if (!station) throw invalid('Invalid Jazz station.');
      stations.push({ code, station });
    } catch {
      throw invalid('A saved Jazz station code could not be opened.');
    }
  }
  return stations;
}

/** Choose without changing the supplied stations or creating random music.
 * `stations` is the decoded list above; `cursor` is its last selected index.
 * Persist returned cursor/nextIsStation only when committing the choice.
 * A shortened list clamps a stale cursor to its final remaining index.
 */
export function chooseJazzRadioRotation({ stations = [], source = 'random', cursor = -1,
  nextIsStation = true, currentCode = '', mood = 'balanced' } = {}) {
  if (!Array.isArray(stations) || stations.length > JAZZ_RADIO_MAX_STATIONS) {
    throw invalid('Choose valid Jazz station rotation settings.');
  }
  stations = Array.from(stations);
  if (stations.some(entry => !entry || typeof entry !== 'object' || !validCode(entry.code)
      || !entry.station || typeof entry.station !== 'object' || !entry.station.settings
      || typeof entry.station.settings !== 'object' || Array.isArray(entry.station.settings))
    || new Set(stations.map(entry => entry.code)).size !== stations.length
    || !['random', 'stations', 'mixed'].includes(source)
    || !Number.isInteger(cursor) || cursor < -1 || cursor >= JAZZ_RADIO_MAX_STATIONS
    || typeof nextIsStation !== 'boolean' || (currentCode !== '' && !validCode(currentCode))
    || typeof mood !== 'string' || !Object.hasOwn(JAZZ_MOODS, mood)) {
    throw invalid('Choose valid Jazz station rotation settings.');
  }
  cursor = Math.min(cursor, stations.length - 1);
  const random = () => ({ kind: 'random', cursor, nextIsStation: true });
  if (source === 'random' || source === 'mixed' && !nextIsStation) return random();

  for (let offset = 1; offset <= stations.length; offset++) {
    const index = (cursor + offset) % stations.length;
    const entry = stations[index];
    if (entry.code !== currentCode && jazzMoodStationFits(entry.station.settings, mood)) {
      return { kind: 'station', cursor: index, nextIsStation: false, code: entry.code, station: entry.station };
    }
  }
  if (source === 'mixed') return random();
  return { kind: 'wait', cursor, nextIsStation };
}

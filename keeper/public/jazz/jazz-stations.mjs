// SPDX-License-Identifier: GPL-3.0-only
import { normalizeStationName, readJazzStationLink, stationCode } from './jazz-station-link.mjs?v=10';

const storageKey = 'doodle-jazz-stations-v1';
const lastStationKey = 'doodle-jazz-active-station';

function stationURL(code) {
  const url = new URL(location.pathname, location.href);
  url.search = code;
  return url.href;
}

function readStations() {
  try {
    const stations = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(stations)) return stations.filter(entry => typeof entry?.name === 'string' &&
      entry.name.length > 0 && entry.name.length <= 48 && typeof entry.code === 'string' && stationCode.test(entry.code));
  } catch {}
  return [];
}

export function createJazzStations({ buildLink, openStation, onChange = () => {} }) {
  const form = document.getElementById('station-save');
  const nameField = document.getElementById('station-name');
  const save = document.getElementById('station-save-button');
  const list = document.getElementById('saved-stations');
  const choices = document.getElementById('station-choice');
  const open = document.getElementById('station-open');
  const status = document.getElementById('station-status');
  let openRequest = 0;

  function updateLink() {
    if (stationCode.test(choices.value)) open.href = stationURL(choices.value);
    else open.removeAttribute('href');
  }

  function render(selected = choices.value) {
    const stations = readStations();
    choices.replaceChildren(...stations.map(entry => new Option(entry.name, entry.code)));
    if (stations.some(entry => entry.code === selected)) choices.value = selected;
    list.hidden = !stations.length;
    updateLink();
  }

  choices.addEventListener('change', updateLink);
  open.addEventListener('click', async event => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (!stationCode.test(choices.value)) return;
    const request = ++openRequest;
    try {
      const station = await readJazzStationLink(stationURL(choices.value));
      if (request !== openRequest) return;
      openStation(station);
      status.textContent = '';
    } catch {
      if (request === openRequest) status.textContent = 'This saved station could not be opened.';
    }
  });
  window.addEventListener('storage', event => { if (event.key === storageKey) { render(); onChange(); } });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try {
      const customName = normalizeStationName(nameField.value);
      let name = customName || normalizeStationName(nameField.placeholder);
      const defaultName = name;
      const stations = readStations();
      const used = candidate => stations.some(entry => entry.name.toLowerCase() === candidate.toLowerCase());
      for (let index = 2; !customName && used(name); index++) {
        const suffix = ' (' + index + ')';
        name = defaultName.slice(0, 48 - suffix.length).trimEnd() + suffix;
      }
      const code = new URL(await buildLink(name)).search.slice(1);
      const latest = readStations();
      if (latest.some(entry => entry.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('That name is already in use. Choose another name.');
      }
      localStorage.setItem(storageKey, JSON.stringify([...latest, { name, code }]));
      render(code);
      onChange();
      status.textContent = 'Saved “' + name + '” in this browser.';
      form.reset();
    } catch (error) {
      status.textContent = error.message || 'The station could not be saved in this browser.';
    } finally { save.disabled = false; }
  });
  render();
  return {
    rotationCodes: () => readStations().slice(-20).map(entry => entry.code),
    hasAlternate: name => readStations().some(entry => entry.name !== name),
    remember(name) {
      const code = readStations().find(entry => entry.name === name)?.code;
      if (code) try { localStorage.setItem(lastStationKey, code); } catch {}
    },
    async next(currentName, { accepts = () => true, direction = 1, skipCurrent = false } = {}) {
      const stations = readStations();
      const current = stations.findIndex(entry => entry.name === currentName);
      const origin = current < 0 && direction < 0 ? 0 : current;
      for (let i = 1; i <= stations.length; i++) {
        const index = (origin + i * direction + stations.length) % stations.length;
        if (skipCurrent && index === current) continue;
        const entry = stations[index];
        try {
          const station = await readJazzStationLink(stationURL(entry.code));
          if (station && accepts(station)) return station;
        } catch { /* Skip a damaged saved link. */ }
      }
      return null;
    }
  };
}

export async function loadLastJazzStation() {
  try {
    const code = localStorage.getItem(lastStationKey);
    if (readStations().some(entry => entry.code === code)) return await readJazzStationLink(stationURL(code));
  } catch {}
  return null;
}

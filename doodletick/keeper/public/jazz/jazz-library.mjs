// SPDX-License-Identifier: GPL-3.0-only
import { DJ_NOTES, djValidateFavoriteProgressions } from './jazz-core.mjs?v=19';
import { validateJazzProgression, validateJazzResult } from './jazz-name-contract.mjs?v=4';

const MEMORY = 'band-memory';
const LEGACY_MEMORY = 'jazz-liked-progressions';
const $ = id => document.getElementById(id);

function openLibrary() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('doodle-jazz-passages', 2);
    request.onupgradeneeded = event => {
      if (event.oldVersion === 0) request.result.createObjectStore('passages', { keyPath: 'id' });
      request.result.createObjectStore(MEMORY).add(readLegacyProgressions(), 'progressions');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close your other Doodle Jazz tabs and try again.'));
  });
}

async function useLibrary(mode, perform, stores = ['passages']) {
  const database = await openLibrary();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, mode);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(failure || transaction.error);
      let result, failure;
      perform(transaction.objectStore(stores[0]), value => { result = value; }, error => {
        failure = error;
        transaction.abort();
      }, transaction);
    });
  } finally {
    database.close();
  }
}

export function readLegacyProgressions() {
  try { return djValidateFavoriteProgressions(JSON.parse(localStorage.getItem(LEGACY_MEMORY)) ?? []); }
  catch { return []; }
}

export function loadLearnedProgressions() {
  return useLibrary('readonly', (memory, done) => {
    const request = memory.get('progressions');
    request.onsuccess = () => done(request.result || []);
  }, [MEMORY]);
}

function updateProgressions(memory, candidate, done, receiptId) {
  const request = memory.get('progressions');
  request.onsuccess = () => {
    const entries = request.result || [];
    if (!candidate) { done(entries); return; }
    const store = () => {
      const key = entry => JSON.stringify([entry.style, entry.tonic, entry.chords]);
      const previous = entries.find(entry => key(entry) === key(candidate));
      if (previous?.part && !candidate.part) candidate.part = previous.part;
      if (previous?.grooveId && !candidate.grooveId) candidate.grooveId = previous.grooveId;
      candidate.weight = Math.min(100, (previous?.weight || 0) + 1);
      const next = [candidate, ...entries.filter(entry => entry !== previous)].slice(0, 32);
      memory.put(next, 'progressions');
      if (receiptId) memory.add(true, 'named:' + receiptId);
      done(next);
    };
    if (!receiptId) { store(); return; }
    const seen = memory.get('named:' + receiptId);
    seen.onsuccess = () => seen.result ? done(entries) : store();
  };
}

export function rememberNamedProgression(receiptId, context, result) {
  if (!/^[a-f0-9]{32}$/.test(receiptId) || context.beatOnly) return loadLearnedProgressions();
  const tonic = context.tonic ?? DJ_NOTES.indexOf(context.key.split(' ')[0]);
  const chords = context.progression || context.chords.map(({ text }) => {
    const root = /^[A-G](?:♭)?/.exec(text)?.[0];
    return { root: DJ_NOTES.indexOf(root), quality: text.slice(root?.length || 0) };
  });
  const [candidate] = djValidateFavoriteProgressions([{
    style: context.style, tonic, chords: validateJazzProgression(chords), part: validateJazzResult(result)
  }]);
  return useLibrary('readwrite', (memory, done) => updateProgressions(memory, candidate, done, receiptId), [MEMORY]);
}

export function download(data, name) {
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function rememberLikedProgression(progression) {
  const [candidate] = djValidateFavoriteProgressions([progression]);
  return useLibrary('readwrite', (memory, done) => updateProgressions(memory, candidate, done), [MEMORY]);
}

export function showEarlierRecordings(playGroove) {
  const drawer = $('earlier-recordings'), list = $('earlier-recording-list');
  let revision = 0;
  drawer.addEventListener('toggle', async () => {
    const version = ++revision;
    list.replaceChildren();
    if (!drawer.open) return;
    try {
      const entries = await useLibrary('readonly', (store, done) => {
        const rows = [], request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || version !== revision) { done(rows); return; }
          const { id, receipt, audio } = cursor.value;
          if (audio instanceof Blob) rows.push({ id, created: receipt?.createdAt || '', name: receipt?.groove?.project?.name,
            hasDrums: Boolean(receipt?.groove) });
          cursor.continue();
        };
      });
      if (version !== revision) return;
      const read = id => useLibrary('readonly', (store, done) => {
        const request = store.get(id);
        request.onsuccess = () => done(request.result);
      });
      for (const entry of entries.sort((a, b) => b.created.localeCompare(a.created))) {
        const row = document.createElement('li');
        const date = new Date(entry.created);
        row.textContent = entry.name || (Number.isFinite(+date) ? date.toLocaleDateString() : 'Recording');
        const button = (text, action) => {
          const control = document.createElement('button');
          control.type = 'button';
          control.textContent = text;
          control.addEventListener('click', async () => {
            control.disabled = true;
            try {
              const record = await read(entry.id);
              if (!record) throw new Error('This recording could not be found.');
              await action(record);
            } catch (error) { $('earlier-recording-status').textContent = error.message; }
            finally { control.disabled = false; }
          });
          row.append(control);
        };
        button('Download audio', record => download(record.audio, 'doodle-jazz-' + entry.id + '.wav'));
        if (entry.hasDrums) {
          button('Play with band', playGroove);
          button('Download beatMAP', record => download(new Blob([JSON.stringify(record.receipt.groove.project, null, 2)],
            { type: 'application/json' }), 'doodle-jazz-' + entry.id + '.beatmap.json'));
        }
        list.append(row);
      }
      $('earlier-recording-status').textContent = list.children.length ? '' : 'No earlier recordings in this browser.';
    } catch {
      if (version === revision) $('earlier-recording-status').textContent = 'Earlier recordings could not be opened.';
    }
  });
}

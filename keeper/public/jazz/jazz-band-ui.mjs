// SPDX-License-Identifier: GPL-3.0-only
import { DJ_GENRES } from './jazz-genres.mjs?v=2';
import { djSuggestKey, jazzInstrumentGenres, JAZZ_PART_STYLE_FIELDS } from './jazz-settings.mjs?v=7';
import { JAZZ_METERS, JAZZ_PHRASE_BARS } from './jazz-radio-contract.mjs?v=7';

const notes = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const fifths = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5];
const $ = id => document.getElementById(id);

function make(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function field(id, label, options, parent) {
  const row = make('div'), caption = make('label', label), select = make('select');
  select.id = id;
  caption.htmlFor = id;
  select.append(...options.map(([value, text]) => new Option(text, value)));
  row.append(caption, select);
  parent.append(row);
  return select;
}

function toggle(id, label, parent) {
  const row = make('label', label), input = make('input');
  row.className = 'band-toggle';
  input.type = 'checkbox';
  input.id = id;
  row.prepend(input);
  parent.append(row);
  return input;
}

export function createJazzBandUI({ getSettings, getStation, changeSettings }) {
  const section = make('section');
  section.id = 'band-controls';
  section.className = 'band-controls';
  const heading = make('h3', 'Key & timing');
  heading.id = 'jazz-arrangement-label';
  section.setAttribute('aria-labelledby', heading.id);
  const wheel = make('div');
  wheel.className = 'key-wheel';
  wheel.setAttribute('aria-label', 'Circle of fifths');
  wheel.setAttribute('role', 'group');
  const buttons = fifths.map((root, index) => {
    const angle = index * Math.PI / 6;
    const button = make('button', notes[root]);
    button.type = 'button';
    button.className = 'key-wheel-note';
    button.dataset.keyRoot = String(root);
    button.style.left = (50 + 43 * Math.sin(angle)) + '%';
    button.style.top = (50 - 43 * Math.cos(angle)) + '%';
    button.setAttribute('aria-label', 'Key of ' + notes[root].replace('♭', ' flat'));
    wheel.append(button);
    return button;
  });
  const center = make('div');
  center.className = 'key-wheel-center';
  wheel.append(center);
  const meter = field('beats-per-bar', 'Beats per bar', JAZZ_METERS.map(n => [n, n + ' beats']), center);
  const phrase = field('phrase-bars', 'Phrase length',
    JAZZ_PHRASE_BARS.map(n => [n, n === 'genre' ? 'Default' : n + ' bars']), center);
  const tools = make('div');
  tools.className = 'key-wheel-tools';
  const auto = make('button', 'Auto key'), suggest = make('button', 'Suggest a key');
  auto.id = 'key-auto';
  suggest.id = 'suggest-key';
  for (const button of [auto, suggest]) button.type = 'button';
  tools.append(auto, suggest);
  const keyStatus = make('p');
  keyStatus.id = 'key-suggestion';
  keyStatus.setAttribute('role', 'status');
  const options = make('div');
  options.className = 'arrangement-toggles';
  const beatOnly = toggle('beat-only', 'Beat only', options);
  const favor = toggle('favor-likes', 'Recall liked progressions', options);
  const memory = make('p');
  memory.id = 'band-memory-status';
  section.append(heading, wheel, tools, keyStatus, options, memory);
  $('jazz-arrangement').append(section);

  const genres = ['piano-genre', 'bass-genre', 'beat-pattern'].map($);
  for (const select of genres) select.append(...Object.entries(DJ_GENRES).map(([genre, { label }]) => new Option(label, genre)));
  const map = new Option('Saved beatMAP', 'beatmap');
  map.hidden = true;
  genres[2].add(map);
  const presets = [...document.querySelectorAll('[data-style]')];
  const featured = [...document.querySelectorAll('input[name="featured-player"]')];
  const customStatus = $('custom-genre');
  let busy = false;
  const change = patch => { if (!busy) changeSettings(patch); };

  meter.addEventListener('change', () => change({ beatsPerBar: Number(meter.value) }));
  phrase.addEventListener('change', () => change({ phraseBars: phrase.value === 'genre' ? 'genre' : Number(phrase.value) }));
  for (const [index, select] of genres.entries()) select.addEventListener('change', () => {
    if (select.value === 'beatmap') return;
    change({ [JAZZ_PART_STYLE_FIELDS[index]]: select.value === getSettings().style ? 'genre' : select.value });
  });
  beatOnly.addEventListener('change', () => change({ beatOnly: beatOnly.checked }));
  favor.addEventListener('change', () => change({ favorLikes: favor.checked }));
  for (const control of featured) {
    control.addEventListener('change', () => { if (control.checked) change({ featuredPlayer: control.value }); });
  }
  const chooseKey = root => {
    keyStatus.textContent = '';
    change({ keyRoot: root });
  };
  auto.addEventListener('click', () => chooseKey('auto'));
  for (const [index, button] of buttons.entries()) button.addEventListener('click', () => chooseKey(fifths[index]));
  wheel.addEventListener('keydown', event => {
    const moves = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const index = buttons.indexOf(event.target), move = moves[event.key];
    if (index < 0 || !move) return;
    event.preventDefault();
    const next = (index + move + buttons.length) % buttons.length;
    buttons[next].focus();
    chooseKey(fifths[next]);
  });
  suggest.addEventListener('click', () => {
    const audible = getStation().info;
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    const choice = djSuggestKey({ ...getSettings(), tonic: audible?.tonic, key: audible?.key }, seed);
    change({ keyRoot: choice.root });
    keyStatus.textContent = choice.label + '. ' + choice.reason;
  });

  return {
    paint(station, settings, warmingUp) {
      busy = warmingUp;
      const lineup = jazzInstrumentGenres(settings);
      const custom = station.beatmap || lineup.some(genre => genre !== settings.style);
      customStatus.hidden = !custom;
      for (const preset of presets) preset.setAttribute('aria-pressed', !custom && preset.dataset.style === settings.style);
      map.hidden = !station.beatmap;
      for (const [index, select] of genres.entries()) select.value = index === 2 && station.beatmap ? 'beatmap' : lineup[index];

      meter.value = String(settings.beatsPerBar);
      phrase.options[0].textContent = 'Default (' + DJ_GENRES[settings.style].bars + ')';
      phrase.value = String(settings.phraseBars);
      beatOnly.checked = settings.beatOnly;
      favor.checked = settings.favorLikes;
      for (const control of featured) {
        control.checked = control.value === (settings.featuredPlayer ?? 'none');
        control.disabled = busy || settings.beatOnly && ['piano', 'bass'].includes(control.value);
      }
      const autoKey = settings.keyRoot === 'auto';
      const tonic = autoKey ? station.info?.tonic ?? DJ_GENRES[settings.style].tonic : settings.keyRoot;
      auto.setAttribute('aria-pressed', autoKey);
      for (const [index, button] of buttons.entries()) {
        const active = fifths[index] === tonic;
        button.setAttribute('aria-pressed', !autoKey && active);
        button.classList.toggle('key-tonic', active);
      }
      for (const control of [meter, phrase, ...genres, ...buttons, auto, suggest, beatOnly, favor]) control.disabled = busy;
      const count = station.learning.patterns;
      memory.textContent = count ? 'The band remembers ' + count + ' liked progression' + (count === 1 ? '.' : 's.') : '';
      const dots = document.querySelector('.beat-dots'), beats = station.info?.beatsPerBar ?? settings.beatsPerBar;
      if (dots.children.length !== beats) dots.replaceChildren(...Array.from({ length: beats }, () => make('i')));
    }
  };
}

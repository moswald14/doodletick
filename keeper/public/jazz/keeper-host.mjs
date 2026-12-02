// SPDX-License-Identifier: GPL-3.0-only
import { initializeKeeperRadio } from './keeper-radio.mjs';

try {
  const response = await fetch(new URL('../api/jazz-radio/status', import.meta.url), {
    cache: 'no-store', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Keeper radio is unavailable.');
  const station = await response.json();
  if (station.enabled) {
    document.body.dataset.jazzHost = 'keeper';
    initializeKeeperRadio(station);
  } else {
    document.body.dataset.jazzHost = 'browser';
    // Preserve browser-only audio preferences from the classic Keeper player.
    try {
      const current = 'doodle-jazz-browser-v1', old = localStorage.getItem('doodle-jazz-v1');
      if (!localStorage.getItem(current) && old) localStorage.setItem(current, old);
    } catch {}
    await import('./jazz-player.mjs');
  }
} catch {
  const status = document.getElementById('status');
  status.textContent = 'Jazz could not reach Keeper. Reload this page when Keeper is ready.';
  status.classList.add('error');
  document.getElementById('player').inert = true;
  document.getElementById('jazz-controls').inert = true;
}

// SPDX-License-Identifier: GPL-3.0-only
const siteOrigin = 'https://moswald14.github.io';
const endpoint = 'https://qjyejfoxoumnhqhnfrqr.supabase.co/rest/v1/rpc/record_jazz_listener';
// Publishable key. This role can submit a daily start and cannot read the reports.
const publishableKey = 'sb_publishable_7GoPtNgITqKWUjZUK-Sgeg_Cde9rLGY';
const storageKey = 'doodle-jazz-listener-day-v1';
const easternDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
});

async function reportStart(day) {
  let listener;
  try { listener = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  if (listener?.day !== day || !/^[a-f0-9-]{36}$/i.test(listener.id)) {
    listener = { day, id: crypto.randomUUID(), counted: false };
    // Persist before sending so refreshes and other tabs can reuse this ID.
    localStorage.setItem(storageKey, JSON.stringify(listener));
  }
  if (listener.counted) return true;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_day: listener.day, p_browser: listener.id }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok || await response.json() !== true) return false;
  localStorage.setItem(storageKey, JSON.stringify({ ...listener, counted: true }));
  return true;
}

export function createListenerCounter(isAudible) {
  if (location.origin !== siteOrigin || !['/doodle-jazz/', '/doodle-jazz/index.html'].includes(location.pathname)
    || navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') return null;

  let timer, generation = 0;
  function schedule(session, attempt = 0, delay = 240) {
    timer = setTimeout(async () => {
      if (!isAudible()) {
        schedule(session, attempt);
        return;
      }
      let recorded = false;
      try {
        const date = Object.fromEntries(easternDate.formatToParts().map(({ type, value }) => [type, value]));
        const day = `${date.year}-${date.month}-${date.day}`;
        // Serialize report creation across tabs when the browser supports Web Locks.
        recorded = navigator.locks
          ? await navigator.locks.request(storageKey, () => reportStart(day))
          : await reportStart(day);
      } catch { /* Playback is independent of analytics. */ }
      if (!recorded && session === generation && attempt < 2) schedule(session, attempt + 1, 1600 * (attempt + 1));
    }, delay);
  }
  return {
    start() { clearTimeout(timer); schedule(++generation); },
    stop() { ++generation; clearTimeout(timer); }
  };
}

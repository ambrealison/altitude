import { render } from 'preact';
import { Edition, Library, Status } from '../../shared/schema.ts';
import { App } from './App.tsx';
import { BASE } from './config.ts';
import { flushState, getState, loadState, update } from './store.ts';
import { startSync } from './sync.ts';
import './styles.css';

async function fetchJson(name: string): Promise<unknown | null> {
  try {
    const res = await fetch(`${BASE}data/${name}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Load the edition, library and status; keep the last good copy if the network fails. */
async function refreshData(): Promise<void> {
  const [e, l, s] = await Promise.all([
    fetchJson('latest.json'),
    fetchJson('library.json'),
    fetchJson('status.json'),
  ]);
  const edition = e ? Edition.safeParse(e) : null;
  const library = l ? Library.safeParse(l) : null;
  const status = s ? Status.safeParse(s) : null;
  update((st) => ({
    ...st,
    edition: edition?.success ? edition.data : st.edition,
    library: library?.success ? library.data : st.library,
    status: status?.success ? status.data : st.status,
  }));
}

// Service worker updates: show "Nouvelle version disponible" and reload on request.
const updateListeners = new Set<() => void>();
let waiting: ServiceWorker | null = null;
const updateReady = {
  subscribe(fn: () => void) {
    updateListeners.add(fn);
    if (waiting) fn();
  },
  apply() {
    waiting?.postMessage('SKIP_WAITING');
  },
};

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });
  void navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }).then((reg) => {
    const notify = (sw: ServiceWorker) => {
      waiting = sw;
      for (const fn of updateListeners) fn();
    };
    if (reg.waiting && navigator.serviceWorker.controller) notify(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw?.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) notify(sw);
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void reg.update().catch(() => undefined);
    });
  });
}

async function main(): Promise<void> {
  await loadState();
  const theme = getState().settings.theme;
  if (theme !== 'system') document.documentElement.dataset.theme = theme;
  render(<App updateReady={updateReady} />, document.getElementById('app')!);
  await refreshData();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshData();
    // iOS can kill a backgrounded web app at any time: write the state right away.
    else void flushState();
  });
  window.addEventListener('pagehide', () => void flushState());
  startSync();
  registerServiceWorker();
}

void main();

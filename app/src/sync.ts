// Sync with the private data repository through the GitHub contents API.
// One file per event (feedback/events/<timestamp>-<id>.json) so writes never conflict.
import { Carnet, type FeedbackEvent } from '../../shared/schema.ts';
import { nowIso } from './format.ts';
import { getState, onEventQueued, update } from './store.ts';

const API = 'https://api.github.com';
let running = false;

function headers(token: string, raw = false): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function configured(): { token: string; repo: string } | null {
  const { token, dataRepo } = getState().settings;
  if (!token || !dataRepo || !/^[\w.-]+\/[\w.-]+$/.test(dataRepo)) return null;
  return { token, repo: dataRepo };
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function eventPath(e: FeedbackEvent): string {
  return `feedback/events/${e.ts.replace(/:/g, '-')}-${e.id}.json`;
}

export async function testConnection(token: string, repo: string): Promise<{ ok: boolean; message: string }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, message: 'Le dépôt doit s’écrire compte/nom.' };
  try {
    const res = await fetch(`${API}/repos/${repo}`, { headers: headers(token) });
    if (res.status === 401) return { ok: false, message: 'Jeton refusé : vérifie qu’il est encore valide.' };
    if (res.status === 404) return { ok: false, message: 'Dépôt introuvable, ou le jeton n’y a pas accès.' };
    if (!res.ok) return { ok: false, message: `GitHub répond ${res.status}.` };
    const body = (await res.json()) as { private?: boolean; permissions?: { push?: boolean } };
    if (body.private !== true)
      return { ok: false, message: 'Ce dépôt est public : tes retours doivent aller dans un dépôt privé.' };
    if (body.permissions && body.permissions.push === false) {
      return {
        ok: false,
        message: 'Le jeton peut lire mais pas écrire : donne-lui Contents en lecture et écriture.',
      };
    }
    return { ok: true, message: 'Connexion réussie : dépôt privé accessible.' };
  } catch {
    return { ok: false, message: 'Pas de réseau, ou GitHub injoignable.' };
  }
}

async function putEvent(token: string, repo: string, e: FeedbackEvent): Promise<'ok' | 'retry' | 'auth'> {
  const res = await fetch(`${API}/repos/${repo}/contents/${eventPath(e)}`, {
    method: 'PUT',
    headers: { ...headers(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `Altitude: ${e.type}`,
      content: toBase64(`${JSON.stringify(e, null, 2)}\n`),
    }),
  });
  // 422 means the file already exists: the event was sent before, drop it from the queue.
  if (res.ok || res.status === 422) return 'ok';
  if (res.status === 401 || res.status === 403 || res.status === 404) return 'auth';
  return 'retry';
}

/** True when a data repository and a token are set on this device. */
export function syncConfigured(): boolean {
  return configured() !== null;
}

/**
 * Send queued events, oldest first, until the queue is empty: events queued while a send is in
 * flight (a verdict right after "vu") go out in the same pass. Stops at the first failure and
 * keeps the rest queued.
 */
export async function flushQueue(): Promise<void> {
  const cfg = configured();
  if (!cfg || running || !navigator.onLine) return;
  running = true;
  try {
    while (getState().queue.length > 0) {
      const event = getState().queue[0]!;
      let result: 'ok' | 'retry' | 'auth';
      try {
        result = await putEvent(cfg.token, cfg.repo, event);
      } catch {
        result = 'retry';
      }
      if (result !== 'ok') {
        update((s) => ({
          ...s,
          syncError:
            result === 'auth'
              ? 'Synchronisation refusée : vérifie le jeton et le dépôt.'
              : 'Synchronisation en attente du réseau.',
        }));
        return;
      }
      update((s) => ({
        ...s,
        queue: s.queue.filter((q) => q.id !== event.id),
        lastSync: nowIso(),
        syncError: null,
      }));
    }
  } finally {
    running = false;
  }
}

async function readRaw(cfg: { token: string; repo: string }, path: string): Promise<string | null> {
  const res = await fetch(`${API}/repos/${cfg.repo}/contents/${path}`, { headers: headers(cfg.token, true) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(String(res.status));
  return res.text();
}

/** Read the notebook and the synthesis of the month (or the previous one) from the data repo. */
export async function pullRemote(now = new Date()): Promise<void> {
  const cfg = configured();
  if (!cfg || !navigator.onLine) return;
  try {
    const carnetText = await readRaw(cfg, 'carnet/carnet.json');
    const carnet = carnetText ? Carnet.safeParse(JSON.parse(carnetText)) : null;
    const months = [0, 1].map((back) => {
      const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });
    let synthese: { mois: string; texte: string } | null = null;
    for (const mois of months) {
      const texte = await readRaw(cfg, `syntheses/${mois}.md`);
      if (texte) {
        synthese = { mois, texte };
        break;
      }
    }
    update((s) => ({
      ...s,
      remoteCarnet: carnet?.success ? carnet.data.entrees : s.remoteCarnet,
      remoteSynthese: synthese ?? s.remoteSynthese,
    }));
  } catch {
    // Offline or token problem: the cached copy stays displayed.
  }
}

export function startSync(): void {
  onEventQueued(() => void flushQueue());
  window.addEventListener('online', () => void flushQueue());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flushQueue();
  });
  void flushQueue();
  void pullRemote();
}

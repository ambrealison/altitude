// Local state: one object persisted in IndexedDB, with a tiny subscription mechanism for Preact.
import { get, set } from 'idb-keyval';
import { useEffect, useState } from 'preact/hooks';
import type { z } from 'zod';
import type {
  CarnetEntry,
  Edition,
  FeedbackEvent,
  Library,
  Pilier,
  Status,
  Verdict,
  Video,
} from '../../shared/schema.ts';
import { GARDEES_MAX } from './config.ts';
import { nowIso, todayId } from './format.ts';
import { addWatch, type VideoStatus, type WatchEntry } from './logic.ts';

export interface VideoState {
  status: VideoStatus;
  position_s: number;
  updated: string;
  raison?: string | null;
}

export interface KeptItem {
  video: Video;
  added: string;
}

export interface LocalNote {
  id: string;
  date: string;
  video_id: string;
  titre_sobre: string;
  url: string;
  verdict: Verdict | null;
  raisons: string[];
  note: string | null;
  altera: boolean;
}

export interface Settings {
  token: string | null;
  dataRepo: string | null;
  minDurationMin: number;
  langues: Array<'fr' | 'en'>;
  /** YouTube-like thumbnails: in colour by default, or desaturated, or hidden. */
  miniatures: 'couleur' | 'desaturees' | 'masquees';
  theme: 'system' | 'light' | 'dark';
  /** Version of the settings layout, for one-off migrations. */
  settingsVersion: number;
  installBannerDismissed: boolean;
  welcomeDismissed: boolean;
}

export interface AppState {
  version: 1;
  videos: Record<string, VideoState>;
  kept: KeptItem[];
  notes: LocalNote[];
  watch: WatchEntry[];
  queue: FeedbackEvent[];
  settings: Settings;
  edition: Edition | null;
  library: Library | null;
  status: Status | null;
  remoteCarnet: Array<z.infer<typeof CarnetEntry>>;
  remoteSynthese: { mois: string; texte: string } | null;
  lastSync: string | null;
  syncError: string | null;
}

export const DEFAULT_SETTINGS: Settings = {
  token: null,
  dataRepo: null,
  minDurationMin: 20,
  langues: ['fr', 'en'],
  miniatures: 'couleur',
  theme: 'light',
  settingsVersion: 2,
  installBannerDismissed: false,
  welcomeDismissed: false,
};

const DEFAULT_STATE: AppState = {
  version: 1,
  videos: {},
  kept: [],
  notes: [],
  watch: [],
  queue: [],
  settings: DEFAULT_SETTINGS,
  edition: null,
  library: null,
  status: null,
  remoteCarnet: [],
  remoteSynthese: null,
  lastSync: null,
  syncError: null,
};

const KEY = 'altitude-state-v1';
let state: AppState = DEFAULT_STATE;
const listeners = new Set<() => void>();
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let afterEvent: (() => void) | null = null;
let revision = 0;

export function getState(): AppState {
  return state;
}

export function update(fn: (s: AppState) => AppState): void {
  state = fn(state);
  revision++;
  for (const l of listeners) l();
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => void set(KEY, state), 200);
}

export function useAppState(): AppState {
  const [, force] = useState(0);
  const renderedAt = revision;
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    // The state may have changed between this render and the subscription.
    if (revision !== renderedAt) l();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return state;
}

export function withDefaults(saved: Partial<AppState> | undefined): AppState {
  const settings = { ...DEFAULT_SETTINGS, ...(saved?.settings ?? {}) } as Settings & { thumbnails?: boolean };
  // Version 2 (YouTube-like look): light theme and colour thumbnails by default, set once.
  if ((settings.settingsVersion ?? 1) < 2) {
    settings.theme = 'light';
    settings.miniatures = 'couleur';
    settings.settingsVersion = 2;
  }
  delete settings.thumbnails;
  return { ...DEFAULT_STATE, ...saved, settings } as AppState;
}

export async function loadState(): Promise<void> {
  try {
    state = withDefaults((await get(KEY)) as Partial<AppState> | undefined);
  } catch {
    state = DEFAULT_STATE;
  }
}

export async function flushState(): Promise<void> {
  clearTimeout(persistTimer);
  await set(KEY, state);
}

/** Called after every queued event (wired to the sync module). */
export function onEventQueued(fn: () => void): void {
  afterEvent = fn;
}

// Events

function eventId(): string {
  return crypto
    .getRandomValues(new Uint32Array(2))
    .reduce((a, n) => a + n.toString(36), '')
    .slice(0, 10);
}

type EventPayload =
  | { type: 'vu' }
  | { type: 'progression'; position_s: number; regarde_s: number }
  | { type: 'garde'; actif: boolean }
  | { type: 'ecarte'; raison: string | null }
  | { type: 'verdict'; verdict: Verdict; raisons: string[] }
  | { type: 'note'; texte: string; altera: boolean };

export function queueEvent(video: Video, payload: EventPayload): void {
  const event = {
    v: 1 as const,
    id: eventId(),
    ts: nowIso(),
    video_id: video.id,
    chaine_id: video.chaine_id,
    pilier: video.pilier,
    categorie: video.categorie,
    titre_sobre: video.titre_sobre,
    ...payload,
  } as FeedbackEvent;
  update((s) => ({ ...s, queue: [...s.queue, event] }));
  afterEvent?.();
}

// Video state transitions

export function statusOf(id: string): VideoStatus {
  return state.videos[id]?.status ?? 'nouveau';
}

function setVideo(id: string, patch: Partial<VideoState>): void {
  update((s) => {
    const prev = s.videos[id] ?? { status: 'nouveau' as VideoStatus, position_s: 0, updated: nowIso() };
    return { ...s, videos: { ...s.videos, [id]: { ...prev, ...patch, updated: nowIso() } } };
  });
}

export function savePosition(video: Video, position_s: number): void {
  const prev = statusOf(video.id);
  setVideo(video.id, { position_s: Math.floor(position_s), status: prev === 'vu' ? 'vu' : 'en_cours' });
}

export function markSeen(video: Video): void {
  if (statusOf(video.id) === 'vu') return;
  setVideo(video.id, { status: 'vu' });
  queueEvent(video, { type: 'vu' });
}

export function dismiss(video: Video, raison: string | null): void {
  setVideo(video.id, { status: 'ecarte', raison });
  queueEvent(video, { type: 'ecarte', raison });
}

export function undismiss(video: Video): void {
  setVideo(video.id, { status: state.videos[video.id]?.position_s ? 'en_cours' : 'nouveau', raison: null });
}

export function logWatch(pilier: Pilier, seconds: number): void {
  if (seconds <= 0) return;
  update((s) => ({ ...s, watch: addWatch(s.watch, todayId(), pilier, seconds) }));
}

export function isKept(id: string): boolean {
  return state.kept.some((k) => k.video.id === id);
}

/** Toggle "Gardée". Returns the video pushed out when the list was full, if any. */
export function toggleKept(video: Video): Video | null {
  if (isKept(video.id)) {
    update((s) => ({ ...s, kept: s.kept.filter((k) => k.video.id !== video.id) }));
    queueEvent(video, { type: 'garde', actif: false });
    return null;
  }
  let evicted: Video | null = null;
  update((s) => {
    const kept = [...s.kept, { video, added: nowIso() }];
    if (kept.length > GARDEES_MAX) {
      const sorted = [...kept].sort((a, b) => a.added.localeCompare(b.added));
      evicted = sorted[0]!.video;
      return { ...s, kept: kept.filter((k) => k.video.id !== evicted!.id) };
    }
    return { ...s, kept };
  });
  queueEvent(video, { type: 'garde', actif: true });
  return evicted;
}

export function saveReflection(
  video: Video,
  r: { texte: string; verdict: Verdict | null; raisons: string[]; altera: boolean },
): void {
  const texte = r.texte.trim();
  if (!texte && !r.verdict && !r.altera && r.raisons.length === 0) return;
  if (r.verdict) queueEvent(video, { type: 'verdict', verdict: r.verdict, raisons: r.raisons });
  if (texte || r.altera) queueEvent(video, { type: 'note', texte, altera: r.altera });
  const note: LocalNote = {
    id: eventId(),
    date: todayId(),
    video_id: video.id,
    titre_sobre: video.titre_sobre,
    url: video.url,
    verdict: r.verdict,
    raisons: r.raisons,
    note: texte || null,
    altera: r.altera,
  };
  update((s) => ({ ...s, notes: [note, ...s.notes] }));
}

export function setSettings(patch: Partial<Settings>): void {
  update((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
}

/** Find a video in the current edition, the kept list or the library. */
export function findVideo(id: string): Video | null {
  return (
    state.edition?.videos.find((v) => v.id === id) ??
    state.kept.find((k) => k.video.id === id)?.video ??
    state.library?.videos.find((v) => v.id === id) ??
    null
  );
}

// Export and import of all local data (to move from Safari to the installed app).

export function exportData(): string {
  // The GitHub token never leaves the device: it is entered again on each device.
  const { edition: _e, library: _l, status: _s, ...rest } = state;
  const safe = { ...rest, settings: { ...rest.settings, token: null } };
  return JSON.stringify({ app: 'altitude', exported: nowIso(), state: safe }, null, 2);
}

export function importData(json: string): void {
  const parsed = JSON.parse(json) as { app?: string; state?: Partial<AppState> };
  if (parsed.app !== 'altitude' || !parsed.state) throw new Error('Ce fichier ne vient pas d’Altitude.');
  const incoming = withDefaults(parsed.state);
  update((s) => ({
    ...incoming,
    edition: s.edition,
    library: s.library,
    status: s.status,
    settings: { ...incoming.settings, token: s.settings.token },
  }));
}

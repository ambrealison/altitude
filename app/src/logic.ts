// Pure selection logic for the Today screen and the balance gauge (unit-tested, no DOM).
import type { Pilier, Video } from '../../shared/schema.ts';

export type Temps = 'tout' | 20 | 45 | 90;
export type VideoStatus = 'nouveau' | 'en_cours' | 'vu' | 'ecarte';

export interface Filters {
  envies: string[];
  temps: Temps;
  piliers: Pilier[];
  categories: string[];
}

export const NO_FILTERS: Filters = { envies: [], temps: 'tout', piliers: [], categories: [] };

/** Time buckets: "20 min" accepts up to 25 minutes, and so on (a 5 minute tolerance). */
export const TEMPS_OPTIONS: Array<{ key: Temps; label: string; maxS: number | null }> = [
  { key: 20, label: '20 min', maxS: 25 * 60 },
  { key: 45, label: '45 min', maxS: 50 * 60 },
  { key: 90, label: '1 h 30', maxS: 95 * 60 },
  { key: 'tout', label: 'Sans limite', maxS: null },
];

export interface Preferences {
  minDurationMin: number;
  langues: Array<'fr' | 'en'>;
}

export interface Ranked {
  video: Video;
  /** True when only the best passage fits the time the user has. */
  viaPassage: boolean;
  /** Number of selected envies the video matches. */
  match: number;
}

export function isFiltering(f: Filters): boolean {
  return f.envies.length > 0 || f.temps !== 'tout' || f.piliers.length > 0 || f.categories.length > 0;
}

export function passageLength(v: Video): number | null {
  return v.meilleur_passage ? v.meilleur_passage.fin_s - v.meilleur_passage.debut_s : null;
}

export function fitsTime(v: Video, temps: Temps): { fits: boolean; viaPassage: boolean } {
  const option = TEMPS_OPTIONS.find((o) => o.key === temps);
  if (!option || option.maxS === null) return { fits: true, viaPassage: false };
  if (v.duree_s <= option.maxS) return { fits: true, viaPassage: false };
  const p = passageLength(v);
  if (p !== null && p <= option.maxS) return { fits: true, viaPassage: true };
  return { fits: false, viaPassage: false };
}

/** Videos the user's preferences allow at all (minimum duration, languages). */
export function allowedByPreferences(v: Video, prefs: Preferences): boolean {
  if (v.duree_s < prefs.minDurationMin * 60) return false;
  if (prefs.langues.length > 0 && !prefs.langues.includes(v.langue)) return false;
  return true;
}

/** Intense content is not put first in the evening (after 21:00). */
export function isEvening(now: Date): boolean {
  return now.getHours() >= 21 || now.getHours() < 5;
}

export function rank(
  videos: Video[],
  filters: Filters,
  opts: { prefs: Preferences; statuses: Record<string, VideoStatus>; now: Date },
): Ranked[] {
  const evening = isEvening(opts.now);
  const out: Ranked[] = [];
  for (const video of videos) {
    if (!allowedByPreferences(video, opts.prefs)) continue;
    if (opts.statuses[video.id] === 'ecarte') continue;
    if (filters.piliers.length > 0 && !filters.piliers.includes(video.pilier)) continue;
    if (filters.categories.length > 0 && !filters.categories.includes(video.categorie)) continue;
    const match = filters.envies.filter((e) => video.envies.includes(e)).length;
    if (filters.envies.length > 0 && match === 0) continue;
    const time = fitsTime(video, filters.temps);
    if (!time.fits) continue;
    out.push({ video, viaPassage: time.viaPassage, match });
  }
  const statusWeight = (id: string) => (opts.statuses[id] === 'vu' ? 1 : 0);
  return out.sort(
    (a, b) =>
      statusWeight(a.video.id) - statusWeight(b.video.id) ||
      b.match - a.match ||
      (evening ? Number(a.video.intense) - Number(b.video.intense) : 0) ||
      b.video.score - a.video.score ||
      a.video.duree_s - b.video.duree_s,
  );
}

/** Category counts for the chips, restricted to the chosen pillars (all pillars if none). */
export function categoryCounts(
  videos: Video[],
  piliers: Pilier[],
  opts: { prefs: Preferences; statuses: Record<string, VideoStatus> },
): Map<string, { pilier: Pilier; count: number }> {
  const counts = new Map<string, { pilier: Pilier; count: number }>();
  for (const v of videos) {
    if (piliers.length > 0 && !piliers.includes(v.pilier)) continue;
    if (!allowedByPreferences(v, opts.prefs) || opts.statuses[v.id] === 'ecarte') continue;
    const prev = counts.get(v.categorie);
    counts.set(v.categorie, { pilier: v.pilier, count: (prev?.count ?? 0) + 1 });
  }
  return counts;
}

/** Keep only categories that still belong to the chosen pillars. */
export function pruneCategories(filters: Filters, videos: Video[]): Filters {
  if (filters.piliers.length === 0) return filters;
  const valid = new Set(videos.filter((v) => filters.piliers.includes(v.pilier)).map((v) => v.categorie));
  return { ...filters, categories: filters.categories.filter((c) => valid.has(c)) };
}

export function allDone(videos: Video[], statuses: Record<string, VideoStatus>): boolean {
  return videos.length > 0 && videos.every((v) => statuses[v.id] === 'vu' || statuses[v.id] === 'ecarte');
}

// Balance gauge

export interface WatchEntry {
  day: string;
  pilier: Pilier;
  seconds: number;
}

export interface Balance {
  total: number;
  parPilier: Record<Pilier, number>;
  part: Record<Pilier, number>;
  phrase: string;
}

const PILIER_NAMES: Record<Pilier, string> = {
  impact: 'Altera et impact',
  monde: 'Comprendre le monde',
  interieur: 'Intériorité',
};

export function balance(entries: WatchEntry[], now: Date, days = 30): Balance {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const parPilier: Record<Pilier, number> = { impact: 0, monde: 0, interieur: 0 };
  for (const e of entries) {
    if (e.day >= since) parPilier[e.pilier] += e.seconds;
  }
  const total = parPilier.impact + parPilier.monde + parPilier.interieur;
  const part: Record<Pilier, number> = {
    impact: total ? parPilier.impact / total : 0,
    monde: total ? parPilier.monde / total : 0,
    interieur: total ? parPilier.interieur / total : 0,
  };
  let phrase: string;
  if (total < 30 * 60) {
    phrase = 'Encore trop peu de temps regardé ce mois-ci pour juger de l’équilibre.';
  } else {
    const piliers = Object.keys(part) as Pilier[];
    const low = piliers.reduce((a, b) => (part[b] < part[a] ? b : a));
    const high = piliers.reduce((a, b) => (part[b] > part[a] ? b : a));
    if (part[low] < 0.25) phrase = `Le pilier ${PILIER_NAMES[low]} est sous-représenté ce mois-ci.`;
    else if (part[high] > 0.45)
      phrase = `Le pilier ${PILIER_NAMES[high]} prend beaucoup de place ce mois-ci.`;
    else phrase = 'Les trois piliers sont équilibrés ce mois-ci.';
  }
  return { total, parPilier, part, phrase };
}

/** Merge watch seconds into the log, one entry per day and pillar, keeping 60 days. */
export function addWatch(entries: WatchEntry[], day: string, pilier: Pilier, seconds: number): WatchEntry[] {
  const cutoff = new Date(new Date(`${day}T12:00:00Z`).getTime() - 60 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const kept = entries.filter((e) => e.day >= cutoff);
  const existing = kept.find((e) => e.day === day && e.pilier === pilier);
  if (existing) existing.seconds += seconds;
  else kept.push({ day, pilier, seconds });
  return kept;
}

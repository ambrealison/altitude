// Step 4: hard filter (spec 3.4), applied before any model sees a candidate. Pure functions.
import type { FiltersFile, SourceLevel } from './config.ts';
import { compact, containsTerm } from './util.ts';

/** The fields of a candidate that the hard filter reads. */
export interface Filterable {
  id: string;
  title: string;
  description: string;
  channelId: string;
  channelTitle: string;
  durationS: number;
  categoryId: number | null;
  audioLanguage: string | null;
  liveOrUpcoming: boolean;
  privacyStatus: string;
  short: boolean;
}

export interface FilterContext {
  filters: FiltersFile;
  /** Minimum duration in minutes (overrides filters.duree_min_minutes, e.g. from settings). */
  minMinutes?: number;
  /** Level of known channels: sources.yaml merged with overrides.json (overrides win). */
  channelLevels: Map<string, SourceLevel>;
  /** Handles of known channels, for pattern exclusions (Blitzstream variants). */
  channelHandles?: Map<string, string>;
  /** Videos proposed in the last N editions. */
  recentlyProposed: Set<string>;
  /** Videos seen, dismissed, rated or noted according to the data repo. */
  seen: Set<string>;
  /** Accepted audio languages. */
  languages?: readonly string[];
}

export const REJECT = {
  nonPublic: 'non publique',
  live: 'direct en cours ou à venir',
  short: 'Short',
  duration: 'trop courte',
  ytCategory: 'catégorie YouTube exclue',
  channel: 'chaîne exclue',
  unclassified: 'chaîne à classer',
  clip: 'extrait',
  keyword: 'mot-clé exclu',
  language: 'langue non suivie',
  proposed: 'déjà proposée',
  seen: 'déjà vue ou notée',
} as const;
export type RejectReason = (typeof REJECT)[keyof typeof REJECT];

export function isExcludedChannelName(name: string, patterns: string[]): boolean {
  const c = compact(name);
  return patterns.some((p) => {
    const cp = compact(p);
    return cp.length > 0 && c.includes(cp);
  });
}

/** First reason to reject a candidate, or null if it passes. */
export function rejectReason(v: Filterable, ctx: FilterContext): RejectReason | null {
  const f = ctx.filters;
  const level = ctx.channelLevels.get(v.channelId);
  const handle = ctx.channelHandles?.get(v.channelId) ?? '';

  if (v.privacyStatus !== 'public') return REJECT.nonPublic;
  if (v.liveOrUpcoming) return REJECT.live;
  if (v.short || containsTerm(v.title, '#shorts') || containsTerm(v.description, '#shorts'))
    return REJECT.short;
  const minS = (ctx.minMinutes ?? f.duree_min_minutes) * 60;
  if (v.durationS < minS) return REJECT.duration;
  if (v.categoryId !== null && f.categories_youtube_exclues.includes(v.categoryId)) return REJECT.ytCategory;
  if (level === 'exclue') return REJECT.channel;
  if (
    isExcludedChannelName(v.channelTitle, f.chaines_exclues_motifs) ||
    isExcludedChannelName(handle, f.chaines_exclues_motifs)
  ) {
    return REJECT.channel;
  }
  if (level === 'a_classer') return REJECT.unclassified;
  if (
    f.motifs_extraits.some((m) => containsTerm(v.title, m.trim()) || containsTerm(v.channelTitle, m.trim()))
  ) {
    return REJECT.clip;
  }
  if (f.mots_cles_exclus.some((k) => containsTerm(v.title, k))) return REJECT.keyword;
  const langs = ctx.languages ?? ['fr', 'en'];
  if (v.audioLanguage && !langs.includes(v.audioLanguage)) return REJECT.language;
  if (ctx.recentlyProposed.has(v.id)) return REJECT.proposed;
  if (ctx.seen.has(v.id)) return REJECT.seen;
  return null;
}

export function hardFilter<T extends Filterable>(
  items: T[],
  ctx: FilterContext,
): { kept: T[]; rejected: Array<{ item: T; raison: RejectReason }>; byReason: Record<string, number> } {
  const kept: T[] = [];
  const rejected: Array<{ item: T; raison: RejectReason }> = [];
  const byReason: Record<string, number> = {};
  for (const item of items) {
    const raison = rejectReason(item, ctx);
    if (raison) {
      rejected.push({ item, raison });
      byReason[raison] = (byReason[raison] ?? 0) + 1;
    } else {
      kept.push(item);
    }
  }
  return { kept, rejected, byReason };
}

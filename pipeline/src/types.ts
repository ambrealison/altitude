// Types that flow between pipeline steps.
import type { z } from 'zod';
import type { Chapitre, Pilier } from '../../shared/schema.ts';
import type { Origin, SourceEntry } from './config.ts';

export type Chapter = z.infer<typeof Chapitre>;

/** A channel the pipeline may collect from, with its feedback trust score. */
export interface ActiveSource {
  entry: SourceEntry;
  channelId: string;
  level: Origin;
  /** Trust score from feedback (overrides.json), 0 when unknown. */
  confiance: number;
}

/** A video id found by collection or discovery, before enrichment. */
export interface Lead {
  id: string;
  origin: Origin;
  /** Older priority-channel video (beyond the normal window): only used to fill a thin pillar. */
  reserve: boolean;
  short: boolean;
  query?: string;
}

export interface TranscriptWindow {
  debut_s: number;
  texte: string;
}

/** A video after enrichment by videos.list. */
export interface Candidate {
  id: string;
  title: string;
  description: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  durationS: number;
  categoryId: number | null;
  /** 'fr' or 'en' when known from metadata or the channel, null otherwise; other languages are kept as-is. */
  audioLanguage: string | null;
  liveBroadcastContent: string;
  liveOrUpcoming: boolean;
  embeddable: boolean;
  privacyStatus: string;
  origin: Origin;
  reserve: boolean;
  short: boolean;
  source: ActiveSource | null;
  chapters: Chapter[];
  podcastUrl: string | null;
  transcript: TranscriptWindow[] | null;
}

export interface PillarCount {
  impact: number;
  monde: number;
  interieur: number;
}

export type ByPilier<T> = Record<Pilier, T>;

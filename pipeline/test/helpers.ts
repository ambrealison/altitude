// Test factories (no network). Ids are synthetic: 11 characters, never real videos.
import type { LibraryVideo, Video } from '../../shared/schema.ts';
import type { AssembleRules } from '../src/assemble.ts';
import { type Config, loadConfig } from '../src/config.ts';
import type { ActiveSource, Candidate } from '../src/types.ts';

let cfgCache: Config | null = null;
export function cfg(): Config {
  cfgCache ??= loadConfig();
  return cfgCache;
}

/** Synthetic 11-character video id from a short label. */
export function vid(label: string | number): string {
  return `t${String(label)}`.padEnd(11, '_').slice(0, 11);
}

/** Synthetic channel id from a short label. */
export function chan(label: string | number): string {
  return `UC${String(label)}`.padEnd(24, 'x').slice(0, 24);
}

export function video(over: Partial<Video> & { id: string }): Video {
  return {
    url: `https://www.youtube.com/watch?v=${over.id}`,
    titre_original: 'Titre original',
    titre_sobre: 'Titre sobre',
    chaine: 'Chaîne',
    chaine_id: chan(over.id),
    duree_s: 3600,
    publiee_le: '2026-12-10',
    langue: 'en',
    pilier: 'impact',
    categorie: 'elevage',
    envies: ['comprendre'],
    energie: 'moyenne',
    intense: false,
    note: 'Une note.',
    pour_altera: null,
    meilleur_passage: null,
    chapitres: [],
    podcast_url: null,
    integrable: true,
    source: 'priorite',
    score: 8,
    ...over,
  };
}

export function libraryVideo(over: Partial<LibraryVideo> & { id: string }): LibraryVideo {
  return { ...video(over), source: 'bibliotheque', pourquoi: 'Un classique.', ...over } as LibraryVideo;
}

export function source(over: Partial<ActiveSource['entry']> = {}, confiance = 0): ActiveSource {
  const entry = {
    nom: 'Source test',
    handle: '@test',
    niveau: 'priorite' as const,
    pilier: 'impact' as const,
    categories: ['elevage'],
    langue: 'en' as const,
    channel_id: chan('src'),
    ...over,
  };
  return { entry, channelId: entry.channel_id!, level: entry.niveau as ActiveSource['level'], confiance };
}

export function candidate(over: Partial<Candidate> & { id: string }): Candidate {
  return {
    title: 'A long and serious talk',
    description: '',
    channelId: chan('src'),
    channelTitle: 'Source test',
    publishedAt: '2026-12-12T10:00:00Z',
    durationS: 3600,
    categoryId: 27,
    audioLanguage: 'en',
    liveBroadcastContent: 'none',
    liveOrUpcoming: false,
    embeddable: true,
    privacyStatus: 'public',
    origin: 'priorite',
    reserve: false,
    short: false,
    source: source(),
    chapters: [],
    podcastUrl: null,
    transcript: null,
    ...over,
  };
}

export const RULES: AssembleRules = {
  min: 4,
  max: 8,
  maxParChaine: 2,
  maxParCategorie: 3,
  minCourtes: 4,
  dureeCourteS: 45 * 60,
  minParEnvie: 3,
  minFrancaisParPilier: 1,
};

/** A varied pool of `n` distinct videos per pillar, each on its own channel. */
export function pool(nPerPilier: number, opts: { prefix?: string; score?: number } = {}): Video[] {
  const cats = cfg().vocab.categoriesByPilier;
  const out: Video[] = [];
  for (const p of ['impact', 'monde', 'interieur'] as const) {
    for (let i = 0; i < nPerPilier; i++) {
      const id = vid(`${opts.prefix ?? ''}${p.slice(0, 2)}${i}`);
      out.push(
        video({
          id,
          pilier: p,
          categorie: cats[p][i % cats[p].length]!,
          score: (opts.score ?? 9) - i * 0.1,
          duree_s: i % 2 === 0 ? 30 * 60 : 90 * 60,
          langue: i === 3 ? 'fr' : 'en',
          envies: [cfg().vocab.envies[i % cfg().vocab.envies.length]!],
        }),
      );
    }
  }
  return out;
}

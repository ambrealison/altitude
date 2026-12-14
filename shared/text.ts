// Pure text helpers shared by the pipeline and the app.
import type { z } from 'zod';
import type { Chapitre } from './schema.ts';

type Chapter = z.infer<typeof Chapitre>;

// En dash and em dash, built from code points (they are banned as literals in this repo).
const DASHES = String.fromCharCode(0x2013, 0x2014);
const TIMESTAMP = new RegExp(
  `^(?:\\(|\\[)?((?:\\d{1,2}:)?\\d{1,2}:\\d{2})(?:\\)|\\])?\\s*[-:.|)${DASHES}]?\\s*(.+)$`,
);
const LEADING_SEPARATORS = new RegExp(`^[-:|.\\s${DASHES}]+`);

/** Parse "h:mm:ss" or "m:ss" into seconds. */
export function parseTimestamp(ts: string): number {
  const parts = ts.split(':').map((p) => Number.parseInt(p, 10));
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/** Format seconds as "h:mm:ss" or "m:ss". */
export function formatTimestamp(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * Extract chapters from a YouTube description: lines that start with a timestamp.
 * Follows YouTube's own rules: first chapter at 0:00, at least 3 chapters, increasing times.
 */
export function extractChapters(description: string, durationS?: number): Chapter[] {
  const chapters: Chapter[] = [];
  for (const raw of description.split(/\r?\n/)) {
    const line = raw.trim();
    const m = TIMESTAMP.exec(line);
    if (!m) continue;
    const debut = parseTimestamp(m[1]!);
    const titre = m[2]!.replace(LEADING_SEPARATORS, '').trim();
    if (!titre) continue;
    if (durationS !== undefined && debut >= durationS) continue;
    const prev = chapters.at(-1);
    if (prev && debut <= prev.debut_s) continue;
    chapters.push({ debut_s: debut, titre });
  }
  if (chapters.length < 3 || chapters[0]!.debut_s !== 0) return [];
  return chapters;
}

/** First Apple Podcasts or Spotify link found in a description, if any. */
export function extractPodcastUrl(description: string): string | null {
  const urls = description.match(/https?:\/\/[^\s)>\]"']+/g) ?? [];
  const pick = (host: string) => urls.find((u) => u.includes(host));
  const url = pick('podcasts.apple.com') ?? pick('open.spotify.com/episode') ?? pick('open.spotify.com/show');
  if (!url) return null;
  // Drop share-tracking parameters (Spotify `si`, Apple `uo`) and trailing punctuation.
  const clean = new URL(url.replace(/[.,;]+$/, ''));
  clean.searchParams.delete('si');
  clean.searchParams.delete('uo');
  return clean.toString();
}

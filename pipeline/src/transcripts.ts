// Steps 5 and 6: chapters and podcast links from descriptions (shared/text.ts), and a
// best-effort transcript with a short timeout. YouTube often blocks datacenter IPs: a failed
// transcript is normal and never blocks the run.
import { sanitizeDashes } from '../../shared/schema.ts';
import { extractChapters, extractPodcastUrl } from '../../shared/text.ts';
import type { Candidate, Chapter, TranscriptWindow } from './types.ts';
import { mapPool } from './util.ts';
import type { FetchLike } from './youtube.ts';

export function chaptersOf(description: string, durationS: number): Chapter[] {
  return extractChapters(description, durationS).map((c) => ({ ...c, titre: sanitizeDashes(c.titre) }));
}

/** Fill chapters and podcast links in place. */
export function addChaptersAndPodcasts(cands: Candidate[]): { chapters: number; podcasts: number } {
  let chapters = 0;
  let podcasts = 0;
  for (const c of cands) {
    c.chapters = chaptersOf(c.description, c.durationS);
    try {
      c.podcastUrl = extractPodcastUrl(c.description);
    } catch {
      c.podcastUrl = null;
    }
    if (c.chapters.length) chapters++;
    if (c.podcastUrl) podcasts++;
  }
  return { chapters, podcasts };
}

interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

/** Caption tracks listed in a watch page's player response, or [] if none are found. */
export function captionTracks(html: string): CaptionTrack[] {
  const m = /"captionTracks":(\[.*?\])/s.exec(html);
  if (!m) return [];
  try {
    const tracks = JSON.parse(m[1]!) as CaptionTrack[];
    return tracks.filter((t) => typeof t.baseUrl === 'string' && typeof t.languageCode === 'string');
  } catch {
    return [];
  }
}

/** Prefer a manual track in the video's language, then an automatic one, then any. */
export function pickTrack(tracks: CaptionTrack[], lang: string | null): CaptionTrack | null {
  const inLang = tracks.filter((t) => !lang || t.languageCode.toLowerCase().startsWith(lang));
  return (
    inLang.find((t) => t.kind !== 'asr') ??
    inLang[0] ??
    tracks.find((t) => t.kind !== 'asr') ??
    tracks[0] ??
    null
  );
}

interface Json3 {
  events?: Array<{ tStartMs?: number; segs?: Array<{ utf8?: string }> }>;
}

/** Parse a json3 timed-text document into (start, text) segments. */
export function parseJson3(body: Json3): TranscriptWindow[] {
  const out: TranscriptWindow[] = [];
  for (const e of body.events ?? []) {
    const texte = (e.segs ?? [])
      .map((s) => s.utf8 ?? '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!texte || e.tStartMs === undefined) continue;
    out.push({ debut_s: Math.floor(e.tStartMs / 1000), texte });
  }
  return out;
}

/**
 * Compress segments into about `windows` evenly spaced windows of a few words each. The
 * window starts are the only timestamps the curator may use for a best passage.
 */
export function windowsOf(
  segments: TranscriptWindow[],
  durationS: number,
  windows = 24,
  chars = 110,
): TranscriptWindow[] {
  if (!segments.length || durationS <= 0) return [];
  const step = Math.max(30, Math.floor(durationS / windows));
  const out: TranscriptWindow[] = [];
  let i = 0;
  for (let t = 0; t < durationS; t += step) {
    while (i < segments.length && segments[i]!.debut_s < t) i++;
    const start = segments[i];
    if (!start || start.debut_s >= t + step) continue;
    let texte = '';
    for (let j = i; j < segments.length && segments[j]!.debut_s < t + step && texte.length < chars; j++) {
      texte += `${segments[j]!.texte} `;
    }
    out.push({ debut_s: start.debut_s, texte: sanitizeDashes(texte.trim().slice(0, chars)) });
  }
  return out;
}

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export async function fetchTranscript(
  c: Pick<Candidate, 'id' | 'audioLanguage' | 'durationS'>,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 6000,
): Promise<TranscriptWindow[] | null> {
  try {
    const page = await fetchImpl(`https://www.youtube.com/watch?v=${c.id}&hl=en`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!page.ok) return null;
    const track = pickTrack(captionTracks(await page.text()), c.audioLanguage);
    if (!track) return null;
    const url = new URL(track.baseUrl.replace(/\\u0026/g, '&'));
    url.searchParams.set('fmt', 'json3');
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trim()) return null;
    const windows = windowsOf(parseJson3(JSON.parse(text) as Json3), c.durationS);
    return windows.length ? windows : null;
  } catch {
    return null;
  }
}

/**
 * Try transcripts for up to `max` candidates without chapters, within an overall time budget.
 * Candidates left when the budget runs out are simply skipped.
 */
export async function addTranscripts(
  cands: Candidate[],
  opts: { max?: number; budgetMs?: number; fetchImpl?: FetchLike } = {},
): Promise<{ tried: number; obtained: number }> {
  const targets = cands.filter((c) => c.chapters.length === 0).slice(0, opts.max ?? 30);
  const deadline = Date.now() + (opts.budgetMs ?? 45_000);
  let tried = 0;
  let obtained = 0;
  await mapPool(targets, 4, async (c) => {
    if (Date.now() > deadline) return;
    tried++;
    const t = await fetchTranscript(c, opts.fetchImpl);
    if (t) {
      c.transcript = t;
      obtained++;
    }
  });
  return { tried, obtained };
}

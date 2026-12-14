// Step 3: enrich leads with videos.list (batches of 50, 1 unit each): duration, category,
// language, description, embeddability, live status.
import type { ActiveSource, Candidate, Lead } from './types.ts';
import { type ApiVideo, isoDurationToSeconds } from './youtube.ts';

/** Normalise a YouTube language tag: 'fr-FR' -> 'fr', 'en-GB' -> 'en', 'zxx' -> 'zxx'. */
export function languageOf(tag: string | undefined | null): string | null {
  if (!tag) return null;
  const base = tag.toLowerCase().split(/[-_]/)[0] ?? '';
  return base || null;
}

export function toCandidate(lead: Lead, v: ApiVideo, source: ActiveSource | null): Candidate {
  const live = v.snippet.liveBroadcastContent ?? 'none';
  const lsd = v.liveStreamingDetails;
  // A live or premiere that has not ended yet: scheduled or started, without an end time.
  const pendingLive = Boolean(lsd && (lsd.scheduledStartTime || lsd.actualStartTime) && !lsd.actualEndTime);
  const metaLang = languageOf(v.snippet.defaultAudioLanguage) ?? languageOf(v.snippet.defaultLanguage);
  const categoryId = v.snippet.categoryId ? Number.parseInt(v.snippet.categoryId, 10) : null;
  return {
    id: v.id,
    title: v.snippet.title,
    description: v.snippet.description ?? '',
    channelId: v.snippet.channelId,
    channelTitle: v.snippet.channelTitle,
    publishedAt: v.snippet.publishedAt,
    durationS: isoDurationToSeconds(v.contentDetails.duration),
    categoryId: Number.isNaN(categoryId) ? null : categoryId,
    audioLanguage: metaLang ?? source?.entry.langue ?? null,
    liveBroadcastContent: live,
    liveOrUpcoming: live === 'live' || live === 'upcoming' || pendingLive,
    embeddable: v.status.embeddable === true,
    privacyStatus: v.status.privacyStatus ?? 'public',
    origin: lead.origin,
    reserve: lead.reserve,
    short: lead.short,
    source,
    chapters: [],
    podcastUrl: null,
    transcript: null,
  };
}

/**
 * Join leads with the API response. Leads absent from the response (deleted, private) are
 * dropped: nothing reaches the edition without having been returned by the API in this run.
 */
export function enrich(
  leads: Lead[],
  api: Map<string, ApiVideo>,
  sourceOf: (channelId: string) => ActiveSource | null,
): { candidates: Candidate[]; missing: number } {
  const candidates: Candidate[] = [];
  let missing = 0;
  for (const lead of leads) {
    const v = api.get(lead.id);
    if (!v) {
      missing++;
      continue;
    }
    candidates.push(toCandidate(lead, v, sourceOf(v.snippet.channelId)));
  }
  return { candidates, missing };
}

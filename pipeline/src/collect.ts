// Step 1: collect recent uploads of known channels through their public RSS feeds (no quota),
// falling back to playlistItems.list (1 unit) when a feed fails.
import type { Origin, SourceEntry } from './config.ts';
import type { Overrides } from './feedback.ts';
import type { ActiveSource, Lead } from './types.ts';
import { mapPool } from './util.ts';
import type { FeedEntry, UploadItem } from './youtube.ts';

const DAY_MS = 86_400_000;

/**
 * Channels to collect from: the requested levels, with a resolved channel_id, not excluded by
 * an override written from feedback.
 */
export function activeSources(
  sources: SourceEntry[],
  overrides: Overrides,
  levels: readonly Origin[],
): { active: ActiveSource[]; missingId: string[]; excludedByFeedback: number } {
  const active: ActiveSource[] = [];
  const missingId: string[] = [];
  let excludedByFeedback = 0;
  for (const entry of sources) {
    if (!(levels as readonly string[]).includes(entry.niveau)) continue;
    if (!entry.channel_id) {
      missingId.push(entry.nom);
      continue;
    }
    const o = overrides.chaines[entry.channel_id];
    if (o?.niveau === 'exclue') {
      excludedByFeedback++;
      continue;
    }
    active.push({
      entry,
      channelId: entry.channel_id,
      level: entry.niveau as Origin,
      confiance: o?.confiance ?? 0,
    });
  }
  return { active, missingId, excludedByFeedback };
}

export interface CollectDeps {
  now: Date;
  windowDays: number;
  priorityWindowDays: number;
  fetchFeed: (channelId: string) => Promise<FeedEntry[]>;
  /** playlistItems.list fallback; absent in tests that only exercise the feed. */
  uploads?: (channelId: string) => Promise<UploadItem[]>;
  concurrency?: number;
}

export interface CollectResult {
  leads: Lead[];
  feedFailures: number;
  fallbacks: number;
  failedChannels: string[];
}

/**
 * Leads within `windowDays` are fresh; priority-channel leads up to `priorityWindowDays` are
 * kept as a reserve that only fills a pillar short of fresh content.
 */
export async function collect(active: ActiveSource[], deps: CollectDeps): Promise<CollectResult> {
  const fresh = deps.now.getTime() - deps.windowDays * DAY_MS;
  const reserveLimit = deps.now.getTime() - deps.priorityWindowDays * DAY_MS;
  let feedFailures = 0;
  let fallbacks = 0;
  const failedChannels: string[] = [];

  const perChannel = await mapPool(active, deps.concurrency ?? 8, async (src) => {
    let items: Array<{ id: string; publishedAt: string; short: boolean }>;
    try {
      items = await deps.fetchFeed(src.channelId);
    } catch {
      feedFailures++;
      if (!deps.uploads) {
        failedChannels.push(src.entry.nom);
        return [];
      }
      try {
        items = (await deps.uploads(src.channelId)).map((u) => ({ ...u, short: false }));
        fallbacks++;
      } catch {
        failedChannels.push(src.entry.nom);
        return [];
      }
    }
    const leads: Lead[] = [];
    for (const it of items) {
      const t = Date.parse(it.publishedAt);
      if (Number.isNaN(t)) continue;
      if (t >= fresh) {
        leads.push({ id: it.id, origin: src.level, reserve: false, short: it.short });
      } else if (src.level === 'priorite' && t >= reserveLimit) {
        leads.push({ id: it.id, origin: src.level, reserve: true, short: it.short });
      }
    }
    return leads;
  });

  const seen = new Set<string>();
  const leads: Lead[] = [];
  for (const l of perChannel.flat()) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    leads.push(l);
  }
  return { leads, feedFailures, fallbacks, failedChannels };
}

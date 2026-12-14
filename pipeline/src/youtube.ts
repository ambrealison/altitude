// YouTube Data API v3 client with quota accounting, and the public RSS feed reader.
// The API key never appears in errors or logs: request URLs are never printed.
import { XMLParser } from 'fast-xml-parser';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Quota cost of each Data API method we use (units, on a 10,000 daily quota). */
export const QUOTA_COST = {
  'videos.list': 1,
  'playlistItems.list': 1,
  'channels.list': 1,
  'search.list': 100,
} as const;
export type ApiMethod = keyof typeof QUOTA_COST;

export class QuotaMeter {
  units = 0;
  readonly byMethod: Record<string, number> = {};

  add(method: ApiMethod): void {
    const cost = QUOTA_COST[method];
    this.units += cost;
    this.byMethod[method] = (this.byMethod[method] ?? 0) + cost;
  }
}

export class YouTubeError extends Error {
  readonly status: number;
  readonly reason: string | null;
  constructor(method: string, status: number, reason: string | null) {
    super(`YouTube ${method} : HTTP ${status}${reason ? ` (${reason})` : ''}`);
    this.status = status;
    this.reason = reason;
  }
}

/** Fields of a videos.list item that the pipeline reads. */
export interface ApiVideo {
  id: string;
  snippet: {
    publishedAt: string;
    channelId: string;
    channelTitle: string;
    title: string;
    description?: string;
    categoryId?: string;
    liveBroadcastContent?: string;
    defaultLanguage?: string;
    defaultAudioLanguage?: string;
    tags?: string[];
  };
  contentDetails: { duration: string };
  status: { embeddable?: boolean; privacyStatus?: string; uploadStatus?: string };
  liveStreamingDetails?: {
    actualStartTime?: string;
    actualEndTime?: string;
    scheduledStartTime?: string;
  };
  statistics?: { viewCount?: string };
}

export interface SearchHit {
  id: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
}

export interface UploadItem {
  id: string;
  publishedAt: string;
}

export interface ChannelInfo {
  id: string;
  title: string;
  description: string;
  handle: string | null;
}

const API = 'https://www.googleapis.com/youtube/v3/';
const TIMEOUT_MS = 20_000;

export class YouTubeApi {
  readonly quota: QuotaMeter;
  readonly #key: string;
  readonly #fetch: FetchLike;

  constructor(key: string, opts: { fetch?: FetchLike; quota?: QuotaMeter } = {}) {
    if (!key) throw new Error('YOUTUBE_API_KEY manquante');
    this.#key = key;
    this.#fetch = opts.fetch ?? fetch;
    this.quota = opts.quota ?? new QuotaMeter();
  }

  async #get<T>(method: ApiMethod, path: string, params: Record<string, string>): Promise<T> {
    const url = new URL(path, API);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('key', this.#key);
    this.quota.add(method);
    let res: Response;
    try {
      res = await this.#fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      // Network errors from fetch do not include the URL, but keep only the error name to be safe.
      throw new Error(`YouTube ${method} : échec réseau (${(err as Error).name})`);
    }
    if (!res.ok) {
      let reason: string | null = null;
      try {
        const body = (await res.json()) as { error?: { errors?: Array<{ reason?: string }> } };
        reason = body.error?.errors?.[0]?.reason ?? null;
      } catch {
        // Body is not JSON: keep the status only.
      }
      throw new YouTubeError(method, res.status, reason);
    }
    return (await res.json()) as T;
  }

  /** videos.list in batches of 50 ids (1 unit per batch). Unknown or private ids are simply absent. */
  async videos(ids: string[]): Promise<Map<string, ApiVideo>> {
    const out = new Map<string, ApiVideo>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 50) {
      const batch = unique.slice(i, i + 50);
      const body = await this.#get<{ items?: ApiVideo[] }>('videos.list', 'videos', {
        part: 'snippet,contentDetails,status,liveStreamingDetails,statistics',
        id: batch.join(','),
        maxResults: '50',
      });
      for (const item of body.items ?? []) out.set(item.id, item);
    }
    return out;
  }

  /** Latest uploads of a channel through its uploads playlist (1 unit). */
  async uploads(channelId: string, maxResults = 20): Promise<UploadItem[]> {
    const playlistId = `UU${channelId.slice(2)}`;
    const body = await this.#get<{
      items?: Array<{ contentDetails?: { videoId?: string; videoPublishedAt?: string } }>;
    }>('playlistItems.list', 'playlistItems', {
      part: 'contentDetails',
      playlistId,
      maxResults: String(maxResults),
    });
    const out: UploadItem[] = [];
    for (const it of body.items ?? []) {
      const id = it.contentDetails?.videoId;
      const publishedAt = it.contentDetails?.videoPublishedAt;
      if (id && publishedAt) out.push({ id, publishedAt });
    }
    return out;
  }

  /** channels.list?forHandle= (1 unit). Null when the handle does not resolve. */
  async channelByHandle(handle: string): Promise<ChannelInfo | null> {
    const body = await this.#get<{ items?: RawChannel[] }>('channels.list', 'channels', {
      part: 'snippet',
      forHandle: handle.startsWith('@') ? handle : `@${handle}`,
    });
    const item = body.items?.[0];
    return item ? toChannelInfo(item) : null;
  }

  /** channels.list by id, 50 per call (1 unit per call). */
  async channels(ids: string[]): Promise<Map<string, ChannelInfo>> {
    const out = new Map<string, ChannelInfo>();
    for (let i = 0; i < ids.length; i += 50) {
      const body = await this.#get<{ items?: RawChannel[] }>('channels.list', 'channels', {
        part: 'snippet',
        id: ids.slice(i, i + 50).join(','),
        maxResults: '50',
      });
      for (const item of body.items ?? []) out.set(item.id, toChannelInfo(item));
    }
    return out;
  }

  /** search.list for long videos (100 units). */
  async search(opts: {
    q: string;
    relevanceLanguage?: string;
    publishedAfter?: string;
    maxResults: number;
    order?: 'relevance' | 'date' | 'viewCount';
  }): Promise<SearchHit[]> {
    const params: Record<string, string> = {
      part: 'snippet',
      type: 'video',
      videoDuration: 'long',
      q: opts.q,
      maxResults: String(opts.maxResults),
      order: opts.order ?? 'relevance',
    };
    if (opts.relevanceLanguage) params.relevanceLanguage = opts.relevanceLanguage;
    if (opts.publishedAfter) params.publishedAfter = opts.publishedAfter;
    const body = await this.#get<{
      items?: Array<{
        id?: { videoId?: string };
        snippet?: { channelId?: string; channelTitle?: string; publishedAt?: string };
      }>;
    }>('search.list', 'search', params);
    const out: SearchHit[] = [];
    for (const it of body.items ?? []) {
      const id = it.id?.videoId;
      if (!id || !it.snippet?.channelId) continue;
      out.push({
        id,
        channelId: it.snippet.channelId,
        channelTitle: it.snippet.channelTitle ?? '',
        publishedAt: it.snippet.publishedAt ?? '',
      });
    }
    return out;
  }
}

interface RawChannel {
  id: string;
  snippet?: { title?: string; description?: string; customUrl?: string };
}

function toChannelInfo(item: RawChannel): ChannelInfo {
  return {
    id: item.id,
    title: item.snippet?.title ?? '',
    description: item.snippet?.description ?? '',
    handle: item.snippet?.customUrl ?? null,
  };
}

/** ISO 8601 duration (PT1H2M3S, P1DT2H) to seconds. Returns 0 for P0D (upcoming lives). */
export function isoDurationToSeconds(iso: string): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (!m) return 0;
  const [, d, h, mi, s] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(mi ?? 0) * 60 + Math.round(Number(s ?? 0));
}

// ---------- RSS ----------

export interface FeedEntry {
  id: string;
  channelId: string;
  title: string;
  publishedAt: string;
  /** The feed links Shorts to /shorts/<id>: a reliable Shorts marker. */
  short: boolean;
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => name === 'entry' || name === 'link',
});

export function feedUrl(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
}

/** Parse a channel's Atom feed. Throws on malformed XML. */
export function parseFeed(text: string): FeedEntry[] {
  const doc = xml.parse(text) as { feed?: { entry?: Array<Record<string, unknown>> } };
  if (!doc.feed) throw new Error('flux RSS illisible');
  const out: FeedEntry[] = [];
  for (const e of doc.feed.entry ?? []) {
    const id = String(e['yt:videoId'] ?? '');
    const channelId = String(e['yt:channelId'] ?? '');
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    const links = (e.link as Array<Record<string, string>> | undefined) ?? [];
    const short = links.some((l) => (l['@_href'] ?? '').includes('/shorts/'));
    const title = e.title;
    out.push({
      id,
      channelId,
      title: typeof title === 'string' ? title : String((title as { '#text'?: string })?.['#text'] ?? ''),
      publishedAt: String(e.published ?? ''),
      short,
    });
  }
  return out;
}

export async function fetchFeed(channelId: string, fetchImpl: FetchLike = fetch): Promise<FeedEntry[]> {
  const res = await fetchImpl(feedUrl(channelId), { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`flux RSS : HTTP ${res.status}`);
  return parseFeed(await res.text());
}

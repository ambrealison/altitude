import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { activeSources, collect } from '../src/collect.ts';
import { EMPTY_OVERRIDES } from '../src/feedback.ts';
import { type FetchLike, isoDurationToSeconds, parseFeed, YouTubeApi, YouTubeError } from '../src/youtube.ts';
import { cfg, chan } from './helpers.ts';

const FEED = readFileSync(join(import.meta.dirname, 'fixtures', 'feed.xml'), 'utf8');

describe('YouTube helpers', () => {
  it('converts ISO 8601 durations to seconds', () => {
    expect(isoDurationToSeconds('PT1H2M3S')).toBe(3723);
    expect(isoDurationToSeconds('PT59M')).toBe(3540);
    expect(isoDurationToSeconds('PT45S')).toBe(45);
    expect(isoDurationToSeconds('P1DT2H')).toBe(93600);
    expect(isoDurationToSeconds('P0D')).toBe(0);
    expect(isoDurationToSeconds('garbage')).toBe(0);
  });

  it('parses the RSS feed, flags Shorts and keeps numeric-looking ids as strings', () => {
    const entries = parseFeed(FEED);
    expect(entries.map((e) => e.id)).toEqual(['tLong______', 'tShort_____', '12345678901']);
    expect(entries[0]).toMatchObject({ title: 'A long conversation & more', short: false });
    expect(entries[1]!.short).toBe(true);
    expect(() => parseFeed('<html></html>')).toThrow();
  });
});

describe('Data API client', () => {
  function fakeFetch(handler: (url: URL) => { status?: number; body: unknown }) {
    const urls: URL[] = [];
    const f: FetchLike = async (input) => {
      const url = new URL(String(input));
      urls.push(url);
      const r = handler(url);
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    };
    return { f, urls };
  }

  it('counts quota: 1 unit per 50 ids for videos.list, 100 per search, 1 per channels and playlist call', async () => {
    const { f, urls } = fakeFetch(() => ({ body: { items: [] } }));
    const api = new YouTubeApi('test-key', { fetch: f });
    await api.videos(Array.from({ length: 120 }, (_, i) => `id${String(i).padStart(9, '0')}`));
    expect(api.quota.units).toBe(3);
    await api.search({ q: 'jhana meditation', maxResults: 15 });
    expect(api.quota.units).toBe(103);
    await api.channelByHandle('@x');
    await api.uploads(chan('u'));
    expect(api.quota.units).toBe(105);
    expect(api.quota.byMethod).toEqual({
      'videos.list': 3,
      'search.list': 100,
      'channels.list': 1,
      'playlistItems.list': 1,
    });
    const search = urls.find((u) => u.pathname.endsWith('/search'))!;
    expect(search.searchParams.get('videoDuration')).toBe('long');
    expect(search.searchParams.get('type')).toBe('video');
    expect(urls.find((u) => u.pathname.endsWith('/playlistItems'))!.searchParams.get('playlistId')).toBe(
      `UU${chan('u').slice(2)}`,
    );
  });

  it('never puts the key in error messages', async () => {
    const { f } = fakeFetch(() => ({
      status: 403,
      body: { error: { errors: [{ reason: 'quotaExceeded' }] } },
    }));
    const api = new YouTubeApi('super-secret-key', { fetch: f });
    const err = await api.videos(['abcdefghijk']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YouTubeError);
    expect((err as YouTubeError).reason).toBe('quotaExceeded');
    expect(String((err as Error).message)).not.toContain('super-secret-key');
  });
});

describe('collection', () => {
  it('keeps the 7-day window, a 30-day reserve for priority channels, and falls back to the API', async () => {
    const sources = [
      { nom: 'P', niveau: 'priorite' as const, pilier: 'impact' as const, channel_id: chan('p') },
      { nom: 'C', niveau: 'confiance' as const, pilier: 'monde' as const, channel_id: chan('c') },
      { nom: 'F', niveau: 'confiance' as const, pilier: 'monde' as const, channel_id: chan('f') },
      { nom: 'X', niveau: 'priorite' as const, pilier: 'impact' as const, channel_id: chan('x') },
      { nom: 'N', niveau: 'confiance' as const, pilier: 'monde' as const },
    ];
    const overrides = {
      schema: 1 as const,
      chaines: { [chan('x')]: { confiance: -4, niveau: 'exclue' as const } },
    };
    const { active, missingId, excludedByFeedback } = activeSources(sources, overrides, [
      'priorite',
      'confiance',
    ]);
    expect(active.map((s) => s.entry.nom)).toEqual(['P', 'C', 'F']);
    expect(missingId).toEqual(['N']);
    expect(excludedByFeedback).toBe(1);

    const r = await collect(active, {
      now: new Date('2026-12-14T05:00:00Z'),
      windowDays: 7,
      priorityWindowDays: 30,
      fetchFeed: async (id) => {
        if (id === chan('f')) throw new Error('feed down');
        return parseFeed(
          FEED.replaceAll('tLong', id === chan('p') ? 'pLong' : 'cLong').replaceAll(
            '12345678901',
            id === chan('p') ? 'p2345678901' : 'c2345678901',
          ),
        );
      },
      uploads: async () => [{ id: 'fUpload____', publishedAt: '2026-12-13T00:00:00Z' }],
    });
    const byId = Object.fromEntries(r.leads.map((l) => [l.id, l]));
    expect(byId.pLong______).toMatchObject({ origin: 'priorite', reserve: false });
    expect(byId.p2345678901).toMatchObject({ reserve: true });
    expect(byId.c2345678901).toBeUndefined();
    expect(byId.tShort_____).toMatchObject({ short: true });
    expect(byId.fUpload____).toMatchObject({ origin: 'confiance' });
    expect(r.feedFailures).toBe(1);
    expect(r.fallbacks).toBe(1);
    expect(EMPTY_OVERRIDES.chaines).toEqual({});
    expect(cfg().sources.length).toBeGreaterThan(0);
  });
});

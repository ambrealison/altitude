import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Edition, type Video } from '../../shared/schema.ts';
import {
  addWatch,
  allDone,
  balance,
  categoryCounts,
  fitsTime,
  isFiltering,
  NO_FILTERS,
  pruneCategories,
  rank,
} from './logic.ts';

const edition = Edition.parse(
  JSON.parse(readFileSync(join(import.meta.dirname, '../../data/editions/2026-12-14.json'), 'utf8')),
);
const prefs = { minDurationMin: 20, langues: ['fr', 'en'] as Array<'fr' | 'en'> };
const base = { prefs, statuses: {}, now: new Date('2026-12-14T10:00:00') };

function video(overrides: Partial<Video>): Video {
  return { ...edition.videos[0]!, ...overrides };
}

describe('time filter', () => {
  it('accepts a video within the bucket tolerance', () => {
    expect(fitsTime(video({ duree_s: 23 * 60 }), 20).fits).toBe(true);
    expect(fitsTime(video({ duree_s: 30 * 60 }), 20).fits).toBe(false);
  });
  it('accepts a long video through its best passage', () => {
    const v = video({ duree_s: 7200, meilleur_passage: { debut_s: 2050, fin_s: 3130, raison: 'x' } });
    expect(fitsTime(v, 20)).toEqual({ fits: true, viaPassage: true });
  });
  it('has no limit for "Sans limite"', () => {
    expect(fitsTime(video({ duree_s: 99999 }), 'tout').fits).toBe(true);
  });
});

describe('rank', () => {
  it('returns the whole edition with no filters', () => {
    expect(isFiltering(NO_FILTERS)).toBe(false);
    expect(rank(edition.videos, NO_FILTERS, base)).toHaveLength(edition.videos.length);
  });
  it('filters by envie and sorts by number of matches', () => {
    const r = rank(edition.videos, { ...NO_FILTERS, envies: ['ralentir', 'ecouter'] }, base);
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.match > 0)).toBe(true);
    for (let i = 1; i < r.length; i++) expect(r[i - 1]!.match).toBeGreaterThanOrEqual(r[i]!.match);
  });
  it('filters by pillar and category', () => {
    const r = rank(edition.videos, { ...NO_FILTERS, piliers: ['interieur'], categories: ['sagesse'] }, base);
    expect(r.map((x) => x.video.id).sort()).toEqual(['-6ul7qHkICQ', '5KqVDbEzSus']);
  });
  it('hides dismissed videos and puts seen ones last', () => {
    const statuses = { 'Pi-lW1DWd3s': 'ecarte' as const, 'VNVGWx-c1U8': 'vu' as const };
    const r = rank(edition.videos, NO_FILTERS, { ...base, statuses });
    expect(r.find((x) => x.video.id === 'Pi-lW1DWd3s')).toBeUndefined();
    expect(r.at(-1)!.video.id).toBe('VNVGWx-c1U8');
  });
  it('respects the minimum duration and languages', () => {
    const r = rank(edition.videos, NO_FILTERS, { ...base, prefs: { minDurationMin: 20, langues: ['fr'] } });
    expect(r.every((x) => x.video.langue === 'fr')).toBe(true);
    const long = rank(edition.videos, NO_FILTERS, { ...base, prefs: { minDurationMin: 60, langues: [] } });
    expect(long.every((x) => x.video.duree_s >= 3600)).toBe(true);
  });
  it('does not put intense content first in the evening', () => {
    const evening = new Date('2026-12-14T22:00:00');
    const r = rank(
      edition.videos,
      { ...NO_FILTERS, piliers: ['impact'], categories: ['elevage'] },
      { ...base, now: evening },
    );
    expect(r[0]!.video.intense).toBe(false);
    expect(r.at(-1)!.video.intense).toBe(true);
  });
});

describe('categories', () => {
  it('counts categories of the chosen pillars only', () => {
    const counts = categoryCounts(edition.videos, ['monde'], { prefs, statuses: {} });
    expect(counts.get('ia')?.count).toBe(4);
    expect(counts.get('batisseurs')?.count).toBe(2);
    expect(counts.has('elevage')).toBe(false);
  });
  it('drops categories that no longer belong to the chosen pillars', () => {
    const f = pruneCategories(
      { ...NO_FILTERS, piliers: ['monde'], categories: ['ia', 'elevage'] },
      edition.videos,
    );
    expect(f.categories).toEqual(['ia']);
  });
});

describe('end of edition', () => {
  it('is done when everything is seen or dismissed', () => {
    const statuses = Object.fromEntries(
      edition.videos.map((v, i) => [v.id, i % 2 ? 'vu' : 'ecarte'] as const),
    );
    expect(allDone(edition.videos, statuses)).toBe(true);
    expect(allDone(edition.videos, {})).toBe(false);
  });
});

describe('balance', () => {
  it('computes shares over 30 days and names the under-represented pillar', () => {
    let log = addWatch([], '2026-12-10', 'impact', 3600);
    log = addWatch(log, '2026-12-11', 'monde', 3600);
    log = addWatch(log, '2026-12-11', 'monde', 600);
    log = addWatch(log, '2026-12-12', 'interieur', 300);
    log = addWatch(log, '2026-10-01', 'interieur', 99999);
    const b = balance(log, new Date('2026-12-14T10:00:00Z'));
    expect(b.parPilier.monde).toBe(4200);
    expect(b.parPilier.interieur).toBe(300);
    expect(b.phrase).toContain('Intériorité');
  });
  it('says when there is too little data', () => {
    expect(balance([], new Date()).phrase).toContain('trop peu');
  });
});

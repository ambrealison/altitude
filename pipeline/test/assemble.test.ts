import { describe, expect, it } from 'vitest';
import { PILIERS, type Video } from '../../shared/schema.ts';
import { type AssembleInput, assemble, quotas, thinPillars } from '../src/assemble.ts';
import { cfg, chan, libraryVideo, pool, RULES, vid, video } from './helpers.ts';

function input(over: Partial<AssembleInput>): AssembleInput {
  return {
    fresh: [],
    reserve: [],
    library: [],
    excluded: new Set(),
    taille: 18,
    envies: cfg().vocab.envies,
    rules: RULES,
    ...over,
  };
}

const perPilier = (videos: Video[]) =>
  Object.fromEntries(PILIERS.map((p) => [p, videos.filter((v) => v.pilier === p).length]));

describe('assembly', () => {
  it('computes per-pillar quotas within 4 to 8', () => {
    expect(quotas(18, RULES)).toEqual({ impact: 6, monde: 6, interieur: 6 });
    expect(quotas(20, RULES)).toEqual({ impact: 7, monde: 7, interieur: 6 });
    expect(quotas(24, RULES)).toEqual({ impact: 8, monde: 8, interieur: 8 });
    expect(quotas(15, RULES)).toEqual({ impact: 5, monde: 5, interieur: 5 });
  });

  it('fills the requested size with a third per pillar', () => {
    const r = assemble(input({ fresh: pool(10) }));
    expect(r.videos).toHaveLength(18);
    expect(perPilier(r.videos)).toEqual({ impact: 6, monde: 6, interieur: 6 });
    const r24 = assemble(input({ fresh: pool(10), taille: 24 }));
    expect(r24.videos).toHaveLength(24);
    for (const n of Object.values(perPilier(r24.videos))) {
      expect(n).toBeGreaterThanOrEqual(4);
      expect(n).toBeLessThanOrEqual(8);
    }
  });

  it('keeps at most 2 videos per channel', () => {
    const fresh = pool(10).map((v) => (v.pilier === 'impact' ? { ...v, chaine_id: chan('same') } : v));
    const r = assemble(input({ fresh }));
    expect(r.videos.filter((v) => v.chaine_id === chan('same'))).toHaveLength(2);
  });

  it('keeps at most 3 videos per category within a pillar', () => {
    const fresh = pool(10).map((v) => (v.pilier === 'monde' ? { ...v, categorie: 'ia' } : v));
    const r = assemble(input({ fresh }));
    expect(r.videos.filter((v) => v.pilier === 'monde' && v.categorie === 'ia')).toHaveLength(3);
    expect(r.shortfalls.some((s) => s.includes('monde'))).toBe(true);
  });

  it('includes at least 4 videos of 45 minutes or less, swapping lower-ranked long ones', () => {
    const fresh = pool(10).map((v, i) => ({ ...v, duree_s: i % 10 === 9 ? 30 * 60 : 100 * 60 }));
    const r = assemble(input({ fresh }));
    expect(r.videos.filter((v) => v.duree_s <= 45 * 60).length).toBeGreaterThanOrEqual(3);
    const many = pool(10).map((v, i) => ({ ...v, duree_s: i % 2 ? 30 * 60 : 100 * 60, score: 9 - (i % 2) }));
    const r2 = assemble(input({ fresh: many }));
    expect(r2.videos.filter((v) => v.duree_s <= 45 * 60).length).toBeGreaterThanOrEqual(4);
  });

  it('includes a French video per pillar when one passed the threshold', () => {
    const fresh = pool(10).map((v) => ({ ...v, langue: 'en' as const }));
    const fr = video({ id: vid('fr'), pilier: 'interieur', categorie: 'sagesse', langue: 'fr', score: 7.1 });
    const r = assemble(input({ fresh: [...fresh, fr] }));
    expect(r.videos.some((v) => v.id === fr.id)).toBe(true);
    expect(perPilier(r.videos).interieur).toBe(6);
  });

  it('aims for 3 videos per envie when the content allows', () => {
    const fresh = pool(10).map((v) => ({ ...v, envies: ['comprendre'] }));
    const ralentir = [0, 1, 2].map((i) =>
      video({
        id: vid(`r${i}`),
        pilier: 'interieur',
        categorie: 'meditation',
        envies: ['ralentir'],
        score: 7,
      }),
    );
    const r = assemble(input({ fresh: [...fresh, ...ralentir] }));
    expect(r.videos.filter((v) => v.envies.includes('ralentir'))).toHaveLength(3);
  });

  it('fills a thin pillar with older priority videos, then the library, never other pillars', () => {
    const fresh = pool(10).filter((v) => v.pilier !== 'interieur' || v.id === vid('in0'));
    const reserve = [video({ id: vid('old1'), pilier: 'interieur', categorie: 'meditation', score: 7.5 })];
    const library = [
      libraryVideo({ id: vid('lib1'), pilier: 'interieur', categorie: 'sagesse' }),
      libraryVideo({ id: vid('lib2'), pilier: 'interieur', categorie: 'compassion' }),
      libraryVideo({ id: vid('lib3'), pilier: 'impact', categorie: 'ea' }),
      libraryVideo({ id: vid('libX'), pilier: 'interieur', categorie: 'experiences' }),
    ];
    const r = assemble(input({ fresh, reserve, library, excluded: new Set([vid('libX')]) }));
    const counts = perPilier(r.videos);
    expect(counts.impact).toBe(6);
    expect(counts.monde).toBe(6);
    expect(counts.interieur).toBe(4);
    expect(r.filledFromReserve).toBe(1);
    expect(r.filledFromLibrary).toBe(2);
    expect(r.videos.find((v) => v.id === vid('lib1'))?.source).toBe('bibliotheque');
    expect(r.videos.some((v) => v.id === vid('lib3'))).toBe(false);
    expect(r.videos.some((v) => v.id === vid('libX'))).toBe(false);
    expect(r.videos.find((v) => v.id === vid('lib1'))).not.toHaveProperty('pourquoi');
    expect(r.shortfalls).toContain('pilier interieur : 4 vidéos sur 6 visées');
  });

  it('detects thin pillars from fresh content alone', () => {
    const fresh = pool(10).filter((v) => v.pilier !== 'monde');
    expect(thinPillars(fresh, 18, cfg().vocab.envies, RULES)).toEqual(['monde']);
  });

  it('is deterministic and ranks by score then freshness', () => {
    const a = video({ id: vid('a'), score: 8, publiee_le: '2026-12-01' });
    const b = video({ id: vid('b'), score: 8, publiee_le: '2026-12-10' });
    const c = video({ id: vid('c'), score: 9, publiee_le: '2026-11-20' });
    const r1 = assemble(input({ fresh: [a, b, c] }));
    const r2 = assemble(input({ fresh: [c, a, b] }));
    expect(r1.videos.map((v) => v.id)).toEqual([vid('c'), vid('b'), vid('a')]);
    expect(r2.videos.map((v) => v.id)).toEqual(r1.videos.map((v) => v.id));
  });
});

import { describe, expect, it } from 'vitest';
import type { Edition } from '../../shared/schema.ts';
import { assemble } from '../src/assemble.ts';
import { type CheckContext, checkEdition, parseConfidentialTerms } from '../src/checks.ts';
import { buildEdition } from '../src/publish.ts';
import { cfg, libraryVideo, pool, RULES, vid } from './helpers.ts';

const EM = String.fromCharCode(0x2014);
const EN = String.fromCharCode(0x2013);

function edition(videos = pool(10)): Edition {
  const picked = assemble({
    fresh: videos,
    reserve: [],
    library: [],
    excluded: new Set(),
    taille: 18,
    envies: cfg().vocab.envies,
    rules: RULES,
  }).videos;
  return buildEdition({
    now: new Date('2026-12-17T04:17:00Z'),
    heuresEntreEditions: 72,
    edito: 'Un édito sobre.',
    secours: false,
    pistes: picked.slice(0, 1).map((v) => v.id),
    joker: null,
    videos: picked,
  });
}

function ctx(e: Edition, over: Partial<CheckContext> = {}): CheckContext {
  return {
    apiIds: new Set(e.videos.map((v) => v.id)),
    libraryIds: new Set(),
    vocab: cfg().vocab,
    confidentialTerms: [],
    ...over,
  };
}

describe('checks before publication', () => {
  it('accepts a valid edition', () => {
    const e = edition();
    expect(checkEdition(e, ctx(e))).toEqual([]);
  });

  it('rejects an invalid schema', () => {
    const e = edition();
    const broken = { ...e, videos: [{ ...e.videos[0], duree_s: -1 }] };
    expect(checkEdition(broken, ctx(e))[0]).toMatch(/^schéma invalide/);
  });

  it('requires at least 12 videos and 3 per pillar', () => {
    const e = edition();
    const small = { ...e, videos: e.videos.slice(0, 11) };
    expect(checkEdition(small, ctx(e)).some((p) => p.includes('au moins 12'))).toBe(true);
    const noInterieur = {
      ...e,
      videos: e.videos
        .filter((v) => v.pilier !== 'interieur')
        .concat(e.videos.filter((v) => v.pilier === 'interieur').slice(0, 2)),
    };
    expect(checkEdition(noInterieur, ctx(e)).some((p) => p.includes('pilier interieur'))).toBe(true);
  });

  it('rejects ids absent from this run’s API responses, unless they come from the library', () => {
    const e = edition();
    const unknown = e.videos[0]!.id;
    const apiIds = new Set(e.videos.slice(1).map((v) => v.id));
    expect(checkEdition(e, ctx(e, { apiIds })).some((p) => p.includes(unknown))).toBe(true);

    const lib = libraryVideo({
      id: vid('lib'),
      pilier: e.videos[0]!.pilier,
      categorie: e.videos[0]!.categorie,
    });
    const { pourquoi: _p, ...libVideo } = lib;
    const withLib = { ...e, pistes: [], videos: [libVideo, ...e.videos.slice(1)] };
    expect(checkEdition(withLib, ctx(e, { apiIds, libraryIds: new Set([lib.id]) }))).toEqual([]);
  });

  it('rejects en dashes and em dashes in any text', () => {
    const e = edition();
    expect(checkEdition({ ...e, edito: `Un fil ${EM} et un autre` }, ctx(e))).toContain(
      'tiret cadratin ou demi-cadratin dans un texte',
    );
    const v = { ...e.videos[0]!, note: `Entre 20 ${EN} 35 minutes` };
    expect(checkEdition({ ...e, videos: [v, ...e.videos.slice(1)] }, ctx(e))).toContain(
      'tiret cadratin ou demi-cadratin dans un texte',
    );
  });

  it('rejects confidential terms in curator texts, case-insensitively, without echoing them', () => {
    const terms = parseConfidentialTerms(' Projet Secret , ,Prospect X ');
    expect(terms).toEqual(['Projet Secret', 'Prospect X']);
    const e = edition();
    const v = { ...e.videos[0]!, pour_altera: 'Utile pour le PROJET SECRET.' };
    const problems = checkEdition(
      { ...e, videos: [v, ...e.videos.slice(1)] },
      ctx(e, { confidentialTerms: terms }),
    );
    expect(problems).toEqual([`${v.id} : terme confidentiel dans un texte du curateur`]);
    expect(problems.join(' ')).not.toMatch(/secret/i);
    expect(
      checkEdition({ ...e, edito: 'On parle de prospect x.' }, ctx(e, { confidentialTerms: terms })),
    ).toContain("terme confidentiel dans l'édito");
    for (const field of ['titre_sobre', 'note'] as const) {
      const w = { ...e.videos[0]!, [field]: 'Avec Prospect X dedans' };
      expect(
        checkEdition({ ...e, videos: [w, ...e.videos.slice(1)] }, ctx(e, { confidentialTerms: terms })),
      ).toHaveLength(1);
    }
  });

  it('rejects tracks and joker outside the edition, and categories outside the pillar', () => {
    const e = edition();
    expect(checkEdition({ ...e, joker: vid('nope') }, ctx(e)).some((p) => p.startsWith('joker'))).toBe(true);
    const v = { ...e.videos[0]!, pilier: 'monde' as const, categorie: 'elevage' };
    expect(
      checkEdition({ ...e, videos: [v, ...e.videos.slice(1)] }, ctx(e)).some((p) =>
        p.includes('hors du pilier'),
      ),
    ).toBe(true);
  });
});

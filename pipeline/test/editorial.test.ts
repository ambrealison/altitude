import { describe, expect, it, vi } from 'vitest';
import type { ModelCall, ModelRequest } from '../src/curate.ts';
import { checkPicks, deterministicPicks, editorial, plainEdito } from '../src/editorial.ts';
import { Journal } from '../src/util.ts';
import { cfg, vid, video } from './helpers.ts';

const vids = [
  video({ id: vid('i1'), pilier: 'impact', duree_s: 50 * 60, score: 9 }),
  video({ id: vid('i2'), pilier: 'impact', duree_s: 180 * 60, score: 9.5, envies: ['bousculer'] }),
  video({ id: vid('m1'), pilier: 'monde', categorie: 'ia', duree_s: 60 * 60, score: 8.5 }),
  video({ id: vid('n1'), pilier: 'interieur', categorie: 'sagesse', duree_s: 55 * 60, score: 8.8 }),
  video({
    id: vid('n2'),
    pilier: 'interieur',
    categorie: 'sagesse',
    duree_s: 30 * 60,
    score: 8.1,
    envies: ['bousculer'],
  }),
];

describe('editorial pass', () => {
  it('picks one track per pillar within 180 minutes and a bousculer joker outside the tracks', () => {
    const picks = deterministicPicks(vids, 180);
    expect(picks.pistes).toEqual([vid('i1'), vid('m1'), vid('n1')]);
    expect(checkPicks(picks, vids, 180)).toBeNull();
    expect(picks.joker).toBe(vid('i2'));
  });

  it('rejects tracks over the time limit, two in a pillar, or a joker without bousculer', () => {
    expect(checkPicks({ pistes: [vid('i2'), vid('m1'), vid('n1')], joker: null }, vids, 180)).toMatch(
      /trop longues/,
    );
    expect(checkPicks({ pistes: [vid('i1'), vid('i2'), vid('n1')], joker: vid('n2') }, vids, 180)).toMatch(
      /même pilier/,
    );
    expect(checkPicks({ pistes: [vid('i1'), vid('m1'), vid('n1')], joker: vid('m1') }, vids, 180)).toMatch(
      /bousculer/,
    );
  });

  it('uses the model answer when valid, and falls back to deterministic picks after one retry', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const answers: unknown[] = [
      {
        edito: `Un fil ${String.fromCharCode(0x2013)} sobre.`,
        pistes: [vid('i1'), vid('m1'), vid('n2')],
        joker: vid('i2'),
      },
    ];
    const requests: ModelRequest<unknown>[] = [];
    const call = (async (req: ModelRequest<unknown>) => {
      requests.push(req);
      const out = answers.shift() ?? { edito: 'x', pistes: [vid('i2'), vid('m1'), vid('n1')], joker: null };
      const parsed = req.schema.safeParse(out);
      return {
        output: parsed.success ? parsed.data : null,
        problem: null,
        usage: { input_tokens: 1, output_tokens: 1 },
        model: req.model,
      };
    }) as ModelCall;
    const ok = await editorial(vids, { cfg: cfg(), call, journal: new Journal(), confidentialTerms: [] });
    expect(ok.origine).toBe('modele');
    expect(ok.edito).toBe('Un fil, sobre.');
    expect(requests[0]!.model).toBe(cfg().settings.curateur.modele_edition);

    const bad = await editorial(vids, { cfg: cfg(), call, journal: new Journal(), confidentialTerms: [] });
    expect(bad.origine).toBe('deterministe');
    expect(bad.edito).toBe(plainEdito(vids, cfg()));
    expect(requests).toHaveLength(3);
  });
});

import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { Edition, Video } from '../../shared/schema.ts';
import { assemble } from '../src/assemble.ts';
import { CostTracker } from '../src/cost.ts';
import {
  type CuratorItem,
  createModelCall,
  curate,
  curatorOutputSchema,
  curatorSystem,
  HEURISTIC_EDITO,
  heuristicCurate,
  type ModelCall,
  type ModelRequest,
  ModelUnavailableError,
  threshold,
  validPassage,
} from '../src/curate.ts';
import { deterministicPicks } from '../src/editorial.ts';
import { buildEdition } from '../src/publish.ts';
import { Journal } from '../src/util.ts';
import { candidate, cfg, chan, RULES, source, vid } from './helpers.ts';

const usage = {
  input_tokens: 1000,
  output_tokens: 200,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 800,
};

function item(id: string, over: Partial<CuratorItem> = {}): CuratorItem {
  return {
    id,
    garder: true,
    raison_rejet: null,
    pilier: 'impact',
    categorie: 'elevage',
    envies: ['comprendre'],
    energie: 'moyenne',
    intense: false,
    langue: 'en',
    score: 8.4,
    titre_sobre: 'Intervenant : un sujet de fond',
    note: 'Une note fondée sur la description.',
    pour_altera: null,
    meilleur_passage: null,
    ...over,
  };
}

/** A mocked model: returns the queued outputs in order (null = invalid output). */
function mockCall(outputs: Array<unknown | null>): { call: ModelCall; requests: ModelRequest<unknown>[] } {
  const requests: ModelRequest<unknown>[] = [];
  const call = (async (req: ModelRequest<unknown>) => {
    requests.push(req);
    const next = outputs.shift() ?? null;
    if (next === null) return { output: null, problem: 'sortie invalide', usage, model: req.model };
    const parsed = req.schema.safeParse(next);
    return parsed.success
      ? { output: parsed.data, problem: null, usage, model: req.model }
      : { output: null, problem: 'sortie invalide (zod)', usage, model: req.model };
  }) as ModelCall;
  return { call, requests };
}

const quiet = () => {
  const j = new Journal();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return j;
};

describe('curator', () => {
  it('validates a mocked response and turns kept items into schema-valid videos', async () => {
    const cands = [candidate({ id: vid(1) }), candidate({ id: vid(2) })];
    const { call, requests } = mockCall([
      { videos: [item(vid(1)), item(vid(2), { garder: false, raison_rejet: 'putaclic', score: 3 })] },
    ]);
    const r = await curate(cands, {
      cfg: cfg(),
      confidentialTerms: [],
      call,
      gouts: '- Une règle.',
      journal: quiet(),
    });
    expect(r.kept).toHaveLength(1);
    expect(r.rejected).toBe(1);
    expect(Video.safeParse(r.kept[0]).success).toBe(true);
    expect(requests[0]!.model).toBe(cfg().settings.curateur.modele_notation);
    expect(requests[0]!.effort).toBe(cfg().settings.curateur.effort_notation);
    expect(requests[0]!.user).toContain(vid(1));
  });

  it('retries an invalid batch once, then drops it and logs it', async () => {
    const cands = [candidate({ id: vid(1) })];
    const journal = quiet();
    const { call, requests } = mockCall([null, { videos: [{ id: vid(1), garder: 'peut-être' }] }]);
    const r = await curate(cands, { cfg: cfg(), confidentialTerms: [], call, gouts: '', journal });
    expect(requests).toHaveLength(2);
    expect(r.kept).toEqual([]);
    expect(r.droppedBatches).toBe(1);
    expect(journal.lines.some((l) => l.includes('écarté après une relance'))).toBe(true);
  });

  it('keeps the second answer when the retry is valid', async () => {
    const { call, requests } = mockCall([null, { videos: [item(vid(1))] }]);
    const r = await curate([candidate({ id: vid(1) })], {
      cfg: cfg(),
      confidentialTerms: [],
      call,
      gouts: '',
      journal: quiet(),
    });
    expect(requests).toHaveLength(2);
    expect(r.kept).toHaveLength(1);
  });

  it('treats an answer with none of the batch ids as invalid', async () => {
    const { call, requests } = mockCall([{ videos: [item(vid('other'))] }, { videos: [item(vid('other'))] }]);
    const r = await curate([candidate({ id: vid(1) })], {
      cfg: cfg(),
      confidentialTerms: [],
      call,
      gouts: '',
      journal: quiet(),
    });
    expect(requests).toHaveLength(2);
    expect(r.droppedBatches).toBe(1);
  });

  it('never lowers thresholds: 7 for known channels, 8 for discovery, 8 for the interior pillar', () => {
    const s = cfg().settings.seuils;
    expect(threshold('priorite', 'impact', s)).toBe(7);
    expect(threshold('decouverte', 'monde', s)).toBe(8);
    expect(threshold('confiance', 'interieur', s)).toBe(8);
  });

  it('applies the threshold after the curator and fixes the pillar from the category', async () => {
    const cands = [
      candidate({ id: vid(1) }),
      candidate({ id: vid(2) }),
      candidate({ id: vid(3), origin: 'decouverte', source: null }),
    ];
    const { call } = mockCall([
      {
        videos: [
          item(vid(1), { pilier: 'monde', categorie: 'meditation', score: 7.5 }),
          item(vid(2), { pilier: 'impact', categorie: 'ia', score: 7.5 }),
          item(vid(3), { score: 7.9 }),
        ],
      },
    ]);
    const r = await curate(cands, { cfg: cfg(), confidentialTerms: [], call, gouts: '', journal: quiet() });
    expect(r.kept.map((v) => [v.id, v.pilier])).toEqual([[vid(2), 'monde']]);
  });

  it('drops a video whose texts contain a confidential term', async () => {
    const { call } = mockCall([{ videos: [item(vid(1), { pour_altera: 'Pour le dossier Zorglub.' })] }]);
    const r = await curate([candidate({ id: vid(1) })], {
      cfg: cfg(),
      confidentialTerms: ['zorglub'],
      call,
      gouts: '',
      journal: quiet(),
    });
    expect(r.kept).toEqual([]);
    expect(r.confidential).toBe(1);
  });

  it('accepts a best passage only on provided chapter or transcript timestamps', () => {
    const c = {
      chapters: [
        { debut_s: 0, titre: 'Intro' },
        { debut_s: 600, titre: 'Données' },
        { debut_s: 1500, titre: 'Fin' },
      ],
      transcript: null,
      durationS: 2400,
    };
    expect(validPassage({ debut_s: 600, fin_s: 1500, raison: 'Les données' }, c)).toEqual({
      debut_s: 600,
      fin_s: 1500,
      raison: 'Les données',
    });
    expect(validPassage({ debut_s: 600, fin_s: 2400, raison: 'Jusqu’à la fin' }, c)?.fin_s).toBe(2400);
    expect(validPassage({ debut_s: 610, fin_s: 1500, raison: 'Inventé' }, c)).toBeNull();
    expect(validPassage({ debut_s: 600, fin_s: 1500, raison: 'x' }, { ...c, chapters: [] })).toBeNull();
    expect(
      validPassage(
        { debut_s: 95, fin_s: 400, raison: 'Transcription' },
        {
          chapters: [],
          transcript: [
            { debut_s: 95, texte: 'a' },
            { debut_s: 400, texte: 'b' },
          ],
          durationS: 2400,
        },
      ),
    ).not.toBeNull();
  });

  it('puts the stable prompt first and the cache breakpoint on the last system block', () => {
    const blocks = curatorSystem(cfg(), '- Une règle.');
    expect(blocks).toHaveLength(3);
    expect(blocks[0]!.text).toBe(cfg().curatorPrompt);
    expect(blocks[1]!.text).toContain('`interieur`');
    expect(blocks[2]!.text).toContain('Une règle.');
    expect(blocks[2]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(blocks[0]!.cache_control).toBeUndefined();
  });

  it('builds the output schema from the config vocabularies', () => {
    const schema = curatorOutputSchema(cfg().vocab);
    expect(schema.safeParse({ videos: [item(vid(1))] }).success).toBe(true);
    expect(schema.safeParse({ videos: [item(vid(1), { categorie: 'cuisine' })] }).success).toBe(false);
    expect(schema.safeParse({ videos: [item(vid(1), { envies: ['zapper'] })] }).success).toBe(false);
  });
});

describe('model call over the SDK (fake client, no network)', () => {
  function fakeClient(create: (params: Record<string, unknown>) => unknown) {
    return {
      beta: { messages: { create: vi.fn(async (p: Record<string, unknown>) => create(p)) } },
    } as unknown as Pick<Anthropic, 'beta'>;
  }
  const req = (): ModelRequest<{ videos: CuratorItem[] }> => ({
    label: 'Lot test',
    model: 'claude-sonnet-5-5',
    effort: 'low',
    maxTokens: 16000,
    system: [{ type: 'text', text: 'système' }],
    user: 'candidats',
    schema: curatorOutputSchema(cfg().vocab),
  });

  it('sends structured outputs with effort and server-side fallback, never forced tools or disabled thinking', async () => {
    const client = fakeClient(() => ({
      model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn',
      usage,
      content: [{ type: 'text', text: JSON.stringify({ videos: [item(vid(1))] }) }],
    }));
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    const res = await createModelCall(client, cost, quiet())(req());
    expect(res.output?.videos[0]?.id).toBe(vid(1));
    const params = (client.beta.messages.create as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0]![0] as Record<string, unknown>;
    expect(params.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    expect(params.fallbacks).toBe('default');
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(params).not.toHaveProperty('tool_choice');
    expect(params).not.toHaveProperty('thinking');
    expect(cost.calls).toBe(1);
    expect(cost.cacheReadTokens).toBe(800);
  });

  it('treats a refusal and an invalid output as invalid, and still counts their cost', async () => {
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    const refusal = fakeClient(() => ({
      model: 'claude-sonnet-5-5',
      stop_reason: 'refusal',
      usage,
      content: [],
    }));
    expect((await createModelCall(refusal, cost, quiet())(req())).problem).toBe('refus du modèle');
    const invalid = fakeClient(() => ({
      model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn',
      usage,
      content: [{ type: 'text', text: '{"videos": [{"id": 3}]}' }],
    }));
    const res = await createModelCall(invalid, cost, quiet())(req());
    expect(res.output).toBeNull();
    expect(res.problem).toMatch(/^sortie invalide/);
    expect(cost.calls).toBe(2);
  });

  it('turns API errors into ModelUnavailableError (heuristic fallback)', async () => {
    const client = fakeClient(() => {
      throw new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', new Headers());
    });
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    await expect(createModelCall(client, cost, quiet())(req())).rejects.toBeInstanceOf(ModelUnavailableError);
  });
});

describe('heuristic mode', () => {
  it('uses priority and trust channels only and produces an edition valid against the schema', () => {
    const now = new Date('2026-12-14T05:00:00Z');
    const cands = [];
    for (const p of ['impact', 'monde', 'interieur'] as const) {
      const cats = cfg().vocab.categoriesByPilier[p];
      for (let i = 0; i < 8; i++) {
        const cat = cats[i % cats.length]!;
        const level = i % 2 ? 'confiance' : 'priorite';
        const src = source({ pilier: p, categories: [cat], niveau: level, channel_id: chan(`${p}${i}`) });
        cands.push(
          candidate({
            id: vid(`${p.slice(0, 2)}${i}`),
            origin: level,
            channelId: chan(`${p}${i}`),
            source: src,
            durationS: (i % 3 ? 70 : 30) * 60,
            title: `Talk ${String.fromCharCode(0x2014)} part ${i}`,
            publishedAt: `2026-12-${String(8 + (i % 6)).padStart(2, '0')}T10:00:00Z`,
          }),
        );
      }
    }
    cands.push(candidate({ id: vid('disc'), origin: 'decouverte', source: null }));
    cands.push(candidate({ id: vid('abo'), origin: 'abonnement' }));
    const videos = heuristicCurate(cands, cfg(), now);
    expect(videos.some((v) => v.id === vid('disc') || v.id === vid('abo'))).toBe(false);
    expect(videos.every((v) => v.note === '' && v.pour_altera === null && v.meilleur_passage === null)).toBe(
      true,
    );
    expect(videos.every((v) => !v.titre_sobre.includes(String.fromCharCode(0x2014)))).toBe(true);

    const assembled = assemble({
      fresh: videos,
      reserve: [],
      library: [],
      excluded: new Set(),
      taille: 18,
      envies: cfg().vocab.envies,
      rules: RULES,
    }).videos;
    const picks = deterministicPicks(assembled, 180);
    const edition = buildEdition({
      now,
      heuresEntreEditions: 72,
      edito: HEURISTIC_EDITO,
      secours: true,
      pistes: picks.pistes,
      joker: picks.joker,
      videos: assembled,
    });
    const parsed = Edition.safeParse(edition);
    expect(parsed.success).toBe(true);
    expect(edition.secours).toBe(true);
    expect(edition.edito).toBe("Édition de secours, la sélection n'a pas été relue.");
    expect(edition.videos).toHaveLength(18);
    expect(picks.pistes).toHaveLength(3);
  });

  it('ranks priority above trust, then newer first', () => {
    const now = new Date('2026-12-14T05:00:00Z');
    const p = candidate({ id: vid('p'), origin: 'priorite', publishedAt: '2026-12-08T00:00:00Z' });
    const c = candidate({
      id: vid('c'),
      origin: 'confiance',
      publishedAt: '2026-12-13T00:00:00Z',
      source: source({ niveau: 'confiance' }),
    });
    const [vp, vc] = heuristicCurate([p, c], cfg(), now);
    expect(vp!.score).toBeGreaterThan(vc!.score);
  });
});

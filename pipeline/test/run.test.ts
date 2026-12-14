// End-to-end dry runs with YouTube and the Claude API mocked at the fetch level, and the Claude
// Code CLI replaced by an injected runner (no network, no subprocess, no quota).
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Edition } from '../../shared/schema.ts';
import type { CliInvocation, CliOutcome, CliRunner } from '../src/claude-cli.ts';
import { run } from '../src/cli.ts';
import { ROOT } from '../src/config.ts';
import { cfg } from './helpers.ts';

const NOW = new Date('2026-12-20T04:17:00Z');

/** Three synthetic uploads per channel, ids derived from the channel id. */
function idsFor(channelId: string): string[] {
  return [0, 1, 2].map((i) => `${channelId.slice(2, 12)}${i}`);
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

interface Recorded {
  url: string;
  body: Record<string, unknown> | null;
  headers: Headers;
}

function mockFetch(recorded: Recorded[]) {
  const channelOf = new Map<string, string>();
  const langOf = new Map<string, string>();
  for (const s of cfg().sources) {
    if (!s.channel_id) continue;
    for (const id of idsFor(s.channel_id)) {
      channelOf.set(id, s.channel_id);
      langOf.set(id, s.langue ?? 'en');
    }
  }
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const rawBody = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
    const body = typeof rawBody === 'string' ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    recorded.push({
      url: url.toString(),
      body,
      headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)),
    });

    if (url.pathname === '/feeds/videos.xml') {
      const ch = url.searchParams.get('channel_id')!;
      const entries = idsFor(ch)
        .map(
          (
            id,
            i,
          ) => `<entry><yt:videoId>${id}</yt:videoId><yt:channelId>${ch}</yt:channelId><title>Talk ${i}</title>
<link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><published>2026-12-1${7 + i}T10:00:00+00:00</published></entry>`,
        )
        .join('\n');
      return new Response(
        `<?xml version="1.0"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`,
      );
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname.endsWith('/videos')) {
      const items = (url.searchParams.get('id') ?? '').split(',').flatMap((id, n) => {
        const ch = channelOf.get(id);
        if (!ch) return [];
        const src = cfg().sources.find((s) => s.channel_id === ch)!;
        const minutes = [30, 50, 75][Number(id.at(-1))]! + (n % 3);
        return [
          {
            id,
            snippet: {
              publishedAt: `2026-12-1${7 + Number(id.at(-1))}T10:00:00Z`,
              channelId: ch,
              channelTitle: src.nom,
              title: `${src.nom} talk ${id.at(-1)}`,
              description: 'A serious long-form conversation.',
              categoryId: '27',
              liveBroadcastContent: 'none',
              defaultAudioLanguage: langOf.get(id),
            },
            contentDetails: { duration: `PT${minutes}M` },
            status: { embeddable: true, privacyStatus: 'public' },
            statistics: { viewCount: '1000' },
          },
        ];
      });
      return json({ items });
    }
    if (url.hostname === 'www.googleapis.com') return json({ items: [] });
    if (url.hostname === 'www.youtube.com') return new Response('', { status: 404 });
    if (url.hostname === 'api.anthropic.com') return claude(body!);
    throw new Error(`unexpected request to ${url.hostname}`);
  };
}

/** A fake Claude: keeps every candidate in the channel's pillar, then picks one track per pillar. */
function fakeAnswer(model: unknown, user: string): unknown {
  let out: unknown;
  if (model === cfg().settings.curateur.modele_notation) {
    const payload = JSON.parse(user.slice(user.indexOf('\n{') + 1)) as {
      videos: Array<Record<string, unknown>>;
    };
    const vids = payload.videos;
    out = {
      videos: vids.map((v, i) => {
        const pilier = v.pilier_chaine as 'impact' | 'monde' | 'interieur';
        const cats = (v.categories_chaine as string[]).filter(
          (c) => cfg().vocab.categoryPilier.get(c) === pilier,
        );
        return {
          id: v.id,
          garder: true,
          raison_rejet: null,
          pilier,
          categorie: cats[0] ?? cfg().vocab.categoriesByPilier[pilier][0],
          envies: i % 4 === 0 ? ['bousculer', 'comprendre'] : ['comprendre'],
          energie: 'moyenne',
          intense: false,
          langue: v.langue ?? 'en',
          score: 9 - (i % 5) * 0.2,
          titre_sobre: `Titre sobre ${v.id}`,
          note: 'Une note fondée sur la description.',
          pour_altera: null,
          meilleur_passage: null,
        };
      }),
    };
  } else {
    const rows = JSON.parse(user.slice(user.indexOf('['))) as Array<Record<string, unknown>>;
    const first = (p: string) =>
      rows.filter((r) => r.pilier === p).sort((a, b) => Number(a.duree_min) - Number(b.duree_min))[0]!;
    const pistes = ['impact', 'monde', 'interieur'].map((p) => first(p).id);
    const joker =
      rows.find((r) => (r.envies as string[]).includes('bousculer') && !pistes.includes(r.id))?.id ?? null;
    out = { edito: 'Trois fils pour cette édition. Une vidéo à ne pas rater.', pistes, joker };
  }
  return out;
}

/** The fake Claude behind the Messages API. */
function claude(body: Record<string, unknown>): Response {
  const messages = body.messages as Array<{ content: string }>;
  const out = fakeAnswer(body.model, messages[0]!.content);
  return json({
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: body.model,
    content: [{ type: 'text', text: JSON.stringify(out) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 5000,
      output_tokens: 1500,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 2500,
    },
  });
}

/** The fake Claude behind the CLI: same answers, in the shape of `claude -p --output-format json`. */
function fakeCli(calls: CliInvocation[], fail = false): CliRunner {
  return async (inv): Promise<CliOutcome> => {
    calls.push(inv);
    const model = inv.args[inv.args.indexOf('--model') + 1];
    const result = fail
      ? { is_error: true, result: 'Failed to authenticate: OAuth session expired', structured_output: null }
      : { is_error: false, result: '', structured_output: fakeAnswer(model, inv.input) };
    const stdout = JSON.stringify({
      type: 'result',
      subtype: 'success',
      ...result,
      stop_reason: 'end_turn',
      total_cost_usd: fail ? 0 : 0.05,
      num_turns: 2,
      usage: fail
        ? { input_tokens: 0, output_tokens: 0 }
        : { input_tokens: 5000, output_tokens: 1500, cache_read_input_tokens: 2500 },
      modelUsage: fail ? {} : { [String(model)]: {} },
      session_id: 'test',
    });
    return { stdout, stderr: '', code: fail ? 1 : 0, timedOut: false, spawnError: null };
  };
}

describe('dry run, end to end', () => {
  let recorded: Recorded[];
  beforeEach(() => {
    recorded = [];
    vi.stubEnv('YOUTUBE_API_KEY', 'yt-test-key');
    vi.stubEnv('GITHUB_OUTPUT', '');
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    vi.stubEnv('CONFIDENTIAL_TERMS', '');
    vi.stubEnv('ALTITUDE_OUT_DIR', outDir);
    vi.stubGlobal('fetch', vi.fn(mockFetch(recorded)));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const absent = join(tmpdir(), 'altitude-no-data-repo');
  const outDir = mkdtempSync(join(tmpdir(), 'altitude-out-'));
  const preview = () => Edition.parse(JSON.parse(readFileSync(join(outDir, 'edition-preview.json'), 'utf8')));

  it('heuristic mode: priority and trust channels only, a valid edition flagged as secours, data/ untouched', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const latest = readFileSync(join(ROOT, 'data', 'latest.json'), 'utf8');
    const code = await run(['--dry-run', '--data-dir', absent], NOW);
    expect(code).toBe(0);
    const e = preview();
    expect(e.secours).toBe(true);
    expect(e.edito).toBe("Édition de secours, la sélection n'a pas été relue.");
    expect(e.videos).toHaveLength(18);
    expect(e.videos.every((v) => v.source === 'priorite' || v.source === 'confiance')).toBe(true);
    expect(recorded.some((r) => r.url.includes('/search'))).toBe(false);
    expect(recorded.some((r) => r.url.includes('anthropic'))).toBe(false);
    expect(readFileSync(join(ROOT, 'data', 'latest.json'), 'utf8')).toBe(latest);
  });

  it('API provider: structured outputs through the SDK, tracks and joker from the editorial pass', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
    const cli: CliInvocation[] = [];
    const code = await run(['--dry-run', '--data-dir', absent], NOW, {
      fournisseur: 'api',
      cliRunner: fakeCli(cli),
    });
    expect(cli).toHaveLength(0);
    expect(code).toBe(0);
    const e = preview();
    expect(e.secours).toBe(false);
    expect(e.videos).toHaveLength(18);
    expect(e.pistes).toHaveLength(3);
    expect(e.edito).toContain('Trois fils');
    const calls = recorded.filter((r) => r.url.includes('api.anthropic.com'));
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      expect(c.url).toContain('/v1/messages');
      expect(c.body).toMatchObject({
        fallbacks: 'default',
        output_config: { format: { type: 'json_schema' } },
      });
      expect(c.body).not.toHaveProperty('tool_choice');
      expect(c.body).not.toHaveProperty('thinking');
      expect(c.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    }
    const notation = calls.filter((c) => c.body!.model === cfg().settings.curateur.modele_notation);
    expect(notation[0]!.body!.output_config).toMatchObject({
      effort: cfg().settings.curateur.effort_notation,
    });
    const system = notation[0]!.body!.system as Array<{ cache_control?: unknown }>;
    expect(system.at(-1)!.cache_control).toEqual({ type: 'ephemeral' });
    const searches = recorded.filter((r) => r.url.includes('/youtube/v3/search'));
    expect(searches).toHaveLength(cfg().settings.decouverte.max_requetes_par_passage);
  });

  it('subscription provider (default): every call through the CLI, none to the API even with a key present', async () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oauth-test');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
    const cli: CliInvocation[] = [];
    const code = await run(['--dry-run', '--data-dir', absent], NOW, { cliRunner: fakeCli(cli) });
    expect(code).toBe(0);
    const e = preview();
    expect(e.secours).toBe(false);
    expect(e.videos).toHaveLength(18);
    expect(e.pistes).toHaveLength(3);
    expect(e.edito).toContain('Trois fils');
    expect(recorded.some((r) => r.url.includes('anthropic'))).toBe(false);
    expect(cli.length).toBeGreaterThan(1);
    for (const inv of cli) {
      expect(inv.command).toBe('claude');
      expect(inv.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(inv.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-test');
      expect(inv.args).toContain('--json-schema');
    }
    const notation = cli.filter((i) => i.args.includes(cfg().settings.curateur.modele_notation));
    expect(notation.length).toBeGreaterThan(0);
    expect(notation[0]!.args[notation[0]!.args.indexOf('--effort') + 1]).toBe(
      cfg().settings.curateur.effort_notation,
    );
    expect(cli.some((i) => i.args.includes(cfg().settings.curateur.modele_edition))).toBe(true);
    expect(logs.some((l) => l.startsWith('Modèle : abonnement Claude'))).toBe(true);
    expect(logs.some((l) => l.includes('en équivalent API (abonnement)'))).toBe(true);
  });

  it('subscription provider failing (expired token): stops at the first refusal, then the heuristic edition', async () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oauth-test');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
    const cli: CliInvocation[] = [];
    const code = await run(['--dry-run', '--data-dir', absent], NOW, { cliRunner: fakeCli(cli, true) });
    expect(code).toBe(0);
    const e = preview();
    expect(e.secours).toBe(true);
    expect(e.edito).toBe("Édition de secours, la sélection n'a pas été relue.");
    // Only the batches already in flight when the first refusal came back reached the CLI.
    expect(cli.length).toBeGreaterThanOrEqual(1);
    expect(cli.length).toBeLessThanOrEqual(3);
    expect(recorded.some((r) => r.url.includes('anthropic'))).toBe(false);
  });

  it('subscription provider without its token: heuristic edition, the API key is never used', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line);
    });
    const cli: CliInvocation[] = [];
    const code = await run(['--dry-run', '--data-dir', absent], NOW, { cliRunner: fakeCli(cli) });
    expect(code).toBe(0);
    expect(preview().secours).toBe(true);
    expect(cli).toHaveLength(0);
    expect(recorded.some((r) => r.url.includes('anthropic'))).toBe(false);
    expect(logs.some((l) => l.includes('CLAUDE_CODE_OAUTH_TOKEN est absent'))).toBe(true);
  });
});

// The subscription provider: the Claude Code CLI driven through an injected runner (never the
// real `claude`, which would spend the subscription quota), and provider selection.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { type Edition, Status } from '../../shared/schema.ts';
import {
  type CliInvocation,
  type CliOutcome,
  type CliRunner,
  childEnv,
  cliJsonSchema,
  createCliModelCall,
  isAuthError,
  isLimitError,
  oneLine,
  parseCliStdout,
  spawnCli,
} from '../src/claude-cli.ts';
import { ROOT } from '../src/config.ts';
import { CostTracker } from '../src/cost.ts';
import {
  type CuratorItem,
  callWithRetry,
  curate,
  curatorOutputSchema,
  type ModelRequest,
  ModelUnavailableError,
} from '../src/curate.ts';
import { editorialSchema } from '../src/editorial.ts';
import { SynthesisSchema } from '../src/feedback.ts';
import { createProviderCall, providerAvailability } from '../src/provider.ts';
import { costAlert, measuresMarkdown, type RunMeasures, successStatus } from '../src/status.ts';
import { Journal } from '../src/util.ts';
import { QuotaMeter } from '../src/youtube.ts';
import { candidate, cfg, vid } from './helpers.ts';

const quiet = () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return new Journal();
};

function item(id: string): CuratorItem {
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
  };
}

/** The shape captured from `claude -p --output-format json` (Claude Code 2.1). */
function cliJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '',
    structured_output: null,
    stop_reason: 'end_turn',
    total_cost_usd: 0.0123,
    num_turns: 2,
    usage: {
      input_tokens: 1000,
      output_tokens: 200,
      cache_creation_input_tokens: 300,
      cache_read_input_tokens: 800,
      server_tool_use: { web_search_requests: 0 },
    },
    modelUsage: { 'claude-sonnet-5-5': { inputTokens: 1000, outputTokens: 200, costUSD: 0.0123 } },
    api_error_status: null,
    duration_ms: 4200,
    session_id: '00000000-0000-0000-0000-000000000000',
    ...over,
  });
}

const ok = (stdout: string, code = 0): CliOutcome => ({
  stdout,
  stderr: '',
  code,
  timedOut: false,
  spawnError: null,
});

/** A fake CLI: answers the queued outcomes in order and records every invocation. */
function fakeRunner(outcomes: Array<CliOutcome | ((inv: CliInvocation) => CliOutcome)>) {
  const calls: Array<CliInvocation & { system: string; dirExisted: boolean }> = [];
  const runner: CliRunner = async (inv) => {
    const file = inv.args[inv.args.indexOf('--system-prompt-file') + 1]!;
    calls.push({ ...inv, system: readFileSync(file, 'utf8'), dirExisted: existsSync(inv.cwd) });
    const next = outcomes.shift() ?? ok('');
    return typeof next === 'function' ? next(inv) : next;
  };
  return { runner, calls };
}

function req(): ModelRequest<{ videos: CuratorItem[] }> {
  return {
    label: 'Lot test',
    model: cfg().settings.curateur.modele_notation,
    effort: cfg().settings.curateur.effort_notation,
    maxTokens: 16000,
    system: [
      { type: 'text', text: 'Consigne du curateur.' },
      { type: 'text', text: 'Goûts.', cache_control: { type: 'ephemeral' } },
    ],
    user: 'candidats du lot',
    schema: curatorOutputSchema(cfg().vocab),
  };
}

const PARENT_ENV = {
  PATH: '/usr/bin',
  HOME: '/home/test',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-test',
  ANTHROPIC_API_KEY: 'sk-test',
  ANTHROPIC_AUTH_TOKEN: 'auth-test',
  YOUTUBE_API_KEY: 'yt-test',
  CONFIDENTIAL_TERMS: 'secret',
};

describe('claude CLI invocation', () => {
  it('builds a headless call: JSON output, schema, no tools, model and effort from settings, prompt on stdin', async () => {
    const { runner, calls } = fakeRunner([ok(cliJson({ structured_output: { videos: [item(vid(1))] } }))]);
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    const call = createCliModelCall(cost, quiet(), { runner, env: PARENT_ENV, timeoutMs: 1234 });
    const res = await call(req());
    expect(res.problem).toBeNull();
    const inv = calls[0]!;
    const a = inv.args;
    const arg = (flag: string) => a[a.indexOf(flag) + 1];
    expect(inv.command).toBe('claude');
    expect(a[0]).toBe('-p');
    expect(arg('--output-format')).toBe('json');
    expect(arg('--model')).toBe('claude-sonnet-5-5');
    expect(arg('--model')).toBe(cfg().settings.curateur.modele_notation);
    expect(arg('--effort')).toBe(cfg().settings.curateur.effort_notation);
    expect(arg('--tools')).toBe('');
    expect(arg('--setting-sources')).toBe('');
    expect(a).toContain('--no-session-persistence');
    expect(a).toContain('--strict-mcp-config');
    expect(a).not.toContain('--bare');
    const schema = JSON.parse(arg('--json-schema')!) as Record<string, unknown>;
    expect(schema).toMatchObject({ type: 'object', additionalProperties: false, required: ['videos'] });
    expect(schema).not.toHaveProperty('$schema');
    expect(inv.system).toBe('Consigne du curateur.\n\nGoûts.');
    expect(inv.input).toBe('candidats du lot');
    expect(inv.timeoutMs).toBe(1234);
    expect(inv.dirExisted).toBe(true);
    expect(existsSync(inv.cwd)).toBe(false);
  });

  it('strips the API billing variables and pipeline secrets from the child, keeps the OAuth token', async () => {
    const { runner, calls } = fakeRunner([ok(cliJson({ structured_output: { videos: [item(vid(1))] } }))]);
    await createCliModelCall(new CostTracker(cfg().settings.tarifs_usd_par_mtok), quiet(), {
      runner,
      env: PARENT_ENV,
    })(req());
    const env = calls[0]!.env;
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(env).not.toHaveProperty('YOUTUBE_API_KEY');
    expect(env).not.toHaveProperty('CONFIDENTIAL_TERMS');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-test');
    expect(env.PATH).toBe('/usr/bin');
    expect(env.DISABLE_AUTOUPDATER).toBe('1');
    expect(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1');
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
    expect(childEnv({ CLAUDE_CODE_USE_BEDROCK: '1' })).not.toHaveProperty('CLAUDE_CODE_USE_BEDROCK');
  });

  it('turns every output schema of the pipeline into a closed object schema', () => {
    for (const s of [curatorOutputSchema(cfg().vocab), editorialSchema([vid(1), vid(2)]), SynthesisSchema]) {
      expect(cliJsonSchema(s)).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });
});

describe('claude CLI results', () => {
  const call = (outcomes: Parameters<typeof fakeRunner>[0], cost?: CostTracker, journal?: Journal) => {
    const { runner, calls } = fakeRunner(outcomes);
    const c = createCliModelCall(
      cost ?? new CostTracker(cfg().settings.tarifs_usd_par_mtok),
      journal ?? quiet(),
      {
        runner,
        env: PARENT_ENV,
        timeoutMs: 300_000,
      },
    );
    return { c, calls };
  };

  it('parses and validates the structured output, and reports usage and the API-equivalent cost', async () => {
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    const journal = quiet();
    const { c } = call([ok(cliJson({ structured_output: { videos: [item(vid(1))] } }))], cost, journal);
    const res = await c(req());
    expect(res.output?.videos[0]?.id).toBe(vid(1));
    expect(res.model).toBe('claude-sonnet-5-5');
    expect(res.usage.cache_read_input_tokens).toBe(800);
    expect(cost.calls).toBe(1);
    expect(cost.usd).toBeCloseTo(0.0123, 10);
    expect(cost.cacheReadTokens).toBe(800);
    expect(cost.cacheWriteTokens).toBe(300);
    expect(journal.lines.at(-1)).toContain('en équivalent API (abonnement)');
  });

  it('maps an error result (is_error, non-zero exit) to a problem with its message', async () => {
    const { c } = call([
      ok(
        cliJson({
          is_error: true,
          result: 'Failed to authenticate: OAuth session expired and could not be refreshed',
          structured_output: null,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
          modelUsage: {},
        }),
        1,
      ),
    ]);
    // An authentication failure stops the run's model calls at once (heuristic edition).
    await expect(c(req())).rejects.toThrow(ModelUnavailableError);
  });

  it('maps a non-authentication error result to a problem with its message', async () => {
    const { c } = call([
      ok(
        cliJson({
          is_error: true,
          result: 'Internal server error',
          structured_output: null,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
          modelUsage: {},
        }),
        1,
      ),
    ]);
    const res = await c(req());
    expect(res.output).toBeNull();
    expect(res.problem).toContain('erreur de la CLI');
    expect(res.problem).toContain('Internal server error');
  });

  it('recognises authentication and subscription-limit errors', () => {
    expect(isAuthError('Not logged in · Please run /login')).toBe(true);
    expect(isAuthError('Failed to authenticate: OAuth session expired')).toBe(true);
    expect(isAuthError('anything', 401)).toBe(true);
    expect(isAuthError('Internal server error')).toBe(false);
    expect(isLimitError('Claude usage limit reached')).toBe(true);
    expect(isLimitError('anything', 429)).toBe(true);
    expect(isLimitError('Internal server error')).toBe(false);
  });

  it('stops the whole curation at the first "Not logged in" instead of retrying every batch', async () => {
    const notLogged = ok(
      cliJson({
        is_error: true,
        result: 'Not logged in · Please run /login',
        structured_output: null,
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
        modelUsage: {},
      }),
      1,
    );
    const { runner, calls } = fakeRunner([notLogged, notLogged, notLogged, notLogged]);
    const journal = quiet();
    const c = createCliModelCall(new CostTracker(cfg().settings.tarifs_usd_par_mtok), journal, {
      runner,
      timeoutMs: 300_000,
    });
    const cands = Array.from({ length: 40 }, (_, i) => candidate({ id: vid(i) }));
    await expect(
      curate(cands, { cfg: cfg(), confidentialTerms: [], call: c, gouts: '', journal }),
    ).rejects.toThrow(ModelUnavailableError);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it('reads the error list of an error subtype', async () => {
    const { c } = call([
      ok(
        JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['boom'],
        }),
        1,
      ),
    ]);
    expect((await c(req())).problem).toBe('erreur de la CLI (boom)');
  });

  it('treats a null structured output, an invalid one and a refusal as problems, still counting usage', async () => {
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    const { c } = call(
      [
        ok(cliJson({ structured_output: null })),
        ok(cliJson({ structured_output: { videos: [{ id: 3 }] } })),
        ok(cliJson({ stop_reason: 'refusal' })),
        ok(cliJson({ stop_reason: 'max_tokens' })),
      ],
      cost,
    );
    expect((await c(req())).problem).toBe('sortie structurée absente');
    expect((await c(req())).problem).toMatch(/^sortie invalide/);
    expect((await c(req())).problem).toBe('refus du modèle');
    expect((await c(req())).problem).toBe('réponse tronquée');
    expect(cost.calls).toBe(4);
  });

  it('handles a non-zero exit without JSON, a timeout and a missing binary', async () => {
    const { c } = call([
      { stdout: '', stderr: 'boom\nstack', code: 1, timedOut: false, spawnError: null },
      { stdout: '', stderr: '', code: null, timedOut: true, spawnError: null },
      {
        stdout: '',
        stderr: '',
        code: null,
        timedOut: false,
        spawnError: { code: 'ENOENT', message: 'spawn claude ENOENT' },
      },
    ]);
    expect((await c(req())).problem).toBe('sortie illisible de la CLI (code 1 : boom)');
    expect((await c(req())).problem).toBe('CLI arrêtée après 300 s sans réponse');
    await expect(c(req())).rejects.toThrow('introuvable');
  });

  it('retries a failing call once, then gives up (callWithRetry)', async () => {
    const journal = quiet();
    const { c, calls } = call([
      ok(cliJson({ is_error: true, result: 'Internal server error' }), 1),
      { stdout: '', stderr: '', code: null, timedOut: true, spawnError: null },
    ]);
    expect(await callWithRetry(c, req(), () => null, journal)).toBeNull();
    expect(calls).toHaveLength(2);
    expect(journal.lines.some((l) => l.includes('(relance)'))).toBe(true);
  });

  it('drops a curator batch after two failures and keeps one whose retry succeeds', async () => {
    const failing = call([
      ok('', 1),
      { stdout: '', stderr: '', code: null, timedOut: true, spawnError: null },
    ]);
    const r1 = await curate([candidate({ id: vid(1) })], {
      cfg: cfg(),
      confidentialTerms: [],
      call: failing.c,
      gouts: '',
      journal: quiet(),
    });
    expect(failing.calls).toHaveLength(2);
    expect(r1.droppedBatches).toBe(1);

    const recovering = call([
      ok(cliJson({ structured_output: { videos: [{ id: vid(1), garder: 'peut-être' }] } })),
      ok(cliJson({ structured_output: { videos: [item(vid(1))] } })),
    ]);
    const r2 = await curate([candidate({ id: vid(1) })], {
      cfg: cfg(),
      confidentialTerms: [],
      call: recovering.c,
      gouts: '',
      journal: quiet(),
    });
    expect(recovering.calls).toHaveLength(2);
    expect(recovering.calls[0]!.args).toContain(cfg().settings.curateur.modele_notation);
    expect(r2.kept).toHaveLength(1);
  });

  it('finds the result among log lines or in a message array, and masks key-shaped strings', () => {
    expect(parseCliStdout(`warning: something\n${cliJson()}\n`)?.total_cost_usd).toBe(0.0123);
    expect(parseCliStdout(`[{"type":"system"},${cliJson()}]`)?.is_error).toBe(false);
    expect(parseCliStdout('not json')).toBeNull();
    expect(oneLine('Invalid key sk-ant-abc_DEF-123 rejected')).toBe('Invalid key [masqué] rejected');
  });
});

describe('spawn runner (a harmless node child, never claude)', () => {
  const base = { cwd: process.cwd(), env: { PATH: process.env.PATH }, timeoutMs: 10_000 };

  it('writes the prompt on stdin and reads stdout', async () => {
    const out = await spawnCli({
      ...base,
      command: process.execPath,
      args: ['-e', 'process.stdin.pipe(process.stdout)'],
      input: 'bonjour',
    });
    expect(out).toMatchObject({ stdout: 'bonjour', code: 0, timedOut: false, spawnError: null });
  });

  it('kills a process that runs past the timeout', async () => {
    const out = await spawnCli({
      ...base,
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 20000)'],
      input: '',
      timeoutMs: 200,
    });
    expect(out.timedOut).toBe(true);
  });

  it('reports a missing binary without throwing', async () => {
    const out = await spawnCli({ ...base, command: 'altitude-no-such-binary', args: [], input: '' });
    expect(out.spawnError?.code).toBe('ENOENT');
  });
});

describe('provider selection', () => {
  it('needs the OAuth token (or a local login) for the subscription, never falling back to the API key', () => {
    expect(providerAvailability('abonnement', { CLAUDE_CODE_OAUTH_TOKEN: 'x' }).ok).toBe(true);
    expect(providerAvailability('abonnement', { ALTITUDE_CLI_LOCAL: '1' }).ok).toBe(true);
    const noToken = providerAvailability('abonnement', { ANTHROPIC_API_KEY: 'sk-test' });
    expect(noToken.ok).toBe(false);
    expect(noToken.message).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(noToken.message).toContain('mode de secours');
    // A token pasted from an empty clipboard is only blanks.
    expect(providerAvailability('abonnement', { CLAUDE_CODE_OAUTH_TOKEN: '   ' }).ok).toBe(false);
  });

  it('needs the API key for the API, never falling back to the subscription', () => {
    expect(providerAvailability('api', { ANTHROPIC_API_KEY: 'sk-test' }).ok).toBe(true);
    const noKey = providerAvailability('api', { CLAUDE_CODE_OAUTH_TOKEN: 'x' });
    expect(noKey.ok).toBe(false);
    expect(noKey.message).toContain('ANTHROPIC_API_KEY');
  });

  it('defaults to the subscription in settings.yaml and routes it to the CLI', async () => {
    expect(cfg().settings.curateur.fournisseur).toBe('abonnement');
    const { runner, calls } = fakeRunner([ok(cliJson({ structured_output: { videos: [item(vid(1))] } }))]);
    const call = createProviderCall('abonnement', {
      cost: new CostTracker(cfg().settings.tarifs_usd_par_mtok),
      journal: quiet(),
      timeoutMs: 1000,
      runner,
    });
    expect((await call(req())).output).not.toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('costs and status on the subscription', () => {
  function measures(fournisseur: 'abonnement' | 'api'): RunMeasures {
    const cost = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    // 3.2 $ per run, 32 $ projected per month: above the 15 $ alert.
    cost.add({ input_tokens: 400_000, output_tokens: 80_000 }, 'claude-opus-5-5', 'claude-opus-5-5');
    return { mode: 'llm', fournisseur, cost, quota: new QuotaMeter(), steps: {}, budgetUsd: 15 };
  }
  // successStatus only reads the edition id.
  const edition = { id: '2026-12-20' } as Edition;

  it('never raises the monthly alert on the subscription and writes the provider in the status', () => {
    const sub = measures('abonnement');
    expect(costAlert(sub)).toBe(false);
    const status = Status.parse(successStatus(edition, new Date('2026-12-20T04:17:00Z'), sub));
    expect(status.fournisseur).toBe('abonnement');
    expect(status.alerte_cout).toBe(false);
    expect(status.cout_usd).toBeCloseTo(3.2, 4);
    const md = measuresMarkdown(sub);
    expect(md).toContain("en équivalent API, couvert par l'abonnement");
    expect(md).not.toContain("seuil d'alerte");
  });

  it('keeps the alert for the API', () => {
    const api = measures('api');
    expect(costAlert(api)).toBe(true);
    expect(successStatus(edition, new Date('2026-12-20T04:17:00Z'), api)).toMatchObject({
      fournisseur: 'api',
      alerte_cout: true,
    });
    expect(measuresMarkdown(api)).toContain("au dessus du seuil d'alerte de 15 $");
  });

  it('still reads a status file written before the provider field existed', () => {
    const current = JSON.parse(readFileSync(`${ROOT}/data/status.json`, 'utf8')) as Record<string, unknown>;
    const { fournisseur: _ignored, ...old } = current;
    expect(Status.safeParse(old).success).toBe(true);
  });

  it('uses the cost reported by the CLI when there is one', () => {
    const t = new CostTracker(cfg().settings.tarifs_usd_par_mtok);
    expect(
      t.add({ input_tokens: 1_000_000, output_tokens: 0 }, 'claude-sonnet-5-5', 'claude-sonnet-5-5', 0.5),
    ).toBe(0.5);
    expect(
      t.add({ input_tokens: 1_000_000, output_tokens: 0 }, 'claude-sonnet-5-5', 'claude-sonnet-5-5'),
    ).toBe(2);
  });
});

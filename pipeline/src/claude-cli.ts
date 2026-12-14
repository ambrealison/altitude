// Model calls on Romain's Claude subscription: the Claude Code CLI in headless mode (`claude -p`),
// authenticated by CLAUDE_CODE_OAUTH_TOKEN (GitHub Actions) or by a local login. Same contract as
// the SDK implementation in curate.ts: every failure (CLI missing, timeout, error result, missing
// or invalid structured output) becomes a `problem`, so callWithRetry retries once and then drops
// the batch; a run whose batches are all dropped falls back to heuristic mode, as with the API.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { Effort } from './config.ts';
import type { CostTracker, TokenUsage } from './cost.ts';
import { type ModelCall, type ModelRequest, type ModelResponse, ModelUnavailableError } from './curate.ts';
import type { Journal } from './util.ts';

export const CLI_COMMAND = 'claude';
export const CLI_PACKAGE = '@anthropic-ai/claude-code';
export const DEFAULT_CLI_TIMEOUT_MS = 300_000;

/**
 * Removed from the child environment. The first five would make the CLI bill something else than
 * the subscription (API key, gateway token, cloud providers); the last two are pipeline secrets
 * the CLI never needs. CLAUDE_CODE_OAUTH_TOKEN is kept: it is the subscription.
 */
export const STRIPPED_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'YOUTUBE_API_KEY',
  'CONFIDENTIAL_TERMS',
] as const;

/**
 * Set in the child: the pinned version never updates itself, and no CLAUDE.md nor auto memory
 * of the machine enters the curator's context (a local login would otherwise bring them in).
 */
export const FORCED_ENV: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
};

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const stripped = new Set<string>(STRIPPED_ENV);
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !stripped.has(k)) out[k] = v;
  return { ...out, ...FORCED_ENV };
}

/**
 * JSON Schema for `--json-schema`, from the same zod schema the answer is validated with. The
 * `$schema` key is dropped (draft 2020-12 URL, not needed by the validator); zod 4 already closes
 * every object with `additionalProperties: false`.
 */
export function cliJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  if (json.type !== 'object' || json.additionalProperties !== false) {
    throw new Error('schéma de sortie : la racine doit être un objet fermé (additionalProperties: false)');
  }
  return json;
}

/**
 * The exact invocation. The prompt comes on stdin. `--system-prompt-file` replaces Claude Code's
 * own system prompt; `--tools ""` removes every built-in tool (the CLI still adds its
 * StructuredOutput tool for `--json-schema`); `--setting-sources ""`, `--strict-mcp-config` and
 * `--disable-slash-commands` keep user settings, hooks, MCP servers and skills out. `--bare` is
 * not used: it ignores OAuth, so it would need an API key.
 */
export function cliArgs(model: string, effort: Effort, jsonSchema: string, systemFile: string): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--model',
    model,
    '--effort',
    effort,
    '--json-schema',
    jsonSchema,
    '--system-prompt-file',
    systemFile,
    '--tools',
    '',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
  ];
}

// ---------- Process runner (injectable in tests) ----------

export interface CliInvocation {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  input: string;
  timeoutMs: number;
}

export interface CliOutcome {
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  spawnError: { code?: string; message: string } | null;
}

export type CliRunner = (inv: CliInvocation) => Promise<CliOutcome>;

/** Spawns the CLI, writes the prompt on stdin, kills it after the timeout. Never rejects. */
export const spawnCli: CliRunner = (inv) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killer: NodeJS.Timeout | undefined;
    const finish = (code: number | null, spawnError: CliOutcome['spawnError'] = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killer);
      resolve({ stdout, stderr, code, timedOut, spawnError });
    };
    const child = spawn(inv.command, inv.args, {
      cwd: inv.cwd,
      env: inv.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killer = setTimeout(() => child.kill('SIGKILL'), 5000);
    }, inv.timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      stdout += d;
    });
    child.stderr.on('data', (d: string) => {
      stderr += d;
    });
    child.on('error', (err: NodeJS.ErrnoException) => finish(null, { code: err.code, message: err.message }));
    child.on('close', (code) => finish(code));
    // EPIPE when the CLI exits before reading the whole prompt: the exit code tells the rest.
    child.stdin.on('error', () => {});
    child.stdin.end(inv.input);
  });

// ---------- Result parsing ----------

const CliUsage = z.object({
  input_tokens: z.number().default(0),
  output_tokens: z.number().default(0),
  cache_creation_input_tokens: z.number().nullish(),
  cache_read_input_tokens: z.number().nullish(),
});

/** The fields we read from `--output-format json` (the CLI sends more; unknown keys are ignored). */
export const CliResult = z.object({
  type: z.string().optional(),
  subtype: z.string().optional(),
  is_error: z.boolean(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullish(),
  total_cost_usd: z.number().optional(),
  usage: CliUsage.optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
  api_error_status: z.number().nullish(),
});
export type CliResult = z.infer<typeof CliResult>;

/** One JSON object on stdout; tolerate log lines around it and an array of messages. */
export function parseCliStdout(stdout: string): CliResult | null {
  const attempts = [stdout.trim(), ...stdout.split('\n').reverse()];
  for (const text of attempts) {
    const t = text.trim();
    if (!t.startsWith('{') && !t.startsWith('[')) continue;
    let value: unknown;
    try {
      value = JSON.parse(t);
    } catch {
      continue;
    }
    const candidate = Array.isArray(value)
      ? value.findLast((m) => (m as { type?: unknown } | null)?.type === 'result')
      : value;
    const r = CliResult.safeParse(candidate);
    if (r.success) return r.data;
  }
  return null;
}

/** The model that answered: the requested one if it appears in `modelUsage`, else the first listed. */
export function servedModel(modelUsage: Record<string, unknown> | undefined, requested: string): string {
  const keys = Object.keys(modelUsage ?? {});
  return keys.includes(requested) ? requested : (keys[0] ?? requested);
}

/** First non-empty line, shortened, with anything shaped like an Anthropic key or token masked. */
export function oneLine(text: string | undefined, max = 160): string {
  const line =
    (text ?? '')
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? '';
  const masked = line.replace(/sk-ant-[\w-]+/g, '[masqué]');
  return masked.length > max ? `${masked.slice(0, max - 1)}...` : masked;
}

// ---------- ModelCall over the CLI ----------

export interface CliCallOptions {
  runner?: CliRunner;
  timeoutMs?: number;
  /** Parent environment (default process.env); the child gets it through `childEnv`. */
  env?: NodeJS.ProcessEnv;
  command?: string;
}

/**
 * `req.maxTokens` is not passed: the CLI has no per-call flag for it, and on the subscription a
 * longer answer costs no money (the SDK path keeps the limit).
 */
export function createCliModelCall(
  cost: CostTracker,
  journal: Journal,
  opts: CliCallOptions = {},
): ModelCall {
  const runner = opts.runner ?? spawnCli;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
  const command = opts.command ?? CLI_COMMAND;
  return async <T>(req: ModelRequest<T>): Promise<ModelResponse<T>> => {
    const schema = JSON.stringify(cliJsonSchema(req.schema));
    const dir = mkdtempSync(join(tmpdir(), 'altitude-claude-'));
    const systemFile = join(dir, 'system.md');
    writeFileSync(systemFile, req.system.map((b) => b.text).join('\n\n'));
    let out: CliOutcome;
    try {
      out = await runner({
        command,
        args: cliArgs(req.model, req.effort, schema, systemFile),
        env: childEnv(opts.env ?? process.env),
        // An empty working directory: no project file of the repository enters the context.
        cwd: dir,
        input: req.user,
        timeoutMs,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return interpret(out, req, { cost, journal, timeoutMs, command });
  };
}

/** Not logged in, expired or revoked token, wrong credentials. */
export function isAuthError(message: string, status?: number | null): boolean {
  if (status === 401 || status === 403) return true;
  return /not logged in|\/login|authenticat|oauth|invalid (api )?key|unauthori[sz]ed|token (has )?(expired|been revoked)/i.test(
    message,
  );
}

/** The subscription's usage window is exhausted: later calls of this run would fail too. */
export function isLimitError(message: string, status?: number | null): boolean {
  if (status === 429) return true;
  return /usage limit|limit reached|rate limit|quota/i.test(message);
}

function interpret<T>(
  out: CliOutcome,
  req: ModelRequest<T>,
  ctx: { cost: CostTracker; journal: Journal; timeoutMs: number; command: string },
): ModelResponse<T> {
  const none: TokenUsage = { input_tokens: 0, output_tokens: 0 };
  const fail = (problem: string, usage = none, model = req.model): ModelResponse<T> => ({
    output: null,
    problem,
    usage,
    model,
  });
  if (out.spawnError) {
    // A missing binary will not appear on retry: stop every model call of the run at once.
    if (out.spawnError.code === 'ENOENT') {
      throw new ModelUnavailableError(`CLI ${ctx.command} introuvable (npm install -g ${CLI_PACKAGE})`);
    }
    return fail(
      `CLI ${ctx.command} impossible à lancer (${oneLine(out.spawnError.code ?? out.spawnError.message)})`,
    );
  }
  if (out.timedOut) return fail(`CLI arrêtée après ${Math.round(ctx.timeoutMs / 1000)} s sans réponse`);
  const res = parseCliStdout(out.stdout);
  if (!res) {
    const hint = oneLine(out.stderr);
    return fail(`sortie illisible de la CLI (code ${out.code ?? 'inconnu'}${hint ? ` : ${hint}` : ''})`);
  }

  const usage: TokenUsage = res.usage ?? none;
  const model = servedModel(res.modelUsage, req.model);
  if (usage.input_tokens + usage.output_tokens > 0 || (res.total_cost_usd ?? 0) > 0) {
    const usd = ctx.cost.add(usage, model, req.model, res.total_cost_usd);
    ctx.journal.log(
      `  ${req.label} : ${usage.input_tokens} jetons en entrée, ${usage.cache_read_input_tokens ?? 0} lus en cache, ` +
        `${usage.cache_creation_input_tokens ?? 0} écrits en cache, ${usage.output_tokens} en sortie, ` +
        `${usd.toFixed(4)} $ en équivalent API (abonnement)`,
    );
  }
  if (res.is_error) {
    const message = oneLine(res.result ?? res.errors?.join(' ; ') ?? res.subtype) || 'sans message';
    const status = res.api_error_status ? `, statut ${res.api_error_status}` : '';
    // Authentication or subscription limits fail every remaining call the same way: give up at
    // once (heuristic edition) instead of spending two attempts per batch.
    if (isAuthError(message, res.api_error_status)) {
      throw new ModelUnavailableError(`abonnement Claude refusé (${message}${status})`);
    }
    if (isLimitError(message, res.api_error_status)) {
      throw new ModelUnavailableError(`limite de l'abonnement Claude atteinte (${message}${status})`);
    }
    return fail(`erreur de la CLI (${message}${status})`, usage, model);
  }
  if (res.stop_reason === 'refusal') return fail('refus du modèle', usage, model);
  if (res.structured_output === undefined || res.structured_output === null) {
    return fail(
      res.stop_reason === 'max_tokens' ? 'réponse tronquée' : 'sortie structurée absente',
      usage,
      model,
    );
  }
  const parsed = req.schema.safeParse(res.structured_output);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail(
      `sortie invalide (${issue ? `${issue.path.join('.')}: ${issue.message}` : 'schéma'})`,
      usage,
      model,
    );
  }
  return { output: parsed.data, problem: null, usage, model };
}

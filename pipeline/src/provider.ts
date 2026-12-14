// Who runs the model calls, chosen in config/settings.yaml (`curateur.fournisseur`):
//   abonnement  the Claude Code CLI on Romain's Claude subscription (default, nothing billed)
//   api         the Anthropic API, billed per token
// The choice is explicit and logged. An unavailable provider means heuristic mode: the pipeline
// never switches silently from one paid provider to the other.
import Anthropic from '@anthropic-ai/sdk';
import type { Fournisseur } from '../../shared/schema.ts';
import { type CliRunner, createCliModelCall } from './claude-cli.ts';
import type { CostTracker } from './cost.ts';
import { createModelCall, type ModelCall } from './curate.ts';
import type { Journal } from './util.ts';

export interface Availability {
  ok: boolean;
  /** French line for the journal, in both cases. */
  message: string;
}

/**
 * The subscription needs CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`); locally, a working
 * `claude` login is enough when ALTITUDE_CLI_LOCAL=1. The API needs ANTHROPIC_API_KEY.
 */
export function providerAvailability(f: Fournisseur, env: NodeJS.ProcessEnv = process.env): Availability {
  if (f === 'abonnement') {
    // A secret pasted from an empty clipboard arrives as blanks: treat it as missing.
    if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) {
      return {
        ok: true,
        message: 'Modèle : abonnement Claude, par la CLI claude (jeton CLAUDE_CODE_OAUTH_TOKEN).',
      };
    }
    if (env.ALTITUDE_CLI_LOCAL === '1') {
      return {
        ok: true,
        message: 'Modèle : abonnement Claude, par la CLI claude et sa session locale (ALTITUDE_CLI_LOCAL=1).',
      };
    }
    return {
      ok: false,
      message:
        "Fournisseur « abonnement » choisi mais CLAUDE_CODE_OAUTH_TOKEN est absent ou vide : mode de secours sans modèle (pas de bascule vers l'API).",
    };
  }
  if (env.ANTHROPIC_API_KEY?.trim()) {
    return { ok: true, message: "Modèle : API Anthropic, facturée à l'usage (ANTHROPIC_API_KEY)." };
  }
  return {
    ok: false,
    message:
      "Fournisseur « api » choisi mais ANTHROPIC_API_KEY est absente : mode de secours sans modèle (pas de bascule vers l'abonnement).",
  };
}

export function createProviderCall(
  f: Fournisseur,
  ctx: { cost: CostTracker; journal: Journal; timeoutMs: number; runner?: CliRunner },
): ModelCall {
  if (f === 'api') return createModelCall(new Anthropic(), ctx.cost, ctx.journal);
  return createCliModelCall(ctx.cost, ctx.journal, { runner: ctx.runner, timeoutMs: ctx.timeoutMs });
}

/** Cost of a one-off command (library, subscriptions), in French. */
export function costLabel(f: Fournisseur, usd: number): string {
  return f === 'abonnement'
    ? `${usd.toFixed(3)} $ en équivalent API, couverts par l'abonnement`
    : `${usd.toFixed(3)} $`;
}

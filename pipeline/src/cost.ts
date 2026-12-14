// Token usage and cost accounting, from the `usage` block of each Claude API response and the
// prices in config/settings.yaml (`tarifs_usd_par_mtok`). On the subscription, the CLI reports its
// own API-equivalent cost (`total_cost_usd`), which is used as is.
import type { Tarif } from './config.ts';

/** The usage fields we bill on (a subset of the SDK's usage object). */
export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function callCost(usage: TokenUsage, tarif: Tarif): number {
  return (
    (usage.input_tokens * tarif.entree +
      usage.output_tokens * tarif.sortie +
      (usage.cache_creation_input_tokens ?? 0) * tarif.cache_ecriture +
      (usage.cache_read_input_tokens ?? 0) * tarif.cache_lecture) /
    1_000_000
  );
}

/** Runs happen every 3 days, so a month is about 10 runs. */
export const RUNS_PER_MONTH = 10;

export function projectedMonthly(runCost: number): number {
  return runCost * RUNS_PER_MONTH;
}

export class CostTracker {
  readonly tarifs: Record<string, Tarif>;
  inputTokens = 0;
  outputTokens = 0;
  cacheReadTokens = 0;
  cacheWriteTokens = 0;
  usd = 0;
  calls = 0;

  constructor(tarifs: Record<string, Tarif>) {
    this.tarifs = tarifs;
  }

  /**
   * Price a call with the model that actually served it (a server-side fallback can switch
   * models), falling back to the requested model's price, then to the most expensive known one.
   * `knownUsd`, when given, is a cost already computed by the caller (the CLI's `total_cost_usd`).
   */
  add(usage: TokenUsage, servedBy: string, requested: string, knownUsd?: number): number {
    const tarif = this.tarifs[servedBy] ?? this.tarifs[requested] ?? this.maxTarif();
    const known = knownUsd !== undefined && Number.isFinite(knownUsd) && knownUsd >= 0;
    const cost = known ? knownUsd : callCost(usage, tarif);
    this.inputTokens += usage.input_tokens;
    this.outputTokens += usage.output_tokens;
    this.cacheReadTokens += usage.cache_read_input_tokens ?? 0;
    this.cacheWriteTokens += usage.cache_creation_input_tokens ?? 0;
    this.usd += cost;
    this.calls++;
    return cost;
  }

  monthly(): number {
    return projectedMonthly(this.usd);
  }

  alert(budgetUsd: number): boolean {
    return this.monthly() > budgetUsd;
  }

  private maxTarif(): Tarif {
    const all = Object.values(this.tarifs);
    return all.reduce((a, b) => (b.sortie > a.sortie ? b : a), all[0]!);
  }
}

export function roundUsd(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}

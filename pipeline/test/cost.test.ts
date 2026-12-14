import { describe, expect, it } from 'vitest';
import { CostTracker, callCost, projectedMonthly } from '../src/cost.ts';
import { cfg } from './helpers.ts';

describe('cost', () => {
  const tarifs = () => cfg().settings.tarifs_usd_par_mtok;

  it('prices input, output, cache writes and cache reads per million tokens', () => {
    const sonnet = tarifs()['claude-sonnet-5-5']!;
    const usd = callCost(
      {
        input_tokens: 1_000_000,
        output_tokens: 100_000,
        cache_creation_input_tokens: 200_000,
        cache_read_input_tokens: 2_000_000,
      },
      sonnet,
    );
    // 1 M x 2 + 0.1 M x 10 + 0.2 M x 2.5 + 2 M x 0.10
    expect(usd).toBeCloseTo(2 + 1 + 0.5 + 0.2, 10);
  });

  it('accumulates calls, prices by the model that served the call, and projects 10 runs a month', () => {
    const t = new CostTracker(tarifs());
    t.add({ input_tokens: 100_000, output_tokens: 20_000 }, 'claude-sonnet-5-5', 'claude-sonnet-5-5');
    t.add(
      { input_tokens: 10_000, output_tokens: 5_000, cache_read_input_tokens: 50_000 },
      'claude-opus-5-5',
      'claude-opus-5-5',
    );
    expect(t.usd).toBeCloseTo(0.2 + 0.2 + 0.04 + 0.1 + 0.01, 10);
    expect(t.inputTokens).toBe(110_000);
    expect(t.outputTokens).toBe(25_000);
    expect(t.cacheReadTokens).toBe(50_000);
    expect(t.monthly()).toBeCloseTo(t.usd * 10, 10);
    expect(projectedMonthly(1.6)).toBeCloseTo(16, 10);
  });

  it('flags a projected monthly cost above the budget', () => {
    const t = new CostTracker(tarifs());
    t.add({ input_tokens: 400_000, output_tokens: 80_000 }, 'claude-opus-5-5', 'claude-opus-5-5');
    expect(t.usd).toBeCloseTo(3.2, 10);
    expect(t.alert(15)).toBe(true);
    expect(new CostTracker(tarifs()).alert(15)).toBe(false);
  });

  it('falls back to the requested model, then to the most expensive price, for unknown models', () => {
    const t = new CostTracker(tarifs());
    t.add({ input_tokens: 1_000_000, output_tokens: 0 }, 'claude-unknown', 'claude-sonnet-5-5');
    expect(t.usd).toBeCloseTo(2, 10);
    t.add({ input_tokens: 1_000_000, output_tokens: 0 }, 'claude-unknown', 'claude-unknown-too');
    expect(t.usd).toBeCloseTo(6, 10);
  });
});

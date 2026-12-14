// Step 2: discovery through search.list (100 units per query). Queries rotate across
// categories from one run to the next so that each run stays under the per-run cap.
import type { Origin, QueriesFile, SourceLevel } from './config.ts';
import type { Lead } from './types.ts';
import type { SearchHit } from './youtube.ts';

export interface Query {
  categorie: string;
  q: string;
  langue: 'fr' | 'en';
}

/**
 * Interleave queries by category (first query of every category, then the second ones...),
 * so that consecutive slices of the list cover as many categories as possible.
 */
export function rotationOrder(queries: QueriesFile): Query[] {
  const cats = Object.entries(queries);
  const longest = Math.max(0, ...cats.map(([, list]) => list.length));
  const out: Query[] = [];
  for (let i = 0; i < longest; i++) {
    for (const [categorie, list] of cats) {
      const q = list[i];
      if (q) out.push({ categorie, q: q.q, langue: q.langue });
    }
  }
  return out;
}

/** The queries of this run, starting at `cursor` and wrapping around, plus the next cursor. */
export function pickQueries(order: Query[], cursor: number, max: number): { picked: Query[]; next: number } {
  if (order.length === 0 || max <= 0) return { picked: [], next: 0 };
  const n = Math.min(max, order.length);
  const start = ((cursor % order.length) + order.length) % order.length;
  const picked: Query[] = [];
  for (let i = 0; i < n; i++) picked.push(order[(start + i) % order.length]!);
  return { picked, next: (start + n) % order.length };
}

export interface DiscoverDeps {
  search: (q: Query) => Promise<SearchHit[]>;
  /** Level of a known channel (sources.yaml and overrides), if any. */
  channelLevel: (channelId: string) => SourceLevel | null;
}

/**
 * Run the picked queries. A hit from a known channel keeps that channel's level; hits from
 * excluded or unclassified channels are dropped here (the hard filter would drop them anyway).
 */
export async function discover(
  picked: Query[],
  deps: DiscoverDeps,
): Promise<{ leads: Lead[]; failures: number }> {
  const leads: Lead[] = [];
  const seen = new Set<string>();
  let failures = 0;
  for (const q of picked) {
    let hits: SearchHit[];
    try {
      hits = await deps.search(q);
    } catch (err) {
      failures++;
      // Quota exhausted: stop searching, keep what we have.
      if ((err as { reason?: string }).reason === 'quotaExceeded') break;
      continue;
    }
    for (const h of hits) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      const level = deps.channelLevel(h.channelId);
      if (level === 'exclue' || level === 'a_classer') continue;
      const origin: Origin = level ?? 'decouverte';
      leads.push({ id: h.id, origin, reserve: false, short: false, query: q.q });
    }
  }
  return { leads, failures };
}

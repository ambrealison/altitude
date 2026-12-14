// Step 11: publication. Writes data/editions/<date>.json and data/latest.json; the workflow
// commits, pushes and calls the deploy workflow. Also the 70-hour rule and recent editions.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Edition, Library, type Video } from '../../shared/schema.ts';
import { editionStats } from './assemble.ts';
import { isoDay, isoSeconds, readJson, readJsonIfExists, writeJson } from './util.ts';

/** Hours since the last edition, or null when there is none. */
export function hoursSinceLastEdition(publishedAt: string | null, now: Date): number | null {
  if (!publishedAt) return null;
  const t = Date.parse(publishedAt);
  return Number.isNaN(t) ? null : (now.getTime() - t) / 3_600_000;
}

/**
 * The daily run only publishes when the last edition is at least `seuilHeures` old (70 h for a
 * 72 h rhythm: cron "every 3 days" drifts at month ends). `force` ignores the rule.
 */
export function shouldPublish(opts: {
  latestPublishedAt: string | null;
  now: Date;
  seuilHeures: number;
  force: boolean;
}): { run: boolean; hours: number | null } {
  const hours = hoursSinceLastEdition(opts.latestPublishedAt, opts.now);
  if (opts.force || hours === null) return { run: true, hours };
  return { run: hours >= opts.seuilHeures, hours };
}

export function readLatestPublishedAt(root: string): string | null {
  const latest = readJsonIfExists<{ publiee_le?: string }>(join(root, 'data', 'latest.json'));
  return latest?.publiee_le ?? null;
}

/** Editions in data/editions, newest first. */
export function readEditions(root: string, limit = Number.POSITIVE_INFINITY): Edition[] {
  const dir = join(root, 'data', 'editions');
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse()
    .slice(0, limit);
  const out: Edition[] = [];
  for (const f of files) {
    const r = Edition.safeParse(readJson(join(dir, f)));
    if (r.success) out.push(r.data);
  }
  return out;
}

/** Ids proposed in the last `n` editions. */
export function recentlyProposed(editions: Edition[], n: number): Set<string> {
  return new Set(editions.slice(0, n).flatMap((e) => e.videos.map((v) => v.id)));
}

export function readLibrary(root: string): Library {
  const raw = readJsonIfExists(join(root, 'data', 'library.json'));
  if (!raw) return { schema: 1, maj_le: null, videos: [] };
  return Library.parse(raw);
}

export function buildEdition(opts: {
  now: Date;
  heuresEntreEditions: number;
  edito: string;
  secours: boolean;
  pistes: string[];
  joker: string | null;
  videos: Video[];
}): Edition {
  const next = new Date(opts.now.getTime() + opts.heuresEntreEditions * 3_600_000);
  return {
    schema: 1,
    id: isoDay(opts.now),
    publiee_le: isoSeconds(opts.now),
    prochaine_le: isoSeconds(next),
    edito: opts.edito,
    secours: opts.secours,
    pistes: opts.pistes,
    joker: opts.joker,
    stats: editionStats(opts.videos),
    videos: opts.videos,
  };
}

export function writeEdition(root: string, edition: Edition): void {
  const parsed = Edition.parse(edition);
  writeJson(join(root, 'data', 'editions', `${parsed.id}.json`), parsed);
  writeJson(join(root, 'data', 'latest.json'), parsed);
}

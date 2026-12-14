// Small helpers shared by the pipeline modules: files, dates, text normalisation, run journal.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function readJsonIfExists<T = unknown>(path: string): T | null {
  return existsSync(path) ? readJson<T>(path) : null;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.endsWith('\n') ? text : `${text}\n`);
}

/** ISO timestamp without milliseconds, as used in published files. */
export function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function monthId(d: Date): string {
  return d.toISOString().slice(0, 7);
}

export function previousMonthId(d: Date): string {
  const prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return monthId(prev);
}

const MOIS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

/** "2026-12-14" -> "14 décembre 2026". */
export function frenchDate(day: string): string {
  const [y, m, d] = day.split('-').map((x) => Number.parseInt(x, 10));
  return `${d} ${MOIS[(m ?? 1) - 1]} ${y}`;
}

/** "2026-12" -> "décembre 2026". */
export function frenchMonth(month: string): string {
  const [y, m] = month.split('-').map((x) => Number.parseInt(x, 10));
  return `${MOIS[(m ?? 1) - 1]} ${y}`;
}

/** Lowercase, strip accents, collapse whitespace: for case- and accent-insensitive matching. */
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Lowercase letters and digits only ("Blitz Stream LIVE" -> "blitzstreamlive"). */
export function compact(text: string): string {
  return normalize(text).replace(/[^a-z0-9]/g, '');
}

/** True when `term` appears in `text` as a whole word or phrase (accent and case insensitive). */
export function containsTerm(text: string, term: string): boolean {
  const t = normalize(term);
  if (!t) return false;
  const hay = normalize(text);
  let from = 0;
  for (;;) {
    const i = hay.indexOf(t, from);
    if (i < 0) return false;
    const before = i === 0 ? '' : hay[i - 1]!;
    const after = hay[i + t.length] ?? '';
    const isWord = (c: string) => /[\p{L}\p{N}]/u.test(c);
    const startOk = !isWord(t[0]!) || before === '' || !isWord(before);
    const endOk = !isWord(t.at(-1)!) || after === '' || !isWord(after);
    if (startOk && endOk) return true;
    from = i + 1;
  }
}

export function minutes(seconds: number): number {
  return Math.round(seconds / 60);
}

/** "1 h 05" or "48 min". */
export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/** Run up to `limit` async tasks at once, preserving input order in the result. */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Run journal: counts per step and readable French lines, printed to stdout and appended to
 * the GitHub job summary. Never put secrets or private feedback content in it (job logs of a
 * public repository are public).
 */
export class Journal {
  readonly lines: string[] = [];
  readonly counts: Record<string, number> = {};

  log(line: string): void {
    this.lines.push(line);
    console.log(line);
  }

  count(step: string, n: number): void {
    this.counts[step] = n;
  }
}

export function appendStepSummary(markdown: string): void {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (path) appendFileSync(path, `${markdown}\n`);
}

export function setGithubOutput(values: Record<string, string>): void {
  const path = process.env.GITHUB_OUTPUT;
  if (!path) return;
  for (const [k, v] of Object.entries(values)) appendFileSync(path, `${k}=${v.replace(/\n/g, ' ')}\n`);
}

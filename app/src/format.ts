// French formatting helpers (dates, durations). No dependency: Intl only.

const DAY_LONG = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const DAY_SHORT = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric' });
const DATE_PLAIN = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/** "lundi 14 décembre" */
export function dayLong(iso: string | Date): string {
  return DAY_LONG.format(typeof iso === 'string' ? new Date(iso) : iso);
}

/** "jeudi 17" */
export function dayShort(iso: string | Date): string {
  return DAY_SHORT.format(typeof iso === 'string' ? new Date(iso) : iso);
}

/** "14 décembre 2026" */
export function datePlain(iso: string | Date): string {
  return DATE_PLAIN.format(typeof iso === 'string' ? new Date(iso) : iso);
}

/** Edition ids and day strings ("2026-12-14") read as local noon to avoid timezone drift. */
export function dayFromId(id: string): Date {
  return new Date(`${id}T12:00:00`);
}

/** "49 min", "1 h 20", "3 h" */
export function duration(seconds: number): string {
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}

/** "il y a 3 jours" style age in days, rounded down. */
export function ageInDays(iso: string, now = new Date()): number {
  return Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n > 1 ? many : one}`;
}

export function todayId(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * French typography for display: curly apostrophes, and a no-break space before : ; ? !
 * and inside guillemets, so that punctuation never starts a line.
 */
export function typo(text: string): string {
  return text
    .replace(/'/g, '\u2019')
    .replace(/ ([:;?!»])/g, '\u00a0$1')
    .replace(/« /g, '«\u00a0');
}

/** Join metadata with a middle dot that never starts a line. */
export function metaLine(parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join('\u00a0· ');
}

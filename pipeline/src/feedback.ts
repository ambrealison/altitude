// Feedback from the private data repository (spec 10.2, 10.3, 10.4): channel trust and
// exclusions (overrides.json), learned tastes (gouts.md), the notebook (carnet/), and the
// monthly synthesis (syntheses/). Nothing here is printed in detail: job logs are public.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  type Carnet,
  type CarnetEntry,
  ChannelId,
  FeedbackEvent,
  PILIERS,
  type Pilier,
  sanitizeDashes,
  VERDICTS,
} from '../../shared/schema.ts';
import type { Config, Effort } from './config.ts';
import { callWithRetry, type ModelCall } from './curate.ts';
import {
  frenchDate,
  frenchMonth,
  isoDay,
  isoSeconds,
  type Journal,
  normalize,
  readJsonIfExists,
  writeText,
} from './util.ts';

type Event = z.infer<typeof FeedbackEvent>;
type Entry = z.infer<typeof CarnetEntry>;

// ---------- Files of the data repository ----------

export const Overrides = z.object({
  schema: z.literal(1),
  chaines: z.record(
    ChannelId,
    z.object({
      confiance: z.number(),
      niveau: z.literal('exclue').optional(),
      raison: z.string().optional(),
      depuis: z.string().optional(),
    }),
  ),
});
export type Overrides = z.infer<typeof Overrides>;

export const Etat = z.object({
  schema: z.literal(1),
  dernier_evenement_ts: z.string().nullable(),
  curseur_decouverte: z.number().int().nonnegative(),
  derniere_synthese: z.string().nullable(),
});
export type Etat = z.infer<typeof Etat>;

export const EMPTY_OVERRIDES: Overrides = { schema: 1, chaines: {} };
export const EMPTY_ETAT: Etat = {
  schema: 1,
  dernier_evenement_ts: null,
  curseur_decouverte: 0,
  derniere_synthese: null,
};

export function loadOverrides(dataDir: string): Overrides {
  const raw = readJsonIfExists(join(dataDir, 'overrides.json'));
  if (!raw) return structuredClone(EMPTY_OVERRIDES);
  const r = Overrides.safeParse(raw);
  if (!r.success) throw new Error('overrides.json invalide dans le dépôt de données');
  return r.data;
}

export function loadEtat(path: string): Etat {
  const raw = readJsonIfExists(path);
  const r = Etat.safeParse(raw);
  return r.success ? r.data : structuredClone(EMPTY_ETAT);
}

export function loadEvents(dataDir: string): { events: Event[]; invalid: number } {
  const dir = join(dataDir, 'feedback', 'events');
  if (!existsSync(dir)) return { events: [], invalid: 0 };
  const events: Event[] = [];
  let invalid = 0;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
      const r = FeedbackEvent.safeParse(JSON.parse(readFileSync(join(dir, name), 'utf8')));
      if (r.success) events.push(r.data);
      else invalid++;
    } catch {
      invalid++;
    }
  }
  events.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1));
  return { events, invalid };
}

/** Every video Romain interacted with: it never comes back in an edition. */
export function seenIds(events: Event[]): Set<string> {
  return new Set(events.map((e) => e.video_id));
}

export function newEventsSince(events: Event[], since: string | null): Event[] {
  return since ? events.filter((e) => e.ts > since) : events;
}

// ---------- Channel trust and exclusions ----------

export const TRUST_DELTA: Record<string, number> = {
  pepite: 1,
  bien: 0.3,
  bof: -0.5,
  bullshit: -2,
  ecarte: -0.25,
};
const TRUST_MIN = -5;
const TRUST_MAX = 5;
const EXCLUSION_WINDOW_MS = 30 * 86_400_000;
export const EXCLUSION_REASON = 'deux verdicts Bullshit en 30 jours';

function trustDelta(e: Event): number {
  if (e.type === 'verdict') return TRUST_DELTA[e.verdict] ?? 0;
  if (e.type === 'ecarte') return TRUST_DELTA.ecarte!;
  return 0;
}

/**
 * Apply new events to channel trust; two Bullshit verdicts on the same channel within 30
 * days (at least one of them new) set it to `exclue`. Returns the excluded channel ids.
 */
export function applyTrust(
  overrides: Overrides,
  allEvents: Event[],
  fresh: Event[],
  now: Date,
): { overrides: Overrides; excluded: string[] } {
  const out: Overrides = structuredClone(overrides);
  for (const e of fresh) {
    const d = trustDelta(e);
    if (!e.chaine_id || d === 0) continue;
    const cur = out.chaines[e.chaine_id] ?? { confiance: 0 };
    cur.confiance = Math.round(Math.max(TRUST_MIN, Math.min(TRUST_MAX, cur.confiance + d)) * 100) / 100;
    out.chaines[e.chaine_id] = cur;
  }
  const freshIds = new Set(fresh.map((e) => e.id));
  const excluded: string[] = [];
  const bullshit = allEvents.filter((e) => e.type === 'verdict' && e.verdict === 'bullshit' && e.chaine_id);
  const byChannel = new Map<string, Event[]>();
  for (const e of bullshit) byChannel.set(e.chaine_id!, [...(byChannel.get(e.chaine_id!) ?? []), e]);
  for (const [channel, list] of byChannel) {
    if (out.chaines[channel]?.niveau === 'exclue') continue;
    // Count one verdict per video: rating the same video twice is not two signals.
    const perVideo = [...new Map(list.map((e) => [e.video_id, e] as const)).values()].sort((a, b) =>
      a.ts < b.ts ? -1 : 1,
    );
    const hit = perVideo.some((later, i) =>
      perVideo
        .slice(0, i)
        .some(
          (earlier) =>
            (freshIds.has(later.id) || freshIds.has(earlier.id)) &&
            Date.parse(later.ts) - Date.parse(earlier.ts) <= EXCLUSION_WINDOW_MS,
        ),
    );
    if (hit) {
      const cur = out.chaines[channel] ?? { confiance: 0 };
      out.chaines[channel] = { ...cur, niveau: 'exclue', raison: EXCLUSION_REASON, depuis: isoDay(now) };
      excluded.push(channel);
    }
  }
  return { overrides: out, excluded };
}

// ---------- Learned tastes (gouts.md) ----------

/** What the pipeline knows about a video, from published editions and the library. */
export interface VideoInfo {
  titre_sobre: string;
  chaine: string;
  pilier: Pilier;
  categorie: string;
  duree_s: number;
}

const VERDICT_LABEL: Record<string, string> = {
  pepite: 'Pépite',
  bien: 'Bien',
  bof: 'Bof',
  bullshit: 'Bullshit',
};

/** Reason chips of the reflection card, phrased as a rule. Unknown reasons are kept verbatim. */
const REASON_PHRASE: Record<string, string> = {
  'trop basique': 'trop basique, viser plus exigeant',
  'trop long': "trop long pour ce qu'il apporte",
  putaclic: 'putaclic',
  anxiogene: 'anxiogène',
  'hors sujet': 'hors sujet',
  'deja vu': 'déjà vu, éviter les redites',
  'trop technique': 'trop technique',
  'intervenant pas fiable': 'intervenant pas fiable',
};

export function reasonPhrase(raw: string): string {
  const key = normalize(raw.replace(/[_-]+/g, ' '));
  return REASON_PHRASE[key] ?? cleanLine(raw);
}

function cleanLine(text: string): string {
  const t = sanitizeDashes(text.replace(/\s+/g, ' ').trim()).replace(/[.;]+$/, '');
  return t.length > 160 ? `${t.slice(0, 159).trimEnd()}.` : t;
}

function describe(e: Event, info: Map<string, VideoInfo>, cfg: Pick<Config, 'vocab'>): string {
  const known = info.get(e.video_id);
  const titre = e.titre_sobre ?? known?.titre_sobre ?? e.video_id;
  const parts: string[] = [];
  if (known?.chaine) parts.push(known.chaine);
  const cat = e.categorie ?? known?.categorie;
  if (cat) parts.push(cfg.vocab.categoryLabel.get(cat)?.court ?? cat);
  return `« ${cleanLine(titre)} »${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

/**
 * Deterministic lines for gouts.md from new events: one idea per line. An explicit reason is
 * a rule from the first time; a Pépite or a Bullshit without reason is still a clear signal.
 */
export function goutsLines(
  fresh: Event[],
  info: Map<string, VideoInfo>,
  cfg: Pick<Config, 'vocab'>,
  excludedChannels: Array<{ id: string; nom: string | null }> = [],
): string[] {
  const lines: string[] = [];
  for (const e of fresh) {
    const what = describe(e, info, cfg);
    if (e.type === 'verdict') {
      const label = VERDICT_LABEL[e.verdict] ?? e.verdict;
      const reasons = e.raisons.map((r) => r.trim()).filter(Boolean);
      for (const r of reasons) lines.push(`${label} pour ${what} : ${reasonPhrase(r)}.`);
      if (!reasons.length && e.verdict === 'pepite') lines.push(`Pépite : ${what}, à prendre comme modèle.`);
      if (!reasons.length && e.verdict === 'bullshit')
        lines.push(`Bullshit : ${what}, ne plus proposer ce genre.`);
    } else if (e.type === 'ecarte' && e.raison?.trim()) {
      lines.push(`Écarté : ${what} : ${reasonPhrase(e.raison)}.`);
    }
  }
  for (const c of excludedChannels) {
    lines.push(`La chaîne ${c.nom ?? c.id} est exclue (${EXCLUSION_REASON}).`);
  }
  return lines.map((l) => `- ${l}`);
}

const LEARNED_HEADING = '## Appris des retours';

/** Append new lines to gouts.md under the learned section, skipping duplicates. */
export function mergeGouts(text: string, lines: string[]): { text: string; added: number } {
  const key = (l: string) => normalize(l.replace(/^\s*-\s*/, ''));
  const existing = new Set(
    text
      .split('\n')
      .filter((l) => l.trim().startsWith('- '))
      .map(key),
  );
  const toAdd: string[] = [];
  for (const l of lines) {
    const k = key(l);
    if (existing.has(k)) continue;
    existing.add(k);
    toAdd.push(l);
  }
  if (!toAdd.length) return { text, added: 0 };
  let out = text.replace(/\s*$/, '\n');
  if (!out.includes(LEARNED_HEADING)) out += `\n${LEARNED_HEADING}\n\n`;
  out += `${toAdd.join('\n')}\n`;
  return { text: out, added: toAdd.length };
}

// ---------- Notebook (carnet) ----------

/** Rebuild the notebook from all events: one entry per video with a verdict or a note. */
export function buildCarnet(events: Event[], info: Map<string, VideoInfo>, now: Date): Carnet {
  const byVideo = new Map<string, Entry>();
  const touched = new Map<string, string>();
  for (const e of events) {
    if (e.type !== 'verdict' && e.type !== 'note') continue;
    const cur: Entry = byVideo.get(e.video_id) ?? {
      date: isoDay(new Date(e.ts)),
      video_id: e.video_id,
      titre_sobre: null,
      url: `https://www.youtube.com/watch?v=${e.video_id}`,
      verdict: null,
      raisons: [],
      note: null,
      altera: false,
    };
    cur.titre_sobre = e.titre_sobre ?? cur.titre_sobre ?? info.get(e.video_id)?.titre_sobre ?? null;
    if (e.type === 'verdict') {
      cur.verdict = e.verdict;
      cur.raisons = e.raisons;
    } else {
      if (e.texte.trim()) cur.note = sanitizeDashes(e.texte.trim());
      cur.altera = cur.altera || e.altera;
    }
    touched.set(e.video_id, e.ts);
    cur.date = isoDay(new Date(e.ts));
    byVideo.set(e.video_id, cur);
  }
  const entrees = [...byVideo.values()].sort((a, b) => {
    const ta = touched.get(a.video_id)!;
    const tb = touched.get(b.video_id)!;
    return ta < tb ? 1 : ta > tb ? -1 : 0;
  });
  return { schema: 1, maj_le: isoSeconds(now), entrees };
}

/** One markdown file per month: carnet/AAAA-MM.md. */
export function carnetMarkdown(carnet: Carnet): Map<string, string> {
  const months = new Map<string, Entry[]>();
  for (const e of carnet.entrees) {
    const m = e.date.slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), e]);
  }
  const out = new Map<string, string>();
  for (const [m, entries] of months) {
    const lines = [`# Carnet, ${frenchMonth(m)}`, ''];
    for (const e of entries) {
      lines.push(`## ${frenchDate(e.date)} : ${e.titre_sobre ?? e.video_id}`, '', `- Lien : ${e.url}`);
      if (e.verdict) {
        const r = e.raisons.length ? ` (${e.raisons.join(', ')})` : '';
        lines.push(`- Verdict : ${VERDICT_LABEL[e.verdict]}${r}`);
      }
      if (e.note) lines.push(`- Note : ${e.note}`);
      lines.push(`- Idée pour Altera : ${e.altera ? 'oui' : 'non'}`, '');
    }
    out.set(m, lines.join('\n'));
  }
  return out;
}

// ---------- Monthly synthesis ----------

export interface MonthDigest {
  month: string;
  entries: Entry[];
  minutesByPilier: Record<Pilier, number>;
  ecartes: Array<{ titre: string; categorie: string | null; raison: string | null }>;
  verdicts: Record<string, number>;
}

export function monthDigest(
  events: Event[],
  carnet: Carnet,
  month: string,
  info: Map<string, VideoInfo>,
): MonthDigest {
  const inMonth = events.filter((e) => e.ts.startsWith(month));
  const watched = new Map<string, { pilier: Pilier | null; s: number }>();
  for (const e of inMonth) {
    const pilier = e.pilier ?? info.get(e.video_id)?.pilier ?? null;
    const cur = watched.get(e.video_id) ?? { pilier, s: 0 };
    if (e.type === 'progression') cur.s = Math.max(cur.s, e.regarde_s);
    if (e.type === 'vu' && cur.s === 0) cur.s = info.get(e.video_id)?.duree_s ?? 0;
    watched.set(e.video_id, cur);
  }
  const minutesByPilier = { impact: 0, monde: 0, interieur: 0 } as Record<Pilier, number>;
  for (const w of watched.values()) if (w.pilier) minutesByPilier[w.pilier] += w.s / 60;
  for (const p of PILIERS) minutesByPilier[p] = Math.round(minutesByPilier[p]);
  const verdicts: Record<string, number> = {};
  for (const v of VERDICTS) verdicts[v] = 0;
  for (const e of inMonth) if (e.type === 'verdict') verdicts[e.verdict] = (verdicts[e.verdict] ?? 0) + 1;
  return {
    month,
    entries: carnet.entrees.filter((e) => e.date.startsWith(month)),
    minutesByPilier,
    ecartes: inMonth
      .filter((e) => e.type === 'ecarte')
      .map((e) => ({
        titre: e.titre_sobre ?? info.get(e.video_id)?.titre_sobre ?? e.video_id,
        categorie: e.categorie,
        raison: e.type === 'ecarte' ? e.raison : null,
      })),
    verdicts,
  };
}

export const SynthesisSchema = z.object({
  appris: z.array(z.string()).max(5),
  idees_altera: z.array(z.string()),
  angle_mort: z.string(),
  suggestions: z.array(z.string()).length(3),
});
export type Synthesis = z.infer<typeof SynthesisSchema>;

const SYNTHESIS_PROMPT = `Tu es le rédacteur en chef d'Altitude, l'application vidéo personnelle de Romain. Tu écris la synthèse du mois écoulé à partir de son carnet (verdicts, notes) et de ses retours.

Rends :
- \`appris\` : ce qu'il a appris, 5 points au maximum, chacun fondé sur une note ou un verdict fourni ;
- \`idees_altera\` : les idées pour Altera tirées des notes marquées comme telles (liste vide s'il n'y en a pas) ;
- \`angle_mort\` : une phrase sur ce qu'il a évité ou écarté systématiquement (piliers, catégories, formats) ;
- \`suggestions\` : exactement 3 suggestions concrètes pour le mois suivant.

N'invente rien : appuie-toi seulement sur les données fournies. Ton sobre, phrases courtes, sans flatterie, en français, aucun tiret cadratin ni demi-cadratin.`;

export function synthesisMarkdown(d: MonthDigest, s: Synthesis): string {
  const clean = (t: string) => sanitizeDashes(t.replace(/\s+/g, ' ').trim());
  const total = PILIERS.reduce((a, p) => a + d.minutesByPilier[p], 0);
  const pct = (p: Pilier) => (total ? Math.round((d.minutesByPilier[p] / total) * 100) : 0);
  const lines = [`# Synthèse de ${frenchMonth(d.month)}`, '', "## Ce que j'ai appris", ''];
  lines.push(...(s.appris.length ? s.appris.map((a) => `- ${clean(a)}`) : ['- Rien de noté ce mois-ci.']));
  lines.push('', '## Idées pour Altera', '');
  lines.push(
    ...(s.idees_altera.length ? s.idees_altera.map((a) => `- ${clean(a)}`) : ['- Aucune ce mois-ci.']),
  );
  lines.push('', '## Répartition réelle entre piliers', '');
  for (const p of PILIERS) lines.push(`- ${p} : ${d.minutesByPilier[p]} min (${pct(p)} %)`);
  lines.push('', '## Angle mort', '', clean(s.angle_mort), '', '## Pour le mois prochain', '');
  lines.push(...s.suggestions.map((a, i) => `${i + 1}. ${clean(a)}`));
  return `${lines.join('\n')}\n`;
}

export async function generateSynthesis(
  digest: MonthDigest,
  ctx: { call: ModelCall; model: string; effort: Effort; journal: Journal },
): Promise<string | null> {
  const out = await callWithRetry(
    ctx.call,
    {
      label: `Synthèse ${digest.month}`,
      model: ctx.model,
      effort: ctx.effort,
      maxTokens: 16000,
      system: [{ type: 'text', text: SYNTHESIS_PROMPT }],
      user: JSON.stringify(digest, null, 1),
      schema: SynthesisSchema,
    },
    () => null,
    ctx.journal,
  );
  return out ? synthesisMarkdown(digest, out) : null;
}

// ---------- Video lookup from published files ----------

export function videoInfoFrom(
  lists: Array<
    Array<{
      id: string;
      titre_sobre: string;
      chaine: string;
      pilier: Pilier;
      categorie: string;
      duree_s: number;
    }>
  >,
): Map<string, VideoInfo> {
  const out = new Map<string, VideoInfo>();
  for (const list of lists) {
    for (const v of list) {
      out.set(v.id, {
        titre_sobre: v.titre_sobre,
        chaine: v.chaine,
        pilier: v.pilier,
        categorie: v.categorie,
        duree_s: v.duree_s,
      });
    }
  }
  return out;
}

// ---------- One pass over the data repository ----------

export interface FeedbackRun {
  overrides: Overrides;
  events: Event[];
  fresh: Event[];
  gouts: string;
  carnet: Carnet;
  /** State with `dernier_evenement_ts` advanced; written by the caller. */
  etat: Etat;
  excluded: string[];
  goutsAdded: number;
}

function writeIfChanged(path: string, content: string): boolean {
  const cur = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (cur === content) return false;
  writeText(path, content);
  return true;
}

/**
 * Read events, update trust, exclusions, gouts.md and the notebook. Files are written only
 * when `write` is true and only when their content changes (no empty daily commits).
 */
export function runFeedback(
  dataDir: string,
  cfg: Pick<Config, 'vocab'>,
  info: Map<string, VideoInfo>,
  now: Date,
  journal: Journal,
  opts: { write: boolean; channelName: (id: string) => string | null },
): FeedbackRun {
  const etat = loadEtat(join(dataDir, 'etat.json'));
  const { events, invalid } = loadEvents(dataDir);
  const fresh = newEventsSince(events, etat.dernier_evenement_ts);
  const before = loadOverrides(dataDir);
  const { overrides, excluded } = applyTrust(before, events, fresh, now);
  const goutsPath = join(dataDir, 'gouts.md');
  const goutsBefore = existsSync(goutsPath) ? readFileSync(goutsPath, 'utf8') : '';
  const lines = goutsLines(
    fresh,
    info,
    cfg,
    excluded.map((id) => ({ id, nom: opts.channelName(id) })),
  );
  const merged = mergeGouts(goutsBefore, lines);
  const carnet = buildCarnet(events, info, now);

  if (opts.write) {
    writeIfChanged(join(dataDir, 'overrides.json'), `${JSON.stringify(overrides, null, 2)}\n`);
    if (merged.added) writeText(goutsPath, merged.text);
    const carnetPath = join(dataDir, 'carnet', 'carnet.json');
    const previous = readJsonIfExists<Carnet>(carnetPath);
    if (!previous || JSON.stringify(previous.entrees) !== JSON.stringify(carnet.entrees)) {
      writeText(carnetPath, `${JSON.stringify(carnet, null, 2)}\n`);
    }
    for (const [month, md] of carnetMarkdown(carnet)) {
      writeIfChanged(join(dataDir, 'carnet', `${month}.md`), `${md.trimEnd()}\n`);
    }
    if (excluded.length) {
      const logPath = join(dataDir, 'journal.md');
      const cur = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '# Journal du pipeline\n\n';
      const add = excluded
        .map(
          (id) =>
            `- ${isoDay(now)} : chaîne ${opts.channelName(id) ?? id} (${id}) passée en exclue, ${EXCLUSION_REASON}.`,
        )
        .join('\n');
      writeText(logPath, `${cur.trimEnd()}\n${add}\n`);
    }
  }

  const last = events.at(-1)?.ts ?? etat.dernier_evenement_ts;
  journal.log(
    `Retours : ${events.length} événements (${fresh.length} nouveaux${invalid ? `, ${invalid} illisibles` : ''}), ` +
      `${merged.added} ligne(s) ajoutée(s) aux goûts, ${excluded.length} chaîne(s) passée(s) en exclue, ` +
      `${carnet.entrees.length} entrée(s) au carnet.`,
  );
  return {
    overrides,
    events,
    fresh,
    gouts: merged.text,
    carnet,
    etat: { ...etat, dernier_evenement_ts: last },
    excluded,
    goutsAdded: merged.added,
  };
}

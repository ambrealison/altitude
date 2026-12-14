// Step 7: curation. Candidates go to Claude in batches with config/curator.md, the closed
// vocabularies and gouts.md as a cached system prompt; the answer is a structured output
// (output_config.format built from a zod schema), validated again here. An invalid batch is
// retried once, then dropped and logged. Also: the no-model heuristic fallback (spec 9.4).
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { ENERGIES, LANGUES, type Pilier, sanitizeDashes, type Video } from '../../shared/schema.ts';
import { formatTimestamp } from '../../shared/text.ts';
import {
  type Config,
  type Effort,
  type Origin,
  type Settings,
  type Vocabulary,
  vocabularyText,
} from './config.ts';
import type { CostTracker, TokenUsage } from './cost.ts';
import type { Candidate } from './types.ts';
import { containsTerm, isoDay, type Journal, mapPool } from './util.ts';

// ---------- Model call abstraction (mocked in tests) ----------

export type SystemBlocks = Anthropic.Beta.Messages.BetaTextBlockParam[];

export interface ModelRequest<T> {
  label: string;
  model: string;
  effort: Effort;
  maxTokens: number;
  system: SystemBlocks;
  user: string;
  schema: z.ZodType<T>;
}

export interface ModelResponse<T> {
  /** Parsed and zod-validated output, or null (refusal, truncation, invalid output). */
  output: T | null;
  problem: string | null;
  usage: TokenUsage;
  model: string;
}

export type ModelCall = <T>(req: ModelRequest<T>) => Promise<ModelResponse<T>>;

/** The Claude API itself is unavailable (missing or invalid key, outage): switch to heuristic mode. */
export class ModelUnavailableError extends Error {}

/** Server-side fallback on refusals (beta): the API retries the request on a fallback model. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Real implementation over the Anthropic SDK. Uses `beta.messages.create` with
 * `output_config.format` from `betaZodOutputFormat`, then checks `stop_reason` before parsing
 * the text with the format's own zod parser: `messages.parse` throws on invalid output in this
 * SDK version, which would lose the usage of that call and skip the refusal check.
 */
export function createModelCall(
  client: Pick<Anthropic, 'beta'>,
  cost: CostTracker,
  journal: Journal,
): ModelCall {
  return async <T>(req: ModelRequest<T>): Promise<ModelResponse<T>> => {
    const format = betaZodOutputFormat(req.schema);
    let res: Anthropic.Beta.Messages.BetaMessage;
    try {
      res = await client.beta.messages.create({
        model: req.model,
        max_tokens: req.maxTokens,
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
        system: req.system,
        messages: [{ role: 'user', content: req.user }],
        output_config: { format, effort: req.effort },
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError) {
        throw new ModelUnavailableError(`API Claude indisponible (${err.status ?? 'réseau'})`);
      }
      throw err;
    }
    const usage: TokenUsage = res.usage;
    const usd = cost.add(usage, res.model, req.model);
    journal.log(
      `  ${req.label} : ${usage.input_tokens} jetons en entrée, ${usage.cache_read_input_tokens ?? 0} lus en cache, ` +
        `${usage.cache_creation_input_tokens ?? 0} écrits en cache, ${usage.output_tokens} en sortie, ${usd.toFixed(4)} $`,
    );
    if (res.stop_reason === 'refusal')
      return { output: null, problem: 'refus du modèle', usage, model: res.model };
    if (res.stop_reason === 'max_tokens') {
      return { output: null, problem: 'réponse tronquée', usage, model: res.model };
    }
    const text = res.content.find((b) => b.type === 'text');
    if (text?.type !== 'text') return { output: null, problem: 'réponse vide', usage, model: res.model };
    try {
      return { output: format.parse(text.text), problem: null, usage, model: res.model };
    } catch (err) {
      return {
        output: null,
        problem: `sortie invalide (${(err as Error).message.split('\n')[0]})`,
        usage,
        model: res.model,
      };
    }
  };
}

/** Call once, retry once on invalid output; null when both attempts fail. */
export async function callWithRetry<T>(
  call: ModelCall,
  req: ModelRequest<T>,
  validate: (out: T) => string | null,
  journal: Journal,
): Promise<T | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const label = attempt === 1 ? req.label : `${req.label} (relance)`;
    const res = await call({ ...req, label });
    const problem = res.problem ?? (res.output === null ? 'sortie absente' : validate(res.output));
    if (!problem && res.output !== null) return res.output;
    journal.log(`  ${label} : ${problem}`);
  }
  return null;
}

// ---------- Curator schema and prompt ----------

export function curatorItemSchema(vocab: Vocabulary) {
  const cats = vocab.categories as [string, ...string[]];
  const envies = vocab.envies as [string, ...string[]];
  return z.object({
    id: z.string(),
    garder: z.boolean(),
    raison_rejet: z.string().nullable(),
    pilier: z.enum(vocab.piliers as unknown as [Pilier, ...Pilier[]]),
    categorie: z.enum(cats),
    envies: z.array(z.enum(envies)).min(1).max(3),
    energie: z.enum(ENERGIES),
    intense: z.boolean(),
    langue: z.enum(LANGUES),
    score: z.number().min(0).max(10),
    titre_sobre: z.string(),
    note: z.string(),
    pour_altera: z.string().nullable(),
    meilleur_passage: z.object({ debut_s: z.number(), fin_s: z.number(), raison: z.string() }).nullable(),
  });
}

export function curatorOutputSchema(vocab: Vocabulary) {
  return z.object({ videos: z.array(curatorItemSchema(vocab)) });
}
export type CuratorItem = z.infer<ReturnType<typeof curatorItemSchema>>;
export type CuratorOutput = z.infer<ReturnType<typeof curatorOutputSchema>>;

/** Stable system blocks (cached): curator prompt, vocabularies, learned tastes. */
export function curatorSystem(cfg: Config, gouts: string): SystemBlocks {
  return [
    { type: 'text', text: cfg.curatorPrompt },
    { type: 'text', text: vocabularyText(cfg) },
    {
      type: 'text',
      text: `# Goûts appris de Romain (priment sur tes intuitions)\n\n${gouts.trim() || '(aucun pour le moment)'}`,
      cache_control: { type: 'ephemeral' },
    },
  ];
}

export function threshold(level: Origin, pilier: Pilier, seuils: Settings['seuils']): number {
  const base = seuils[level];
  return pilier === 'interieur' ? Math.max(base, seuils.interieur) : base;
}

const LEVEL_LABEL: Record<Origin, string> = {
  priorite: 'priorité',
  confiance: 'confiance',
  abonnement: 'abonnement',
  decouverte: 'découverte',
};

export function candidatePayload(c: Candidate, seuils: Settings['seuils']) {
  const src = c.source?.entry;
  return {
    id: c.id,
    titre: c.title,
    chaine: c.channelTitle,
    niveau_chaine: LEVEL_LABEL[c.origin],
    seuil: seuils[c.origin],
    confiance_chaine: c.source?.confiance ?? 0,
    filtre_chaine: src?.filtre ?? null,
    pilier_chaine: src?.pilier ?? null,
    categories_chaine: src?.categories ?? [],
    duree_min: Math.round(c.durationS / 60),
    date: isoDay(new Date(c.publishedAt)),
    langue: c.audioLanguage,
    integrable: c.embeddable,
    description: c.description.slice(0, 1200),
    chapitres: c.chapters
      .slice(0, 40)
      .map((ch) => `${formatTimestamp(ch.debut_s)} (${ch.debut_s} s) ${ch.titre}`),
    transcription: c.transcript
      ? c.transcript.map((w) => `${formatTimestamp(w.debut_s)} (${w.debut_s} s) ${w.texte}`)
      : null,
  };
}

export function curatorUserMessage(batch: Candidate[], seuils: Settings['seuils']): string {
  return [
    `Voici ${batch.length} vidéos candidates. Réponds avec un objet par vidéo, dans le même ordre, en recopiant exactement son identifiant.`,
    'Les horodatages de `meilleur_passage` sont en secondes et doivent reprendre ceux des chapitres ou de la transcription fournis (valeurs entre parenthèses).',
    '',
    JSON.stringify({ videos: batch.map((c) => candidatePayload(c, seuils)) }, null, 1),
  ].join('\n');
}

// ---------- Post-processing (deterministic) ----------

/** Allowed bounds for a best passage: chapter starts, transcript window starts, the end. */
export function validPassage(
  p: CuratorItem['meilleur_passage'],
  c: Pick<Candidate, 'chapters' | 'transcript' | 'durationS'>,
): Video['meilleur_passage'] {
  if (!p) return null;
  const starts = new Set<number>([
    ...c.chapters.map((ch) => ch.debut_s),
    ...(c.transcript ?? []).map((w) => w.debut_s),
  ]);
  if (starts.size === 0) return null;
  const ends = new Set<number>([...starts, c.durationS]);
  const debut = Math.round(p.debut_s);
  const fin = Math.round(p.fin_s);
  const raison = sanitizeDashes(p.raison.trim());
  if (!starts.has(debut) || !ends.has(fin) || fin <= debut || fin > c.durationS || !raison) return null;
  return { debut_s: debut, fin_s: fin, raison };
}

/** `dense` is reserved for 20 to 35 minutes; added automatically when the score is high. */
export function adjustEnvies(
  envies: string[],
  durationS: number,
  score: number,
  dense: { min: number; max: number } | null,
): string[] {
  const out = [...new Set(envies)];
  if (!dense) return out.slice(0, 3);
  const m = durationS / 60;
  const inRange = m >= dense.min && m <= dense.max;
  const filtered = inRange ? out : out.filter((e) => e !== 'dense');
  if (inRange && score >= 8 && !filtered.includes('dense') && filtered.length < 3) filtered.push('dense');
  return filtered.length ? filtered.slice(0, 3) : ['comprendre'];
}

export function denseRange(cfg: Pick<Config, 'envies'>): { min: number; max: number } | null {
  const d = cfg.envies.dense;
  return d ? { min: d.duree_min ?? 20, max: d.duree_max ?? 35 } : null;
}

export function hasConfidential(texts: Array<string | null | undefined>, terms: string[]): boolean {
  return texts.some(
    (t) => t && terms.some((term) => containsTerm(t, term) || t.toLowerCase().includes(term.toLowerCase())),
  );
}

function soberTitle(title: string, fallback: string): string {
  const t = sanitizeDashes(title.replace(/\s+/g, ' ').trim()).replace(/!+/g, '');
  const out = t || sanitizeDashes(fallback);
  return out.length > 100 ? `${out.slice(0, 99).trimEnd()}.` : out;
}

export function baseVideo(
  c: Candidate,
): Omit<
  Video,
  | 'titre_sobre'
  | 'pilier'
  | 'categorie'
  | 'envies'
  | 'energie'
  | 'intense'
  | 'note'
  | 'pour_altera'
  | 'meilleur_passage'
  | 'score'
  | 'langue'
> {
  return {
    id: c.id,
    url: `https://www.youtube.com/watch?v=${c.id}`,
    titre_original: sanitizeDashes(c.title),
    chaine: sanitizeDashes(c.channelTitle),
    chaine_id: c.channelId,
    duree_s: c.durationS,
    publiee_le: isoDay(new Date(c.publishedAt)),
    chapitres: c.chapters,
    podcast_url: c.podcastUrl,
    integrable: c.embeddable,
    source: c.origin,
  };
}

export interface CurateContext {
  cfg: Config;
  confidentialTerms: string[];
}

/**
 * Turn one curator item into a Video, or null when it is rejected (by the curator, by the
 * threshold, or because a text contains a confidential term).
 */
export function toVideo(
  item: CuratorItem,
  c: Candidate,
  ctx: CurateContext,
): { video: Video | null; why: string | null } {
  const { vocab, settings } = ctx.cfg;
  // The category determines the pillar: fix an inconsistent pair deterministically.
  const pilier = vocab.categoryPilier.get(item.categorie) ?? item.pilier;
  const score = Math.round(item.score * 10) / 10;
  if (!item.garder) return { video: null, why: 'rejetée par le curateur' };
  if (score < threshold(c.origin, pilier, settings.seuils)) return { video: null, why: 'sous le seuil' };
  const note = sanitizeDashes(item.note.trim());
  const pourAltera = item.pour_altera?.trim() ? sanitizeDashes(item.pour_altera.trim()) : null;
  const titre = soberTitle(item.titre_sobre, c.title);
  if (hasConfidential([titre, note, pourAltera], ctx.confidentialTerms)) {
    return { video: null, why: 'terme confidentiel' };
  }
  const langue = c.audioLanguage === 'fr' || c.audioLanguage === 'en' ? c.audioLanguage : item.langue;
  const video: Video = {
    ...baseVideo(c),
    titre_sobre: titre,
    langue,
    pilier,
    categorie: item.categorie,
    envies: adjustEnvies(item.envies, c.durationS, score, denseRange(ctx.cfg)),
    energie: item.energie,
    intense: item.intense,
    note,
    pour_altera: pourAltera,
    meilleur_passage: validPassage(item.meilleur_passage, c),
    score,
  };
  return { video, why: null };
}

/** Structural checks the zod schema cannot express: every id belongs to the batch. */
export function validateBatch(out: CuratorOutput, batch: Candidate[]): string | null {
  const ids = new Set(batch.map((c) => c.id));
  const answered = out.videos.filter((v) => ids.has(v.id));
  if (batch.length > 0 && answered.length === 0) return 'aucun identifiant du lot dans la réponse';
  return null;
}

export interface CurateResult {
  kept: Video[];
  rejected: number;
  unanswered: number;
  droppedBatches: number;
  droppedCandidates: number;
  confidential: number;
}

export async function curate(
  cands: Candidate[],
  ctx: CurateContext & { call: ModelCall; gouts: string; journal: Journal; label?: string },
): Promise<CurateResult> {
  const { cfg, journal } = ctx;
  const size = cfg.settings.curateur.taille_lot;
  const batches: Candidate[][] = [];
  for (let i = 0; i < cands.length; i += size) batches.push(cands.slice(i, i + size));
  const system = curatorSystem(cfg, ctx.gouts);
  const schema = curatorOutputSchema(cfg.vocab);
  const result: CurateResult = {
    kept: [],
    rejected: 0,
    unanswered: 0,
    droppedBatches: 0,
    droppedCandidates: 0,
    confidential: 0,
  };
  const prefix = ctx.label ?? 'Lot';

  const runBatch = async (batch: Candidate[], i: number) => {
    const out = await callWithRetry(
      ctx.call,
      {
        label: `${prefix} ${i + 1}/${batches.length}`,
        model: cfg.settings.curateur.modele_notation,
        effort: cfg.settings.curateur.effort_notation,
        maxTokens: 16000,
        system,
        user: curatorUserMessage(batch, cfg.settings.seuils),
        schema,
      },
      (o) => validateBatch(o, batch),
      journal,
    );
    if (!out) {
      result.droppedBatches++;
      result.droppedCandidates += batch.length;
      journal.log(`  ${prefix} ${i + 1} écarté après une relance (${batch.length} candidats)`);
      return;
    }
    const byId = new Map(out.videos.map((v) => [v.id, v] as const));
    for (const c of batch) {
      const item = byId.get(c.id);
      if (!item) {
        result.unanswered++;
        continue;
      }
      const { video, why } = toVideo(item, c, ctx);
      if (video) result.kept.push(video);
      else if (why === 'terme confidentiel') result.confidential++;
      else result.rejected++;
    }
  };

  // First batch alone so that the system prompt is written to the cache, then a few in parallel.
  if (batches.length) await runBatch(batches[0]!, 0);
  await mapPool(batches.slice(1), 3, (b, i) => runBatch(b, i + 1));
  return result;
}

// ---------- Heuristic mode (no model) ----------

export const HEURISTIC_EDITO = "Édition de secours, la sélection n'a pas été relue.";

/**
 * Deterministic score from channel level, freshness and duration (spec 9.4): priority above
 * trust, newer first, formats of 20 to 90 minutes slightly preferred, nudged by feedback trust.
 */
export function heuristicScore(c: Candidate, now: Date): number {
  const base = c.origin === 'priorite' ? 7 : 6;
  const ageDays = Math.max(0, (now.getTime() - Date.parse(c.publishedAt)) / 86_400_000);
  const fresh = Math.max(0, 1 - ageDays / 7);
  const m = c.durationS / 60;
  const durationBonus = m <= 90 ? 0.5 : m <= 150 ? 0.25 : 0;
  const trust = Math.max(-1, Math.min(1, (c.source?.confiance ?? 0) / 4));
  return Math.max(0, Math.min(10, Math.round((base + fresh + durationBonus + trust) * 10) / 10));
}

export function heuristicVideo(c: Candidate, cfg: Config, now: Date): Video | null {
  const src = c.source?.entry;
  if (!src?.pilier) return null;
  const pilier = src.pilier;
  const categorie =
    (src.categories ?? []).find((cat) => cfg.vocab.categoryPilier.get(cat) === pilier) ??
    cfg.vocab.categoriesByPilier[pilier][0]!;
  const score = heuristicScore(c, now);
  const langue =
    c.audioLanguage === 'fr' || c.audioLanguage === 'en' ? c.audioLanguage : (src.langue ?? 'en');
  return {
    ...baseVideo(c),
    titre_sobre: soberTitle(c.title, c.title),
    langue,
    pilier,
    categorie,
    envies: adjustEnvies(['comprendre'], c.durationS, 8, denseRange(cfg)),
    energie: 'moyenne',
    intense: false,
    note: '',
    pour_altera: null,
    meilleur_passage: null,
    score,
  };
}

/** Heuristic mode uses priority and trust channels only, never discovery. */
export function heuristicCurate(cands: Candidate[], cfg: Config, now: Date): Video[] {
  const out: Video[] = [];
  for (const c of cands) {
    if (c.origin !== 'priorite' && c.origin !== 'confiance') continue;
    const v = heuristicVideo(c, cfg, now);
    if (v) out.push(v);
  }
  return out;
}

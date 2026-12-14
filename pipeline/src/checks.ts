// Step 10: checks before publication (spec 9.2). Any problem blocks publication.
import { BANNED_DASHES, Edition, PILIERS } from '../../shared/schema.ts';
import type { Vocabulary } from './config.ts';
import { hasConfidential } from './curate.ts';

export interface CheckContext {
  /** Ids returned by the YouTube API during this run. */
  apiIds: Set<string>;
  /** Ids of data/library.json (validated by Romain). */
  libraryIds: Set<string>;
  vocab: Vocabulary;
  /** Terms from the CONFIDENTIAL_TERMS secret (never printed). */
  confidentialTerms: string[];
  minVideos?: number;
  minPerPilier?: number;
}

/** Comma-separated, case-insensitive list from the optional CONFIDENTIAL_TERMS secret. */
export function parseConfidentialTerms(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
}

/** Returns the list of problems (French); empty means the edition can be published. */
export function checkEdition(edition: unknown, ctx: CheckContext): string[] {
  const problems: string[] = [];
  const parsed = Edition.safeParse(edition);
  if (!parsed.success) {
    const first = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    return [`schéma invalide (${first})`];
  }
  const e = parsed.data;
  const minVideos = ctx.minVideos ?? 12;
  const minPer = ctx.minPerPilier ?? 3;

  if (e.videos.length < minVideos)
    problems.push(`${e.videos.length} vidéos, il en faut au moins ${minVideos}`);
  for (const p of PILIERS) {
    const n = e.videos.filter((v) => v.pilier === p).length;
    if (n < minPer) problems.push(`pilier ${p} : ${n} vidéos, il en faut au moins ${minPer}`);
  }

  const ids = new Set<string>();
  for (const v of e.videos) {
    if (ids.has(v.id)) problems.push(`${v.id} en double`);
    ids.add(v.id);
    const known = v.source === 'bibliotheque' ? ctx.libraryIds.has(v.id) : ctx.apiIds.has(v.id);
    if (!known)
      problems.push(`${v.id} absent des réponses de l'API YouTube de ce passage et de la bibliothèque`);
    if (ctx.vocab.categoryPilier.get(v.categorie) !== v.pilier) {
      problems.push(`${v.id} : catégorie ${v.categorie} hors du pilier ${v.pilier}`);
    }
    for (const env of v.envies) {
      if (!ctx.vocab.envies.includes(env)) problems.push(`${v.id} : envie inconnue ${env}`);
    }
    if (hasConfidential([v.titre_sobre, v.note, v.pour_altera], ctx.confidentialTerms)) {
      problems.push(`${v.id} : terme confidentiel dans un texte du curateur`);
    }
  }
  for (const id of e.pistes) if (!ids.has(id)) problems.push(`piste ${id} absente de l'édition`);
  if (e.joker && !ids.has(e.joker)) problems.push(`joker ${e.joker} absent de l'édition`);
  if (hasConfidential([e.edito], ctx.confidentialTerms)) problems.push("terme confidentiel dans l'édito");

  const strings: string[] = [];
  collectStrings(e, strings);
  if (strings.some((s) => BANNED_DASHES.test(s)))
    problems.push('tiret cadratin ou demi-cadratin dans un texte');
  return problems;
}

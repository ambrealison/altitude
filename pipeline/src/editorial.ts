// Step 9: editorial pass. A second model call writes the edito and picks the 3 tracks and the
// joker among the assembled ids only. Deterministic picks are used in heuristic mode and when
// the model's answer stays invalid after one retry.
import { z } from 'zod';
import { PILIERS, type Pilier, sanitizeDashes, type Video } from '../../shared/schema.ts';
import { byRank } from './assemble.ts';
import type { Config } from './config.ts';
import { callWithRetry, hasConfidential, type ModelCall, type SystemBlocks } from './curate.ts';
import type { Journal } from './util.ts';

export interface Picks {
  pistes: string[];
  joker: string | null;
}

/**
 * One video per pillar maximising the summed score within `maxMinutes`; if no full trio fits,
 * the best pair, then the best single video.
 */
export function deterministicPistes(videos: Video[], maxMinutes: number): string[] {
  const top = PILIERS.map((p) =>
    videos
      .filter((v) => v.pilier === p)
      .sort(byRank)
      .slice(0, 6),
  ).filter((list) => list.length > 0);
  const limit = maxMinutes * 60;
  let best: Video[] = [];
  let bestKey: [number, number, number] = [0, 0, 0];
  const consider = (combo: Video[]) => {
    const dur = combo.reduce((a, v) => a + v.duree_s, 0);
    if (dur > limit) return;
    const key: [number, number, number] = [combo.length, combo.reduce((a, v) => a + v.score, 0), -dur];
    if (
      key[0] > bestKey[0] ||
      (key[0] === bestKey[0] && (key[1] > bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))
    ) {
      best = combo;
      bestKey = key;
    }
  };
  const walk = (i: number, combo: Video[]) => {
    if (i === top.length) {
      if (combo.length) consider(combo);
      return;
    }
    for (const v of top[i]!) walk(i + 1, [...combo, v]);
    walk(i + 1, combo);
  };
  walk(0, []);
  return best.map((v) => v.id);
}

/** Best-ranked `bousculer` video, preferably outside the tracks. */
export function deterministicJoker(videos: Video[], pistes: string[]): string | null {
  const candidates = videos.filter((v) => v.envies.includes('bousculer')).sort(byRank);
  return (candidates.find((v) => !pistes.includes(v.id)) ?? candidates[0])?.id ?? null;
}

export function deterministicPicks(videos: Video[], maxMinutes: number): Picks {
  const pistes = deterministicPistes(videos, maxMinutes);
  return { pistes, joker: deterministicJoker(videos, pistes) };
}

/** Sober factual edito used when the model is not available for the editorial pass. */
export function plainEdito(videos: Video[], cfg: Pick<Config, 'categories'>): string {
  const n = (p: Pilier) => videos.filter((v) => v.pilier === p).length;
  const parts = PILIERS.map((p) => `${n(p)} en ${cfg.categories[p].libelle.toLowerCase()}`);
  return `Cette édition compte ${videos.length} propositions : ${parts.join(', ')}.`;
}

/** Validate editorial picks against the edition (pure; returns a French problem or null). */
export function checkPicks(picks: Picks, videos: Video[], maxMinutes: number): string | null {
  const byId = new Map(videos.map((v) => [v.id, v] as const));
  const pistes = picks.pistes.map((id) => byId.get(id));
  if (pistes.some((v) => !v)) return "piste hors de l'édition";
  const piliers = new Set(pistes.map((v) => v!.pilier));
  if (piliers.size !== pistes.length) return 'deux pistes dans le même pilier';
  const present = new Set(videos.map((v) => v.pilier));
  if (pistes.length !== Math.min(3, present.size)) return 'il faut une piste par pilier';
  const total = pistes.reduce((a, v) => a + v!.duree_s, 0);
  if (total > maxMinutes * 60) return `pistes trop longues (${Math.round(total / 60)} min)`;
  if (picks.joker !== null) {
    const j = byId.get(picks.joker);
    if (!j) return "joker hors de l'édition";
    if (!j.envies.includes('bousculer')) return "le joker doit porter l'envie bousculer";
  } else if (videos.some((v) => v.envies.includes('bousculer'))) {
    return "joker manquant alors qu'une vidéo bousculer existe";
  }
  return null;
}

export function editorialSchema(ids: string[]) {
  const idEnum = z.enum(ids as [string, ...string[]]);
  return z.object({ edito: z.string(), pistes: z.array(idEnum), joker: idEnum.nullable() });
}

export function editorialUserMessage(videos: Video[], maxMinutes: number): string {
  const rows = videos.map((v) => ({
    id: v.id,
    titre_sobre: v.titre_sobre,
    pilier: v.pilier,
    categorie: v.categorie,
    duree_min: Math.round(v.duree_s / 60),
    envies: v.envies,
    note: v.note,
    score: v.score,
    source: v.source,
  }));
  return [
    `Édition assemblée (${videos.length} vidéos). Les pistes ne doivent pas dépasser ${maxMinutes} minutes au total.`,
    '',
    JSON.stringify(rows, null, 1),
  ].join('\n');
}

export interface EditorialResult extends Picks {
  edito: string;
  /** 'modele' when the model's answer was used, 'deterministe' otherwise. */
  origine: 'modele' | 'deterministe';
}

export async function editorial(
  videos: Video[],
  ctx: { cfg: Config; call: ModelCall | null; journal: Journal; confidentialTerms: string[] },
): Promise<EditorialResult> {
  const maxMinutes = ctx.cfg.settings.edition.pistes.max_total_minutes;
  const fallback = (): EditorialResult => ({
    ...deterministicPicks(videos, maxMinutes),
    edito: plainEdito(videos, ctx.cfg),
    origine: 'deterministe',
  });
  if (!ctx.call || videos.length === 0) return fallback();

  const system: SystemBlocks = [{ type: 'text', text: ctx.cfg.editorialPrompt }];
  const out = await callWithRetry(
    ctx.call,
    {
      label: 'Passe éditoriale',
      model: ctx.cfg.settings.curateur.modele_edition,
      effort: ctx.cfg.settings.curateur.effort_edition,
      maxTokens: 16000,
      system,
      user: editorialUserMessage(videos, maxMinutes),
      schema: editorialSchema(videos.map((v) => v.id)),
    },
    (o) => {
      if (!o.edito.trim()) return 'édito vide';
      if (hasConfidential([o.edito], ctx.confidentialTerms)) return "terme confidentiel dans l'édito";
      return checkPicks(o, videos, maxMinutes);
    },
    ctx.journal,
  );
  if (!out) {
    ctx.journal.log('  Passe éditoriale écartée : choix déterministes');
    return fallback();
  }
  return {
    edito: sanitizeDashes(out.edito.replace(/\s+/g, ' ').trim()),
    pistes: out.pistes,
    joker: out.joker,
    origine: 'modele',
  };
}

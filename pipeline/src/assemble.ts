// Step 8: deterministic assembly (no model). Picks the edition under the constraints of spec
// 4.2, by score then freshness. A pillar short of fresh content is filled with older
// priority-channel videos, then the library; other pillars are never inflated and thresholds
// are never lowered (every input video has already passed them).
import { type LibraryVideo, PILIERS, type Pilier, type Video } from '../../shared/schema.ts';

export interface AssembleRules {
  min: number;
  max: number;
  maxParChaine: number;
  maxParCategorie: number;
  minCourtes: number;
  dureeCourteS: number;
  minParEnvie: number;
  minFrancaisParPilier: number;
}

export interface AssembleInput {
  /** Curated videos above threshold, from the normal collection window and discovery. */
  fresh: Video[];
  /** Curated older videos of priority channels (up to 30 days), used only to fill. */
  reserve: Video[];
  library: LibraryVideo[];
  /** Ids that must not appear (seen, rated, recently proposed): applied to the library. */
  excluded: Set<string>;
  taille: number;
  envies: string[];
  rules: AssembleRules;
}

export interface AssembleResult {
  videos: Video[];
  quotas: Record<Pilier, number>;
  filledFromReserve: number;
  filledFromLibrary: number;
  /** Constraints that could not be met with the available content (French, for the journal). */
  shortfalls: string[];
}

/** Per-pillar quota: a third of the size each, remainder to impact then monde, within [min, max]. */
export function quotas(taille: number, rules: Pick<AssembleRules, 'min' | 'max'>): Record<Pilier, number> {
  const base = Math.floor(taille / 3);
  const rem = taille % 3;
  const clamp = (n: number) => Math.max(rules.min, Math.min(rules.max, n));
  return {
    impact: clamp(base + (rem > 0 ? 1 : 0)),
    monde: clamp(base + (rem > 1 ? 1 : 0)),
    interieur: clamp(base),
  };
}

/** Ranking: score, then freshness, then id (for determinism). */
export function byRank(a: Video, b: Video): number {
  if (b.score !== a.score) return b.score - a.score;
  if (a.publiee_le !== b.publiee_le) return a.publiee_le < b.publiee_le ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function stripLibrary(v: LibraryVideo): Video {
  const { pourquoi: _pourquoi, ...video } = v;
  return video;
}

class Selection {
  readonly byPilier: Record<Pilier, Video[]> = { impact: [], monde: [], interieur: [] };
  readonly ids = new Set<string>();
  readonly perChannel = new Map<string, number>();
  readonly perCategory = new Map<string, number>();
  readonly rules: AssembleRules;

  constructor(rules: AssembleRules) {
    this.rules = rules;
  }

  canAdd(v: Video): boolean {
    return (
      !this.ids.has(v.id) &&
      (this.perChannel.get(v.chaine_id) ?? 0) < this.rules.maxParChaine &&
      (this.perCategory.get(`${v.pilier}/${v.categorie}`) ?? 0) < this.rules.maxParCategorie
    );
  }

  add(v: Video): void {
    this.byPilier[v.pilier].push(v);
    this.ids.add(v.id);
    this.perChannel.set(v.chaine_id, (this.perChannel.get(v.chaine_id) ?? 0) + 1);
    const k = `${v.pilier}/${v.categorie}`;
    this.perCategory.set(k, (this.perCategory.get(k) ?? 0) + 1);
  }

  remove(v: Video): void {
    const list = this.byPilier[v.pilier];
    list.splice(list.indexOf(v), 1);
    this.ids.delete(v.id);
    this.perChannel.set(v.chaine_id, (this.perChannel.get(v.chaine_id) ?? 1) - 1);
    const k = `${v.pilier}/${v.categorie}`;
    this.perCategory.set(k, (this.perCategory.get(k) ?? 1) - 1);
  }

  all(): Video[] {
    return PILIERS.flatMap((p) => this.byPilier[p]);
  }

  isShort(v: Video): boolean {
    return v.duree_s <= this.rules.dureeCourteS;
  }

  shortCount(): number {
    return this.all().filter((v) => this.isShort(v)).length;
  }

  frenchCount(p: Pilier): number {
    return this.byPilier[p].filter((v) => v.langue === 'fr').length;
  }

  envieCount(e: string): number {
    return this.all().filter((v) => v.envies.includes(e)).length;
  }

  /**
   * Replace the lowest-ranked video of the candidate's pillar that `canGo` allows, if the
   * candidate then fits the channel and category caps. Returns true on success.
   */
  swapIn(candidate: Video, canGo: (victim: Video) => boolean): boolean {
    const victims = [...this.byPilier[candidate.pilier]].sort(byRank).reverse();
    for (const victim of victims) {
      if (!canGo(victim)) continue;
      this.remove(victim);
      if (this.canAdd(candidate)) {
        this.add(candidate);
        return true;
      }
      this.add(victim);
    }
    return false;
  }
}

export function assemble(input: AssembleInput): AssembleResult {
  const { rules } = input;
  const q = quotas(input.taille, rules);
  const sel = new Selection(rules);
  const shortfalls: string[] = [];
  const pool = (list: Video[], p: Pilier) => list.filter((v) => v.pilier === p).sort(byRank);
  const fresh = Object.fromEntries(PILIERS.map((p) => [p, pool(input.fresh, p)])) as Record<Pilier, Video[]>;

  // 1. Fresh content, round-robin across pillars so that the per-channel cap is shared fairly.
  let progress = true;
  while (progress) {
    progress = false;
    for (const p of PILIERS) {
      if (sel.byPilier[p].length >= q[p]) continue;
      const next = fresh[p].find((v) => sel.canAdd(v));
      if (next) {
        sel.add(next);
        progress = true;
      }
    }
  }

  // 2. Thin pillars: older priority-channel videos, then the library. Never other pillars.
  let filledFromReserve = 0;
  let filledFromLibrary = 0;
  const library = input.library.filter((v) => !input.excluded.has(v.id)).map(stripLibrary);
  for (const p of PILIERS) {
    for (const v of pool(input.reserve, p)) {
      if (sel.byPilier[p].length >= q[p]) break;
      if (sel.canAdd(v)) {
        sel.add(v);
        filledFromReserve++;
      }
    }
    for (const v of pool(library, p)) {
      if (sel.byPilier[p].length >= q[p]) break;
      if (sel.canAdd(v)) {
        sel.add(v);
        filledFromLibrary++;
      }
    }
    if (sel.byPilier[p].length < q[p]) {
      shortfalls.push(`pilier ${p} : ${sel.byPilier[p].length} vidéos sur ${q[p]} visées`);
    }
  }

  const swapPool = (p: Pilier) =>
    [...fresh[p], ...pool(input.reserve, p)].filter((v) => !sel.ids.has(v.id)).sort(byRank);
  const addOrSwap = (cand: Video, canGo: (victim: Video) => boolean): boolean => {
    if (sel.byPilier[cand.pilier].length < q[cand.pilier]) {
      if (!sel.canAdd(cand)) return false;
      sel.add(cand);
      return true;
    }
    return sel.swapIn(cand, canGo);
  };

  // 3. At least one French video per pillar, when one of sufficient level exists.
  if (rules.minFrancaisParPilier > 0) {
    for (const p of PILIERS) {
      if (sel.frenchCount(p) >= rules.minFrancaisParPilier) continue;
      const done = swapPool(p)
        .filter((v) => v.langue === 'fr')
        .some((cand) => addOrSwap(cand, (victim) => victim.langue !== 'fr'));
      if (!done && swapPool(p).some((v) => v.langue === 'fr')) {
        shortfalls.push(`pilier ${p} : vidéo en français impossible à placer`);
      }
    }
  }

  // 4. At least `minCourtes` videos of 45 minutes or less.
  const frenchSafe = (victim: Video, cand: Video) =>
    victim.langue !== 'fr' ||
    cand.langue === 'fr' ||
    sel.frenchCount(victim.pilier) > rules.minFrancaisParPilier;
  while (sel.shortCount() < rules.minCourtes) {
    const cands = PILIERS.flatMap((p) => swapPool(p))
      .filter((v) => sel.isShort(v))
      .sort(byRank);
    const done = cands.some((cand) =>
      addOrSwap(cand, (victim) => !sel.isShort(victim) && frenchSafe(victim, cand)),
    );
    if (!done) {
      shortfalls.push(
        `${sel.shortCount()} vidéos de ${Math.round(rules.dureeCourteS / 60)} minutes ou moins sur ${rules.minCourtes}`,
      );
      break;
    }
  }

  // 5. At least `minParEnvie` videos per envie, when the content allows.
  for (const e of input.envies) {
    let guard = 0;
    while (sel.envieCount(e) < rules.minParEnvie && guard++ < rules.minParEnvie) {
      const cands = PILIERS.flatMap((p) => swapPool(p))
        .filter((v) => v.envies.includes(e))
        .sort(byRank);
      const canGo = (victim: Video, cand: Video) =>
        !victim.envies.includes(e) &&
        frenchSafe(victim, cand) &&
        (!sel.isShort(victim) || sel.isShort(cand) || sel.shortCount() > rules.minCourtes) &&
        victim.envies.every(
          (other) => cand.envies.includes(other) || sel.envieCount(other) > rules.minParEnvie,
        );
      const done = cands.some((cand) => addOrSwap(cand, (victim) => canGo(victim, cand)));
      if (!done) break;
    }
    if (sel.envieCount(e) < rules.minParEnvie) {
      shortfalls.push(`envie ${e} : ${sel.envieCount(e)} vidéos sur ${rules.minParEnvie}`);
    }
  }

  for (const p of PILIERS) sel.byPilier[p].sort(byRank);
  return { videos: sel.all(), quotas: q, filledFromReserve, filledFromLibrary, shortfalls };
}

/** Pillars that fresh content alone cannot fill: the reserve is worth curating for them. */
export function thinPillars(
  fresh: Video[],
  taille: number,
  envies: string[],
  rules: AssembleRules,
): Pilier[] {
  const r = assemble({ fresh, reserve: [], library: [], excluded: new Set(), taille, envies, rules });
  return PILIERS.filter((p) => r.videos.filter((v) => v.pilier === p).length < r.quotas[p]);
}

export function editionStats(videos: Video[]): {
  total_min: number;
  par_pilier_min: Record<Pilier, number>;
} {
  const min = (list: Video[]) => Math.round(list.reduce((a, v) => a + v.duree_s, 0) / 60);
  return {
    total_min: min(videos),
    par_pilier_min: {
      impact: min(videos.filter((v) => v.pilier === 'impact')),
      monde: min(videos.filter((v) => v.pilier === 'monde')),
      interieur: min(videos.filter((v) => v.pilier === 'interieur')),
    },
  };
}

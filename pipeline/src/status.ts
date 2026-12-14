// Step 12: run journal. data/status.json (read by the app) and the GitHub job summary.
import { join } from 'node:path';
import { type Edition, Status } from '../../shared/schema.ts';
import { type CostTracker, roundUsd } from './cost.ts';
import { formatDuration, frenchDate, isoSeconds, readJsonIfExists, writeJson } from './util.ts';
import type { QuotaMeter } from './youtube.ts';

export function readStatus(root: string): Status | null {
  const r = Status.safeParse(readJsonIfExists(join(root, 'data', 'status.json')));
  return r.success ? r.data : null;
}

export function writeStatus(root: string, status: Status): void {
  writeJson(join(root, 'data', 'status.json'), Status.parse(status));
}

export interface RunMeasures {
  mode: 'llm' | 'heuristic';
  cost: CostTracker;
  quota: QuotaMeter;
  steps: Record<string, number>;
  budgetUsd: number;
}

function measures(m: RunMeasures) {
  return {
    mode: m.mode,
    cout_usd: roundUsd(m.cost.usd),
    cout_mensuel_projete_usd: roundUsd(m.cost.monthly()),
    alerte_cout: m.cost.alert(m.budgetUsd),
    quota_youtube: m.quota.units,
    jetons: {
      entree: m.cost.inputTokens,
      sortie: m.cost.outputTokens,
      cache_lecture: m.cost.cacheReadTokens,
      cache_ecriture: m.cost.cacheWriteTokens,
    },
    etapes: m.steps,
  };
}

export function successStatus(edition: Edition, now: Date, m: RunMeasures): Status {
  const iso = isoSeconds(now);
  return {
    schema: 1,
    ok: true,
    date: iso,
    derniere_reussite: iso,
    raison: null,
    edition: edition.id,
    ...measures(m),
  };
}

/** latest.json stays untouched; the status keeps the last success date and edition. */
export function failureStatus(previous: Status | null, reason: string, now: Date, m: RunMeasures): Status {
  return {
    schema: 1,
    ok: false,
    date: isoSeconds(now),
    derniere_reussite: previous?.ok ? previous.date : (previous?.derniere_reussite ?? null),
    raison: reason,
    edition: previous?.edition ?? null,
    ...measures(m),
  };
}

const STEP_LABELS: Record<string, string> = {
  sources: 'Chaînes suivies',
  collectees: 'Vidéos collectées (RSS)',
  reserve: 'dont réserve (chaînes prioritaires, 30 jours)',
  decouvertes: 'Vidéos découvertes (recherche)',
  requetes: 'Requêtes de recherche',
  enrichies: 'Vidéos enrichies (API)',
  apres_filtre: 'Après le filtre dur',
  chapitres: 'Avec chapitres',
  transcriptions: 'Avec transcription',
  podcasts: 'Avec lien podcast',
  notees: 'Notées par le curateur',
  retenues: 'Retenues (au dessus du seuil)',
  lots_ecartes: 'Lots écartés',
  edition: "Vidéos dans l'édition",
  bibliotheque: 'dont bibliothèque',
};

export function stepsTable(steps: Record<string, number>): string {
  const rows = Object.entries(steps).map(([k, v]) => `| ${STEP_LABELS[k] ?? k} | ${v} |`);
  return ['| Étape | Nombre |', '|---|---|', ...rows].join('\n');
}

export function measuresMarkdown(m: RunMeasures): string {
  const alert = m.cost.alert(m.budgetUsd);
  return [
    `- Mode : ${m.mode === 'llm' ? 'curateur Claude' : 'secours sans modèle'}`,
    `- Quota YouTube consommé : ${m.quota.units} unités (${
      Object.entries(m.quota.byMethod)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'aucune'
    })`,
    `- Jetons : ${m.cost.inputTokens} en entrée, ${m.cost.outputTokens} en sortie, ${m.cost.cacheReadTokens} lus en cache, ${m.cost.cacheWriteTokens} écrits en cache (${m.cost.calls} appels)`,
    `- Coût estimé du passage : ${m.cost.usd.toFixed(3)} $ ; projection mensuelle : ${m.cost.monthly().toFixed(2)} $${
      alert ? ` (au dessus du seuil d'alerte de ${m.budgetUsd} $)` : ''
    }`,
  ].join('\n');
}

export function editionMarkdown(e: Edition): string {
  const lines = [
    `### Édition du ${frenchDate(e.id)}${e.secours ? ' (secours)' : ''}`,
    '',
    `> ${e.edito}`,
    '',
    `Pistes : ${e.pistes.join(', ') || 'aucune'} ; joker : ${e.joker ?? 'aucun'}`,
    '',
    '| Pilier | Catégorie | Titre sobre | Chaîne | Durée | Score | Source |',
    '|---|---|---|---|---|---|---|',
  ];
  const esc = (s: string) => s.replace(/\|/g, '/');
  for (const v of e.videos) {
    lines.push(
      `| ${v.pilier} | ${v.categorie} | [${esc(v.titre_sobre)}](${v.url}) | ${esc(v.chaine)} | ${formatDuration(v.duree_s)} | ${v.score} | ${v.source} |`,
    );
  }
  return lines.join('\n');
}

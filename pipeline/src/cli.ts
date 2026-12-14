// Entry point of the refresh pipeline: `npm run pipeline -- [options]`.
//   --dry-run       do everything, write nothing to data/ nor to the data repo;
//                   writes pipeline/out/edition-preview.json and prints the edition
//   --no-llm        stop after the hard filter and chapters: pipeline/out/candidates.json
//   --force         ignore the 70-hour rule
//   --taille N      number of proposals (15 to 24)
//   --data-dir P    local checkout of the private data repository (default .data-repo)
//   --heuristic     force the no-model fallback
// The model provider (Claude subscription through the CLI, or the Anthropic API) comes from
// `curateur.fournisseur` in config/settings.yaml; see provider.ts.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Edition, Fournisseur, Video } from '../../shared/schema.ts';
import { type AssembleRules, assemble, thinPillars } from './assemble.ts';
import { checkEdition, parseConfidentialTerms } from './checks.ts';
import type { CliRunner } from './claude-cli.ts';
import { activeSources, collect } from './collect.ts';
import { type Config, loadConfig, type Origin, type SourceLevel } from './config.ts';
import { CostTracker } from './cost.ts';
import { curate, HEURISTIC_EDITO, heuristicCurate, type ModelCall, ModelUnavailableError } from './curate.ts';
import { discover, pickQueries, rotationOrder } from './discover.ts';
import { deterministicPicks, editorial } from './editorial.ts';
import { enrich } from './enrich.ts';
import {
  EMPTY_ETAT,
  EMPTY_OVERRIDES,
  type Etat,
  generateSynthesis,
  loadEtat,
  monthDigest,
  type Overrides,
  runFeedback,
  seenIds,
  videoInfoFrom,
} from './feedback.ts';
import { hardFilter } from './filter.ts';
import { createProviderCall, providerAvailability } from './provider.ts';
import {
  buildEdition,
  readEditions,
  readLatestPublishedAt,
  readLibrary,
  recentlyProposed,
  shouldPublish,
  writeEdition,
} from './publish.ts';
import {
  editionMarkdown,
  failureStatus,
  measuresMarkdown,
  type RunMeasures,
  readStatus,
  stepsTable,
  successStatus,
  writeStatus,
} from './status.ts';
import { addChaptersAndPodcasts, addTranscripts } from './transcripts.ts';
import type { ActiveSource, Candidate } from './types.ts';
import {
  appendStepSummary,
  formatDuration,
  isoDay,
  isoSeconds,
  Journal,
  previousMonthId,
  setGithubOutput,
  writeJson,
  writeText,
} from './util.ts';
import { fetchFeed, QuotaMeter, YouTubeApi } from './youtube.ts';

export interface Args {
  dryRun: boolean;
  noLlm: boolean;
  force: boolean;
  heuristic: boolean;
  taille: number | null;
  dataDir: string | null;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = {
    dryRun: false,
    noLlm: false,
    force: false,
    heuristic: false,
    taille: null,
    dataDir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-llm') args.noLlm = true;
    else if (a === '--force') args.force = true;
    else if (a === '--heuristic') args.heuristic = true;
    else if (a === '--taille' || a.startsWith('--taille=')) {
      const v = a.includes('=') ? a.split('=')[1] : argv[++i];
      const n = Number(v);
      if (!Number.isInteger(n) || n < 15 || n > 24)
        throw new Error('--taille attend un entier entre 15 et 24');
      args.taille = n;
    } else if (a === '--data-dir' || a.startsWith('--data-dir=')) {
      const v = a.includes('=') ? a.split('=').slice(1).join('=') : argv[++i];
      if (!v) throw new Error('--data-dir attend un chemin');
      args.dataDir = v;
    } else if (a === '') {
      // Empty workflow inputs expand to empty strings: ignore them.
    } else {
      throw new Error(`option inconnue : ${a}`);
    }
  }
  return args;
}

export const MISSING_YOUTUBE_KEY =
  "YOUTUBE_API_KEY est absente. Le flux RSS seul ne donne pas la durée des vidéos, donc le filtre dur est impossible sans l'API YouTube. " +
  'En local : exporte YOUTUBE_API_KEY dans ton terminal. Sur GitHub : lance toi-même `gh secret set YOUTUBE_API_KEY --repo ambrealison/altitude` (marche à suivre dans docs/SECRETS.md).';

const DAY_MS = 86_400_000;

function assembleRules(cfg: Config): AssembleRules {
  const e = cfg.settings.edition;
  return {
    min: e.par_pilier.min,
    max: e.par_pilier.max,
    maxParChaine: e.diversite.max_par_chaine,
    maxParCategorie: e.diversite.max_par_categorie,
    minCourtes: e.diversite.min_courtes,
    dureeCourteS: e.diversite.duree_courte_minutes * 60,
    minParEnvie: e.diversite.min_par_envie,
    minFrancaisParPilier: e.diversite.min_francais_par_pilier,
  };
}

/** Levels of known channels: sources.yaml, then feedback exclusions on top. */
function channelLevels(cfg: Config, overrides: Overrides): Map<string, SourceLevel> {
  const m = new Map<string, SourceLevel>();
  for (const s of cfg.sources) if (s.channel_id) m.set(s.channel_id, s.niveau);
  for (const [id, o] of Object.entries(overrides.chaines)) if (o.niveau === 'exclue') m.set(id, 'exclue');
  return m;
}

function candidatesSummary(cands: Candidate[]): string {
  const rows = cands
    .slice()
    .sort((a, b) =>
      a.origin === b.origin ? (a.publishedAt < b.publishedAt ? 1 : -1) : a.origin < b.origin ? -1 : 1,
    )
    .map(
      (c) =>
        `| ${c.origin}${c.reserve ? ' (réserve)' : ''} | ${c.title.replace(/\|/g, '/')} | ${c.channelTitle.replace(/\|/g, '/')} | ${formatDuration(c.durationS)} | ${c.audioLanguage ?? '?'} | ${c.chapters.length || ''} | ${c.podcastUrl ? 'oui' : ''} | ${c.transcript ? 'oui' : ''} |`,
    );
  return [
    '| Origine | Titre | Chaîne | Durée | Langue | Chapitres | Podcast | Transcription |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

/** Test seams: the provider (instead of settings.yaml) and the CLI runner (instead of spawning). */
export interface RunDeps {
  fournisseur?: Fournisseur;
  cliRunner?: CliRunner;
}

export async function run(argv: string[], now = new Date(), deps: RunDeps = {}): Promise<number> {
  const args = parseArgs(argv);
  const cfg = loadConfig();
  const root = cfg.root;
  // Intermediate files (gitignored); ALTITUDE_OUT_DIR lets tests keep them out of the repo.
  const outDir = process.env.ALTITUDE_OUT_DIR || join(root, 'pipeline', 'out');
  const journal = new Journal();
  const quota = new QuotaMeter();
  const cost = new CostTracker(cfg.settings.tarifs_usd_par_mtok);
  const steps: Record<string, number> = {};
  const confidential = parseConfidentialTerms(process.env.CONFIDENTIAL_TERMS);
  const taille = args.taille ?? cfg.settings.edition.taille;
  const write = !args.dryRun;

  const heuristicForced = args.heuristic || cfg.settings.curateur.mode === 'heuristic';
  const fournisseur = deps.fournisseur ?? cfg.settings.curateur.fournisseur;
  const availability = providerAvailability(fournisseur);
  let mode: 'llm' | 'heuristic' = !heuristicForced && availability.ok ? 'llm' : 'heuristic';
  let call: ModelCall | null = null;
  if (!heuristicForced && !args.noLlm) journal.log(availability.message);
  if (mode === 'llm' && !args.noLlm) {
    call = createProviderCall(fournisseur, {
      cost,
      journal,
      timeoutMs: cfg.settings.curateur.delai_cli_secondes * 1000,
      runner: deps.cliRunner,
    });
  }
  const measures = (): RunMeasures => ({
    mode,
    fournisseur,
    cost,
    quota,
    steps,
    budgetUsd: cfg.settings.budget.alerte_mensuelle_usd,
  });
  const finishSummary = (title: string, extra = '') =>
    appendStepSummary(
      [
        `## ${title}`,
        '',
        measuresMarkdown(measures()),
        '',
        stepsTable(steps),
        '',
        journal.lines.map((l) => `    ${l}`).join('\n'),
        '',
        extra,
      ].join('\n'),
    );

  // Published files, for exclusions and for describing feedback events.
  const editions = readEditions(root);
  const library = readLibrary(root);
  const info = videoInfoFrom([...editions.map((e) => e.videos), library.videos]);

  // Feedback runs on every daily pass (the notebook stays fresh), even when no edition is due.
  const dataDir = args.dataDir ? resolve(process.cwd(), args.dataDir) : join(root, '.data-repo');
  const hasData = existsSync(dataDir);
  const etatPath = hasData ? join(dataDir, 'etat.json') : join(outDir, 'etat.json');
  let etat: Etat = loadEtat(etatPath);
  let overrides: Overrides = structuredClone(EMPTY_OVERRIDES);
  let events: ReturnType<typeof runFeedback>['events'] = [];
  let gouts = '';
  let carnet: ReturnType<typeof runFeedback>['carnet'] | null = null;
  if (!hasData) {
    journal.log('Pas de dépôt de données local : passage sans retours (ni goûts, ni exclusions apprises).');
    etat = structuredClone(EMPTY_ETAT);
  } else {
    try {
      const fb = runFeedback(dataDir, cfg, info, now, journal, {
        write,
        channelName: (id) =>
          cfg.sources.find((s) => s.channel_id === id)?.nom ??
          editions.flatMap((e) => e.videos).find((v) => v.chaine_id === id)?.chaine ??
          null,
      });
      overrides = fb.overrides;
      events = fb.events;
      gouts = fb.gouts;
      carnet = fb.carnet;
      etat = fb.etat;
    } catch (err) {
      // A damaged data repository must not block the edition: go on without feedback.
      journal.log(`Retours illisibles (${(err as Error).message}) : passage sans retours.`);
    }
  }
  const saveEtat = () => {
    if (write && !args.noLlm) writeJson(etatPath, etat);
  };

  // Monthly synthesis, on the first run of a month that has a model available.
  const prevMonth = previousMonthId(now);
  if (hasData && carnet && (etat.derniere_synthese ?? '') < prevMonth) {
    const monthEvents = events.filter((e) => e.ts.startsWith(prevMonth));
    if (monthEvents.length === 0 || existsSync(join(dataDir, 'syntheses', `${prevMonth}.md`))) {
      etat.derniere_synthese = prevMonth;
    } else if (call) {
      try {
        const md = await generateSynthesis(monthDigest(events, carnet, prevMonth, info), {
          call,
          model: cfg.settings.curateur.modele_edition,
          effort: cfg.settings.curateur.effort_edition,
          journal,
        });
        if (md) {
          const target = write
            ? join(dataDir, 'syntheses', `${prevMonth}.md`)
            : join(outDir, `synthese-${prevMonth}.md`);
          writeText(target, md);
          if (write) etat.derniere_synthese = prevMonth;
          journal.log(
            `Synthèse de ${prevMonth} écrite${write ? ' dans le dépôt de données' : ' dans pipeline/out (essai)'}.`,
          );
        }
      } catch (err) {
        journal.log(`Synthèse de ${prevMonth} reportée : ${(err as Error).message}.`);
      }
    } else {
      journal.log(`Synthèse de ${prevMonth} reportée : pas de modèle disponible (mode de secours).`);
    }
  }

  // The 70-hour rule (ignored by --force and --dry-run, which publish nothing anyway).
  if (!args.dryRun && !args.force && !args.noLlm) {
    const { run: due, hours } = shouldPublish({
      latestPublishedAt: readLatestPublishedAt(root),
      now,
      seuilHeures: cfg.settings.cadence.seuil_heures,
      force: false,
    });
    if (!due) {
      journal.log(
        `Dernière édition il y a ${hours?.toFixed(1)} h, moins de ${cfg.settings.cadence.seuil_heures} h : rien à publier aujourd'hui.`,
      );
      saveEtat();
      setGithubOutput({ published: 'false', failed: 'false' });
      finishSummary('Rafraîchissement : rien à publier');
      return 0;
    }
  }

  try {
    const key = process.env.YOUTUBE_API_KEY;
    if (!key) throw new Error(MISSING_YOUTUBE_KEY);
    const api = new YouTubeApi(key, { quota });
    const levels = channelLevels(cfg, overrides);
    const handles = new Map(
      cfg.sources.filter((s) => s.channel_id && s.handle).map((s) => [s.channel_id!, s.handle!]),
    );
    const heuristicRun = mode === 'heuristic' && !args.noLlm;

    // 1. Collection
    const collectLevels: Origin[] = heuristicRun
      ? ['priorite', 'confiance']
      : ['priorite', 'confiance', 'abonnement'];
    const known = activeSources(cfg.sources, overrides, ['priorite', 'confiance', 'abonnement']);
    const active = known.active.filter((s) => collectLevels.includes(s.level));
    const sourceById = new Map<string, ActiveSource>(known.active.map((s) => [s.channelId, s]));
    if (known.missingId.length) {
      journal.log(
        `${known.missingId.length} chaîne(s) sans channel_id ignorée(s) : lance npm run sources:resolve.`,
      );
    }
    steps.sources = active.length;
    const collected = await collect(active, {
      now,
      windowDays: cfg.settings.fenetres.collecte_jours,
      priorityWindowDays: cfg.settings.fenetres.collecte_priorite_max_jours,
      fetchFeed: (id) => fetchFeed(id),
      uploads: (id) => api.uploads(id),
    });
    steps.collectees = collected.leads.length;
    steps.reserve = collected.leads.filter((l) => l.reserve).length;
    journal.log(
      `Collecte : ${collected.leads.length} vidéos de ${active.length} chaînes (${collected.feedFailures} flux en échec, ${collected.fallbacks} replis sur l'API).`,
    );

    // 2. Discovery (never in heuristic mode)
    let discovered: typeof collected.leads = [];
    if (!heuristicRun) {
      const order = rotationOrder(cfg.queries);
      const { picked, next } = pickQueries(
        order,
        etat.curseur_decouverte,
        cfg.settings.decouverte.max_requetes_par_passage,
      );
      const after = isoSeconds(new Date(now.getTime() - cfg.settings.fenetres.decouverte_jours * DAY_MS));
      const d = await discover(picked, {
        search: (q) =>
          api.search({
            q: q.q,
            relevanceLanguage: q.langue,
            publishedAfter: after,
            maxResults: cfg.settings.decouverte.max_resultats_par_requete,
          }),
        channelLevel: (id) => levels.get(id) ?? null,
      });
      discovered = d.leads;
      etat.curseur_decouverte = next;
      steps.requetes = picked.length;
      steps.decouvertes = discovered.length;
      journal.log(
        `Découverte : ${picked.length} requêtes (${new Set(picked.map((q) => q.categorie)).size} catégories), ${discovered.length} vidéos, ${d.failures} échecs.`,
      );
    }

    // 3. Enrichment
    const seenLead = new Set<string>();
    const leads = [...collected.leads, ...discovered].filter(
      (l) => !seenLead.has(l.id) && seenLead.add(l.id),
    );
    const apiVideos = await api.videos(leads.map((l) => l.id));
    const apiIds = new Set(apiVideos.keys());
    const { candidates, missing } = enrich(leads, apiVideos, (id) => sourceById.get(id) ?? null);
    steps.enrichies = candidates.length;
    journal.log(`Enrichissement : ${candidates.length} vidéos (${missing} introuvables).`);

    // 4. Hard filter
    const recent = recentlyProposed(editions, cfg.settings.fenetres.editions_recentes_exclues);
    const seen = seenIds(events);
    const filtered = hardFilter(candidates, {
      filters: cfg.filters,
      channelLevels: levels,
      channelHandles: handles,
      recentlyProposed: recent,
      seen,
    });
    steps.apres_filtre = filtered.kept.length;
    journal.log(
      `Filtre dur : ${filtered.kept.length} gardées, ${filtered.rejected.length} écartées${
        filtered.rejected.length
          ? ` (${Object.entries(filtered.byReason)
              .map(([k, v]) => `${k} ${v}`)
              .join(', ')})`
          : ''
      }.`,
    );

    // 5-6. Chapters, podcast links, best-effort transcripts
    const kept = filtered.kept;
    const cp = addChaptersAndPodcasts(kept);
    const tr = await addTranscripts(kept);
    steps.chapitres = cp.chapters;
    steps.podcasts = cp.podcasts;
    steps.transcriptions = tr.obtained;
    journal.log(
      `Chapitres : ${cp.chapters} ; liens podcast : ${cp.podcasts} ; transcriptions : ${tr.obtained} sur ${tr.tried} tentées.`,
    );

    if (args.noLlm) {
      const rows = kept.map((c) => ({
        id: c.id,
        titre: c.title,
        chaine: c.channelTitle,
        chaine_id: c.channelId,
        origine: c.origin,
        reserve: c.reserve,
        duree_min: Math.round(c.durationS / 60),
        publiee_le: c.publishedAt,
        langue: c.audioLanguage,
        categorie_youtube: c.categoryId,
        integrable: c.embeddable,
        chapitres: c.chapters,
        podcast_url: c.podcastUrl,
        transcription: c.transcript !== null,
      }));
      writeJson(join(outDir, 'candidates.json'), { genere_le: isoSeconds(now), candidats: rows });
      const md = [
        `# Candidats du ${isoDay(now)}`,
        '',
        `${kept.length} vidéos passent le filtre dur, ${steps.reserve ?? 0} en réserve. Quota YouTube consommé : ${quota.units} unités.`,
        '',
        candidatesSummary(kept),
      ].join('\n');
      writeText(join(outDir, 'candidates.md'), md);
      journal.log(
        'Arrêt avant le curateur (--no-llm) : pipeline/out/candidates.json et candidates.md écrits.',
      );
      setGithubOutput({ published: 'false', failed: 'false' });
      finishSummary('Collecte sans modèle', candidatesSummary(kept));
      return 0;
    }

    // 7. Curation
    const rules = assembleRules(cfg);
    const fresh = kept.filter((c) => !c.reserve);
    const reserve = kept.filter((c) => c.reserve);
    let curatedFresh: Video[] = [];
    let curatedReserve: Video[] = [];
    if (mode === 'llm' && call) {
      try {
        const r = await curate(fresh, { cfg, confidentialTerms: confidential, call, gouts, journal });
        const batches = Math.ceil(fresh.length / cfg.settings.curateur.taille_lot);
        if (batches > 0 && r.droppedBatches === batches) {
          throw new ModelUnavailableError('tous les lots du curateur ont été écartés');
        }
        curatedFresh = r.kept;
        steps.notees = fresh.length - r.unanswered - r.droppedCandidates;
        steps.retenues = r.kept.length;
        steps.lots_ecartes = r.droppedBatches;
        journal.log(
          `Curation : ${r.kept.length} retenues, ${r.rejected} rejetées, ${r.unanswered} sans réponse, ${r.droppedBatches} lot(s) écarté(s)${r.confidential ? `, ${r.confidential} texte(s) écarté(s) pour confidentialité` : ''}.`,
        );
        const thin = thinPillars(curatedFresh, taille, cfg.vocab.envies, rules);
        const reserveCands = reserve.filter(
          (c) => c.source?.entry.pilier && thin.includes(c.source.entry.pilier),
        );
        if (thin.length && reserveCands.length) {
          const r2 = await curate(reserveCands, {
            cfg,
            confidentialTerms: confidential,
            call,
            gouts,
            journal,
            label: 'Réserve',
          });
          curatedReserve = r2.kept.filter((v) => thin.includes(v.pilier));
          journal.log(
            `Réserve (${thin.join(', ')}) : ${curatedReserve.length} vidéos plus anciennes retenues.`,
          );
        }
      } catch (err) {
        if (!(err instanceof ModelUnavailableError)) throw err;
        journal.log(`${err.message} : mode de secours sans modèle, sans bascule vers un autre fournisseur.`);
        mode = 'heuristic';
        call = null;
      }
    }
    if (mode === 'heuristic') {
      curatedFresh = heuristicCurate(fresh, cfg, now);
      curatedReserve = heuristicCurate(reserve, cfg, now);
      steps.retenues = curatedFresh.length;
      journal.log(
        `Mode de secours : ${curatedFresh.length} vidéos des chaînes prioritaires et de confiance.`,
      );
    }

    // 8. Assembly
    const assembled = assemble({
      fresh: curatedFresh,
      reserve: curatedReserve,
      library: library.videos,
      excluded: new Set([...seen, ...recent]),
      taille,
      envies: cfg.vocab.envies,
      rules,
    });
    steps.edition = assembled.videos.length;
    steps.bibliotheque = assembled.filledFromLibrary;
    journal.log(
      `Assemblage : ${assembled.videos.length} vidéos (quotas ${assembled.quotas.impact}/${assembled.quotas.monde}/${assembled.quotas.interieur}, ${assembled.filledFromReserve} de la réserve, ${assembled.filledFromLibrary} de la bibliothèque).`,
    );
    for (const s of assembled.shortfalls) journal.log(`  Manque : ${s}`);

    // 9. Editorial pass
    let edito: string;
    let picks: { pistes: string[]; joker: string | null };
    if (mode === 'heuristic') {
      edito = HEURISTIC_EDITO;
      picks = deterministicPicks(assembled.videos, cfg.settings.edition.pistes.max_total_minutes);
    } else {
      try {
        const ed = await editorial(assembled.videos, { cfg, call, journal, confidentialTerms: confidential });
        edito = ed.edito;
        picks = ed;
      } catch (err) {
        if (!(err instanceof ModelUnavailableError)) throw err;
        journal.log(`${err.message} : édito et pistes déterministes.`);
        const ed = await editorial(assembled.videos, {
          cfg,
          call: null,
          journal,
          confidentialTerms: confidential,
        });
        edito = ed.edito;
        picks = ed;
      }
    }

    const edition: Edition = buildEdition({
      now,
      heuresEntreEditions: cfg.settings.cadence.heures_entre_editions,
      edito,
      secours: mode === 'heuristic',
      pistes: picks.pistes,
      joker: picks.joker,
      videos: assembled.videos,
    });

    // 10. Checks
    const problems = checkEdition(edition, {
      apiIds,
      libraryIds: new Set(library.videos.map((v) => v.id)),
      vocab: cfg.vocab,
      confidentialTerms: confidential,
    });
    if (problems.length) throw new Error(`contrôles avant publication : ${problems.join(' ; ')}`);

    // 11. Publication
    if (args.dryRun) {
      writeJson(join(outDir, 'edition-preview.json'), edition);
      journal.log('Essai (--dry-run) : pipeline/out/edition-preview.json écrit, rien de publié.');
      console.log(`\n${editionMarkdown(edition)}\n`);
      setGithubOutput({ published: 'false', failed: 'false' });
      finishSummary('Rafraîchissement à blanc', editionMarkdown(edition));
      return 0;
    }
    writeEdition(root, edition);
    writeStatus(root, successStatus(edition, now, measures()));
    saveEtat();
    setGithubOutput({
      published: 'true',
      failed: 'false',
      edition: edition.id,
      count: String(edition.videos.length),
      message: `Édition du ${edition.id} : ${edition.videos.length} propositions`,
    });
    journal.log(`Publiée : ${edition.id}, ${edition.videos.length} propositions.`);
    finishSummary(`Édition du ${edition.id} publiée`, editionMarkdown(edition));
    return 0;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    journal.log(`Échec : ${reason}`);
    if (write && !args.noLlm) {
      writeStatus(root, failureStatus(readStatus(root), reason, now, measures()));
      saveEtat();
    }
    setGithubOutput({ published: 'false', failed: 'true' });
    finishSummary('Rafraîchissement en échec');
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}

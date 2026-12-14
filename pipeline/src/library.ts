// Permanent library (spec 4.4).
//   npm run library:propose  search the themes of spec 12.3, verify each candidate (exists,
//                            20 minutes or more, embeddable), ask the curator when the model
//                            provider of settings.yaml is available (provider.ts),
//                            and write docs/BIBLIOTHEQUE_A_VALIDER.md (one checkbox each)
//   npm run library:apply    copy only the checked candidates into data/library.json
// Nothing enters data/library.json without Romain's check mark.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  ENERGIES,
  LANGUES,
  Library,
  LibraryVideo,
  PILIERS,
  type Pilier,
  sanitizeDashes,
} from '../../shared/schema.ts';
import { type Config, loadConfig, ROOT, vocabularyText } from './config.ts';
import { CostTracker } from './cost.ts';
import { adjustEnvies, baseVideo, callWithRetry, denseRange, type ModelCall } from './curate.ts';
import { toCandidate } from './enrich.ts';
import { hardFilter } from './filter.ts';
import { costLabel, createProviderCall, providerAvailability } from './provider.ts';
import { addChaptersAndPodcasts } from './transcripts.ts';
import type { Candidate } from './types.ts';
import { formatDuration, isoDay, Journal, writeJson, writeText } from './util.ts';
import { YouTubeApi } from './youtube.ts';

export interface Theme {
  q: string;
  pilier: Pilier;
  categorie: string;
  langue: 'fr' | 'en';
}

/** Search themes and speakers listed in spec 12.3 (queries only: every id comes from the API). */
export const LIBRARY_THEMES: Theme[] = [
  { q: 'Rutger Bregman moral ambition', pilier: 'impact', categorie: 'ea', langue: 'en' },
  { q: 'Peter Singer animal liberation lecture', pilier: 'impact', categorie: 'elevage', langue: 'en' },
  {
    q: 'Lewis Bollard 80,000 Hours farmed animal welfare',
    pilier: 'impact',
    categorie: 'elevage',
    langue: 'en',
  },
  { q: 'Bruce Friedrich Good Food Institute', pilier: 'impact', categorie: 'proteines', langue: 'en' },
  { q: 'Holden Karnofsky cause prioritization', pilier: 'impact', categorie: 'ea', langue: 'en' },
  {
    q: 'Good Food Institute Europe protein transition',
    pilier: 'impact',
    categorie: 'proteines',
    langue: 'en',
  },
  { q: 'ProVeg protein transition retail', pilier: 'impact', categorie: 'distribution', langue: 'en' },
  { q: 'WWF planet-based diets', pilier: 'impact', categorie: 'distribution', langue: 'en' },
  { q: '80,000 Hours AI safety researcher interview', pilier: 'monde', categorie: 'ia', langue: 'en' },
  { q: 'Dwarkesh Patel AI safety interview', pilier: 'monde', categorie: 'ia', langue: 'en' },
  { q: 'METR AI evaluation', pilier: 'monde', categorie: 'ia', langue: 'en' },
  { q: 'Sam Harris Joseph Goldstein meditation', pilier: 'interieur', categorie: 'meditation', langue: 'en' },
  { q: 'Matthieu Ricard altruism compassion', pilier: 'interieur', categorie: 'compassion', langue: 'en' },
  { q: 'Rob Burbea jhanas', pilier: 'interieur', categorie: 'experiences', langue: 'en' },
  { q: 'Leigh Brasington jhanas', pilier: 'interieur', categorie: 'experiences', langue: 'en' },
  { q: 'Yongey Mingyur Rinpoche awareness', pilier: 'interieur', categorie: 'meditation', langue: 'en' },
  { q: 'Thupten Jinpa compassion', pilier: 'interieur', categorie: 'compassion', langue: 'en' },
  { q: 'Hanzi Freinacht metamodernism', pilier: 'interieur', categorie: 'metamoderne', langue: 'en' },
  { q: 'Jonathan Rowson Perspectiva', pilier: 'interieur', categorie: 'metamoderne', langue: 'en' },
  { q: 'John Vervaeke meaning crisis', pilier: 'interieur', categorie: 'sagesse', langue: 'en' },
  {
    q: 'Iain McGilchrist The Master and His Emissary',
    pilier: 'interieur',
    categorie: 'sagesse',
    langue: 'en',
  },
  { q: 'André Comte-Sponville conférence', pilier: 'interieur', categorie: 'sagesse', langue: 'fr' },
];

const MD_PATH = ['docs', 'BIBLIOTHEQUE_A_VALIDER.md'];
const MARKER = 'altitude-candidat';
const POURQUOI = "Pourquoi c'est un classique :";
const TITRE = 'Titre sobre :';

// ---------- Curator for the library ----------

export function libraryItemSchema(cfg: Pick<Config, 'vocab'>) {
  return z.object({
    id: z.string(),
    garder: z.boolean(),
    titre_sobre: z.string(),
    pilier: z.enum(PILIERS),
    categorie: z.enum(cfg.vocab.categories as [string, ...string[]]),
    envies: z
      .array(z.enum(cfg.vocab.envies as [string, ...string[]]))
      .min(1)
      .max(3),
    energie: z.enum(ENERGIES),
    intense: z.boolean(),
    langue: z.enum(LANGUES),
    note: z.string(),
    pourquoi: z.string(),
    score: z.number().min(0).max(10),
  });
}

const LIBRARY_INSTRUCTIONS = `# Tâche : la bibliothèque

Tu proposes des vidéos pour le fonds permanent d'Altitude : 30 à 60 conférences ou entretiens longs et intemporels. Pour chaque candidate, décide \`garder\` (seulement si elle restera utile dans plusieurs années, avec un intervenant de premier plan), puis donne \`titre_sobre\`, \`pilier\`, \`categorie\`, \`envies\`, \`energie\`, \`intense\`, \`langue\`, \`note\` (une ou deux phrases) et \`pourquoi\` : une ligne « Pourquoi c'est un classique », fondée uniquement sur les informations fournies. Mêmes règles de style que pour les éditions.`;

export async function curateLibrary(
  cands: Candidate[],
  cfg: Config,
  call: ModelCall,
  journal: Journal,
): Promise<Map<string, z.infer<ReturnType<typeof libraryItemSchema>>>> {
  const schema = z.object({ videos: z.array(libraryItemSchema(cfg)) });
  const out = new Map<string, z.infer<ReturnType<typeof libraryItemSchema>>>();
  const size = cfg.settings.curateur.taille_lot;
  for (let i = 0; i < cands.length; i += size) {
    const batch = cands.slice(i, i + size);
    const res = await callWithRetry(
      call,
      {
        label: `Bibliothèque ${i / size + 1}`,
        model: cfg.settings.curateur.modele_edition,
        effort: cfg.settings.curateur.effort_edition,
        maxTokens: 16000,
        system: [
          { type: 'text', text: cfg.curatorPrompt },
          { type: 'text', text: vocabularyText(cfg) },
          { type: 'text', text: LIBRARY_INSTRUCTIONS, cache_control: { type: 'ephemeral' } },
        ],
        user: JSON.stringify(
          batch.map((c) => ({
            id: c.id,
            titre: c.title,
            chaine: c.channelTitle,
            duree_min: Math.round(c.durationS / 60),
            date: isoDay(new Date(c.publishedAt)),
            langue: c.audioLanguage,
            description: c.description.slice(0, 1200),
            chapitres: c.chapters.slice(0, 30).map((ch) => `${ch.debut_s} s ${ch.titre}`),
          })),
          null,
          1,
        ),
        schema,
      },
      () => null,
      journal,
    );
    for (const v of res?.videos ?? []) out.set(v.id, v);
  }
  return out;
}

// ---------- Markdown round trip ----------

function encodeJson(value: unknown): string {
  // `>` is escaped so that the JSON can never close the HTML comment that carries it.
  return JSON.stringify(value).replace(/>/g, `${String.fromCharCode(92)}u003e`);
}

export function proposalMarkdown(
  items: Array<{ video: z.infer<typeof LibraryVideo>; theme: string }>,
  date: string,
  curated: boolean,
): string {
  const lines = [
    '# Bibliothèque à valider',
    '',
    `Généré par \`npm run library:propose\` le ${date}${curated ? ', avec les propositions du curateur' : ', sans curateur (aucun modèle disponible, voir docs/SECRETS.md) : complète la ligne « Pourquoi » de chaque vidéo que tu coches'}.`,
    '',
    "Coche `[x]` les vidéos à garder, corrige si besoin le titre sobre ou la ligne « Pourquoi c'est un classique », puis lance `npm run library:apply`. Rien n'entre dans `data/library.json` sans ta coche. Chaque vidéo a été vérifiée par l'API YouTube : elle existe, dure 20 minutes ou plus et peut être intégrée.",
    '',
  ];
  for (const p of PILIERS) {
    const inPilier = items.filter((i) => i.video.pilier === p);
    if (!inPilier.length) continue;
    lines.push(`## ${p}`, '');
    const cats = [...new Set(inPilier.map((i) => i.video.categorie))];
    for (const cat of cats) {
      lines.push(`### ${cat}`, '');
      for (const { video: v, theme } of inPilier.filter((i) => i.video.categorie === cat)) {
        lines.push(
          `- [ ] [${v.titre_original.replace(/[[\]]/g, '')}](${v.url})`,
          `  - ${v.chaine}, ${formatDuration(v.duree_s)}, ${v.langue}, ${v.publiee_le} (recherche : ${theme})`,
          `  - ${TITRE} ${v.titre_sobre}`,
          `  - ${POURQUOI} ${v.pourquoi}`,
        );
        if (v.note) lines.push(`  - Note : ${v.note}`);
        lines.push(`  <!-- ${MARKER} ${encodeJson(v)} -->`, '');
      }
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Checked candidates of the proposal file, with Romain's edits to the title and the why line. */
export function parseChecked(md: string): {
  videos: Array<z.infer<typeof LibraryVideo>>;
  problems: string[];
} {
  const videos: Array<z.infer<typeof LibraryVideo>> = [];
  const problems: string[] = [];
  const blocks = md.split(/\n(?=- \[[ xX]\] )/);
  for (const block of blocks) {
    const head = /^- \[([ xX])\] /.exec(block);
    if (!head || head[1] === ' ') continue;
    const json = new RegExp(`<!-- ${MARKER} (.+?) -->`).exec(block);
    if (!json) {
      problems.push('bloc coché sans données (ligne altitude-candidat absente)');
      continue;
    }
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(json[1]!) as Record<string, unknown>;
    } catch {
      problems.push('données illisibles dans un bloc coché');
      continue;
    }
    const line = (label: string) => {
      const l = block.split('\n').find((x) => x.trim().startsWith(`- ${label}`));
      return l
        ? l
            .trim()
            .slice(2 + label.length)
            .trim()
        : null;
    };
    const titre = line(TITRE);
    const pourquoi = line(POURQUOI);
    if (titre) raw.titre_sobre = sanitizeDashes(titre);
    if (pourquoi !== null) raw.pourquoi = sanitizeDashes(pourquoi);
    const r = LibraryVideo.safeParse(raw);
    if (!r.success) {
      const why = r.error.issues.some((i) => i.path[0] === 'pourquoi')
        ? 'ligne « Pourquoi » vide'
        : 'données invalides';
      problems.push(`${String(raw.id)} : ${why}`);
      continue;
    }
    videos.push(r.data);
  }
  return { videos, problems };
}

export function mergeLibrary(
  current: z.infer<typeof Library>,
  add: Array<z.infer<typeof LibraryVideo>>,
  today: string,
): { library: z.infer<typeof Library>; added: number } {
  const byId = new Map(current.videos.map((v) => [v.id, v] as const));
  let added = 0;
  for (const v of add) {
    if (!byId.has(v.id)) added++;
    byId.set(v.id, v);
  }
  return {
    library: Library.parse({ schema: 1, maj_le: added ? today : current.maj_le, videos: [...byId.values()] }),
    added,
  };
}

// ---------- Commands ----------

async function propose(cfg: Config): Promise<void> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) {
    console.error(
      'YOUTUBE_API_KEY est absente : la recherche et la vérification des candidats passent par l’API YouTube. Exporte la clé dans ton terminal (voir docs/SECRETS.md).',
    );
    process.exitCode = 1;
    return;
  }
  const journal = new Journal();
  const api = new YouTubeApi(key);
  const libPath = join(cfg.root, 'data', 'library.json');
  const current = existsSync(libPath)
    ? Library.parse(JSON.parse(readFileSync(libPath, 'utf8')))
    : { schema: 1 as const, maj_le: null, videos: [] };
  const known = new Set(current.videos.map((v) => v.id));

  const themeOf = new Map<string, Theme>();
  for (const t of LIBRARY_THEMES) {
    try {
      const hits = await api.search({ q: t.q, relevanceLanguage: t.langue, maxResults: 5 });
      for (const h of hits) if (!themeOf.has(h.id) && !known.has(h.id)) themeOf.set(h.id, t);
    } catch (err) {
      journal.log(`Recherche « ${t.q} » : ${(err as Error).message}`);
    }
  }
  const apiVideos = await api.videos([...themeOf.keys()]);
  const cands: Candidate[] = [];
  for (const [id, t] of themeOf) {
    const v = apiVideos.get(id);
    if (!v) continue;
    const c = toCandidate({ id, origin: 'decouverte', reserve: false, short: false }, v, null);
    c.audioLanguage = c.audioLanguage ?? t.langue;
    cands.push(c);
  }
  const filtered = hardFilter(cands, {
    filters: cfg.filters,
    channelLevels: new Map(cfg.sources.filter((s) => s.channel_id).map((s) => [s.channel_id!, s.niveau])),
    recentlyProposed: new Set(),
    seen: new Set(),
  });
  const verified = filtered.kept.filter((c) => c.embeddable);
  addChaptersAndPodcasts(verified);
  journal.log(
    `${themeOf.size} résultats, ${apiVideos.size} confirmés par l'API, ${verified.length} vérifiés (durée, intégrable, filtres).`,
  );

  let curated: Awaited<ReturnType<typeof curateLibrary>> | null = null;
  const fournisseur = cfg.settings.curateur.fournisseur;
  const availability = providerAvailability(fournisseur);
  journal.log(availability.message);
  if (availability.ok) {
    const cost = new CostTracker(cfg.settings.tarifs_usd_par_mtok);
    const call = createProviderCall(fournisseur, {
      cost,
      journal,
      timeoutMs: cfg.settings.curateur.delai_cli_secondes * 1000,
    });
    curated = await curateLibrary(verified, cfg, call, journal);
    journal.log(`Curateur : ${costLabel(fournisseur, cost.usd)}.`);
  }

  const items: Array<{ video: z.infer<typeof LibraryVideo>; theme: string }> = [];
  for (const c of verified) {
    const t = themeOf.get(c.id)!;
    const m = curated?.get(c.id);
    if (curated && !m?.garder) continue;
    const pilier = m ? (cfg.vocab.categoryPilier.get(m.categorie) ?? m.pilier) : t.pilier;
    const score = m ? Math.round(m.score * 10) / 10 : 8;
    const langue =
      c.audioLanguage === 'fr' || c.audioLanguage === 'en' ? c.audioLanguage : (m?.langue ?? t.langue);
    items.push({
      theme: t.q,
      video: {
        ...baseVideo(c),
        source: 'bibliotheque',
        titre_sobre: sanitizeDashes(m?.titre_sobre?.trim() || c.title).slice(0, 100),
        langue,
        pilier,
        categorie: m?.categorie ?? t.categorie,
        envies: adjustEnvies(m?.envies ?? ['comprendre'], c.durationS, score, denseRange(cfg)),
        energie: m?.energie ?? 'moyenne',
        intense: m?.intense ?? false,
        note: sanitizeDashes(m?.note?.trim() ?? ''),
        pour_altera: null,
        meilleur_passage: null,
        score,
        pourquoi: sanitizeDashes(m?.pourquoi?.trim() ?? ''),
      },
    });
  }
  writeText(join(cfg.root, ...MD_PATH), proposalMarkdown(items, isoDay(new Date()), curated !== null));
  console.log(
    `\n${items.length} candidats écrits dans docs/BIBLIOTHEQUE_A_VALIDER.md. Quota YouTube consommé : ${api.quota.units} unités.`,
  );
}

function apply(cfg: Config): void {
  const mdPath = join(cfg.root, ...MD_PATH);
  if (!existsSync(mdPath)) {
    console.error('docs/BIBLIOTHEQUE_A_VALIDER.md est absent : lance d’abord npm run library:propose.');
    process.exitCode = 1;
    return;
  }
  const { videos, problems } = parseChecked(readFileSync(mdPath, 'utf8'));
  for (const p of problems) console.log(`Ignoré : ${p}`);
  const libPath = join(cfg.root, 'data', 'library.json');
  const current = existsSync(libPath)
    ? Library.parse(JSON.parse(readFileSync(libPath, 'utf8')))
    : { schema: 1 as const, maj_le: null, videos: [] };
  const { library, added } = mergeLibrary(current, videos, isoDay(new Date()));
  writeJson(libPath, library);
  console.log(
    `${videos.length} vidéo(s) cochée(s), ${added} ajoutée(s) ; la bibliothèque compte ${library.videos.length} vidéos.`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  const cfg = loadConfig(ROOT);
  if (cmd === 'propose') await propose(cfg);
  else if (cmd === 'apply') apply(cfg);
  else {
    console.error('Usage : npm run library:propose ou npm run library:apply');
    process.exitCode = 1;
  }
}

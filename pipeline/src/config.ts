// Load and validate everything in config/ (YAML and prompts), and build the closed vocabularies.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { ChannelId, ENERGIES, FOURNISSEURS, LANGUES, PILIERS, type Pilier } from '../../shared/schema.ts';

export const ROOT = join(import.meta.dirname, '..', '..');

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** Levels a channel can have in sources.yaml (plus `decouverte` for search results). */
export const SOURCE_LEVELS = ['priorite', 'confiance', 'abonnement', 'a_classer', 'exclue'] as const;
export type SourceLevel = (typeof SOURCE_LEVELS)[number];
/** Levels a candidate can be collected under. */
export type Origin = 'priorite' | 'confiance' | 'abonnement' | 'decouverte';

const Label = z.object({ libelle: z.string().min(1), court: z.string().min(1) });

const CategoriesFile = z
  .object({
    impact: Label.extend({ categories: z.record(z.string(), Label) }),
    monde: Label.extend({ categories: z.record(z.string(), Label) }),
    interieur: Label.extend({ categories: z.record(z.string(), Label) }),
  })
  .strict();
export type CategoriesFile = z.infer<typeof CategoriesFile>;

const EnviesFile = z.record(
  z.string(),
  z.object({
    libelle: z.string().min(1),
    definition: z.string().min(1),
    duree_min: z.number().optional(),
    duree_max: z.number().optional(),
  }),
);
export type EnviesFile = z.infer<typeof EnviesFile>;

const FiltersFile = z.object({
  duree_min_minutes: z.number().positive(),
  categories_youtube_exclues: z.array(z.number().int()),
  chaines_exclues_motifs: z.array(z.string().min(1)),
  mots_cles_exclus: z.array(z.string().min(1)),
  motifs_extraits: z.array(z.string().min(1)),
});
export type FiltersFile = z.infer<typeof FiltersFile>;

const int = z.number().int();
const Tarif = z.object({
  entree: z.number().nonnegative(),
  sortie: z.number().nonnegative(),
  cache_lecture: z.number().nonnegative(),
  cache_ecriture: z.number().nonnegative(),
});
export type Tarif = z.infer<typeof Tarif>;

const SettingsFile = z.object({
  edition: z.object({
    taille: int.min(15).max(24),
    par_pilier: z.object({ cible: int.positive(), min: int.nonnegative(), max: int.positive() }),
    diversite: z.object({
      max_par_chaine: int.positive(),
      max_par_categorie: int.positive(),
      min_courtes: int.nonnegative(),
      duree_courte_minutes: int.positive(),
      min_par_envie: int.nonnegative(),
      min_francais_par_pilier: int.nonnegative(),
    }),
    pistes: z.object({ nombre: int.positive(), max_total_minutes: int.positive() }),
    gardees_max: int.positive(),
  }),
  cadence: z.object({
    heures_entre_editions: z.number().positive(),
    seuil_heures: z.number().positive(),
    retard_jours: z.number().positive(),
  }),
  fenetres: z.object({
    collecte_jours: int.positive(),
    collecte_priorite_max_jours: int.positive(),
    decouverte_jours: int.positive(),
    editions_recentes_exclues: int.nonnegative(),
  }),
  decouverte: z.object({
    max_requetes_par_passage: int.nonnegative(),
    max_resultats_par_requete: int.positive(),
  }),
  seuils: z.object({
    priorite: z.number(),
    confiance: z.number(),
    abonnement: z.number(),
    decouverte: z.number(),
    interieur: z.number(),
  }),
  curateur: z.object({
    mode: z.enum(['llm', 'heuristic']),
    // Never switches from one paid provider to the other: unavailable means heuristic mode.
    fournisseur: z.enum(FOURNISSEURS).default('abonnement'),
    delai_cli_secondes: int.positive().default(300),
    taille_lot: int.min(1).max(40),
    modele_notation: z.string().min(1),
    effort_notation: z.enum(EFFORTS),
    modele_edition: z.string().min(1),
    effort_edition: z.enum(EFFORTS),
  }),
  tarifs_usd_par_mtok: z.record(z.string(), Tarif),
  budget: z.object({ alerte_mensuelle_usd: z.number().nonnegative() }),
  quota_youtube: z.object({ quotidien: int.positive() }),
});
export type Settings = z.infer<typeof SettingsFile>;

const QueriesFile = z.record(
  z.string(),
  z.array(z.object({ q: z.string().min(1), langue: z.enum(LANGUES) })),
);
export type QueriesFile = z.infer<typeof QueriesFile>;

export const SourceEntry = z.object({
  nom: z.string().min(1),
  handle: z.string().min(2).nullable().optional(),
  channel_id: ChannelId.optional(),
  verifie: z.enum(['api', 'web', 'edition', 'takeout']).optional(),
  niveau: z.enum(SOURCE_LEVELS),
  pilier: z.enum(PILIERS).optional(),
  categories: z.array(z.string()).optional(),
  langue: z.enum(LANGUES).optional(),
  filtre: z.string().optional(),
  note: z.string().optional(),
});
export type SourceEntry = z.infer<typeof SourceEntry>;
const SourcesFile = z.object({ sources: z.array(SourceEntry) });

export interface Vocabulary {
  piliers: readonly Pilier[];
  categories: string[];
  categoryPilier: Map<string, Pilier>;
  categoriesByPilier: Record<Pilier, string[]>;
  categoryLabel: Map<string, { libelle: string; court: string }>;
  envies: string[];
  energies: readonly string[];
}

export interface Config {
  root: string;
  categories: CategoriesFile;
  envies: EnviesFile;
  filters: FiltersFile;
  settings: Settings;
  queries: QueriesFile;
  sources: SourceEntry[];
  curatorPrompt: string;
  editorialPrompt: string;
  vocab: Vocabulary;
}

function readYaml(root: string, file: string): unknown {
  return parseYaml(readFileSync(join(root, 'config', file), 'utf8'));
}

function check<T>(schema: z.ZodType<T>, value: unknown, file: string): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`config/${file} invalide : ${issues}`);
  }
  return r.data;
}

export function buildVocabulary(categories: CategoriesFile, envies: EnviesFile): Vocabulary {
  const categoryPilier = new Map<string, Pilier>();
  const categoryLabel = new Map<string, { libelle: string; court: string }>();
  const categoriesByPilier = { impact: [], monde: [], interieur: [] } as Record<Pilier, string[]>;
  for (const p of PILIERS) {
    for (const [slug, label] of Object.entries(categories[p].categories)) {
      if (categoryPilier.has(slug))
        throw new Error(`config/categories.yaml : catégorie en double « ${slug} »`);
      categoryPilier.set(slug, p);
      categoryLabel.set(slug, label);
      categoriesByPilier[p].push(slug);
    }
  }
  return {
    piliers: PILIERS,
    categories: [...categoryPilier.keys()],
    categoryPilier,
    categoriesByPilier,
    categoryLabel,
    envies: Object.keys(envies),
    energies: ENERGIES,
  };
}

/** Closed vocabularies with definitions, rendered in French for the curator's system prompt. */
export function vocabularyText(cfg: Pick<Config, 'categories' | 'envies'>): string {
  const lines: string[] = ['# Vocabulaires fermés', '', '## Piliers et catégories (pilier : catégorie)'];
  for (const p of PILIERS) {
    lines.push('', `- \`${p}\` : ${cfg.categories[p].libelle}`);
    for (const [slug, label] of Object.entries(cfg.categories[p].categories)) {
      lines.push(`  - \`${slug}\` : ${label.libelle}`);
    }
  }
  lines.push('', '## Envies (1 à 3 par vidéo)', '');
  for (const [slug, e] of Object.entries(cfg.envies)) {
    lines.push(`- \`${slug}\` (${e.libelle}) : ${e.definition}`);
  }
  lines.push(
    '',
    '## Énergie (charge mentale demandée)',
    '',
    '- `legere`, `moyenne` ou `haute`.',
    '',
    '## Intense',
    '',
    "- `true` si le contenu peut être éprouvant (images ou récits d'abattoir, souffrance, violence).",
  );
  return lines.join('\n');
}

export function loadConfig(root = ROOT): Config {
  const categories = check(CategoriesFile, readYaml(root, 'categories.yaml'), 'categories.yaml');
  const envies = check(EnviesFile, readYaml(root, 'envies.yaml'), 'envies.yaml');
  const filters = check(FiltersFile, readYaml(root, 'filters.yaml'), 'filters.yaml');
  const settings = check(SettingsFile, readYaml(root, 'settings.yaml'), 'settings.yaml');
  const queries = check(QueriesFile, readYaml(root, 'queries.yaml'), 'queries.yaml');
  const sources = check(SourcesFile, readYaml(root, 'sources.yaml'), 'sources.yaml').sources;
  const vocab = buildVocabulary(categories, envies);

  for (const cat of Object.keys(queries)) {
    if (!vocab.categoryPilier.has(cat))
      throw new Error(`config/queries.yaml : catégorie inconnue « ${cat} »`);
  }
  for (const s of sources) {
    for (const c of s.categories ?? []) {
      if (!vocab.categoryPilier.has(c)) {
        throw new Error(`config/sources.yaml : catégorie inconnue « ${c} » pour ${s.nom}`);
      }
    }
    const used = s.niveau === 'priorite' || s.niveau === 'confiance' || s.niveau === 'abonnement';
    if (used && !s.pilier) throw new Error(`config/sources.yaml : pilier manquant pour ${s.nom}`);
  }
  const ep = settings.edition.par_pilier;
  if (ep.min > ep.cible || ep.cible > ep.max) {
    throw new Error('config/settings.yaml : edition.par_pilier doit vérifier min <= cible <= max');
  }
  for (const model of [settings.curateur.modele_notation, settings.curateur.modele_edition]) {
    if (!settings.tarifs_usd_par_mtok[model]) {
      throw new Error(`config/settings.yaml : tarif manquant pour le modèle ${model}`);
    }
  }

  return {
    root,
    categories,
    envies,
    filters,
    settings,
    queries,
    sources,
    curatorPrompt: readFileSync(join(root, 'config', 'curator.md'), 'utf8'),
    editorialPrompt: readFileSync(join(root, 'config', 'editorial.md'), 'utf8'),
    vocab,
  };
}

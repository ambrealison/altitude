// Typed access to the YAML configuration (bundled at build time).
import categoriesYaml from '../../config/categories.yaml';
import enviesYaml from '../../config/envies.yaml';
import settingsYaml from '../../config/settings.yaml';
import type { Pilier } from '../../shared/schema.ts';
import { typo } from './format.ts';

interface Labelled {
  libelle: string;
  court: string;
}
interface PilierConfig extends Labelled {
  categories: Record<string, Labelled>;
}
interface EnvieConfig {
  libelle: string;
  definition: string;
}
interface Settings {
  edition: { taille: number; gardees_max: number; pistes: { max_total_minutes: number } };
  cadence: { heures_entre_editions: number; retard_jours: number };
}

export const PILIER_ORDER: Pilier[] = ['impact', 'monde', 'interieur'];
export const PILIERS = categoriesYaml as Record<Pilier, PilierConfig>;
export const ENVIES = enviesYaml as Record<string, EnvieConfig>;
export const SETTINGS = settingsYaml as Settings;
export const ENVIE_ORDER = Object.keys(ENVIES);

export function pilierLabel(p: Pilier, short = false): string {
  const c = PILIERS[p];
  return typo(short ? c.court : c.libelle);
}

export function categoryLabel(p: Pilier, slug: string, short = false): string {
  const c = PILIERS[p]?.categories[slug];
  if (!c) return slug;
  return typo(short ? c.court : c.libelle);
}

export function envieLabel(slug: string): string {
  return typo(ENVIES[slug]?.libelle ?? slug);
}

export const BASE = import.meta.env.BASE_URL;
export const APP_VERSION = __APP_VERSION__;
export const GARDEES_MAX = SETTINGS.edition.gardees_max;
export const RETARD_JOURS = SETTINGS.cadence.retard_jours;

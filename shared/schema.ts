// Shared data contract between the pipeline (Node) and the app (browser).
// Any change here must keep `schema: 1` files readable or bump the version.
import { z } from 'zod';

export const PILIERS = ['impact', 'monde', 'interieur'] as const;
export const ENERGIES = ['legere', 'moyenne', 'haute'] as const;
export const LANGUES = ['fr', 'en'] as const;
export const ORIGINES = ['priorite', 'confiance', 'abonnement', 'decouverte', 'bibliotheque'] as const;
export const VERDICTS = ['pepite', 'bien', 'bof', 'bullshit'] as const;
/** Who runs the model calls: the Claude subscription (Claude Code CLI) or the Anthropic API. */
export const FOURNISSEURS = ['abonnement', 'api'] as const;

export type Pilier = (typeof PILIERS)[number];
export type Verdict = (typeof VERDICTS)[number];
export type Fournisseur = (typeof FOURNISSEURS)[number];

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const VideoId = z.string().regex(VIDEO_ID);
export const ChannelId = z.string().regex(CHANNEL_ID);
export const Day = z.string().regex(DAY);

export const Chapitre = z.object({
  debut_s: z.number().int().nonnegative(),
  titre: z.string().min(1),
});

export const MeilleurPassage = z
  .object({
    debut_s: z.number().int().nonnegative(),
    fin_s: z.number().int().positive(),
    raison: z.string().min(1),
  })
  .refine((p) => p.fin_s > p.debut_s, { message: 'fin_s must be after debut_s' });

export const Video = z.object({
  id: VideoId,
  url: z.url(),
  titre_original: z.string().min(1),
  titre_sobre: z.string().min(1).max(100),
  chaine: z.string().min(1),
  chaine_id: ChannelId,
  duree_s: z.number().int().positive(),
  publiee_le: Day,
  langue: z.enum(LANGUES),
  pilier: z.enum(PILIERS),
  // Categories and envies are validated against config/*.yaml by the pipeline;
  // the app tolerates unknown slugs so that editing the YAML never breaks it.
  categorie: z.string().min(1),
  envies: z.array(z.string().min(1)).min(1).max(3),
  energie: z.enum(ENERGIES),
  intense: z.boolean(),
  note: z.string(),
  pour_altera: z.string().min(1).nullable(),
  meilleur_passage: MeilleurPassage.nullable(),
  chapitres: z.array(Chapitre),
  podcast_url: z.url().nullable(),
  integrable: z.boolean(),
  source: z.enum(ORIGINES),
  score: z.number().min(0).max(10),
});
export type Video = z.infer<typeof Video>;

export const Edition = z.object({
  schema: z.literal(1),
  id: Day,
  publiee_le: z.iso.datetime(),
  prochaine_le: z.iso.datetime(),
  edito: z.string(),
  secours: z.boolean().default(false),
  pistes: z.array(VideoId).max(3),
  joker: VideoId.nullable(),
  stats: z.object({
    total_min: z.number().int().nonnegative(),
    par_pilier_min: z.object({
      impact: z.number().int().nonnegative(),
      monde: z.number().int().nonnegative(),
      interieur: z.number().int().nonnegative(),
    }),
  }),
  videos: z.array(Video).min(1),
});
export type Edition = z.infer<typeof Edition>;

export const LibraryVideo = Video.extend({
  source: z.literal('bibliotheque'),
  pourquoi: z.string().min(1),
});
export type LibraryVideo = z.infer<typeof LibraryVideo>;

export const Library = z.object({
  schema: z.literal(1),
  maj_le: Day.nullable(),
  videos: z.array(LibraryVideo),
});
export type Library = z.infer<typeof Library>;

export const Status = z.object({
  schema: z.literal(1),
  ok: z.boolean(),
  date: z.iso.datetime(),
  derniere_reussite: z.iso.datetime().nullable(),
  raison: z.string().nullable(),
  edition: Day.nullable(),
  mode: z.enum(['llm', 'heuristic', 'manuel']),
  // Optional so that older status files stay valid. With `abonnement`, the costs below are an
  // API-equivalent figure covered by the subscription (nothing billed) and `alerte_cout` stays false.
  fournisseur: z.enum(FOURNISSEURS).optional(),
  cout_usd: z.number().nonnegative(),
  cout_mensuel_projete_usd: z.number().nonnegative(),
  alerte_cout: z.boolean(),
  quota_youtube: z.number().int().nonnegative(),
  jetons: z.object({
    entree: z.number().int().nonnegative(),
    sortie: z.number().int().nonnegative(),
    // Prompt cache: a zero read count across a run means the prefix changes between calls.
    cache_lecture: z.number().int().nonnegative().optional(),
    cache_ecriture: z.number().int().nonnegative().optional(),
  }),
  etapes: z.record(z.string(), z.number().int().nonnegative()),
});
export type Status = z.infer<typeof Status>;

// Feedback events written by the app to the private data repository,
// one file per event: feedback/events/<timestamp>-<id>.json
const EventBase = z.object({
  v: z.literal(1),
  id: z.string().min(6),
  ts: z.iso.datetime(),
  video_id: VideoId,
  chaine_id: ChannelId.nullable(),
  pilier: z.enum(PILIERS).nullable(),
  categorie: z.string().nullable(),
  titre_sobre: z.string().nullable(),
});

export const FeedbackEvent = z.discriminatedUnion('type', [
  EventBase.extend({ type: z.literal('vu') }),
  EventBase.extend({
    type: z.literal('progression'),
    position_s: z.number().int().nonnegative(),
    regarde_s: z.number().int().nonnegative(),
  }),
  EventBase.extend({ type: z.literal('garde'), actif: z.boolean() }),
  EventBase.extend({ type: z.literal('ecarte'), raison: z.string().nullable() }),
  EventBase.extend({
    type: z.literal('verdict'),
    verdict: z.enum(VERDICTS),
    raisons: z.array(z.string()),
  }),
  EventBase.extend({ type: z.literal('note'), texte: z.string(), altera: z.boolean() }),
]);
export type FeedbackEvent = z.infer<typeof FeedbackEvent>;

// Machine-readable notebook written by the pipeline to carnet/carnet.json,
// read by the app so the Carnet tab is the same on every device.
export const CarnetEntry = z.object({
  date: Day,
  video_id: VideoId,
  titre_sobre: z.string().nullable(),
  url: z.url(),
  verdict: z.enum(VERDICTS).nullable(),
  raisons: z.array(z.string()),
  note: z.string().nullable(),
  altera: z.boolean(),
});
export const Carnet = z.object({
  schema: z.literal(1),
  maj_le: z.iso.datetime(),
  entrees: z.array(CarnetEntry),
});
export type Carnet = z.infer<typeof Carnet>;

/** U+2013 (en dash) and U+2014 (em dash) are banned everywhere in this project. */
export const BANNED_DASHES = /[\u2013\u2014]/;

/** Replace banned dashes in third-party text (YouTube titles, descriptions). */
export function sanitizeDashes(text: string): string {
  return text.replace(/\s+[\u2013\u2014]\s+/g, ', ').replace(/[\u2013\u2014]/g, '-');
}

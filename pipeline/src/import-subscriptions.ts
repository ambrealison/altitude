// `npm run import:subscriptions -- path/to/subscriptions.csv`
// Reads the Google Takeout export of YouTube subscriptions (columns Channel Id, Channel Url,
// Channel Title), adds every channel missing from config/sources.yaml with `niveau: a_classer`
// (never used until classified), and writes a proposed classification to
// docs/ABONNEMENTS_A_CLASSER.md for Romain to validate.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, isSeq, parseDocument, type YAMLMap } from 'yaml';
import { z } from 'zod';
import { PILIERS, sanitizeDashes } from '../../shared/schema.ts';
import { type Config, loadConfig, ROOT, vocabularyText } from './config.ts';
import { CostTracker } from './cost.ts';
import { callWithRetry, type ModelCall } from './curate.ts';
import { isExcludedChannelName } from './filter.ts';
import { costLabel, createProviderCall, providerAvailability } from './provider.ts';
import { isoDay, Journal, writeText } from './util.ts';
import { type ChannelInfo, YouTubeApi } from './youtube.ts';

export interface Subscription {
  id: string;
  url: string;
  title: string;
}

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim()));
}

/** Takeout rows, in English or French headers, or by position (id, url, title). */
export function parseTakeout(text: string): Subscription[] {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const hasHeader = !/^UC[A-Za-z0-9_-]{22}$/.test(rows[0]![0]?.trim() ?? '');
  const iId = hasHeader ? col('channel id', 'id des cha') : 0;
  const iUrl = hasHeader ? col('channel url', 'url des cha') : 1;
  const iTitle = hasHeader ? col('channel title', 'titre') : 2;
  const out: Subscription[] = [];
  for (const r of hasHeader ? rows.slice(1) : rows) {
    const id = r[Math.max(0, iId)]?.trim() ?? '';
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(id)) continue;
    out.push({
      id,
      url: r[iUrl < 0 ? 1 : iUrl]?.trim() || `https://www.youtube.com/channel/${id}`,
      title: sanitizeDashes(r[iTitle < 0 ? 2 : iTitle]?.trim() || id),
    });
  }
  return out;
}

const Proposal = z.object({
  id: z.string(),
  niveau: z.enum(['priorite', 'confiance', 'abonnement', 'exclue']),
  pilier: z.enum(PILIERS).nullable(),
  categories: z.array(z.string()),
  raison: z.string(),
});
type Proposal = z.infer<typeof Proposal>;

const PROPOSAL_PROMPT = `# Tâche : classer des abonnements

Romain importe ses abonnements YouTube. Pour chaque chaîne, propose un classement pour \`config/sources.yaml\` :
- \`niveau\` : \`priorite\` (rare : cœur du sujet Altera), \`confiance\` (voix sérieuse et fiable), \`abonnement\` (utile parfois, le curateur trie), \`exclue\` (divertissement, putaclic, hustle, ou hors des trois piliers) ;
- \`pilier\` et \`categories\` (1 à 3, vocabulaire fermé ; \`pilier\` null si exclue) ;
- \`raison\` : quelques mots, fondés seulement sur le nom et la description fournis.`;

async function propose(
  subs: Subscription[],
  info: Map<string, ChannelInfo>,
  cfg: Config,
  call: ModelCall,
  journal: Journal,
): Promise<Map<string, Proposal>> {
  const out = new Map<string, Proposal>();
  for (let i = 0; i < subs.length; i += 25) {
    const batch = subs.slice(i, i + 25);
    const res = await callWithRetry(
      call,
      {
        label: `Abonnements ${i / 25 + 1}`,
        model: cfg.settings.curateur.modele_notation,
        effort: cfg.settings.curateur.effort_notation,
        maxTokens: 16000,
        system: [
          { type: 'text', text: cfg.curatorPrompt },
          { type: 'text', text: vocabularyText(cfg) },
          { type: 'text', text: PROPOSAL_PROMPT, cache_control: { type: 'ephemeral' } },
        ],
        user: JSON.stringify(
          batch.map((s) => ({
            id: s.id,
            nom: s.title,
            description: info.get(s.id)?.description.slice(0, 600) ?? '',
          })),
          null,
          1,
        ),
        schema: z.object({ chaines: z.array(Proposal) }),
      },
      () => null,
      journal,
    );
    for (const p of res?.chaines ?? []) {
      p.categories = p.categories.filter((c) => cfg.vocab.categoryPilier.has(c));
      out.set(p.id, p);
    }
  }
  return out;
}

export function proposalsMarkdown(
  added: Subscription[],
  proposals: Map<string, Proposal>,
  excludedByPattern: Set<string>,
  date: string,
): string {
  const lines = [
    '# Abonnements à classer',
    '',
    `Généré par \`npm run import:subscriptions\` le ${date}. Les chaînes ci-dessous ont été ajoutées à \`config/sources.yaml\` avec \`niveau: a_classer\` : elles ne sont jamais utilisées tant que tu ne les as pas classées.`,
    '',
    'Pour valider une proposition, remplace dans `config/sources.yaml` la ligne `niveau: a_classer` de la chaîne par le niveau voulu (`priorite`, `confiance`, `abonnement` ou `exclue`), et ajoute `pilier` et `categories` si elle est utilisée.',
    '',
    '## Exporter ses abonnements depuis Google Takeout',
    '',
    '1. Ouvre https://takeout.google.com avec ton compte Google.',
    '2. Clique sur « Tout désélectionner », puis coche seulement « YouTube et YouTube Music ».',
    '3. Clique sur « Toutes les données YouTube sont incluses », clique sur « Tout désélectionner » puis coche seulement « abonnements ».',
    '4. Clique sur « Étape suivante », garde « Exporter une fois » et le format .zip, puis « Créer une exportation ».',
    '5. Télécharge l’archive reçue par e-mail, décompresse-la : le fichier est `Takeout/YouTube et YouTube Music/abonnements/abonnements.csv`.',
    '6. Lance `npm run import:subscriptions -- "chemin/vers/abonnements.csv"`.',
    '',
    '## Propositions',
    '',
  ];
  if (!added.length) {
    lines.push('Aucune nouvelle chaîne : toutes tes chaînes sont déjà dans `config/sources.yaml`.');
    return `${lines.join('\n')}\n`;
  }
  lines.push('| Chaîne | Proposition | Raison |', '|---|---|---|');
  for (const s of added) {
    const p = proposals.get(s.id);
    let proposition = 'à classer à la main';
    let raison = proposals.size
      ? 'pas de proposition du curateur'
      : 'pas de modèle disponible : aucune proposition automatique';
    if (excludedByPattern.has(s.id)) {
      proposition = '`exclue`';
      raison = 'chaîne exclue par motif (filters.yaml)';
    } else if (p) {
      proposition = `\`${p.niveau}\`${p.pilier ? `, ${p.pilier}` : ''}${p.categories.length ? ` (${p.categories.join(', ')})` : ''}`;
      raison = sanitizeDashes(p.raison).replace(/\|/g, '/');
    }
    lines.push(`| [${s.title.replace(/[|[\]]/g, '')}](${s.url}) | ${proposition} | ${raison} |`);
  }
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage : npm run import:subscriptions -- chemin/vers/abonnements.csv');
    process.exitCode = 1;
    return;
  }
  const cfg = loadConfig(ROOT);
  const journal = new Journal();
  const subs = parseTakeout(readFileSync(file, 'utf8'));
  const path = join(cfg.root, 'config', 'sources.yaml');
  const doc = parseDocument(readFileSync(path, 'utf8'));
  const seq = doc.get('sources');
  if (!isSeq(seq)) throw new Error('config/sources.yaml : liste `sources` absente');
  const known = new Set(
    seq.items.filter((n): n is YAMLMap => isMap(n)).map((n) => n.get('channel_id') as string | undefined),
  );
  const added = subs.filter((s) => !known.has(s.id));
  const excludedByPattern = new Set(
    added.filter((s) => isExcludedChannelName(s.title, cfg.filters.chaines_exclues_motifs)).map((s) => s.id),
  );

  for (const [i, s] of added.entries()) {
    const node = doc.createNode({
      nom: s.title,
      handle: null,
      channel_id: s.id,
      verifie: 'takeout',
      niveau: 'a_classer',
    }) as YAMLMap;
    if (i === 0)
      node.commentBefore = ` Importées de Google Takeout le ${isoDay(new Date())} (docs/ABONNEMENTS_A_CLASSER.md)`;
    seq.items.push(node);
  }

  let proposals = new Map<string, Proposal>();
  const toPropose = added.filter((s) => !excludedByPattern.has(s.id));
  const fournisseur = cfg.settings.curateur.fournisseur;
  const availability = providerAvailability(fournisseur);
  if (toPropose.length) journal.log(availability.message);
  if (toPropose.length && availability.ok) {
    const info = process.env.YOUTUBE_API_KEY
      ? await new YouTubeApi(process.env.YOUTUBE_API_KEY).channels(toPropose.map((s) => s.id))
      : new Map<string, ChannelInfo>();
    const cost = new CostTracker(cfg.settings.tarifs_usd_par_mtok);
    const call = createProviderCall(fournisseur, {
      cost,
      journal,
      timeoutMs: cfg.settings.curateur.delai_cli_secondes * 1000,
    });
    proposals = await propose(toPropose, info, cfg, call, journal);
    journal.log(`Propositions du curateur : ${costLabel(fournisseur, cost.usd)}.`);
  }

  writeFileSync(path, doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
  writeText(
    join(cfg.root, 'docs', 'ABONNEMENTS_A_CLASSER.md'),
    proposalsMarkdown(added, proposals, excludedByPattern, isoDay(new Date())),
  );
  console.log(
    `${subs.length} abonnements lus, ${added.length} nouvelles chaînes ajoutées en a_classer (docs/ABONNEMENTS_A_CLASSER.md).`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

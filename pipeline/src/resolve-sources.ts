// `npm run sources:resolve [-- --web] [-- --all] [-- --dry-run]`
// Resolve each `handle` of config/sources.yaml into a `channel_id`, writing it back into the
// YAML (comments preserved). Default: YouTube Data API (channels.list?forHandle, 1 unit each),
// which also confirms ids found earlier with --web. `--web`: no key needed, reads the public
// channel page (canonical URL) and records `verifie: web`, to be confirmed by the API later.
// Unresolved or ambiguous handles go to docs/SOURCES_A_VERIFIER.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, isSeq, parseDocument, type YAMLMap } from 'yaml';
import { sanitizeDashes } from '../../shared/schema.ts';
import { ROOT } from './config.ts';
import { readEditions } from './publish.ts';
import { compact, isoDay, mapPool, normalize, writeText } from './util.ts';
import { type FetchLike, YouTubeApi } from './youtube.ts';

export interface Resolution {
  id: string | null;
  title: string | null;
  problem: string | null;
}

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/** Channel id and title from a channel page: canonical URL first, then the page metadata. */
export function parseChannelPage(html: string): { id: string | null; title: string | null } {
  const canonical =
    /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/.exec(html);
  const external = /"externalId":"(UC[A-Za-z0-9_-]{22})"/.exec(html);
  const identifier = /<meta itemprop="identifier" content="(UC[A-Za-z0-9_-]{22})"/.exec(html);
  const id = canonical?.[1] ?? external?.[1] ?? identifier?.[1] ?? null;
  const og = /<meta property="og:title" content="([^"]*)"/.exec(html);
  return { id, title: og ? decodeEntities(og[1]!) : null };
}

export async function resolveByWeb(handle: string, fetchImpl: FetchLike = fetch): Promise<Resolution> {
  const h = handle.startsWith('@') ? handle : `@${handle}`;
  try {
    const res = await fetchImpl(`https://www.youtube.com/${encodeURIComponent(h)}`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return { id: null, title: null, problem: 'handle introuvable (404)' };
    if (!res.ok) return { id: null, title: null, problem: `page de la chaîne : HTTP ${res.status}` };
    if (res.url.includes('consent.')) {
      return { id: null, title: null, problem: 'page de consentement : réessayer avec la clé API' };
    }
    const { id, title } = parseChannelPage(await res.text());
    return id ? { id, title, problem: null } : { id: null, title, problem: 'identifiant absent de la page' };
  } catch (err) {
    return { id: null, title: null, problem: `échec réseau (${(err as Error).name})` };
  }
}

export async function resolveByApi(handle: string, api: YouTubeApi): Promise<Resolution> {
  try {
    const ch = await api.channelByHandle(handle);
    return ch
      ? { id: ch.id, title: ch.title, problem: null }
      : { id: null, title: null, problem: 'handle introuvable (API)' };
  } catch (err) {
    return { id: null, title: null, problem: (err as Error).message };
  }
}

/** A found channel whose title shares no significant word with the expected name is ambiguous. */
export function plausible(expected: string, found: string | null): boolean {
  if (!found) return true;
  const stop = ['the', 'and', 'with', 'official', 'channel', 'podcast'];
  const words = (s: string) =>
    normalize(s)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !stop.includes(w));
  const a = words(expected);
  const b = words(found);
  if (a.length === 0 || b.length === 0) return true;
  const ca = compact(expected);
  const cb = compact(found);
  return a.some((w) => cb.includes(w)) || b.some((w) => ca.includes(w));
}

interface Problem {
  nom: string;
  handle: string | null;
  probleme: string;
  trouve: string | null;
}

function problemsMarkdown(problems: Problem[], webOnly: string[], mode: string, date: string): string {
  const lines = [
    '# Sources à vérifier',
    '',
    `Généré par \`npm run sources:resolve\` (mode ${mode}) le ${date}. Pour chaque ligne : corrige le \`handle\` dans \`config/sources.yaml\`, ou écris directement le \`channel_id\` (il commence par UC), puis relance la commande.`,
    '',
  ];
  if (problems.length) {
    lines.push('| Chaîne | Handle | Problème | Trouvé |', '|---|---|---|---|');
    for (const p of problems) {
      lines.push(
        `| ${p.nom} | ${p.handle ?? '(aucun)'} | ${p.probleme} | ${p.trouve ? sanitizeDashes(p.trouve).replace(/\|/g, '/') : ''} |`,
      );
    }
  } else {
    lines.push('Aucun handle en échec.');
  }
  if (webOnly.length) {
    lines.push(
      '',
      '## À confirmer par l’API',
      '',
      `${webOnly.length} identifiants ont été lus sur la page publique de la chaîne (\`verifie: web\`). Ils seront confirmés au prochain \`npm run sources:resolve\` lancé avec la clé \`YOUTUBE_API_KEY\`.`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Channel ids of published edition videos, by normalised channel name. */
function channelsFromEditions(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readEditions(root)) for (const v of e.videos) out.set(normalize(v.chaine), v.chaine_id);
  return out;
}

/**
 * Channel id of a source from a video already published in an edition (verified by YouTube at
 * the time): same name, or one name containing the other ("Génération Do It Yourself").
 */
export function editionChannelFor(nom: string, fromEditions: Map<string, string>): string | null {
  const n = normalize(nom);
  if (fromEditions.has(n)) return fromEditions.get(n)!;
  for (const [chaine, id] of fromEditions) {
    if (n.length >= 6 && (chaine.includes(n) || n.includes(chaine))) return id;
  }
  return null;
}

export async function resolveSources(opts: {
  root: string;
  web: boolean;
  all: boolean;
  dryRun: boolean;
  api: YouTubeApi | null;
  fetchImpl?: FetchLike;
  log?: (line: string) => void;
}): Promise<{ resolved: number; problems: Problem[] }> {
  const log = opts.log ?? console.log;
  const path = join(opts.root, 'config', 'sources.yaml');
  const doc = parseDocument(readFileSync(path, 'utf8'));
  const seq = doc.get('sources');
  if (!isSeq(seq)) throw new Error('config/sources.yaml : liste `sources` absente');
  const fromEditions = channelsFromEditions(opts.root);
  const entries = seq.items.filter((n): n is YAMLMap => isMap(n));

  const problems: Problem[] = [];
  const todo: YAMLMap[] = [];
  for (const node of entries) {
    const nom = String(node.get('nom'));
    const handle = (node.get('handle') as string | null | undefined) ?? null;
    const id = node.get('channel_id') as string | undefined;
    const verifie = node.get('verifie') as string | undefined;
    if (!handle) {
      if (id) continue;
      const found = editionChannelFor(nom, fromEditions);
      if (found) {
        node.set('channel_id', found);
        node.set('verifie', 'edition');
        log(`${nom} : ${found} (repris d'une édition)`);
      } else {
        problems.push({ nom, handle: null, probleme: 'ni handle ni channel_id', trouve: null });
      }
      continue;
    }
    const needsApiConfirmation = !opts.web && verifie === 'web';
    if (!id || opts.all || needsApiConfirmation) todo.push(node);
  }

  const results = await mapPool(todo, 4, async (node) => {
    const handle = String(node.get('handle'));
    const r = opts.web ? await resolveByWeb(handle, opts.fetchImpl) : await resolveByApi(handle, opts.api!);
    return { node, handle, r };
  });

  const usedIds = new Map<string, string>();
  for (const node of entries) {
    const id = node.get('channel_id') as string | undefined;
    if (id && !todo.includes(node)) usedIds.set(id, String(node.get('nom')));
  }
  let resolved = 0;
  for (const { node, handle, r } of results) {
    const nom = String(node.get('nom'));
    const edition = editionChannelFor(nom, fromEditions);
    const ok = r.id !== null && plausible(nom, r.title) && (!edition || edition === r.id);
    if (!ok && edition) {
      // A video of this channel is already published: its channel id is verified by YouTube.
      node.set('channel_id', edition);
      node.set('verifie', 'edition');
      usedIds.set(edition, nom);
      resolved++;
      const why = r.id ? `le handle mène à une autre chaîne (${r.id})` : (r.problem ?? 'non résolu');
      problems.push({
        nom,
        handle,
        probleme: `${why} ; identifiant repris de l'édition 0 (${edition})`,
        trouve: r.title,
      });
      log(`${nom} (${handle}) : ${edition} (repris d'une édition ; ${why})`);
      continue;
    }
    if (!r.id) {
      problems.push({ nom, handle, probleme: r.problem ?? 'non résolu', trouve: r.title });
      log(`${nom} (${handle}) : ${r.problem}`);
      continue;
    }
    if (!plausible(nom, r.title)) {
      problems.push({ nom, handle, probleme: `chaîne trouvée peu plausible (${r.id})`, trouve: r.title });
      log(`${nom} (${handle}) : ambigu, trouvé « ${r.title} »`);
      continue;
    }
    const dup = usedIds.get(r.id);
    if (dup && dup !== nom) {
      problems.push({ nom, handle, probleme: `même chaîne que ${dup} (${r.id})`, trouve: r.title });
      continue;
    }
    usedIds.set(r.id, nom);
    node.set('channel_id', r.id);
    node.set('verifie', opts.web ? 'web' : 'api');
    resolved++;
    log(`${nom} (${handle}) : ${r.id}`);
  }

  // Block style is easier to edit by hand than long flow maps.
  for (const node of entries) node.flow = false;

  const webOnly = entries.filter((n) => n.get('verifie') === 'web').map((n) => String(n.get('nom')));
  const md = problemsMarkdown(problems, webOnly, opts.web ? 'web' : 'API', isoDay(new Date()));
  if (!opts.dryRun) {
    writeFileSync(path, doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
    writeText(join(opts.root, 'docs', 'SOURCES_A_VERIFIER.md'), md);
  }
  return { resolved, problems };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const web = argv.includes('--web');
  const key = process.env.YOUTUBE_API_KEY;
  if (!web && !key) {
    console.error(
      'YOUTUBE_API_KEY est absente. Exporte-la dans ton terminal, ou lance `npm run sources:resolve -- --web` pour une première résolution sans clé (à confirmer ensuite par l’API).',
    );
    process.exitCode = 1;
    return;
  }
  const api = web ? null : new YouTubeApi(key!);
  const { resolved, problems } = await resolveSources({
    root: ROOT,
    web,
    all: argv.includes('--all'),
    dryRun: argv.includes('--dry-run'),
    api,
  });
  console.log(
    `\n${resolved} chaîne(s) résolue(s), ${problems.length} à vérifier (docs/SOURCES_A_VERIFIER.md).${api ? ` Quota consommé : ${api.quota.units} unités.` : ''}`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}

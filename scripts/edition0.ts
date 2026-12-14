// Build data/editions/2026-12-14.json (edition 0, hand-picked) with metadata refreshed from YouTube.
// With YOUTUBE_API_KEY set, uses the Data API (videos.list, 1 unit). Without it, reads each
// public watch page (no key, no quota) as an interim check; rerun with the key once it exists.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Edition, Library, Status, sanitizeDashes, type Video } from '../shared/schema.ts';
import { extractChapters, extractPodcastUrl } from '../shared/text.ts';

const ROOT = join(import.meta.dirname, '..');
const seed = JSON.parse(readFileSync(join(ROOT, 'scripts/edition0.seed.json'), 'utf8'));

interface Meta {
  title: string;
  channel: string;
  channelId: string;
  durationS: number;
  publishedAt: string;
  embeddable: boolean;
  live: boolean;
  description: string;
}

function isoDurationToSeconds(iso: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) throw new Error(`bad duration ${iso}`);
  const [, d, h, mi, s] = m.map((x) => Number(x ?? 0));
  return (d ?? 0) * 86400 + (h ?? 0) * 3600 + (mi ?? 0) * 60 + (s ?? 0);
}

async function fromApi(ids: string[], key: string): Promise<Map<string, Meta>> {
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'snippet,contentDetails,status,liveStreamingDetails');
  url.searchParams.set('id', ids.join(','));
  url.searchParams.set('key', key);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`videos.list failed: HTTP ${res.status}`);
  // biome-ignore lint/suspicious/noExplicitAny: raw YouTube API JSON, checked field by field below
  const body = (await res.json()) as { items: Array<Record<string, any>> };
  const out = new Map<string, Meta>();
  for (const it of body.items) {
    out.set(it.id, {
      title: it.snippet.title,
      channel: it.snippet.channelTitle,
      channelId: it.snippet.channelId,
      durationS: isoDurationToSeconds(it.contentDetails.duration),
      publishedAt: it.snippet.publishedAt,
      embeddable: it.status.embeddable === true,
      live: it.snippet.liveBroadcastContent !== 'none',
      description: it.snippet.description ?? '',
    });
  }
  return out;
}

async function fromWatchPage(id: string): Promise<Meta> {
  const res = await fetch(`https://www.youtube.com/watch?v=${id}&hl=en&persist_hl=1`, {
    headers: {
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    },
  });
  if (!res.ok) throw new Error(`${id}: HTTP ${res.status}`);
  const html = await res.text();
  const m = /ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*;\s*(?:var|<\/script>)/s.exec(html);
  if (!m) throw new Error(`${id}: player response not found`);
  const d = JSON.parse(m[1]!);
  const vd = d.videoDetails;
  const mf = d.microformat?.playerMicroformatRenderer ?? {};
  if (!vd || vd.videoId !== id) throw new Error(`${id}: video not found`);
  return {
    title: vd.title,
    channel: vd.author,
    channelId: vd.channelId,
    durationS: Number.parseInt(vd.lengthSeconds, 10),
    publishedAt: mf.publishDate ?? mf.uploadDate,
    embeddable: d.playabilityStatus?.playableInEmbed === true,
    live: vd.isLive === true || vd.isUpcoming === true,
    description: vd.shortDescription ?? '',
  };
}

async function main() {
  const ids: string[] = seed.videos.map((v: { id: string }) => v.id);
  const key = process.env.YOUTUBE_API_KEY;
  const metas = key ? await fromApi(ids, key) : new Map<string, Meta>();
  if (!key) {
    for (const id of ids) metas.set(id, await fromWatchPage(id));
  }

  const videos: Video[] = [];
  for (const s of seed.videos) {
    const meta = metas.get(s.id);
    if (!meta) throw new Error(`${s.id}: not returned by YouTube`);
    if (meta.live) throw new Error(`${s.id}: live or upcoming`);
    videos.push({
      id: s.id,
      url: `https://www.youtube.com/watch?v=${s.id}`,
      titre_original: sanitizeDashes(meta.title),
      titre_sobre: s.titre_sobre,
      chaine: sanitizeDashes(meta.channel),
      chaine_id: meta.channelId,
      duree_s: meta.durationS,
      publiee_le: new Date(meta.publishedAt).toISOString().slice(0, 10),
      langue: s.langue,
      pilier: s.pilier,
      categorie: s.categorie,
      envies: s.envies,
      energie: s.energie,
      intense: s.intense,
      note: s.note,
      pour_altera: s.pour_altera,
      meilleur_passage: null,
      chapitres: extractChapters(meta.description, meta.durationS).map((c) => ({
        ...c,
        titre: sanitizeDashes(c.titre),
      })),
      podcast_url: extractPodcastUrl(meta.description),
      integrable: meta.embeddable,
      source: s.source,
      // Hand-picked by Romain: no curator score exists, so every video gets the same neutral score.
      score: 8,
    });
  }

  const minutes = (p: string) =>
    Math.round(videos.filter((v) => v.pilier === p).reduce((a, v) => a + v.duree_s, 0) / 60);
  const edition = Edition.parse({
    schema: 1,
    id: seed.id,
    publiee_le: seed.publiee_le,
    prochaine_le: seed.prochaine_le,
    edito: seed.edito,
    secours: false,
    pistes: seed.pistes,
    joker: seed.joker,
    stats: {
      total_min: Math.round(videos.reduce((a, v) => a + v.duree_s, 0) / 60),
      par_pilier_min: { impact: minutes('impact'), monde: minutes('monde'), interieur: minutes('interieur') },
    },
    videos,
  });

  const json = `${JSON.stringify(edition, null, 2)}\n`;
  mkdirSync(join(ROOT, 'data/editions'), { recursive: true });
  writeFileSync(join(ROOT, `data/editions/${edition.id}.json`), json);
  writeFileSync(join(ROOT, 'data/latest.json'), json);

  const library = Library.parse({ schema: 1, maj_le: null, videos: [] });
  writeFileSync(join(ROOT, 'data/library.json'), `${JSON.stringify(library, null, 2)}\n`);

  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const status = Status.parse({
    schema: 1,
    ok: true,
    date: now,
    derniere_reussite: now,
    raison: null,
    edition: edition.id,
    mode: 'manuel',
    cout_usd: 0,
    cout_mensuel_projete_usd: 0,
    alerte_cout: false,
    quota_youtube: key ? 1 : 0,
    jetons: { entree: 0, sortie: 0 },
    etapes: { videos: videos.length },
  });
  writeFileSync(join(ROOT, 'data/status.json'), `${JSON.stringify(status, null, 2)}\n`);

  for (const v of videos) {
    const seedRow = seed.videos.find((s: { id: string }) => s.id === v.id);
    console.log(
      `${v.id}  ${Math.round(v.duree_s / 60)} min  ${v.publiee_le}  embed=${v.integrable}  chap=${v.chapitres.length}  podcast=${v.podcast_url ? 'yes' : 'no'}  ${v.chaine}${seedRow ? '' : ' (?)'}`,
    );
  }
  console.log(`source: ${key ? 'YouTube Data API' : 'watch pages (no API key)'}`);
}

await main();

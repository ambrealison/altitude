// Chapters, transcripts, discovery rotation, source resolution, Takeout import, library files.
import { describe, expect, it, vi } from 'vitest';
import { Library } from '../../shared/schema.ts';
import { discover, pickQueries, rotationOrder } from '../src/discover.ts';
import { parseCsv, parseTakeout, proposalsMarkdown } from '../src/import-subscriptions.ts';
import { mergeLibrary, parseChecked, proposalMarkdown } from '../src/library.ts';
import { editionChannelFor, parseChannelPage, plausible } from '../src/resolve-sources.ts';
import {
  addChaptersAndPodcasts,
  addTranscripts,
  captionTracks,
  chaptersOf,
  parseJson3,
  pickTrack,
  windowsOf,
} from '../src/transcripts.ts';
import { candidate, cfg, chan, libraryVideo, vid } from './helpers.ts';

const EM = String.fromCharCode(0x2014);

describe('chapters, podcast links and transcripts', () => {
  it('extracts chapters (dashes sanitised) and podcast links from descriptions', () => {
    const description = [
      'Episode notes.',
      `0:00 Intro`,
      `12:30 ${EM} Data and private labels`,
      '1:02:03 Questions',
      'Listen: https://podcasts.apple.com/fr/podcast/x/id123?i=456&uo=4',
    ].join('\n');
    expect(chaptersOf(description, 4000)).toEqual([
      { debut_s: 0, titre: 'Intro' },
      { debut_s: 750, titre: 'Data and private labels' },
      { debut_s: 3723, titre: 'Questions' },
    ]);
    const c = candidate({ id: vid(1), description, durationS: 4000 });
    expect(addChaptersAndPodcasts([c])).toEqual({ chapters: 1, podcasts: 1 });
    expect(c.podcastUrl).toBe('https://podcasts.apple.com/fr/podcast/x/id123?i=456');
  });

  it('reads caption tracks and json3 transcripts, and compresses them into windows', () => {
    const html =
      '..."captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=x","languageCode":"en","kind":"asr"},{"baseUrl":"https://www.youtube.com/api/timedtext?v=y","languageCode":"fr"}],"audioTracks"...';
    const tracks = captionTracks(html);
    expect(tracks).toHaveLength(2);
    expect(pickTrack(tracks, 'fr')?.languageCode).toBe('fr');
    expect(pickTrack(tracks, 'en')?.kind).toBe('asr');
    const segs = parseJson3({
      events: [
        { tStartMs: 0, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] },
        { tStartMs: 65_000, segs: [{ utf8: `the ${EM} point` }] },
        { tStartMs: 70_000 },
      ],
    });
    expect(segs).toEqual([
      { debut_s: 0, texte: 'Hello world' },
      { debut_s: 65, texte: `the ${EM} point` },
    ]);
    const windows = windowsOf(segs, 120, 4);
    expect(windows.map((w) => w.debut_s)).toEqual([0, 65]);
    expect(windows[1]!.texte).toBe('the, point');
  });

  it('never blocks the run: failures and timeouts give no transcript', async () => {
    const c = candidate({ id: vid(1) });
    const r = await addTranscripts([c], {
      fetchImpl: async () => {
        throw new Error('blocked');
      },
    });
    expect(r).toEqual({ tried: 1, obtained: 0 });
    expect(c.transcript).toBeNull();
    const withChapters = candidate({ id: vid(2), chapters: [{ debut_s: 0, titre: 'a' }] });
    expect((await addTranscripts([withChapters], { fetchImpl: async () => new Response('') })).tried).toBe(0);
  });
});

describe('discovery rotation', () => {
  it('interleaves categories and rotates a cursor across runs under the cap', () => {
    const order = rotationOrder(cfg().queries);
    const total = Object.values(cfg().queries).reduce((a, l) => a + l.length, 0);
    expect(order).toHaveLength(total);
    const cats = Object.keys(cfg().queries);
    expect(order.slice(0, cats.length).map((q) => q.categorie)).toEqual(cats);
    const run1 = pickQueries(order, 0, 20);
    const run2 = pickQueries(order, run1.next, 20);
    expect(run1.picked).toHaveLength(20);
    expect(new Set(run1.picked.map((q) => q.categorie)).size).toBe(cats.length);
    expect(run2.picked[0]).toEqual(order[20]);
    const covered = new Set([...run1.picked, ...run2.picked].map((q) => q.q));
    expect(covered.size).toBe(Math.min(total, 40));
    expect(pickQueries(order, 9999, 0).picked).toEqual([]);
  });

  it('keeps the level of known channels and drops excluded or unclassified ones', async () => {
    const hits = [
      { id: vid('a'), channelId: chan('known'), channelTitle: 'K', publishedAt: '' },
      { id: vid('b'), channelId: chan('excl'), channelTitle: 'E', publishedAt: '' },
      { id: vid('c'), channelId: chan('new'), channelTitle: 'N', publishedAt: '' },
      { id: vid('d'), channelId: chan('todo'), channelTitle: 'T', publishedAt: '' },
    ];
    const levels: Record<string, 'confiance' | 'exclue' | 'a_classer'> = {
      [chan('known')]: 'confiance',
      [chan('excl')]: 'exclue',
      [chan('todo')]: 'a_classer',
    };
    const r = await discover([{ categorie: 'ia', q: 'AI governance', langue: 'en' }], {
      search: async () => hits,
      channelLevel: (id) => levels[id] ?? null,
    });
    expect(r.leads.map((l) => [l.id, l.origin])).toEqual([
      [vid('a'), 'confiance'],
      [vid('c'), 'decouverte'],
    ]);
  });
});

describe('source resolution', () => {
  it('reads the channel id from the canonical link of a channel page', () => {
    const html = `<html><meta property="og:title" content="Sam Harris &amp; friends"><link rel="canonical" href="https://www.youtube.com/channel/${chan('sam')}"></html>`;
    expect(parseChannelPage(html)).toEqual({ id: chan('sam'), title: 'Sam Harris & friends' });
    expect(parseChannelPage('<html></html>').id).toBeNull();
  });

  it('flags implausible channels', () => {
    expect(plausible('The Shift Project', 'TheSHIFTproject')).toBe(true);
    expect(plausible('Planet A (DW)', 'DW Planet A')).toBe(true);
    expect(plausible('Jhourney', 'Jony Jon')).toBe(false);
    expect(plausible('Génération Do It Yourself', 'gdiy')).toBe(false);
  });

  it('reuses a channel id from a published edition by name', () => {
    const m = new Map([
      ['matthieu stefani - generation do it yourself', chan('gdiy')],
      ['benjamen duffy', chan('bd')],
    ]);
    expect(editionChannelFor('Génération Do It Yourself', m)).toBe(chan('gdiy'));
    expect(editionChannelFor('Benjamen Duffy', m)).toBe(chan('bd'));
    expect(editionChannelFor('Lex Fridman', m)).toBeNull();
  });
});

describe('subscriptions import', () => {
  it('parses Takeout CSV in English or French, with quotes', () => {
    const en = `Channel Id,Channel Url,Channel Title\r\n${chan('a')},http://www.youtube.com/channel/${chan('a')},"Title, with comma"\r\n${chan('b')},,"Say ""hi"""\r\n`;
    expect(parseCsv(en)[1]).toEqual([
      chan('a'),
      `http://www.youtube.com/channel/${chan('a')}`,
      'Title, with comma',
    ]);
    expect(parseTakeout(en)).toEqual([
      { id: chan('a'), url: `http://www.youtube.com/channel/${chan('a')}`, title: 'Title, with comma' },
      { id: chan('b'), url: `https://www.youtube.com/channel/${chan('b')}`, title: 'Say "hi"' },
    ]);
    const fr = `ID des chaînes,URL des chaînes,Titres des chaînes\n${chan('c')},https://x,Blitzstream ${EM} Live\n`;
    expect(parseTakeout(fr)).toEqual([{ id: chan('c'), url: 'https://x', title: 'Blitzstream, Live' }]);
  });

  it('writes a proposal file without dashes', () => {
    const md = proposalsMarkdown(
      [{ id: chan('c'), url: 'https://x', title: 'Blitzstream, Live' }],
      new Map(),
      new Set([chan('c')]),
      '2026-12-14',
    );
    expect(md).toContain('`exclue`');
    expect(md).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013)}${EM}]`));
  });
});

describe('library proposals', () => {
  it('round-trips checked candidates with Romain’s edits, and only those', () => {
    const a = libraryVideo({ id: vid('la'), titre_original: 'Talk >-- a', pourquoi: 'Une référence.' });
    const b = libraryVideo({ id: vid('lb'), pilier: 'interieur', categorie: 'meditation', pourquoi: '' });
    const c = libraryVideo({ id: vid('lc'), pilier: 'monde', categorie: 'ia', pourquoi: 'Classique.' });
    let md = proposalMarkdown(
      [
        { video: a, theme: 'q1' },
        { video: b, theme: 'q2' },
        { video: c, theme: 'q3' },
      ],
      '2026-12-14',
      false,
    );
    md = md
      .replace(`- [ ] [${a.titre_original.replace(/[[\]]/g, '')}]`, `- [x] [${a.titre_original}]`)
      .replace('  - Titre sobre : Titre sobre', '  - Titre sobre : Mon titre corrigé')
      .replace(/- \[ \] (\[Titre original\]\(https:\/\/www\.youtube\.com\/watch\?v=tlb)/, '- [x] $1');
    const { videos, problems } = parseChecked(md);
    expect(videos.map((v) => v.id)).toEqual([vid('la')]);
    expect(videos[0]!.titre_sobre).toBe('Mon titre corrigé');
    expect(problems).toEqual([`${vid('lb')} : ligne « Pourquoi » vide`]);

    const merged = mergeLibrary({ schema: 1, maj_le: null, videos: [] }, videos, '2026-12-14');
    expect(merged.added).toBe(1);
    expect(Library.safeParse(merged.library).success).toBe(true);
    expect(mergeLibrary(merged.library, videos, '2026-12-15').library.maj_le).toBe('2026-12-14');
    vi.restoreAllMocks();
  });
});

import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Carnet, type FeedbackEvent } from '../../shared/schema.ts';
import {
  applyTrust,
  buildCarnet,
  carnetMarkdown,
  EMPTY_OVERRIDES,
  goutsLines,
  mergeGouts,
  monthDigest,
  runFeedback,
  seenIds,
  synthesisMarkdown,
  type VideoInfo,
} from '../src/feedback.ts';
import { Journal } from '../src/util.ts';
import { cfg, chan, vid } from './helpers.ts';

type Ev = ReturnType<typeof FeedbackEvent.parse>;
let n = 0;
function ev(over: Record<string, unknown> & { type: Ev['type'] }): Ev {
  n++;
  return {
    v: 1,
    id: `evt${String(n).padStart(4, '0')}`,
    ts: '2026-12-10T10:00:00Z',
    video_id: vid(n),
    chaine_id: chan('a'),
    pilier: 'interieur',
    categorie: 'metamoderne',
    titre_sobre: 'Le métamodernisme en 20 minutes',
    ...over,
  } as Ev;
}

const info = new Map<string, VideoInfo>();
const now = new Date('2026-12-14T05:00:00Z');

describe('channel trust', () => {
  it('raises trust on a pepite and lowers it strongly on a bullshit', () => {
    const up = ev({ type: 'verdict', verdict: 'pepite', raisons: [], chaine_id: chan('p') });
    const down = ev({ type: 'verdict', verdict: 'bullshit', raisons: [], chaine_id: chan('b') });
    const { overrides } = applyTrust(EMPTY_OVERRIDES, [up, down], [up, down], now);
    expect(overrides.chaines[chan('p')]!.confiance).toBe(1);
    expect(overrides.chaines[chan('b')]!.confiance).toBe(-2);
    expect(overrides.chaines[chan('b')]!.niveau).toBeUndefined();
  });

  it('excludes a channel after two bullshit verdicts within 30 days', () => {
    const a = ev({ type: 'verdict', verdict: 'bullshit', raisons: [], ts: '2026-11-20T10:00:00Z' });
    const b = ev({ type: 'verdict', verdict: 'bullshit', raisons: [], ts: '2026-12-12T10:00:00Z' });
    const r = applyTrust(EMPTY_OVERRIDES, [a, b], [b], now);
    expect(r.excluded).toEqual([chan('a')]);
    expect(r.overrides.chaines[chan('a')]).toMatchObject({
      niveau: 'exclue',
      raison: 'deux verdicts Bullshit en 30 jours',
      depuis: '2026-12-14',
    });
  });

  it('does not exclude when the two verdicts are more than 30 days apart, or on the same video', () => {
    const a = ev({ type: 'verdict', verdict: 'bullshit', raisons: [], ts: '2026-10-01T10:00:00Z' });
    const b = ev({ type: 'verdict', verdict: 'bullshit', raisons: [], ts: '2026-12-12T10:00:00Z' });
    expect(applyTrust(EMPTY_OVERRIDES, [a, b], [b], now).excluded).toEqual([]);
    const c = ev({ type: 'verdict', verdict: 'bullshit', raisons: [], ts: '2026-12-12T10:00:00Z' });
    const d = { ...c, id: 'evtdup000', ts: '2026-12-13T10:00:00Z' };
    expect(applyTrust(EMPTY_OVERRIDES, [c, d], [d], now).excluded).toEqual([]);
  });

  it('never brings back a video that was seen, dismissed, rated or noted', () => {
    const events = [
      ev({ type: 'vu' }),
      ev({ type: 'ecarte', raison: null }),
      ev({ type: 'verdict', verdict: 'bien', raisons: [] }),
      ev({ type: 'note', texte: 'x', altera: false }),
    ];
    expect([...seenIds(events)]).toEqual(events.map((e) => e.video_id));
  });
});

describe('gouts.md', () => {
  it('turns explicit reasons into one short line each, deterministically', () => {
    const e = ev({ type: 'verdict', verdict: 'bof', raisons: ['trop basique', 'trop_long'] });
    const lines = goutsLines([e], info, cfg());
    expect(lines).toEqual([
      '- Bof pour « Le métamodernisme en 20 minutes » (Métamodernisme) : trop basique, viser plus exigeant.',
      "- Bof pour « Le métamodernisme en 20 minutes » (Métamodernisme) : trop long pour ce qu'il apporte.",
    ]);
    expect(goutsLines([e], info, cfg())).toEqual(lines);
  });

  it('records a dismissal reason, a pepite and a bullshit without reason, and channel exclusions', () => {
    const lines = goutsLines(
      [
        ev({ type: 'ecarte', raison: 'Déjà vu' }),
        ev({ type: 'verdict', verdict: 'pepite', raisons: [], titre_sobre: 'Lewis Bollard sur les poules' }),
        ev({ type: 'verdict', verdict: 'bullshit', raisons: [] }),
        ev({ type: 'verdict', verdict: 'bien', raisons: [] }),
      ],
      info,
      cfg(),
      [{ id: chan('a'), nom: 'Chaîne A' }],
    );
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('déjà vu, éviter les redites');
    expect(lines[1]).toContain('Pépite');
    expect(lines[2]).toContain('ne plus proposer');
    expect(lines[3]).toBe('- La chaîne Chaîne A est exclue (deux verdicts Bullshit en 30 jours).');
  });

  it('appends lines under the learned section without duplicates', () => {
    const base = '# Goûts appris\n\n- Préfère les formats longs.\n';
    const first = mergeGouts(base, ['- Une règle.', '- Une règle.', '- Préfère les formats longs.']);
    expect(first.added).toBe(1);
    expect(first.text).toContain('## Appris des retours\n\n- Une règle.\n');
    const second = mergeGouts(first.text, ['- UNE  règle.', '- Une autre.']);
    expect(second.added).toBe(1);
    expect(second.text.match(/## Appris des retours/g)).toHaveLength(1);
    expect(second.text.trimEnd().endsWith('- Une autre.')).toBe(true);
  });
});

describe('notebook and synthesis', () => {
  it('builds carnet.json (valid against the schema) and monthly markdown', () => {
    const v = vid('carnet');
    const events = [
      ev({ type: 'verdict', verdict: 'pepite', raisons: ['dense'], video_id: v, ts: '2026-11-28T09:00:00Z' }),
      ev({
        type: 'note',
        texte: 'Une idée sur les données.',
        altera: true,
        video_id: v,
        ts: '2026-11-28T09:01:00Z',
      }),
      ev({ type: 'vu', video_id: vid('seen') }),
    ];
    const carnet = buildCarnet(events, info, now);
    expect(Carnet.safeParse(carnet).success).toBe(true);
    expect(carnet.entrees).toHaveLength(1);
    expect(carnet.entrees[0]).toMatchObject({
      verdict: 'pepite',
      note: 'Une idée sur les données.',
      altera: true,
    });
    const md = carnetMarkdown(carnet).get('2026-11')!;
    expect(md).toContain('# Carnet, novembre 2026');
    expect(md).toContain('- Idée pour Altera : oui');
    expect(md).toContain(`https://www.youtube.com/watch?v=${v}`);

    const digest = monthDigest(
      [...events, ev({ type: 'progression', position_s: 900, regarde_s: 1800, ts: '2026-11-29T10:00:00Z' })],
      carnet,
      '2026-11',
      info,
    );
    expect(digest.minutesByPilier.interieur).toBe(30);
    const synthese = synthesisMarkdown(digest, {
      appris: ['Un point.'],
      idees_altera: [],
      angle_mort: `Peu ${String.fromCharCode(0x2014)} de monde.`,
      suggestions: ['a', 'b', 'c'],
    });
    expect(synthese).toContain('# Synthèse de novembre 2026');
    expect(synthese).not.toMatch(new RegExp(String.fromCharCode(0x2014)));
  });

  it('runs over a copy of the data repo, writing only what changed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'altitude-fb-'));
    cpSync(join(import.meta.dirname, 'fixtures', 'data-repo'), dir, { recursive: true });
    mkdirSync(join(dir, 'feedback', 'events'), { recursive: true });
    const events = [
      ev({ type: 'verdict', verdict: 'bullshit', raisons: ['putaclic'], ts: '2026-12-01T10:00:00Z' }),
      ev({ type: 'verdict', verdict: 'bullshit', raisons: [], ts: '2026-12-11T10:00:00Z' }),
      { not: 'an event' },
    ];
    events.forEach((e, i) => {
      writeFileSync(join(dir, 'feedback', 'events', `2026-12-1${i}T10-00-00Z-x${i}.json`), JSON.stringify(e));
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const journal = new Journal();
    const r = runFeedback(dir, cfg(), info, now, journal, { write: true, channelName: () => 'Chaîne A' });
    expect(r.events).toHaveLength(2);
    expect(r.excluded).toEqual([chan('a')]);
    expect(JSON.parse(readFileSync(join(dir, 'overrides.json'), 'utf8')).chaines[chan('a')].niveau).toBe(
      'exclue',
    );
    const gouts = readFileSync(join(dir, 'gouts.md'), 'utf8');
    expect(gouts).toContain('putaclic');
    expect(gouts).toContain('- La chaîne Chaîne A est exclue');
    expect(readFileSync(join(dir, 'journal.md'), 'utf8')).toContain('passée en exclue');
    expect(r.etat.dernier_evenement_ts).toBe('2026-12-11T10:00:00Z');
    // The public job log only carries counts, never titles or notes.
    expect(journal.lines.join('\n')).not.toContain('métamodernisme');

    // Second pass with the advanced state: nothing new is added.
    writeFileSync(join(dir, 'etat.json'), JSON.stringify(r.etat));
    const again = runFeedback(dir, cfg(), info, now, new Journal(), {
      write: true,
      channelName: () => 'Chaîne A',
    });
    expect(again.fresh).toHaveLength(0);
    expect(again.goutsAdded).toBe(0);
    expect(readFileSync(join(dir, 'gouts.md'), 'utf8')).toBe(gouts);
  });
});

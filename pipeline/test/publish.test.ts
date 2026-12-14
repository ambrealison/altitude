import { describe, expect, it } from 'vitest';
import { Edition } from '../../shared/schema.ts';
import { buildEdition, recentlyProposed, shouldPublish } from '../src/publish.ts';
import { vid, video } from './helpers.ts';

describe('70-hour rule', () => {
  const at = (iso: string) => new Date(iso);

  it('does nothing when the last edition is less than 70 hours old', () => {
    const r = shouldPublish({
      latestPublishedAt: '2026-12-14T05:17:00Z',
      now: at('2026-12-17T03:16:00Z'),
      seuilHeures: 70,
      force: false,
    });
    expect(r.run).toBe(false);
    expect(r.hours).toBeCloseTo(69.98, 1);
  });

  it('publishes from 70 hours on (the daily cron lands 72 hours later)', () => {
    const base = { latestPublishedAt: '2026-12-14T05:17:00Z', seuilHeures: 70, force: false };
    expect(shouldPublish({ ...base, now: at('2026-12-17T03:17:00Z') }).run).toBe(true);
    expect(shouldPublish({ ...base, now: at('2026-12-17T04:17:00Z') }).run).toBe(true);
  });

  it('ignores the rule with --force and publishes when there is no edition yet', () => {
    expect(
      shouldPublish({
        latestPublishedAt: '2026-12-14T05:17:00Z',
        now: at('2026-12-14T06:00:00Z'),
        seuilHeures: 70,
        force: true,
      }).run,
    ).toBe(true);
    expect(
      shouldPublish({
        latestPublishedAt: null,
        now: at('2026-12-14T06:00:00Z'),
        seuilHeures: 70,
        force: false,
      }).run,
    ).toBe(true);
  });
});

describe('editions', () => {
  it('builds a valid edition with the next date 72 hours later and stats in minutes', () => {
    const e = buildEdition({
      now: new Date('2026-12-17T04:17:30.123Z'),
      heuresEntreEditions: 72,
      edito: 'Un édito.',
      secours: false,
      pistes: [vid(1)],
      joker: null,
      videos: [
        video({ id: vid(1), duree_s: 3000 }),
        video({ id: vid(2), pilier: 'monde', categorie: 'ia', duree_s: 1500 }),
      ],
    });
    expect(Edition.safeParse(e).success).toBe(true);
    expect(e.id).toBe('2026-12-17');
    expect(e.publiee_le).toBe('2026-12-17T04:17:30Z');
    expect(e.prochaine_le).toBe('2026-12-20T04:17:30Z');
    expect(e.stats).toEqual({ total_min: 75, par_pilier_min: { impact: 50, monde: 25, interieur: 0 } });
  });

  it('collects ids proposed in the last N editions only', () => {
    const mk = (id: string, ids: string[]) =>
      ({ id, videos: ids.map((v) => video({ id: v })) }) as unknown as Edition;
    const editions = [
      mk('2026-12-20', [vid('a')]),
      mk('2026-12-17', [vid('b')]),
      mk('2026-12-14', [vid('c')]),
      mk('2026-12-11', [vid('d')]),
    ];
    expect([...recentlyProposed(editions, 3)].sort()).toEqual([vid('a'), vid('b'), vid('c')].sort());
  });
});

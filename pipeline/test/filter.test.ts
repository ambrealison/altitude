import { describe, expect, it } from 'vitest';
import type { SourceLevel } from '../src/config.ts';
import {
  type FilterContext,
  hardFilter,
  isExcludedChannelName,
  REJECT,
  rejectReason,
} from '../src/filter.ts';
import { candidate, cfg, chan, vid } from './helpers.ts';

function ctx(over: Partial<FilterContext> = {}): FilterContext {
  return {
    filters: cfg().filters,
    channelLevels: new Map<string, SourceLevel>(),
    recentlyProposed: new Set(),
    seen: new Set(),
    ...over,
  };
}

describe('hard filter', () => {
  it('keeps a long, public, serious video', () => {
    expect(rejectReason(candidate({ id: vid(1) }), ctx())).toBeNull();
  });

  it('applies the duration threshold (20 minutes by default, configurable)', () => {
    expect(rejectReason(candidate({ id: vid(1), durationS: 19 * 60 + 59 }), ctx())).toBe(REJECT.duration);
    expect(rejectReason(candidate({ id: vid(1), durationS: 20 * 60 }), ctx())).toBeNull();
    expect(rejectReason(candidate({ id: vid(1), durationS: 25 * 60 }), ctx({ minMinutes: 30 }))).toBe(
      REJECT.duration,
    );
  });

  it('rejects Shorts from the feed marker or the #shorts tag', () => {
    expect(rejectReason(candidate({ id: vid(1), short: true }), ctx())).toBe(REJECT.short);
    expect(rejectReason(candidate({ id: vid(1), title: 'Une idée #Shorts' }), ctx())).toBe(REJECT.short);
    expect(rejectReason(candidate({ id: vid(1), description: 'Plus de #shorts ici' }), ctx())).toBe(
      REJECT.short,
    );
  });

  it('rejects live and upcoming videos (premieres included)', () => {
    expect(rejectReason(candidate({ id: vid(1), liveOrUpcoming: true }), ctx())).toBe(REJECT.live);
  });

  it('rejects YouTube categories Music (10), Sports (17), Gaming (20) but not Entertainment (24)', () => {
    for (const cat of [10, 17, 20]) {
      expect(rejectReason(candidate({ id: vid(1), categoryId: cat }), ctx())).toBe(REJECT.ytCategory);
    }
    expect(rejectReason(candidate({ id: vid(1), categoryId: 24 }), ctx())).toBeNull();
  });

  it('matches exclusion keywords whatever the case and the accents, on word boundaries', () => {
    const r = (title: string) => rejectReason(candidate({ id: vid(1), title }), ctx());
    expect(r('Les ECHECS expliqués')).toBe(REJECT.keyword);
    expect(r('les échecs, une passion')).toBe(REJECT.keyword);
    expect(r('Best Of the year')).toBe(REJECT.keyword);
    expect(r('Bande-Annonce officielle')).toBe(REJECT.keyword);
    expect(r("La loi de l'attraction")).toBe(REJECT.keyword);
    expect(r('My Tier List of philosophers')).toBe(REJECT.keyword);
    // Word boundaries: "react" must not match "reactor", "manifest" must not match "manifesto".
    expect(r('Inside a nuclear reactor')).toBeNull();
    expect(r('The manifesto of moral ambition')).toBeNull();
  });

  it('excludes every Blitzstream variant by name or handle', () => {
    const patterns = cfg().filters.chaines_exclues_motifs;
    for (const name of [
      'Blitzstream',
      'Blitzstream LIVE',
      'Blitzstream Facile',
      'BlitzStream Replays',
      'Blitz Stream',
    ]) {
      expect(isExcludedChannelName(name, patterns)).toBe(true);
    }
    expect(rejectReason(candidate({ id: vid(1), channelTitle: 'Blitzstream Facile' }), ctx())).toBe(
      REJECT.channel,
    );
    const c = candidate({ id: vid(1), channelTitle: 'Some channel', channelId: chan('b') });
    expect(rejectReason(c, ctx({ channelHandles: new Map([[chan('b'), '@blitzstreamlive']]) }))).toBe(
      REJECT.channel,
    );
    expect(isExcludedChannelName('Lex Fridman', patterns)).toBe(false);
  });

  it('excludes channels set to exclue in sources.yaml or by feedback overrides, and unclassified ones', () => {
    const levels = new Map<string, SourceLevel>([
      [chan('x'), 'exclue'],
      [chan('y'), 'a_classer'],
    ]);
    expect(
      rejectReason(candidate({ id: vid(1), channelId: chan('x') }), ctx({ channelLevels: levels })),
    ).toBe(REJECT.channel);
    expect(
      rejectReason(candidate({ id: vid(1), channelId: chan('y') }), ctx({ channelLevels: levels })),
    ).toBe(REJECT.unclassified);
  });

  it('rejects clips of full episodes (Lex Clips, extraits)', () => {
    expect(rejectReason(candidate({ id: vid(1), channelTitle: 'Lex Clips' }), ctx())).toBe(REJECT.clip);
    expect(rejectReason(candidate({ id: vid(1), title: 'Extrait : la question des données' }), ctx())).toBe(
      REJECT.clip,
    );
    expect(
      rejectReason(candidate({ id: vid(1), title: 'The total solar eclipse explained' }), ctx()),
    ).toBeNull();
  });

  it('rejects videos proposed in recent editions and videos already seen, dismissed or rated', () => {
    const id = vid('seen');
    expect(rejectReason(candidate({ id }), ctx({ recentlyProposed: new Set([id]) }))).toBe(REJECT.proposed);
    expect(rejectReason(candidate({ id }), ctx({ seen: new Set([id]) }))).toBe(REJECT.seen);
  });

  it('rejects other audio languages and non-public videos', () => {
    expect(rejectReason(candidate({ id: vid(1), audioLanguage: 'de' }), ctx())).toBe(REJECT.language);
    expect(rejectReason(candidate({ id: vid(1), audioLanguage: null }), ctx())).toBeNull();
    expect(rejectReason(candidate({ id: vid(1), privacyStatus: 'unlisted' }), ctx())).toBe(REJECT.nonPublic);
  });

  it('counts rejections by reason', () => {
    const r = hardFilter(
      [
        candidate({ id: vid(1) }),
        candidate({ id: vid(2), durationS: 60 }),
        candidate({ id: vid(3), categoryId: 10 }),
        candidate({ id: vid(4), durationS: 120 }),
      ],
      ctx(),
    );
    expect(r.kept.map((c) => c.id)).toEqual([vid(1)]);
    expect(r.byReason).toEqual({ [REJECT.duration]: 2, [REJECT.ytCategory]: 1 });
  });
});

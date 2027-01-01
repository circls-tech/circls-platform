import { afterEach, describe, expect, it, vi } from 'vitest';
import { HELP_ARTICLES } from './help/articles';
import { RELEASES, readSeen, unseenReleases, writeSeen, type WhatsNewRelease } from './whats_new';

const release = (date: string): WhatsNewRelease => ({ date, items: [] });
const three = [release('2027-03-01'), release('2027-02-01'), release('2027-01-01')];
const dates = (rs: WhatsNewRelease[]) => rs.map((r) => r.date);

describe('unseenReleases', () => {
  it('is everything for someone who has closed none, then only what came since', () => {
    expect(dates(unseenReleases(null, undefined, three))).toEqual(['2027-03-01', '2027-02-01', '2027-01-01']);
    expect(dates(unseenReleases('2027-01-01', undefined, three))).toEqual(['2027-03-01', '2027-02-01']);
    expect(unseenReleases('2027-03-01', undefined, three)).toEqual([]);
  });

  it('leaves out releases from before someone joined, or the day they did', () => {
    expect(dates(unseenReleases(null, 'Mon, 01 Feb 2027 10:00:00 GMT', three))).toEqual(['2027-03-01']);
    expect(dates(unseenReleases(null, 'not a date', three))).toHaveLength(3);
  });

  it('is nothing when what was seen can’t be remembered', () => {
    expect(unseenReleases(undefined, undefined, three)).toEqual([]);
  });
});

describe('what was seen', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is kept per person', () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    });
    writeSeen('a', '2027-01-01');
    expect(readSeen('a')).toBe('2027-01-01');
    expect(readSeen('b')).toBeNull();
  });

  it('is unknown, not an error, when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => writeSeen('a', '2027-01-01')).not.toThrow();
    expect(readSeen('a')).toBeUndefined();
  });
});

describe('RELEASES', () => {
  it('runs newest first, with a real date each and no two the same', () => {
    const all = dates(RELEASES);
    expect(all).toEqual([...new Set(all)].sort().reverse());
    for (const d of all) expect(new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10)).toBe(d);
  });

  it('links only to help articles that exist', () => {
    const slugs = new Set(HELP_ARTICLES.map((a) => a.slug));
    for (const r of RELEASES) for (const i of r.items) expect(slugs.has(i.helpSlug), i.helpSlug).toBe(true);
  });
});

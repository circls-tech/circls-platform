import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardUnavailable, createImageCache, type CardImage } from './image_cache';

const image = (complete = true): CardImage => ({ bytes: new Uint8Array([1]), contentType: 'image/jpeg', complete });
const none = async () => undefined;
const cache = (over = {}) => createImageCache({ max: 5, incompleteMs: 1000, maxPending: 20, drawMs: 1000, ...over });
const tick = () => new Promise((r) => setTimeout(r, 5));

afterEach(() => vi.useRealTimers());

describe('createImageCache', () => {
  it('draws a card once, for requests at the same time and later ones', async () => {
    const get = cache();
    const draw = vi.fn(async () => (await tick(), image()));
    await Promise.all([get('a', none, draw), get('a', none, draw), get('a', none, draw)]);
    await get('a', none, draw);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('draws different cards one at a time', async () => {
    const get = cache();
    let running = 0;
    let most = 0;
    const draw = async () => {
      most = Math.max(most, ++running);
      await tick();
      running--;
      return image();
    };
    await Promise.all(['a', 'b', 'c'].map((k) => get(k, none, draw)));
    expect(most).toBe(1);
  });

  it('carries on after a card fails, and tries that card again', async () => {
    const get = cache();
    const failed = get('a', none, () => Promise.reject(new Error('no')));
    const other = get('b', none, async () => image());
    await expect(failed).rejects.toThrow('no');
    await expect(other).resolves.toBeTruthy();
    await expect(get('a', none, async () => image())).resolves.toBeTruthy();
  });

  it('drops the least recently used card when full', async () => {
    const get = cache({ max: 2 });
    const draw = vi.fn(async () => image());
    await get('a', none, draw);
    await get('b', none, draw);
    await get('a', none, draw);
    await get('c', none, draw); // pushes out b
    await get('a', none, draw);
    expect(draw).toHaveBeenCalledTimes(3);
    await get('b', none, draw);
    expect(draw).toHaveBeenCalledTimes(4);
  });

  it('keeps an incomplete card only briefly', async () => {
    vi.useFakeTimers();
    const get = cache();
    const draw = vi.fn(async () => image(false));
    await get('a', none, draw);
    await get('a', none, draw);
    expect(draw).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1001);
    await get('a', none, draw);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('loads different cards at the same time', async () => {
    const get = cache();
    let loading = 0;
    let most = 0;
    const load = async () => {
      most = Math.max(most, ++loading);
      await tick();
      loading--;
    };
    await Promise.all(['a', 'b', 'c'].map((k) => get(k, load, async () => image())));
    expect(most).toBe(3);
  });

  it('gives up on a drawing that never ends, and draws the next card', async () => {
    const get = cache({ drawMs: 20 });
    const stuck = get('a', none, () => new Promise<CardImage>(() => {}));
    const other = get('b', none, async () => image());
    await expect(stuck).rejects.toThrow(CardUnavailable);
    await expect(other).resolves.toBeTruthy();
  });

  it('refuses new cards when too many are waiting, then takes them again', async () => {
    const get = cache({ maxPending: 2 });
    const draw = async () => (await tick(), image());
    const waiting = [get('a', none, draw), get('b', none, draw)];
    await expect(get('c', none, draw)).rejects.toThrow(CardUnavailable);
    await expect(get('a', none, draw)).resolves.toBeTruthy(); // already under way
    await Promise.all(waiting);
    await expect(get('c', none, draw)).resolves.toBeTruthy();
  });
});

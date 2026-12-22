import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImageCache, type CardImage } from './image_cache';

const image = (complete = true): CardImage => ({ bytes: new Uint8Array([1]), contentType: 'image/jpeg', complete });
const tick = () => new Promise((r) => setTimeout(r, 5));

afterEach(() => vi.useRealTimers());

describe('createImageCache', () => {
  it('draws a card once, for requests at the same time and later ones', async () => {
    const get = createImageCache({ max: 5, incompleteMs: 1000 });
    const draw = vi.fn(async () => (await tick(), image()));
    await Promise.all([get('a', draw), get('a', draw), get('a', draw)]);
    await get('a', draw);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('draws different cards one at a time', async () => {
    const get = createImageCache({ max: 5, incompleteMs: 1000 });
    let running = 0;
    let most = 0;
    const draw = async () => {
      most = Math.max(most, ++running);
      await tick();
      running--;
      return image();
    };
    await Promise.all(['a', 'b', 'c'].map((k) => get(k, draw)));
    expect(most).toBe(1);
  });

  it('carries on after a card fails, and tries that card again', async () => {
    const get = createImageCache({ max: 5, incompleteMs: 1000 });
    const failed = get('a', () => Promise.reject(new Error('no')));
    const other = get('b', async () => image());
    await expect(failed).rejects.toThrow('no');
    await expect(other).resolves.toBeTruthy();
    await expect(get('a', async () => image())).resolves.toBeTruthy();
  });

  it('drops the least recently used card when full', async () => {
    const get = createImageCache({ max: 2, incompleteMs: 1000 });
    const draw = vi.fn(async () => image());
    await get('a', draw);
    await get('b', draw);
    await get('a', draw);
    await get('c', draw); // pushes out b
    await get('a', draw);
    expect(draw).toHaveBeenCalledTimes(3);
    await get('b', draw);
    expect(draw).toHaveBeenCalledTimes(4);
  });

  it('keeps an incomplete card only briefly', async () => {
    vi.useFakeTimers();
    const get = createImageCache({ max: 5, incompleteMs: 1000 });
    const draw = vi.fn(async () => image(false));
    await get('a', draw);
    await get('a', draw);
    expect(draw).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1001);
    await get('a', draw);
    expect(draw).toHaveBeenCalledTimes(2);
  });
});

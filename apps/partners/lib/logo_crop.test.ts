import { describe, expect, it } from 'vitest';
import { clampFraming, initialFraming, placeLogo, visibleBounds, MAX_ZOOM } from './logo_crop';

describe('framing a logo', () => {
  it('opens on the whole logo, whatever its shape', () => {
    for (const [w, h] of [[5079, 4088], [300, 1200], [800, 800]] as const) {
      const r = placeLogo(initialFraming(w, h, false), w, h, 512);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(512);
      expect(r.y + r.h).toBeLessThanOrEqual(512);
      // Centred, and its shape kept.
      expect(r.x + r.w / 2).toBeCloseTo(256);
      expect(r.y + r.h / 2).toBeCloseTo(256);
      expect(r.w / r.h).toBeCloseTo(w / h);
    }
  });

  it('keeps a see-through logo’s corners inside the round crop', () => {
    const r = placeLogo(initialFraming(5079, 4088, true), 5079, 4088, 512);
    expect(Math.hypot(r.w / 2, r.h / 2)).toBeLessThanOrEqual(256.001);
  });

  it('fills the square with a square logo that has a background', () => {
    expect(placeLogo(initialFraming(800, 800, false), 800, 800, 512)).toEqual({ x: 0, y: 0, w: 512, h: 512 });
  });

  it('never lets the logo be zoomed without end or dragged out of sight', () => {
    const f = clampFraming({ zoom: 99, x: 50, y: -50 }, 400, 200);
    expect(f.zoom).toBe(MAX_ZOOM);
    const r = placeLogo(f, 400, 200, 512);
    expect(r.x).toBeLessThan(512);
    expect(r.y + r.h).toBeGreaterThan(0);
  });
});

describe('finding the visible part', () => {
  const picture = (w: number, h: number, alpha: (x: number, y: number) => number) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[(y * w + x) * 4 + 3] = alpha(x, y);
    return px;
  };

  it('trims an empty margin', () => {
    const px = picture(10, 8, (x, y) => (x >= 2 && x < 7 && y >= 3 && y < 5 ? 255 : 0));
    expect(visibleBounds(px, 10, 8)).toEqual({ bounds: { x: 2, y: 3, w: 5, h: 2 }, transparent: true });
  });

  it('takes an opaque picture whole, and reports an empty one', () => {
    expect(visibleBounds(picture(4, 3, () => 255), 4, 3)).toEqual({
      bounds: { x: 0, y: 0, w: 4, h: 3 },
      transparent: false,
    });
    expect(visibleBounds(picture(4, 3, () => 0), 4, 3)).toBeNull();
  });
});

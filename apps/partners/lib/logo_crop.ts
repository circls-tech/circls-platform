/**
 * Placing a logo of any shape in the square Circls shows it in. Positions are
 * fractions of the square, so the same framing draws the editor, its previews
 * and the saved picture alike.
 */

/** The saved logo's side, in pixels: sharp at every size it is shown. */
export const LOGO_SIZE = 512;

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;

export interface LogoFraming {
  /** 1 = the whole logo just fits the square. */
  zoom: number;
  /** How far the logo's centre sits from the square's, as a fraction of its side. */
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The framing a picked logo opens on: all of it visible, centred. */
export function initialFraming(w: number, h: number, transparent: boolean): LogoFraming {
  // A see-through logo sits on a colour of its own, so it can afford the room
  // that also keeps its corners inside the app's round crop. One with a
  // background of its own fills the square as far as it goes.
  const zoom = transparent ? Math.max(w, h) / Math.hypot(w, h) : 1;
  return { zoom: clampZoom(zoom), x: 0, y: 0 };
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The framing with its zoom in range and the logo's centre kept on the logo's own reach. */
export function clampFraming(f: LogoFraming, w: number, h: number): LogoFraming {
  const zoom = clampZoom(f.zoom);
  const long = Math.max(w, h);
  // Half the logo plus a quarter of the square: it can be pushed around
  // freely, but never dragged out of sight.
  const reach = (side: number) => ((side / long) * zoom) / 2 + 0.25;
  const clamp = (v: number, max: number) => Math.min(max, Math.max(-max, v));
  return { zoom, x: clamp(f.x, reach(w)), y: clamp(f.y, reach(h)) };
}

/** Where the logo goes in a square of side `size`. */
export function placeLogo(f: LogoFraming, w: number, h: number, size: number): Rect {
  const scale = (size / Math.max(w, h)) * f.zoom;
  const dw = w * scale;
  const dh = h * scale;
  return { x: (size - dw) / 2 + f.x * size, y: (size - dh) / 2 + f.y * size, w: dw, h: dh };
}

/**
 * The part of an RGBA picture that isn't see-through, and whether any of it
 * is. Logos are often exported with a wide empty margin, which would make
 * them tiny once fitted. Null when there is nothing to see at all.
 */
export function visibleBounds(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): { bounds: Rect; transparent: boolean } | null {
  let left = w;
  let top = h;
  let right = -1;
  let bottom = -1;
  let transparent = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const alpha = rgba[(y * w + x) * 4 + 3]!;
      if (alpha < 250) transparent = true;
      if (alpha < 8) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  return { bounds: { x: left, y: top, w: right - left + 1, h: bottom - top + 1 }, transparent };
}

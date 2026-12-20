'use client';

import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  LOGO_SIZE,
  MAX_ZOOM,
  MIN_ZOOM,
  clampFraming,
  initialFraming,
  placeLogo,
  visibleBounds,
  type LogoFraming,
} from '@/lib/logo_crop';
import { Button, Modal } from '@/lib/ui';

/** Larger than the saved logo at full zoom needs, and within every browser's canvas limit. */
const WORK_SIZE = 2048;
/** Arrow-key nudge, as a fraction of the square. */
const STEP = 0.02;

const BACKGROUNDS = [
  { value: '#ffffff', label: 'White' },
  { value: '#17151d', label: 'Black' },
] as const;

interface LoadedLogo {
  /** The logo trimmed of empty margin, then halved again and again: drawing
   *  from the nearest size keeps fine lines smooth when it is shown small. */
  levels: HTMLCanvasElement[];
  w: number;
  h: number;
  start: LogoFraming;
}

function canvasOf(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser can’t edit pictures.');
  ctx.imageSmoothingQuality = 'high';
  return [canvas, ctx];
}

async function loadLogo(file: File): Promise<LoadedLogo> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, WORK_SIZE / Math.max(img.naturalWidth, img.naturalHeight));
    const [full, ctx] = canvasOf(img.naturalWidth * scale, img.naturalHeight * scale);
    ctx.drawImage(img, 0, 0, full.width, full.height);
    const seen = visibleBounds(
      ctx.getImageData(0, 0, full.width, full.height).data,
      full.width,
      full.height,
    );
    if (!seen) throw new Error('That picture is completely see-through. Pick another one.');
    const { x, y, w, h } = seen.bounds;
    const [trimmed, trimmedCtx] = canvasOf(w, h);
    trimmedCtx.drawImage(full, x, y, w, h, 0, 0, w, h);
    const levels = [trimmed];
    for (let last = trimmed; Math.max(last.width, last.height) > 32; last = levels[levels.length - 1]!) {
      const [half, halfCtx] = canvasOf(last.width / 2, last.height / 2);
      halfCtx.drawImage(last, 0, 0, half.width, half.height);
      levels.push(half);
    }
    return { levels, w, h, start: initialFraming(w, h, seen.transparent) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Draw the framed logo over the whole of a square canvas. */
function draw(canvas: HTMLCanvasElement, logo: LoadedLogo, framing: LogoFraming, background: string) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const r = placeLogo(framing, logo.w, logo.h, canvas.width);
  // The smallest copy that is still at least as large as it will be drawn.
  const source = [...logo.levels].reverse().find((l) => l.width >= r.w) ?? logo.levels[0]!;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, r.x, r.y, r.w, r.h);
}

/** A live preview at the size (and in the shape) customers see. */
function Preview({
  logo,
  framing,
  background,
  size,
  className,
}: {
  logo: LoadedLogo;
  framing: LogoFraming;
  background: string;
  size: number;
  className: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) draw(ref.current, logo, framing, background);
  }, [logo, framing, background]);
  return (
    <canvas
      ref={ref}
      width={size * 2}
      height={size * 2}
      style={{ width: size, height: size }}
      className={className}
      aria-hidden
    />
  );
}

/**
 * Frame a newly picked logo before it is uploaded. Circls shows logos in a
 * small square (a circle in the app), so a wide or tall one has to be fitted
 * or cropped by someone: here the partner does it and sees the result, rather
 * than every page cutting the edges off. What is saved is a ready-made
 * square, so it looks the same everywhere.
 */
export function LogoCropDialog({
  file,
  saving,
  error,
  onSave,
  onClose,
}: {
  /** The picked picture; null keeps the dialog closed. */
  file: File | null;
  saving: boolean;
  /** Why the last save failed, if it did. */
  error: string | null;
  onSave: (logo: File) => void;
  onClose: () => void;
}) {
  const zoomId = useId();
  const [logo, setLogo] = useState<LoadedLogo | null>(null);
  const [framing, setFraming] = useState<LogoFraming>({ zoom: 1, x: 0, y: 0 });
  const [background, setBackground] = useState<string>(BACKGROUNDS[0].value);
  const [problem, setProblem] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setLogo(null);
    setProblem(null);
    setBackground(BACKGROUNDS[0].value);
    if (!file) return;
    let active = true;
    loadLogo(file).then(
      (loaded) => {
        if (!active) return;
        setLogo(loaded);
        setFraming(loaded.start);
      },
      (e: unknown) => {
        if (!active) return;
        // decode() fails with a browser message that says nothing useful.
        setProblem(
          e instanceof DOMException || !(e instanceof Error)
            ? 'That picture couldn’t be opened. Try saving it again as a PNG or JPEG.'
            : e.message,
        );
      },
    );
    return () => {
      active = false;
    };
  }, [file]);

  useEffect(() => {
    if (logo && canvasRef.current) draw(canvasRef.current, logo, framing, background);
  }, [logo, framing, background]);

  function change(next: (f: LogoFraming) => LogoFraming) {
    if (!logo || saving) return;
    setFraming((f) => clampFraming(next(f), logo.w, logo.h));
  }

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    drag.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* no active pointer to capture: the drag still works inside the square */
    }
  }

  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const from = drag.current;
    if (!from) return;
    const side = e.currentTarget.getBoundingClientRect().width;
    const dx = (e.clientX - from.x) / side;
    const dy = (e.clientY - from.y) / side;
    drag.current = { x: e.clientX, y: e.clientY };
    change((f) => ({ ...f, x: f.x + dx, y: f.y + dy }));
  }

  function onKeyDown(e: KeyboardEvent<HTMLCanvasElement>) {
    const dx = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
    const dy = e.key === 'ArrowUp' ? -STEP : e.key === 'ArrowDown' ? STEP : 0;
    if (dx === 0 && dy === 0) return;
    e.preventDefault();
    change((f) => ({ ...f, x: f.x + dx, y: f.y + dy }));
  }

  function save() {
    if (!logo) return;
    setProblem(null);
    const canvas = document.createElement('canvas');
    canvas.width = LOGO_SIZE;
    canvas.height = LOGO_SIZE;
    draw(canvas, logo, framing, background);
    canvas.toBlob((blob) => {
      if (blob) onSave(new File([blob], 'logo.png', { type: 'image/png' }));
      else setProblem('The logo couldn’t be prepared. Please try again.');
    }, 'image/png');
  }

  const shown = problem ?? error;

  return (
    <Modal
      open={file !== null}
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Adjust your logo"
      maxWidth="max-w-xl"
    >
      <div className="flex flex-col gap-5">
        <div className="flex max-h-[66vh] flex-col gap-4 overflow-y-auto">
          <p className="text-sm text-slate-600">
            Drag the logo to move it and use the slider to resize it. Customers see what&apos;s
            inside the square, or inside the circle in the Circls app.
          </p>

          {!logo && !problem && <p className="text-sm text-slate-400">Opening your logo…</p>}

          {logo && (
            <div className="flex flex-col gap-5 sm:flex-row">
              <div className="flex w-64 max-w-full flex-col gap-3">
                <div className="relative overflow-hidden rounded-[var(--radius)] border border-slate-300">
                  <canvas
                    ref={canvasRef}
                    width={LOGO_SIZE}
                    height={LOGO_SIZE}
                    tabIndex={0}
                    role="img"
                    aria-label="Your logo in its square. Drag it, or use the arrow keys, to move it."
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={() => (drag.current = null)}
                    onPointerCancel={() => (drag.current = null)}
                    onKeyDown={onKeyDown}
                    className="block aspect-square w-full cursor-move touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#CDBBF7]"
                  />
                  {/* The app's round crop. */}
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-0 rounded-full border border-dashed border-slate-400"
                  />
                </div>
                <label
                  htmlFor={zoomId}
                  className="flex items-center gap-3 text-xs font-medium uppercase tracking-wide text-[#475569]"
                >
                  Size
                  <input
                    id={zoomId}
                    type="range"
                    min={MIN_ZOOM}
                    max={MAX_ZOOM}
                    step={0.01}
                    value={framing.zoom}
                    disabled={saving}
                    onChange={(e) => {
                      const zoom = Number(e.target.value);
                      // Grow around the middle of the square, not of the logo.
                      change((f) => ({ zoom, x: (f.x * zoom) / f.zoom, y: (f.y * zoom) / f.zoom }));
                    }}
                    className="min-w-0 flex-1 accent-[#17151D]"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Preview
                  </span>
                  <div className="flex items-end gap-5">
                    <span className="flex flex-col items-center gap-1 text-xs text-slate-500">
                      <Preview
                        logo={logo}
                        framing={framing}
                        background={background}
                        size={56}
                        className="rounded-lg border-2 border-[#17151D]"
                      />
                      Website
                    </span>
                    <span className="flex flex-col items-center gap-1 text-xs text-slate-500">
                      <Preview
                        logo={logo}
                        framing={framing}
                        background={background}
                        size={48}
                        className="rounded-full ring-1 ring-slate-200"
                      />
                      App
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Background
                  </span>
                  <div className="flex items-center gap-2">
                    {BACKGROUNDS.map((b) => (
                      <button
                        key={b.value}
                        type="button"
                        aria-label={b.label}
                        aria-pressed={background === b.value}
                        disabled={saving}
                        onClick={() => setBackground(b.value)}
                        style={{ backgroundColor: b.value }}
                        className={`h-8 w-8 rounded-full border border-slate-300 ${
                          background === b.value ? 'ring-2 ring-[#17151D] ring-offset-2' : ''
                        }`}
                      />
                    ))}
                    <label className="ml-1 flex cursor-pointer items-center gap-2 text-sm text-slate-600">
                      <input
                        type="color"
                        value={background}
                        disabled={saving}
                        onChange={(e) => setBackground(e.target.value)}
                        className="h-8 w-8 cursor-pointer rounded border border-slate-300 bg-white p-0.5"
                      />
                      Your colour
                    </label>
                  </div>
                  <p className="max-w-[14rem] text-xs text-slate-500">
                    Fills the space around the logo and shows through see-through parts.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setFraming(logo.start)}
                  className="w-fit text-sm font-medium text-slate-700 underline underline-offset-4 hover:text-slate-900"
                >
                  Fit the whole logo
                </button>
              </div>
            </div>
          )}

          {shown && (
            <p role="alert" className="text-sm text-red-600">
              {shown}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" loading={saving} disabled={!logo || saving} onClick={save}>
            Save logo
          </Button>
        </div>
      </div>
    </Modal>
  );
}

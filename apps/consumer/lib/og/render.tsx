import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { cardHost, needsOtherFonts } from './card_text';
import { CardUnavailable, createImageCache, type CardImage } from './image_cache';
import type { ListingCard } from './listing_card';
import { shrinkPhoto } from './shrink';

/** The size WhatsApp, iMessage and the rest show as a large card (1.91:1). */
export const OG_SIZE = { width: 1200, height: 630 };

// Brand tokens from app/globals.css; the image renderer can't read CSS variables.
const INK = '#17151D';
const INK_SOFT = '#4a4654';
const SURFACE = '#FAF3E8';
const CORAL = '#F77E54';
const CORAL_DEEP = '#EE5C2B';
const CORAL_SOFT = '#FBE3D6';

const PHOTO_WIDTH = 480;

/** Longest wait for a photo or a font. */
const FETCH_MS = 4000;

/** Partners can upload up to 10 MB. */
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/** How long to go without the brand fonts before asking for them again. */
const FONT_RETRY_MS = 60_000;

/** About 100 KB each. */
const cached = createImageCache({ max: 100, incompleteMs: 60_000, maxPending: 20, drawMs: 8000 });

type Font = { name: string; data: ArrayBuffer; weight: 600 | 800; style: 'normal' };

/**
 * The brand faces as TrueType, which is all the image renderer reads (the
 * site's own copies are woff2). Fetched from Google Fonts once per server
 * process; if that fails, the card falls back to the renderer's built-in
 * face rather than not rendering at all.
 */
let fonts: Promise<Font[]> | null = null;

async function googleFont(family: string, weight: 600 | 800): Promise<Font> {
  // Without a browser user agent Google serves TrueType rather than woff2.
  const css = await (
    await fetch(`https://fonts.googleapis.com/css2?family=${family.replace(/ /g, '+')}:wght@${weight}`, {
      signal: AbortSignal.timeout(FETCH_MS),
    })
  ).text();
  const url = /src: url\(([^)]+)\) format\('(?:truetype|opentype)'\)/.exec(css)?.[1];
  if (!url) throw new Error(`no TrueType source for ${family}`);
  const data = await (await fetch(url, { signal: AbortSignal.timeout(FETCH_MS) })).arrayBuffer();
  return { name: family, data, weight, style: 'normal' };
}

function loadFonts(): Promise<Font[]> {
  fonts ??= Promise.all([googleFont('Bricolage Grotesque', 800), googleFont('Plus Jakarta Sans', 600)]).catch(() => {
    // Try again later, not on the next card: each would wait for the timeout.
    setTimeout(() => (fonts = null), FONT_RETRY_MS).unref();
    return [];
  });
  return fonts;
}

/** Picture types a listing may use; all are redrawn as small JPEGs. */
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** A file from the site's own `public/` folder, read from disk so the server
 *  never depends on reaching its own public address. Next runs the server
 *  from the app's folder, here and in the standalone build. */
const publicFile = (path: string) => readFile(join(process.cwd(), 'public', path));

/** The petal mark: a small PNG, drawn as it is to keep its transparency. */
async function loadLogo(): Promise<string | null> {
  try {
    return `data:image/png;base64,${(await publicFile('/email-logo.png')).toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * A listing's picture at the size it is drawn, as a data URL, or null when it
 * can't be: missing, slow, too big, or not a photo. `src` is a URL, or a site
 * path for the sport photos.
 */
async function loadPhoto(src: string): Promise<string | null> {
  try {
    if (src.startsWith('/')) return await shrinkPhoto(await publicFile(src), PHOTO_WIDTH, OG_SIZE.height);
    const res = await fetch(src, { signal: AbortSignal.timeout(FETCH_MS) });
    const type = res.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
    if (!res.ok || !PHOTO_TYPES.has(type)) return null;
    if (Number(res.headers.get('content-length') ?? 0) > MAX_PHOTO_BYTES) return null;
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length > MAX_PHOTO_BYTES) return null;
    return await shrinkPhoto(data, PHOTO_WIDTH, OG_SIZE.height);
  } catch {
    return null;
  }
}

/**
 * The rendered card as a JPEG. The renderer only writes PNG, and a PNG with a
 * photo in it runs to ~800 KB, past what WhatsApp will show as a preview
 * (~300 KB); the same card as a JPEG is a fraction of that. If sharp can't
 * load, the PNG goes out as it is.
 */
async function asJpeg(png: ImageResponse): Promise<Omit<CardImage, 'complete'>> {
  const bytes = Buffer.from(await png.arrayBuffer());
  try {
    const { default: sharp } = await import('sharp');
    const jpeg = await sharp(bytes).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
    return { bytes: new Uint8Array(jpeg), contentType: 'image/jpeg' };
  } catch {
    return { bytes: new Uint8Array(bytes), contentType: 'image/png' };
  }
}

/** Shorter titles get bigger type; very long ones are cut. */
function titleStyle(title: string): { text: string; fontSize: number } {
  const text = title.length > 70 ? `${title.slice(0, 68).trimEnd()}…` : title;
  return { text, fontSize: text.length > 44 ? 52 : text.length > 24 ? 62 : 72 };
}

/**
 * The share image for a listing: the photo on the left, and on the right the
 * kind, the name, when/where, and where to book, in the site's ink-and-cream
 * style. With no photo the left side carries the petal mark instead; with no
 * listing (a draft, a removed one) the card is the plain brand card.
 */
export async function renderListingCard(card: ListingCard | null, origin: string): Promise<Response> {
  const host = cardHost(origin);
  // Everything the picture shows, so an edited listing is drawn afresh.
  const key = JSON.stringify([host, card && [card.kind, card.title, card.lines, card.pictures]]);
  try {
    const { bytes, contentType } = await cached(key, () => loadParts(card), (parts) => drawCard(card, host, parts));
    return new Response(bytes, { headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=300' } });
  } catch (err) {
    if (!(err instanceof CardUnavailable)) throw err;
    return new Response(null, { status: 503, headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' } });
  }
}

type Parts = Awaited<ReturnType<typeof loadParts>>;

/** What a card is drawn from. */
async function loadParts(card: ListingCard | null) {
  const [loaded, logo] = await Promise.all([loadFonts(), loadLogo()]);
  // The first picture that can be drawn.
  let photo: string | null = null;
  let tried = 0;
  for (const src of card?.pictures ?? []) {
    tried++;
    photo = await loadPhoto(src);
    if (photo) break;
  }
  const complete = loaded.length > 0 && (tried === 0 || (tried === 1 && photo !== null));
  return { loaded, logo, photo, complete };
}

async function drawCard(card: ListingCard | null, host: string, parts: Parts): Promise<CardImage> {
  const { loaded, logo, photo } = parts;
  const display = loaded.length ? 'Bricolage Grotesque' : undefined;
  const body = loaded.length ? 'Plus Jakarta Sans' : undefined;
  const title = titleStyle(card?.title ?? 'Find your circle. Book your spot.');

  const png = new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', background: SURFACE, fontFamily: body, color: INK }}>
        <div
          style={{
            width: PHOTO_WIDTH,
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: CORAL_SOFT,
            borderRight: `6px solid ${INK}`,
          }}
        >
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo} width={PHOTO_WIDTH} height={OG_SIZE.height} style={{ objectFit: 'cover' }} alt="" />
          ) : logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} width={280} height={280} alt="" />
          ) : null}
        </div>
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '52px 56px 56px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {logo && <img src={logo} width={52} height={52} alt="" style={{ marginRight: 14 }} />}
            <div style={{ fontFamily: display, fontWeight: 800, fontSize: 38 }}>circls</div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {card && (
              <div style={{ fontSize: 24, fontWeight: 600, letterSpacing: 3, color: CORAL_DEEP, textTransform: 'uppercase' }}>
                {card.kind}
              </div>
            )}
            <div
              style={{ marginTop: 10, fontFamily: display, fontWeight: 800, fontSize: title.fontSize, lineHeight: 1.05 }}
            >
              {title.text}
            </div>
            {(card?.lines ?? []).map((line) => (
              <div key={line} style={{ marginTop: 16, fontSize: 32, fontWeight: 600, color: INK_SOFT }}>
                {line}
              </div>
            ))}
          </div>
          <div style={{ display: 'flex' }}>
            <div
              style={{
                display: 'flex',
                padding: '14px 28px',
                background: CORAL,
                border: `3px solid ${INK}`,
                borderRadius: 16,
                boxShadow: `6px 6px 0 ${INK}`,
                fontSize: 28,
                fontWeight: 600,
              }}
            >
              {card ? `Book on ${host}` : host}
            </div>
          </div>
        </div>
      </div>
    ),
    { ...OG_SIZE, ...(loaded.length ? { fonts: loaded } : {}) },
  );
  const image = await asJpeg(png);
  const complete =
    parts.complete &&
    image.contentType === 'image/jpeg' && // a PNG is too big for some previews
    !needsOtherFonts([title.text, ...(card?.lines ?? [])].join(' '));
  return { ...image, complete };
}

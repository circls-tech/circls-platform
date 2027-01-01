import type { FastifyPluginAsync } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { NotFound } from '../lib/errors.js';
import { qrTicketDataUrl } from '../services/qr_ticket_service.js';

const params = z.object({
  /** `<ticket code>.png`; codes are 22 characters of base64url. */
  file: z.string().regex(/^[A-Za-z0-9_-]{8,64}\.png$/),
});

/** Drawing one takes about 5 ms of CPU, so the last few hundred (~2.5 KB each) are kept. */
const MAX_DRAWN = 500;
const drawn = new Map<string, Buffer>();

async function drawQr(code: string): Promise<Buffer> {
  const kept = drawn.get(code);
  if (kept) return kept;
  const png = await QRCode.toBuffer(qrTicketDataUrl(code), {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 4,
    scale: 6,
  });
  // The oldest goes first: a Map keeps the order things were added in.
  if (drawn.size >= MAX_DRAWN) drawn.delete(drawn.keys().next().value!);
  drawn.set(code, png);
  return png;
}

/**
 * A ticket's QR as a PNG, for the booking confirmation email: mail apps don't
 * show `data:` images or SVG, so it has to be a public URL. The link holds the
 * code the picture shows, so it gives nothing away that the picture doesn't.
 * Nothing is looked up, and so nothing says whether a code is real: the door
 * decides that.
 */
export const ticketQrRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/v1/ticket-qr/:file',
    // Mail apps fetch every customer's image from a few shared addresses, so
    // the per-address ceiling has to fit a busy event. The link is a working
    // ticket, so the request lines (info) that would log it are off.
    { logLevel: 'warn', config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = params.safeParse(req.params);
      if (!parsed.success) throw new NotFound('Not a ticket QR', 'not_found');
      const png = await drawQr(parsed.data.file.slice(0, -'.png'.length));
      return reply
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        // Shown inside webmail pages, which are other sites.
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .type('image/png')
        .send(png);
    },
  );
};

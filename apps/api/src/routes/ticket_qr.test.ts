import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ticketQrRoutes } from './ticket_qr.js';

describe('GET /v1/ticket-qr/:file', () => {
  it('draws a PNG that a mail page on another site may show', async () => {
    const app = Fastify();
    await app.register(ticketQrRoutes);
    const res = await app.inject({ method: 'GET', url: '/v1/ticket-qr/5Gm2P9tXkQabcdefghij_-.png' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    await app.close();
  });

  it('keeps the ticket code out of the request log', async () => {
    const lines: string[] = [];
    const app = Fastify({ logger: { level: 'info', stream: { write: (l: string) => void lines.push(l) } } });
    await app.register(ticketQrRoutes);
    app.get('/other', async () => 'ok');
    expect((await app.inject({ method: 'GET', url: '/v1/ticket-qr/5Gm2P9tXkQabcdefghij_-.png' })).statusCode).toBe(200);
    await app.inject({ method: 'GET', url: '/other' });
    expect(lines.join('')).toContain('/other');
    expect(lines.join('')).not.toContain('5Gm2P9tXkQ');
    await app.close();
  });

  it('draws nothing for anything that is not a ticket code', async () => {
    const app = Fastify();
    await app.register(ticketQrRoutes);
    for (const file of ['short.png', 'no-extension-here', 'bad%20code%20here.png', `${'a'.repeat(65)}.png`]) {
      expect((await app.inject({ method: 'GET', url: `/v1/ticket-qr/${file}` })).statusCode).not.toBe(200);
    }
    await app.close();
  });
});

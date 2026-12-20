import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/firebase_admin.js', () => ({
  verifyIdToken: vi.fn(async (token: string) => {
    const map: Record<string, Record<string, unknown>> = {
      owner: { uid: 'fbuid_vowner', email: 'vowner@x.com', email_verified: true },
      other: { uid: 'fbuid_vother', email: 'vother@x.com', email_verified: true },
    };
    const u = map[token];
    if (!u) throw new Error('bad token');
    return u;
  }),
}));

const { closeDb, db } = await import('../db/client.js');
const { buildServer } = await import('../server.js');
const { mergeVenues } = await import('../services/venue_merge_service.js');
const { sql } = await import('drizzle-orm');

const runIntegration = Boolean(process.env.RUN_INTEGRATION);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe.skipIf(!runIntegration)('venues', () => {
  let app: FastifyInstance;
  let tenantId: string;
  let venueId: string;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
    const t = await app.inject({
      method: 'POST',
      url: '/v1/tenants',
      headers: bearer('owner'),
      payload: { name: 'Venue Co', slug: `vco-${Date.now()}`, country: 'India', acceptTerms: true },
    });
    tenantId = t.json().id;
  });
  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it('owner creates a venue under their tenant', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'Court House', lat: 21.1458, lng: 79.0882, addressLine1: '1 Court Rd', city: 'Nagpur' },
    });
    expect(res.statusCode).toBe(200);
    const v = res.json();
    venueId = v.id;
    expect(v.tenantId).toBe(tenantId);
    expect(v.tzName).toBe('Asia/Kolkata');
    // New venues await Circls review before going live (subproject B).
    expect(v.status).toBe('pending_review');
    expect(v.missing).toEqual([]);
  });

  // The partner app's signup sends only a name, so this is saved, not refused.
  it('keeps a venue added without an address as a draft until it has one', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'Somewhere', city: 'Nagpur' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ status: 'draft', missing: ['street'] });
    const id = created.json().id as string;

    const submit = () => app.inject({ method: 'POST', url: `/v1/venues/${id}/submit`, headers: bearer('owner') });
    const refused = await submit();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatchObject({ code: 'venue_incomplete', details: { missing: ['street'] } });

    await app.inject({
      method: 'PATCH',
      url: `/v1/venues/${id}`,
      headers: bearer('owner'),
      payload: { addressLine1: '15N Ambazari Road' },
    });
    const read = await app.inject({ method: 'GET', url: `/v1/venues/${id}`, headers: bearer('owner') });
    expect(read.json().missing).toEqual([]);
    const sent = await submit();
    expect(sent.statusCode).toBe(200);
    expect(sent.json().status).toBe('pending_review');
  });

  it('a public link to a merged venue opens the surviving one', async () => {
    const add = async (name: string) =>
      (
        await app.inject({
          method: 'POST',
          url: `/v1/tenants/${tenantId}/venues`,
          headers: bearer('owner'),
          payload: { name, addressLine1: '15N Ambazari Road', city: 'Nagpur', country: 'India' },
        })
      ).json().id as string;
    const keep = await add('Merge Courts');
    const retire = await add('Merge Climbing');
    await db.execute(sql`update venues set status = 'active' where id in (${keep}::uuid, ${retire}::uuid)`);
    await mergeVenues({ fromId: retire, intoId: keep });

    const page = await app.inject({ method: 'GET', url: `/v1/consumer/venues/${retire}` });
    expect(page.statusCode).toBe(200);
    expect(page.json().venue).toMatchObject({ id: keep, name: 'Merge Courts' });
    for (const part of ['events', 'memberships']) {
      expect((await app.inject({ method: 'GET', url: `/v1/consumer/venues/${retire}/${part}` })).statusCode, part).toBe(200);
    }
  });

  it('blocks a non-member from creating or reading venues', async () => {
    const create = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/venues`,
      headers: bearer('other'),
      payload: { name: 'Sneaky' },
    });
    expect(create.statusCode).toBe(403);
    expect(create.json().error.code).toBe('tenant_forbidden');

    const read = await app.inject({ method: 'GET', url: `/v1/venues/${venueId}`, headers: bearer('other') });
    expect(read.statusCode).toBe(403);
  });

  it('lists + fetches venues for members', async () => {
    const list = await app.inject({ method: 'GET', url: `/v1/tenants/${tenantId}/venues`, headers: bearer('owner') });
    expect(list.json().some((v: { id: string }) => v.id === venueId)).toBe(true);
    const get = await app.inject({ method: 'GET', url: `/v1/venues/${venueId}`, headers: bearer('owner') });
    expect(get.statusCode).toBe(200);
    expect(get.json().id).toBe(venueId);
  });

  it('soft-deletes via status patch', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/v1/venues/${venueId}`,
      headers: bearer('owner'),
      payload: { status: 'suspended' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('suspended');
  });

  it('works out the public address and map location of a venue created with an address', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'Lake Stage', addressLine1: 'Futala Road', city: 'Nagpur', country: 'India' },
    });
    expect(res.statusCode).toBe(200);
    const v = res.json();
    expect(v.addressJson).toEqual({ line1: 'Futala Road', city: 'Nagpur', country: 'India' });
    expect(v.lat).toBeCloseTo(21.15, 1);
    expect(v.lng).toBeCloseTo(79.09, 1);
  });

  it('creates a venue with tags and returns them', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'Tagged Venue', tags: ['indoor', 'premium', 'rooftop'] },
    });
    expect(res.statusCode).toBe(200);
    const v = res.json();
    expect(v.tags).toEqual(['indoor', 'premium', 'rooftop']);
  });

  it('creates a venue without tags and returns empty array', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/tenants/${tenantId}/venues`,
      headers: bearer('owner'),
      payload: { name: 'No Tag Venue' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().tags).toEqual([]);
  });

  describe('closing and reopening', () => {
    async function venueIn(status: 'active' | 'pending_review' | 'rejected'): Promise<string> {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/tenants/${tenantId}/venues`,
        headers: bearer('owner'),
        payload: { name: `Close test ${status} ${Date.now()}` },
      });
      const id = res.json().id as string;
      // Review is admin-only; set the starting state directly.
      await db.execute(sql`update venues set status = ${status} where id = ${id}::uuid`);
      return id;
    }
    const post = (id: string, action: 'close' | 'reopen', who = 'owner') =>
      app.inject({ method: 'POST', url: `/v1/venues/${id}/${action}`, headers: bearer(who) });

    it('closes a live venue and reopens it straight back to live', async () => {
      const id = await venueIn('active');
      const closed = await post(id, 'close');
      expect(closed.statusCode).toBe(200);
      expect(closed.json().status).toBe('suspended');

      const reopened = await post(id, 'reopen');
      expect(reopened.statusCode).toBe(200);
      expect(reopened.json().status).toBe('active');
      expect(reopened.json().statusBeforeClose).toBeNull();
    });

    // Reopening must never be a way round Circls review.
    it('returns a venue closed while in review to review, not to live', async () => {
      const id = await venueIn('pending_review');
      await post(id, 'close');
      expect((await post(id, 'reopen')).json().status).toBe('pending_review');
    });

    it('keeps a rejected venue rejected through a close and reopen', async () => {
      const id = await venueIn('rejected');
      await post(id, 'close');
      expect((await post(id, 'reopen')).json().status).toBe('rejected');
    });

    it('sends a venue closed before this was recorded back to review', async () => {
      const id = await venueIn('active');
      await db.execute(
        sql`update venues set status = 'suspended', status_before_close = null where id = ${id}::uuid`,
      );
      expect((await post(id, 'reopen')).json().status).toBe('pending_review');
    });

    // A retry or double click must not overwrite the remembered status with
    // 'suspended', which would strand the venue closed.
    it('treats closing a closed venue as a no-op', async () => {
      const id = await venueIn('active');
      await post(id, 'close');
      const again = await post(id, 'close');
      expect(again.statusCode).toBe(200);
      expect(again.json().statusBeforeClose).toBe('active');
      expect((await post(id, 'reopen')).json().status).toBe('active');
    });

    it('refuses to reopen a venue that is not closed', async () => {
      const id = await venueIn('active');
      const res = await post(id, 'reopen');
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('venue_not_closed');
    });

    it('records both moves in the audit log', async () => {
      const id = await venueIn('active');
      await post(id, 'close');
      await post(id, 'reopen');
      const rows = (await db.execute(sql`
        select action, before, after from audit_log
         where entity_id = ${id}::uuid and action in ('venue.closed', 'venue.reopened')
         order by created_at
      `)) as unknown as { action: string; before: { status: string }; after: { status: string } }[];
      expect(rows.map((r) => r.action)).toEqual(['venue.closed', 'venue.reopened']);
      expect(rows[0]!.before.status).toBe('active');
      expect(rows[1]!.after.status).toBe('active');
    });

    it("won't let a partner outside the organisation close its venue", async () => {
      const id = await venueIn('active');
      expect((await post(id, 'close', 'other')).statusCode).toBe(403);
    });

    // The hole this closes: PATCH wrote `status` straight to the row, so a
    // partner could publish a venue Circls had never approved.
    it('no longer lets a PATCH publish a venue that is awaiting review', async () => {
      const id = await venueIn('pending_review');
      const res = await app.inject({
        method: 'PATCH',
        url: `/v1/venues/${id}`,
        headers: bearer('owner'),
        payload: { status: 'active' },
      });
      expect(res.statusCode).toBe(409);
      const [row] = (await db.execute(
        sql`select status from venues where id = ${id}::uuid`,
      )) as unknown as { status: string }[];
      expect(row!.status).toBe('pending_review');
    });

    it('no longer lets a PATCH overturn a rejection', async () => {
      const id = await venueIn('rejected');
      const res = await app.inject({
        method: 'PATCH',
        url: `/v1/venues/${id}`,
        headers: bearer('owner'),
        payload: { status: 'active' },
      });
      expect(res.statusCode).toBe(409);
    });

    // The bookings list can't see event registrations (they have no slots),
    // but closing a venue takes its events off the consumer portal — so the
    // close dialog has to be told about them.
    it('reports upcoming court bookings, events and registrations a close would affect', async () => {
      const id = await venueIn('active');
      const [owner] = (await db.execute(
        sql`select id from users where firebase_uid = 'fbuid_vowner'`,
      )) as unknown as { id: string }[];
      const arena = await app.inject({
        method: 'POST',
        url: `/v1/venues/${id}/arenas`,
        headers: bearer('owner'),
        payload: { name: 'Impact Court' },
      });
      const arenaId = arena.json().id as string;
      const otherArena = await app.inject({
        method: 'POST',
        url: `/v1/venues/${id}/arenas`,
        headers: bearer('owner'),
        payload: { name: 'Quiet Court' },
      });

      // A court booking tomorrow, and one that already finished.
      for (const [start, end] of [
        ["now() + interval '1 day'", "now() + interval '1 day 1 hour'"],
        ["now() - interval '2 days'", "now() - interval '2 days' + interval '1 hour'"],
      ] as const) {
        await db.execute(sql`
          insert into bookings (tenant_id, venue_id, item_type, channel, payment_method, status,
                                total_paise, created_by_user_id, slot_arena_id, time_range)
          values (${tenantId}::uuid, ${id}::uuid, 'slot', 'walkin', 'external', 'confirmed',
                  1000, ${owner!.id}::uuid, ${arenaId}::uuid,
                  tstzrange(${sql.raw(start)}, ${sql.raw(end)}, '[)'))
        `);
      }

      // An event next week with two confirmed registrations and one cancelled.
      const [ev] = (await db.execute(sql`
        insert into events (tenant_id, venue_id, name, starts_at, ends_at, status)
        values (${tenantId}::uuid, ${id}::uuid, 'Impact Night',
                now() + interval '7 days', now() + interval '7 days 3 hours', 'published')
        returning id
      `)) as unknown as { id: string }[];
      for (const status of ['confirmed', 'confirmed', 'cancelled']) {
        await db.execute(sql`
          insert into bookings (tenant_id, venue_id, item_type, item_data, channel, payment_method,
                                status, total_paise, created_by_user_id)
          values (${tenantId}::uuid, ${id}::uuid, 'event',
                  jsonb_build_object('eventId', ${ev!.id}::text), 'circls', 'external',
                  ${status}::booking_status, 1000, ${owner!.id}::uuid)
        `);
      }

      const venueImpact = await app.inject({
        method: 'GET',
        url: `/v1/venues/${id}/close-impact`,
        headers: bearer('owner'),
      });
      expect(venueImpact.statusCode).toBe(200);
      expect(venueImpact.json()).toEqual({
        upcomingSlotBookings: 1,
        upcomingEvents: 1,
        upcomingEventRegistrations: 2,
      });

      // One arena: only its own courts, and never events — they belong to the venue.
      const arenaImpact = await app.inject({
        method: 'GET',
        url: `/v1/venues/${id}/close-impact?arenaId=${arenaId}`,
        headers: bearer('owner'),
      });
      expect(arenaImpact.json()).toEqual({
        upcomingSlotBookings: 1,
        upcomingEvents: 0,
        upcomingEventRegistrations: 0,
      });
      const quiet = await app.inject({
        method: 'GET',
        url: `/v1/venues/${id}/close-impact?arenaId=${otherArena.json().id}`,
        headers: bearer('owner'),
      });
      expect(quiet.json().upcomingSlotBookings).toBe(0);

      // Someone outside the organisation can't read it.
      const outsider = await app.inject({
        method: 'GET',
        url: `/v1/venues/${id}/close-impact`,
        headers: bearer('other'),
      });
      expect(outsider.statusCode).toBe(403);
    });

    it('still accepts a PATCH that renames and closes in one go', async () => {
      const id = await venueIn('active');
      const res = await app.inject({
        method: 'PATCH',
        url: `/v1/venues/${id}`,
        headers: bearer('owner'),
        payload: { status: 'suspended', name: 'Renamed While Closing' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('suspended');
      expect(res.json().name).toBe('Renamed While Closing');
    });
  });

  describe('place lookup for a picked suggestion', () => {
    /** A real Places API (New) ID for a street address: 172 characters. */
    const STREET_PLACE_ID =
      'Ek8xMDAgRmVldCBSb2FkLCBIQUwgMm5kIFN0YWdlLCBTdGFnZSAzLCBJbmRpcmFuYWdhciwgQmVuZ2FsdXJ1LCBLYXJuYXRha2EsIEluZGlhIi4qLAoUChIJQTt4fFwUrjsRXl20ikArF0gSFAoSCZ-SY5umFq47Efvf_nsHT_D2';

    it("reaches the lookup with a street address's long place ID", async () => {
      // As a path segment this was Fastify's "Route not found": its path
      // parameters stop at 100 characters. The stub geocoder never resolves a
      // place, so the route's own place_not_found proves the request got in.
      const res = await app.inject({
        method: 'GET',
        url: `/v1/venues/geocode/place?placeId=${STREET_PLACE_ID}&session=abc-123`,
        headers: bearer('owner'),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('place_not_found');
    });

    it("refuses anyone who isn't in a partner organisation — Google bills these routes", async () => {
      for (const url of ['/v1/venues/geocode/search?q=MG%20Road', `/v1/venues/geocode/place?placeId=${STREET_PLACE_ID}`]) {
        const res = await app.inject({ method: 'GET', url, headers: bearer('other') });
        expect(res.statusCode, url).toBe(403);
        expect(res.json().error.code).toBe('not_a_partner');
      }
    });

    it('refuses a missing or malformed place ID', async () => {
      for (const query of ['', '?placeId=', '?placeId=..%2Fsecrets', `?placeId=${'a'.repeat(1025)}`]) {
        const res = await app.inject({
          method: 'GET',
          url: `/v1/venues/geocode/place${query}`,
          headers: bearer('owner'),
        });
        expect(res.statusCode, query.slice(0, 30)).toBe(400);
      }
    });
  });
});

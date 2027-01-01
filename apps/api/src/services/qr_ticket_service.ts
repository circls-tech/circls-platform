/**
 * QR ticket service.
 *
 * Issuance: when a purchase is finalised we mint `qr_tickets` rows for listings
 * whose `qr_ticket_config.enabled` is true. The rules (single/multi-use, scan
 * cap) and the concrete validity window are frozen onto each row at issuance —
 * later config edits never mutate already-sold tickets.
 *
 *   - event bookings   → one ticket per seat, window from the event's
 *                        start/end; rules come from the purchased tier's
 *                        qr_ticket_config when set, else the event's
 *   - slot bookings    → one ticket per arena in the booking, window from that
 *                        arena's booked-slot span
 *   - membership buys  → one ticket per user_membership, window from the
 *                        membership period; rules come from the purchased
 *                        tier's qr_ticket_config when set, else the plan's
 *
 * Callers: `onBookingConfirmed` (free/inline confirms), the payment-captured
 * webhook (paid confirms, inside its tx), and `purchaseMembership` (free path,
 * which has no bookings row). All issuance is idempotent per subject, so a
 * webhook replay or a double hook never double-mints.
 *
 * Validation is an online check-and-consume: the QR encodes a partner-portal
 * check-in URL carrying the opaque `code`; the endpoint looks the row up FOR
 * UPDATE, applies window/usage rules, and (by default) consumes a scan.
 */
import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { env } from '../config/env.js';
import { auditLog } from '../db/schema/audit_log.js';
import { bookingTicketShares } from '../db/schema/booking_ticket_shares.js';
import { bookings, type Booking } from '../db/schema/bookings.js';
import { events } from '../db/schema/events.js';
import { memberships, userMemberships } from '../db/schema/memberships.js';
import { membershipTiers } from '../db/schema/membership_tiers.js';
import { payments } from '../db/schema/payments.js';
import { qrTickets, type NewQrTicket, type QrTicket } from '../db/schema/qr_tickets.js';
import { users } from '../db/schema/users.js';
import type { QrTicketConfig } from '../db/schema/qr_ticket_config.js';
import { type AuditCtx, writeAudit } from '../lib/audit.js';
import { Conflict, NotFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { tierWindow } from '../lib/event_tier_times.js';
import { DEFAULT_TZ } from '../lib/notifications/email_format.js';
import {
  awaitingStart,
  checkIn,
  countsVisits,
  visitsThisWeek,
  type CheckInResult,
  type PassRefusal,
  type PassRules,
  type PassState,
} from '../lib/pass_rules.js';
import { isWholeNumber } from '../lib/phone_match.js';
import { firstNameOf } from './ticket_share_service.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Database = typeof db | Tx;

/** The string the consumer app encodes into the QR image: a partner-portal
 *  check-in URL, so any phone camera deep-links door staff straight into
 *  validation (manual code entry remains the fallback). */
export function qrTicketDataUrl(code: string): string {
  return `${env.PARTNERS_BASE_URL}/check-in?code=${encodeURIComponent(code)}`;
}

/** The same QR as an image, for emails (routes/ticket_qr.ts). */
export function qrTicketImageUrl(code: string): string {
  return `${env.API_PUBLIC_BASE_URL.replace(/\/+$/, '')}/v1/ticket-qr/${encodeURIComponent(code)}.png`;
}

/** The one ticket a confirmation email shows, of the `total` on the booking. */
export interface EmailTicket {
  code: string;
  label: string | null;
  total: number;
}

/**
 * The ticket whose QR goes in the booking confirmation: the first that can
 * still be used, soonest to open. Only one is sent, since a ticket admits one
 * person and the email may be passed around; the rest are on the booking page.
 * Null when the booking has no usable pass.
 */
export async function ticketForConfirmationEmail(bookingId: string): Promise<EmailTicket | null> {
  const rows = await db
    .select({
      code: qrTickets.code,
      label: qrTickets.label,
      status: qrTickets.status,
      validFrom: qrTickets.validFrom,
      validUntil: qrTickets.validUntil,
    })
    .from(qrTickets)
    .where(and(eq(qrTickets.bookingId, bookingId), sql`${qrTickets.status} <> 'revoked'`))
    .orderBy(qrTickets.createdAt, qrTickets.label);
  const now = Date.now();
  const usable = rows
    .filter((t) => t.status === 'active' && (!t.validUntil || t.validUntil.getTime() >= now))
    // Stable, so equals keep the order they were issued in.
    .sort((a, b) => Math.max(now, a.validFrom?.getTime() ?? 0) - Math.max(now, b.validFrom?.getTime() ?? 0));
  const first = usable[0];
  return first ? { code: first.code, label: first.label, total: rows.length } : null;
}

function newCode(): string {
  return randomBytes(16).toString('base64url');
}

/**
 * The rules a member's pass is issued under. A pass with access rules only
 * works through check-ins, so it is issued even where the plan left QR
 * tickets off; and one that counts visits must be scannable any number of
 * times, because the count lives on the member's row (one a day), not in the
 * pass's own scan cap.
 */
function membershipPassConfig(
  base: QrTicketConfig | null | undefined,
  rules: PassRules | null | undefined,
): QrTicketConfig | null {
  const cfg: QrTicketConfig | null = base?.enabled
    ? base
    : rules
      ? { enabled: true, multiUse: true, maxScans: null, validFromOffsetMin: null, validUntilOffsetMin: null }
      : null;
  if (!cfg) return null;
  return countsVisits(rules) ? { ...cfg, multiUse: true, maxScans: null } : cfg;
}

/** Concrete validity instants from the config's offsets + the item's window. */
function computeWindow(
  cfg: QrTicketConfig,
  startsAt: Date | null,
  endsAt: Date | null,
): { validFrom: Date | null; validUntil: Date | null } {
  const validFrom =
    cfg.validFromOffsetMin != null && startsAt
      ? new Date(startsAt.getTime() - cfg.validFromOffsetMin * 60_000)
      : null; // null = valid as soon as issued
  const validUntil = endsAt
    ? new Date(endsAt.getTime() + (cfg.validUntilOffsetMin ?? 0) * 60_000)
    : null;
  return { validFrom, validUntil };
}

function ticketValues(
  cfg: QrTicketConfig,
  base: Pick<NewQrTicket, 'tenantId' | 'bookingId' | 'userMembershipId' | 'itemType' | 'label'>,
  startsAt: Date | null,
  endsAt: Date | null,
): NewQrTicket {
  return {
    ...base,
    code: newCode(),
    ...computeWindow(cfg, startsAt, endsAt),
    multiUse: cfg.multiUse,
    maxScans: cfg.multiUse ? cfg.maxScans : null,
  };
}

/**
 * Mint QR tickets for a confirmed booking (idempotent: an existing ticket for
 * the booking short-circuits, so webhook replays and double hooks are safe).
 * Pass the surrounding tx when calling from inside one (the payment-captured
 * handler confirms the booking in its own tx; a plain `db` read there would
 * not see the uncommitted row).
 *
 * A booking can legitimately own several ticket rows (one per seat / per
 * arena), so idempotency can't be a DB-level unique constraint on booking_id.
 * Instead we lock the booking row for the whole check-then-insert below —
 * same FOR UPDATE pattern as refund_service's double-refund guard — so two
 * concurrent calls for the same booking (a client-retried confirm, a webhook
 * replay racing the inline path) can't both pass the "no tickets yet" check.
 * When called with the default `db` (no surrounding tx) we open one here so
 * the lock is actually held across the check and the insert.
 */
export async function issueQrTicketsForBooking(
  bookingId: string,
  dbx: Database = db,
): Promise<QrTicket[]> {
  if (dbx === db) {
    return db.transaction((tx) => issueQrTicketsForBookingLocked(bookingId, tx));
  }
  return issueQrTicketsForBookingLocked(bookingId, dbx);
}

async function issueQrTicketsForBookingLocked(
  bookingId: string,
  dbx: Database,
): Promise<QrTicket[]> {
  const [booking] = await dbx
    .select()
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1)
    .for('update');
  if (!booking || booking.status !== 'confirmed') return [];

  // Idempotent on the passes that stand or were spent: a retried capture must
  // not mint a second entry after check-in. Only revoked passes are forgotten,
  // so a rescheduled booking (old passes revoked) gets fresh ones over the new
  // span.
  const existing = await dbx
    .select()
    .from(qrTickets)
    .where(and(eq(qrTickets.bookingId, bookingId), inArray(qrTickets.status, ['active', 'used'])));
  // A membership purchase can hold several passes, each issued (idempotently)
  // on its own: a retry after a partial failure must go on to the rest.
  if (existing.length > 0 && booking.itemType !== 'membership') return existing;

  switch (booking.itemType) {
    case 'slot':
      return issueForSlotBooking(booking, dbx);
    case 'event':
      return issueForEventBooking(booking, dbx);
    case 'membership': {
      const umIds = await resolveUserMembershipIds(booking, dbx);
      if (umIds.length === 0) {
        logger.warn({ bookingId }, 'qr_ticket_membership_booking_without_user_membership');
        return [];
      }
      const issued: QrTicket[] = [];
      for (const umId of umIds) {
        issued.push(...(await issueQrTicketsForUserMembership(umId, { bookingId }, dbx)));
      }
      return issued;
    }
    default:
      return [];
  }
}

/** One ticket per arena in the booking, valid over that arena's booked span. */
async function issueForSlotBooking(booking: Booking, dbx: Database): Promise<QrTicket[]> {
  const raw = await dbx.execute<Record<string, unknown>>(sql`
    select a.id                       as arena_id,
           a.name                     as arena_name,
           a.qr_ticket_config         as cfg,
           min(lower(s.time_range))   as start_at,
           max(upper(s.time_range))   as end_at
    from slots s
    join arenas a on a.id = s.arena_id
    where s.booking_id = ${booking.id}
      and s.deleted_at is null
    group by a.id, a.name, a.qr_ticket_config
  `);
  const groups = raw as unknown as Record<string, unknown>[];

  const values: NewQrTicket[] = [];
  for (const g of groups) {
    const cfg = g['cfg'] as QrTicketConfig | null;
    if (!cfg?.enabled) continue;
    values.push(
      ticketValues(
        cfg,
        {
          tenantId: booking.tenantId,
          bookingId: booking.id,
          userMembershipId: null,
          itemType: 'slot',
          label: g['arena_name'] as string,
        },
        new Date(g['start_at'] as string),
        new Date(g['end_at'] as string),
      ),
    );
  }
  if (values.length === 0) return [];
  return dbx.insert(qrTickets).values(values).returning();
}

/**
 * One ticket per seat: a line of quantity 3 mints 3 individually-scannable QRs.
 * Each line resolves its rules from the purchased tier's qr_ticket_config when
 * set, else the event's (null = inherit; a tier config with enabled:false
 * turns QR off for that tier alone, and a tier can enable QR even when the
 * event-level config is off).
 */
async function issueForEventBooking(booking: Booking, dbx: Database): Promise<QrTicket[]> {
  const eventId = (booking.itemData?.['eventId'] as string | undefined) ?? null;
  if (!eventId) return [];
  const [ev] = await dbx.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!ev) return [];
  const eventCfg = ev.qrTicketConfig;

  const raw = await dbx.execute<Record<string, unknown>>(sql`
    select ebt.quantity as quantity, t.id as tier_id, t.qr_ticket_config as tier_cfg,
           t.starts_at as tier_starts_at, t.ends_at as tier_ends_at,
           -- Door staff see the sub-event first: two sub-events may each sell "Adult".
           coalesce((select g->>'name' || ' · ' from events e, jsonb_array_elements(e.tier_groups) g
                      where e.id = t.event_id and g->>'key' = t.group_key limit 1), '') || t.name as tier_name
    from event_booking_tickets ebt
    join event_ticket_tiers t on t.id = ebt.tier_id
    where ebt.booking_id = ${booking.id}
    order by t.sort_order, t.name
  `);
  const lines = raw as unknown as Record<string, unknown>[];

  const values: NewQrTicket[] = [];
  for (const line of lines) {
    const cfg = (line['tier_cfg'] as QrTicketConfig | null) ?? eventCfg;
    if (!cfg?.enabled) continue;
    const quantity = Number(line['quantity']);
    const tierName = line['tier_name'] as string;
    // A tier with its own times (a sub-event at 9am) admits for those, not
    // the whole event.
    const window = tierWindow(
      { startsAt: asDate(line['tier_starts_at']), endsAt: asDate(line['tier_ends_at']) },
      ev,
    );
    for (let i = 1; i <= quantity; i++) {
      values.push({
        ...ticketValues(
          cfg,
          {
            tenantId: booking.tenantId,
            bookingId: booking.id,
            userMembershipId: null,
            itemType: 'event',
            label: quantity > 1 ? `${tierName} · ${i} of ${quantity}` : tierName,
          },
          window.startsAt,
          window.endsAt,
        ),
        eventTierId: line['tier_id'] as string,
      });
    }
  }
  if (values.length === 0) return [];
  return dbx.insert(qrTickets).values(values).returning();
}

/**
 * Move a court pass onto the court and time its booking has now. Rescheduling
 * replaces only live passes, so one that was spent when the booking moved
 * still names the old court and time when undoCheckIn puts it back.
 */
async function moveSlotPassToBooking(tx: Database, bookingId: string, ticketId: string): Promise<void> {
  const raw = await tx.execute<Record<string, unknown>>(sql`
    select a.name                     as arena_name,
           a.qr_ticket_config         as cfg,
           min(lower(s.time_range))   as start_at,
           max(upper(s.time_range))   as end_at
    from slots s
    join arenas a on a.id = s.arena_id
    where s.booking_id = ${bookingId}
      and s.deleted_at is null
    group by a.id, a.name, a.qr_ticket_config
  `);
  // A rescheduled booking is on one court (reschedule_service).
  const at = (raw as unknown as Record<string, unknown>[])[0];
  if (!at) return;
  const cfg = at['cfg'] as QrTicketConfig | null;
  await tx
    .update(qrTickets)
    .set({
      label: at['arena_name'] as string,
      ...computeWindow(
        // A court that hands out no passes has no rules to go by: good until
        // the booking ends.
        cfg?.enabled
          ? cfg
          : { enabled: true, multiUse: false, maxScans: null, validFromOffsetMin: null, validUntilOffsetMin: null },
        asDate(at['start_at']),
        asDate(at['end_at']),
      ),
    })
    .where(eq(qrTickets.id, ticketId));
}

/** A timestamp column read through raw SQL: a Date, an ISO string, or null. */
function asDate(v: unknown): Date | null {
  if (v == null) return null;
  return v instanceof Date ? v : new Date(String(v));
}

/**
 * Move the validity window of an event's standing passes to match the
 * event's and its tiers' current times, after an approved change moved them.
 * Each pass is re-timed by the rules it was issued under: its tier's QR
 * config, else the event's. Passes that predate the tier link (no
 * `event_tier_id`) follow the event's window. Spent passes move along with
 * the live ones, so one that undoCheckIn puts back admits at the right time;
 * only revoked passes keep theirs.
 */
export async function rewindowEventPasses(
  tx: Database,
  eventId: string,
): Promise<void> {
  const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!ev) return;
  const raw = await tx.execute<Record<string, unknown>>(sql`
    select q.id as id, t.qr_ticket_config as tier_cfg, t.starts_at as tier_starts_at, t.ends_at as tier_ends_at
    from qr_tickets q
    join bookings b on b.id = q.booking_id
    left join event_ticket_tiers t on t.id = q.event_tier_id
    where q.item_type = 'event'
      and q.status in ('active', 'used')
      and b.item_data->>'eventId' = ${eventId}
  `);
  for (const row of raw as unknown as Record<string, unknown>[]) {
    const cfg = (row['tier_cfg'] as QrTicketConfig | null) ?? ev.qrTicketConfig;
    if (!cfg?.enabled) continue;
    const window = tierWindow(
      { startsAt: asDate(row['tier_starts_at']), endsAt: asDate(row['tier_ends_at']) },
      ev,
    );
    await tx
      .update(qrTickets)
      .set(computeWindow(cfg, window.startsAt, window.endsAt))
      .where(eq(qrTickets.id, row['id'] as string));
  }
}

/**
 * The passes a membership booking paid for, in the order bought. Each pass
 * points at its booking; a booking from before that link is resolved the old
 * way, to its one pass.
 */
async function resolveUserMembershipIds(booking: Booking, dbx: Database): Promise<string[]> {
  const linked = await dbx
    .select({ id: userMemberships.id })
    .from(userMemberships)
    .where(eq(userMemberships.bookingId, booking.id))
    .orderBy(userMemberships.createdAt, userMemberships.id);
  if (linked.length > 0) return linked.map((r) => r.id);
  const one = await resolveUserMembershipId(booking, dbx);
  return one ? [one] : [];
}

/**
 * Find the user_membership a membership booking paid for. Newer bookings carry
 * it in item_data; older paid ones are reachable via the stitched payment row.
 */
async function resolveUserMembershipId(booking: Booking, dbx: Database): Promise<string | null> {
  const direct = (booking.itemData?.['userMembershipId'] as string | undefined) ?? null;
  if (direct) return direct;
  const [byPayment] = await dbx
    .select({ id: userMemberships.id })
    .from(userMemberships)
    .innerJoin(payments, eq(payments.id, userMemberships.paymentId))
    .where(eq(payments.bookingId, booking.id))
    .limit(1);
  return byPayment?.id ?? null;
}

/**
 * Mint the QR ticket for a membership purchase (idempotent per
 * user_membership). Used directly by the free-purchase path (no bookings row)
 * and via `issueQrTicketsForBooking` for paid ones.
 *
 * Unlike bookings, a user_membership owns at most one ticket, so this is
 * additionally backed by a DB-level partial unique index (see migration
 * 0031) — but we still lock the row for the check-then-insert so a race
 * fails closed as a safe no-op read instead of a thrown unique-violation.
 */
export async function issueQrTicketsForUserMembership(
  userMembershipId: string,
  opts: { bookingId?: string | null } = {},
  dbx: Database = db,
): Promise<QrTicket[]> {
  if (dbx === db) {
    return db.transaction((tx) => issueQrTicketsForUserMembershipLocked(userMembershipId, opts, tx));
  }
  return issueQrTicketsForUserMembershipLocked(userMembershipId, opts, dbx);
}

async function issueQrTicketsForUserMembershipLocked(
  userMembershipId: string,
  opts: { bookingId?: string | null },
  dbx: Database,
): Promise<QrTicket[]> {
  await dbx
    .select({ id: userMemberships.id })
    .from(userMemberships)
    .where(eq(userMemberships.id, userMembershipId))
    .limit(1)
    .for('update');

  const existing = await dbx
    .select()
    .from(qrTickets)
    .where(eq(qrTickets.userMembershipId, userMembershipId));
  if (existing.length > 0) return existing;

  const [row] = await dbx
    .select({
      um: userMemberships,
      m: memberships,
      tierName: membershipTiers.name,
      tierCfg: membershipTiers.qrTicketConfig,
    })
    .from(userMemberships)
    .innerJoin(memberships, eq(memberships.id, userMemberships.membershipId))
    .leftJoin(membershipTiers, eq(membershipTiers.id, userMemberships.membershipTierId))
    .where(eq(userMemberships.id, userMembershipId))
    .limit(1);
  if (!row) return [];
  // The purchased tier's config wins over the plan's (null = inherit; a tier
  // config with enabled:false turns QR off for that tier alone).
  const cfg = membershipPassConfig(row.tierCfg ?? row.m.qrTicketConfig, row.um.passRules);
  if (!cfg || row.um.status !== 'active') return [];

  return dbx
    .insert(qrTickets)
    .values(
      ticketValues(
        cfg,
        {
          tenantId: row.m.tenantId,
          bookingId: opts.bookingId ?? null,
          userMembershipId,
          itemType: 'membership',
          label: row.tierName ? `${row.m.name} — ${row.tierName}` : row.m.name,
        },
        row.um.startsAt,
        row.um.endsAt,
      ),
    )
    .returning();
}

/**
 * Re-derive a membership pass's validity window after the membership's dates
 * change.
 *
 * A pass stores its own `valid_from` / `valid_until`, computed once at issue,
 * and the door scan reads those — not the membership row. So extending a
 * member's dates without this left their pass expiring on the old date: the
 * customer saw an active membership while the door turned them away.
 *
 * A cancelled member's pass is left alone: cancelling does not revoke it, so
 * moving its window here would hand a live pass to someone who is no longer a
 * member. A revoked pass is left alone for the same reason.
 */
export async function refreshQrWindowForUserMembership(
  userMembershipId: string,
  dbx: Database = db,
): Promise<void> {
  const [row] = await dbx
    .select({
      um: userMemberships,
      planCfg: memberships.qrTicketConfig,
      tierCfg: membershipTiers.qrTicketConfig,
    })
    .from(userMemberships)
    .innerJoin(memberships, eq(memberships.id, userMemberships.membershipId))
    .leftJoin(membershipTiers, eq(membershipTiers.id, userMemberships.membershipTierId))
    .where(eq(userMemberships.id, userMembershipId))
    .limit(1);
  if (!row || row.um.status === 'cancelled') return;
  // Same precedence as issuance: the tier's config wins over the plan's.
  const base = row.tierCfg ?? row.planCfg;
  const cfg = membershipPassConfig(base, row.um.passRules) ?? base;
  if (!cfg) return;

  const { validFrom, validUntil } = computeWindow(cfg, row.um.startsAt, row.um.endsAt);
  await dbx
    .update(qrTickets)
    .set({ validFrom, validUntil })
    .where(
      and(
        eq(qrTickets.userMembershipId, userMembershipId),
        sql`${qrTickets.status} <> 'revoked'`,
      ),
    );
}

/**
 * Revoke a member's pass when their membership is cancelled.
 *
 * Keyed on the user_membership rather than a booking: a free membership's pass
 * has no booking behind it, so the booking-keyed revoke never reached it and a
 * cancelled member kept getting through the door until the pass's end date.
 */
export async function revokeQrTicketsForUserMembership(
  userMembershipId: string,
  dbx: Database = db,
): Promise<void> {
  await dbx
    .update(qrTickets)
    .set({ status: 'revoked' })
    .where(and(eq(qrTickets.userMembershipId, userMembershipId), eq(qrTickets.status, 'active')));
}

/**
 * Undo that revoke when a cancelled member is reactivated, so the member the
 * partner just restored isn't still turned away at the door. Only revoked
 * passes come back; a used-up single-use pass stays used.
 */
export async function restoreQrTicketsForUserMembership(
  userMembershipId: string,
  dbx: Database = db,
): Promise<void> {
  await dbx
    .update(qrTickets)
    .set({ status: 'active' })
    .where(and(eq(qrTickets.userMembershipId, userMembershipId), eq(qrTickets.status, 'revoked')));
}

/** Revoke any still-active tickets of a cancelled booking. */
export async function revokeQrTicketsForBooking(
  bookingId: string,
  dbx: Database = db,
): Promise<void> {
  await dbx
    .update(qrTickets)
    .set({ status: 'revoked' })
    .where(and(eq(qrTickets.bookingId, bookingId), eq(qrTickets.status, 'active')));
}

/** Revoke any still-active tickets issued for a cancelled event's bookings. */
export async function revokeQrTicketsForEvent(eventId: string, dbx: Database = db): Promise<void> {
  const eventBookings = await dbx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.itemType, 'event'), sql`${bookings.itemData}->>'eventId' = ${eventId}`));
  const bookingIds = eventBookings.map((b) => b.id);
  if (bookingIds.length === 0) return;

  await dbx
    .update(qrTickets)
    .set({ status: 'revoked' })
    .where(and(inArray(qrTickets.bookingId, bookingIds), eq(qrTickets.status, 'active')));
}

// ── Validation (door scan) ───────────────────────────────────────────────────

export type QrScanOutcome =
  | 'valid'
  | 'not_found'
  | 'revoked'
  | 'expired'
  | 'not_yet_valid'
  | 'already_used'
  // The member's own access rules turned them away (lib/pass_rules.ts).
  | PassRefusal;

/** What door staff sees after a scan — enough to admit or turn away. */
export interface QrScanTicket {
  id: string;
  itemType: string;
  label: string | null;
  bookingId: string | null;
  customerName: string | null;
  validFrom: string | null;
  validUntil: string | null;
  multiUse: boolean;
  maxScans: number | null;
  scanCount: number;
  firstScannedAt: string | null;
  lastScannedAt: string | null;
  status: string;
  /**
   * For a booking's pass: how many passes the booking holds (revoked ones
   * aside) and how many are still to come after this scan, so the door can
   * offer the rest of a party. Null for a membership pass.
   */
  bookingPasses: { total: number; waiting: number } | null;
  /** The zone a booking's pass is used in: its event's, else its venue's. */
  tz: string | null;
  /** A member's pass with access rules: what door staff need to see. */
  pass: QrScanPass | null;
}

/** Where a member's pass stands, as of this scan. */
export interface QrScanPass {
  /** The tier's note for door staff: "Check student ID, ages 15–24". */
  doorNote: string | null;
  /** The pass has not started: its clock begins at the first check-in. */
  awaitingStart: boolean;
  /** This scan started the pass's clock. */
  startedNow: boolean;
  /** When the pass ends (its use-by date while it waits to start). */
  endsAt: string;
  visitsUsed: number;
  /** A punch pass: the visits it was sold with. */
  visitsTotal: number | null;
  visitsThisWeek: number;
  visitsPerWeek: number | null;
}

export interface QrScanResult {
  outcome: QrScanOutcome;
  ticket: QrScanTicket | null;
}

/** One pass of a booking, as door staff pick from them. Never its code. */
export interface BookingPass {
  id: string;
  /** "Gold", "Bronze · 2 of 2", an arena name. */
  label: string | null;
  /** active | used | revoked */
  status: string;
  multiUse: boolean;
  maxScans: number | null;
  scanCount: number;
  lastScannedAt: string | null;
  validFrom: string | null;
  validUntil: string | null;
  /** The friend who accepted this ticket ("Share booking"), by first name only,
   *  null when they gave none. Null = not shared, or not accepted yet. */
  sharedWith: { name: string | null } | null;
}

/**
 * The passes a booking holds, in the order they were issued, so door staff
 * can check in a whole party at once or pick who is here. Tenant-scoped: a
 * booking of another organisation lists nothing. Revoked passes are left
 * out (a cancelled or reissued seat is nobody's entry), and the codes are
 * never returned — they are the credential, and each pass is checked in by
 * its id instead (`{ ticketId }`).
 */
export async function listPassesForBooking(tenantId: string, bookingId: string): Promise<BookingPass[]> {
  return (await listPassesForBookings(tenantId, [bookingId])).get(bookingId) ?? [];
}

/**
 * The same passes for many bookings at once, keyed by booking id, for the lists
 * the desk searches by name: a row can then say how many tickets it holds and
 * which are good right now. A booking with no live or spent pass has no entry.
 */
export async function listPassesForBookings(
  tenantId: string,
  bookingIds: readonly string[],
): Promise<Map<string, BookingPass[]>> {
  const out = new Map<string, BookingPass[]>();
  if (bookingIds.length === 0) return out;
  const rows = await db
    .select({ ticket: qrTickets, friendId: users.id, friendName: users.displayName })
    .from(qrTickets)
    // At most one share per ticket is not withdrawn, so this adds no rows.
    .leftJoin(
      bookingTicketShares,
      and(eq(bookingTicketShares.qrTicketId, qrTickets.id), isNull(bookingTicketShares.withdrawnAt)),
    )
    .leftJoin(users, eq(users.id, bookingTicketShares.claimedByUserId))
    .where(
      and(
        eq(qrTickets.tenantId, tenantId),
        inArray(qrTickets.bookingId, [...bookingIds]),
        sql`${qrTickets.status} <> 'revoked'`,
      ),
    )
    .orderBy(qrTickets.createdAt, qrTickets.label);
  for (const { ticket, friendId, friendName } of rows) {
    if (!ticket.bookingId) continue;
    const view = bookingPassView(ticket, friendId ? { name: firstNameOf(friendName) } : null);
    const list = out.get(ticket.bookingId);
    if (list) list.push(view);
    else out.set(ticket.bookingId, [view]);
  }
  return out;
}

/** A booking, and the tickets on it that the friend searched for holds. */
export interface FriendTickets {
  bookingId: string;
  ticketIds: string[];
}

/**
 * The tickets held by the friend with this phone number, for a friend at the
 * door who isn't known by name. Only a whole number matches, and the number is
 * never sent back: a friend didn't book here, so the organisation has only
 * what the friend tells its staff. Tickets over for more than a day are left
 * out, so this finds who is at the door and not where somebody has been.
 */
export async function findFriendTicketsByPhone(tenantId: string, phone: string): Promise<FriendTickets[]> {
  const digits = phone.replace(/\D/g, '');
  // The last digits are the same however the number was typed.
  const tail = digits.slice(-7);
  if (tail.length < 7) return [];
  const rows = await db
    .select({ id: qrTickets.id, bookingId: qrTickets.bookingId, phone: users.phoneE164 })
    .from(bookingTicketShares)
    .innerJoin(users, eq(users.id, bookingTicketShares.claimedByUserId))
    .innerJoin(qrTickets, eq(qrTickets.id, bookingTicketShares.qrTicketId))
    .where(
      and(
        eq(qrTickets.tenantId, tenantId),
        isNull(bookingTicketShares.withdrawnAt),
        sql`${qrTickets.status} <> 'revoked'`,
        sql`(${qrTickets.validUntil} is null or ${qrTickets.validUntil} > now() - interval '1 day')`,
        sql`right(${users.phoneE164}, 7) = ${tail}`,
      ),
    )
    .orderBy(qrTickets.createdAt, qrTickets.label);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.bookingId || !r.phone || !isWholeNumber(phone, r.phone)) continue;
    out.set(r.bookingId, [...(out.get(r.bookingId) ?? []), r.id]);
  }
  return [...out].map(([bookingId, ticketIds]) => ({ bookingId, ticketIds }));
}

function bookingPassView(t: QrTicket, sharedWith: BookingPass['sharedWith']): BookingPass {
  return {
    id: t.id,
    label: t.label,
    status: t.status,
    multiUse: t.multiUse,
    maxScans: t.maxScans,
    scanCount: t.scanCount,
    lastScannedAt: t.lastScannedAt?.toISOString() ?? null,
    validFrom: t.validFrom?.toISOString() ?? null,
    validUntil: t.validUntil?.toISOString() ?? null,
    sharedWith,
  };
}

/**
 * What identifies the pass being validated: the scanned `code`, or — when door
 * staff found the person by name instead of scanning — the booking or the
 * user membership the pass was issued for. Partner-facing booking and member
 * rows never carry codes (they are the credential), so a desk lookup has only
 * these ids to offer.
 */
export type QrScanSubject =
  | { code: string }
  | { bookingId: string }
  | { userMembershipId: string }
  // One particular pass of a booking, picked from the list door staff are
  // shown (listPassesForBooking): a party of three can be let in together,
  // or any of them on their own.
  | { ticketId: string };

/**
 * Lock the ticket a subject refers to, tenant-scoped. A code is unique; a
 * booking may own several passes (one per seat / per arena), so it resolves to
 * the first still-active one that is inside its window — a party of three checks
 * in with three picks of the same name, and a morning ticket that has run out
 * does not hide the evening one — and, once none is active, to any of them so the verdict reads
 * `already_used` / `expired` / `revoked` rather than `not_found`. A user
 * membership owns at most one.
 */
async function lockTicketFor(
  tx: Tx,
  tenantId: string,
  subject: QrScanSubject,
): Promise<QrTicket | null> {
  if ('code' in subject) {
    const [t] = await tx
      .select()
      .from(qrTickets)
      .where(eq(qrTickets.code, subject.code))
      .for('update');
    return t && t.tenantId === tenantId ? t : null;
  }
  if ('ticketId' in subject) {
    const [t] = await tx
      .select()
      .from(qrTickets)
      .where(and(eq(qrTickets.tenantId, tenantId), eq(qrTickets.id, subject.ticketId)))
      .for('update');
    return t ?? null;
  }
  const bySubject =
    'bookingId' in subject
      ? eq(qrTickets.bookingId, subject.bookingId)
      : eq(qrTickets.userMembershipId, subject.userMembershipId);
  const [t] = await tx
    .select()
    .from(qrTickets)
    .where(and(eq(qrTickets.tenantId, tenantId), bySubject))
    // An active pass first. Among those: one nobody has scanned that is good
    // right now; then one nobody has scanned that opens later, so an early
    // guest hears "not yet" instead of being let in on someone else's pass;
    // then a scanned one still good (re-entry); then the rest. A
    // multi-use pass stays active after its scan, so without the second key
    // every pick of a party of three would land on the same seat.
    .orderBy(
      sql`case when ${qrTickets.status} = 'active' then 0 else 1 end`,
      sql`case
        when ${qrTickets.validUntil} < now() then 4
        when ${qrTickets.validFrom} > now() then case when ${qrTickets.scanCount} = 0 then 1 else 3 end
        when ${qrTickets.scanCount} = 0 then 0
        else 2
      end`,
      qrTickets.createdAt,
    )
    .limit(1)
    .for('update');
  return t ?? null;
}

/** Lock the member row a scan is about to touch, if it is a member's pass. */
async function lockMemberBehind(tx: Tx, tenantId: string, subject: QrScanSubject): Promise<void> {
  let userMembershipId: string | null = null;
  if ('userMembershipId' in subject) {
    userMembershipId = subject.userMembershipId;
  } else {
    const [t] = await tx
      .select({ userMembershipId: qrTickets.userMembershipId })
      .from(qrTickets)
      .where(
        and(
          eq(qrTickets.tenantId, tenantId),
          'code' in subject
            ? eq(qrTickets.code, subject.code)
            : 'ticketId' in subject
              ? eq(qrTickets.id, subject.ticketId)
              : eq(qrTickets.bookingId, subject.bookingId),
        ),
      )
      .limit(1);
    userMembershipId = t?.userMembershipId ?? null;
  }
  if (!userMembershipId) return;
  await tx
    .select({ id: userMemberships.id })
    .from(userMemberships)
    .where(eq(userMemberships.id, userMembershipId))
    .limit(1)
    .for('update');
}

/** A member's pass that carries access rules, as the check-in needs it. */
interface MemberPass {
  userMembershipId: string;
  rules: NonNullable<typeof userMemberships.$inferSelect.passRules>;
  state: PassState;
  /** The venue's time zone: what "today" and "11 AM" mean for this pass. */
  tz: string;
}

/** Null for a plain membership (no rules), or one that is no longer active. */
async function loadMemberPass(tx: Tx, userMembershipId: string): Promise<MemberPass | null> {
  const [um] = await tx
    .select()
    .from(userMemberships)
    .where(eq(userMemberships.id, userMembershipId))
    .limit(1);
  if (!um || !um.passRules || um.status !== 'active') return null;
  // The plan's venue; a plan sold across the whole organisation goes by the
  // organisation's first venue.
  const raw = await tx.execute<Record<string, unknown>>(sql`
    select coalesce(v.tz_name,
                    (select v2.tz_name from venues v2
                      where v2.tenant_id = m.tenant_id
                      order by v2.created_at asc limit 1)) as tz
      from memberships m
      left join venues v on v.id = m.venue_id
     where m.id = ${um.membershipId}
  `);
  const tz = ((raw as unknown as Record<string, unknown>[])[0]?.['tz'] as string | null) ?? DEFAULT_TZ;
  return {
    userMembershipId: um.id,
    rules: um.passRules,
    state: {
      startsAt: um.startsAt,
      endsAt: um.endsAt,
      activatedAt: um.activatedAt,
      visitsUsed: um.visitsUsed,
      lastVisitOn: um.lastVisitOn,
      weekOf: um.weekOf,
      weekVisits: um.weekVisits,
    },
    tz,
  };
}

/**
 * Write what a successful check-in did to the membership: the visit, and —
 * when it started the clock or spent the last visit — the member's new dates,
 * which the pass's own window then follows. An ended pass is announced by the
 * pass-ended job (membership_end_notice_service.ts), whether it ran out or
 * was used up. Returns true when the dates moved.
 */
async function applyCheckIn(
  tx: Tx,
  ctx: AuditCtx,
  member: MemberPass,
  checked: Extract<CheckInResult, { ok: true }>,
): Promise<boolean> {
  const { next } = checked;
  const moved =
    next.startsAt.getTime() !== member.state.startsAt.getTime() ||
    next.endsAt.getTime() !== member.state.endsAt.getTime();
  if (!moved && !checked.newVisit) return false;
  await tx
    .update(userMemberships)
    .set({
      startsAt: next.startsAt,
      endsAt: next.endsAt,
      activatedAt: next.activatedAt,
      visitsUsed: next.visitsUsed,
      lastVisitOn: next.lastVisitOn,
      weekOf: next.weekOf,
      weekVisits: next.weekVisits,
    })
    .where(eq(userMemberships.id, member.userMembershipId));
  if (moved) await refreshQrWindowForUserMembership(member.userMembershipId, tx);
  if (checked.started) {
    await writeAudit(
      tx,
      ctx,
      'membership.member_started',
      'user_membership',
      member.userMembershipId,
      { startsAt: member.state.startsAt.toISOString(), endsAt: member.state.endsAt.toISOString() },
      { startsAt: next.startsAt.toISOString(), endsAt: next.endsAt.toISOString(), via: 'check_in' },
    );
  }
  return moved;
}

/** The pass as door staff see it: after this scan when it counted, else as it stands. */
function passView(
  member: MemberPass,
  checked: CheckInResult | null,
  consumed: boolean,
  now: Date,
): QrScanPass {
  const applied = consumed && checked?.ok ? checked : null;
  const state = applied ? applied.next : member.state;
  return {
    doorNote: member.rules.doorNote ?? null,
    awaitingStart: awaitingStart(member.rules, state.activatedAt),
    startedNow: applied?.started ?? false,
    endsAt: state.endsAt.toISOString(),
    visitsUsed: state.visitsUsed,
    visitsTotal: member.rules.visits ?? null,
    visitsThisWeek: visitsThisWeek(state, now, member.tz),
    visitsPerWeek: member.rules.visitsPerWeek ?? null,
  };
}

/**
 * Atomic check-and-consume of a pass, tenant-scoped (a code or id from
 * another tenant reads as not_found — no cross-tenant probing). `consume:false`
 * peeks without spending a scan. Single-use tickets flip to `used` on their
 * first valid scan; capped multi-use ones when the cap is reached. A bare
 * string is the scanned code; see [QrScanSubject] for the desk-lookup forms.
 */
export async function validateQrTicket(
  ctx: AuditCtx,
  subject: string | QrScanSubject,
  opts: { consume?: boolean } = {},
): Promise<QrScanResult> {
  const consume = opts.consume ?? true;
  const by: QrScanSubject = typeof subject === 'string' ? { code: subject } : subject;

  return db.transaction(async (tx) => {
    // The member row is locked before its pass, the order updateMember and
    // issuance take them in, since a check-in may move the member's dates.
    if (consume) await lockMemberBehind(tx, ctx.tenantId, by);
    const t = await lockTicketFor(tx, ctx.tenantId, by);
    if (!t) return { outcome: 'not_found', ticket: null };

    const now = new Date();
    let outcome: QrScanOutcome = 'valid';
    if (t.status === 'revoked') outcome = 'revoked';
    else if (t.status === 'used') outcome = 'already_used';
    else if (t.validFrom && now < t.validFrom) outcome = 'not_yet_valid';
    else if (t.validUntil && now > t.validUntil) outcome = 'expired';
    else if (t.multiUse && t.maxScans != null && t.scanCount >= t.maxScans)
      outcome = 'already_used';

    // A member's pass answers to the tier's access rules as well: the day,
    // the hour, the visits left. Checked on a peek too, so door staff see the
    // refusal before spending anything.
    const member = t.userMembershipId ? await loadMemberPass(tx, t.userMembershipId) : null;
    let checked: CheckInResult | null = null;
    if (member && outcome === 'valid') {
      checked = checkIn(member.rules, member.state, now, member.tz);
      if (!checked.ok) outcome = checked.refusal;
    }

    let updated = t;
    if (outcome === 'valid' && consume) {
      const nextCount = t.scanCount + 1;
      const exhausted = !t.multiUse || (t.maxScans != null && nextCount >= t.maxScans);
      const [u] = await tx
        .update(qrTickets)
        .set({
          scanCount: nextCount,
          firstScannedAt: t.firstScannedAt ?? now,
          lastScannedAt: now,
          status: exhausted ? 'used' : 'active',
        })
        .where(eq(qrTickets.id, t.id))
        .returning();
      updated = u ?? t;

      await writeAudit(tx, ctx, 'qr_ticket.scanned', 'qr_ticket', t.id, null, {
        outcome,
        scanCount: nextCount,
        bookingId: t.bookingId,
        // How the pass was found: a scan / typed code, or a desk lookup.
        via:
          'code' in by ? 'code' : 'ticketId' in by ? 'ticket' : 'bookingId' in by ? 'booking' : 'membership',
      });

      // The visit is counted on the member's row; starting the clock or
      // spending the last visit also moves the pass's own window.
      if (member && checked?.ok && (await applyCheckIn(tx, ctx, member, checked))) {
        const [again] = await tx.select().from(qrTickets).where(eq(qrTickets.id, t.id)).limit(1);
        updated = again ?? updated;
      }
    }

    // Who the ticket belongs to, for the door-staff card.
    let customerName: string | null = null;
    if (t.bookingId) {
      const [b] = await tx
        .select({ customerName: bookings.customerName })
        .from(bookings)
        .where(eq(bookings.id, t.bookingId))
        .limit(1);
      customerName = b?.customerName ?? null;
    }
    if (!customerName && t.userMembershipId) {
      // A member with a Circls account has a display name; one added at the
      // desk (`addExternalMember`) has no user row and carries the name
      // staff typed instead.
      const raw = await tx.execute<Record<string, unknown>>(sql`
        select coalesce(u.display_name, um.external_name) as display_name
        from user_memberships um
        left join users u on u.id = um.user_id
        where um.id = ${t.userMembershipId}
        limit 1
      `);
      const rows = raw as unknown as Record<string, unknown>[];
      customerName = (rows[0]?.['display_name'] as string | null) ?? null;
    }

    let bookingPasses: { total: number; waiting: number } | null = null;
    let tz: string | null = null;
    if (t.bookingId) {
      const zone = await tx.execute<Record<string, unknown>>(sql`
        select coalesce(e.tz_name, v.tz_name) as tz
        from bookings b
        left join events e on b.item_type = 'event' and e.id::text = b.item_data->>'eventId'
        left join venues v on v.id = b.venue_id
        where b.id = ${t.bookingId}
      `);
      tz = ((zone as unknown as Record<string, unknown>[])[0]?.['tz'] as string | null) ?? null;
      const [counts] = await tx
        .select({
          total: sql<number>`count(*)::int`,
          waiting: sql<number>`(count(*) filter (where ${qrTickets.status} = 'active' and ${qrTickets.scanCount} = 0))::int`,
        })
        .from(qrTickets)
        .where(
          and(
            eq(qrTickets.tenantId, ctx.tenantId),
            eq(qrTickets.bookingId, t.bookingId),
            sql`${qrTickets.status} <> 'revoked'`,
          ),
        );
      bookingPasses = { total: counts?.total ?? 0, waiting: counts?.waiting ?? 0 };
    }

    return {
      outcome,
      ticket: {
        id: updated.id,
        itemType: updated.itemType,
        label: updated.label,
        bookingId: updated.bookingId,
        customerName,
        validFrom: updated.validFrom?.toISOString() ?? null,
        validUntil: updated.validUntil?.toISOString() ?? null,
        multiUse: updated.multiUse,
        maxScans: updated.maxScans,
        scanCount: updated.scanCount,
        firstScannedAt: updated.firstScannedAt?.toISOString() ?? null,
        lastScannedAt: updated.lastScannedAt?.toISOString() ?? null,
        status: updated.status,
        pass: member ? passView(member, checked, consume, now) : null,
        bookingPasses,
        tz,
      },
    };
  });
}

/**
 * Take back a pass's last check-in, made by mistake: the scan is returned, a
 * spent pass is live again, and the audit log keeps both the check-in and who
 * undid it.
 *
 * `scanCount` is the count the caller was looking at. A pass that has moved on
 * since (a double click, a second device, the guest really arriving) is left
 * alone with a 409, so one mistake never costs two scans.
 *
 * Event and court passes only: a member's check-in also counts a visit and may
 * start or end the pass, and what those were before is not kept.
 */
export async function undoCheckIn(
  ctx: AuditCtx,
  ticketId: string,
  scanCount: number,
): Promise<BookingPass> {
  return db.transaction(async (tx) => {
    const mine = and(eq(qrTickets.tenantId, ctx.tenantId), eq(qrTickets.id, ticketId));
    const [found] = await tx.select().from(qrTickets).where(mine).limit(1);
    if (!found) throw new NotFound('Ticket not found', 'qr_ticket_not_found');
    if (found.itemType === 'membership' || found.userMembershipId || !found.bookingId) {
      throw new Conflict(
        'A membership check-in can’t be undone',
        'check_in_undo_unsupported',
      );
    }

    // Cancelling revokes only live passes, so a spent one stays spent. Undoing
    // it must not hand a live pass to a cancelled booking or event. Both are
    // locked before the pass, the order cancelling takes them in.
    const [booking] = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, found.bookingId))
      .limit(1)
      .for('update');
    if (!booking || booking.status === 'cancelled') {
      throw new Conflict('This booking was cancelled', 'booking_cancelled');
    }
    const eventId =
      booking.itemType === 'event'
        ? ((booking.itemData?.['eventId'] as string | undefined) ?? null)
        : null;
    if (eventId) {
      const [ev] = await tx
        .select({ status: events.status })
        .from(events)
        .where(eq(events.id, eventId))
        .limit(1)
        .for('share');
      if (ev?.status === 'cancelled') {
        throw new Conflict('This event was cancelled', 'event_cancelled');
      }
    }

    const [t] = await tx.select().from(qrTickets).where(mine).for('update');
    if (!t || t.status === 'revoked') {
      throw new Conflict('This ticket was cancelled', 'qr_ticket_revoked');
    }
    if (t.scanCount === 0) {
      throw new Conflict('This ticket isn’t checked in', 'not_checked_in');
    }
    if (t.scanCount !== scanCount) {
      throw new Conflict(
        'This ticket’s check-ins have changed. Refresh and try again.',
        'check_in_changed',
      );
    }

    const nextCount = t.scanCount - 1;
    let lastScannedAt: Date | null = null;
    if (nextCount > 0) {
      // When the scan before this one was made, from its audit row.
      const [previous] = await tx
        .select({ at: auditLog.createdAt })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.tenantId, ctx.tenantId),
            eq(auditLog.entityId, t.id),
            eq(auditLog.action, 'qr_ticket.scanned'),
            sql`${auditLog.after}->>'scanCount' = ${String(nextCount)}`,
          ),
        )
        .orderBy(desc(auditLog.createdAt))
        .limit(1);
      lastScannedAt = previous?.at ?? t.firstScannedAt;
    }
    await tx
      .update(qrTickets)
      .set({
        scanCount: nextCount,
        firstScannedAt: nextCount === 0 ? null : t.firstScannedAt,
        lastScannedAt,
        status: 'active',
      })
      .where(eq(qrTickets.id, t.id));
    // A spent court pass sat out a reschedule; an event's passes are kept in
    // step as its times change (rewindowEventPasses).
    const movedAt = (booking.itemData?.['lastReschedule'] as { at?: string } | undefined)?.at;
    if (
      booking.itemType === 'slot' &&
      t.status === 'used' &&
      movedAt &&
      t.lastScannedAt &&
      new Date(movedAt) > t.lastScannedAt
    ) {
      await moveSlotPassToBooking(tx, booking.id, t.id);
    }

    await writeAudit(
      tx,
      ctx,
      'qr_ticket.check_in_undone',
      'qr_ticket',
      t.id,
      { scanCount: t.scanCount, lastScannedAt: t.lastScannedAt?.toISOString() ?? null },
      { scanCount: nextCount, bookingId: t.bookingId },
    );
    const [after] = await tx.select().from(qrTickets).where(eq(qrTickets.id, t.id)).limit(1);
    const [holder] = await tx
      .select({ name: users.displayName })
      .from(bookingTicketShares)
      .innerJoin(users, eq(users.id, bookingTicketShares.claimedByUserId))
      .where(and(eq(bookingTicketShares.qrTicketId, t.id), isNull(bookingTicketShares.withdrawnAt)))
      .limit(1);
    return bookingPassView(after!, holder ? { name: firstNameOf(holder.name) } : null);
  });
}

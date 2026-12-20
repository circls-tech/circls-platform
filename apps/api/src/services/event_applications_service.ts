/**
 * Applications to attend an invite-only event whose `entryMode` is
 * 'application'. Someone applies (one application per event), the organiser
 * approves or declines it, and an approved applicant may then book like anyone
 * else: approval books nothing, takes no money and holds no spot. Organisers
 * may change a decision later; tickets already booked are untouched by it.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  eventApplications,
  type EventApplication,
  type EventApplicationAnswer,
  type EventApplicationStatus,
} from '../db/schema/event_applications.js';
import {
  events,
  type Event,
  type EventApplicationQuestion,
} from '../db/schema/events.js';
import { writeAudit, type AuditCtx } from '../lib/audit.js';
import { Conflict, NotFound } from '../lib/errors.js';
import {
  checkAnswers,
  isChoiceQuestionType,
  type RegistrationAnswerInput,
  type RegistrationQuestionInput,
} from './event_registration_questions_service.js';
import { onApplicationDecided, onApplicationReceived } from './notification_hooks.js';

/** Most applications one read returns; those still waiting come first. */
const MAX_LISTED = 1000;

/**
 * The questions as stored on the event. One that keeps its wording keeps its
 * id, so a form someone already has open still submits after another question
 * was edited.
 */
export function applicationQuestionsFrom(
  input: RegistrationQuestionInput[],
  existing: EventApplicationQuestion[] = [],
): EventApplicationQuestion[] {
  const free = [...existing];
  return input.map((q) => {
    const i = free.findIndex((e) => e.label === q.label);
    const kept = i >= 0 ? free.splice(i, 1)[0] : undefined;
    return {
      id: kept?.id ?? randomUUID(),
      label: q.label,
      type: q.type,
      required: q.required,
      options: isChoiceQuestionType(q.type) ? (q.options ?? []) : null,
    };
  });
}

/** True while the event is on sale and takes applications. */
function takesApplications(
  ev: Pick<Event, 'status' | 'visibility' | 'entryMode' | 'endsAt'>,
): boolean {
  return (
    ev.status === 'published' &&
    ev.visibility === 'access_code' &&
    ev.entryMode === 'application' &&
    (ev.endsAt == null || ev.endsAt > new Date())
  );
}

/** What an applicant sees of their own application. */
export interface MyEventApplication {
  id: string;
  status: EventApplicationStatus;
  answers: EventApplicationAnswer[];
  createdAt: string;
  decidedAt: string | null;
}

function toMine(a: EventApplication): MyEventApplication {
  return {
    id: a.id,
    status: a.status,
    answers: a.answers,
    createdAt: a.createdAt.toISOString(),
    decidedAt: a.decidedAt?.toISOString() ?? null,
  };
}

export async function findMyApplication(
  eventId: string,
  userId: string,
): Promise<MyEventApplication | null> {
  const row = await db.query.eventApplications.findFirst({
    where: and(eq(eventApplications.eventId, eventId), eq(eventApplications.userId, userId)),
  });
  return row ? toMine(row) : null;
}

/** Whether the organiser approved this person for this event. */
export async function isApprovedApplicant(eventId: string, userId: string): Promise<boolean> {
  return (await findMyApplication(eventId, userId))?.status === 'approved';
}

/**
 * Apply to attend. The caller has already checked the event is one customers
 * can see (consumer_service.applyToEvent). 409s on an event that doesn't take
 * applications and on a second application.
 */
export async function submitApplication(
  eventId: string,
  userId: string,
  answers: RegistrationAnswerInput[],
): Promise<MyEventApplication> {
  const row = await db.transaction(async (tx) => {
    // Shared lock: the questions answered are the ones the event asks now.
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).limit(1).for('share');
    if (!ev) throw new NotFound('Event not found', 'event_not_found');
    if (!takesApplications(ev)) {
      throw new Conflict('This event isn’t taking applications', 'event_not_taking_applications');
    }
    const [inserted] = await tx
      .insert(eventApplications)
      .values({
        eventId,
        tenantId: ev.tenantId,
        userId,
        answers: checkAnswers(ev.applicationQuestions, answers),
      })
      .onConflictDoNothing({ target: [eventApplications.eventId, eventApplications.userId] })
      .returning();
    if (!inserted) {
      throw new Conflict('You’ve already applied to this event', 'event_application_exists');
    }
    return inserted;
  });
  await onApplicationReceived(row.id);
  return toMine(row);
}

/** An application as the organiser reviews it. */
export interface EventApplicationRow {
  id: string;
  status: EventApplicationStatus;
  name: string | null;
  email: string | null;
  phone: string | null;
  answers: EventApplicationAnswer[];
  /** They hold a confirmed booking for this event. */
  booked: boolean;
  createdAt: string;
  decidedAt: string | null;
}

export interface EventApplicationList {
  rows: EventApplicationRow[];
  counts: Record<EventApplicationStatus, number>;
}

/** Everyone who applied to the event: those waiting first, then newest first. */
export async function listEventApplications(
  tenantId: string,
  eventId: string,
): Promise<EventApplicationList> {
  const [rows, counted] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`
      select a.id, a.status, a.answers::text as answers, a.created_at, a.decided_at,
             u.display_name, u.email, u.phone_e164,
             exists (
               select 1 from bookings b
                where b.tenant_id = a.tenant_id
                  and b.item_type = 'event'
                  and b.item_data->>'eventId' = a.event_id::text
                  and b.customer_user_id = a.user_id
                  and b.status = 'confirmed'
             ) as booked
        from event_applications a
        join users u on u.id = a.user_id
       where a.tenant_id = ${tenantId} and a.event_id = ${eventId}
       order by (a.status = 'pending') desc, a.created_at desc, a.id desc
       limit ${MAX_LISTED}
    `),
    db
      .select({ status: eventApplications.status, n: sql<number>`count(*)::int` })
      .from(eventApplications)
      .where(and(eq(eventApplications.tenantId, tenantId), eq(eventApplications.eventId, eventId)))
      .groupBy(eventApplications.status),
  ]);
  const counts = { pending: 0, approved: 0, declined: 0 };
  for (const c of counted) counts[c.status] = c.n;
  return {
    counts,
    rows: (rows as unknown as Record<string, unknown>[]).map((r) => ({
      id: r['id'] as string,
      status: r['status'] as EventApplicationStatus,
      name: (r['display_name'] as string | null) ?? null,
      email: (r['email'] as string | null) ?? null,
      phone: (r['phone_e164'] as string | null) ?? null,
      answers: JSON.parse(r['answers'] as string) as EventApplicationAnswer[],
      booked: Boolean(r['booked']),
      createdAt: new Date(r['created_at'] as string).toISOString(),
      decidedAt: r['decided_at'] ? new Date(r['decided_at'] as string).toISOString() : null,
    })),
  };
}

/**
 * Approve or decline applications, and tell each person whose status changed.
 * Ids of other events, and applications already in that status, are skipped.
 * 409 once the event no longer takes applications: the answer would no longer
 * let anyone in.
 */
export async function decideApplications(
  ctx: AuditCtx,
  eventId: string,
  ids: string[],
  decision: 'approved' | 'declined',
): Promise<{ changed: number }> {
  const changed = await db.transaction(async (tx) => {
    const [ev] = await tx
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.tenantId, ctx.tenantId)))
      .limit(1)
      .for('share');
    if (!ev) throw new NotFound('Event not found', 'event_not_found');
    if (!takesApplications(ev)) {
      throw new Conflict('This event isn’t taking applications', 'event_not_taking_applications');
    }
    const rows = await tx
      .update(eventApplications)
      .set({ status: decision, decidedAt: new Date(), decidedByUserId: ctx.actorUserId })
      .where(
        and(
          eq(eventApplications.eventId, eventId),
          inArray(eventApplications.id, ids),
          ne(eventApplications.status, decision),
        ),
      )
      .returning({ id: eventApplications.id });
    if (rows.length > 0) {
      await writeAudit(tx, ctx, `event.applications_${decision}`, 'event', eventId, null, {
        applicationIds: rows.map((r) => r.id),
      });
    }
    return rows.map((r) => r.id);
  });
  for (const id of changed) await onApplicationDecided(id);
  return { changed: changed.length };
}

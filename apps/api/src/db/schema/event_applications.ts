import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, updatedAt, uuidPk } from './_columns.js';
import { events } from './events.js';
import { tenants } from './tenants.js';
import { users } from './users.js';

export type EventApplicationStatus = 'pending' | 'approved' | 'declined';

/** An answer as given, with the question's wording at the time. */
export interface EventApplicationAnswer {
  questionId: string;
  label: string;
  answer: string;
}

/**
 * Someone's request to attend an invite-only event whose `entryMode` is
 * 'application': one per person per event. Approval lets them book; it books
 * nothing and holds no spot.
 */
export const eventApplications = pgTable(
  'event_applications',
  {
    id: uuidPk(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    status: text('status').$type<EventApplicationStatus>().notNull().default('pending'),
    answers: jsonb('answers').$type<EventApplicationAnswer[]>().notNull().default([]),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => ({
    eventUserUq: uniqueIndex('event_applications_event_user_uq').on(t.eventId, t.userId),
    userIdx: index('event_applications_user_idx').on(t.userId),
  }),
);

export type EventApplication = typeof eventApplications.$inferSelect;

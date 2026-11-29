import { type SQL, sql } from 'drizzle-orm';

/**
 * How a membership purchase is named wherever one line has to stand for it:
 * the confirmation email, the partner's payout line, the activity feed.
 *
 * A purchase of one pass is its tier (`single`, whatever the caller already
 * selects for it). A purchase of several says what it holds —
 * "3 × Day Pass, 1 × Monthly" — because naming only the first pass would file
 * the whole payment under one tier.
 *
 * @param bookingId SQL for the booking's id, table-qualified (`b.id`): it is
 *   read inside subqueries over user_memberships.
 * @param single    SQL for the tier name of a one-pass purchase.
 */
export function purchaseTiersSql(bookingId: SQL, single: SQL): SQL {
  return sql`(case when (select count(*) from user_memberships pt_n
                          where pt_n.booking_id = ${bookingId}) > 1
                   then (select string_agg(pt_g.n || ' × ' || pt_g.name, ', ' order by pt_g.name)
                           from (select count(*)::text as n, coalesce(pt_t.name, 'Pass') as name
                                   from user_memberships pt_um
                                   left join membership_tiers pt_t on pt_t.id = pt_um.membership_tier_id
                                  where pt_um.booking_id = ${bookingId}
                                  group by coalesce(pt_t.name, 'Pass')) pt_g)
                   else ${single}
              end)`;
}

/**
 * The end of a purchase's validity when every pass in it ends together, else
 * null: a day pass bought with a monthly has no single window to print.
 *
 * @param bookingId SQL for the booking's id, table-qualified.
 * @param single    SQL for the end of the purchase's (first) pass.
 */
export function purchaseEndsAtSql(bookingId: SQL, single: SQL): SQL {
  return sql`(case when (select count(distinct pe.ends_at) from user_memberships pe
                          where pe.booking_id = ${bookingId}) > 1
                   then null
                   else ${single}
              end)`;
}

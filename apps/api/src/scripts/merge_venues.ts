/**
 * Merge two venue records that are the same real place (see
 * services/venue_merge_service.ts for what moves and what it refuses).
 *
 * Usage:
 *   Dev:  DATABASE_URL=… pnpm merge:venues <retireVenueId> <keepVenueId> [--actor you@example.com] [--widen-coupons] [--apply]
 *   Prod: node dist/scripts/merge_venues.js <retireVenueId> <keepVenueId> [--actor you@example.com] [--widen-coupons] [--apply]
 *
 * Without --apply it only reports what would move. A venue-wide coupon at
 * either venue would cover the combined one, so --apply also needs
 * --widen-coupons when there are any: agree that with the partner first.
 * Rename the surviving venue and tidy its tags from the partner portal afterwards.
 */
import { eq } from 'drizzle-orm';
import { closeDb, db } from '../db/client.js';
import { users } from '../db/schema/users.js';
import { mergeVenues } from '../services/venue_merge_service.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const actorAt = args.indexOf('--actor');
  const actorEmail = actorAt >= 0 ? args[actorAt + 1]?.toLowerCase() : undefined;
  const [fromId, intoId] = args.filter((a) => UUID.test(a));
  if (!fromId || !intoId || (actorAt >= 0 && !actorEmail)) {
    process.stderr.write('Usage: merge_venues <retireVenueId> <keepVenueId> [--actor <email>] [--widen-coupons] [--apply]\n');
    process.exitCode = 1;
    return;
  }

  let actorUserId: string | null = null;
  if (actorEmail) {
    const [actor] = await db.select({ id: users.id }).from(users).where(eq(users.email, actorEmail)).limit(1);
    if (!actor) throw new Error(`No user has the email ${actorEmail}`);
    actorUserId = actor.id;
  }

  const r = await mergeVenues({
    fromId,
    intoId,
    actorUserId,
    dryRun: !apply,
    widenCoupons: args.includes('--widen-coupons'),
  });
  process.stdout.write(
    [
      `Retire: ${r.from.name} (${r.from.id})`,
      `Keep:   ${r.into.name} (${r.into.id})`,
      ...Object.entries(r.moved).map(([what, n]) => `  ${what}: ${n}`),
      ...(r.widenedCoupons.length > 0
        ? [
            'Venue coupons that will cover the combined venue (--apply needs --widen-coupons):',
            ...r.widenedCoupons.map((c) => `  ${c.code} (${c.status}), today for ${c.venue} only`),
          ]
        : []),
      r.applied ? 'Merged.' : 'Nothing changed. Run again with --apply to merge.',
      '',
    ].join('\n'),
  );
}

main()
  .catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  })
  .finally(() => closeDb());

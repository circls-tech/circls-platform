import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { venues } from '../db/schema/venues.js';

/**
 * The venue to file a new row under: `venueId`, or the one it was merged into.
 *
 * Call it inside the transaction that writes the row, just before the write.
 * A form opened before a merge, or a checkout racing one, still names the
 * retired venue; its share lock waits for a merge in progress and then reads
 * the outcome, and makes a merge that starts later wait for this row and move
 * it. Without it the row would stay with a venue that is closed for good.
 */
export async function currentVenueId<T extends string | null | undefined>(
  tx: Pick<typeof db, 'select'>,
  venueId: T,
): Promise<T> {
  if (!venueId) return venueId;
  const [row] = await tx
    .select({ id: sql<string>`coalesce(${venues.mergedIntoVenueId}, ${venues.id})` })
    .from(venues)
    .where(eq(venues.id, venueId))
    .for('key share');
  return (row?.id ?? venueId) as T;
}

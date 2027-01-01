import { sql, type SQL } from 'drizzle-orm';
import { escapeLike, phoneQueryVariants } from './customers_service.js';

/** Finding one customer in a capped list. */
export interface CustomerSearch {
  /** Part of a name or, with `contacts`, of an email or phone number. */
  q: string;
  /** Match contact details too. Off for someone who may not see them, or the
   *  search would confirm what the list hides. */
  contacts: boolean;
}

/** ` and (…)` matching `search` against the given columns; nothing without one. */
export function customerSearch(
  search: CustomerSearch | undefined,
  columns: { names: SQL[]; contacts: SQL[] },
): SQL {
  const q = search?.q.trim();
  if (!search || !q) return sql``;
  const like = `%${escapeLike(q)}%`;
  const matches = [...columns.names, ...(search.contacts ? columns.contacts : [])].map(
    (c) => sql`${c} ilike ${like}`,
  );
  // A number is found however either side was punctuated.
  if (search.contacts) {
    for (const digits of phoneQueryVariants(q)) {
      for (const c of columns.contacts) {
        matches.push(sql`regexp_replace(${c}, '\\D', '', 'g') like ${`%${digits}%`}`);
      }
    }
  }
  return sql` and (${sql.join(matches, sql` or `)})`;
}

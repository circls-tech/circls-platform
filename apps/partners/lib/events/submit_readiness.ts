/**
 * Whether the New event form holds enough to go to review as it stands, so it
 * can offer "Submit for review" beside "Save draft" instead of sending the
 * organiser to the event's page for a second click. Mirrors what the API asks
 * of an event before review (`eventMissingFrom` in events_service.ts): dates,
 * a location and at least one ticket tier.
 */

export type SubmitMissing = 'dates' | 'location' | 'tiers';

export interface CreateFormState {
  /** A weekly series: its dates come from the recurrence, not the two fields. */
  weekly: boolean;
  /** The last date of a weekly series ('' until picked). */
  weeklyUntil: string;
  /** `datetime-local` values, '' when not set. */
  startsAtLocal: string;
  endsAtLocal: string;
  scope: 'venue' | 'standalone';
  venueId: string;
  /** The standalone address fields, as typed. */
  address: readonly string[];
  /** Ticket tiers that have a name. */
  namedTiers: number;
}

/** What the form still lacks before it can be submitted, in the order it asks for them. */
export function missingToSubmit(f: CreateFormState): SubmitMissing[] {
  const missing: SubmitMissing[] = [];
  const hasDates = f.weekly
    ? f.weeklyUntil.trim() !== ''
    : // `datetime-local` strings sort as the instants they name.
      f.startsAtLocal !== '' && f.endsAtLocal !== '' && f.startsAtLocal < f.endsAtLocal;
  if (!hasDates) missing.push('dates');
  const hasLocation = f.scope === 'venue' ? f.venueId !== '' : f.address.some((part) => part.trim() !== '');
  if (!hasLocation) missing.push('location');
  if (f.namedTiers === 0) missing.push('tiers');
  return missing;
}

const WORDS: Record<SubmitMissing, string> = {
  dates: 'a start and an end time',
  location: 'a location',
  tiers: 'a ticket tier',
};

/** "a start and an end time, a location and a ticket tier"; null when nothing is missing. */
export function missingWords(missing: readonly SubmitMissing[]): string | null {
  if (missing.length === 0) return null;
  const words = missing.map((m) => WORDS[m]);
  if (words.length === 1) return words[0]!;
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

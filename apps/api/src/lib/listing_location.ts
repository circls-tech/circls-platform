/**
 * Whether a listing says where it is. One definition for venues and events
 * (and whatever else gets a location), so "has an address" means the same
 * thing wherever a listing is checked.
 */

/** The parts of an address that don't say where it is: what the place is
 *  called, and the country the portal's form starts on. */
const NOT_AN_ADDRESS = ['placeName', 'country'];

/** Whether a freeform address says where to go, beyond a name and a country. */
export function hasStreetOrCity(addressJson: Record<string, unknown> | null | undefined): boolean {
  return Object.entries(addressJson ?? {}).some(
    ([k, v]) => !NOT_AN_ADDRESS.includes(k) && v != null && v !== '',
  );
}

/** What a venue still lacks before Circls can review it. */
export type VenueMissing = 'street' | 'city';

const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/**
 * A venue needs a street line and a city: they are what customers are shown.
 * A map pin doesn't stand in for the street, because a typed city alone gets
 * one too (the geocoder's city centre) and the two can't be told apart later.
 * Venues older than the structured columns carry theirs in `addressJson`.
 */
export function venueMissing(v: {
  addressLine1?: string | null | undefined;
  city?: string | null | undefined;
  addressJson?: Record<string, unknown> | null | undefined;
}): VenueMissing[] {
  const missing: VenueMissing[] = [];
  if (!filled(v.addressLine1) && !filled(v.addressJson?.['line1'])) missing.push('street');
  if (!filled(v.city) && !filled(v.addressJson?.['city'])) missing.push('city');
  return missing;
}

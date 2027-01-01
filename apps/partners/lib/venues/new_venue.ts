import type { Venue } from '@/lib/api/types';
import { orgLocationStart, type AddressDraft } from '@/lib/events/location';

/**
 * What a venue needs before Circls can review it, as the API decides it
 * (`venueMissing` in apps/api/src/lib/listing_location.ts). A venue added
 * without them is saved as a draft.
 */
export type VenueMissingKey = 'street' | 'city';

export function venueAddressMissing(a: Pick<AddressDraft, 'line1' | 'city'>): VenueMissingKey[] {
  return [
    ...(a.line1.trim() ? [] : (['street'] as const)),
    ...(a.city.trim() ? [] : (['city'] as const)),
  ];
}

/**
 * What an edit in the venue's address fields changes, given the address so
 * far. Two things differ from an event's address, because a venue must have a
 * street and a city and keeps its timezone for good:
 *
 * - A pin the partner placed on the map stays while they type the address, in
 *   whichever order they do it. Picking a suggestion is a new place, so its
 *   pin (or none) replaces theirs.
 * - The timezone follows the country, unless the partner set another one.
 */
export function venueAddressEdit(
  current: AddressDraft,
  patch: Partial<AddressDraft>,
): Partial<AddressDraft> {
  const next = { ...patch };
  const picked = 'pickedName' in patch;
  if (!picked && patch.coords === null && current.coords?.placed) delete next.coords;
  if (patch.country && patch.country !== current.country && patch.tz === undefined) {
    if (current.tz === orgLocationStart(current.country).tz) next.tz = orgLocationStart(patch.country).tz;
  }
  return next;
}

/** Two pins closer than this are taken for one building or its grounds. */
const SAME_PLACE_M = 150;

function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Case, punctuation and spacing aside: "15N, Ambazari Road" = "15n ambazari road". */
const plain = (s: string | null | undefined): string =>
  (s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** "The Crib" and "The Crib Bouldering": one name is the other, or begins it.
 *  A name of a few letters ("The", mid-typing) begins too many to mean much. */
function similarName(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 5) return a !== '' && a === b;
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

type ExistingVenue = Pick<
  Venue,
  'id' | 'name' | 'status' | 'lat' | 'lng' | 'addressLine1' | 'city' | 'coordsPlaceId'
>;

/**
 * The organisation's venues that look like the place being added: the same
 * spot on the map, the same street address, or a name that begins the same in
 * the same city. Only a prompt, so it may be wrong: two floors of one building
 * can be two venues. Closed and rejected venues are left out, since nothing
 * can be added to one.
 *
 * Pins are compared only when both venues have a street address. A city typed
 * alone is pinned to the middle of the city, where every such venue would match.
 */
export function venuesAtSamePlace<V extends ExistingVenue>(
  a: Pick<AddressDraft, 'placeName' | 'line1' | 'city' | 'coords'>,
  venues: readonly V[] | undefined,
): V[] {
  const name = plain(a.placeName);
  const street = plain(a.line1);
  const city = plain(a.city);
  return (venues ?? []).filter((v) => {
    if (v.status === 'suspended' || v.status === 'rejected') return false;
    const theirStreet = plain(v.addressLine1);
    if (a.coords && v.lat != null && v.lng != null && street && theirStreet) {
      if (metresBetween(a.coords, { lat: v.lat, lng: v.lng }) <= SAME_PLACE_M) return true;
    }
    const theirCity = plain(v.city);
    const sameCity = city !== '' && city === theirCity;
    if (sameCity && street !== '' && street === theirStreet) return true;
    // With no city on either side yet, the name alone is worth a prompt.
    return (sameCity || !city || !theirCity) && similarName(name, plain(v.name));
  });
}

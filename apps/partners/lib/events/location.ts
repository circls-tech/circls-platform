import { defaultTzForCountry } from '@/lib/countries';
import type { PinCoords } from '@/lib/map_view';
import { termsCountryFor } from '@/lib/terms/constants';

/**
 * Where an event happens, as the event forms hold it: at one of the
 * organisation's venues, or at a place of its own ("a different location").
 * New event, Edit event and Request changes all share it, through
 * components/EventLocationField.
 */
export type LocationScope = 'venue' | 'standalone';

/** The fields of an event's own location. */
export interface AddressDraft {
  /** What attendees know the place as: "Futala Lake amphitheatre". */
  placeName: string;
  /** The name an address pick last filled in there, to tell it from one the
   *  partner typed. Never saved with the event. */
  pickedName?: string | null;
  line1: string;
  line2: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  tz: string;
  /** Never shown as numbers: an address pick or a pin on the map sets it. */
  coords: PinCoords | null;
}

export const DEFAULT_TZ = 'Asia/Kolkata';

/** The country and timezone an organisation's events start in; India's time
 *  when it has no country on file. */
export function orgLocationStart(country: string | null | undefined): { country: string; tz: string } {
  const served = termsCountryFor(country);
  return { country: served ?? '', tz: served ? defaultTzForCountry(served) : DEFAULT_TZ };
}

export function blankAddress(start: { country?: string; tz?: string } = {}): AddressDraft {
  return {
    placeName: '',
    line1: '',
    line2: '',
    city: '',
    state: '',
    pincode: '',
    country: start.country ?? '',
    tz: start.tz ?? DEFAULT_TZ,
    coords: null,
  };
}

/** An organisation with no venues has nothing to pick, so it goes straight to the address. */
export function effectiveScope(
  scope: LocationScope,
  venues: readonly unknown[] | undefined,
): LocationScope {
  return venues?.length === 0 ? 'standalone' : scope;
}

const JSON_KEYS = ['placeName', 'line1', 'line2', 'city', 'state', 'pincode', 'country'] as const;

/** The `addressJson` the API stores: trimmed, blank fields left out. */
export function addressJsonFrom(a: AddressDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of JSON_KEYS) {
    const value = a[key].trim();
    if (value) out[key] = value;
  }
  return out;
}

/** Whether it says where to go: an address or a pin. A name for the place, or
 *  the country the form starts on, doesn't. */
export function hasLocation(a: AddressDraft): boolean {
  return (
    a.coords !== null ||
    Object.keys(addressJsonFrom(a)).some((k) => k !== 'placeName' && k !== 'country')
  );
}

/** Whether nothing has been entered, the country the form starts on aside. */
export function isBlankAddress(a: AddressDraft): boolean {
  return !a.placeName.trim() && !hasLocation(a);
}

/** How long a Google pin may be handed to a venue as if fetched just now. */
const FRESH_PIN_MS = 24 * 60 * 60 * 1000;

/**
 * The venue to create when "Save as one of your org's venues" is ticked.
 * Google's coordinates may be kept 30 days from when it returned them, and a
 * new venue starts that clock afresh, so an older Google pin (a duplicated
 * event's, say) is left out and the API looks the address up again.
 */
export function venueInputFrom(a: AddressDraft, now: Date = new Date()) {
  const { placeId, fetchedAt } = a.coords ?? {};
  const age = fetchedAt ? now.getTime() - new Date(fetchedAt).getTime() : Infinity;
  const pin = a.coords && (!placeId || age < FRESH_PIN_MS) ? a.coords : null;
  const text = (key: string, value: string) => (value.trim() ? { [key]: value.trim() } : {});
  return {
    name: a.placeName.trim(),
    tzName: a.tz.trim() || DEFAULT_TZ,
    ...text('addressLine1', a.line1),
    ...text('addressLine2', a.line2),
    ...text('city', a.city),
    ...text('state', a.state),
    ...text('postalCode', a.pincode),
    ...text('country', a.country),
    ...(pin
      ? { lat: pin.lat, lng: pin.lng, ...(pin.placeId ? { coordsPlaceId: pin.placeId } : {}) }
      : {}),
  };
}

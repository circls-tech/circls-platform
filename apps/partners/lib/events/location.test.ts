import { describe, expect, it } from 'vitest';
import {
  addressJsonFrom,
  blankAddress,
  effectiveScope,
  hasLocation,
  isBlankAddress,
  orgLocationStart,
  venueInputFrom,
  type AddressDraft,
} from './location';

const lake: AddressDraft = {
  ...blankAddress({ country: 'India' }),
  placeName: ' Futala Lake amphitheatre ',
  line1: 'Futala Road',
  city: 'Nagpur',
  pincode: '440001',
};

describe('an event’s own location', () => {
  it('stores what was typed, trimmed, and leaves blanks out', () => {
    expect(addressJsonFrom(lake)).toEqual({
      placeName: 'Futala Lake amphitheatre',
      line1: 'Futala Road',
      city: 'Nagpur',
      pincode: '440001',
      country: 'India',
    });
    expect(addressJsonFrom(blankAddress())).toEqual({});
  });

  it('never stores which name a pick filled in', () => {
    expect(addressJsonFrom({ ...lake, pickedName: 'Futala Lake' })).toEqual(addressJsonFrom(lake));
  });

  it('starts in the organisation’s own country and time', () => {
    expect(orgLocationStart('India')).toEqual({ country: 'India', tz: 'Asia/Kolkata' });
    const us = orgLocationStart('USA');
    expect(us.country).toBe('USA');
    expect(us.tz).toMatch(/^(America\/|Pacific\/Honolulu)/);
    expect(orgLocationStart(null)).toEqual({ country: '', tz: 'Asia/Kolkata' });
  });

  it('does not take a place name or the starting country for an address', () => {
    expect(hasLocation({ ...blankAddress({ country: 'India' }), placeName: 'The lake' })).toBe(false);
    expect(isBlankAddress(blankAddress({ country: 'India' }))).toBe(true);
    const pinned = { ...blankAddress({ country: 'India' }), coords: { lat: 21.15, lng: 79.04 } };
    expect(hasLocation(pinned)).toBe(true);
    expect(isBlankAddress(pinned)).toBe(false);
    expect(isBlankAddress({ ...blankAddress(), placeName: 'The lake' })).toBe(false);
    expect(hasLocation({ ...blankAddress(), city: 'Nagpur' })).toBe(true);
  });

  it('goes straight to the address for an organisation with no venues', () => {
    expect(effectiveScope('venue', [])).toBe('standalone');
    expect(effectiveScope('venue', [{}])).toBe('venue');
    // Still loading: don't jump to the address and back.
    expect(effectiveScope('venue', undefined)).toBe('venue');
  });
});

describe('saving the place as a venue', () => {
  const now = new Date('2026-12-18T10:00:00Z');

  it('uses the venue’s own field names', () => {
    expect(venueInputFrom(lake, now)).toEqual({
      name: 'Futala Lake amphitheatre',
      tzName: 'Asia/Kolkata',
      addressLine1: 'Futala Road',
      city: 'Nagpur',
      postalCode: '440001',
      country: 'India',
    });
  });

  it('keeps a pin the partner placed, and a Google pin just picked', () => {
    expect(venueInputFrom({ ...lake, coords: { lat: 21.15, lng: 79.04 } }, now)).toMatchObject({
      lat: 21.15,
      lng: 79.04,
    });
    const google = { lat: 21.15, lng: 79.04, placeId: 'g-1', fetchedAt: '2026-12-18T09:00:00Z' };
    expect(venueInputFrom({ ...lake, coords: google }, now)).toMatchObject({
      lat: 21.15,
      coordsPlaceId: 'g-1',
    });
  });

  it('drops an older Google pin, so its 30 days don’t restart', () => {
    for (const fetchedAt of ['2026-12-01T09:00:00Z', null]) {
      const input = venueInputFrom(
        { ...lake, coords: { lat: 21.15, lng: 79.04, placeId: 'g-1', fetchedAt } },
        now,
      );
      expect(input).not.toHaveProperty('lat');
      expect(input).not.toHaveProperty('coordsPlaceId');
    }
  });
});

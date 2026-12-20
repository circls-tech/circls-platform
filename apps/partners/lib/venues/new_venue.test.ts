import { describe, expect, it } from 'vitest';
import { blankAddress } from '@/lib/events/location';
import { venueAddressMissing, venuesAtSamePlace } from './new_venue';

const courts = {
  id: 'courts',
  name: 'The Crib Pickleball',
  status: 'active' as const,
  lat: 21.130542,
  lng: 79.047639,
  addressLine1: '15N Ambazari Road',
  city: 'Nagpur',
};
const adding = (over: Partial<ReturnType<typeof blankAddress>>) => ({ ...blankAddress(), ...over });
const ids = (a: ReturnType<typeof adding>, venues = [courts]) => venuesAtSamePlace(a, venues).map((v) => v.id);

describe('venueAddressMissing', () => {
  it('asks for the street and the city', () => {
    expect(venueAddressMissing(adding({ placeName: 'The Crib' }))).toEqual(['street', 'city']);
    expect(venueAddressMissing(adding({ line1: '15N Ambazari Road', city: 'Nagpur' }))).toEqual([]);
    expect(venueAddressMissing(adding({ line1: ' ', city: 'Nagpur' }))).toEqual(['street']);
  });
});

describe('venuesAtSamePlace', () => {
  it('matches a pin in the same building, whatever it is called', () => {
    const coords = { lat: 21.130461, lng: 79.047746 };
    expect(ids(adding({ placeName: 'Wall', line1: 'Ambazari', coords }))).toEqual(['courts']);
    expect(ids(adding({ placeName: 'Wall', line1: 'Ambazari', coords: { lat: 21.14, lng: 79.0477 } }))).toEqual([]);
  });

  it('matches the same street address, however it was typed', () => {
    expect(ids(adding({ placeName: 'Wall', line1: '15n, ambazari road', city: 'nagpur' }))).toEqual(['courts']);
    expect(ids(adding({ placeName: 'Wall', line1: '15N Ambazari Road', city: 'Pune' }))).toEqual([]);
  });

  it('matches a name that begins the same, in the same city or with none given', () => {
    expect(ids(adding({ placeName: 'The Crib' }))).toEqual(['courts']);
    expect(ids(adding({ placeName: 'The Crib', city: 'Nagpur' }))).toEqual(['courts']);
    expect(ids(adding({ placeName: 'The Crib', city: 'Pune' }))).toEqual([]);
    expect(ids(adding({ placeName: 'The Cribbage Club', city: 'Nagpur' }))).toEqual([]);
    expect(ids(adding({ placeName: 'The' }))).toEqual([]);
  });

  it('does not match venues that only share a city-centre pin', () => {
    const centre = { ...courts, name: 'Elsewhere', addressLine1: '' };
    const coords = { lat: centre.lat, lng: centre.lng };
    expect(ids(adding({ placeName: 'Wall', city: 'Nagpur', coords }), [centre])).toEqual([]);
  });

  it('leaves out closed and rejected venues, and a blank form', () => {
    expect(venuesAtSamePlace(adding({ placeName: 'The Crib' }), [{ ...courts, status: 'suspended' as const }])).toEqual([]);
    expect(ids(adding({}))).toEqual([]);
    expect(venuesAtSamePlace(adding({ placeName: 'The Crib' }), undefined)).toEqual([]);
  });
});

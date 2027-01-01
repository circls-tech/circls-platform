import { describe, expect, it } from 'vitest';
import { hasStreetOrCity, venueMissing } from './listing_location.js';

describe('venueMissing', () => {
  it('asks for a street and a city', () => {
    expect(venueMissing({})).toEqual(['street', 'city']);
    expect(venueMissing({ city: 'Nagpur' })).toEqual(['street']);
    expect(venueMissing({ addressLine1: '15N Ambazari Road' })).toEqual(['city']);
    expect(venueMissing({ addressLine1: '15N Ambazari Road', city: 'Nagpur' })).toEqual([]);
  });

  it('does not take blanks for an address', () => {
    expect(venueMissing({ addressLine1: '  ', city: '' })).toEqual(['street', 'city']);
  });

  it('reads an older venue’s unstructured address', () => {
    expect(venueMissing({ addressJson: { line1: '1 Rink Rd', city: 'Pune' } })).toEqual([]);
    expect(venueMissing({ addressJson: { country: 'India' } })).toEqual(['street', 'city']);
  });
});

describe('hasStreetOrCity', () => {
  it('needs more than a name and a country', () => {
    expect(hasStreetOrCity(null)).toBe(false);
    expect(hasStreetOrCity({ placeName: 'The lake', country: 'India' })).toBe(false);
    expect(hasStreetOrCity({ city: 'Nagpur' })).toBe(true);
  });
});

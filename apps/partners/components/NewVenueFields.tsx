'use client';

import Link from 'next/link';
import type { Venue } from '@/lib/api/types';
import type { AddressDraft } from '@/lib/events/location';
import { venueAddressEdit, venuesAtSamePlace } from '@/lib/venues/new_venue';
import { AddressFields } from '@/components/AddressFields';

/**
 * A new venue's name and address, for the Add venue dialog and signup. When it
 * looks like a place the organisation already has, it says so: one building
 * is one venue, with everything sold there on one page.
 */
export function NewVenueFields({
  address,
  onChange,
  venues,
  tenantId,
}: {
  /** The venue's name is its `placeName`, as venueInputFrom reads it. */
  address: AddressDraft;
  onChange: (patch: Partial<AddressDraft>) => void;
  venues: Venue[] | undefined;
  tenantId: string;
}) {
  const same = venuesAtSamePlace(address, venues)[0];
  return (
    // Enter here means "search" or "next", not "save what I have": left to the
    // browser it would submit the form with the address half typed.
    <div
      className="contents"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
    >
      <AddressFields
        address={address}
        onChange={(patch) => onChange(venueAddressEdit(address, patch))}
        nameLabel="Venue name"
        namePlaceholder="e.g. Greenfield Main Campus"
        addressHint="Customers see this on your venue page and get a map link."
        countryHint="Also sets the currency the venue charges in."
      />
      {same && (
        <div
          role="status"
          className="rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <p className="font-semibold">You already have {same.name} here</p>
          <p className="mt-0.5">
            If it&apos;s the same place, add your arena, event or membership to it instead, so
            customers find everything on one page.{' '}
            <Link
              href={`/venues/${same.id}?tenantId=${tenantId}`}
              className="font-medium underline underline-offset-2 hover:no-underline"
            >
              Open {same.name}
            </Link>
          </p>
        </div>
      )}
    </div>
  );
}

'use client';

import type { Venue } from '@/lib/api/types';
import type { AddressDraft, LocationScope } from '@/lib/events/location';
import { venuesAtSamePlace } from '@/lib/venues/new_venue';
import { AddressFields, SwitchLink } from '@/components/AddressFields';

/**
 * Where an event happens. It opens on the organisation's own venues — one
 * card that is also the picker — and a link under it swaps to a place of the
 * event's own: its name, city and address. Switching keeps what was entered
 * on the other side.
 */
export function EventLocationField({
  venues,
  scope,
  onScopeChange,
  venueId,
  onVenueChange,
  address,
  onAddressChange,
  saveAsVenue,
  onSaveAsVenueChange,
}: {
  /** Undefined while loading. */
  venues: Venue[] | undefined;
  scope: LocationScope;
  onScopeChange: (scope: LocationScope) => void;
  /** '' until one is picked. */
  venueId: string;
  onVenueChange: (venueId: string) => void;
  address: AddressDraft;
  onAddressChange: (patch: Partial<AddressDraft>) => void;
  /** "Save as one of your org's venues" — offered only with a handler. */
  saveAsVenue?: boolean;
  onSaveAsVenueChange?: (save: boolean) => void;
}) {
  const sameVenue = venuesAtSamePlace(address, venues)[0];
  return (
    <section aria-labelledby="event-location" className="flex flex-col gap-3">
      <div>
        <h3
          id="event-location"
          className="text-xs font-semibold uppercase tracking-wide text-[#475569]"
        >
          Location
        </h3>
        <p className="mt-0.5 text-sm text-slate-500">Where&apos;s this event happening?</p>
      </div>

      {scope === 'venue' ? (
        <>
          <VenueCard venues={venues} venueId={venueId} onChange={onVenueChange} />
          <SwitchLink onClick={() => onScopeChange('standalone')}>
            Not at your venue? Enter a different location
          </SwitchLink>
        </>
      ) : (
        <>
          {/* Nothing to go back to for an organisation without venues. */}
          {venues?.length !== 0 && (
            <SwitchLink onClick={() => onScopeChange('venue')}>
              At your venue? Pick one of your venues
            </SwitchLink>
          )}
          <AddressFields address={address} onChange={onAddressChange} />
          {onSaveAsVenueChange && (
            <label className="flex cursor-pointer items-start gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 px-4 py-3">
              <input
                type="checkbox"
                checked={Boolean(saveAsVenue)}
                onChange={(e) => onSaveAsVenueChange(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[#17151D]"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-[#0f172a]">
                  Save as one of your org&apos;s venues
                </span>
                <span className="text-xs text-slate-500">
                  Host here often? Next time it&apos;s a one-tap pick instead of typing it again.
                  Circls reviews it like any new venue.
                </span>
              </span>
            </label>
          )}
          {onSaveAsVenueChange && saveAsVenue && sameVenue && (
            <p role="status" className="text-sm text-amber-800">
              You already have {sameVenue.name} here.{' '}
              <button
                type="button"
                onClick={() => {
                  onSaveAsVenueChange(false);
                  onVenueChange(sameVenue.id);
                  onScopeChange('venue');
                }}
                className="font-medium underline underline-offset-2 hover:no-underline"
              >
                Use it for this event
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The chosen venue as a card. A native select is laid invisibly over it, so
 * the whole card opens the list and the keyboard, screen readers and phones
 * get the picker they already know.
 */
function VenueCard({
  venues,
  venueId,
  onChange,
}: {
  venues: Venue[] | undefined;
  venueId: string;
  onChange: (venueId: string) => void;
}) {
  const picked = venues?.find((v) => v.id === venueId);
  return (
    <div className="relative flex items-center gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-4 py-3 transition-colors focus-within:border-[#CDBBF7] focus-within:ring-2 focus-within:ring-[#CDBBF7]/60 hover:border-slate-300">
      <span
        aria-hidden
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
          picked ? 'bg-[#17151D] text-white' : 'bg-slate-100 text-slate-500'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-5 w-5"
        >
          <path d="M3 21h18M5 21V9l7-5 7 5v12M10 21v-6h4v6" />
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-[#0f172a]">
          {picked?.name ?? (venues ? 'Choose a venue' : 'Loading your venues…')}
        </span>
        <span className="block truncate text-xs text-slate-500">
          {picked ? (picked.city ?? '') : 'You can also leave it for later in a draft'}
        </span>
      </span>
      {picked && (
        <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
          Your venue
        </span>
      )}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4 shrink-0 text-slate-600"
        aria-hidden
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
      <select
        aria-label="Venue"
        value={venueId}
        disabled={!venues}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer text-sm opacity-0 disabled:cursor-wait"
      >
        <option value="">Choose a venue…</option>
        {venues?.map((v) => (
          <option key={v.id} value={v.id}>
            {v.city ? `${v.name} — ${v.city}` : v.name}
          </option>
        ))}
      </select>
    </div>
  );
}

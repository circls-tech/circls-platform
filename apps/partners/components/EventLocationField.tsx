'use client';

import { useEffect, useId, useState } from 'react';
import type { AddressSuggestion } from '@/lib/api/geocode';
import type { Venue } from '@/lib/api/types';
import { addressFromSuggestion, placeNameAfterPick } from '@/lib/address_suggestion';
import { SERVED_COUNTRIES } from '@/lib/countries';
import type { AddressDraft, LocationScope } from '@/lib/events/location';
import { AddressAutocomplete } from '@/components/AddressAutocomplete';
import { CityDidYouMean } from '@/components/CityDidYouMean';
import { MapPinPicker } from '@/components/MapPinPicker';
import { Input } from '@/lib/ui';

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
        </>
      )}
    </section>
  );
}

function SwitchLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-fit text-left text-sm font-medium text-slate-700 underline underline-offset-4 hover:text-slate-900"
    >
      {children}
    </button>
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

function AddressFields({
  address,
  onChange,
}: {
  address: AddressDraft;
  onChange: (patch: Partial<AddressDraft>) => void;
}) {
  const countryId = useId();
  // The map opens on request, or by itself once there is a pin to check; it
  // then stays, so editing the address (which lifts the pin) doesn't shut it.
  const [mapOpen, setMapOpen] = useState(address.coords !== null);
  useEffect(() => {
    if (address.coords) setMapOpen(true);
  }, [address.coords]);

  /** A typed change to the address: the pin no longer speaks for it. */
  const edit = (patch: Partial<AddressDraft>) => onChange({ ...patch, coords: null });

  // Set when a pick changed the address but kept the place name that was
  // there: it may belong to the address just replaced. Holds the new place's
  // own name, '' when it has none.
  const [newName, setNewName] = useState<string | null>(null);

  function pick(s: AddressSuggestion) {
    const a = addressFromSuggestion(s);
    const placeName = placeNameAfterPick(address.placeName, address.pickedName ?? null, s);
    const picked = s.name ?? '';
    setNewName(placeName.trim() && placeName !== picked ? picked : null);
    onChange({
      placeName,
      pickedName: s.name ?? null,
      // A place found by name alone has no street: don't say its name twice.
      line1: a.line1 === s.name ? '' : a.line1,
      city: a.city,
      state: a.state,
      pincode: a.postalCode,
      ...(a.country ? { country: a.country } : {}),
      coords: a.coords,
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Input
            label="Place name"
            value={address.placeName}
            maxLength={200}
            onChange={(e) => {
              setNewName(null);
              onChange({ placeName: e.target.value });
            }}
            placeholder="e.g. Futala Lake amphitheatre"
          />
          {newName !== null && (
            <p role="status" className="text-xs text-amber-800">
              The address changed. Is it still called “{address.placeName.trim()}”?{' '}
              <button
                type="button"
                onClick={() => {
                  setNewName(null);
                  onChange({ placeName: newName });
                }}
                className="font-medium underline underline-offset-2 hover:no-underline"
              >
                {newName ? `Use “${newName}”` : 'Clear the name'}
              </button>
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <Input
            label="City"
            value={address.city}
            onChange={(e) => edit({ city: e.target.value })}
            placeholder="e.g. Nagpur"
          />
          <CityDidYouMean
            city={address.city}
            country={address.country || null}
            onPick={(city) => edit({ city })}
          />
        </div>
      </div>

      <AddressAutocomplete
        label="Address"
        value={address.line1}
        onType={(line1) => edit({ line1 })}
        placeholder="Search a place or address, or drop a pin"
        hint="Attendees see this on the event page and get a map link."
        country={address.country || null}
        onSelect={pick}
      />

      {mapOpen ? (
        <MapPinPicker
          coords={address.coords}
          onChange={(coords) => onChange({ coords })}
          city={address.city}
          country={address.country}
        />
      ) : (
        <SwitchLink onClick={() => setMapOpen(true)}>Drop a pin on the map</SwitchLink>
      )}

      <details className="group rounded-[var(--radius)] border border-[#e5e7eb] bg-white">
        <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-2 px-4 py-2.5 text-sm font-medium text-slate-700 hover:text-slate-900">
          More address details
          <span className="text-xs font-normal text-slate-500">
            {[address.state, address.pincode, address.country || 'No country set', address.tz]
              .filter((part) => part.trim())
              .join(' · ')}
          </span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="ml-auto h-4 w-4 shrink-0 self-center text-slate-600 transition-transform group-open:rotate-180"
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>
        <div className="grid grid-cols-1 gap-3 border-t border-[#e5e7eb] p-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Input
              label="Address line 2"
              value={address.line2}
              onChange={(e) => onChange({ line2: e.target.value })}
              placeholder="Optional"
            />
          </div>
          <Input label="State" value={address.state} onChange={(e) => edit({ state: e.target.value })} />
          <Input label="PIN" value={address.pincode} onChange={(e) => edit({ pincode: e.target.value })} />
          <div className="flex flex-col gap-1">
            <label
              htmlFor={countryId}
              className="text-[11px] font-medium uppercase tracking-wide text-[#475569]"
            >
              Country
            </label>
            <select
              id={countryId}
              value={address.country}
              onChange={(e) => edit({ country: e.target.value })}
              className="w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-1.5 text-sm text-[#0f172a] hover:border-slate-300"
            >
              <option value="">Select country…</option>
              {SERVED_COUNTRIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-400">Also sets the currency tickets sell in.</span>
          </div>
          <Input
            label="Timezone"
            value={address.tz}
            onChange={(e) => onChange({ tz: e.target.value })}
            hint="IANA tz, e.g. Asia/Kolkata"
          />
        </div>
      </details>
    </div>
  );
}

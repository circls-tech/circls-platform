'use client';

import { useEffect, useId, useState } from 'react';
import type { AddressSuggestion } from '@/lib/api/geocode';
import { addressFromSuggestion, placeNameAfterPick } from '@/lib/address_suggestion';
import { SERVED_COUNTRIES } from '@/lib/countries';
import type { AddressDraft } from '@/lib/events/location';
import { AddressAutocomplete } from '@/components/AddressAutocomplete';
import { CityDidYouMean } from '@/components/CityDidYouMean';
import { MapPinPicker } from '@/components/MapPinPicker';
import { Input } from '@/lib/ui';

export function SwitchLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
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
 * A place's name and address: search or type it, or drop a pin. Shared by an
 * event's own location and the "add a venue" forms.
 */
export function AddressFields({
  address,
  onChange,
  nameLabel = 'Place name',
  namePlaceholder = 'e.g. Futala Lake amphitheatre',
  addressHint = 'Attendees see this on the event page and get a map link.',
  countryHint = 'Also sets the currency tickets sell in.',
}: {
  address: AddressDraft;
  onChange: (patch: Partial<AddressDraft>) => void;
  nameLabel?: string;
  namePlaceholder?: string;
  addressHint?: string;
  countryHint?: string;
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
            label={nameLabel}
            value={address.placeName}
            maxLength={200}
            onChange={(e) => {
              setNewName(null);
              onChange({ placeName: e.target.value });
            }}
            placeholder={namePlaceholder}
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
        hint={addressHint}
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
            <span className="text-xs text-slate-400">{countryHint}</span>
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

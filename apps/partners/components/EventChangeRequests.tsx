'use client';

import { AddOnsEditor } from '@/components/AddOnsEditor';
import { addOnDraftFromApi, addOnsError, addOnsToPayload, tierKeyOf, type AddOnDraft } from '@/lib/add_ons';
import { type FormEvent, useState } from 'react';
import type { VenueEvent } from '@/lib/api/types';
import {
  useCreateEventChangeRequest,
  useEventChangeRequests,
  useWithdrawEventChangeRequest,
  type EventChangeRequestInput,
} from '@/lib/api/events';
import { useVenues } from '@/lib/api/queries';
import { useCurrency } from '@/lib/currency';
import { useCan } from '@/lib/use_can';
import { useOrg } from '@/lib/org_context';
import { localToTzIso } from '@/lib/time';
import { coordsPlaceIdOf } from '@/lib/map_view';
import { addressDraftFromApi } from '@/lib/events/duplicate';
import {
  addressJsonFrom,
  blankAddress,
  effectiveScope,
  hasLocation,
  orgLocationStart,
  type AddressDraft,
  type LocationScope,
} from '@/lib/events/location';
import { EventLocationField } from '@/components/EventLocationField';
import {
  TiersEditor,
  tierDraftFromApi,
  tiersToChangeRequestPayload,
  type TierDraft,
  tierTimesError,
} from '@/components/TiersEditor';
import { resolveTierGroups, tierGroupDraftsFrom } from '@/lib/tier_groups';
import { Button, Card, Input } from '@/lib/ui';

/** Friendly labels for the patch keys shown in the pending banner. */
const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  startsAt: 'Date & time',
  endsAt: 'Date & time',
  venueId: 'Location',
  addressJson: 'Location',
  lat: 'Location',
  lng: 'Location',
  tzName: 'Location',
  tiers: 'Ticket tiers',
};

function friendlyFields(patch: EventChangeRequestInput): string[] {
  const labels = Object.keys(patch)
    .filter((k) => patch[k as keyof EventChangeRequestInput] !== undefined)
    .map((k) => FIELD_LABELS[k] ?? k);
  return [...new Set(labels)];
}

/** Key-order-independent equality for flat address objects — the stored
 *  addressJson's key order depends on who wrote it, and must not register as
 *  a change by itself. */
function sameAddress(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k] === b[k]);
}

/** Convert a UTC ISO string into a `datetime-local` value in `tzName`. */
function isoToTzLocal(iso: string, tzName: string): string {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tzName,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(iso));
  const [datePart, timePart] = parts.split(', ');
  return `${datePart}T${timePart.slice(0, 5)}`;
}

/**
 * The approval flow for a PUBLISHED event's protected fields — name, date &
 * time, location, and ticket tiers. The partner proposes the change here; it
 * applies only after the circls team approves it. One pending request per
 * event; a pending request can be withdrawn to submit a different one.
 * (The freely-editable live settings live in LiveEventSettings above.)
 */
export function EventChangeRequests({ tenantId, ev }: { tenantId: string; ev: VenueEvent }) {
  const { data: requests } = useEventChangeRequests(tenantId, ev.id);
  const create = useCreateEventChangeRequest(tenantId);
  const withdraw = useWithdrawEventChangeRequest(tenantId);
  const { data: venues } = useVenues(tenantId);
  // Anyone can see where a request stands; only Owners and Managers make or withdraw one.
  const canWrite = useCan('events.write', tenantId);

  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form state, seeded from the event when the form opens.
  const [name, setName] = useState('');
  const [startsAtLocal, setStartsAtLocal] = useState('');
  const [endsAtLocal, setEndsAtLocal] = useState('');
  const [tiers, setTiers] = useState<TierDraft[]>([]);
  const [addOns, setAddOns] = useState<AddOnDraft[]>([]);
  const { tenants } = useOrg();
  const [chosenScope, setScope] = useState<LocationScope>('venue');
  const scope = effectiveScope(chosenScope, venues);
  // '' until a venue is picked.
  const [venueChoice, setVenueChoice] = useState('');
  // The event's own location. Its coordinates are never shown as numbers: an
  // address pick or a map pin sets them, and editing the address clears them,
  // so the server geocodes from the typed address on approval.
  const [address, setAddress] = useState<AddressDraft>(() => blankAddress());

  const subEvents = tierGroupDraftsFrom(ev.tierGroups);
  const pending = requests?.rows.find((r) => r.status === 'pending');
  const latest = requests?.rows[0];

  const currentVenue = ev.venueId ? venues?.find((v) => v.id === ev.venueId) : undefined;
  const eventTz = ev.venueId ? (currentVenue?.tzName ?? 'Asia/Kolkata') : (ev.tzName ?? 'Asia/Kolkata');
  // A venue event's times are read on its venue's clock, known once the
  // venues have loaded; opening the form before would read them as IST.
  const tzKnown = !ev.venueId || Boolean(currentVenue);
  const selectedVenue = venueChoice ? venues?.find((v) => v.id === venueChoice) : undefined;
  const editTz = scope === 'standalone' ? address.tz : (selectedVenue?.tzName ?? 'Asia/Kolkata');

  // Tier prices follow the proposed scope's currency as the form changes.
  const formCurrency = useCurrency({
    venueId: scope === 'venue' ? venueChoice || null : null,
    country: scope === 'standalone' ? address.country || null : null,
  });

  function openForm() {
    if (!tzKnown) return;
    setName(ev.name);
    // Change requests are for published events, which always have dates.
    setStartsAtLocal(ev.startsAt ? isoToTzLocal(ev.startsAt, eventTz) : '');
    setEndsAtLocal(ev.endsAt ? isoToTzLocal(ev.endsAt, eventTz) : '');
    // Keep tier ids so the API updates live tiers in place (sold tickets stay
    // attached); a row added in the editor has no id and becomes a new tier.
    setTiers(ev.tiers.map((t) => tierDraftFromApi(t, eventTz)));
    setAddOns((ev.addOns ?? []).map((a) => addOnDraftFromApi(a, (id) => id)));
    setScope(ev.venueId ? 'venue' : 'standalone');
    setVenueChoice(ev.venueId ?? '');
    // Moving away from a venue starts in its time and the organisation's country.
    setAddress(
      ev.addressJson
        ? addressDraftFromApi(ev)
        : blankAddress({
            country: orgLocationStart(tenants.find((t) => t.id === tenantId)?.country).country,
            tz: eventTz,
          }),
    );
    setError(null);
    setOpen(true);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('The event needs a name.');
      return;
    }
    if (!startsAtLocal || !endsAtLocal) {
      setError('Set a start and end time.');
      return;
    }
    if (tiers.some((t) => !t.name.trim())) {
      setError('Give every ticket tier a name.');
      return;
    }
    const timesErr = tierTimesError(tiers);
    if (timesErr) {
      setError(timesErr);
      return;
    }
    const addOnsErr = addOnsError(addOns);
    if (addOnsErr) {
      setError(addOnsErr);
      return;
    }

    const input: EventChangeRequestInput = {};
    // Compare trimmed-to-trimmed: an event stored with stray whitespace would
    // otherwise look edited the moment the form opens, and submitting sends a
    // request whose only change is invisible to the reviewer.
    if (name.trim() !== ev.name.trim()) input.name = name.trim();

    const startsAt = localToTzIso(startsAtLocal, editTz);
    const endsAt = localToTzIso(endsAtLocal, editTz);
    if (startsAt !== ev.startsAt) input.startsAt = startsAt;
    if (endsAt !== ev.endsAt) input.endsAt = endsAt;

    const originalChoice = ev.venueId ?? '';
    const newChoice = scope === 'venue' ? venueChoice : '';
    const scopeChanged = newChoice !== originalChoice;
    if (scope === 'venue' && !venueChoice) {
      setError('Pick one of your venues, or enter a different location.');
      return;
    }
    if (scope === 'standalone') {
      const addressJson = addressJsonFrom(address);
      const { coords } = address;
      const tz = address.tz.trim();
      if (!hasLocation(address)) {
        setError('Enter the address of the event, or drop a pin on the map.');
        return;
      }
      if (!tz) {
        setError('Enter the timezone of the event’s address.');
        return;
      }
      const addressChanged =
        !sameAddress(addressJson, ev.addressJson ?? {}) || tz !== (ev.tzName ?? '');
      // A map-pin drag moves only `coords`; without this the location patch is
      // dropped and the form wrongly reports that nothing has changed. Cleared
      // coords (null) aren't a change on their own — the server re-geocodes.
      const coordsChanged = coords != null && (coords.lat !== ev.lat || coords.lng !== ev.lng);
      if (scopeChanged || addressChanged || coordsChanged) {
        input.addressJson = addressJson;
        input.tzName = tz;
        if (coords) {
          input.lat = coords.lat;
          input.lng = coords.lng;
          Object.assign(input, coordsPlaceIdOf(coords));
        }
        if (scopeChanged) input.venueId = null;
      }
    } else if (scopeChanged) {
      input.venueId = venueChoice;
    }

    // Sub-events themselves change in the Sub-events panel, straight away;
    // here a tier only picks one of the event's current ones.
    const { keyOf } = resolveTierGroups(subEvents);
    const originalTiers = tiersToChangeRequestPayload(
      ev.tiers.map((t) => tierDraftFromApi(t, eventTz)),
      { tz: eventTz, keyOf },
    ).map(({ groupKey: _g, ...rest }) => rest);
    // A kept tier's sub-event is sent only when it changes here: sub-events
    // move at once in the Sub-events panel, and approving this later must
    // not put the tier back where it was when the request was filed.
    const originalGroup = new Map(ev.tiers.map((t) => [t.id, t.groupKey ?? null]));
    const proposedTiers = tiersToChangeRequestPayload(tiers, { tz: editTz, keyOf }).map((t) => {
      if (!t.id || t.groupKey !== originalGroup.get(t.id)) return t;
      const { groupKey: _same, ...rest } = t;
      return rest;
    });
    if (JSON.stringify(proposedTiers) !== JSON.stringify(originalTiers)) {
      input.tiers = proposedTiers;
    }
    // Add-ons point at tiers by position: in the proposed tiers when those
    // change, else in the current ones.
    const originalAddOns = addOnsToPayload(
      (ev.addOns ?? []).map((a) => addOnDraftFromApi(a, (id) => id)),
      ev.tiers.map((t) => t.id),
    );
    const proposedAddOns = addOnsToPayload(addOns, tiers.map(tierKeyOf));
    // Live tiers keep their ids, so unchanged add-ons need not be re-sent.
    if (JSON.stringify(proposedAddOns) !== JSON.stringify(originalAddOns)) input.addOns = proposedAddOns;

    if (Object.keys(input).length === 0) {
      setError('Nothing has changed.');
      return;
    }

    try {
      await create.mutateAsync({ eventId: ev.id, input });
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // Nothing to see and nothing they could do: no card at all.
  if (!canWrite && !latest) return null;

  return (
    <Card title="Request changes">
      <p className="mb-4 text-xs text-slate-500">
        Submit changes to the name, date &amp; time, location, or ticket tiers here. Circls reviews
        the request unless your organisation has automatic approval enabled, in which case valid
        changes apply immediately. Existing bookings stay protected. One request can await review
        at a time.
      </p>

      {pending && (
        <div className="mb-3 flex flex-col gap-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-amber-800">
            Changes submitted — awaiting circls review:{' '}
            <span className="font-medium">{friendlyFields(pending.patch).join(', ')}</span>
          </p>
          {canWrite && (
            <Button
              variant="secondary"
              size="sm"
              loading={withdraw.isPending}
              onClick={() => {
                setError(null);
                withdraw.mutate(
                  { eventId: ev.id, requestId: pending.id },
                  { onError: (e) => setError((e as Error).message) },
                );
              }}
            >
              Withdraw
            </Button>
          )}
        </div>
      )}

      {!pending && latest?.status === 'rejected' && (
        <p className="mb-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          Your last request ({friendlyFields(latest.patch).join(', ')}) was declined
          {latest.reason ? <>: &ldquo;{latest.reason}&rdquo;</> : '.'}
          {canWrite && ' You can submit a new one.'}
        </p>
      )}

      {!pending && latest?.status === 'approved' && !open && (
        <p className="mb-3 text-xs text-emerald-600">
          Your last request ({friendlyFields(latest.patch).join(', ')}) was approved and applied.
        </p>
      )}

      {error && (
        <p className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      )}

      {canWrite && !pending && !open && (
        <Button variant="secondary" size="sm" disabled={!tzKnown} onClick={openForm}>
          Request changes
        </Button>
      )}

      {!pending && open && (
        <form onSubmit={onSubmit} className="flex max-w-2xl flex-col gap-4">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required />

          <EventLocationField
            venues={venues}
            scope={scope}
            onScopeChange={setScope}
            venueId={venueChoice}
            onVenueChange={setVenueChoice}
            address={address}
            onAddressChange={(patch) => setAddress((a) => ({ ...a, ...patch }))}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={`Starts (${editTz})`}
              type="datetime-local"
              value={startsAtLocal}
              onChange={(e) => setStartsAtLocal(e.target.value)}
              required
            />
            <Input
              label={`Ends (${editTz})`}
              type="datetime-local"
              value={endsAtLocal}
              onChange={(e) => setEndsAtLocal(e.target.value)}
              required
            />
          </div>

          <TiersEditor
            value={tiers}
            onChange={setTiers}
            currency={formCurrency}
            groups={subEvents}
            tz={editTz}
            fixedOrder
          />
          <AddOnsEditor
            value={addOns}
            onChange={setAddOns}
            currency={formCurrency}
            tiers={tiers.map((t, i) => ({ key: tierKeyOf(t, i), name: t.name }))}
            noun="tickets"
          />
          <p className="text-xs text-slate-400">
            Tiers with registrations can&apos;t be removed, and their capacity can&apos;t go below
            tickets already sold. To change their order, use the Tier order and sub-events card: it
            applies straight away.
          </p>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
            {canWrite && (
              <Button type="submit" loading={create.isPending}>
                Submit for approval
              </Button>
            )}
          </div>
        </form>
      )}
    </Card>
  );
}

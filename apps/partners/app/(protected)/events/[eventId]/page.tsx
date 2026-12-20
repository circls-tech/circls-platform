'use client';

import { AddOnList, AddOnsEditor } from '@/components/AddOnsEditor';
import { addOnDraftFromApi, addOnsError, addOnsToPayload, tierKeyOf, type AddOnDraft } from '@/lib/add_ons';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { type FormEvent, useRef, useState } from 'react';
import { useAuth } from '@/lib/firebase/auth_context';
import { useOrg } from '@/lib/org_context';
import { useCan } from '@/lib/use_can';
import { addressDraftFromApi } from '@/lib/events/duplicate';
import {
  useCancelEventSeries,
  useArchiveTenantEvent,
  useCancelTenantEvent,
  useCompleteTenantEvent,
  useReopenTenantEvent,
  useEvent,
  useEventBookings,
  useEventSeries,
  usePublishEventSeries,
  usePublishTenantEvent,
  useUpdateTenantEvent,
} from '@/lib/api/events';
import { useVenues } from '@/lib/api/queries';
import { formatMoney, useCurrency } from '@/lib/currency';
import { coordsPlaceIdOf } from '@/lib/map_view';
import {
  addressJsonFrom,
  blankAddress,
  effectiveScope,
  isBlankAddress,
  orgLocationStart,
  type AddressDraft,
  type LocationScope,
} from '@/lib/events/location';
import { EventLocationField } from '@/components/EventLocationField';
import { EventImages } from '@/components/EventImages';
import { EventApplications } from '@/components/EventApplications';
import { EventRegistrations } from '@/components/EventRegistrations';
import { ReceptionButton } from '@/components/ReceptionButton';
import {
  TiersEditor,
  emptyTier,
  tierDraftFromApi,
  tierTimesError,
  tiersToPayload,
  type TierDraft,
} from '@/components/TiersEditor';
import { EventSubEventsPanel, EventTierList, tierDisplayName } from '@/components/EventTierList';
import { EVENT_GROUP_COPY, TierGroupsFields } from '@/components/MembershipTierGroups';
import { resolveTierGroups, tierGroupDraftsFrom, type TierGroupDraft } from '@/lib/tier_groups';
import { EventQuestionsEditor } from '@/components/EventQuestionsEditor';
import {
  hasChoiceQuestionWithoutOptions,
  questionDraftFromApi,
  questionsToPayload,
  type QuestionDraft,
} from '@/lib/events/questions';
import { QrTicketConfigEditor } from '@/components/QrTicketConfigEditor';
import {
  PostBookingRedirectEditor,
  isValidRedirectUrl,
  redirectToPayload,
} from '@/components/PostBookingRedirectEditor';
import { LiveEventSettings } from '@/components/LiveEventSettings';
import { EventChangeRequests } from '@/components/EventChangeRequests';
import { ListingPreviewModal } from '@/components/ListingPreviewModal';
import { RejectionNotice } from '@/components/RejectionNotice';
import { describeRefusal, missingCopy } from '@/lib/listings/missing';
import {
  EventVisibilityField,
  emptyVisibility,
  visibilityFromApi,
  visibilityLabel,
  visibilityProblem,
  visibilityToPayload,
  type VisibilityDraft,
} from '@/components/EventVisibilityField';
import { EventShareLink } from '@/components/EventShareLink';
import {
  MaxPerUserField,
  maxPerUserFromApi,
  maxPerUserToPayload,
} from '@/components/MaxPerUserField';
import type { PostBookingRedirect, QrTicketConfig } from '@/lib/api/types';
import { useTimezone } from '@/lib/timezone_context';
import { localToTzIso } from '@/lib/time';
import { BackLink, Badge, Button, Card, Input, StatusPill } from '@/lib/ui';

/** Display a UTC instant in the given zone (the event's own tz, or the
 *  portal-wide viewing tz when overridden). Display only — event scheduling
 *  still round-trips through the venue tz via localToTzIso/isoToTzLocal. */
function fmt(iso: string, tz: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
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

export default function OrgEventDetailPage() {
  const router = useRouter();
  const { eventId } = useParams<{ eventId: string }>();
  const { activeTenantId, tenants } = useOrg();
  const tenantId = activeTenantId ?? '';
  const { user } = useAuth();
  const authed = Boolean(user);
  // Owners and Managers change the event; Staff can still take walk-ins at the door.
  const canWrite = useCan('events.write', tenantId);
  const canBook = useCan('bookings.create', tenantId);

  const { data: ev, isLoading } = useEvent(tenantId, eventId);
  const { data: venues } = useVenues(tenantId);
  const { data: bookings, isLoading: bookingsLoading } = useEventBookings(tenantId, eventId);
  const publish = usePublishTenantEvent(tenantId);
  const cancel = useCancelTenantEvent(tenantId);
  const complete = useCompleteTenantEvent(tenantId);
  const archive = useArchiveTenantEvent(tenantId);
  const reopen = useReopenTenantEvent(tenantId);
  const update = useUpdateTenantEvent(tenantId);
  const { data: series } = useEventSeries(tenantId, ev?.seriesId ?? null);
  const publishSeries = usePublishEventSeries(tenantId);
  const cancelSeries = useCancelEventSeries(tenantId);

  // Owned here so the Reception button in the header can open the walk-in desk
  // that lives further down the page.
  const registrationsRef = useRef<HTMLDivElement>(null);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // The customer-site preview. 'submit' is the preview that stands between
  // "Submit for review" and the submission itself, with the confirm inside it.
  const [preview, setPreview] = useState<'closed' | 'look' | 'submit'>('closed');

  // Venue events price in their venue's currency; standalone events follow
  // their own address country (when present), else the tenant's currency.
  const currency = useCurrency({
    venueId: ev?.venueId,
    country: ev && !ev.venueId ? ((ev.addressJson?.country as string | undefined) ?? null) : null,
  });

  // Edit form state.
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [startsAtLocal, setStartsAtLocal] = useState('');
  const [endsAtLocal, setEndsAtLocal] = useState('');
  const [tiers, setTiers] = useState<TierDraft[]>([emptyTier()]);
  const [tierGroups, setTierGroups] = useState<TierGroupDraft[]>([]);
  const [addOns, setAddOns] = useState<AddOnDraft[]>([]);
  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  const [qrConfig, setQrConfig] = useState<QrTicketConfig | null>(null);
  const [visibilityDraft, setVisibilityDraft] = useState<VisibilityDraft>(emptyVisibility());
  // null = no per-customer ticket limit; else the count input's string value.
  const [maxPerUser, setMaxPerUser] = useState<string | null>(null);
  const [redirect, setRedirect] = useState<PostBookingRedirect | null>(null);
  const [chosenScope, setScope] = useState<LocationScope>('venue');
  const scope = effectiveScope(chosenScope, venues);
  // '' until a venue is picked.
  const [venueChoice, setVenueChoice] = useState('');
  // The event's own location. Its coordinates are never shown as numbers: an
  // address pick or a map pin sets them, and editing the address clears them,
  // so the server geocodes from the typed address.
  const [address, setAddress] = useState<AddressDraft>(() => blankAddress());

  // While editing, tier prices follow the LIVE form scope — the picked venue's
  // currency, or the standalone address country as it's typed (falling back to
  // the tenant's) — so the labels update before the event is saved.
  const editCurrency = useCurrency({
    venueId: scope === 'venue' ? venueChoice || null : null,
    country: scope === 'standalone' ? address.country || null : null,
  });

  const { resolveTz } = useTimezone();
  const currentVenue = ev?.venueId ? venues?.find((v) => v.id === ev.venueId) : undefined;
  // A draft, and an event Circls rejected, are the partner's to edit and
  // (re)submit; a rejected one goes back to review with "Submit again".
  const fixable = ev?.status === 'draft' || ev?.status === 'rejected';
  const submitLabel = ev?.status === 'rejected' ? 'Submit again' : 'Submit for review';
  // What the API says the event still lacks before review (the same list it
  // would refuse submission with), so the button can say so instead of failing.
  const stillNeeded = missingCopy(fixable ? ev?.missing : []);
  // Where an address starts for this organisation; its timezone also reads the
  // times of a draft with no location, which has no timezone to store.
  const orgStart = orgLocationStart(tenants.find((t) => t.id === tenantId)?.country);
  const eventTz = ev?.venueId ? (currentVenue?.tzName ?? 'Asia/Kolkata') : (ev?.tzName ?? orgStart.tz);
  // The zone times are DISPLAYED in: the event's own zone, or the portal-wide
  // viewing tz when the user overrides it from the top bar.
  const effectiveTz = resolveTz(eventTz);
  const venueLabel = ev?.venueId
    ? (currentVenue?.name ?? 'Venue')
    : 'Standalone (no venue)';

  // Timezone the datetime-local inputs are interpreted in: a chosen venue's tz,
  // or the timezone of the event's own address. Derived so it follows the venue selector live.
  const selectedEditVenue = venueChoice ? venues?.find((v) => v.id === venueChoice) : undefined;
  const editTz = (scope === 'venue' ? selectedEditVenue?.tzName : undefined) ?? address.tz;

  // A venue event's times are read on its venue's clock, known once the
  // venues have loaded, and those of a draft with no timezone on its
  // organisation's; editing before would read them as IST.
  const tzKnown = ev?.venueId ? Boolean(currentVenue) : Boolean(ev?.tzName) || tenants.length > 0;

  function startEdit() {
    if (!ev || !tzKnown) return;
    // Populate the datetime-local inputs in the event's OWN zone (not the
    // viewing override) so they round-trip correctly through localToTzIso on save.
    const tz = eventTz;
    setName(ev.name);
    setDescription(ev.description ?? '');
    setStartsAtLocal(ev.startsAt ? isoToTzLocal(ev.startsAt, tz) : '');
    setEndsAtLocal(ev.endsAt ? isoToTzLocal(ev.endsAt, tz) : '');
    setTiers(ev.tiers.length > 0 ? ev.tiers.map((t) => tierDraftFromApi(t, tz)) : [emptyTier()]);
    setTierGroups(tierGroupDraftsFrom(ev.tierGroups));
    // A saved tier's draft key is its id (tierDraftFromApi).
    setAddOns((ev.addOns ?? []).map((a) => addOnDraftFromApi(a, (id) => id)));
    setQuestions((ev.questions ?? []).map(questionDraftFromApi));
    setQrConfig(ev.qrTicketConfig ?? null);
    setVisibilityDraft(visibilityFromApi(ev));
    setMaxPerUser(maxPerUserFromApi(ev.maxPerUser));
    setRedirect(ev.postBookingRedirect ?? null);
    // A draft with no location yet opens on the venues, like a new event.
    setScope(!ev.venueId && ev.addressJson ? 'standalone' : 'venue');
    setVenueChoice(ev.venueId ?? '');
    setAddress(ev.addressJson ? addressDraftFromApi(ev) : blankAddress({ country: orgStart.country, tz }));
    setErrorMsg(null);
    setEditing(true);
  }

  async function handlePublish() {
    setErrorMsg(null);
    try {
      await publish.mutateAsync(eventId);
      setPreview('closed');
    } catch (e) {
      setPreview('closed');
      setErrorMsg(describeRefusal(e));
    }
  }

  async function handleCancel() {
    setErrorMsg(null);
    try {
      await cancel.mutateAsync(eventId);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }

  async function handleComplete() {
    setErrorMsg(null);
    try {
      await complete.mutateAsync(eventId);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }

  async function handleReopen() {
    setErrorMsg(null);
    try {
      await reopen.mutateAsync(eventId);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }

  async function handleArchive(archived: boolean) {
    setErrorMsg(null);
    try {
      await archive.mutateAsync({ eventId, archived });
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }

  async function onSubmitEdit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    // A draft may keep its dates for later; one without the other is a slip.
    if (Boolean(startsAtLocal) !== Boolean(endsAtLocal)) {
      setErrorMsg('Set both a start and an end time, or leave both for later.');
      return;
    }
    if (tiers.some((t) => !t.name.trim())) {
      setErrorMsg('Give every ticket tier a name.');
      return;
    }
    const timesErr = tierTimesError(tiers);
    if (timesErr) {
      setErrorMsg(timesErr);
      return;
    }
    const addOnsErr = addOnsError(addOns);
    if (addOnsErr) {
      setErrorMsg(addOnsErr);
      return;
    }
    if (hasChoiceQuestionWithoutOptions(questions)) {
      setErrorMsg('Give every choice question at least 2 options.');
      return;
    }
    const visibilityErr = visibilityProblem(visibilityDraft);
    if (visibilityErr) {
      setErrorMsg(visibilityErr);
      return;
    }
    if (redirect && redirect.url.trim() && !isValidRedirectUrl(redirect.url)) {
      setErrorMsg('Enter a full http:// or https:// link for the after-booking step.');
      return;
    }

    const originalChoice = ev?.venueId ?? '';
    const newChoice = scope === 'venue' ? venueChoice : '';
    const scopeChanged = newChoice !== originalChoice;
    // A draft may keep its location for later too, but not lose the one it has.
    const hadLocation = Boolean(ev?.venueId || ev?.addressJson);

    // Build the scope/address portion of the patch.
    let scopePatch: {
      venueId?: string | null;
      addressJson?: Record<string, unknown>;
      tzName?: string;
      lat?: number | null;
      lng?: number | null;
      coordsPlaceId?: string;
    } = {};
    const addressJson = addressJsonFrom(address);
    if (scope === 'venue' && !venueChoice) {
      if (hadLocation) {
        setErrorMsg('Pick one of your venues, or enter a different location.');
        return;
      }
    } else if (scope === 'standalone' && isBlankAddress(address)) {
      if (hadLocation) {
        setErrorMsg('Enter the address of the event.');
        return;
      }
    } else if (scope === 'standalone' && Object.keys(addressJson).length === 0) {
      setErrorMsg('Give the place a name or a city to go with its pin.');
      return;
    } else if (scope === 'standalone') {
      // Its own address (becoming or staying): send it with its timezone.
      if (!address.tz.trim()) {
        setErrorMsg('Enter the timezone of the event’s address.');
        return;
      }
      // Coordinates come from an autocomplete pick (or the event's saved value)
      // when known; otherwise they're omitted and the API re-derives them from
      // the address (its geocoder). Organisers never enter lat/lng by hand.
      scopePatch = {
        addressJson,
        tzName: address.tz.trim(),
        ...(address.coords
          ? { lat: address.coords.lat, lng: address.coords.lng, ...coordsPlaceIdOf(address.coords) }
          : {}),
        ...(scopeChanged ? { venueId: null } : {}),
      };
    } else if (scopeChanged) {
      // Assigning/reassigning to a venue.
      scopePatch = { venueId: venueChoice };
    }

    const { groups: resolvedGroups, keyOf } = resolveTierGroups(tierGroups);
    try {
      await update.mutateAsync({
        eventId,
        input: {
          name,
          description,
          ...(startsAtLocal && endsAtLocal
            ? { startsAt: localToTzIso(startsAtLocal, editTz), endsAt: localToTzIso(endsAtLocal, editTz) }
            : {}),
          tiers: tiersToPayload(tiers, { tz: editTz, keyOf }),
          tierGroups: resolvedGroups,
          addOns: addOnsToPayload(addOns, tiers.map(tierKeyOf)),
          questions: questionsToPayload(questions),
          maxPerUser: maxPerUserToPayload(maxPerUser),
          qrTicketConfig: qrConfig,
          postBookingRedirect: redirectToPayload(redirect),
          ...visibilityToPayload(visibilityDraft),
          ...scopePatch,
        },
      });
      setEditing(false);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }

  const backHref = '/events';

  return (
    <div className="flex flex-col gap-6">
      <BackLink href={backHref}>Events</BackLink>

      {isLoading && <p className="py-6 text-center text-sm text-slate-400">Loading…</p>}

      {!isLoading && !ev && (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          Event not found.
        </p>
      )}

      {errorMsg && (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          {errorMsg}
        </p>
      )}

      {ev && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">{ev.name}</h1>
            <div className="flex flex-wrap items-center gap-2">
              {ev.seriesId && (
                <Badge tone="neutral" label={`Recurring · ${series?.events.length ?? '…'} dates`} />
              )}
              <Badge tone="neutral" label={ev.venueId ? 'Venue' : 'Standalone'} />
              {ev.visibility !== 'public' && (
                <Badge tone="neutral" label={visibilityLabel(ev.visibility)} />
              )}
              <StatusPill status={ev.status} />
              {/* The event's page on the customer site, whatever its status —
                  the only way to see a draft as customers will. */}
              <Button variant="secondary" size="sm" disabled={!authed} onClick={() => setPreview('look')}>
                Preview
              </Button>
              {/* Opens the new-event form seeded from this event, whatever
                  its status — rerunning a finished event is the common case. */}
              {canWrite && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!authed}
                  onClick={() => router.push(`/events/new?from=${ev.id}`)}
                >
                  Duplicate
                </Button>
              )}
              {/* Taking someone's details at the door is a front-desk job, so
                  it belongs beside the event's name — not below the whole
                  registrations table. Gated exactly as the desk itself is. */}
              {canBook && (
                <ReceptionButton
                  disabled={!(ev.status === 'published' && authed)}
                  onClick={() => {
                    setWalkInOpen(true);
                    registrationsRef.current?.scrollIntoView({
                      behavior: 'smooth',
                      block: 'start',
                    });
                  }}
                />
              )}
            </div>
          </div>

          <ListingPreviewModal
            open={preview !== 'closed'}
            onClose={() => setPreview('closed')}
            tenantId={tenantId}
            type="event"
            id={ev.id}
            {...(preview === 'submit'
              ? {
                  confirm: {
                    label: submitLabel,
                    onConfirm: handlePublish,
                    loading: publish.isPending,
                  },
                }
              : {})}
          />

          {ev.status === 'rejected' && (
            <RejectionNotice rejection={ev.rejection} noun="event" canWrite={canWrite} />
          )}

          {!editing && (
            <Card title="Details">
              <dl className="grid grid-cols-1 gap-y-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">Venue</dt>
                  <dd className="mt-1 text-sm text-slate-700">{venueLabel}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    When ({effectiveTz})
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ev.startsAt && ev.endsAt
                      ? `${fmt(ev.startsAt, effectiveTz)} → ${fmt(ev.endsAt, effectiveTz)}`
                      : 'Dates to be set'}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Description
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ev.description ?? <span className="text-slate-400">—</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Visibility
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {visibilityLabel(ev.visibility)}
                    {ev.visibility === 'access_code' &&
                      ev.entryMode === 'application' &&
                      ' · people apply to attend'}
                    {ev.visibility === 'access_code' && ev.accessCode && (
                      <>
                        {' · code '}
                        <code className="select-all rounded bg-slate-50 px-1.5 py-0.5 text-xs">
                          {ev.accessCode}
                        </code>
                      </>
                    )}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <EventShareLink
                    eventId={ev.id}
                    status={ev.status}
                    visibility={ev.visibility}
                    entryMode={ev.entryMode}
                  />
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    QR tickets
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ev.qrTicketConfig?.enabled ? (
                      <>
                        {ev.qrTicketConfig.multiUse
                          ? `Multi-use${ev.qrTicketConfig.maxScans != null ? ` · max ${ev.qrTicketConfig.maxScans} scans` : ' · unlimited scans'}`
                          : 'Single-use'}
                      </>
                    ) : (
                      <span className="text-slate-400">Off</span>
                    )}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Ticket tiers
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    <EventTierList ev={ev} currency={currency} tz={effectiveTz} />
                  </dd>
                </div>
                {(ev.addOns ?? []).length > 0 && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">Add-ons</dt>
                    <dd className="mt-1 text-sm text-slate-700">
                      <AddOnList addOns={ev.addOns ?? []} tiers={ev.tiers} currency={currency} />
                    </dd>
                  </div>
                )}
                {ev.questions.length > 0 && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                      Registration questions
                    </dt>
                    <dd className="mt-1 flex flex-col gap-1 text-sm text-slate-700">
                      {ev.questions.map((q) => (
                        <div key={q.id} className="flex flex-wrap items-baseline gap-2">
                          <span>{q.label}</span>
                          <span className="text-xs text-slate-400">
                            {q.type === 'text'
                              ? 'Free text'
                              : `${q.type === 'multiselect' ? 'Any of' : 'One of'} ${(q.options ?? []).join(' / ')}`}
                            {q.required ? ' · required' : ''}
                          </span>
                        </div>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>

              {/* A draft or rejected event offers only Owner/Manager actions:
                  no divider for anyone else. */}
              <div
                className={`mt-6 flex flex-wrap items-center gap-2 ${
                  canWrite || !fixable ? 'border-t border-[#f1f5f9] pt-4' : ''
                }`}
              >
                {canWrite && fixable && (
                  <>
                    <Button variant="secondary" size="sm" disabled={!authed || !tzKnown} onClick={startEdit}>
                      Edit
                    </Button>
                    {/* Opens the customer-site preview first; the submission
                        is confirmed from inside it. */}
                    <Button
                      petal="#A7E3BF"
                      size="sm"
                      loading={publish.isPending}
                      disabled={!authed || stillNeeded !== ''}
                      title={stillNeeded ? `Still needed: ${stillNeeded}` : undefined}
                      onClick={() => setPreview('submit')}
                    >
                      {submitLabel}
                    </Button>
                    {stillNeeded && (
                      <span className="text-xs text-slate-500">
                        Still needed before review: {stillNeeded}.
                      </span>
                    )}
                    {/* A rejected event was never on sale: there is nothing
                        to cancel, only to fix or archive. */}
                    {ev.status === 'draft' && (
                      <Button
                        variant="danger"
                        size="sm"
                        loading={cancel.isPending}
                        disabled={!authed}
                        onClick={handleCancel}
                      >
                        Cancel
                      </Button>
                    )}
                  </>
                )}
                {(ev.status === 'pending_review' || ev.status === 'published') && (
                  <>
                    {canWrite && ev.status === 'published' && (
                      <Button
                        petal="#FFB0A3"
                        size="sm"
                        loading={complete.isPending}
                        disabled={!authed}
                        onClick={handleComplete}
                      >
                        End event
                      </Button>
                    )}
                    {canWrite && (
                      <Button
                        variant="danger"
                        size="sm"
                        loading={cancel.isPending}
                        disabled={!authed}
                        onClick={handleCancel}
                      >
                        Cancel event
                      </Button>
                    )}
                    <span className="text-xs text-slate-400">
                      {ev.status === 'pending_review'
                        ? canWrite
                          ? 'Awaiting Circls review. You can still cancel.'
                          : 'Awaiting Circls review.'
                        : canWrite
                          ? 'This event is live. Ending stops registrations and keeps entry passes valid; cancelling takes it down and revokes them.'
                          : 'This event is live.'}
                    </span>
                  </>
                )}
                {(ev.status === 'cancelled' || ev.status === 'completed') && (
                  <span className="text-xs text-slate-400">
                    This event has {ev.status === 'completed' ? 'ended' : ev.status} and is
                    read-only.
                  </span>
                )}
                {/* An event ended by mistake goes straight back on sale,
                    while its window is still open. */}
                {canWrite && ev.status === 'completed' && ev.endsAt != null && new Date(ev.endsAt) > new Date() && (
                  <Button
                    petal="#A7E3BF"
                    size="sm"
                    loading={reopen.isPending}
                    disabled={!authed}
                    onClick={handleReopen}
                  >
                    Reopen event
                  </Button>
                )}
                {/* Archiving is the last step for anything that has reached an
                    end state, and the only way to shelve one date of a series. */}
                {canWrite && ev.status !== 'published' && ev.status !== 'pending_review' && (
                  <Button
                    petal="#A9C9F2"
                    size="sm"
                    loading={archive.isPending}
                    disabled={!authed}
                    onClick={() => void handleArchive(!ev.archivedAt)}
                  >
                    {ev.archivedAt ? 'Restore from archive' : 'Archive'}
                  </Button>
                )}
              </div>
            </Card>
          )}

          {!editing && ev.status !== 'draft' && (
            <EventApplications
              tenantId={tenantId}
              eventId={eventId}
              open={ev.visibility === 'access_code' && ev.entryMode === 'application'}
              live={ev.status === 'published'}
              questions={ev.applicationQuestions ?? []}
              canDecide={canWrite}
              fmt={(iso) => fmt(iso, effectiveTz)}
            />
          )}

          {!editing && canWrite && (ev.status === 'published' || ev.status === 'pending_review') && ev.tiers.length > 0 && (
            <Card
              title="Tier order and sub-events"
              subtitle="Set the order customers see the tiers in, or split the event into sub-events they pick from and choose which tiers sit under each. Changes go live straight away; prices and times stay with a change request."
            >
              <EventSubEventsPanel tenantId={tenantId} ev={ev} currency={currency} tz={eventTz} />
            </Card>
          )}

          {!editing && ev.status === 'published' && (
            <>
              <LiveEventSettings
                key={ev.id}
                tiers={ev.tiers.map((t) => ({ ...t, name: tierDisplayName(t, ev.tierGroups) }))}
                maxPerUser={ev.maxPerUser}
                description={ev.description}
                qrTicketConfig={ev.qrTicketConfig}
                postBookingRedirect={ev.postBookingRedirect}
                questions={ev.questions}
                visibility={ev.visibility}
                accessCode={ev.accessCode}
                entryMode={ev.entryMode ?? 'code'}
                applicationQuestions={ev.applicationQuestions ?? []}
                saving={update.isPending}
                readOnly={!canWrite}
                onSave={async (input) => {
                  await update.mutateAsync({ eventId, input });
                }}
              />
              <EventChangeRequests tenantId={tenantId} ev={ev} />
            </>
          )}

          {editing && fixable && (
            <Card
              title="Edit event"
              subtitle={
                ev.status === 'rejected'
                  ? 'Fix what Circls asked for, save, then press Submit again.'
                  : "Only drafts can be edited. Submit for review when you're ready."
              }
            >
              <form onSubmit={onSubmitEdit} className="flex max-w-2xl flex-col gap-4">
                <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Description
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    className="w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2 text-sm text-[#0f172a] placeholder:text-[#94a3b8] hover:border-slate-300"
                    placeholder="Optional"
                  />
                </div>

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
                  />
                  <Input
                    label={`Ends (${editTz})`}
                    type="datetime-local"
                    value={endsAtLocal}
                    onChange={(e) => setEndsAtLocal(e.target.value)}
                  />
                </div>

                <TierGroupsFields
                  value={tierGroups}
                  copy={EVENT_GROUP_COPY}
                  onChange={(next, removed) => {
                    setTierGroups(next);
                    if (removed) {
                      setTiers((ts) => ts.map((t) => (t.groupLocalId === removed ? { ...t, groupLocalId: null } : t)));
                    }
                  }}
                />

                <TiersEditor
                  value={tiers}
                  onChange={setTiers}
                  currency={editCurrency}
                  groups={tierGroups}
                  tz={editTz}
                />

                <AddOnsEditor
                  value={addOns}
                  onChange={setAddOns}
                  currency={editCurrency}
                  tiers={tiers.map((t, i) => ({ key: tierKeyOf(t, i), name: t.name }))}
                  noun="tickets"
                />

                <EventQuestionsEditor value={questions} onChange={setQuestions} />

                <EventVisibilityField value={visibilityDraft} onChange={setVisibilityDraft} />

                <MaxPerUserField value={maxPerUser} onChange={setMaxPerUser} />

                <QrTicketConfigEditor value={qrConfig} onChange={setQrConfig} itemNoun="event" />

                <PostBookingRedirectEditor value={redirect} onChange={setRedirect} />

                <div className="flex justify-end gap-2 pt-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setEditing(false);
                      setErrorMsg(null);
                    }}
                  >
                    Cancel
                  </Button>
                  {canWrite && (
                    <Button type="submit" loading={update.isPending} disabled={!authed}>
                      Save changes
                    </Button>
                  )}
                </div>
              </form>
            </Card>
          )}

          {ev.seriesId && series && (
            <Card
              title="Series dates"
              subtitle="This is a recurring event. Each date has its own registrations and capacity; approval decisions and the actions below apply to the whole series."
            >
              <ul className="flex flex-col divide-y divide-[#f1f5f9]">
                {series.events.map((occ) => (
                  <li key={occ.id} className="flex items-center justify-between gap-3 py-2">
                    {occ.id === eventId ? (
                      <span className="text-sm font-medium text-slate-800">
                        {occ.startsAt && occ.endsAt ? `${fmt(occ.startsAt, effectiveTz)} → ${fmt(occ.endsAt, effectiveTz)}` : 'Dates to be set'}
                        <span className="ml-2 text-xs font-normal text-slate-400">(this page)</span>
                      </span>
                    ) : (
                      <Link
                        href={`/events/${occ.id}`}
                        className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                      >
                        {occ.startsAt && occ.endsAt ? `${fmt(occ.startsAt, effectiveTz)} → ${fmt(occ.endsAt, effectiveTz)}` : 'Dates to be set'}
                      </Link>
                    )}
                    <div className="flex items-center gap-2">
                      {occ.venueId !== ev.venueId && (
                        <span className="text-xs text-slate-400">
                          {occ.venueId
                            ? venues?.find((v) => v.id === occ.venueId)?.name ?? 'Other venue'
                            : 'Standalone'}
                        </span>
                      )}
                      <StatusPill status={occ.status} />
                    </div>
                  </li>
                ))}
              </ul>
              {canWrite && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#f1f5f9] pt-4">
                  {series.events.some((o) => o.status === 'draft' || o.status === 'rejected') && (
                    <Button
                      size="sm"
                      loading={publishSeries.isPending}
                      disabled={!authed}
                      onClick={() => {
                        setErrorMsg(null);
                        publishSeries.mutate(ev.seriesId!, {
                          onError: (e) => setErrorMsg((e as Error).message),
                        });
                      }}
                    >
                      {series.events.some((o) => o.status === 'draft')
                        ? 'Submit all dates for review'
                        : 'Submit all dates again'}
                    </Button>
                  )}
                  {series.events.some(
                    (o) => o.status !== 'cancelled' && o.status !== 'rejected',
                  ) && (
                    <Button
                      variant="danger"
                      size="sm"
                      loading={cancelSeries.isPending}
                      disabled={!authed}
                      onClick={() => {
                        setErrorMsg(null);
                        cancelSeries.mutate(ev.seriesId!, {
                          onError: (e) => setErrorMsg((e as Error).message),
                        });
                      }}
                    >
                      Cancel entire series
                    </Button>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* A series shares one gallery, stored on its first date. */}
          <EventImages
            eventId={ev.seriesId && series ? series.events[0]!.id : eventId}
            readOnly={!canWrite}
          />

          <div ref={registrationsRef}>
            <EventRegistrations
              bookings={bookings?.rows}
              isLoading={bookingsLoading}
              tiers={ev.tiers}
              eventName={ev.name}
              tenantId={tenantId}
              eventId={eventId}
              questions={ev.questions}
              canAddRegistration={ev.status === 'published' && authed && canBook}
              tz={effectiveTz}
              currency={currency}
              tierGroups={ev.tierGroups ?? []}
              walkInOpen={walkInOpen}
              onWalkInOpenChange={setWalkInOpen}
            />
          </div>
        </>
      )}
    </div>
  );
}

'use client';

import { AddOnsEditor } from '@/components/AddOnsEditor';
import { addOnsError, addOnsToPayload, tierKeyOf, type AddOnDraft } from '@/lib/add_ons';
import Link from 'next/link';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useMyRole, useTenantProfile, useVenues, uploadEventImageFile } from '@/lib/api/queries';
import {
  isSeriesResult,
  useCreateTenantEvent,
  usePublishEventSeries,
  usePublishTenantEvent,
  type CreateTenantEventInput,
} from '@/lib/api/events';
import { missingToSubmit, missingWords } from '@/lib/events/submit_readiness';
import { useCurrency } from '@/lib/currency';
import { SERVED_COUNTRIES } from '@/lib/countries';
import { coordsProvenanceOf, type PinCoords } from '@/lib/map_view';
import type { AddressSuggestion } from '@/lib/api/geocode';
import { applyAddressSuggestion } from '@/lib/address_suggestion';
import { AddressAutocomplete } from '@/components/AddressAutocomplete';
import { CityDidYouMean } from '@/components/CityDidYouMean';
import { MapPinPicker } from '@/components/MapPinPicker';
import {
  TiersEditor,
  emptyTier,
  tierTimesError,
  tiersToPayload,
  type TierDraft,
} from '@/components/TiersEditor';
import { EVENT_GROUP_COPY, TierGroupsFields } from '@/components/MembershipTierGroups';
import { resolveTierGroups, type TierGroupDraft } from '@/lib/tier_groups';
import { EventQuestionsEditor } from '@/components/EventQuestionsEditor';
import {
  hasChoiceQuestionWithoutOptions,
  questionsToPayload,
  type QuestionDraft,
} from '@/lib/events/questions';
import { duplicateDraftFromEvent, type DuplicateDraft } from '@/lib/events/duplicate';
import { useAutosave, useFormAutosave } from '@/lib/use_form_autosave';
import { RestoredFormNotice } from '@/components/RestoredFormNotice';
import { MaxPerUserField, maxPerUserToPayload } from '@/components/MaxPerUserField';
import {
  ACCESS_CODE_MIN_LENGTH,
  EventVisibilityField,
  emptyVisibility,
  visibilityToPayload,
  type VisibilityDraft,
} from '@/components/EventVisibilityField';
import { PendingPhotosPicker, type PendingPhoto } from '@/components/PendingPhotos';
import { RoleNotice } from '@/components/RoleNotice';
import {
  RecurrenceEditor,
  emptyRecurrence,
  occurrencePayloads,
  type RecurrenceValue,
} from '@/components/RecurrenceEditor';
import { QrTicketConfigEditor } from '@/components/QrTicketConfigEditor';
import {
  PostBookingRedirectEditor,
  isValidRedirectUrl,
  redirectToPayload,
} from '@/components/PostBookingRedirectEditor';
import type { PostBookingRedirect, QrTicketConfig, VenueEvent } from '@/lib/api/types';
import { Button, Card, Input } from '@/lib/ui';
import { brandOf, scratchEvent } from '@/lib/api/scratch_listing';
import { ScratchPreview } from '@/components/ScratchPreview';
import { localToTzIso } from '@/lib/time';

type Scope = 'venue' | 'standalone';

/** Where a blank form's "Where" starts: a venue, or an address in a country and timezone. */
export interface EventStartAt {
  scope: Scope;
  venueId?: string;
  country?: string;
  tz?: string;
}

/** What the form autosaves: every field but the photos, which are files. */
interface EventFields {
  scope: Scope;
  venueId: string;
  name: string;
  description: string;
  startsAtLocal: string;
  endsAtLocal: string;
  tiers: TierDraft[];
  /** Sub-events. Absent from a form autosaved before they existed. */
  tierGroups?: TierGroupDraft[];
  /** Add-ons. Absent from a form autosaved before they existed. */
  addOns?: AddOnDraft[];
  questions: QuestionDraft[];
  qrConfig: QrTicketConfig | null;
  maxPerUser: string | null;
  redirect: PostBookingRedirect | null;
  visibility: VisibilityDraft;
  recurrence: RecurrenceValue;
  line1: string;
  line2: string;
  city: string;
  stateRegion: string;
  pincode: string;
  country: string;
  tz: string;
  coords: PinCoords | null;
}

/** A blank form, or one seeded from the event being duplicated. */
function eventFieldsFrom(seed: DuplicateDraft | null, startAt: EventStartAt | undefined): EventFields {
  return {
    scope: seed?.scope ?? startAt?.scope ?? 'venue',
    venueId: seed?.venueId ?? startAt?.venueId ?? '',
    name: seed?.name ?? '',
    description: seed?.description ?? '',
    startsAtLocal: '',
    endsAtLocal: '',
    tiers: seed?.tiers ?? [emptyTier()],
    tierGroups: seed?.tierGroups ?? [],
    addOns: seed?.addOns ?? [],
    questions: seed?.questions ?? [],
    qrConfig: seed?.qrConfig ?? null,
    maxPerUser: seed?.maxPerUser ?? null,
    redirect: seed?.redirect ?? null,
    visibility: seed?.visibility ?? emptyVisibility(),
    recurrence: emptyRecurrence(),
    line1: seed?.address.line1 ?? '',
    line2: seed?.address.line2 ?? '',
    city: seed?.address.city ?? '',
    stateRegion: seed?.address.state ?? '',
    pincode: seed?.address.pincode ?? '',
    country: seed?.address.country ?? startAt?.country ?? '',
    tz: seed?.address.tz ?? startAt?.tz ?? 'Asia/Kolkata',
    coords: seed?.address.coords ?? null,
  };
}

/**
 * Creating an event (or a weekly series) as a draft — on /events/new and in
 * the onboarding wizard. Sits inside a <FormAutosaveScope>; the page around
 * it leaves room for the docked preview (`xl:pr-[var(--scratch-preview-w,0px)]`).
 */
export function NewEventForm({
  tenantId,
  source,
  startAt,
  autosaveAs = 'event-new',
  onCreated,
  onBack,
}: {
  tenantId: string;
  /** The event to copy, already loaded; null for a blank form. */
  source: VenueEvent | null;
  /** Where a blank form starts; by default at a venue, none picked yet. */
  startAt?: EventStartAt;
  /**
   * The name its typing is kept under. A form whose blank starts elsewhere
   * (`startAt`) needs its own: a copy restored into another blank would
   * undo the start, and never read as blank there once emptied.
   */
  autosaveAs?: string;
  /** Saved: the event (a series' first date), and why a photo didn't upload if one didn't. */
  onCreated: (eventId: string, photoError: string | null) => void;
  /** Shows Back in place of Cancel, which leaves for Events and forgets the form. */
  onBack?: () => void;
}) {
  const { data: profile } = useTenantProfile(tenantId);
  const { data: venues } = useVenues(tenantId);
  const createEvent = useCreateTenantEvent(tenantId);
  const publishEvent = usePublishTenantEvent(tenantId);
  const publishSeries = usePublishEventSeries(tenantId);
  // "Submit for review" sets this just before the form submits, so the one
  // handler knows whether to stop at the draft or send it on.
  const submitAfter = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const { can, isLoading: roleLoading } = useMyRole(tenantId);
  // Seeded once, on mount — the route remounts this form whenever the source
  // changes, so there is no later patch to race the organiser's edits. What
  // they typed on an earlier visit wins over the event being copied, and a
  // duplicate keeps its own copy, apart from the blank form's.
  const autosave = useFormAutosave(autosaveAs, [tenantId, source?.id], () =>
    eventFieldsFrom(source ? duplicateDraftFromEvent(source) : null, startAt),
  );
  const initial = autosave.initial;

  const [scope, setScope] = useState<Scope>(initial.scope);
  const [venueId, setVenueId] = useState(initial.venueId);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [startsAtLocal, setStartsAtLocal] = useState(initial.startsAtLocal);
  const [endsAtLocal, setEndsAtLocal] = useState(initial.endsAtLocal);
  // The customer-site preview of the form as it stands (nothing saved).
  const [previewOpen, setPreviewOpen] = useState(false);
  // The page is meaningless without a name and a start; the rest may be blank.
  const canPreview = name.trim().length > 0 && startsAtLocal.length > 0;
  useEffect(() => {
    if (!canPreview) setPreviewOpen(false);
  }, [canPreview]);
  const [tiers, setTiers] = useState<TierDraft[]>(initial.tiers);
  const [tierGroups, setTierGroups] = useState<TierGroupDraft[]>(initial.tierGroups ?? []);
  const [addOns, setAddOns] = useState<AddOnDraft[]>(initial.addOns ?? []);
  const [questions, setQuestions] = useState<QuestionDraft[]>(initial.questions);
  const [qrConfig, setQrConfig] = useState<QrTicketConfig | null>(initial.qrConfig);
  // null = no per-customer ticket limit; else the count input's string value.
  const [maxPerUser, setMaxPerUser] = useState<string | null>(initial.maxPerUser);
  const [redirect, setRedirect] = useState<PostBookingRedirect | null>(initial.redirect);
  // `??`: a form autosaved before this field existed restores without it.
  const [visibility, setVisibility] = useState<VisibilityDraft>(
    initial.visibility ?? emptyVisibility(),
  );
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [recurrence, setRecurrence] = useState<RecurrenceValue>(initial.recurrence);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [line1, setLine1] = useState(initial.line1);
  const [line2, setLine2] = useState(initial.line2);
  const [city, setCity] = useState(initial.city);
  const [stateRegion, setStateRegion] = useState(initial.stateRegion);
  const [pincode, setPincode] = useState(initial.pincode);
  const [country, setCountry] = useState(initial.country);
  const [tz, setTz] = useState(initial.tz);
  // Coordinates are held here (never shown) — set from an autocomplete pick and
  // cleared on any manual address edit so the server geocodes from the typed
  // address on create. Organisers never enter lat/lng by hand.
  const [coords, setCoords] = useState<PinCoords | null>(initial.coords);
  const [err, setErr] = useState<string | null>(null);
  useAutosave<EventFields>(autosave, {
    scope,
    venueId,
    name,
    description,
    startsAtLocal,
    endsAtLocal,
    tiers,
    tierGroups,
    addOns,
    questions,
    qrConfig,
    maxPerUser,
    redirect,
    visibility,
    recurrence,
    line1,
    line2,
    city,
    stateRegion,
    pincode,
    country,
    tz,
    coords,
  });

  // A restored copy (or the event being copied) can name a venue removed
  // since: once the venues load, drop it rather than show "Select a venue…"
  // and still send the old id.
  useEffect(() => {
    if (venueId && venues && !venues.some((v) => v.id === venueId)) setVenueId('');
  }, [venues, venueId]);

  const selectedVenue = venues?.find((v) => v.id === venueId);
  const effectiveTz = scope === 'venue' ? selectedVenue?.tzName ?? 'Asia/Kolkata' : tz;
  // Ticket prices follow the venue's currency, or the standalone address's
  // country (tenant currency until one is picked).
  const currency = useCurrency({
    venueId: scope === 'venue' ? venueId || null : null,
    country: scope === 'standalone' ? country || null : null,
  });
  const busy =
    createEvent.isPending || uploadProgress !== null || publishEvent.isPending || publishSeries.isPending;
  // What review still needs. With nothing missing the form can go straight
  // to review instead of by way of the event's page.
  const stillNeeded = missingToSubmit({
    weekly: recurrence.mode === 'weekly',
    weeklyUntil: recurrence.until ?? '',
    startsAtLocal,
    endsAtLocal,
    scope,
    venueId,
    address: [line1, line2, city, stateRegion, pincode],
    namedTiers: tiers.filter((t) => t.name.trim()).length,
  });

  /** Fill the address fields + pin from a picked suggestion (lib/address_suggestion). */
  function applySuggestion(s: AddressSuggestion) {
    applyAddressSuggestion(s, {
      setLine1: setLine1,
      setCity: setCity,
      setState: setStateRegion,
      setPostalCode: setPincode,
      setCountry: setCountry,
      setCoords,
    });
  }

  /** Timezone for one series date — its override venue's tz, else the event's. */
  function tzForVenue(overrideVenueId: string | undefined): string {
    if (overrideVenueId) {
      return venues?.find((v) => v.id === overrideVenueId)?.tzName ?? effectiveTz;
    }
    return effectiveTz;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const andSubmit = submitAfter.current;
    submitAfter.current = false;
    setSubmitting(andSubmit);
    if (andSubmit && stillNeeded.length > 0) {
      setErr(`To submit for review, add ${missingWords(stillNeeded)}. Or save it as a draft for now.`);
      return;
    }
    // A draft is saved with what is there: dates, location and tiers may all
    // wait for later (Submit for review asks for them). One date without the
    // other, or a half-filled tier, is a slip rather than a gap.
    if (Boolean(startsAtLocal) !== Boolean(endsAtLocal)) {
      setErr('Set both a start and an end time, or leave both for later.');
      return;
    }
    const namedTiers = tiers.filter((t) => t.name.trim());
    // An untouched tier row (no name, zero price, nothing else) is simply dropped.
    const halfFilled = (t: TierDraft) =>
      t.name.trim() === '' && (parseFloat(t.priceRupees || '0') > 0 || Boolean(t.description?.trim()) || Boolean(t.capacity?.trim()));
    if (tiers.some(halfFilled)) {
      setErr('Give every ticket tier a name, or remove the empty ones.');
      return;
    }
    const timesErr = tierTimesError(namedTiers);
    if (timesErr) {
      setErr(timesErr);
      return;
    }
    const addOnsErr = addOnsError(addOns);
    if (addOnsErr) {
      setErr(addOnsErr);
      return;
    }
    if (hasChoiceQuestionWithoutOptions(questions)) {
      setErr('Give every choice question at least 2 options.');
      return;
    }
    if (redirect && redirect.url.trim() && !isValidRedirectUrl(redirect.url)) {
      setErr('Enter a full http:// or https:// link for the after-booking step.');
      return;
    }
    if (visibility.visibility === 'access_code' && visibility.accessCode.trim().length < ACCESS_CODE_MIN_LENGTH) {
      setErr('Enter an access code of at least 6 characters (or generate one).');
      return;
    }

    const isWeekly = recurrence.mode === 'weekly';
    const { groups: resolvedGroups, keyOf } = resolveTierGroups(tierGroups);
    const occurrences = isWeekly
      ? occurrencePayloads(recurrence, tzForVenue, localToTzIso, keyOf)
      : undefined;
    if (isWeekly) {
      if (!recurrence.until) {
        setErr('Pick the last date of the recurring event.');
        return;
      }
      if ((occurrences?.length ?? 0) < 2) {
        setErr(
          'A recurring event needs at least 2 dates — adjust the days or last date, or switch to "One time".',
        );
        return;
      }
      if (occurrences!.some((o) => o.tiers?.some((t) => !t.name.trim()))) {
        setErr('Give every custom ticket tier (Advanced settings) a name.');
        return;
      }
    }

    const base = {
      name,
      ...(description ? { description } : {}),
      ...(occurrences
        ? {
            occurrences,
            // The date the tiers' own times were set against: the API moves
            // them from here to each date, even when this one is skipped or
            // isn't one of the repeat days.
            ...(startsAtLocal && endsAtLocal
              ? {
                  startsAt: localToTzIso(startsAtLocal, effectiveTz),
                  endsAt: localToTzIso(endsAtLocal, effectiveTz),
                }
              : {}),
          }
        : startsAtLocal && endsAtLocal
          ? {
              startsAt: localToTzIso(startsAtLocal, effectiveTz),
              endsAt: localToTzIso(endsAtLocal, effectiveTz),
            }
          : {}),
      // A recurring event's base tier times are set against its first date;
      // the API moves them to each later date.
      tiers: tiersToPayload(namedTiers, { tz: effectiveTz, keyOf }),
      tierGroups: resolvedGroups,
      // Positions in the named tiers sent above.
      addOns: addOnsToPayload(addOns, namedTiers.map((t) => tierKeyOf(t, tiers.indexOf(t)))),
      questions: questionsToPayload(questions),
      maxPerUser: maxPerUserToPayload(maxPerUser),
      qrTicketConfig: qrConfig,
      postBookingRedirect: redirectToPayload(redirect),
      ...visibilityToPayload(visibility),
    };

    let input: CreateTenantEventInput;
    if (scope === 'venue') {
      // No venue picked yet: the draft has no location until it does.
      input = venueId ? { ...base, venueId } : { ...base };
    } else {
      const addressJson: Record<string, unknown> = {};
      if (line1.trim()) addressJson.line1 = line1.trim();
      if (line2.trim()) addressJson.line2 = line2.trim();
      if (city.trim()) addressJson.city = city.trim();
      if (stateRegion.trim()) addressJson.state = stateRegion.trim();
      if (pincode.trim()) addressJson.pincode = pincode.trim();
      if (country.trim()) addressJson.country = country.trim();
      // Coordinates come from an autocomplete pick when available; otherwise
      // they're omitted and the API derives them from the address (its geocoder).
      // No address typed yet: the draft has no location until it does.
      input =
        Object.keys(addressJson).length > 0
          ? {
              ...base,
              addressJson,
              tzName: tz,
              ...(coords ? { lat: coords.lat, lng: coords.lng, ...coordsProvenanceOf(coords) } : {}),
            }
          : { ...base };
    }

    try {
      const result = await createEvent.mutateAsync(input);
      autosave.clear();
      // For a series, photos land on the first date — the other dates (and the
      // consumer pages) borrow that gallery.
      const anchor = isSeriesResult(result) ? result.events[0]! : result;
      if (photos.length > 0) {
        setUploadProgress({ done: 0, total: photos.length });
        try {
          for (let i = 0; i < photos.length; i++) {
            await uploadEventImageFile(anchor.id, photos[i]!.file);
            setUploadProgress({ done: i + 1, total: photos.length });
          }
        } catch (uploadErr) {
          setUploadProgress(null);
          onCreated(
            anchor.id,
            andSubmit
              ? `Your event was saved as a draft, but a photo failed to upload (${(uploadErr as Error).message}), so it was not submitted. Add the rest from the event page, then submit it for review there.`
              : `Your event was created, but a photo failed to upload (${(uploadErr as Error).message}) — you can add the rest from the event page.`,
          );
          return;
        }
        setUploadProgress(null);
      }
      if (andSubmit) {
        // The draft exists by now; sending it to review is the same call the
        // event's page makes. If that is refused the draft is still theirs.
        try {
          if (isSeriesResult(result)) await publishSeries.mutateAsync(result.seriesId);
          else await publishEvent.mutateAsync(anchor.id);
        } catch (submitErr) {
          onCreated(
            anchor.id,
            `Your event was saved as a draft, but it could not be submitted for review (${(submitErr as Error).message}). Open it to submit it from its page.`,
          );
          return;
        }
      }
      onCreated(anchor.id, null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  // Only once the role is known, so Owners and Managers never see it flash up.
  if (!roleLoading && !can('events.write')) {
    return <RoleNotice>Your role can’t create events — Owners and Managers can.</RoleNotice>;
  }

  return (
    <>
      <Card title="Details" subtitle="Only a name is needed to save a draft — dates, location and ticket tiers can follow. Once all three are in, Submit for review sends it straight from here; a draft can be submitted from the event's page later. It goes live after Circls review, or immediately if your organisation has automatic approval enabled.">
        <form onSubmit={onSubmit} className="flex max-w-2xl flex-col gap-4">
          <RestoredFormNotice autosave={autosave} unkept="Photos aren’t kept — add them again." />
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">Where</label>
            <div className="inline-flex w-fit rounded-md border border-slate-200 bg-white p-0.5">
              {(['venue', 'standalone'] as Scope[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setScope(s)}
                  className={[
                    'rounded px-3 py-1.5 text-sm font-medium transition-colors',
                    scope === s ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900',
                  ].join(' ')}
                >
                  {s === 'venue' ? 'At a venue' : 'No venue — enter address'}
                </button>
              ))}
            </div>
          </div>

          {scope === 'venue' ? (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">Venue</label>
              <select
                value={venueId}
                onChange={(e) => setVenueId(e.target.value)}
                className="w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2 text-sm text-[#0f172a]"
              >
                <option value="">Select a venue…</option>
                {venues?.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3">
              <AddressAutocomplete country={country || null} onSelect={applySuggestion} />
              <Input label="Address line 1" value={line1} onChange={(e) => { setLine1(e.target.value); setCoords(null); }} placeholder="Street / building" />
              <Input label="Address line 2" value={line2} onChange={(e) => setLine2(e.target.value)} placeholder="Optional" />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="flex flex-col gap-1">
                  <Input label="City" value={city} onChange={(e) => { setCity(e.target.value); setCoords(null); }} />
                  <CityDidYouMean city={city} country={country || null} onPick={(c) => { setCity(c); setCoords(null); }} />
                </div>
                <Input label="State" value={stateRegion} onChange={(e) => { setStateRegion(e.target.value); setCoords(null); }} />
                <Input label="PIN" value={pincode} onChange={(e) => { setPincode(e.target.value); setCoords(null); }} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">Country</label>
                  <select
                    value={country}
                    onChange={(e) => { setCountry(e.target.value); setCoords(null); }}
                    className="w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2 text-sm text-[#0f172a] hover:border-slate-300"
                  >
                    <option value="">Select country…</option>
                    {SERVED_COUNTRIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  <span className="text-xs text-slate-400">
                    Sets the map pin automatically and the currency tickets sell in.
                  </span>
                </div>
                <Input label="Timezone" value={tz} onChange={(e) => setTz(e.target.value)} hint="IANA tz, e.g. Asia/Kolkata" />
              </div>
              <MapPinPicker coords={coords} onChange={setCoords} city={city} country={country} />
            </div>
          )}

          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Sunday Tournament" />
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium uppercase tracking-wide text-[#475569]">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="w-full rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-3 py-2 text-sm text-[#0f172a] placeholder:text-[#94a3b8] hover:border-slate-300"
              placeholder="Optional"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label={`Starts (${effectiveTz})`} type="datetime-local" value={startsAtLocal} onChange={(e) => setStartsAtLocal(e.target.value)} />
            <Input label={`Ends (${effectiveTz})`} type="datetime-local" value={endsAtLocal} onChange={(e) => setEndsAtLocal(e.target.value)} />
          </div>

          <RecurrenceEditor
            value={recurrence}
            onChange={setRecurrence}
            baseStartLocal={startsAtLocal}
            baseEndLocal={endsAtLocal}
            venues={(venues ?? []).map((v) => ({ id: v.id, name: v.name }))}
            baseLocationLabel={
              scope === 'venue'
                ? `Same as event${selectedVenue ? ` — ${selectedVenue.name}` : ''}`
                : 'Same as event — standalone address'
            }
            baseTiers={tiers}
            currency={currency}
            groups={tierGroups}
            tzFor={tzForVenue}
          />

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
            currency={currency}
            groups={tierGroups}
            tz={effectiveTz}
            {...(recurrence.mode === 'weekly'
              ? { timesHint: 'Set these on the first date; every later date gets the same times.' }
              : {})}
          />

          <AddOnsEditor
            value={addOns}
            onChange={setAddOns}
            currency={currency}
            tiers={tiers.map((t, i) => ({ key: tierKeyOf(t, i), name: t.name }))}
            noun="tickets"
          />

          <EventQuestionsEditor value={questions} onChange={setQuestions} />

          <EventVisibilityField value={visibility} onChange={setVisibility} />

          <MaxPerUserField value={maxPerUser} onChange={setMaxPerUser} />

          <QrTicketConfigEditor value={qrConfig} onChange={setQrConfig} itemNoun="event" />

          <PostBookingRedirectEditor value={redirect} onChange={setRedirect} />

          <PendingPhotosPicker photos={photos} onChange={setPhotos} />

          {err && <p className="text-sm text-red-600">{err}</p>}
          {uploadProgress && (
            <p className="text-sm text-slate-600">
              Uploading photos {uploadProgress.done}/{uploadProgress.total}…
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            {onBack ? (
              // Not while saving: the save would land after they'd moved on.
              <Button type="button" variant="secondary" disabled={busy} onClick={onBack}>
                Back
              </Button>
            ) : (
              <Link href="/events" onClick={autosave.clear} className="rounded-[var(--radius)] border border-[#e5e7eb] bg-white px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50">
                Cancel
              </Link>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={!canPreview}
              title={canPreview ? undefined : 'Enter a name and a start time to preview'}
              onClick={() => setPreviewOpen((v) => !v)}
            >
              {previewOpen ? 'Hide preview' : 'Preview'}
            </Button>
            <Button type="submit" variant="secondary" loading={busy && !submitting} disabled={busy}>
              {recurrence.mode === 'weekly' ? 'Save recurring draft' : 'Save draft'}
            </Button>
            <Button
              type="submit"
              loading={busy && submitting}
              disabled={busy || stillNeeded.length > 0}
              title={
                stillNeeded.length > 0
                  ? `Add ${missingWords(stillNeeded)} to submit for review`
                  : 'Save it and send it to Circls for review in one go'
              }
              onClick={() => {
                submitAfter.current = true;
              }}
            >
              Submit for review
            </Button>
          </div>
          {stillNeeded.length > 0 && (
            <p className="text-right text-xs text-slate-500">
              To submit for review, add {missingWords(stillNeeded)}. You can save a draft without them.
            </p>
          )}
        </form>
      </Card>
      <ScratchPreview
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        tenantId={tenantId}
        type="event"
        listing={scratchEvent({
          tenantId,
          brand: brandOf(tenantId, profile),
          name,
          description,
          startsAt: startsAtLocal ? localToTzIso(startsAtLocal, effectiveTz) : '',
          endsAt: endsAtLocal ? localToTzIso(endsAtLocal, effectiveTz) : '',
          tiers,
          tierGroups,
          addOns,
          maxPerUser: maxPerUserToPayload(maxPerUser),
          venue: scope === 'venue' ? selectedVenue : null,
          ...(scope === 'standalone'
            ? { address: { line1, line2, city, state: stateRegion, pincode, country } }
            : {}),
          tz: effectiveTz,
        })}
        files={photos.map((p) => p.file)}
      />
    </>
  );
}

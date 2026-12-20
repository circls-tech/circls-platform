'use client';

import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { useAuth } from '@/lib/firebase/auth_context';
import { useCan } from '@/lib/use_can';
import {
  useCancelEvent,
  useEvent,
  useEventBookings,
  useEventSeries,
  usePublishEvent,
  useUpdateEvent,
} from '@/lib/api/events';
import { EventImages } from '@/components/EventImages';
import { EventApplications } from '@/components/EventApplications';
import { EventRegistrations } from '@/components/EventRegistrations';
import {
  TiersEditor,
  emptyTier,
  tierDraftFromApi,
  tierTimesError,
  tiersToPayload,
  type TierDraft,
} from '@/components/TiersEditor';
import { EventTierList } from '@/components/EventTierList';
import { resolveTierGroups, tierGroupDraftsFrom } from '@/lib/tier_groups';
import { EventQuestionsEditor } from '@/components/EventQuestionsEditor';
import {
  hasChoiceQuestionWithoutOptions,
  questionDraftFromApi,
  questionsToPayload,
  type QuestionDraft,
} from '@/lib/events/questions';
import {
  MaxPerUserField,
  maxPerUserFromApi,
  maxPerUserToPayload,
} from '@/components/MaxPerUserField';
import {
  PostBookingRedirectEditor,
  isValidRedirectUrl,
  redirectToPayload,
} from '@/components/PostBookingRedirectEditor';
import type { PostBookingRedirect } from '@/lib/api/types';
import { LiveEventSettings } from '@/components/LiveEventSettings';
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
import { EventChangeRequests } from '@/components/EventChangeRequests';
import { ListingPreviewModal } from '@/components/ListingPreviewModal';
import { RejectionNotice } from '@/components/RejectionNotice';
import { describeRefusal, missingCopy } from '@/lib/listings/missing';
import { formatMoney, useCurrency } from '@/lib/currency';
import { useTimezone } from '@/lib/timezone_context';
import { BackLink, Badge, Button, Card, Input, StatusPill } from '@/lib/ui';

/** Display a UTC instant in the given zone (the event's own tz, or the
 *  portal-wide viewing tz when overridden). Display only. */
function fmt(iso: string, displayTz: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: displayTz,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

// The zone the datetime-local INPUTS are interpreted in on save (venue
// convention). Unchanged by the viewing-tz selector — scheduling stays anchored.
const tz = 'Asia/Kolkata';

/**
 * Convert a `<input type="datetime-local">` value (interpreted as Asia/Kolkata
 * by venue convention) into a UTC ISO string. Mirrors the helper in the
 * new-event page so edits round-trip through the same tz convention.
 */
function localToVenueTzIso(local: string, tzName: string): string {
  if (!local) return '';
  const asIfUtc = new Date(`${local}:00Z`);
  const wall = new Intl.DateTimeFormat('en-CA', {
    timeZone: tzName,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(asIfUtc);
  const [datePart, timePart] = wall.split(', ');
  const wallIso = `${datePart}T${timePart}Z`;
  const offsetMs = new Date(wallIso).getTime() - asIfUtc.getTime();
  return new Date(asIfUtc.getTime() - offsetMs).toISOString();
}

/** Convert a UTC ISO string into a `datetime-local` value in Asia/Kolkata. */
function isoToVenueTzLocal(iso: string, tzName: string): string {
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

export default function EventDetailPage() {
  const router = useRouter();
  const { venueId, eventId } = useParams<{ venueId: string; eventId: string }>();
  const tenantId = useSearchParams().get('tenantId') ?? '';
  const { user } = useAuth();
  const authed = Boolean(user);
  // Owners and Managers change the event; Staff can still take walk-ins at the door.
  const canWrite = useCan('events.write', tenantId);
  const canBook = useCan('bookings.create', tenantId);

  const { data: ev, isLoading } = useEvent(tenantId, eventId);
  // Recurring events share one gallery, stored on the series' first date.
  const { data: series } = useEventSeries(tenantId, ev?.seriesId ?? null);
  const { data: bookings, isLoading: bookingsLoading } = useEventBookings(tenantId, eventId);
  const publish = usePublishEvent(tenantId, venueId);
  const cancel = useCancelEvent(tenantId, venueId);
  const update = useUpdateEvent(tenantId, venueId);

  // Zone to DISPLAY times in: the event's own zone (falls back to the venue
  // convention `tz`), overridden by the portal-wide viewing tz when set.
  const { resolveTz } = useTimezone();
  const displayTz = resolveTz(ev?.tzName ?? tz);
  const currency = useCurrency({ venueId });

  const [editing, setEditing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // The customer-site preview. 'submit' is the preview that stands between
  // "Submit for review" and the submission itself, with the confirm inside it.
  const [preview, setPreview] = useState<'closed' | 'look' | 'submit'>('closed');
  // A draft, and an event Circls rejected, are the partner's to edit and
  // (re)submit; a rejected one goes back to review with "Submit again".
  const fixable = ev?.status === 'draft' || ev?.status === 'rejected';
  const submitLabel = ev?.status === 'rejected' ? 'Submit again' : 'Submit for review';
  // What the API says the event still lacks before review (the same list it
  // would refuse submission with), so the button can say so instead of failing.
  const stillNeeded = missingCopy(fixable ? ev?.missing : []);

  // Edit form state.
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [startsAtLocal, setStartsAtLocal] = useState('');
  const [endsAtLocal, setEndsAtLocal] = useState('');
  const [tiers, setTiers] = useState<TierDraft[]>([emptyTier()]);
  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  // null = no per-customer ticket limit; else the count input's string value.
  const [maxPerUser, setMaxPerUser] = useState<string | null>(null);
  const [redirect, setRedirect] = useState<PostBookingRedirect | null>(null);
  const [visibilityDraft, setVisibilityDraft] = useState<VisibilityDraft>(emptyVisibility());

  function startEdit() {
    if (!ev) return;
    setName(ev.name);
    setDescription(ev.description ?? '');
    setStartsAtLocal(ev.startsAt ? isoToVenueTzLocal(ev.startsAt, tz) : '');
    setEndsAtLocal(ev.endsAt ? isoToVenueTzLocal(ev.endsAt, tz) : '');
    setTiers(ev.tiers.length > 0 ? ev.tiers.map((t) => tierDraftFromApi(t, tz)) : [emptyTier()]);
    setQuestions((ev.questions ?? []).map(questionDraftFromApi));
    setMaxPerUser(maxPerUserFromApi(ev.maxPerUser));
    setRedirect(ev.postBookingRedirect ?? null);
    setVisibilityDraft(visibilityFromApi(ev));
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
    const timesErr = tierTimesError(tiers);
    if (timesErr) {
      setErrorMsg(timesErr);
      return;
    }
    // This older page edits the tiers but not the sub-events: each tier keeps
    // (or picks) one of the event's current sub-events.
    const { keyOf } = resolveTierGroups(tierGroupDraftsFrom(ev?.tierGroups));
    try {
      await update.mutateAsync({
        eventId,
        input: {
          name,
          description,
          ...(startsAtLocal && endsAtLocal
            ? { startsAt: localToVenueTzIso(startsAtLocal, tz), endsAt: localToVenueTzIso(endsAtLocal, tz) }
            : {}),
          tiers: tiersToPayload(tiers, { tz, keyOf }),
          questions: questionsToPayload(questions),
          maxPerUser: maxPerUserToPayload(maxPerUser),
          postBookingRedirect: redirectToPayload(redirect),
          ...visibilityToPayload(visibilityDraft),
        },
      });
      setEditing(false);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }

  const backHref = `/venues/${venueId}/events${tenantId ? `?tenantId=${tenantId}` : ''}`;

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
          <div className="flex items-center justify-between gap-3">
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">{ev.name}</h1>
            <div className="flex items-center gap-2">
              {ev.visibility !== 'public' && (
                <Badge tone="neutral" label={visibilityLabel(ev.visibility)} />
              )}
              <StatusPill status={ev.status} />
              {/* The event's page on the customer site, whatever its status —
                  the only way to see a draft as customers will. */}
              <Button variant="secondary" size="sm" disabled={!authed} onClick={() => setPreview('look')}>
                Preview
              </Button>
              {/* The org-level form handles both venue and standalone events,
                  so the copy opens there — seeded from this event, under this
                  page's tenant (which may not be the active organisation). */}
              {canWrite && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!authed}
                  onClick={() =>
                    router.push(
                      `/events/new?from=${ev.id}${tenantId ? `&tenantId=${tenantId}` : ''}`,
                    )
                  }
                >
                  Duplicate
                </Button>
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
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Description
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ev.description ?? <span className="text-slate-400">—</span>}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    When ({displayTz})
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    {ev.startsAt && ev.endsAt
                      ? `${fmt(ev.startsAt, displayTz)} → ${fmt(ev.endsAt, displayTz)}`
                      : 'Dates to be set'}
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
                <div className="sm:col-span-2">
                  <dt className="text-xs font-medium uppercase tracking-wide text-[#475569]">
                    Ticket tiers
                  </dt>
                  <dd className="mt-1 text-sm text-slate-700">
                    <EventTierList ev={ev} currency={currency} tz={displayTz} />
                  </dd>
                </div>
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
                    <Button variant="secondary" size="sm" disabled={!authed} onClick={startEdit}>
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
                    {/* A rejected event was never on sale: nothing to cancel. */}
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
                          ? 'This event is live. Cancelling takes it down for consumers.'
                          : 'This event is live.'}
                    </span>
                  </>
                )}
                {ev.status === 'cancelled' && (
                  <span className="text-xs text-slate-400">This event is cancelled and is read-only.</span>
                )}
              </div>
            </Card>
          )}

          {!editing && ev.status !== 'draft' && (
            <EventApplications
              tenantId={ev.tenantId}
              eventId={eventId}
              open={ev.visibility === 'access_code' && ev.entryMode === 'application'}
              live={ev.status === 'published'}
              questions={ev.applicationQuestions ?? []}
              canDecide={canWrite}
              fmt={(iso) => fmt(iso, displayTz)}
            />
          )}

          {!editing && ev.status === 'published' && (
            <>
              <LiveEventSettings
                key={ev.id}
                tiers={ev.tiers}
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
                <Input
                  label="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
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

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Input
                    label={`Starts (${tz})`}
                    type="datetime-local"
                    value={startsAtLocal}
                    onChange={(e) => setStartsAtLocal(e.target.value)}
                  />
                  <Input
                    label={`Ends (${tz})`}
                    type="datetime-local"
                    value={endsAtLocal}
                    onChange={(e) => setEndsAtLocal(e.target.value)}
                  />
                </div>

                <TiersEditor
                  value={tiers}
                  onChange={setTiers}
                  currency={currency}
                  groups={tierGroupDraftsFrom(ev.tierGroups)}
                  tz={tz}
                />

                <EventQuestionsEditor value={questions} onChange={setQuestions} />

                <EventVisibilityField value={visibilityDraft} onChange={setVisibilityDraft} />

                <MaxPerUserField value={maxPerUser} onChange={setMaxPerUser} />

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

          <EventImages
            eventId={ev?.seriesId && series ? series.events[0]!.id : eventId}
            readOnly={!canWrite}
          />

          <EventRegistrations
            bookings={bookings?.rows}
            isLoading={bookingsLoading}
            tiers={ev.tiers}
            eventName={ev.name}
            tenantId={ev.tenantId}
            eventId={eventId}
            questions={ev.questions}
            canAddRegistration={ev.status === 'published' && canBook}
            tz={displayTz}
            currency={currency}
          />
        </>
      )}
    </div>
  );
}

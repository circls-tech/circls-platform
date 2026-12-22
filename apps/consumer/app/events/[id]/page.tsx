'use client';
import { Suspense, use, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { tierTabs } from '@/lib/tier_groups';
import { cartAddOns } from '@/lib/add_ons';
import { AddOnPicker } from '@/components/AddOnPicker';
import Link from 'next/link';
import { Header } from '@/components/Header';
import { BackBar } from '@/components/BackBar';
import { LinkedText } from '@/components/LinkedText';
import { PreviewBanner } from '@/components/PreviewBanner';
import { StickyActionBar } from '@/components/StickyActionBar';
import { ImageCarousel } from '@/components/ImageCarousel';
import { LikeButton } from '@/components/LikeButton';
import { ShareButton } from '@/components/ShareButton';
import { headerPillRowClass } from '@/components/chips';
import { SportImage } from '@/components/SportImage';
import { OrgBrandBlock } from '@/components/OrgBrandBlock';
import { QuestionsSection } from '@/components/questions/QuestionsSection';
import { useEvent, useMyEventApplication, usePublicOrg } from '@/lib/api/consumer';
import { ApiError } from '@/lib/api/client';
import { usePublicCoupons } from '@/lib/api/checkout';
import { useAuth } from '@/lib/firebase/auth_context';
import {
  countryOfAddress,
  currencyForCountry,
  formatDateTime,
  formatPaise,
  formatPaiseExact,
  formatTierWindow,
} from '@/lib/format';
import { useCheckoutModal, useResumeCheckout } from '@/lib/checkout/CheckoutProvider';
import { inviteForEvent } from '@/lib/booking_invite';
import { SCRATCH_ID, usePreviewToken, useScratchListing } from '@/lib/preview';
import { ScratchStatusNote } from '@/components/ScratchStatusNote';
import type { PublicEventWithVenue } from '@/lib/api/types';
import { useItemView } from '@/lib/activity/ActivityProvider';
import { Badge, Button, Card } from '@/lib/ui';
import { AddressLink } from '@/components/AddressLink';
import { APPLY_PARAM, ApplyToAttend } from '@/components/ApplyToAttend';
import { OffersStrip } from '@/components/OffersStrip';

export default function EventPage({ params }: { params: Promise<{ id: string }> }) {
  // The preview token is read from the URL (useSearchParams), which the app
  // router only allows under a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <EventPageInner params={params} />
    </Suspense>
  );
}

function EventPageInner({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  // Preview mode (lib/preview.ts): a partner or reviewer looking at an
  // unapproved event as a customer will. Same page, booking turned off.
  const preview = usePreviewToken();
  // Scratch mode (lib/preview.ts): the event is not saved yet — the partner's
  // create form posts it here as they type, and nothing is fetched by id.
  const scratch = id === SCRATCH_ID;
  const scratchQ = useScratchListing<PublicEventWithVenue>(scratch, preview, 'event');
  // Invite-only events: the code the viewer entered. Set on submit — a second
  // read carries it and the server unlocks (or keeps `locked: true`). The
  // plain read stays the page's own, so a code check that fails for any
  // reason leaves the teaser on screen.
  const [codeInput, setCodeInput] = useState('');
  const [submittedCode, setSubmittedCode] = useState<string | undefined>(undefined);
  const eventQ = useEvent(scratch ? '' : id, preview);
  const unlockQ = useEvent(scratch ? '' : id, preview, submittedCode, {
    enabled: Boolean(submittedCode),
  });
  // An event people apply to attend: the visitor's application, which carries
  // the unlocked event once the organiser approved it.
  const byApplication = eventQ.data?.locked === true && eventQ.data.entryMode === 'application';
  const applicationQ = useMyEventApplication(id, { enabled: byApplication });
  useItemView('event', id, !preview && !scratch);
  const { openCheckout } = useCheckoutModal();
  const { user } = useAuth();
  const ev: PublicEventWithVenue | undefined = scratch
    ? scratchQ.listing
      ? { ...scratchQ.listing, images: scratchQ.images }
      : undefined
    : submittedCode && unlockQ.data
      ? unlockQ.data
      : ((byApplication ? applicationQ.data?.event : null) ?? eventQ.data);
  // Owning-org profile for the "Organised by" block; degrades to the compact
  // brand summary while loading or when the org is unavailable.
  const orgQ = usePublicOrg(ev?.brand?.slug ?? '');
  const checkingCode = Boolean(submittedCode) && unlockQ.isFetching;
  // Why the form is still showing after a try: the code was wrong, the API
  // refused more tries for now, or the check itself failed. Only the first is
  // the visitor's code being wrong, so only it says so.
  const codeProblem: string | null =
    !submittedCode || checkingCode
      ? null
      : unlockQ.isError
        ? unlockQ.error instanceof ApiError && unlockQ.error.code === 'event_access_code_attempts'
          ? unlockQ.error.message
          : 'We couldn’t check that code just now. Try again in a moment.'
        : unlockQ.data?.locked
          ? 'That code didn’t work — check it with the organiser and try again.'
          : null;
  const [qty, setQty] = useState<Record<string, number>>({});
  // Public offers for this event (partner- and Circls-funded alike); tapping
  // one carries it into checkout pre-applied.
  // A locked invite-only event shows no prices, so no offers either.
  const offersQ = usePublicCoupons(
    ev && !scratch && !ev.locked ? { itemType: 'event', itemId: ev.id } : null,
  );
  const offers = offersQ.data?.rows ?? [];
  const [offerCode, setOfferCode] = useState<string | null>(null);
  // Prices are denominated by the event's resolved location country.
  const currency = currencyForCountry(countryOfAddress(ev?.locAddressJson));

  const tiers = ev?.tiers ?? [];
  // Sub-events show as tabs; `?tab=<key>` links to one. Tickets picked under
  // one tab stay picked when another opens: one booking can span sub-events.
  const groups = ev?.tierGroups ?? [];
  const groupName = (key: string | null | undefined) => groups.find((g) => g.key === key)?.name ?? null;
  const tabs = tierTabs(groups, tiers);
  const searchParams = useSearchParams();
  const [tabKey, setTabKey] = useState<string | null>(null);
  const activeTab =
    tabs.find((t) => t.key === tabKey) ?? tabs.find((t) => t.key === searchParams.get('tab')) ?? tabs[0];
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeTabKey = activeTab?.key;
  useEffect(() => {
    const list = tabListRef.current;
    const tab = activeTabKey ? document.getElementById(`tier-tab-${activeTabKey}`) : null;
    if (!list || !tab) return;
    const left = tab.offsetLeft - list.offsetLeft;
    if (left < list.scrollLeft || left + tab.offsetWidth > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = Math.max(0, left - 16);
    }
  }, [activeTabKey]);
  function openTab(key: string) {
    setTabKey(key);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', key);
    window.history.replaceState(window.history.state, '', url);
  }
  const lines = tiers
    .filter((t) => (qty[t.id] ?? 0) > 0)
    .map((t) => {
      const sub = groupName(t.groupKey);
      return {
        tierId: t.id,
        // The sub-event first in checkout: two may each sell "Adult".
        tierName: sub ? `${sub} · ${t.name}` : t.name,
        quantity: qty[t.id] ?? 0,
        unitPricePaise: t.pricePaise,
      };
    });
  const totalSelected = lines.reduce((sum, l) => sum + l.quantity, 0);
  // Extras with the tickets: only those offered with the tiers picked.
  const [addOnQty, setAddOnQty] = useState<Record<string, number>>({});
  const pickedTierIds = lines.map((l) => l.tierId);
  const addOnLines = cartAddOns(ev?.addOns ?? [], addOnQty, pickedTierIds);
  const subtotalPaise =
    lines.reduce((sum, l) => sum + l.unitPricePaise * l.quantity, 0) +
    addOnLines.reduce((sum, a) => sum + a.unitPricePaise * a.quantity, 0);

  // The event's per-person cap (null = no limit) applies to the TOTAL across
  // all tiers; the server enforces the same cap across past bookings too.
  const maxPerUser = ev?.maxPerUser ?? null;
  const atEventMax = maxPerUser != null && totalSelected >= maxPerUser;

  function setTierQty(tierId: string, next: number, remaining: number | null) {
    let capped = remaining == null ? Math.max(0, next) : Math.min(Math.max(0, next), remaining);
    if (maxPerUser != null) {
      // Room left under the event cap, counting what's picked in OTHER tiers.
      const others = totalSelected - (qty[tierId] ?? 0);
      capped = Math.min(capped, Math.max(0, maxPerUser - others));
    }
    setQty((q) => ({ ...q, [tierId]: capped }));
  }

  // Sign-in interrupted a purchase on this page — reopen it, and put the tier
  // quantities back on the page so closing the modal doesn't reveal an empty
  // selection behind it.
  useResumeCheckout((item, prefill) => {
    if (item.kind === 'event') {
      // The code the event was unlocked with, so the page behind the modal
      // comes back unlocked too.
      if (item.accessCode) setSubmittedCode(item.accessCode);
      setQty(Object.fromEntries(item.lines.map((l) => [l.tierId, l.quantity])));
      setAddOnQty(Object.fromEntries((item.addOns ?? []).map((a) => [a.addOnId, a.quantity])));
    }
    openCheckout(item, prefill);
  });

  function book() {
    if (!ev || totalSelected === 0 || preview) return;
    const prefill: { name?: string; contact?: string; couponCode?: string } = {};
    if (user?.displayName) prefill.name = user.displayName;
    if (user?.phoneNumber) prefill.contact = user.phoneNumber;
    if (offerCode) prefill.couponCode = offerCode;
    openCheckout(
      {
        kind: 'event',
        eventId: ev.id,
        title: ev.name,
        lines,
        ...(addOnLines.length > 0 ? { addOns: addOnLines } : {}),
        currency,
        questions: ev.questions,
        invite: inviteForEvent(ev),
        ...(submittedCode ? { accessCode: submittedCode } : {}),
      },
      prefill,
    );
  }

  function renderTier(t: (typeof tiers)[number]) {
    const soldOut = t.remaining != null && t.remaining <= 0;
    const current = qty[t.id] ?? 0;
    const atMax = (t.remaining != null && current >= t.remaining) || atEventMax;
    return (
      <div
        key={t.id}
        className={[
          'flex items-center justify-between gap-3 rounded-xl border-[1.5px] border-ink px-3.5 py-2.5 transition-colors',
          current > 0 ? 'bg-pastel-butter/60' : 'bg-surface',
        ].join(' ')}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <p className="text-sm font-bold text-ink">{t.name}</p>
            <p className="font-display text-sm font-extrabold text-coral-deep">
              {t.pricePaise === 0 ? 'Free' : formatPaiseExact(t.pricePaise, currency)}
            </p>
          </div>
          {t.startsAt && t.endsAt && (
            <p className="mt-0.5 text-xs font-medium text-ink-soft">{formatTierWindow(t.startsAt, t.endsAt)}</p>
          )}
          {t.description && (
            <p className="mt-0.5 text-xs text-text-secondary">{t.description}</p>
          )}
        </div>
        {t.ended ? (
          <span className="shrink-0 text-xs font-medium text-text-secondary">Ended</span>
        ) : soldOut ? (
          <span className="shrink-0 text-xs font-medium text-text-secondary">Sold out</span>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label={`Decrease ${t.name}`}
              onClick={() => setTierQty(t.id, current - 1, t.remaining)}
              disabled={current <= 0}
              className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-ink bg-white text-sm font-bold leading-none text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30"
            >
              −
            </button>
            <span className="w-7 text-center font-display text-sm font-extrabold text-ink">
              {current}
            </span>
            <button
              type="button"
              aria-label={`Increase ${t.name}`}
              onClick={() => setTierQty(t.id, current + 1, t.remaining)}
              disabled={atMax}
              className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-ink bg-white text-sm font-bold leading-none text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30"
            >
              +
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      {preview ? <PreviewBanner noun="event" /> : <Header />}
      <main className="mx-auto max-w-3xl px-4 pt-8 pb-28">
        {!preview && <BackBar fallbackHref="/events" />}
        {scratch && scratchQ.status !== 'ready' ? (
          <ScratchStatusNote status={scratchQ.status} />
        ) : eventQ.isLoading ? (
          <p className="text-sm text-text-secondary">Loading event…</p>
        ) : eventQ.isError ? (
          <p className="text-sm font-semibold text-petal-red">
            {eventQ.error instanceof Error ? eventQ.error.message : 'Failed to load event'}
          </p>
        ) : !ev ? (
          <p className="text-sm text-text-secondary">Event not found.</p>
        ) : (
          <>
            <div className="mb-6 overflow-hidden rounded-card border-[2px] border-ink shadow-offset">
              <ImageCarousel
                images={ev.images}
                alt={ev.name}
                className="h-44 sm:h-56"
                variant="hero"
                fallback={
                  <SportImage input={{ tags: ev.venueTags }} alt={ev.name} className="h-44 sm:h-56" />
                }
              />
              <div className="bg-white p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-4xl font-extrabold text-ink">{ev.name}</h1>
                    {ev.isStandalone && <Badge tone="neutral" label="Event" />}
                  </div>
                  <div className={headerPillRowClass}>
                    {/* No share in preview: the event is not public yet, so the link would 404. */}
                    {!preview && (
                      <ShareButton
                        title={ev.name}
                        text={`${formatDateTime(ev.startsAt)} · ${ev.locationName}`}
                        itemType="event"
                        itemId={ev.id}
                        variant="inline"
                      />
                    )}
                    {!scratch && (
                      <LikeButton itemType="event" itemId={ev.id} name={ev.name} variant="inline" />
                    )}
                  </div>
                </div>
                <p className="mt-1 text-sm text-text-secondary">
                  {ev.startsAt ? formatDateTime(ev.startsAt) : 'Date and time to be set'}
                </p>
                {(ev.seriesOccurrences?.length ?? 0) > 1 && (
                  <div className="mt-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
                      Pick a date · {ev.seriesOccurrences!.length} upcoming
                    </p>
                    <div className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
                      {ev.seriesOccurrences!.map((occ) => {
                        const chipClass = [
                          'shrink-0 rounded-[var(--radius)] border-[2px] border-ink px-3 py-1.5 text-xs font-semibold',
                          occ.id === ev.id ? 'bg-ink text-white' : 'bg-white text-ink',
                          preview ? '' : 'hover:bg-ink/5',
                        ].join(' ');
                        const chipBody = (
                          <>
                            {formatDateTime(occ.startsAt)}
                            {occ.locationName !== ev.locationName && (
                              <span className="block text-[10px] font-normal opacity-75">
                                {occ.locationName}
                              </span>
                            )}
                          </>
                        );
                        // A preview token opens this one date only, so the
                        // other chips show where the dates will sit but don't
                        // navigate — they would land on a 404.
                        return preview ? (
                          <span
                            key={occ.id}
                            aria-current={occ.id === ev.id ? 'date' : undefined}
                            className={chipClass}
                          >
                            {chipBody}
                          </span>
                        ) : (
                          <Link
                            key={occ.id}
                            href={`/events/${occ.id}`}
                            aria-current={occ.id === ev.id ? 'date' : undefined}
                            className={chipClass}
                          >
                            {chipBody}
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                )}
                <p className="mt-2 text-sm font-medium text-ink">{ev.locationName}</p>
                <AddressLink addressJson={ev.locAddressJson} lat={ev.locLat} lng={ev.locLng} className="mt-2" />
                {/* Not a link from a scratch preview: the frame would leave
                    the posted listing behind. */}
                {!ev.isStandalone && ev.venueId && (
                  scratch ? (
                    <span className="mt-1 block text-sm font-semibold text-coral-deep underline">
                      More at {ev.venueName}
                    </span>
                  ) : (
                    <Link href={`/venues/${ev.venueId}`} className="mt-1 block text-sm font-semibold text-coral-deep underline">
                      More at {ev.venueName}
                    </Link>
                  )
                )}
              </div>
            </div>

            <Card className="flex flex-col gap-4">
              {ev.description && <LinkedText text={ev.description} className="text-sm text-text-secondary" />}

              {ev.locked && ev.entryMode === 'application' ? (
                <ApplyToAttend
                  event={ev}
                  application={applicationQ.data?.application ?? null}
                  loading={applicationQ.isLoading}
                  startOpen={searchParams.get(APPLY_PARAM) === '1'}
                />
              ) : ev.locked ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const next = codeInput.trim();
                    if (!next) return;
                    // Same code again (after a failed check): ask again.
                    if (next === submittedCode) void unlockQ.refetch();
                    else setSubmittedCode(next);
                  }}
                >
                  <p className="text-sm font-semibold text-ink">This event is invite-only.</p>
                  <p className="text-sm text-text-secondary">
                    Enter the access code from the organiser to see tickets and book.
                  </p>
                  <div className="flex gap-2">
                    <input
                      value={codeInput}
                      onChange={(e) => setCodeInput(e.target.value)}
                      placeholder="Access code"
                      aria-label="Access code"
                      autoComplete="off"
                      maxLength={64}
                      className="w-48 rounded-[var(--radius)] border-[2px] border-ink bg-white px-3 py-2 text-sm text-ink placeholder:text-text-secondary"
                    />
                    <Button type="submit" disabled={!codeInput.trim() || checkingCode}>
                      {checkingCode ? 'Checking…' : 'Unlock'}
                    </Button>
                  </div>
                  {codeProblem && (
                    <p role="alert" className="text-sm font-semibold text-petal-red">
                      {codeProblem}
                    </p>
                  )}
                </form>
              ) : tiers.length === 0 ? (
                <p className="text-sm text-text-secondary">
                  {scratch
                    ? 'Ticket tiers you add on the form appear here.'
                    : 'Tickets aren’t available for this event.'}
                </p>
              ) : (
                <div className="mt-2 flex flex-col gap-2.5">
                  {maxPerUser != null && (
                    <p className="text-xs font-medium text-text-secondary">
                      Limited to {maxPerUser} ticket{maxPerUser > 1 ? 's' : ''} per person for this event.
                    </p>
                  )}
                  {activeTab ? (
                    <>
                      <div ref={tabListRef} role="tablist" aria-label="Sub-events" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                        {tabs.map((tab) => {
                          const on = tab.key === activeTab.key;
                          const picked = tab.tiers.reduce((n, t) => n + (qty[t.id] ?? 0), 0);
                          return (
                            <button
                              key={tab.key}
                              type="button"
                              role="tab"
                              id={`tier-tab-${tab.key}`}
                              aria-selected={on}
                              aria-controls="tier-panel"
                              onClick={() => openTab(tab.key)}
                              className={[
                                'flex shrink-0 flex-col items-start rounded-card border-[2px] border-ink px-3 py-2 text-left transition-[background-color,box-shadow] duration-150',
                                on ? `${tab.tint} shadow-offset-sm` : 'bg-white hover:bg-sky-soft',
                              ].join(' ')}
                            >
                              <span className="font-display text-sm font-extrabold text-ink">{tab.name}</span>
                              <span className="text-xs text-ink-soft">
                                {picked > 0 ? `${picked} picked` : `from ${formatPaise(tab.fromPaise, currency)}`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      <div
                        role="tabpanel"
                        id="tier-panel"
                        aria-labelledby={`tier-tab-${activeTab.key}`}
                        className="flex flex-col gap-2.5"
                      >
                        {activeTab.tagline && <p className="text-sm text-text-secondary">{activeTab.tagline}</p>}
                        {activeTab.tiers.map(renderTier)}
                      </div>
                    </>
                  ) : (
                    tiers.map(renderTier)
                  )}

                  <div className="mt-2">
                    <AddOnPicker
                      addOns={ev.addOns ?? []}
                      viewTierIds={activeTab ? activeTab.tiers.map((t) => t.id) : null}
                    pickedTierIds={pickedTierIds}
                      qty={addOnQty}
                      onChange={setAddOnQty}
                      currency={currency}
                      noun="tickets"
                    />
                  </div>

                  <div className="mt-1 flex items-center justify-between border-t-[1.5px] border-dashed border-ink/25 pt-3 text-sm">
                    <span className="font-medium text-ink">Subtotal</span>
                    <span className="font-display font-extrabold text-ink">{formatPaiseExact(subtotalPaise, currency)}</span>
                  </div>
                  <p className="text-xs text-text-secondary">
                    {totalSelected === 0
                      ? 'Pick your tickets to continue.'
                      : `Review and confirm in the bar below.`}
                  </p>
                </div>
              )}
            </Card>

            <OffersStrip
              offers={offers}
              currency={currency}
              selected={offerCode}
              onSelect={setOfferCode}
              heading="Offers for this event"
            />

            {ev.brand && (
              <section className="mt-6">
                <Card>
                  <OrgBrandBlock brand={ev.brand} org={orgQ.data} variant="byline" label="Organised by" />
                </Card>
              </section>
            )}

            {/* Q&A with the organiser (#106 questions threads). Not in a
                preview: there is nothing to ask about yet, and the section's
                reads are for public listings. */}
            <section className="mt-8">
              {preview ? (
                <Card>
                  <h2 className="font-display text-xl font-extrabold text-ink">Questions</h2>
                  <p className="mt-1 text-sm text-text-secondary">
                    Customers can ask you questions here once the event is live.
                  </p>
                </Card>
              ) : (
                <QuestionsSection subjectType="event" subjectId={ev.id} subjectName={ev.name} />
              )}
            </section>
          </>
        )}
      </main>

      {ev && totalSelected > 0 && (
        <StickyActionBar
          maxWidthClass="max-w-3xl"
          summary={
            <>
              <span className="font-display font-extrabold text-ink">
                {totalSelected} ticket{totalSelected > 1 ? 's' : ''}
              </span>
              <span className="text-text-secondary"> · {formatPaiseExact(subtotalPaise, currency)}</span>
            </>
          }
          action={
            <Button
              onClick={book}
              disabled={Boolean(preview)}
              title={preview ? 'Booking is turned off in preview' : undefined}
            >
              {subtotalPaise === 0 ? 'Register' : `Book · ${formatPaiseExact(subtotalPaise, currency)}`}
            </Button>
          }
        />
      )}
    </div>
  );
}

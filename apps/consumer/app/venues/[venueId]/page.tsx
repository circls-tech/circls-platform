'use client';
import { Suspense, use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Header } from '@/components/Header';
import { BackBar } from '@/components/BackBar';
import { LinkedText } from '@/components/LinkedText';
import { PreviewBanner } from '@/components/PreviewBanner';
import { ImageCarousel } from '@/components/ImageCarousel';
import { AddressLink } from '@/components/AddressLink';
import { LikeButton } from '@/components/LikeButton';
import { ShareButton } from '@/components/ShareButton';
import { headerPillRowClass } from '@/components/chips';
import { cityOf } from '@/lib/location/geo';
import { SportImage } from '@/components/SportImage';
import { OrgBrandBlock } from '@/components/OrgBrandBlock';
import { QuestionsSection } from '@/components/questions/QuestionsSection';
import { SlideOver } from '@/components/questions/SlideOver';
import { matchSport } from '@/lib/sportImages';
import { MembershipCard } from '@/components/cards/MembershipCard';
import {
  useArenaSlots,
  usePublicOrg,
  useVenue,
  useVenueEvents,
  useVenueMemberships,
} from '@/lib/api/consumer';
import type { PublicArena, PublicEvent, PublicVenue } from '@/lib/api/types';
import { formatOpeningHours } from '@/lib/trust';
import {
  type CurrencyCode,
  currencyForCountry,
  formatDateTime,
  formatDayMonth,
  formatPaise,
  formatSlotRange,
  telHref,
} from '@/lib/format';
import { useCheckoutModal, useResumeCheckout } from '@/lib/checkout/CheckoutProvider';
import { inviteForCourts } from '@/lib/booking_invite';
import { usePublicCoupons } from '@/lib/api/checkout';
import { OffersStrip } from '@/components/OffersStrip';
import { loadVenueCart, saveVenueCart } from '@/lib/checkout/pending';
import type { CartSlot } from '@/lib/checkout/types';
import { MAX_CART_SLOTS } from '@/lib/checkout/limits';
import { usePreviewToken } from '@/lib/preview';
import { useActivity, useItemView } from '@/lib/activity/ActivityProvider';
import { Badge, Button, Card } from '@/lib/ui';

export default function VenuePage({ params }: { params: Promise<{ venueId: string }> }) {
  // The preview token is read from the URL (useSearchParams), which the app
  // router only allows under a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <VenuePageInner params={params} />
    </Suspense>
  );
}

function VenuePageInner({ params }: { params: Promise<{ venueId: string }> }) {
  const { venueId } = use(params);
  // Preview mode (lib/preview.ts): a partner or reviewer looking at an
  // unapproved venue as a customer will. Same page, booking turned off.
  const preview = usePreviewToken();
  const venueQ = useVenue(venueId, preview);
  useItemView('venue', venueId, !preview);
  const activity = useActivity();
  const eventsQ = useVenueEvents(venueId, preview);
  const membershipsQ = useVenueMemberships(venueId, preview);
  // This venue was merged into another: the API answered with that one, so
  // show its address. The cart and questions on the page are keyed by the id.
  const router = useRouter();
  const survivingId = venueQ.data?.venue.id;
  useEffect(() => {
    if (survivingId && survivingId !== venueId) router.replace(`/venues/${survivingId}`);
  }, [survivingId, venueId, router]);
  // Owning-org profile, enriches the "Hosted by" byline. Degrades to the
  // compact brand summary when still loading or the org is unavailable.
  const orgQ = usePublicOrg(venueQ.data?.venue.brand?.slug ?? '');
  // Cart of slots across the courts of THIS venue. Keyed by slot id; the booking
  // endpoint takes the combined slotIds and books them as one multi-arena
  // booking with a single payment.
  const [cart, setCart] = useState<Map<string, CartSlot>>(new Map());
  // Skips the persist effect's first run for each venue: it fires before the
  // restore below has been applied, and would write the previous venue's cart
  // under the new venue's key.
  const cartHydrated = useRef(false);
  // Restore a cart that a sign-in redirect interrupted. Done in an effect, not
  // a lazy initialiser, because sessionStorage doesn't exist during SSR and
  // reading it there would desync hydration.
  //
  // Replaces the cart outright rather than only filling it when something was
  // stored. Routing between two venues reuses this component — the dynamic
  // param changes but the instance doesn't — so leaving state alone when the
  // new venue has no saved cart carries the previous venue's slots over, and
  // booking from that page would claim slots belonging to the venue we left.
  useEffect(() => {
    cartHydrated.current = false;
    const saved = loadVenueCart(venueId);
    setCart(new Map(saved.map((s) => [s.id, s])));
  }, [venueId]);
  useEffect(() => {
    if (!cartHydrated.current) {
      cartHydrated.current = true;
      return;
    }
    saveVenueCart(venueId, [...cart.values()]);
  }, [venueId, cart]);
  // Prices at this venue are denominated by the venue's country.
  const currency = currencyForCountry(venueQ.data?.venue.address.country);

  function toggleCartSlot(slot: CartSlot) {
    // Only a selection the cart will take: a full cart leaves it unchanged.
    if (!cart.has(slot.id) && cart.size < MAX_CART_SLOTS) {
      activity.log('slot_select', { itemType: 'slot', itemId: slot.id, props: { venueId, arenaId: slot.arenaId } });
    }
    setCart((prev) => {
      const next = new Map(prev);
      if (next.has(slot.id)) next.delete(slot.id);
      // The API refuses a bigger booking, so stop the cart here rather than
      // letting the checkout fail late.
      else if (next.size < MAX_CART_SLOTS) next.set(slot.id, slot);
      return next;
    });
  }
  function removeFromCart(id: string) {
    setCart((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }
  function clearCart() {
    setCart(new Map());
  }

  // Sign-in interrupted a checkout on this page — reopen it with the cart's
  // clear-on-success wired back up.
  const { openCheckout } = useCheckoutModal();
  useResumeCheckout((item, prefill) => {
    openCheckout(item, prefill, { onSuccess: clearCart });
  });

  return (
    <div className="min-h-screen">
      {preview ? <PreviewBanner noun="venue" /> : <Header />}
      {/* No bottom reserve for the cart bar here: it is fixed, its height
          varies with the offers strip, and the footer below is the layout's,
          outside this page. CartBar measures itself onto the body instead. */}
      <main className="mx-auto max-w-5xl px-4 pb-8 pt-8">
        {!preview && <BackBar fallbackHref="/venues" />}
        {venueQ.isLoading ? (
          <p className="text-sm text-text-secondary">Loading venue…</p>
        ) : venueQ.isError ? (
          <p className="text-sm font-semibold text-petal-red">
            {venueQ.error instanceof Error ? venueQ.error.message : 'Failed to load venue'}
          </p>
        ) : !venueQ.data ? (
          <p className="text-sm text-text-secondary">Venue not found.</p>
        ) : (
          <>
            <div className="mb-6 overflow-hidden rounded-card border-[2px] border-ink shadow-offset">
              <ImageCarousel
                images={venueQ.data.venue.images}
                alt={venueQ.data.venue.name}
                label={matchSport(venueQ.data.venue.tags) ?? undefined}
                className="h-44 sm:h-56"
                variant="hero"
                fallback={
                  <SportImage
                    input={{ tags: venueQ.data.venue.tags }}
                    alt={venueQ.data.venue.name}
                    label={matchSport(venueQ.data.venue.tags) ?? undefined}
                    className="h-44 sm:h-56"
                  />
                }
              />
              <div className="bg-white p-5">
                <div className="flex items-start justify-between gap-3">
                  <h1 className="font-display text-4xl font-extrabold text-ink">{venueQ.data.venue.name}</h1>
                  <div className={headerPillRowClass}>
                    {/* No share in preview: the venue is not public yet, so the link would 404. */}
                    {!preview && (
                      <ShareButton
                        title={venueQ.data.venue.name}
                        text={cityOf(venueQ.data.venue.addressJson) ?? undefined}
                        itemType="venue"
                        itemId={venueQ.data.venue.id}
                        variant="inline"
                      />
                    )}
                    <LikeButton itemType="venue" itemId={venueQ.data.venue.id} name={venueQ.data.venue.name} variant="inline" />
                  </div>
                </div>
                {venueQ.data.venue.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {venueQ.data.venue.tags.map((tag) => (
                      <Badge key={tag} tone="sport" label={tag} />
                    ))}
                  </div>
                )}
                <div className="mt-2 flex flex-col items-start gap-1">
                  {venueQ.data.venue.contactPhone && (
                    <a
                      href={telHref(venueQ.data.venue.contactPhone)}
                      className="inline-flex items-center gap-1.5 text-sm text-text-secondary underline decoration-ink/30 underline-offset-2 transition-colors hover:text-coral-deep hover:decoration-current"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0" aria-hidden>
                        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                      </svg>
                      {venueQ.data.venue.contactPhone}
                    </a>
                  )}
                  {venueQ.data.venue.contactEmail && (
                    <a
                      href={`mailto:${venueQ.data.venue.contactEmail}`}
                      className="inline-flex items-center gap-1.5 text-sm text-text-secondary underline decoration-ink/30 underline-offset-2 transition-colors hover:text-coral-deep hover:decoration-current"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0" aria-hidden>
                        <rect x="2" y="4" width="20" height="16" rx="2" />
                        <path d="m22 7-10 5L2 7" />
                      </svg>
                      {venueQ.data.venue.contactEmail}
                    </a>
                  )}
                  <AddressLink
                    addressJson={venueQ.data.venue.addressJson}
                    lat={venueQ.data.venue.lat}
                    lng={venueQ.data.venue.lng}
                  />
                </div>
                {venueQ.data.venue.brand && (
                  <div className="mt-4 border-t-[1.5px] border-dashed border-ink/15 pt-4">
                    <OrgBrandBlock brand={venueQ.data.venue.brand} org={orgQ.data} label="Hosted by" />
                  </div>
                )}
              </div>
            </div>

            {/* About the venue */}
            <AboutVenue venue={venueQ.data.venue} />

            {/* Only what the venue has: a climbing gym with passes and no
                courts shouldn't open with "no courts". */}
            {venueQ.data.arenas.length > 0 && (
              <section className="mb-8">
                <h2 className="mb-3 font-display text-xl font-extrabold text-ink">Courts &amp; turfs</h2>
                <div className="flex flex-col gap-4">
                  {venueQ.data.arenas.map((arena) => (
                    <ArenaCard
                      key={arena.id}
                      arena={arena}
                      currency={currency}
                      cart={cart}
                      onToggleSlot={toggleCartSlot}
                      preview={preview}
                    />
                  ))}
                </div>
              </section>
            )}

            {(eventsQ.data?.length ?? 0) > 0 && (
              <section className="mb-8">
                <h2 className="mb-3 font-display text-xl font-extrabold text-ink">Events</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {eventsQ.data!.map((ev) => (
                    <EventCard key={ev.id} event={ev} currency={currency} preview={Boolean(preview)} />
                  ))}
                </div>
              </section>
            )}

            {(membershipsQ.data?.length ?? 0) > 0 && (
              <section className="mb-8">
                <h2 className="mb-3 font-display text-xl font-extrabold text-ink">Memberships</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {membershipsQ.data!.map((m) => (
                    <MembershipCard key={m.id} membership={m} />
                  ))}
                </div>
              </section>
            )}

            {eventsQ.isLoading || membershipsQ.isLoading ? (
              <p className="text-sm text-text-secondary">Loading events and memberships…</p>
            ) : eventsQ.isError || membershipsQ.isError ? (
              <p className="text-sm font-semibold text-petal-red">
                Some of what&apos;s on here couldn&apos;t be loaded. Refresh the page to try again.
              </p>
            ) : (
              venueQ.data.arenas.length === 0 &&
              !eventsQ.data?.length &&
              !membershipsQ.data?.length && (
                <Card>
                  <p className="text-sm text-text-secondary">Nothing to book here right now. Check back soon.</p>
                </Card>
              )
            )}

            {cart.size > 0 && (
              <CartBar
                cart={cart}
                venueId={venueQ.data.venue.id}
                venueName={venueQ.data.venue.name}
                venueTz={venueQ.data.venue.tzName}
                currency={currency}
                onRemove={removeFromCart}
                onClear={clearCart}
                preview={Boolean(preview)}
              />
            )}
          </>
        )}
      </main>

    </div>
  );
}

/** "About the venue" — description, amenities and opening hours. Contact and
 *  address live in the header card next to the maps link. Renders only the
 *  sections that have data, and nothing at all when the venue carries none. */
function AboutVenue({ venue }: { venue: PublicVenue }) {
  const hours = formatOpeningHours(venue.openingHours);
  const hasContent = Boolean(venue.description) || venue.amenities.length > 0 || Boolean(hours);
  if (!hasContent) return null;

  return (
    <section className="mb-8">
      <h2 className="mb-3 font-display text-xl font-extrabold text-ink">About the venue</h2>
      <Card className="flex flex-col gap-4">
        {venue.description && (
          <LinkedText text={venue.description} className="text-sm text-text-secondary" />
        )}

        {venue.amenities.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-ink">Amenities</h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {venue.amenities.map((a) => (
                <Badge key={a} tone="neutral" label={a} />
              ))}
            </div>
          </div>
        )}

        {hours && (
          <div className="mt-2">
            <h3 className="text-sm font-semibold text-ink">Opening hours</h3>
            <dl className="mt-2 space-y-1 text-sm">
              {hours.map((row) => (
                <div key={row.day} className="flex items-baseline gap-4">
                  <dt className="w-28 shrink-0 text-ink-soft">{row.day}</dt>
                  <dd className={row.closed ? 'text-text-secondary' : 'font-semibold text-ink'}>
                    {row.label}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </Card>
    </section>
  );
}

/** Today's local date as YYYY-MM-DD for the date input default. */
function todayLocal(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 10);
}

/** Local-day [start, end) ISO bounds for a YYYY-MM-DD date. */
function dayBounds(date: string): { from: string; to: string } {
  const start = new Date(`${date}T00:00:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60_000);
  return { from: start.toISOString(), to: end.toISOString() };
}

function ArenaCard({
  arena,
  currency,
  cart,
  onToggleSlot,
  preview,
}: {
  arena: PublicArena;
  currency: CurrencyCode;
  cart: Map<string, CartSlot>;
  onToggleSlot: (slot: CartSlot) => void;
  /** The page's preview token, so a pending court's slots open with it. */
  preview: string | null;
}) {
  const [date, setDate] = useState(todayLocal());
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const { from, to } = dayBounds(date);
  const slotsQ = useArenaSlots(arena.id, from, to, true, preview);
  const slots = slotsQ.data ?? [];

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-extrabold text-ink">{arena.name}</h3>
          <p className="mt-0.5 text-sm text-text-secondary">
            {arena.sport ?? 'General'}
            {arena.capacity != null ? ` · up to ${arena.capacity}` : ''}
            {/* Q&A on this court (#106); threads load lazily when the panel
                opens. Not offered in a preview — nothing to ask about yet. */}
            {!preview && (
              <>
                {' · '}
                <button
                  type="button"
                  onClick={() => setQuestionsOpen(true)}
                  className="font-semibold text-coral-deep underline"
                >
                  Questions
                </button>
              </>
            )}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-text-secondary">
          Date
          <input
            type="date"
            value={date}
            min={todayLocal()}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-[var(--radius)] border-[2px] border-ink px-2 py-1 text-sm text-ink"
          />
        </label>
      </div>

      <SlideOver
        open={questionsOpen}
        onClose={() => setQuestionsOpen(false)}
        ariaLabel={`Questions about ${arena.name}`}
        title={
          <h3 className="truncate font-display text-lg font-extrabold text-ink">
            Questions · {arena.name}
          </h3>
        }
      >
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <QuestionsSection
            subjectType="arena"
            subjectId={arena.id}
            subjectName={arena.name}
            showHeading={false}
          />
        </div>
      </SlideOver>

      <div className="mt-4">
        {slotsQ.isLoading ? (
          <p className="text-sm text-text-secondary">Loading slots…</p>
        ) : slotsQ.isError ? (
          <p className="text-sm font-semibold text-petal-red">
            {slotsQ.error instanceof Error ? slotsQ.error.message : 'Failed to load slots'}
          </p>
        ) : slots.length === 0 ? (
          <p className="text-sm text-text-secondary">No open slots for this day.</p>
        ) : (
          <>
            <p className="mb-2 text-xs text-text-secondary">
              {cart.size >= MAX_CART_SLOTS
                ? `Your cart is full — a booking can hold up to ${MAX_CART_SLOTS} slots.`
                : `Tap to add slots to your cart — mix courts and book them together (up to ${MAX_CART_SLOTS} per booking).`}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
              {slots.map((slot) => {
                const slotLabel = formatSlotRange(slot.startAt, slot.endAt);
                const inCart = cart.has(slot.id);
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() =>
                      onToggleSlot({
                        id: slot.id,
                        arenaId: arena.id,
                        arenaName: arena.name,
                        startAt: slot.startAt,
                        endAt: slot.endAt,
                        pricePaise: slot.pricePaise,
                      })
                    }
                    aria-pressed={inCart}
                    className={[
                      'flex min-h-[3rem] flex-col items-start justify-center rounded-[var(--radius)] border-[2px] px-3 py-2 text-left transition-colors',
                      inCart
                        ? 'border-ink bg-coral text-ink shadow-offset-sm'
                        : 'border-ink bg-white hover:bg-coral-soft',
                    ].join(' ')}
                  >
                    <span className="text-xs font-medium leading-tight tabular-nums text-ink sm:text-sm">{slotLabel}</span>
                    <span className="text-xs text-text-secondary">{formatPaise(slot.pricePaise, currency)}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

/**
 * Floating cart bar (venue-scoped). Collects slots across courts; expands to a
 * removable line-item list and checks out the whole cart as one booking + one
 * payment. Fixed to the viewport bottom so it's reachable without scrolling —
 * most useful on mobile, where the slot grids are tall.
 */
function CartBar({
  cart,
  venueId,
  venueName,
  venueTz,
  currency,
  onRemove,
  onClear,
  preview,
}: {
  cart: Map<string, CartSlot>;
  venueId: string;
  venueName: string;
  venueTz: string | undefined;
  currency: CurrencyCode;
  onRemove: (id: string) => void;
  onClear: () => void;
  /** Preview mode: the cart fills as usual, but cannot be booked. */
  preview: boolean;
}) {
  const { openCheckout } = useCheckoutModal();
  const [expanded, setExpanded] = useState(false);
  const [offerCode, setOfferCode] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // The bar is fixed, and its height changes with the offers strip, the
  // expanded cart and how far the chips wrap — which on a phone is most of a
  // screen — so no padding class can reserve the right amount. The reserve
  // also has to sit below the LAYOUT's footer, not below this page, or the
  // footer is what ends up under the bar.
  //
  // It has to be a real element, too: `body` is `min-h-full`, so its own box
  // is one viewport tall and the page overflows it — and neither padding on
  // an overflowed flex container nor a margin on its last child counts toward
  // scrollable overflow. A sibling with a height does.
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const spacer = document.createElement('div');
    spacer.setAttribute('aria-hidden', 'true');
    // body is a flex column, and its items are already overflowing it, so an
    // unguarded spacer is shrunk straight back to nothing.
    spacer.style.flexShrink = '0';
    document.body.appendChild(spacer);
    const apply = () => {
      spacer.style.height = `${el.offsetHeight}px`;
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => {
      ro.disconnect();
      spacer.remove();
    };
  }, []);

  // Stable order: by court name, then start time.
  const items = [...cart.values()].sort(
    (a, b) => a.arenaName.localeCompare(b.arenaName) || a.startAt.localeCompare(b.startAt),
  );
  const total = items.reduce((sum, i) => sum + i.pricePaise, 0);
  const courts = new Set(items.map((i) => i.arenaId)).size;
  const n = items.length;
  const slotIds = items.map((i) => i.id);

  // A venue has no single price to test a coupon's minimum order against, so
  // the offers are listed for the cart itself — there is nothing to list until
  // a slot is in it.
  const offersQ = usePublicCoupons(slotIds.length > 0 ? { itemType: 'slot', slotIds } : null);
  const offers = offersQ.data?.rows ?? [];

  // Derived, never stored: dropping a slot can put the cart under a code's
  // minimum, and a selection kept past that would reach checkout only to be
  // refused there.
  const appliedCode = offers.some((o) => o.code === offerCode) ? offerCode : null;

  function book() {
    if (preview) return;
    const invite = inviteForCourts({ id: venueId, name: venueName, timeZone: venueTz }, items);
    openCheckout(
      {
        kind: 'slot',
        slotIds,
        title: `${venueName} · ${n} slot${n > 1 ? 's' : ''}${courts > 1 ? ` · ${courts} courts` : ''}`,
        currency,
        ...(invite ? { invite } : {}),
      },
      appliedCode ? { couponCode: appliedCode } : {},
      { onSuccess: onClear },
    );
  }

  return (
    <div
      ref={barRef}
      className="fixed inset-x-0 bottom-0 z-40 border-t-[2px] border-ink bg-white shadow-offset-sm [padding-bottom:env(safe-area-inset-bottom)]"
    >
      <div className="mx-auto max-w-5xl px-4">
        {expanded && (
          <div className="max-h-64 overflow-y-auto border-b-[1.5px] border-dashed border-ink/20 py-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-display text-sm font-extrabold text-ink">Your cart</span>
              <button type="button" onClick={onClear} className="text-xs font-medium text-text-secondary underline">
                Clear all
              </button>
            </div>
            <ul className="flex flex-col gap-1.5">
              {items.map((i) => {
                const { day, month } = formatDayMonth(i.startAt);
                return (
                  <li key={i.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-ink">
                      <span className="font-medium">{i.arenaName}</span>
                      <span className="text-text-secondary"> · {day} {month} · {formatSlotRange(i.startAt, i.endAt)}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="tabular-nums text-text-secondary">{formatPaise(i.pricePaise, currency)}</span>
                      <button
                        type="button"
                        onClick={() => onRemove(i.id)}
                        aria-label={`Remove ${i.arenaName} slot`}
                        className="rounded px-1.5 text-lg leading-none text-text-secondary hover:text-petal-red"
                      >
                        ×
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <OffersStrip
          offers={offers}
          currency={currency}
          selected={appliedCode}
          onSelect={setOfferCode}
          heading="Offers on this booking"
          variant="bare"
        />
        <div className="flex items-center justify-between gap-3 py-3">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-col items-start text-left"
            aria-expanded={expanded}
          >
            <span className="font-display text-sm font-extrabold text-ink">
              {n} slot{n > 1 ? 's' : ''} · {courts} court{courts > 1 ? 's' : ''} · {formatPaise(total, currency)}
            </span>
            <span className="text-xs text-text-secondary underline">{expanded ? 'Hide cart' : 'View cart'}</span>
          </button>
          <Button
            onClick={book}
            disabled={preview}
            title={preview ? 'Booking is turned off in preview' : undefined}
          >
            Book {n} slot{n > 1 ? 's' : ''}
          </Button>
        </div>
      </div>
    </div>
  );
}

function EventCard({
  event,
  currency,
  preview,
}: {
  event: PublicEvent;
  currency: CurrencyCode;
  /** In preview the venue's events are not public yet, so there is nothing shareable. */
  preview: boolean;
}) {
  // Invite-only: the price and tickets stay behind the organiser's code.
  const locked = Boolean(event.locked);
  const isFree = !locked && event.pricePaise === 0;
  return (
    <Card className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {locked && (
            <span className="mb-1 inline-block rounded-lg border-[2px] border-ink bg-ink px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
              Invite only
            </span>
          )}
          <h3 className="font-display text-lg font-extrabold text-ink">{event.name}</h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!preview && (
            <ShareButton title={event.name} text={formatDateTime(event.startsAt)} itemType="event" itemId={event.id} />
          )}
          <LikeButton itemType="event" itemId={event.id} name={event.name} />
        </div>
      </div>
      <p className="mt-0.5 text-sm text-text-secondary">
        {formatDateTime(event.startsAt)}
        {(event.seriesCount ?? 1) > 1 && (
          <span className="font-medium text-ink"> · {event.seriesCount} dates</span>
        )}
      </p>
      {event.description && (
        <p className="mt-2 text-sm text-text-secondary line-clamp-3">{event.description}</p>
      )}
      <div className="mt-3 flex items-center gap-2 text-sm text-text-secondary">
        <span className="font-medium text-ink">
          {locked ? 'Invite only' : formatPaise(event.pricePaise, currency)}
        </span>
        {event.capacity != null && <span>· {event.capacity} seats</span>}
      </div>
      <div className="mt-auto pt-4">
        {/* Tickets are tier-based; pick quantities on the event detail page. */}
        <Link href={`/events/${event.id}`}>
          <Button size="sm">
            {locked ? 'Enter access code' : isFree ? 'View & register' : 'View tickets'}
          </Button>
        </Link>
      </div>
    </Card>
  );
}

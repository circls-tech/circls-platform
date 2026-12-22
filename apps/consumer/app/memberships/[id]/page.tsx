'use client';
import { Suspense, use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Header } from '@/components/Header';
import { BackBar } from '@/components/BackBar';
import { LinkedText } from '@/components/LinkedText';
import { PreviewBanner } from '@/components/PreviewBanner';
import { StickyActionBar } from '@/components/StickyActionBar';
import { LikeButton } from '@/components/LikeButton';
import { ShareButton } from '@/components/ShareButton';
import { OrgBrandBlock } from '@/components/OrgBrandBlock';
import { QuestionsSection } from '@/components/questions/QuestionsSection';
import { OffersStrip } from '@/components/OffersStrip';
import { useMembership, usePublicOrg } from '@/lib/api/consumer';
import { usePublicCoupons } from '@/lib/api/checkout';
import { useAuth } from '@/lib/firebase/auth_context';
import { currencyForCountry, formatPaise, passRulesLines, planLength } from '@/lib/format';
import {
  type Cart,
  canAdd,
  cartFromLines,
  cartLines,
  cartPayload,
  cartTitle,
  cartTotals,
  maxFor,
  minFor,
  reconcileCart,
  stepTier,
  toggleTier,
} from '@/lib/membership_cart';
import { membershipScope } from '@/lib/trust';
import { useCheckoutModal, useResumeCheckout } from '@/lib/checkout/CheckoutProvider';
import { cartAddOns } from '@/lib/add_ons';
import { AddOnPicker } from '@/components/AddOnPicker';
import { inviteForMembership } from '@/lib/booking_invite';
import { SCRATCH_ID, usePreviewToken, useScratchListing } from '@/lib/preview';
import { ScratchStatusNote } from '@/components/ScratchStatusNote';
import { useItemView } from '@/lib/activity/ActivityProvider';
import type { MembershipBenefits, PublicMembershipTier, PublicMembershipWithScope } from '@/lib/api/types';
import { Badge, Button, Card } from '@/lib/ui';
import { tierTabs } from '@/lib/tier_groups';

/** Render the typed benefits list (PR #110) as a "What's included" list: each
 *  item has a label and an optional detail line. Nothing renders when empty. */
function Benefits({ benefits }: { benefits: MembershipBenefits }) {
  const items = benefits?.items ?? [];
  if (items.length === 0) return null;
  return (
    <div>
      <h2 className="font-display text-lg font-extrabold text-ink">What&apos;s included</h2>
      <ul className="mt-2 space-y-1.5 text-sm text-text-secondary">
        {items.map((b, i) => (
          <li key={i} className="flex gap-2">
            <span aria-hidden className="select-none font-bold text-coral-deep">✓</span>
            <span>
              <span className="font-medium text-text-primary">{b.label}</span>
              {b.detail && <span className="text-text-secondary"> — {b.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function MembershipPage({ params }: { params: Promise<{ id: string }> }) {
  // The preview token is read from the URL (useSearchParams), which the app
  // router only allows under a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <MembershipPageInner params={params} />
    </Suspense>
  );
}

function MembershipPageInner({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  // Preview mode (lib/preview.ts): a partner or reviewer looking at an
  // unapproved plan as a customer will. Same page, buying turned off.
  const preview = usePreviewToken();
  // Scratch mode (lib/preview.ts): the plan is not saved yet — the partner's
  // create form posts it here as they type, and nothing is fetched by id.
  const scratch = id === SCRATCH_ID;
  const scratchQ = useScratchListing<PublicMembershipWithScope>(scratch, preview, 'membership');
  const membershipQ = useMembership(scratch ? '' : id, preview);
  useItemView('membership', id, !preview && !scratch);
  const { openCheckout } = useCheckoutModal();
  const { user } = useAuth();
  const m: PublicMembershipWithScope | undefined = scratch
    ? scratchQ.listing
      ? { ...scratchQ.listing, artworkUrl: scratchQ.images[0]?.url ?? null }
      : undefined
    : membershipQ.data;
  // Enrich with the full org profile when we know the brand slug. Degrades to
  // the compact brand summary (name + logo) if this 404s or is still loading.
  const orgQ = usePublicOrg(m?.brand?.slug ?? '');

  // Public offers on this plan (partner- and Circls-funded alike); tapping one
  // carries it into checkout pre-applied. Listed against the cheapest tier, so
  // a code is only offered when the smallest purchase can use it.
  const offersQ = usePublicCoupons(m && !scratch ? { itemType: 'membership', itemId: m.id } : null);
  const offers = offersQ.data?.rows ?? [];
  const [offerCode, setOfferCode] = useState<string | null>(null);

  const scope = m ? membershipScope(m) : null;
  // Prices are denominated by the plan's venue/tenant country.
  const currency = currencyForCountry(m?.country);

  // Explicit selection only — the sticky Buy bar appears once a tier is tapped,
  // matching the event (tickets) and venue (slot cart) flows.
  const [selectedTierId, setSelectedTierId] = useState<string | null>(null);
  const tiers = m?.tiers ?? [];
  const multiTier = tiers.length > 1;
  const selectedTier: PublicMembershipTier | undefined = tiers.find(
    (t) => t.id === selectedTierId,
  );
  // The order: one or several tiers, a quantity of each, paid for together.
  // `selectedTier` above is only the tier last tapped, whose benefits show.
  const [cart, setCart] = useState<Cart>({});
  const lines = cartLines(cart, tiers);
  // Extras with the passes: only those offered with the tiers in the order.
  const [addOnQty, setAddOnQty] = useState<Record<string, number>>({});
  const pickedTierIds = lines.map((l) => l.tier.id);
  const addOnLines = cartAddOns(m?.addOns ?? [], addOnQty, pickedTierIds);
  const passTotals = cartTotals(lines);
  const totals = {
    ...passTotals,
    totalPaise: passTotals.totalPaise + addOnLines.reduce((n, a) => n + a.unitPricePaise * a.quantity, 0),
  };
  // When the plan reloads — after a purchase, or because stock moved — the
  // order follows it: what is no longer sold goes, what no longer fits is trimmed.
  useEffect(() => {
    setCart((c) => reconcileCart(c, m?.tiers ?? []));
  }, [m]);
  /** Bought: the order is done, so the next tap starts a new one. */
  function clearOrder() {
    setCart({});
    setAddOnQty({});
    setSelectedTierId(null);
  }

  // Tiers in partner-named groups show as tabs; `?tab=<group key>` links to one.
  const searchParams = useSearchParams();
  const tabs = tierTabs(m?.tierGroups, tiers);
  const [tabKey, setTabKey] = useState<string | null>(null);
  const activeTab =
    tabs.find((t) => t.key === tabKey) ?? tabs.find((t) => t.key === searchParams.get('tab')) ?? tabs[0];
  // On a phone the tab row scrolls sideways: bring the open tab into view
  // (a ?tab= link may open one past the edge), moving only the row.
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
    // Replace, don't push: switching tabs isn't a page to go Back through. The
    // rest of the query (a preview token, say) stays.
    const url = new URL(window.location.href);
    url.searchParams.set('tab', key);
    window.history.replaceState(window.history.state, '', url);
  }

  // Sign-in interrupted a purchase on this page — reopen it, and reselect the
  // tier they had chosen so the page matches the modal.
  useResumeCheckout((item, prefill) => {
    if (item.kind === 'membership') {
      const resumed: Cart = item.lines?.length
        ? cartFromLines(item.lines)
        : item.membershipTierId
          ? { [item.membershipTierId]: 1 }
          : {};
      const firstId = Object.keys(resumed)[0];
      if (firstId) {
        setCart(resumed);
        setAddOnQty(Object.fromEntries((item.addOns ?? []).map((a) => [a.addOnId, a.quantity])));
        setSelectedTierId(firstId);
        const tab = tabs.find((t) => t.tiers.some((x) => x.id === firstId));
        if (tab) setTabKey(tab.key);
      }
    }
    openCheckout(item, prefill, { onSuccess: clearOrder });
  });

  function renderTier(t: PublicMembershipTier) {
    const inOrder = cart[t.id] ?? 0;
    const selected = inOrder > 0;
    const soldOut = t.remaining === 0;
    // Not sold out, but its minimum no longer fits: too few left, or the order is full.
    const noRoom = !selected && !soldOut && !canAdd(t, cart);
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => {
          setCart((c) => toggleTier(c, t));
          setSelectedTierId(selected ? null : t.id);
        }}
        disabled={soldOut || noRoom}
        aria-pressed={selected}
        className={[
          'flex w-full items-start justify-between gap-4 rounded-card border-[2px] bg-white px-4 py-3.5 text-left shadow-offset-sm transition-[transform,box-shadow,border-color] duration-150',
          selected ? 'border-coral-deep' : 'border-ink',
          soldOut
            ? 'opacity-60'
            : 'hover:-translate-x-0.5 hover:-translate-y-0.5 hover:shadow-offset',
        ].join(' ')}
      >
        <div className="min-w-0">
          <p className="font-display text-lg font-extrabold text-ink">{t.name}</p>
          {t.description && (
            <p className="mt-0.5 text-sm text-text-secondary">{t.description}</p>
          )}
          {/* What the venue checks at the door, so nobody buys a pass they
              can't use. */}
          {passRulesLines(t.passRules).length > 0 && (
            <p className="mt-1 text-xs font-medium text-ink-soft">{passRulesLines(t.passRules).join(' · ')}</p>
          )}
          {t.passRules?.doorNote && (
            <p className="mt-0.5 text-xs text-ink-soft">At the door: {t.passRules.doorNote}</p>
          )}
          {minFor(t) > 1 && (
            <p className="mt-1 text-xs font-medium text-ink-soft">Sold {minFor(t)} or more at a time</p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className="font-display text-xl font-extrabold text-ink">{formatPaise(t.pricePaise, currency)}</p>
          <p className="text-xs text-ink-soft">/ {planLength(t)}</p>
          {soldOut ? (
            <p className="mt-1 text-xs font-semibold text-petal-red">Sold out</p>
          ) : (
            t.remaining != null && (
              <p className="mt-1 text-xs text-ink-soft">{t.remaining} left</p>
            )
          )}
          {selected && (
            <p className="mt-1 text-xs font-semibold text-coral-deep">{inOrder} in your order</p>
          )}
        </div>
      </button>
    );
  }

  function buy() {
    if (!m || preview || lines.length === 0) return;
    const prefill: { name?: string; contact?: string; couponCode?: string } = {};
    if (user?.displayName) prefill.name = user.displayName;
    if (user?.phoneNumber) prefill.contact = user.phoneNumber;
    if (offerCode) prefill.couponCode = offerCode;
    openCheckout(
      {
        kind: 'membership',
        membershipId: m.id,
        title: cartTitle(m.name, lines),
        currency,
        // One pass of one tier goes as it always has; anything more as lines.
        ...(lines.length === 1 && totals.passes === 1
          ? { membershipTierId: lines[0]!.tier.id }
          : { lines: cartPayload(lines) }),
        ...(addOnLines.length > 0 ? { addOns: addOnLines } : {}),
        invite: inviteForMembership(m),
      },
      prefill,
      { onSuccess: clearOrder },
    );
  }

  return (
    <div className="min-h-screen">
      {preview ? <PreviewBanner noun="membership" /> : <Header />}
      <main className={`mx-auto max-w-3xl px-4 pt-8${lines.length > 1 ? ' pb-48' : lines.length === 1 ? ' pb-32' : ' pb-8'}`}>
        {!preview && <BackBar fallbackHref="/memberships" />}
        {scratch && scratchQ.status !== 'ready' ? (
          <ScratchStatusNote status={scratchQ.status} />
        ) : membershipQ.isLoading ? (
          <p className="text-sm text-text-secondary">Loading membership…</p>
        ) : membershipQ.isError ? (
          <p className="text-sm font-semibold text-petal-red">
            {membershipQ.error instanceof Error ? membershipQ.error.message : 'Failed to load membership'}
          </p>
        ) : !m || !scope ? (
          <p className="text-sm text-text-secondary">Membership not found.</p>
        ) : (
          <>
            <div className="mb-6 overflow-hidden rounded-card border-[2px] border-ink shadow-offset">
              {m.artworkUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={m.artworkUrl}
                  alt={m.name}
                  className="h-44 w-full border-b-[2px] border-ink object-cover sm:h-56"
                />
              ) : null}
              <div className="bg-lav p-6 text-ink">
                {/* Wraps so the pills drop to their own line on a phone. */}
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-ink-soft">{scope.label}</p>
                  {scope.brandWide && <Badge tone="neutral" label="Brand-wide" />}
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    {/* No share in preview: the plan is not public yet, so the link would 404. */}
                    {!preview && (
                      <ShareButton
                        title={m.name}
                        text={scope.brandWide ? m.brand?.name : scope.label}
                        itemType="membership"
                        itemId={m.id}
                        variant="inline"
                      />
                    )}
                    {!scratch && (
                      <LikeButton itemType="membership" itemId={m.id} name={m.name} variant="inline" />
                    )}
                  </div>
                </div>
                <h1 className="mt-1 font-display text-4xl font-extrabold">{m.name}</h1>
                {m.description && <LinkedText text={m.description} className="mt-2 text-sm text-ink-soft" />}
                <div className="mt-4 font-display text-2xl font-extrabold">
                  {multiTier && <span className="font-sans text-xs font-medium text-ink-soft">from </span>}
                  {formatPaise(m.pricePaise, currency)}{' '}
                  <span className="font-sans text-xs font-medium text-ink-soft">/ {planLength(m)}</span>
                </div>
              </div>
            </div>

            <Card className="flex flex-col gap-5">
              {tiers.length === 0 ? (
                <p className="text-sm text-text-secondary">
                  {scratch
                    ? 'Tiers you add on the form appear here.'
                    : 'This membership isn’t available right now.'}
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {multiTier && (
                    <h2 className="font-display text-lg font-extrabold text-ink">Choose a tier</h2>
                  )}
                  {activeTab ? (
                    <>
                      <div ref={tabListRef} role="tablist" aria-label="Tier groups" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                        {tabs.map((tab) => {
                          const on = tab.key === activeTab.key;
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
                              <span className="text-xs text-ink-soft">from {formatPaise(tab.fromPaise, currency)}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div
                        role="tabpanel"
                        id="tier-panel"
                        aria-labelledby={`tier-tab-${activeTab.key}`}
                        className="flex flex-col gap-3"
                      >
                        {activeTab.tagline && <p className="text-sm text-text-secondary">{activeTab.tagline}</p>}
                        {activeTab.tiers.map(renderTier)}
                      </div>
                    </>
                  ) : (
                    tiers.map(renderTier)
                  )}
                  <AddOnPicker
                    addOns={m.addOns ?? []}
                    viewTierIds={activeTab ? activeTab.tiers.map((t) => t.id) : null}
                    pickedTierIds={pickedTierIds}
                    qty={addOnQty}
                    onChange={setAddOnQty}
                    currency={currency}
                    noun="passes"
                  />
                  <p className="text-xs text-text-secondary">
                    {lines.length > 0
                      ? 'Set how many of each in the bar below, then confirm.'
                      : multiTier
                        ? 'Pick one or more tiers to continue.'
                        : 'Tap the plan to continue.'}
                  </p>
                </div>
              )}

              <Benefits benefits={selectedTier?.benefits ?? m.benefits} />

              {m.terms && (
                <div>
                  <h2 className="font-display text-lg font-extrabold text-ink">Terms</h2>
                  <LinkedText text={m.terms} className="mt-2 text-sm text-text-secondary" />
                </div>
              )}

              {m.venueId && (
                scratch ? (
                  <span className="text-sm font-semibold text-coral-deep underline">More at {m.scopeName}</span>
                ) : (
                  <Link href={`/venues/${m.venueId}`} className="text-sm font-semibold text-coral-deep underline">
                    More at {m.scopeName}
                  </Link>
                )
              )}
            </Card>

            <OffersStrip
              offers={offers}
              currency={currency}
              selected={offerCode}
              onSelect={setOfferCode}
              heading="Offers on this plan"
            />

            {m.brand && (
              <section className="mt-6">
                <OrgBrandBlock brand={m.brand} org={orgQ.data} variant="full" label="Offered by" />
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
                    Customers can ask you questions here once the plan is live.
                  </p>
                </Card>
              ) : (
                <QuestionsSection subjectType="membership" subjectId={m.id} subjectName={m.name} />
              )}
            </section>
          </>
        )}
      </main>

      {lines.length > 0 && (
        <StickyActionBar
          maxWidthClass="max-w-3xl"
          summary={
            // One row per tier in the order: how many, and what that comes to.
            <div className="flex flex-col gap-1.5">
              {lines.map(({ tier, quantity }) => (
                <div key={tier.id} className="flex items-center gap-2">
                  <span className="min-w-0 truncate font-display font-extrabold text-ink">{tier.name}</span>
                  <button
                    type="button"
                    aria-label={
                      quantity <= minFor(tier) ? `Remove ${tier.name}` : `One fewer ${tier.name}`
                    }
                    onClick={() => setCart((c) => stepTier(c, tier, -1))}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-[2px] border-ink bg-white font-bold leading-none text-ink"
                  >
                    −
                  </button>
                  <span className="w-5 shrink-0 text-center tabular-nums" aria-live="polite">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    aria-label={`One more ${tier.name}`}
                    disabled={quantity >= maxFor(tier, cart)}
                    onClick={() => setCart((c) => stepTier(c, tier, 1))}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-[2px] border-ink bg-white font-bold leading-none text-ink disabled:opacity-40"
                  >
                    +
                  </button>
                  <span className="shrink-0 text-text-secondary">
                    {formatPaise(tier.pricePaise * quantity, currency)}
                  </span>
                </div>
              ))}
              {lines.some(({ tier }) => minFor(tier) > 1) && (
                <span className="text-xs text-text-secondary">
                  {lines
                    .filter(({ tier }) => minFor(tier) > 1)
                    .map(({ tier }) => `${tier.name}: ${minFor(tier)} or more`)
                    .join(' · ')}
                </span>
              )}
            </div>
          }
          action={
            <Button
              onClick={buy}
              disabled={Boolean(preview)}
              title={preview ? 'Buying is turned off in preview' : undefined}
            >
              {totals.totalPaise === 0
                ? totals.passes === 1
                  ? 'Get membership'
                  : `Get ${totals.passes} passes`
                : `Buy · ${formatPaise(totals.totalPaise, currency)}`}
            </Button>
          }
        />
      )}
    </div>
  );
}

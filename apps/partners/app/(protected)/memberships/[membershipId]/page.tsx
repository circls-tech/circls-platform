'use client';

import { AddOnList } from '@/components/AddOnsEditor';
import { addOnsError } from '@/lib/add_ons';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/firebase/auth_context';
import { useOrg } from '@/lib/org_context';
import {
  useActivateMembership,
  useDeactivateMembership,
  useMemberships,
  useUpdateMembership, useSubmitMembership, useMembership, } from '@/lib/api/memberships';
import { useVenues } from '@/lib/api/queries';
import { type CurrencyCode, formatMoney, useVenueCurrencies } from '@/lib/currency';
import type { Membership } from '@/lib/api/types';
import { useCan } from '@/lib/use_can';
import { describeRefusal, missingCopy } from '@/lib/listings/missing';
import { BackLink, Button, Card, StatusPill } from '@/lib/ui';
import { MembershipArtwork } from '@/components/MembershipArtwork';
import { MembershipMembers } from '@/components/MembershipMembers';
import { ReceptionButton } from '@/components/ReceptionButton';
import { ListingPreviewModal } from '@/components/ListingPreviewModal';
import { RejectionNotice } from '@/components/RejectionNotice';
import { RegroupPanel } from '@/components/MembershipTierGroups';
import { tiersByGroup } from '@/lib/tier_groups';
import { planLengthShort } from '@/lib/plan_length';
import { rulesSummary } from '@/lib/pass_rules';
import {
  MembershipPlanFields,
  planDraftFrom,
  planDraftToInput,
  type MembershipPlanDraft,
} from '@/components/MembershipPlanFields';

function fmtPrice(pricePaise: number, currency: CurrencyCode) {
  return pricePaise === 0 ? 'Free' : formatMoney(pricePaise, currency, { decimals: 2 });
}

/**
 * A single plan: what it is, its tiers, and everyone holding it.
 *
 * Editing lives here rather than in the list, where the form used to render
 * inside the row's Actions cell — the narrowest column on the page — and be
 * squeezed to a fraction of its width.
 */
export default function MembershipDetailPage() {
  const { membershipId } = useParams<{ membershipId: string }>();
  const searchParams = useSearchParams();
  // `?desk=1` opens the walk-in form on arrival, so Reception on the dashboard
  // lands on an open desk rather than a page to hunt through.
  const openDeskOnArrival = searchParams.get('desk') === '1';
  const { activeTenantId } = useOrg();
  const tenantId = activeTenantId ?? '';
  const { user } = useAuth();
  const authed = Boolean(user);

  // Derived from the tenant's plan list rather than its own endpoint: a tenant
  // has a handful of plans and the list is already cached by the sidebar route,
  // so a dedicated read would cost a round trip to save nothing.
  const { data: memberships, isLoading } = useMemberships(tenantId);
  const membership = memberships?.find((m) => m.id === membershipId) ?? null;
  // A draft or rejected plan is on its way to review: the detail read adds
  // what it still lacks and, once rejected, what Circls asked to change.
  const fixable = membership?.status === 'draft' || membership?.status === 'rejected';
  const { data: detail } = useMembership(tenantId, membershipId, fixable);

  const { data: venues } = useVenues(tenantId);
  const { currencyFor } = useVenueCurrencies();
  const updateMembership = useUpdateMembership(tenantId);
  const activate = useActivateMembership(tenantId);
  const deactivate = useDeactivateMembership(tenantId);
  // Editing and (de)activating a plan is setup; adding a member is desk work.
  const canEditPlan = useCan('memberships.write', tenantId);
  const canAddMember = useCan('bookings.create', tenantId);

  // Owned here so the Reception button in the header can open the walk-in desk
  // that lives further down the page.
  const membersRef = useRef<HTMLDivElement>(null);
  const [walkInOpen, setWalkInOpen] = useState(openDeskOnArrival);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<MembershipPlanDraft | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // The customer-site preview. 'submit' is the preview that stands between
  // "Submit for review" on a draft and the submission itself.
  const [preview, setPreview] = useState<'closed' | 'look' | 'submit'>('closed');
  const submitPlan = useSubmitMembership(tenantId);
  const [submitError, setSubmitError] = useState<string | null>(null);
  async function handleSubmitForReview(membershipId: string) {
    setSubmitError(null);
    try {
      await submitPlan.mutateAsync(membershipId);
      setPreview('closed');
    } catch (e) {
      setPreview('closed');
      setSubmitError(describeRefusal(e));
    }
  }

  // Seed the editor once the plan has loaded, and re-seed if it changes under
  // us (a save, or an admin decision landing while the page is open).
  useEffect(() => {
    if (membership && !editing) setDraft(planDraftFrom(membership));
  }, [membership, editing]);

  if (isLoading) return <p className="text-sm text-slate-400">Loading plan…</p>;
  if (!membership) {
    return (
      <div className="flex flex-col gap-3">
        <BackLink href="/memberships">Memberships</BackLink>
        <p className="text-sm text-slate-500">
          That plan isn&apos;t in this organisation. It may belong to another one — check the
          switcher in the top bar.
        </p>
      </div>
    );
  }

  // Circls reviews a plan before it goes live, so a live one can't be edited
  // freely; deactivate it first.
  const editable =
    membership.status === 'draft' ||
    membership.status === 'pending_review' ||
    membership.status === 'rejected' ||
    membership.status === 'inactive';
  const submitLabel = membership.status === 'rejected' ? 'Submit again' : 'Submit for review';
  // What the API says a draft or rejected plan still lacks before review (the
  // same list it would refuse submission with).
  const stillNeeded = missingCopy(fixable ? detail?.missing : []);
  const currency = currencyFor(membership.venueId);
  const venueLabel = membership.venueId
    ? (venues?.find((v) => v.id === membership.venueId)?.name ?? 'Venue')
    : 'Org-wide';

  async function onToggle(m: Membership) {
    setErr(null);
    try {
      if (m.status === 'active') await deactivate.mutateAsync(m.id);
      else if (m.status === 'inactive') await activate.mutateAsync(m.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    // Re-checked inside the handler: the early return above narrows the render
    // path, not a callback that could fire after a refetch emptied the list.
    if (!draft || !membership) return;
    setErr(null);
    const addOnsErr = addOnsError(draft.addOns ?? []);
    if (addOnsErr) {
      setErr(addOnsErr);
      return;
    }
    try {
      await updateMembership.mutateAsync({
        id: membership.id,
        input: planDraftToInput(draft),
      });
      setEditing(false);
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <BackLink href="/memberships">Memberships</BackLink>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">
            {membership.name}
          </h1>
          <StatusPill status={membership.status} />
          {/* The plan's page on the customer site, whatever its status — the
              only way to see a pending plan as customers will. */}
          <Button variant="secondary" size="sm" disabled={!authed} onClick={() => setPreview('look')}>
            Preview
          </Button>
          {/* A draft is the partner's own until they send it to review, and so
              is a plan Circls rejected until it is sent again; the
              customer-site preview opens first, with the submission inside. */}
          {fixable && canEditPlan && (
            <Button
              petal="#A7E3BF"
              size="sm"
              disabled={!authed || stillNeeded !== ''}
              title={stillNeeded ? `Still needed: ${stillNeeded}` : undefined}
              loading={submitPlan.isPending}
              onClick={() => setPreview('submit')}
            >
              {submitLabel}
            </Button>
          )}
          <ListingPreviewModal
            open={preview !== 'closed'}
            onClose={() => setPreview('closed')}
            tenantId={tenantId}
            type="membership"
            id={membership.id}
            {...(preview === 'submit'
              ? {
                  confirm: {
                    label: submitLabel,
                    onConfirm: () => handleSubmitForReview(membership.id),
                    loading: submitPlan.isPending,
                  },
                }
              : {})}
          />
          {stillNeeded && (
            <span className="text-xs text-slate-500">Still needed before review: {stillNeeded}.</span>
          )}
          {submitError && <span className="text-xs text-red-600">{submitError}</span>}
          {/* Signing someone up at the counter is the thing staff come here to
              do most often, so it sits beside the name rather than below the
              members table. Offered on every plan — a partner can record an
              off-platform member on any of them — but, like the Add member
              desk it opens, only to roles that can add one (bookings.create):
              Staff run the desk; Read-only can't. */}
          {canAddMember && (
            <span className="ml-auto">
              <ReceptionButton
                onClick={() => {
                  setWalkInOpen(true);
                  membersRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              />
            </span>
          )}
        </div>
        <p className="mt-0.5 text-sm text-slate-500">{venueLabel}</p>
      </div>

      {err && (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          {err}
        </p>
      )}

      {membership.status === 'rejected' && (
        <RejectionNotice rejection={detail?.rejection} noun="plan" canWrite={canEditPlan} />
      )}

      <Card
        title={editing ? 'Edit plan' : 'Plan'}
        subtitle={
          editing
            ? undefined
            : editable || !canEditPlan
              ? undefined
              : 'Live plans are read-only. Deactivate the plan to edit it.'
        }
      >
        {editing && draft ? (
          <form onSubmit={onSave} className="flex max-w-2xl flex-col gap-2.5">
            <MembershipPlanFields
              value={draft}
              onChange={setDraft}
              venues={venues ?? []}
              currencyFor={currencyFor}
            />
            <MembershipArtwork
              tenantId={tenantId}
              membershipId={membership.id}
              coverUrl={membership.coverUrl ?? null}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setEditing(false);
                  setDraft(planDraftFrom(membership));
                }}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" loading={updateMembership.isPending}>
                Save
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-4">
            {membership.description && (
              <p className="text-sm text-slate-600">{membership.description}</p>
            )}

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-[#475569]">
                Tiers
              </span>
              {membership.tiers.length === 0 ? (
                <p className="text-sm text-slate-400">No tiers.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {tiersByGroup(membership.tierGroups ?? [], membership.tiers).map((section) => (
                    <div key={section.group?.key ?? 'ungrouped'} className="flex flex-col gap-1">
                      {(membership.tierGroups ?? []).length > 0 && (
                        <span className="text-xs font-semibold text-slate-600">
                          {section.group?.name ?? 'Not in a group'}
                        </span>
                      )}
                      <ul className="flex flex-col gap-1 text-sm">
                        {section.tiers.map((t) => (
                          <li key={t.id} className="flex flex-wrap items-baseline gap-x-1.5">
                            <span className="font-medium text-slate-700">{t.name}</span>
                            <span className="text-slate-500">
                              {t.pricePaise === 0 ? (
                                <span className="text-emerald-600">Free</span>
                              ) : (
                                fmtPrice(t.pricePaise, currency)
                              )}{' '}
                              · {planLengthShort(t)}
                              {rulesSummary(t.passRules) && (
                                <span className="text-slate-400"> · {rulesSummary(t.passRules)}</span>
                              )}
                              {(t.minQuantity ?? 1) > 1 && (
                                <span className="text-slate-400"> · {t.minQuantity}+ per purchase</span>
                              )}
                              {t.capacity != null && (
                                <span className="text-slate-400">
                                  {' '}
                                  · {t.remaining ?? 0}/{t.capacity} left
                                </span>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(membership.addOns ?? []).length > 0 && (
              <div className="flex flex-col gap-1 text-sm text-slate-700">
                <span className="text-[11px] font-medium uppercase tracking-wide text-[#475569]">Add-ons</span>
                <AddOnList addOns={membership.addOns ?? []} tiers={membership.tiers} currency={currency} />
              </div>
            )}

            {membership.terms && (
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium uppercase tracking-wide text-[#475569]">
                  Terms &amp; conditions
                </span>
                <p className="whitespace-pre-wrap text-sm text-slate-600">{membership.terms}</p>
              </div>
            )}

            {canEditPlan && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!authed || !editable}
                  onClick={() => setEditing(true)}
                  title={editable ? undefined : 'A live plan can’t be edited — deactivate it first.'}
                >
                  Edit
                </Button>
                {membership.status === 'active' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={deactivate.isPending}
                    disabled={!authed}
                    onClick={() => void onToggle(membership)}
                  >
                    Deactivate
                  </Button>
                )}
                {membership.status === 'inactive' && (
                  <Button
                    size="sm"
                    loading={activate.isPending}
                    disabled={!authed}
                    onClick={() => void onToggle(membership)}
                  >
                    Activate
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </Card>

      {canEditPlan && !editing && authed && (
        <Card
          title="Tier groups"
          subtitle="How customers see the tiers: a tab per group. You can change this while the plan is live."
        >
          <RegroupPanel
            tenantId={tenantId}
            membership={membership}
            describeTier={(t) => `${fmtPrice(t.pricePaise, currency)} · ${planLengthShort(t)}`}
          />
        </Card>
      )}

      <div ref={membersRef}>
        <Card title="Members" subtitle="Everyone holding this plan, however they joined.">
          <MembershipMembers
            tenantId={tenantId}
            membershipId={membership.id}
            tiers={membership.tiers}
            currency={currency}
            planPricePaise={membership.pricePaise}
            walkInOpen={walkInOpen}
            onWalkInOpenChange={setWalkInOpen}
          />
        </Card>
      </div>
    </div>
  );
}

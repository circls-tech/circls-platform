'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Matrix } from '@/components/Matrix';
import { AddBookingModal } from '@/components/AddBookingModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QrTicketConfigEditor } from '@/components/QrTicketConfigEditor';
import { CloseReopenControl } from '@/components/CloseReopenControl';
import { RejectedArenaFix } from '@/components/RejectedArenaFix';
import {
  useArena,
  useArenas,
  useArenaSlots,
  useBulkSlots,
  useCancelBookingById,
  useMyRole,
  useRefundPreview,
  useSetArenaOpen,
  useUpdateArenaQrConfig,
  useVenues,
} from '@/lib/api/queries';
import type { QrTicketConfig } from '@/lib/api/types';
import { PAID_OUT_REFUND_COPY, refundSentence } from '@/lib/bookings/refund_copy';
import { formatMoney, useCurrency } from '@/lib/currency';
import { useOrg } from '@/lib/org_context';
import { isArenaLive } from '@/lib/shelf';
import { useTimezone } from '@/lib/timezone_context';
import { BackLink, Badge, Button, Card, StatusPill } from '@/lib/ui';

// ──────────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────────

/** Fallback tz while venue is resolving — prevents a crash on first render. */
const FALLBACK_TZ = 'Asia/Kolkata';

/** Return the Sunday on/before today (browser local date). */
function thisSunday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d;
}

function addDays(date: Date, n: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

// ──────────────────────────────────────────────────────────────────────────────
// Page
// ──────────────────────────────────────────────────────────────────────────────

export default function ArenaReceptionPage() {
  const { arenaId } = useParams<{ arenaId: string }>();
  const tenantId = useSearchParams().get('tenantId') ?? '';

  // The arena's organisation: the one in the link, else the active one.
  const { activeTenantId } = useOrg();
  const orgId = tenantId || activeTenantId;

  // ── Resolve venue timezone ──
  const { data: arena } = useArena(arenaId);
  const setArenaOpen = useSetArenaOpen(arenaId, arena?.venueId ?? '');
  const { data: venues } = useVenues(orgId ?? '');
  const venue = venues?.find((v) => v.id === arena?.venueId);
  const tz = venue?.tzName ?? FALLBACK_TZ;
  // The venue's other desks. Reception is run per arena, but staff think in
  // venues — the dashboard's button lands on the first live arena, and from
  // here the rest are one click away rather than a trip back through the
  // venue. Only live arenas are offered (plus this one, wherever you are, so
  // the switcher always shows where you stand); the venue page lists the rest.
  const { data: siblings } = useArenas(arena?.venueId ?? '');
  const arenaTabs = (siblings ?? []).filter((a) => a.id === arenaId || isArenaLive(a));
  const showSwitcher = arenaTabs.length > 1;
  const currency = useCurrency({ venueId: arena?.venueId });
  // Where "back" goes: the venue this desk belongs to, once it has resolved
  // in this organisation. Until then (or when it never does, say an arena
  // reached without its tenantId while another org is active) the honest
  // target is the venues list, labelled as such, rather than a venue page the
  // active organisation cannot open.
  const back = venue
    ? { href: `/venues/${venue.id}${tenantId ? `?tenantId=${tenantId}` : ''}`, label: venue.name }
    : { href: '/venues', label: 'Venues' };

  // The grid is *displayed* in the portal-wide viewing timezone (top-bar
  // selector). On "Auto" this falls back to the venue's own tz. Slot times,
  // day-column bucketing and the today highlight all follow `displayTz` so the
  // whole grid is internally consistent in whatever zone you're viewing.
  const { resolveTz } = useTimezone();
  const displayTz = resolveTz(tz);

  // ── Week state ──
  const [weekStart, setWeekStart] = useState<Date>(thisSunday);

  // ── Ticking now (for time-awareness UI) ──
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Widen the fetch window by ±1 day to absorb browser↔display timezone skew so
  // boundary slots are never clipped. The Matrix places slots into the correct 7
  // columns using `displayTz`; this only widens the fetch (±1 day comfortably
  // covers the max ~14h tz offset). Slots are absolute instants, so changing the
  // viewing zone only re-labels/re-buckets them — it never moves a slot in time.
  const fromIso = useMemo(() => addDays(weekStart, -1).toISOString(), [weekStart]);
  const toIso = useMemo(() => addDays(weekStart, 8).toISOString(), [weekStart]);

  // ── Slots query ──
  const { data: rawSlots, isLoading, isError, error } = useArenaSlots(arenaId, fromIso, toIso);

  // Memoize the slots array so Matrix selection is NOT reset on background refetch
  const slots = useMemo(() => rawSlots ?? [], [rawSlots]);

  // ── Mutations ──
  const bulk = useBulkSlots();
  const cancel = useCancelBookingById(arenaId);
  const updateQrConfig = useUpdateArenaQrConfig(arenaId);

  // ── QR ticket config editor state ──
  // Local draft, hydrated once per arena load — a background refetch (same id)
  // must not clobber in-progress edits.
  const [qrConfig, setQrConfig] = useState<QrTicketConfig | null>(null);
  const [qrLoadedFor, setQrLoadedFor] = useState<string | null>(null);
  const [qrSaved, setQrSaved] = useState(false);
  const [qrErr, setQrErr] = useState<string | null>(null);
  useEffect(() => {
    if (!arena || arena.id === qrLoadedFor) return;
    setQrLoadedFor(arena.id);
    setQrConfig(arena.qrTicketConfig ?? null);
  }, [arena, qrLoadedFor]);

  async function saveQrConfig() {
    setQrErr(null);
    setQrSaved(false);
    try {
      await updateQrConfig.mutateAsync(qrConfig);
      setQrSaved(true);
    } catch (e) {
      setQrErr((e as Error).message);
    }
  }

  // ── Booking modal state ──
  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingSlotIds, setBookingSlotIds] = useState<string[]>([]);

  // ── Cancel confirm state ──
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cancelBookingId, setCancelBookingId] = useState<string>('');
  // Cancelling here is a staff cancel: a booking paid online is refunded in
  // full. Show the server's decision before the confirm, not after.
  const cancelRefund = useRefundPreview(confirmOpen ? cancelBookingId || null : null);
  const cancelRefundText = cancelRefund.data?.paidOut
    ? PAID_OUT_REFUND_COPY
    : cancelRefund.data
      ? refundSentence(cancelRefund.data, (p) => formatMoney(p, currency, { decimals: 2 }), 'customer')
      : cancelRefund.isError
        ? 'Couldn’t work out whether a refund is due — circls decides it when you confirm.'
        : 'Working out the refund…';
  // Staff work the desk — booking and cancelling — but not the arena's setup
  // (prices, blocks, schedule, QR rules, closing it); Read-only does neither.
  // Decided by the arena's own organisation, which is what the API checks.
  const { can } = useMyRole(orgId);
  const canBook = can('bookings.create');
  const canCancel = can('bookings.cancel');
  const canSchedule = can('schedules.write');
  const canEditArena = can('arenas.write');

  // ── Price-change confirm state ──
  const [priceConfirmOpen, setPriceConfirmOpen] = useState(false);
  const [pendingPricePatch, setPendingPricePatch] = useState<{
    slotIds: string[];
    patch: { price?: number; blocked?: boolean };
  } | null>(null);

  // ── Matrix callbacks ──
  const handlePrevWeek = useCallback(() => {
    setWeekStart((prev) => addDays(prev, -7));
  }, []);

  const handleNextWeek = useCallback(() => {
    setWeekStart((prev) => addDays(prev, 7));
  }, []);

  const handleBulk = useCallback(
    (slotIds: string[], patch: { price?: number; blocked?: boolean }) => {
      if (patch.price !== undefined) {
        // Route price changes through a confirm dialog
        setPendingPricePatch({ slotIds, patch });
        setPriceConfirmOpen(true);
      } else {
        // Block/unblock is immediate
        bulk.mutate({ slotIds, ...patch });
      }
    },
    [bulk],
  );

  const handleBook = useCallback((slotIds: string[]) => {
    setBookingSlotIds(slotIds);
    setBookingOpen(true);
  }, []);

  // Moving a booking has its own page (court, day and slot picker); the grid
  // just takes you there.
  const router = useRouter();
  const handleReschedule = useCallback(
    (bookingId: string) => router.push(`/bookings/${bookingId}/reschedule`),
    [router],
  );

  const handleCancel = useCallback((bookingId: string) => {
    setCancelBookingId(bookingId);
    setConfirmOpen(true);
  }, []);

  // ──────────────────────────────────────────────────────────────────────────
  // Render
  // ──────────────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col gap-6">
      <BackLink href={back.href}>{back.label}</BackLink>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">Reception</h1>
          {arena && (
            <div className="mt-1 flex items-center gap-2 text-sm text-slate-600">
              <span className="font-medium">{arena.name}</span>
              <StatusPill
                status={arena.status}
                {...(arena.status === 'suspended' ? { label: 'Closed' } : {})}
              />
              {arena.autoRolloverEnabled && (
                <Badge
                  tone="success"
                  label="Auto-rollover on"
                  title="The next 7 days are kept released from the saved weekly plan."
                />
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {canSchedule && (
            <Link
              href={`/arenas/${arenaId}/schedule${tenantId ? `?tenantId=${tenantId}` : ''}`}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50"
            >
              Schedule builder →
            </Link>
          )}
          {/* Closing an arena, like closing its venue, is venues.write. */}
          {arena && can('venues.write') && (
            <CloseReopenControl
              noun="arena"
              target={arena}
              venueId={arena.venueId}
              arenaId={arena.id}
              tenantId={tenantId}
              setOpen={setArenaOpen}
            />
          )}
        </div>
      </div>

      {/* Circls rejected it: what to change, and the way back to review. */}
      {arena?.status === 'rejected' && (
        <RejectedArenaFix key={arena.id} arena={arena} canWrite={canEditArena} />
      )}

      {/* Arena switcher: the venue's live desks, when there is more than one. */}
      {showSwitcher && (
        <nav aria-label="Arenas at this venue" className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Arena
          </span>
          {arenaTabs.map((a) => {
            const current = a.id === arenaId;
            return (
              <Link
                key={a.id}
                href={`/arenas/${a.id}${tenantId ? `?tenantId=${tenantId}` : ''}`}
                aria-current={current ? 'page' : undefined}
                className={[
                  'rounded-[var(--radius)] border-2 px-3 py-1 text-sm font-bold transition-colors',
                  current
                    ? 'border-[#17151D] bg-[#CDBBF7] text-[#17151D] shadow-[2px_2px_0_#17151D]'
                    : 'border-transparent text-slate-500 hover:bg-white hover:text-[#17151D]',
                ].join(' ')}
              >
                {a.name}
              </Link>
            );
          })}
        </nav>
      )}

      {/* Loading / error / empty */}
      {isLoading && (
        <p className="text-sm text-slate-500">Loading slots…</p>
      )}
      {isError && (
        <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
          {(error as Error).message}
        </div>
      )}
      {!isLoading && !isError && slots.length === 0 && (
        <Card>
          <div className="flex flex-col gap-2 text-center py-4">
            <p className="text-sm text-slate-500">No slots released for this week.</p>
            {canSchedule && (
              <p className="text-xs text-slate-400">
                Use the{' '}
                <Link
                  href={`/arenas/${arenaId}/schedule${tenantId ? `?tenantId=${tenantId}` : ''}`}
                  className="font-medium text-brand-600 hover:underline"
                >
                  schedule builder
                </Link>{' '}
                to release slots first.
              </p>
            )}
          </div>
        </Card>
      )}

      {/* Matrix */}
      {!isLoading && !isError && (
        <Matrix
          mode="reception"
          slots={slots}
          weekStart={weekStart}
          tz={displayTz}
          currency={currency}
          dayStartMin={arena?.businessDayStartMin ?? 0}
          now={now}
          onBulk={handleBulk}
          onBook={canBook ? handleBook : undefined}
          onCancel={canCancel ? handleCancel : undefined}
          onReschedule={canCancel ? handleReschedule : undefined}
          canSetPrice={can('pricing.write')}
          canBlock={canSchedule}
          onPrevWeek={handlePrevWeek}
          onNextWeek={handleNextWeek}
        />
      )}

      {/* QR ticket rules: everyone sees them; only arenas.write changes them. */}
      {arena && (
        <Card
          title="QR tickets"
          subtitle="Issue scannable door passes for bookings on this arena. Changes only affect future bookings."
        >
          <fieldset disabled={!canEditArena} className="flex min-w-0 max-w-2xl flex-col gap-3">
            <QrTicketConfigEditor
              value={qrConfig}
              onChange={(v) => {
                setQrConfig(v);
                setQrSaved(false);
              }}
              itemNoun="booking"
            />
            {qrErr && <p className="text-sm text-red-600">{qrErr}</p>}
            {canEditArena && (
              <div className="flex items-center justify-end gap-3">
                {qrSaved && !updateQrConfig.isPending && (
                  <span className="text-xs text-emerald-600">Saved.</span>
                )}
                <Button size="sm" loading={updateQrConfig.isPending} onClick={() => void saveQrConfig()}>
                  Save
                </Button>
              </div>
            )}
          </fieldset>
        </Card>
      )}

      {/* Add booking modal */}
      <AddBookingModal
        tenantId={orgId ?? ''}
        arenaId={arenaId}
        currency={currency}
        open={bookingOpen}
        slotIds={bookingSlotIds}
        slots={slots}
        onClose={() => setBookingOpen(false)}
      />

      {/* Cancel booking confirm */}
      <ConfirmDialog
        open={confirmOpen}
        title="Cancel booking?"
        message={`This frees the slot(s) and is logged. ${cancelRefundText}`}
        confirmLabel="Cancel booking"
        danger
        confirmDisabled={cancelRefund.isLoading || cancelRefund.data?.paidOut === true}
        onConfirm={() => {
          if (cancelBookingId) cancel.mutate(cancelBookingId);
        }}
        onClose={() => setConfirmOpen(false)}
      />

      {/* Price-change confirm */}
      <ConfirmDialog
        open={priceConfirmOpen}
        title="Apply price change?"
        message={
          pendingPricePatch?.patch.price !== undefined
            ? `Set price to ${formatMoney(pendingPricePatch.patch.price, currency)} for ${pendingPricePatch.slotIds.length} slot(s)?`
            : ''
        }
        confirmLabel="Apply"
        onConfirm={() => {
          if (pendingPricePatch) {
            bulk.mutate({ slotIds: pendingPricePatch.slotIds, ...pendingPricePatch.patch });
            setPendingPricePatch(null);
          }
        }}
        onClose={() => {
          setPriceConfirmOpen(false);
          setPendingPricePatch(null);
        }}
      />
    </div>
  );
}

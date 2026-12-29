'use client';

import { Fragment, useState } from 'react';
import type {
  EventBooking,
  EventBookingTicketLine,
  EventQuestion,
  EventTier,
  MembershipTierGroup,
  QrScanResult,
  QrScanTicket,
} from '@/lib/api/types';
import { tierDisplayName } from './EventTierList';
import { useCancelBookingWithReason, useMyRole, useRefundPreview } from '@/lib/api/queries';
import { useUndoCheckIn, useValidateQrTicket } from '@/lib/api/qr';
import { undoableCheckIn } from '@/lib/checkin/passes';
import {
  type CheckInFilter,
  checkInCount,
  checkInStateOf,
  checkInTotals,
  filterAttendees,
} from '@/lib/checkin/attendees';
import { NO_PASS_DETAIL, NO_PASS_TITLE, OUTCOME_META } from '@/lib/checkin/candidates';
import { AddRegistrationModal } from '@/components/AddRegistrationModal';
import { ApiError } from '@/lib/api/client';
import { PAID_OUT_REFUND_COPY, refundSentence } from '@/lib/bookings/refund_copy';
import { type CurrencyCode, currencySymbol, formatMoney } from '@/lib/currency';
import { downloadCsv, toCsv } from '@/lib/csv';
import { Badge, Button, Card, Input, StatusPill } from '@/lib/ui';
import { BookingPassPicker } from './BookingPassPicker';
import { ConfirmDialog } from './ConfirmDialog';

/** Display a UTC instant in the given zone. Mirrors the event pages' `fmt`. */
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

/** How one ticket line reads: "Singles ×2", or with its sub-event and own time. */
type TicketLabeler = (t: EventBookingTicketLine) => string;

const plainTicket: TicketLabeler = (t) => `${t.tierName} ×${t.quantity}`;

/**
 * "Sub-event A · Singles ×2": a ticket line with the sub-event it is under,
 * so two sub-events' "Adult" tiers can be told apart. Its time is on the
 * event page, not repeated on every registration.
 */
export function ticketLabeler(groups: readonly MembershipTierGroup[]): TicketLabeler {
  const names = new Map(groups.map((g) => [g.key, g.name]));
  return (t) => {
    const sub = t.groupKey ? names.get(t.groupKey) : null;
    return `${sub ? `${sub} · ` : ''}${t.tierName} ×${t.quantity}`;
  };
}

/** "General ×2, VIP ×1" — one entry per ticket line of the booking. */
function ticketsLabel(b: EventBooking, separator = ', ', label: TicketLabeler = plainTicket): string {
  return b.tickets.map(label).join(separator);
}

/** Answers of a booking (answers are optional — questions may not be asked). */
function answersOf(b: EventBooking) {
  return b.answers ?? [];
}

/**
 * One column per distinct question across the rows, in asked order. Keyed by
 * question id (labels aren't unique — two questions may read the same).
 */
function answerColumns(rows: EventBooking[]): { questionId: string; label: string }[] {
  const cols: { questionId: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const b of rows) {
    for (const a of answersOf(b)) {
      if (!seen.has(a.questionId)) {
        seen.add(a.questionId);
        cols.push({ questionId: a.questionId, label: a.label });
      }
    }
  }
  return cols;
}

function bookingsToCsv(
  rows: EventBooking[],
  tz: string,
  currency: CurrencyCode,
  label: TicketLabeler = plainTicket,
): string {
  const answerCols = answerColumns(rows);
  return toCsv(
    [
      'Booking ID',
      'Name',
      'Email',
      'Phone',
      'Tickets',
      'Add-ons',
      'Checked in',
      'Status',
      `Amount (${currencySymbol(currency)})`,
      'Registered At',
      ...answerCols.map((c) => c.label),
    ],
    rows.map((b) => [
      b.id,
      b.customerName ?? '',
      b.customerEmail ?? '',
      b.customerPhone ?? '',
      ticketsLabel(b, '; ', label),
      (b.addOns ?? []).map((a) => `${a.name} ×${a.quantity}`).join('; '),
      checkInCount(b),
      b.status,
      b.paymentMethod === 'external' ? 'External' : (b.totalPaise / 100).toFixed(2),
      fmt(b.createdAt, tz),
      ...answerCols.map(
        (c) => answersOf(b).find((a) => a.questionId === c.questionId)?.answer ?? '',
      ),
    ]),
  );
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'event';
}

interface RegistrationsTableProps {
  title: string;
  emptyLabel: string;
  rows: EventBooking[];
  tz: string;
  currency: CurrencyCode;
  /** Basename for the downloaded file, e.g. `summer-cup-registered`. */
  csvName: string;
  /** How a ticket line reads (its sub-event and own time, when it has them). */
  labelTicket?: TicketLabeler;
  /** Status differs per row only in the registered table; hide it for cancelled. */
  showStatus: boolean;
  /** When set, each row gets a Cancel action (registered table only). */
  onCancel?: (booking: EventBooking) => void;
  /** Booking id currently being cancelled — its button shows a spinner. */
  cancellingId?: string | null;
  /** When set, the table shows who is through the door, filters on it, and
   *  offers Check in on each row (registered table only). */
  door?: {
    tenantId: string;
    /** Asks to confirm, for a registration with a single ticket. */
    onCheckIn: (booking: EventBooking) => void;
    /** This person may take a check-in back (Owners and Managers). */
    canUndo: boolean;
    /** Booking id currently being checked in — its button shows a spinner. */
    checkingInId: string | null;
    /** Why nobody can be checked in right now (a suspended organisation). */
    blocked: string | null;
  };
  children?: React.ReactNode;
}

const DOOR_FILTERS: { value: CheckInFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'in', label: 'Checked in' },
  { value: 'not_in', label: 'Not checked in' },
];

/** Where one registration stands at the door, as a badge. */
function CheckInBadge({ booking, tz }: { booking: EventBooking; tz: string }) {
  const state = checkInStateOf(booking);
  if (state === 'none') {
    return (
      <span className="text-slate-400" title="No QR pass was issued for this registration">
        No pass
      </span>
    );
  }
  const count = checkInCount(booking);
  const last = booking.checkIn?.lastScannedAt;
  const title = last ? `Last scanned ${fmt(last, tz)}` : undefined;
  if (state === 'in') return <Badge tone="success" label={`Checked in · ${count}`} title={title} />;
  if (state === 'partial') return <Badge tone="warning" label={`${count} in`} title={title} />;
  return <Badge tone="neutral" label="Not yet" />;
}

function RegistrationsTable({
  title,
  emptyLabel,
  rows,
  tz,
  currency,
  csvName,
  labelTicket = plainTicket,
  showStatus,
  onCancel,
  cancellingId,
  door,
  children,
}: RegistrationsTableProps) {
  const [query, setQuery] = useState('');
  const [doorFilter, setDoorFilter] = useState<CheckInFilter>('all');
  /** The registration whose tickets are open for picking, if any. */
  const [pickingId, setPickingId] = useState<string | null>(null);
  const hasRows = rows.length > 0;
  const hasAnswers = rows.some((b) => answersOf(b).length > 0);
  // Check-in only means something once a registration holds a QR pass; an
  // event that sells without them gets the search alone.
  const showDoor = door !== undefined && rows.some((b) => checkInStateOf(b) !== 'none');
  const activeFilter: CheckInFilter = showDoor ? doorFilter : 'all';
  const shown = filterAttendees(rows, query, activeFilter);
  const narrowed = query.trim() !== '' || activeFilter !== 'all';
  const totals = checkInTotals(rows);
  return (
    <Card
      title={
        <span className="flex items-center justify-between gap-3">
          <span>
            {title} ({rows.length})
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!hasRows}
            title={hasRows ? `Download ${title.toLowerCase()} as CSV` : 'Nothing to download'}
            onClick={() => downloadCsv(bookingsToCsv(rows, tz, currency, labelTicket), `${csvName}.csv`)}
          >
            Download CSV
          </Button>
        </span>
      }
    >
      {children}
      {!hasRows && <p className="py-6 text-center text-sm text-slate-400">{emptyLabel}</p>}
      {hasRows && (
        <div className="mb-3 flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="w-full max-w-xs">
            <Input
              type="search"
              aria-label={`Search ${title.toLowerCase()} by name, email or phone`}
              placeholder="Search name, email or phone"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
            />
          </div>
          {showDoor && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by check-in">
              {DOOR_FILTERS.map((f) => {
                const active = doorFilter === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDoorFilter(f.value)}
                    className={[
                      'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'border-[#17151D] bg-[#17151D] text-white'
                        : 'border-[#e5e7eb] bg-white text-slate-600 hover:border-slate-300',
                    ].join(' ')}
                  >
                    {f.label} ({filterAttendees(rows, '', f.value).length})
                  </button>
                );
              })}
            </div>
          )}
          <p className="ml-auto text-xs text-slate-500">
            {showDoor && `${totals.admitted} of ${totals.issued} tickets checked in`}
            {showDoor && narrowed && ' · '}
            {narrowed && `Showing ${shown.length} of ${rows.length}`}
          </p>
        </div>
      )}
      {showDoor && door?.blocked && <p className="mb-3 text-sm text-slate-500">{door.blocked}</p>}
      {hasRows && shown.length === 0 && (
        <p className="py-6 text-center text-sm text-slate-400">No one matches.</p>
      )}
      {shown.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[#e5e7eb] text-left">
                <th className="pb-2 pr-4 font-medium text-slate-500">Name</th>
                <th className="pb-2 pr-4 font-medium text-slate-500">Email</th>
                <th className="pb-2 pr-4 font-medium text-slate-500">Phone</th>
                <th className="pb-2 pr-4 font-medium text-slate-500">Tickets</th>
                {showDoor && <th className="pb-2 pr-4 font-medium text-slate-500">Check-in</th>}
                {hasAnswers && <th className="pb-2 pr-4 font-medium text-slate-500">Answers</th>}
                {showStatus && <th className="pb-2 pr-4 font-medium text-slate-500">Status</th>}
                <th className="pb-2 pr-4 font-medium text-slate-500">Amount</th>
                <th className="pb-2 font-medium text-slate-500">Registered</th>
                {onCancel && <th className="pb-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f5f9]">
              {shown.map((b) => (
                <Fragment key={b.id}>
                <tr>
                  <td className="py-2.5 pr-4 font-medium text-slate-700">
                    {b.customerName ?? <span className="text-slate-400">—</span>}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">
                    {b.customerEmail ?? <span className="text-slate-400">—</span>}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">
                    {b.customerPhone ?? <span className="text-slate-400">—</span>}
                  </td>
                  <td className="py-2.5 pr-4 text-slate-700">
                    {b.tickets.length > 0 ? (
                      <span className="flex flex-col gap-0.5">
                        {b.tickets.map((t) => (
                          <span key={t.tierId ?? t.tierName} className="whitespace-nowrap">
                            {labelTicket(t)}
                          </span>
                        ))}
                        {(b.addOns ?? []).map((a) => (
                          <span key={`addon-${a.name}`} className="whitespace-nowrap text-xs text-slate-500">
                            + {a.name} ×{a.quantity}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  {showDoor && door && (
                    <td className="py-2.5 pr-4">
                      <span className="flex items-center gap-2 whitespace-nowrap">
                        <CheckInBadge booking={b} tz={tz} />
                        {/* Several tickets: open them, to check in the whole party
                            or whoever of it is here. One ticket: asks first, then in. */}
                        {(checkInStateOf(b) === 'not_in' || checkInStateOf(b) === 'partial') &&
                          ((b.checkIn?.issued ?? 0) > 1 ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              title="Check in all of this registration's tickets, or pick which"
                              aria-expanded={pickingId === b.id}
                              disabled={door.checkingInId !== null}
                              onClick={() => setPickingId(pickingId === b.id ? null : b.id)}
                            >
                              {pickingId === b.id ? 'Close' : 'Check in…'}
                            </Button>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              title="Check this attendee in"
                              loading={door.checkingInId === b.id}
                              disabled={door.checkingInId !== null || door.blocked !== null}
                              onClick={() => door.onCheckIn(b)}
                            >
                              Check in
                            </Button>
                          ))}
                        {/* Everyone is in: open the tickets to take one back. */}
                        {checkInStateOf(b) === 'in' && (door.canUndo || pickingId === b.id) && (
                          <Button
                            variant="secondary"
                            size="sm"
                            title="Undo a check-in made by mistake"
                            aria-expanded={pickingId === b.id}
                            disabled={door.checkingInId !== null}
                            onClick={() => setPickingId(pickingId === b.id ? null : b.id)}
                          >
                            {pickingId === b.id ? 'Close' : 'Undo…'}
                          </Button>
                        )}
                      </span>
                    </td>
                  )}
                  {hasAnswers && (
                    <td className="py-2.5 pr-4 text-slate-700">
                      {answersOf(b).length > 0 ? (
                        <span className="flex flex-col gap-0.5">
                          {answersOf(b).map((a) => (
                            <span key={a.questionId}>
                              <span className="text-slate-400">{a.label}:</span> {a.answer}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  )}
                  {showStatus && (
                    <td className="py-2.5 pr-4">
                      <StatusPill status={b.status} />
                    </td>
                  )}
                  <td className="py-2.5 pr-4 text-slate-700">
                    {b.paymentMethod === 'external' ? (
                      <span className="text-slate-500" title="Registered off-platform — circls processed no money">
                        External
                      </span>
                    ) : b.totalPaise === 0 ? (
                      <span className="text-emerald-600">Free</span>
                    ) : (
                      formatMoney(b.totalPaise, currency, { decimals: 2 })
                    )}
                  </td>
                  <td className="py-2.5 text-slate-700">{fmt(b.createdAt, tz)}</td>
                  {onCancel && (
                    // pr-1: room for the button's 3px offset shadow, which the
                    // table's scroll box would otherwise clip.
                    <td className="py-2.5 pl-4 pr-1 text-right">
                      <Button
                        variant={b.paidOut ? 'secondary' : 'danger'}
                        size="sm"
                        loading={cancellingId === b.id}
                        disabled={b.paidOut || (cancellingId !== null && cancellingId !== undefined)}
                        title={b.paidOut ? PAID_OUT_REFUND_COPY : undefined}
                        onClick={() => onCancel(b)}
                      >
                        Refund
                      </Button>
                      {b.paidOut && <span className="mt-1 block text-xs text-slate-500">Paid out</span>}
                    </td>
                  )}
                </tr>
                {showDoor && door && pickingId === b.id && (
                  <tr>
                    <td colSpan={99} className="pb-3">
                      <BookingPassPicker
                        tenantId={door.tenantId}
                        bookingId={b.id}
                        tz={tz}
                        blocked={door.blocked}
                        onClose={() => setPickingId(null)}
                      />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

type LastCheckIn =
  | { name: string | null; result: QrScanResult }
  | { name: string | null; error: string }
  | { name: string | null; undone: true }
  | { name: string | null; undoError: string };

/** What the last Check in (or its undo) on a row came to. */
function CheckInNotice({
  last,
  onUndo,
  undoing,
}: {
  last: LastCheckIn;
  /** Take this check-in back; absent for someone who may not. */
  onUndo?: ((ticket: QrScanTicket, name: string | null) => void) | undefined;
  undoing: boolean;
}) {
  const who = last.name ?? 'This attendee';
  if ('error' in last) {
    return (
      <p className="mb-3 rounded-[var(--radius)] bg-red-50 px-3 py-2 text-sm text-red-600">
        {who} was not checked in: {last.error}
      </p>
    );
  }
  if ('undoError' in last) {
    return (
      <p role="alert" className="mb-3 rounded-[var(--radius)] bg-red-50 px-3 py-2 text-sm text-red-600">
        Couldn&apos;t undo the check-in for {last.name ?? 'this attendee'}: {last.undoError}
      </p>
    );
  }
  if ('undone' in last) {
    return (
      <p role="status" className="mb-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
        Check-in undone for {last.name ?? 'attendee'}.
      </p>
    );
  }
  const { outcome, ticket } = last.result;
  if (outcome === 'valid') {
    const undoable = undoableCheckIn(last.result);
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
        <span>
          Checked in {last.name ?? 'attendee'}
          {ticket?.label ? ` — ${ticket.label}` : ''}.
        </span>
        {onUndo && undoable && (
          <Button variant="secondary" size="sm" loading={undoing} onClick={() => onUndo(undoable, last.name)}>
            Undo
          </Button>
        )}
      </div>
    );
  }
  const meta = OUTCOME_META[outcome];
  return (
    <p
      className={[
        'mb-3 rounded-[var(--radius)] px-3 py-2 text-sm',
        meta.tone === 'amber' ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-600',
      ].join(' ')}
    >
      {who} was not checked in — {(outcome === 'not_found' ? NO_PASS_TITLE : meta.title).toLowerCase()}.{' '}
      {outcome === 'not_found' ? NO_PASS_DETAIL : meta.detail}
    </p>
  );
}

export interface EventRegistrationsProps {
  bookings: EventBooking[] | undefined;
  isLoading: boolean;
  tiers: EventTier[];
  eventName: string;
  tenantId: string;
  eventId: string;
  /** The event's registration questions — required ones must be answered when
   *  the partner records an off-platform attendee. */
  questions: EventQuestion[];
  /** Only a live event can take registrations. */
  canAddRegistration: boolean;
  /** Zone registration timestamps are displayed in. */
  tz: string;
  /** Display currency for amounts (see lib/currency). */
  currency: CurrencyCode;
  /** The event's sub-events, to name each ticket's (absent = none). */
  tierGroups?: MembershipTierGroup[];
  /** Whether the walk-in form is open. Omit to let this component own it;
   *  pass it when a Reception button elsewhere on the page opens the desk. */
  walkInOpen?: boolean;
  onWalkInOpenChange?: (open: boolean) => void;
}

/**
 * The registrations section of an event detail page: active registrations and
 * cancellations as two separate tables, each downloadable as CSV.
 */
export function EventRegistrations({
  bookings,
  isLoading,
  tiers,
  eventName,
  tenantId,
  eventId,
  questions,
  canAddRegistration,
  tz,
  currency,
  tierGroups,
  walkInOpen,
  onWalkInOpenChange,
}: EventRegistrationsProps) {
  const labelTicket = ticketLabeler(tierGroups ?? []);
  const cancel = useCancelBookingWithReason();
  // Controlled when a Reception button owns the state, uncontrolled otherwise,
  // so the venue-scoped copy of this page keeps working untouched.
  const [ownWalkIn, setOwnWalkIn] = useState(false);
  const addingRegistration = walkInOpen ?? ownWalkIn;
  const setAddingRegistration = (open: boolean) => {
    if (walkInOpen === undefined) setOwnWalkIn(open);
    onWalkInOpenChange?.(open);
  };
  /** Whose Check in was clicked, while the page asks if it is the right person. */
  const [pendingCheckIn, setPendingCheckIn] = useState<EventBooking | null>(null);
  const [pendingCancel, setPendingCancel] = useState<EventBooking | null>(null);
  const [lastCancelled, setLastCancelled] = useState<{ name: string | null; refundPaise: number } | null>(null);
  // The server's own decision for the registration being confirmed — a staff
  // refund is in full, but not for one that was never paid, already refunded,
  // or is the staff member's own registration.
  const refundPreview = useRefundPreview(pendingCancel?.id ?? null);
  // Refunding a registration cancels its booking, and adding one makes a
  // booking — neither of which Read-only can do.
  const { can, suspended } = useMyRole(tenantId);
  // Checking in needs no capability — a Read-only door volunteer can — but a
  // suspended organisation admits nobody.
  const checkIn = useValidateQrTicket(tenantId);
  const undo = useUndoCheckIn(tenantId);
  const canUndo = can('events.write');
  const [lastCheckIn, setLastCheckIn] = useState<LastCheckIn | null>(null);
  const canCancel = can('bookings.cancel');
  const canBook = can('bookings.create');

  if (isLoading) {
    return (
      <Card title="Registrations">
        <p className="py-6 text-center text-sm text-slate-400">Loading…</p>
      </Card>
    );
  }

  const rows = bookings ?? [];
  const registered = rows.filter((b) => b.status !== 'cancelled');
  const cancelled = rows.filter((b) => b.status === 'cancelled');
  const slug = slugify(eventName);

  const cancelError = cancel.error instanceof ApiError ? cancel.error.message : cancel.error ? 'Cancellation failed.' : null;

  const refundText = refundPreview.data?.paidOut
    ? PAID_OUT_REFUND_COPY
    : refundPreview.data
      ? refundSentence(refundPreview.data, (p) => formatMoney(p, currency, { decimals: 2 }), 'attendee')
      : refundPreview.isError
        ? 'Couldn’t work out the refund — circls decides it when you confirm.'
        : 'Working out the refund…';

  function checkInAttendee(b: EventBooking) {
    setLastCheckIn(null);
    checkIn.mutate(
      { bookingId: b.id },
      {
        onSuccess: (result) => setLastCheckIn({ name: b.customerName, result }),
        onError: (e) => setLastCheckIn({ name: b.customerName, error: (e as Error).message }),
      },
    );
  }

  function undoCheckIn(ticket: QrScanTicket, name: string | null) {
    undo.mutate(
      { ticketId: ticket.id, scanCount: ticket.scanCount },
      {
        onSuccess: () => setLastCheckIn({ name, undone: true }),
        onError: (e) => setLastCheckIn({ name, undoError: (e as Error).message }),
      },
    );
  }

  function confirmCancel(b: EventBooking) {
    setLastCancelled(null);
    cancel.mutate(
      { bookingId: b.id, reason: 'Cancelled by venue' },
      {
        onSuccess: (data) =>
          setLastCancelled({ name: b.customerName, refundPaise: data.refundPaise }),
      },
    );
  }

  return (
    <>
      {canAddRegistration && canBook && (
        <div className="mb-3 flex justify-end">
          <Button petal="#BCE3A0" size="sm" onClick={() => setAddingRegistration(true)}>
            Add registration
          </Button>
        </div>
      )}

      {canBook && (
        <AddRegistrationModal
          open={addingRegistration}
          tenantId={tenantId}
          eventId={eventId}
          eventName={eventName}
          tiers={tiers.map((t) => ({ ...t, name: tierDisplayName(t, tierGroups) }))}
          questions={questions}
          currency={currency}
          onClose={() => setAddingRegistration(false)}
        />
      )}

      <RegistrationsTable
        title="Registered"
        emptyLabel="No registrations yet."
        rows={registered}
        tz={tz}
        currency={currency}
        csvName={`${slug}-registered`}
        labelTicket={labelTicket}
        showStatus
        onCancel={canCancel ? setPendingCancel : undefined}
        cancellingId={cancel.isPending ? cancel.variables?.bookingId ?? null : null}
        door={{
          tenantId,
          onCheckIn: setPendingCheckIn,
          canUndo,
          checkingInId:
            checkIn.isPending && checkIn.variables && 'bookingId' in checkIn.variables
              ? checkIn.variables.bookingId
              : null,
          blocked: suspended
            ? 'This organisation is suspended: nobody can be checked in. Contact Circls for help.'
            : null,
        }}
      >
        {lastCheckIn && (
          <CheckInNotice
            last={lastCheckIn}
            onUndo={canUndo ? undoCheckIn : undefined}
            undoing={undo.isPending}
          />
        )}
        {cancelError && (
          <p className="mb-3 rounded-[var(--radius)] bg-red-50 px-3 py-2 text-sm text-red-600">
            {cancelError}
          </p>
        )}
        {lastCancelled && (
          <p className="mb-3 rounded-[var(--radius)] bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            {lastCancelled.refundPaise > 0
              ? `Refunded ${lastCancelled.name ?? 'registration'} — ${formatMoney(lastCancelled.refundPaise, currency, { decimals: 2 })} returned.`
              : `Cancelled ${lastCancelled.name ?? 'registration'} — no refund due.`}
          </p>
        )}
        {canCancel && registered.some((b) => b.paidOut) && (
          <p className="mb-3 rounded-[var(--radius)] bg-slate-50 px-3 py-2 text-sm text-slate-600">
            Registrations marked “Paid out” have already been paid out to you, so they can’t be
            refunded here. Contact Circls to refund one.
          </p>
        )}
        {tiers.length > 0 && (
          <div className="mb-4 flex flex-col gap-1 rounded-[var(--radius)] border border-[#e5e7eb] bg-slate-50 p-3 text-sm">
            <div className="text-xs font-medium uppercase tracking-wide text-[#475569]">
              Sold by tier
            </div>
            {tiers.map((t) => (
              <div key={t.id} className="flex justify-between text-slate-700">
                <span>{t.name}</span>
                <span>
                  {t.sold} sold{t.capacity != null ? ` / ${t.capacity}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </RegistrationsTable>

      <RegistrationsTable
        title="Cancelled"
        emptyLabel="No cancellations."
        rows={cancelled}
        tz={tz}
        currency={currency}
        csvName={`${slug}-cancelled`}
        labelTicket={labelTicket}
        showStatus={false}
      />

      <ConfirmDialog
        open={pendingCheckIn !== null}
        title={`Check in ${pendingCheckIn?.customerName ?? 'this attendee'}?`}
        message={
          pendingCheckIn
            ? [
                pendingCheckIn.customerEmail,
                pendingCheckIn.customerPhone,
                ...pendingCheckIn.tickets.map(labelTicket),
              ]
                .filter(Boolean)
                .join(' · ') || 'Make sure this is the right person.'
            : ''
        }
        confirmLabel="Check in"
        onConfirm={() => pendingCheckIn && checkInAttendee(pendingCheckIn)}
        onClose={() => setPendingCheckIn(null)}
      />

      <ConfirmDialog
        open={pendingCancel !== null}
        title="Refund registration"
        message={`Cancel ${pendingCancel?.customerName ?? 'this registration'} and revoke their ticket? ${refundText}`}
        confirmLabel="Refund registration"
        danger
        confirmDisabled={refundPreview.isLoading || refundPreview.data?.paidOut === true}
        onConfirm={() => pendingCancel && confirmCancel(pendingCancel)}
        onClose={() => setPendingCancel(null)}
      />
    </>
  );
}

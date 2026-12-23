'use client';

import { useState } from 'react';
import { RefundButton, RefundDialog } from '@/components/RefundDialog';
import { useAdminVenueBookings, usePlatformRole } from '@/lib/api/queries';
import type { AdminVenueBooking } from '@/lib/api/types';
import { type CurrencyCode, formatPrice } from '@/lib/money';
import { canRefund } from '@/lib/roles';
import { addCalendarDays, calendarDateInTz, isCalendarDate, rangeBoundsInTz } from '@/lib/time';

/** The API lists at most 100 days at once; 92 is any three months. */
const MAX_DAYS = 92;

/**
 * A venue's court bookings over a range of days, with a refund on each.
 * Partners refund their own until the money is paid out to them; after that
 * this is the only place it can be done.
 */
export function VenueBookings({
  venueId,
  tz,
  currency,
}: {
  venueId: string;
  tz: string;
  currency: CurrencyCode;
}) {
  // Paid-out bookings are past ones, so it opens on the last month.
  const [to, setTo] = useState(() => calendarDateInTz(new Date(), tz));
  const [from, setFrom] = useState(() => addCalendarDays(to, -30));
  const rangeError =
    !isCalendarDate(from) || !isCalendarDate(to)
      ? 'Choose both dates.'
      : from > to
        ? 'The first date must be before the last.'
        : addCalendarDays(from, MAX_DAYS) <= to
          ? `Choose a range of up to ${MAX_DAYS} days.`
          : null;
  const { data, isLoading, isError, error } = useAdminVenueBookings(
    venueId,
    rangeError ? null : rangeBoundsInTz(from, to, tz),
  );
  const mayRefund = canRefund(usePlatformRole());
  const [refunding, setRefunding] = useState<AdminVenueBooking | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const when = new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-2 bg-slate-50/60 p-4">
      <div className="flex flex-wrap items-end gap-3 text-xs text-slate-600">
        <label>
          Played from
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-1"
          />
        </label>
        <label>
          to
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-1"
          />
        </label>
      </div>
      {done && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {done}
        </p>
      )}
      {rangeError ? (
        <p className="text-sm text-red-600">{rangeError}</p>
      ) : isLoading ? (
        <p className="text-sm text-slate-400">Loading bookings…</p>
      ) : isError ? (
        <p className="text-sm text-red-600">
          Failed to load bookings: {error instanceof Error ? error.message : 'unknown error'}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-400">No court bookings on these dates.</p>
      ) : (
        <div className="max-h-[32rem] overflow-auto rounded-md border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Customer</th>
                <th className="px-3 py-2 font-medium">Court</th>
                <th className="px-3 py-2 font-medium">Starts</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 text-right font-medium">Amount</th>
                <th className="px-3 py-2 font-medium">Payout</th>
                {mayRefund && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((b) => (
                <tr key={b.id}>
                  <td className="px-3 py-2">
                    <span className="font-medium text-slate-800">{b.customerName ?? '—'}</span>
                    <span className="block text-xs text-slate-400">
                      {b.customerContact ?? 'No contact on file'}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">{b.arenaName}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    {when.format(new Date(b.firstStartAt))}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">{b.status}</td>
                  <td className="px-3 py-2 text-right text-xs tabular-nums text-slate-800">
                    {b.paymentMethod === 'external'
                      ? 'External'
                      : formatPrice(b.totalPaise, currency)}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    {b.paidOut ? 'Paid out' : '—'}
                  </td>
                  {mayRefund && (
                    <td className="px-3 py-2 text-right">
                      {/* Nothing of ours to send back on a free or desk-paid one. */}
                      {b.status !== 'cancelled' &&
                        b.paymentMethod !== 'external' &&
                        b.totalPaise > 0 && (
                          <RefundButton
                            onClick={() => {
                              setDone(null);
                              setRefunding(b);
                            }}
                          />
                        )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {refunding && (
        <RefundDialog
          bookingId={refunding.id}
          who={refunding.customerName ?? 'this booking'}
          effect="Their booking is cancelled."
          currency={currency}
          onClose={() => setRefunding(null)}
          onDone={(message) => {
            setDone(message);
            setRefunding(null);
          }}
        />
      )}
    </div>
  );
}

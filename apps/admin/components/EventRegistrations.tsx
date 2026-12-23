'use client';

import { useState } from 'react';
import { RefundButton, RefundDialog } from '@/components/RefundDialog';
import { useAdminEventBookings, usePlatformRole } from '@/lib/api/queries';
import type { AdminEventBooking } from '@/lib/api/types';
import { type CurrencyCode, formatPrice } from '@/lib/money';
import { canRefund } from '@/lib/roles';

/**
 * Who registered for an event, with a refund on each. Partners refund their
 * own registrations until the money is paid out to them; after that this is
 * the only place it can be done.
 */
export function EventRegistrations({
  eventId,
  currency,
}: {
  eventId: string;
  currency: CurrencyCode;
}) {
  const { data, isLoading, isError, error } = useAdminEventBookings(eventId);
  const mayRefund = canRefund(usePlatformRole());
  const [refunding, setRefunding] = useState<AdminEventBooking | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (isLoading) return <p className="px-4 py-4 text-sm text-slate-400">Loading registrations…</p>;
  if (isError) {
    return (
      <p className="px-4 py-4 text-sm text-red-600">
        Failed to load registrations: {error instanceof Error ? error.message : 'unknown error'}
      </p>
    );
  }
  const rows = data?.rows ?? [];
  if (rows.length === 0) {
    return <p className="px-4 py-4 text-sm text-slate-400">No registrations.</p>;
  }

  return (
    <div className="space-y-2 bg-slate-50/60 p-4">
      {done && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {done}
        </p>
      )}
      <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Attendee</th>
              <th className="px-3 py-2 font-medium">Tickets</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Amount</th>
              <th className="px-3 py-2 font-medium">Payout</th>
              {mayRefund && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((b) => {
              const paidOnline = b.paymentMethod !== 'external' && b.totalPaise > 0;
              return (
                <tr key={b.id}>
                  <td className="px-3 py-2">
                    <span className="font-medium text-slate-800">{b.customerName ?? '—'}</span>
                    <span className="block text-xs text-slate-400">
                      {[b.customerEmail, b.customerPhone].filter(Boolean).join(' · ') ||
                        'No contact on file'}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">
                    {b.tickets.map((t) => `${t.tierName} ×${t.quantity}`).join(', ') || '—'}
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
                      {b.status !== 'cancelled' && paidOnline && (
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
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length >= 500 && (
        <p className="text-xs text-slate-500">Showing the latest 500 registrations.</p>
      )}
      {refunding && (
        <RefundDialog
          bookingId={refunding.id}
          who={refunding.customerName ?? 'this registration'}
          effect="Their registration is cancelled and their ticket revoked."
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

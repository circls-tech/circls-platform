'use client';

import { useState } from 'react';
import {
  CustomerSearch,
  RefundButton,
  RefundDialog,
  RefundNotice,
  type RefundOutcome,
  useSettled,
} from '@/components/RefundDialog';
import { useAdminEventBookings, usePlatformRole } from '@/lib/api/queries';
import type { AdminEventBooking } from '@/lib/api/types';
import { formatPrice } from '@/lib/money';
import { canRefund, canSeeContacts } from '@/lib/roles';

/**
 * Who registered for an event, with a refund on each. Partners refund their
 * own registrations until the money is paid out to them; after that this is
 * the only place it can be done.
 */
export function EventRegistrations({ eventId }: { eventId: string }) {
  const [search, setSearch] = useState('');
  const q = useSettled(search);
  const { data, isLoading, isError, error } = useAdminEventBookings(eventId, q);
  const role = usePlatformRole();
  const mayRefund = canRefund(role);
  const [refunding, setRefunding] = useState<AdminEventBooking | null>(null);
  const [done, setDone] = useState<RefundOutcome | null>(null);

  const rows = data?.rows ?? [];

  return (
    <div className="space-y-2 bg-slate-50/60 p-4">
      <RefundNotice outcome={done} />
      <CustomerSearch value={search} onChange={setSearch} byContact={canSeeContacts(role)} />
      {isLoading ? (
        <p className="text-sm text-slate-400">Loading registrations…</p>
      ) : isError ? (
        <p className="text-sm text-red-600">
          Failed to load registrations: {error instanceof Error ? error.message : 'unknown error'}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-400">
          {q.trim() ? 'No registrations match.' : 'No registrations.'}
        </p>
      ) : (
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
                      {canSeeContacts(role) && (
                        <span className="block text-xs text-slate-400">
                          {[b.customerEmail, b.customerPhone].filter(Boolean).join(' · ') ||
                            'No contact on file'}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {b.tickets.map((t) => `${t.tierName} ×${t.quantity}`).join(', ') || '—'}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">{b.status}</td>
                    <td className="px-3 py-2 text-right text-xs tabular-nums text-slate-800">
                      {b.paymentMethod === 'external'
                        ? 'External'
                        : formatPrice(b.totalPaise, b.currency)}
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
      )}
      {rows.length >= 500 && (
        <p className="text-xs text-slate-500">
          Showing the latest 500 registrations. Search to find an older one.
        </p>
      )}
      {refunding && (
        <RefundDialog
          bookingId={refunding.id}
          who={refunding.customerName ?? 'this registration'}
          effect="Their registration is cancelled and their ticket revoked."
          currency={refunding.currency}
          onClose={() => setRefunding(null)}
          onDone={(outcome) => {
            setDone(outcome);
            setRefunding(null);
          }}
        />
      )}
    </div>
  );
}

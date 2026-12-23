'use client';

import { useState } from 'react';
import { RefundButton, RefundDialog } from '@/components/RefundDialog';
import { useAdminMembershipMembers, usePlatformRole } from '@/lib/api/queries';
import type { AdminMember } from '@/lib/api/types';
import type { CurrencyCode } from '@/lib/money';
import { canRefund } from '@/lib/roles';

const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });

/**
 * A plan's members, with a refund on each. Partners refund their own members
 * until the money is paid out to them; after that this is the only place it
 * can be done.
 */
export function MembershipMembers({
  membershipId,
  currency,
}: {
  membershipId: string;
  currency: CurrencyCode;
}) {
  const { data, isLoading, isError, error } = useAdminMembershipMembers(membershipId);
  const mayRefund = canRefund(usePlatformRole());
  const [refunding, setRefunding] = useState<AdminMember | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (isLoading) return <p className="px-4 py-4 text-sm text-slate-400">Loading members…</p>;
  if (isError) {
    return (
      <p className="px-4 py-4 text-sm text-red-600">
        Failed to load members: {error instanceof Error ? error.message : 'unknown error'}
      </p>
    );
  }
  const rows = data?.rows ?? [];
  if (rows.length === 0) return <p className="px-4 py-4 text-sm text-slate-400">No members.</p>;

  return (
    <div className="space-y-2 bg-slate-50/60 p-4">
      {done && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {done}
        </p>
      )}
      <div className="max-h-[32rem] overflow-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Member</th>
              <th className="px-3 py-2 font-medium">Tier</th>
              <th className="px-3 py-2 font-medium">Bought</th>
              <th className="px-3 py-2 font-medium">Ends</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Payout</th>
              {mayRefund && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((m) => (
              <tr key={m.userMembershipId}>
                <td className="px-3 py-2">
                  <span className="font-medium text-slate-800">{m.buyerName ?? '—'}</span>
                  <span className="block text-xs text-slate-400">
                    {m.external ? 'Added by the partner' : (m.buyerContact ?? 'No contact on file')}
                  </span>
                </td>
                <td className="px-3 py-2 text-xs text-slate-600">{m.tierName ?? '—'}</td>
                <td className="px-3 py-2 text-xs text-slate-600">
                  {DATE.format(new Date(m.createdAt))}
                </td>
                <td className="px-3 py-2 text-xs text-slate-600">
                  {DATE.format(new Date(m.endsAt))}
                </td>
                <td className="px-3 py-2 text-xs text-slate-600">
                  {m.awaitingPayment ? 'awaiting payment' : m.status}
                </td>
                <td className="px-3 py-2 text-xs text-slate-600">{m.paidOut ? 'Paid out' : '—'}</td>
                {mayRefund && (
                  <td className="px-3 py-2 text-right">
                    {/* Paid out counts even on a cancelled member: the partner
                        may have ended it first and then asked us for the refund. */}
                    {m.bookingId && (m.refundable || m.paidOut) && (
                      <RefundButton
                        label={m.purchasePasses > 1 ? `Refund all ${m.purchasePasses}` : 'Refund'}
                        onClick={() => {
                          setDone(null);
                          setRefunding(m);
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
      {rows.length >= 500 && (
        <p className="text-xs text-slate-500">Showing the latest 500 members.</p>
      )}
      {refunding?.bookingId && (
        <RefundDialog
          bookingId={refunding.bookingId}
          who={refunding.buyerName ?? 'this member'}
          effect={
            refunding.purchasePasses > 1
              ? `This payment bought ${refunding.purchasePasses} passes, and all of them end.`
              : 'Their membership ends.'
          }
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

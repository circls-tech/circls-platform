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
import { useAdminMembershipMembers, usePlatformRole } from '@/lib/api/queries';
import type { AdminMember } from '@/lib/api/types';
import type { CurrencyCode } from '@/lib/money';
import { canRefund, canSeeContacts } from '@/lib/roles';

const DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });

/** What refunding this member ends, beyond handing the payment back. */
function refundEffect(m: AdminMember): string {
  const others = `${m.otherPasses} other ${m.otherPasses === 1 ? 'pass' : 'passes'}`;
  if (m.status === 'cancelled') {
    return m.otherPasses > 0
      ? `Their own pass has already ended, but the same payment bought ${others}, still standing: a refund ends ${m.otherPasses === 1 ? 'it' : 'them'} too.`
      : 'Their membership has already ended.';
  }
  return m.otherPasses > 0
    ? `Their membership ends, and so ${m.otherPasses === 1 ? 'does' : 'do'} ${others} bought in the same payment.`
    : 'Their membership ends.';
}

/** "Refund", or how many passes it ends when that isn't just this one. */
function refundLabel(m: AdminMember): string {
  if (m.otherPasses === 0) return 'Refund';
  return m.status === 'cancelled'
    ? `Refund, ends ${m.otherPasses} more`
    : `Refund all ${m.otherPasses + 1}`;
}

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
  const [search, setSearch] = useState('');
  const q = useSettled(search);
  const { data, isLoading, isError, error } = useAdminMembershipMembers(membershipId, q);
  const role = usePlatformRole();
  const mayRefund = canRefund(role);
  const [refunding, setRefunding] = useState<AdminMember | null>(null);
  const [done, setDone] = useState<RefundOutcome | null>(null);

  const rows = data?.rows ?? [];

  return (
    <div className="space-y-2 bg-slate-50/60 p-4">
      <RefundNotice outcome={done} />
      <CustomerSearch value={search} onChange={setSearch} byContact={canSeeContacts(role)} />
      {isLoading ? (
        <p className="text-sm text-slate-400">Loading members…</p>
      ) : isError ? (
        <p className="text-sm text-red-600">
          Failed to load members: {error instanceof Error ? error.message : 'unknown error'}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-400">{q.trim() ? 'No members match.' : 'No members.'}</p>
      ) : (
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
                    {(m.external || canSeeContacts(role)) && (
                      <span className="block text-xs text-slate-400">
                        {m.external ? 'Added by the partner' : (m.buyerContact ?? 'No contact on file')}
                      </span>
                    )}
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
                          label={refundLabel(m)}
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
      )}
      {rows.length >= 500 && (
        <p className="text-xs text-slate-500">
          Showing the latest 500 members. Search to find an older one.
        </p>
      )}
      {refunding?.bookingId && (
        <RefundDialog
          bookingId={refunding.bookingId}
          who={refunding.buyerName ?? 'this member'}
          effect={refundEffect(refunding)}
          currency={currency}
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

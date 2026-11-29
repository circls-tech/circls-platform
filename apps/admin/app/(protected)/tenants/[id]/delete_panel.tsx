'use client';

import { useState } from 'react';
import { useDeleteTenant, useTenantDeletionCheck } from '@/lib/api/queries';
import type { AdminTenantDeletionCheck } from '@/lib/api/types';

/** "1 venue", "3 venues" — and nothing at all for zero. */
function counted(n: number, one: string, many: string): string | null {
  if (n === 0) return null;
  return `${n} ${n === 1 ? one : many}`;
}

/** What the org has on record, as one line; null when it has nothing. */
function onRecordLine(c: AdminTenantDeletionCheck): string | null {
  const parts = [
    counted(c.venues, 'venue', 'venues'),
    counted(c.events, 'event', 'events'),
    counted(c.memberships, 'membership plan', 'membership plans'),
    counted(c.bookings, 'booking', 'bookings'),
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Who is still holding something from the org; null when nobody is. */
function stillHeldLine(c: AdminTenantDeletionCheck): string | null {
  const parts = [
    counted(c.upcomingBookings, 'upcoming booking', 'upcoming bookings'),
    counted(c.activeMembers, 'running membership', 'running memberships'),
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' and ') : null;
}

/** The typed name matches the org's, give or take case and outer spaces. */
function nameConfirmed(typed: string, name: string): boolean {
  return typed.trim().toLowerCase() === name.trim().toLowerCase();
}

/**
 * The second step of removing an organisation: it has to be suspended first,
 * and the admin types its name here. Deleting is a tombstone — the API keeps
 * the org's bookings, payments, payouts and audit trail, and removes its team
 * and every other way into it — so the panel says what stays, what goes, and
 * who is still holding a booking or a membership.
 */
export function DeleteTenantPanel({
  tenantId,
  name,
  onClose,
}: {
  tenantId: string;
  name: string;
  onClose: () => void;
}) {
  const check = useTenantDeletionCheck(tenantId, true);
  const del = useDeleteTenant();
  const [typed, setTyped] = useState('');

  const c = check.data;
  const onRecord = c ? onRecordLine(c) : null;
  const stillHeld = c ? stillHeldLine(c) : null;
  const ready = Boolean(c) && nameConfirmed(typed, name) && !del.isPending;

  return (
    <section
      aria-label={`Delete ${name}`}
      className="space-y-3 rounded-xl border-2 border-rose-300 bg-rose-50 p-4"
    >
      <h2 className="text-sm font-semibold text-rose-900">Delete “{name}”?</h2>
      <p className="text-sm text-rose-900">
        The organisation leaves the partner portal and these lists.{' '}
        {c
          ? c.members === 0
            ? 'It has no members left to lose access.'
            : `Its ${counted(c.members, 'member loses', 'members lose')} access at once.`
          : 'Its members lose access at once.'}{' '}
        Pending invitations, API keys and webhooks stop working, and its slug becomes free for a
        new organisation.
      </p>
      <p className="text-sm text-rose-900">
        Its bookings, payments, payouts and audit trail are kept, and you can still find it under
        Status → Deleted. There is no undo in the console.
      </p>

      {check.isLoading && <p className="text-sm text-rose-800">Checking what is on record…</p>}
      {check.isError && (
        <p role="alert" className="text-sm text-red-700">
          Could not check what is on record:{' '}
          {check.error instanceof Error ? check.error.message : 'unknown error'}
        </p>
      )}
      {c && (
        <p className="text-sm text-rose-900">
          <span className="font-medium">On record:</span> {onRecord ?? 'nothing yet — no venues, events, plans or bookings.'}
        </p>
      )}
      {stillHeld && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Customers still hold {stillHeld} with this organisation. They keep them, but nobody will
          be left to run them. Cancel and refund them first, or make sure they will be honoured.
        </p>
      )}

      <label className="block text-sm text-rose-900">
        Type the organisation’s name to confirm
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={name}
          autoComplete="off"
          className="mt-1 block w-full max-w-sm rounded-md border border-rose-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-300 focus:border-rose-500 focus:outline-none"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => del.mutate(tenantId)}
          disabled={!ready}
          className="rounded-md border border-rose-700 bg-rose-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {del.isPending ? 'Deleting…' : 'Delete organisation'}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={del.isPending}
          className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Keep it
        </button>
        {del.isError && (
          <span role="alert" className="text-sm text-red-700">
            {del.error instanceof Error ? del.error.message : 'Could not delete the organisation.'}
          </span>
        )}
      </div>
    </section>
  );
}

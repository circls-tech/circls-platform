'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useDeleteOrganisation, useTenantDeletionCheck } from '@/lib/api/queries';
import { useOrg } from '@/lib/org_context';
import {
  canDeleteOrganisation,
  nameConfirmed,
  onRecordLine,
  stillHeldLine,
  teamLosingAccess,
} from '@/lib/org_deletion';
import { Button, Card, Input } from '@/lib/ui';

/**
 * Settings → Delete organisation. Shown to an Owner while Circls has the
 * organisation suspended, and to nobody otherwise: it is the one change a
 * suspended organisation's Owner can still make. Deleting takes the
 * organisation out of the portal for the whole team; Circls keeps its
 * bookings and payment records. The Owner types the organisation's name to
 * confirm, after reading what is on record and what customers still hold.
 */
export function DeleteOrganisationCard() {
  const router = useRouter();
  const { activeTenantId, tenants } = useOrg();
  const tenant = tenants.find((t) => t.id === activeTenantId);
  const allowed = canDeleteOrganisation(tenant);

  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const check = useTenantDeletionCheck(tenant?.id ?? '', allowed && open);
  const del = useDeleteOrganisation(tenant?.id ?? '');

  if (!tenant || !allowed) return null;

  const c = check.data;
  const onRecord = c ? onRecordLine(c) : null;
  const stillHeld = c ? stillHeldLine(c) : null;
  const ready = Boolean(c) && nameConfirmed(typed, tenant.name) && !del.isPending;

  return (
    <Card
      title="Delete organisation"
      subtitle="Circls has this organisation suspended. As an Owner you can delete it for good."
    >
      {!open ? (
        <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
          Delete organisation…
        </Button>
      ) : (
        <div className="flex flex-col gap-3 text-sm text-slate-700">
          <p>
            Deleting takes <span className="font-semibold">{tenant.name}</span> out of the partner
            portal. {c ? teamLosingAccess(c.members) : 'Everyone on the team loses'} access at
            once, and pending invitations, API keys and webhooks stop working. You will no longer
            see its bookings, customers or earnings here.
          </p>
          <p>
            Circls keeps its booking and payment records, and customers keep the history of what
            they booked. This can’t be undone.
          </p>

          {check.isLoading && <p className="text-slate-500">Checking what is on record…</p>}
          {check.isError && (
            <p role="alert" className="text-red-700">
              Could not check what is on record:{' '}
              {check.error instanceof Error ? check.error.message : 'unknown error'}
            </p>
          )}
          {c && (
            <p>
              <span className="font-semibold">On record:</span>{' '}
              {onRecord ?? 'nothing yet — no venues, events, plans or bookings.'}
            </p>
          )}
          {stillHeld && (
            <p className="rounded-[var(--radius)] border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
              Customers still hold {stillHeld} with this organisation, and they keep them after it
              is deleted. Talk to Circls first about how those will be honoured or refunded.
            </p>
          )}

          <div className="max-w-sm">
            <Input
              label="Type the organisation’s name to confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={tenant.name}
              autoComplete="off"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="danger"
              size="sm"
              disabled={!ready}
              loading={del.isPending}
              onClick={() =>
                del.mutate(undefined, {
                  // The organisation is gone from the list by now, so the
                  // portal moves to another one, or to onboarding.
                  onSuccess: () => router.replace('/dashboard'),
                })
              }
            >
              Delete organisation
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={del.isPending}
              onClick={() => {
                setOpen(false);
                setTyped('');
              }}
            >
              Keep it
            </Button>
            {del.isError && (
              <span role="alert" className="text-red-700">
                {del.error instanceof Error ? del.error.message : 'Could not delete the organisation.'}
              </span>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

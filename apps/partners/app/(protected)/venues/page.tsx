'use client';
import Link from 'next/link';
import { type FormEvent, useRef, useState } from 'react';
import { useOrg } from '@/lib/org_context';
import { useVenues, useCreateVenue } from '@/lib/api/queries';
import { useCan } from '@/lib/use_can';
import { isVenueOnShelf } from '@/lib/shelf';
import {
  blankAddress,
  orgLocationStart,
  venueInputFrom,
  type AddressDraft,
} from '@/lib/events/location';
import { missingCopy } from '@/lib/listings/missing';
import { venueAddressMissing } from '@/lib/venues/new_venue';
import { Badge, Button, Card, Modal, StatusPill, TagsInput } from '@/lib/ui';
import type { Venue } from '@/lib/api/types';
import { CirclsHelp } from '@/components/CirclsHelp';
import { NewVenueFields } from '@/components/NewVenueFields';

type VenueShelf = 'open' | 'closed';

const SHELF_TABS: { key: VenueShelf; label: string }[] = [
  { key: 'open', label: 'Active' },
  { key: 'closed', label: 'Closed & rejected' },
];

function AddVenueModal({
  tenantId,
  open,
  onClose,
}: {
  tenantId: string;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Add venue">
      {/* Mounted with the dialog, so it opens blank every time. */}
      <AddVenueForm tenantId={tenantId} onDone={onClose} />
    </Modal>
  );
}

function AddVenueForm({ tenantId, onDone }: { tenantId: string; onDone: () => void }) {
  const createVenue = useCreateVenue(tenantId);
  const { data: venues } = useVenues(tenantId);
  const { tenants } = useOrg();
  const [address, setAddress] = useState<AddressDraft>(() =>
    blankAddress(orgLocationStart(tenants.find((t) => t.id === tenantId)?.country)),
  );
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const name = address.placeName.trim();
  const stillNeeded = missingCopy(venueAddressMissing(address));

  // "Save as draft" sets this just before the form submits, so the handler
  // knows whether the venue goes to review now or stays the partner's own.
  const asDraft = useRef(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const isDraft = asDraft.current;
    asDraft.current = false;
    if (!name) { setError('Venue name is required.'); return; }
    // Enter in a field submits past the disabled button.
    if (!isDraft && stillNeeded) { setError(`Add ${stillNeeded}, or save it as a draft.`); return; }
    try {
      await createVenue.mutateAsync({
        ...venueInputFrom(address),
        tags,
        ...(isDraft ? { draft: true } : {}),
      });
      onDone();
    } catch (err) {
      setError((err as Error).message ?? 'Could not create venue.');
    }
  }

  return (
    <form onSubmit={handleSubmit} className="-mx-6 flex max-h-[75vh] flex-col gap-4 overflow-y-auto px-6">
      <NewVenueFields
        address={address}
        onChange={(patch) => setAddress((a) => ({ ...a, ...patch }))}
        venues={venues}
        tenantId={tenantId}
      />
      <TagsInput
        label="Tags (optional)"
        value={tags}
        onChange={setTags}
        placeholder="e.g. indoor, premium…"
      />
      {/* Always one line here: the dialog is centred, so a line coming and
          going would move the fields under the pointer. */}
      <p className={`text-sm ${error ? 'text-red-600' : 'text-slate-500'}`}>
        {error ??
          (stillNeeded
            ? `It needs ${stillNeeded} before review.`
            : 'Circls reviews it before customers see it.')}
      </p>
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="secondary"
          disabled={!name || createVenue.isPending}
          onClick={() => {
            asDraft.current = true;
          }}
          title="Keep it to yourself for now; submit it for review from its page when it's ready"
        >
          Save as draft
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={createVenue.isPending}
          disabled={!name || stillNeeded !== ''}
          onClick={() => {
            asDraft.current = false;
          }}
        >
          Add venue
        </Button>
      </div>
    </form>
  );
}

function VenueList({
  tenantId,
  onAddVenue,
}: {
  tenantId: string;
  /** Omitted for a role that can't add venues, hiding the button. */
  onAddVenue?: () => void;
}) {
  const { data: venues, isLoading } = useVenues(tenantId);
  const [shelf, setShelf] = useState<VenueShelf>('open');

  if (isLoading) {
    return <p className="text-sm text-slate-500">Loading venues…</p>;
  }

  if (!venues || venues.length === 0) {
    return (
      <Card className="flex flex-col items-start gap-3">
        <p className="text-sm text-slate-500">
          No venues yet for this organization.
        </p>
        {onAddVenue && (
          <Button variant="secondary" size="sm" onClick={onAddVenue}>
            + Add venue
          </Button>
        )}
      </Card>
    );
  }

  const offShelf = venues.filter((v) => !isVenueOnShelf(v));
  const shown = shelf === 'closed' ? offShelf : venues.filter(isVenueOnShelf);
  const counts: Record<VenueShelf, number> = {
    open: venues.length - offShelf.length,
    closed: offShelf.length,
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1" role="tablist" aria-label="Venue shelf">
        {SHELF_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={shelf === t.key}
            onClick={() => setShelf(t.key)}
            className={[
              'rounded-[var(--radius)] border-2 px-3 py-1 text-sm font-bold transition-colors',
              shelf === t.key
                ? 'border-[#17151D] bg-[#BCE3A0] text-[#17151D] shadow-[2px_2px_0_#17151D]'
                : 'border-transparent text-slate-500 hover:bg-white hover:text-[#17151D]',
            ].join(' ')}
          >
            {t.label} <span className="font-normal text-slate-500">({counts[t.key]})</span>
          </button>
        ))}
      </div>

      {shown.length === 0 && (
        <p className="text-sm text-slate-500">
          {shelf === 'closed'
            ? 'No closed or rejected venues.'
            : 'No active venues. Closed and rejected ones are on the other tab.'}
        </p>
      )}

      <ul className="flex flex-col gap-3">
        {shown.map((v) => (
          <li key={v.id}>
            <Link
              href={`/venues/${v.id}?tenantId=${tenantId}`}
              className="block rounded-[var(--radius)] border-2 border-[#17151D] bg-white p-4 shadow-[4px_4px_0_#17151D] transition-transform hover:-translate-x-0.5 hover:-translate-y-0.5"
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-[family-name:var(--font-display)] text-lg font-bold text-[#17151D]">{v.name}</p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {v.tzName}
                    {v.lat != null && v.lng != null
                      ? ` · ${v.lat.toFixed(4)}, ${v.lng.toFixed(4)}`
                      : ''}
                  </p>
                </div>
                <StatusPill
                  status={v.status}
                  {...(v.status === 'suspended' ? { label: 'Closed' } : {})}
                />
              </div>
              {(v.missing ?? []).length > 0 && v.status !== 'suspended' && (
                <p className="mt-1 text-sm font-medium text-amber-800">
                  Needs {missingCopy(v.missing)}
                </p>
              )}
              {v.tags && v.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {v.tags.map((tag) => (
                    <Badge key={tag} tone="neutral" label={tag} />
                  ))}
                </div>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function VenuesPage() {
  const { activeTenantId, tenants } = useOrg();
  const activeTenant = tenants.find((t) => t.id === activeTenantId);
  const [showAddVenue, setShowAddVenue] = useState(false);
  const canAddVenue = useCan('venues.write', activeTenantId);

  if (!activeTenantId) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">Venues</h1>
        <Card subtitle="Select or create an organization first to view its venues.">
          <p className="text-sm text-slate-500">
            No active organization. Use the switcher in the top bar to pick one.
          </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[#17151D]">Venues</h1>
          {activeTenant && (
            <p className="mt-0.5 text-sm font-semibold text-[#EE5C2B]">{activeTenant.name}</p>
          )}
        </div>
        {canAddVenue && (
          <Button variant="primary" size="sm" petal="#BCE3A0" onClick={() => setShowAddVenue(true)}>
            + Add venue
          </Button>
        )}
      </div>
      <CirclsHelp lead="Need a hand setting up your venues?" />
      <VenueList
        tenantId={activeTenantId}
        onAddVenue={canAddVenue ? () => setShowAddVenue(true) : undefined}
      />
      <AddVenueModal
        tenantId={activeTenantId}
        open={showAddVenue}
        onClose={() => setShowAddVenue(false)}
      />
    </div>
  );
}

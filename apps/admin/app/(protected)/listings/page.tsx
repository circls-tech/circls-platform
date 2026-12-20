'use client';

import { formatPrice } from '@/lib/money';
import { useEffect, useMemo, useState } from 'react';
import {
  useAdminChangeRequestDetail,
  useAdminChangeRequests,
  useAdminListings,
  useAdminListingDetail,
  useApproveChangeRequest,
  useApproveListing,
  useCreateListingPreview,
  useRejectChangeRequest,
  useRejectListing,
} from '@/lib/api/queries';
import { ApiError } from '@/lib/api/client';
import type {
  AdminChangeRequestDetail,
  AdminChangeRequestRow,
  AdminListingDetail,
  AdminListingRow,
  AdminListingAddOn,
  AdminListingTier,
  AdminListingType,
} from '@/lib/api/types';

const IST_DATETIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

const IST_DATE = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: 'short',
  day: '2-digit',
});

/** How long a membership tier runs: "2 hours" for an hourly pass, else "30 days". */
function planLength(l: { durationDays?: number | null; durationHours?: number | null }): string | null {
  if (l.durationHours) return `${l.durationHours} ${l.durationHours === 1 ? 'hour' : 'hours'}`;
  if (l.durationDays != null) return `${l.durationDays} ${l.durationDays === 1 ? 'day' : 'days'}`;
  return null;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return IST_DATE.format(new Date(iso));
}

function fmtDatetime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return IST_DATETIME.format(new Date(iso));
}

/** When an event tier runs: its own times, or the whole event. */
function tierWhen(t: { startsAt?: string | null; endsAt?: string | null }): string {
  return t.startsAt && t.endsAt ? `${fmtDatetime(t.startsAt)} – ${fmtDatetime(t.endsAt)}` : 'Whole event';
}

function fmtAddress(addressJson: Record<string, unknown> | null | undefined): string {
  if (!addressJson) return '—';
  const parts = ['placeName', 'line1', 'line2', 'city', 'state', 'pincode']
    .map((k) => addressJson[k])
    .filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : '—';
}

/** Map pin suffix — the only visible difference when a partner drags the pin
 *  without touching the address text. */
function fmtPin(
  lat: number | null | undefined,
  lng: number | null | undefined,
  placeId?: string | null,
): string {
  if (lat != null && lng != null) return ` · pin ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  // A request keeps a Google pin as its place; approval fetches the coordinates.
  return placeId ? ' · pin from Google Maps' : '';
}

/** The queue tabs: the four listing types + live-event change requests. */
type Tab = AdminListingType | 'changes';

const TYPES: { id: Tab; label: string; lower: string }[] = [
  { id: 'venue', label: 'Venues', lower: 'venues' },
  { id: 'arena', label: 'Arenas', lower: 'arenas' },
  { id: 'event', label: 'Events', lower: 'events' },
  { id: 'membership', label: 'Memberships', lower: 'memberships' },
  { id: 'changes', label: 'Changes', lower: 'change requests' },
];

/** Friendly labels for a change request's patch keys, deduped. */
const CHANGE_FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  startsAt: 'Date & time',
  endsAt: 'Date & time',
  venueId: 'Location',
  addressJson: 'Location',
  lat: 'Location',
  lng: 'Location',
  tzName: 'Location',
  tiers: 'Ticket tiers',
  addOns: 'Add-ons',
};

function changeFieldChips(fields: string[]): string[] {
  return [...new Set(fields.map((f) => CHANGE_FIELD_LABELS[f] ?? f))];
}

// ── Detail field helpers ───────────────────────────────────────────────────────

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-800">{value || '—'}</dd>
    </div>
  );
}

/**
 * Tiers under their sub-events, in the partner's order, then the ones in none.
 * Without sub-events: one section with no heading.
 */
function tierSections(
  tiers: AdminListingTier[],
  groups: NonNullable<AdminListingDetail['tierGroups']>,
): { key: string; heading: string | null; tagline: string | null; tiers: AdminListingTier[] }[] {
  if (groups.length === 0) return [{ key: 'all', heading: null, tagline: null, tiers }];
  const known = new Set(groups.map((g) => g.key));
  const sections = groups
    .map((g) => ({ key: g.key, heading: g.name, tagline: g.tagline, tiers: tiers.filter((t) => t.groupKey === g.key) }))
    .filter((s) => s.tiers.length > 0);
  const rest = tiers.filter((t) => !t.groupKey || !known.has(t.groupKey));
  if (rest.length > 0) sections.push({ key: 'none', heading: 'No sub-event', tagline: null, tiers: rest });
  return sections;
}

function DetailContent({ detail }: { detail: AdminListingDetail }) {
  const commonFields = (
    <>
      <Field label="ID" value={<span className="font-mono text-xs">{detail.id}</span>} />
      <Field label="Org / Tenant" value={detail.tenantName} />
      <Field label="Status" value={<span className="capitalize">{detail.status.replace(/_/g, ' ')}</span>} />
      <Field label="Submitted" value={fmtDate(detail.createdAt)} />
      {detail.lastRejection && (
        // A resubmission: what Circls asked the partner to change last time,
        // so the reviewer can check it was done.
        <div className="sm:col-span-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2">
          <dt className="text-xs font-medium uppercase tracking-wide text-amber-700">
            {detail.status === 'rejected' ? 'Rejected' : 'Previously rejected'} ·{' '}
            {fmtDate(detail.lastRejection.rejectedAt)}
          </dt>
          <dd className="mt-0.5 whitespace-pre-line text-sm text-amber-900">
            {detail.lastRejection.reason ?? 'No reason was given.'}
          </dd>
        </div>
      )}
    </>
  );

  if (detail.type === 'venue') {
    return (
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {commonFields}
        <Field label="Address" value={fmtAddress(detail.addressJson)} />
        {(detail.lat != null && detail.lng != null) && (
          <Field label="Coordinates" value={`${detail.lat.toFixed(5)}, ${detail.lng.toFixed(5)}`} />
        )}
        <Field label="Timezone" value={detail.tzName} />
        <Field
          label="Tags"
          value={detail.tags && detail.tags.length > 0 ? detail.tags.join(', ') : 'None'}
        />
        {/* Everything below is filled in by the partner and was invisible to
            whoever approved the listing. */}
        <Field label="Contact phone" value={detail.contactPhone} />
        <Field label="Contact email" value={detail.contactEmail} />
        <Field
          label="Locality"
          value={[detail.city, detail.state, detail.postalCode, detail.country]
            .filter(Boolean)
            .join(', ') || null}
        />
        <Field
          label="Amenities"
          value={detail.amenities && detail.amenities.length > 0
            ? detail.amenities.join(', ')
            : 'None'}
        />
        {detail.venueDescription && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Description
            </dt>
            <dd className="mt-0.5 whitespace-pre-wrap text-sm text-slate-800">
              {detail.venueDescription}
            </dd>
          </div>
        )}
        {detail.openingHours && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Opening hours
            </dt>
            <dd className="mt-0.5 whitespace-pre-wrap font-mono text-xs text-slate-700">
              {JSON.stringify(detail.openingHours, null, 1)}
            </dd>
          </div>
        )}
        {photoStrip(detail.images)}
      </dl>
    );
  }

  /**
   * A listing's tiers.
   *
   * This is what the partner actually configured, and it is the only honest
   * answer to "what does this cost and how many seats are there" — the flat
   * price column is just the cheapest tier, and the flat capacity column is
   * never written at all.
   */
  function tierTable(
    tiers: AdminListingTier[],
    showDuration = false,
    groups: NonNullable<AdminListingDetail['tierGroups']> = [],
  ) {
    if (tiers.length === 0) {
      return (
        <div className="sm:col-span-2">
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Tiers</dt>
          <dd className="mt-0.5 text-sm text-amber-700">
            None configured — this listing has nothing for a customer to buy.
          </dd>
        </div>
      );
    }
    return (
      <div className="sm:col-span-2">
        <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">
          Tiers ({tiers.length})
        </dt>
        <dd className="mt-1 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-400">
                <th className="py-1 pr-3 font-medium">Name</th>
                <th className="py-1 pr-3 text-right font-medium">Price</th>
                <th className="py-1 pr-3 text-right font-medium">Capacity</th>
                {showDuration && <th className="py-1 pr-3 text-right font-medium">Duration</th>}
              </tr>
            </thead>
            <tbody>
              {tierSections(tiers, groups).map((section) => [
                section.heading != null && (
                  <tr key={`h-${section.key}`} className="border-b border-slate-200 bg-slate-50">
                    <td colSpan={showDuration ? 4 : 3} className="py-1 pr-3 text-xs font-semibold text-slate-600">
                      {section.heading}
                      {section.tagline && <span className="font-normal text-slate-500"> — {section.tagline}</span>}
                    </td>
                  </tr>
                ),
                ...section.tiers.map((t) => (
                <tr key={t.id} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-3 text-slate-800">
                    {t.name}
                    {t.startsAt && t.endsAt && (
                      <span className="block text-xs text-slate-600">{tierWhen(t)}</span>
                    )}
                    {t.description && (
                      <span className="block text-xs text-slate-500">{t.description}</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-right text-slate-700">
                    {formatPrice(t.pricePaise)}
                  </td>
                  {/* Null is uncapped, which is a real answer — not a gap. */}
                  <td className="py-1.5 pr-3 text-right text-slate-700">
                    {t.capacity != null ? t.capacity : 'Uncapped'}
                  </td>
                  {showDuration && (
                    <td className="py-1.5 pr-3 text-right text-slate-700">
                      {planLength(t) ?? '—'}
                      {(t.rulesSummary || t.doorNote) && (
                        <span className="block text-xs text-slate-500">
                          {[t.rulesSummary, t.doorNote ? `Door: ${t.doorNote}` : null].filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </td>
                  )}
                </tr>
                )),
              ])}
            </tbody>
          </table>
        </dd>
      </div>
    );
  }

  /**
   * An event's sub-events, as customers get them: one tab each, named, with
   * its line on who it's for. One with no tiers is hidden from customers.
   */
  function subEventList(groups: NonNullable<AdminListingDetail['tierGroups']>, tiers: AdminListingTier[]) {
    if (groups.length === 0) return null;
    return (
      <div className="sm:col-span-2">
        <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">
          Sub-events ({groups.length})
        </dt>
        <dd className="mt-1 flex flex-col gap-1 text-sm text-slate-800">
          {groups.map((g) => {
            const count = tiers.filter((t) => t.groupKey === g.key).length;
            return (
              <div key={g.key} className="flex justify-between gap-4">
                <span>
                  <span className="font-medium">{g.name}</span>
                  {g.tagline && <span className="block text-xs text-slate-500">{g.tagline}</span>}
                </span>
                <span className={count === 0 ? 'text-xs text-amber-700' : 'text-xs text-slate-500'}>
                  {count === 0 ? 'No tiers — hidden from customers' : `${count} ${count === 1 ? 'tier' : 'tiers'}`}
                </span>
              </div>
            );
          })}
        </dd>
      </div>
    );
  }

  /** A listing's add-ons: name, price, limits, and the tiers they come with. */
  function addOnTable(addOns: AdminListingAddOn[] | undefined) {
    if (!addOns || addOns.length === 0) return null;
    return (
      <div className="sm:col-span-2">
        <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Add-ons ({addOns.length})</dt>
        <dd className="mt-1 flex flex-col gap-1 text-sm text-slate-800">
          {addOns.map((a) => (
            <div key={a.id} className="flex justify-between gap-4">
              <span>
                {a.name}
                <span className="block text-xs text-slate-500">
                  {[
                    a.description,
                    a.stock != null ? `${a.stock} in stock` : 'Unlimited',
                    a.maxPerOrder != null ? `max ${a.maxPerOrder} per purchase` : null,
                    a.tierNames ? `with ${a.tierNames.join(', ')}` : 'with every tier',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="text-slate-700">{formatPrice(a.pricePaise)}</span>
            </div>
          ))}
        </dd>
      </div>
    );
  }

  /** "₹500" for one price, "₹500 – ₹2,000" across tiers. */
  function priceValue(d: AdminListingDetail): string | null {
    if (d.priceMinPaise == null) return formatPrice(d.pricePaise);
    if (d.priceMaxPaise == null || d.priceMinPaise === d.priceMaxPaise) {
      return formatPrice(d.priceMinPaise);
    }
    return `${formatPrice(d.priceMinPaise)} – ${formatPrice(d.priceMaxPaise)}`;
  }

  /**
   * Total seats across tiers. "Uncapped" only when it genuinely is — which,
   * before tiers were read here, is what every event claimed.
   */
  function capacityValue(d: AdminListingDetail): string {
    if (d.capacity != null) return String(d.capacity);
    return (d.tiers?.length ?? 0) > 0 ? 'Uncapped (a tier has no limit)' : 'Uncapped';
  }

  function photoStrip(images: { id: string; url: string }[] | undefined) {
    if (!images || images.length === 0) return null;
    return (
      <div className="sm:col-span-2">
        <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">
          Photos ({images.length})
        </dt>
        <dd className="mt-1 flex flex-wrap gap-2">
          {images.map((img) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={img.id}
              src={img.url}
              alt=""
              className="h-20 w-28 rounded-md border border-slate-200 object-cover"
            />
          ))}
        </dd>
      </div>
    );
  }

  if (detail.type === 'arena') {
    return (
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {commonFields}
        <Field label="Venue" value={detail.venueName} />
        <Field label="Sport" value={detail.sport} />
        <Field label="Capacity" value={detail.capacity != null ? String(detail.capacity) : null} />
        <Field
          label="Slot duration"
          value={detail.slotDurationMin != null ? `${detail.slotDurationMin} min` : null}
        />
        <Field
          label="Tags"
          value={detail.tags && detail.tags.length > 0 ? detail.tags.join(', ') : 'None'}
        />
      </dl>
    );
  }

  if (detail.type === 'event') {
    return (
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {commonFields}
        {(detail.seriesCount ?? 1) > 1 && (
          <Field
            label="Recurring"
            value={`${detail.seriesCount} dates — approving or rejecting applies to the whole series`}
          />
        )}
        {detail.venueId && <Field label="Venue" value={detail.venueName} />}
        <Field label="Starts" value={fmtDatetime(detail.startsAt)} />
        <Field label="Ends" value={fmtDatetime(detail.endsAt)} />
        <Field label="Price" value={priceValue(detail)} />
        <Field label="Capacity" value={capacityValue(detail)} />
        {!detail.venueId && <Field label="Address" value={fmtAddress(detail.addressJson)} />}
        {detail.tzName && <Field label="Timezone" value={detail.tzName} />}
        {detail.description && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Description</dt>
            <dd className="mt-0.5 whitespace-pre-wrap text-sm text-slate-800">{detail.description}</dd>
          </div>
        )}
        {subEventList(detail.tierGroups ?? [], detail.tiers ?? [])}
        {tierTable(detail.tiers ?? [], false, detail.tierGroups ?? [])}
        {addOnTable(detail.addOns)}
        {photoStrip(detail.images)}
      </dl>
    );
  }

  if (detail.type === 'membership') {
    const benefitEntries = detail.benefits ? Object.entries(detail.benefits) : [];
    return (
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {commonFields}
        <Field
          label="Scope"
          value={detail.venueId ? `Venue: ${detail.venueName ?? detail.venueId}` : 'Tenant-wide'}
        />
        <Field label="Price" value={priceValue(detail)} />
        <Field label="Capacity" value={capacityValue(detail)} />
        <Field
          label="Duration"
          value={planLength(detail)}
        />
        {detail.description && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Description</dt>
            <dd className="mt-0.5 whitespace-pre-wrap text-sm text-slate-800">{detail.description}</dd>
          </div>
        )}
        {tierTable(detail.tiers ?? [], true)}
        {addOnTable(detail.addOns)}
        {benefitEntries.length > 0 && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Benefits</dt>
            <dd className="mt-1">
              <ul className="space-y-1 text-sm text-slate-800">
                {benefitEntries.map(([k, v]) => (
                  <li key={k}>
                    <span className="font-medium capitalize">{k.replace(/_/g, ' ')}:</span>{' '}
                    {String(v)}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
    );
  }

  return null;
}

// ── Customer preview ───────────────────────────────────────────────────────────

/**
 * The listing as a customer will see it: the consumer site's own page for it,
 * framed in preview mode (apps/consumer/lib/preview.ts), which the API lets
 * read before approval. An arena previews through its venue's page — that is
 * where customers find it. A fresh link is minted each time this mounts; it
 * expires on its own.
 */
function CustomerPreview({ row }: { row: AdminListingRow }) {
  const mint = useCreateListingPreview();
  const { mutate } = mint;
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');

  useEffect(() => {
    mutate({ type: row.type, id: row.id });
  }, [mutate, row.type, row.id]);

  const preview = mint.data;

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          {row.type === 'arena'
            ? 'Shown on its venue\u2019s customer page, as it will appear once approved.'
            : 'The customer page, as it will appear once approved.'}{' '}
          Booking is turned off in the preview.
        </p>
        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Preview size"
            className="inline-flex rounded-md border border-slate-200 bg-white p-0.5"
          >
            {(['phone', 'desktop'] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDevice(d)}
                aria-pressed={device === d}
                className={[
                  'rounded px-2 py-0.5 text-xs font-medium capitalize transition-colors',
                  device === d ? 'bg-brand-600 text-slate-900 ring-1 ring-inset ring-[#17151D]' : 'text-slate-600 hover:text-slate-900',
                ].join(' ')}
              >
                {d}
              </button>
            ))}
          </div>
          {preview && (
            <a
              href={preview.url}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Open in new tab ↗
            </a>
          )}
        </div>
      </div>
      <div className="flex min-h-[420px] flex-1 justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-100">
        {mint.isPending && <p className="self-center text-sm text-slate-400">Preparing the preview…</p>}
        {mint.isError && (
          <p className="max-w-md self-center px-4 text-center text-sm text-red-600">
            Couldn&apos;t open the preview: {(mint.error as Error).message}
          </p>
        )}
        {preview && (
          <iframe
            key={preview.url}
            src={preview.url}
            title="Customer preview"
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
            className={[
              'h-full border-0 bg-white',
              device === 'phone' ? 'w-[390px] max-w-full border-x border-slate-200' : 'w-full',
            ].join(' ')}
          />
        )}
      </div>
    </div>
  );
}

// ── Detail panel ───────────────────────────────────────────────────────────────

interface DetailPanelProps {
  row: AdminListingRow;
  onClose: () => void;
  onApprove: (row: AdminListingRow) => void;
  onReject: (row: AdminListingRow) => void;
  busy: boolean;
}

/** What the review panel shows: the submitted fields, or the customer page. */
type DetailView = 'details' | 'preview';

function DetailPanel({ row, onClose, onApprove, onReject, busy }: DetailPanelProps) {
  const { data, isLoading, isError, error } = useAdminListingDetail(row.type, row.id);
  const [view, setView] = useState<DetailView>('details');

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/30"
        onClick={onClose}
        aria-hidden="true"
      />
      {/* Panel — wider for the preview, which frames a whole customer page. */}
      <div
        className={[
          'relative flex w-full flex-col bg-white shadow-xl transition-[max-width]',
          view === 'preview' ? 'max-w-3xl' : 'max-w-lg',
        ].join(' ')}
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
              {row.type}
            </p>
            <h2 className="mt-0.5 text-lg font-semibold text-slate-900">{row.name}</h2>
          </div>
          <div className="ml-4 flex items-center gap-3">
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
              {(
                [
                  { id: 'details', label: 'Details' },
                  { id: 'preview', label: 'Customer preview' },
                ] as { id: DetailView; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setView(t.id)}
                  aria-pressed={view === t.id}
                  className={[
                    'rounded px-2.5 py-1 text-xs font-medium transition-colors',
                    view === t.id ? 'bg-brand-600 text-slate-900 ring-1 ring-inset ring-[#17151D]' : 'text-slate-600 hover:text-slate-900',
                  ].join(' ')}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="Close"
            >
              <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
              </svg>
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {view === 'preview' ? (
            <CustomerPreview row={row} />
          ) : (
            <>
              {isLoading && (
                <p className="text-sm text-slate-400">Loading details…</p>
              )}
              {isError && (
                <p className="text-sm text-red-600">
                  Failed to load: {error instanceof Error ? error.message : 'unknown error'}
                </p>
              )}
              {data && <DetailContent detail={data} />}
            </>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-white px-4 py-2 text-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onReject(row)}
            disabled={busy}
            className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#FFB0A3] px-4 py-2 text-sm"
          >
            Reject
          </button>
          <button
            type="button"
            onClick={() => onApprove(row)}
            disabled={busy}
            className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#BCE3A0] px-4 py-2 text-sm"
          >
            Approve
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Change requests (live-event edits awaiting approval) ──────────────────────

function ChangeCompareRow({
  label,
  current,
  proposed,
}: {
  label: string;
  current: React.ReactNode;
  proposed: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <div>
        <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">{label} — current</dt>
        <dd className="mt-0.5 text-sm text-slate-500">{current || '—'}</dd>
      </div>
      <div>
        <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Proposed</dt>
        <dd className="mt-0.5 text-sm font-medium text-slate-900">{proposed || '—'}</dd>
      </div>
    </div>
  );
}

function ChangeDetailContent({ detail }: { detail: AdminChangeRequestDetail }) {
  const { patch, snapshot, event } = detail;

  // The event may have changed between request and review — flag it.
  const stale =
    (snapshot.name !== undefined && snapshot.name !== event.name) ||
    (snapshot.startsAt !== undefined && snapshot.startsAt !== event.startsAt) ||
    (snapshot.endsAt !== undefined && snapshot.endsAt !== event.endsAt) ||
    (snapshot.venueId !== undefined && snapshot.venueId !== event.venueId) ||
    (snapshot.tiers !== undefined &&
      JSON.stringify(snapshot.tiers.map((t) => ({ id: t.id, name: t.name, pricePaise: t.pricePaise, capacity: t.capacity ?? null, groupKey: t.groupKey ?? null, when: tierWhen(t) }))) !==
        JSON.stringify(event.tiers.map((t) => ({ id: t.id, name: t.name, pricePaise: t.pricePaise, capacity: t.capacity, groupKey: t.groupKey ?? null, when: tierWhen(t) }))));

  const locationChanged =
    patch.venueId !== undefined ||
    patch.addressJson !== undefined ||
    patch.tzName !== undefined ||
    patch.lat !== undefined ||
    patch.lng !== undefined ||
    patch.coordsPlaceId !== undefined;

  // Tier diff keyed by live tier id: proposed rows without an id are additions,
  // current tiers absent from the proposal are removals.
  const proposedById = new Map((patch.tiers ?? []).filter((t) => t.id).map((t) => [t.id!, t]));

  return (
    <dl className="flex flex-col gap-4">
      <Field label="Org / Tenant" value={detail.tenantName} />
      <Field label="Event" value={event.name} />
      <Field label="Submitted" value={fmtDate(detail.createdAt)} />
      {stale && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          The event has changed since this request was submitted — review the current values below
          carefully.
        </p>
      )}

      {patch.name !== undefined && (
        <ChangeCompareRow label="Name" current={event.name} proposed={patch.name} />
      )}
      {(patch.startsAt !== undefined || patch.endsAt !== undefined) && (
        <ChangeCompareRow
          label="When"
          current={`${fmtDatetime(event.startsAt)} → ${fmtDatetime(event.endsAt)}`}
          proposed={`${fmtDatetime(patch.startsAt ?? event.startsAt)} → ${fmtDatetime(patch.endsAt ?? event.endsAt)}`}
        />
      )}
      {locationChanged && (
        <ChangeCompareRow
          label="Location"
          current={
            event.venueId
              ? `Venue: ${event.venueName ?? event.venueId}`
              : `${fmtAddress(event.addressJson)}${event.tzName ? ` (${event.tzName})` : ''}${fmtPin(event.lat, event.lng)}`
          }
          proposed={
            patch.venueId
              ? `Venue: ${detail.proposedVenueName ?? patch.venueId}`
              : `${fmtAddress(patch.addressJson)}${patch.tzName ? ` (${patch.tzName})` : ''}${fmtPin(patch.lat, patch.lng, patch.coordsPlaceId)}`
          }
        />
      )}

      {patch.tiers !== undefined && (
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Ticket tiers</dt>
          <dd className="mt-1 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="py-1 pr-3 font-medium">Tier</th>
                  <th className="py-1 pr-3 font-medium">Price</th>
                  <th className="py-1 pr-3 font-medium">Capacity</th>
                  <th className="py-1 pr-3 font-medium">When</th>
                  <th className="py-1 font-medium">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {/* Current tiers: kept (possibly edited) or removed. */}
                {event.tiers.map((t) => {
                  const p = proposedById.get(t.id);
                  if (!p) {
                    return (
                      <tr key={t.id} className="text-rose-700">
                        <td className="py-1.5 pr-3 line-through">{t.name}</td>
                        <td className="py-1.5 pr-3 line-through">{formatPrice(t.pricePaise)}</td>
                        <td className="py-1.5 pr-3 line-through">{t.capacity ?? '∞'}</td>
                        <td className="py-1.5 pr-3 line-through">{tierWhen(t)}</td>
                        <td className="py-1.5">Removed {t.sold > 0 ? `— blocked, ${t.sold} sold` : ''}</td>
                      </tr>
                    );
                  }
                  // A tier sent without times keeps its current ones.
                  const proposedWhen = p.startsAt !== undefined ? tierWhen(p) : tierWhen(t);
                  const whenChanged = proposedWhen !== tierWhen(t);
                  const edited =
                    p.name !== t.name ||
                    p.pricePaise !== t.pricePaise ||
                    (p.capacity ?? null) !== t.capacity ||
                    whenChanged;
                  return (
                    <tr key={t.id}>
                      <td className="py-1.5 pr-3">
                        {p.name !== t.name ? (
                          <>
                            <span className="text-slate-400 line-through">{t.name}</span>{' '}
                            <span className="font-medium">{p.name}</span>
                          </>
                        ) : (
                          t.name
                        )}
                      </td>
                      <td className="py-1.5 pr-3">
                        {p.pricePaise !== t.pricePaise ? (
                          <>
                            <span className="text-slate-400 line-through">{formatPrice(t.pricePaise)}</span>{' '}
                            <span className="font-medium">{formatPrice(p.pricePaise)}</span>
                          </>
                        ) : (
                          formatPrice(t.pricePaise)
                        )}
                      </td>
                      <td className="py-1.5 pr-3">
                        {(p.capacity ?? null) !== t.capacity ? (
                          <>
                            <span className="text-slate-400 line-through">{t.capacity ?? '∞'}</span>{' '}
                            <span className="font-medium">{p.capacity ?? '∞'}</span>
                          </>
                        ) : (
                          t.capacity ?? '∞'
                        )}
                        <span className="ml-1 text-xs text-slate-400">({t.sold} sold)</span>
                      </td>
                      <td className="py-1.5 pr-3">
                        {whenChanged ? (
                          <>
                            <span className="text-slate-400 line-through">{tierWhen(t)}</span>{' '}
                            <span className="font-medium">{proposedWhen}</span>
                          </>
                        ) : (
                          tierWhen(t)
                        )}
                      </td>
                      <td className="py-1.5 text-slate-500">{edited ? 'Edited' : 'Unchanged'}</td>
                    </tr>
                  );
                })}
                {/* Additions: proposed rows without a live id. */}
                {(patch.tiers ?? [])
                  .filter((t) => !t.id)
                  .map((t, i) => (
                    <tr key={`new-${i}`} className="text-emerald-700">
                      <td className="py-1.5 pr-3 font-medium">{t.name}</td>
                      <td className="py-1.5 pr-3">{formatPrice(t.pricePaise)}</td>
                      <td className="py-1.5 pr-3">{t.capacity ?? '∞'}</td>
                      <td className="py-1.5 pr-3">{tierWhen(t)}</td>
                      <td className="py-1.5">Added</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </dd>
        </div>
      )}

      {patch.addOns !== undefined && (
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Add-ons</dt>
          <dd className="mt-1 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="py-1 pr-3 font-medium">Add-on</th>
                  <th className="py-1 pr-3 font-medium">Price</th>
                  <th className="py-1 pr-3 font-medium">Stock</th>
                  <th className="py-1 font-medium">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(event.addOns ?? []).map((a) => {
                  const p = (patch.addOns ?? []).find((x) => x.id === a.id);
                  if (!p) {
                    return (
                      <tr key={a.id} className="text-rose-700">
                        <td className="py-1.5 pr-3 line-through">{a.name}</td>
                        <td className="py-1.5 pr-3 line-through">{formatPrice(a.pricePaise)}</td>
                        <td className="py-1.5 pr-3 line-through">{a.stock ?? '∞'}</td>
                        <td className="py-1.5">Removed{a.sold > 0 ? ` (${a.sold} sold stay with their bookings)` : ''}</td>
                      </tr>
                    );
                  }
                  const edited =
                    p.name !== a.name || p.pricePaise !== a.pricePaise || (p.stock ?? null) !== a.stock || (p.maxPerOrder ?? null) !== a.maxPerOrder;
                  return (
                    <tr key={a.id}>
                      <td className="py-1.5 pr-3">{p.name !== a.name ? <><span className="text-slate-400 line-through">{a.name}</span> <span className="font-medium">{p.name}</span></> : a.name}</td>
                      <td className="py-1.5 pr-3">{p.pricePaise !== a.pricePaise ? <><span className="text-slate-400 line-through">{formatPrice(a.pricePaise)}</span> <span className="font-medium">{formatPrice(p.pricePaise)}</span></> : formatPrice(a.pricePaise)}</td>
                      <td className="py-1.5 pr-3">
                        {(p.stock ?? null) !== a.stock ? <><span className="text-slate-400 line-through">{a.stock ?? '∞'}</span> <span className="font-medium">{p.stock ?? '∞'}</span></> : (a.stock ?? '∞')}
                        <span className="ml-1 text-xs text-slate-400">({a.sold} sold)</span>
                      </td>
                      <td className="py-1.5 text-slate-500">{edited ? 'Edited' : 'Unchanged (or tiers changed)'}</td>
                    </tr>
                  );
                })}
                {(patch.addOns ?? [])
                  .filter((a) => !a.id)
                  .map((a, i) => (
                    <tr key={`new-${i}`} className="text-emerald-700">
                      <td className="py-1.5 pr-3 font-medium">{a.name}</td>
                      <td className="py-1.5 pr-3">{formatPrice(a.pricePaise)}</td>
                      <td className="py-1.5 pr-3">{a.stock ?? '∞'}</td>
                      <td className="py-1.5">Added</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </dd>
        </div>
      )}
    </dl>
  );
}

function ChangeDetailPanel({
  row,
  onClose,
  onApprove,
  onReject,
  busy,
}: {
  row: AdminChangeRequestRow;
  onClose: () => void;
  onApprove: (row: AdminChangeRequestRow) => void;
  onReject: (row: AdminChangeRequestRow) => void;
  busy: boolean;
}) {
  const { data, isLoading, isError, error } = useAdminChangeRequestDetail(row.id);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} aria-hidden="true" />
      <div className="relative flex w-full max-w-lg flex-col bg-white shadow-xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
              change request
            </p>
            <h2 className="mt-0.5 text-lg font-semibold text-slate-900">{row.eventName}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ml-4 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close"
          >
            <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
              <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {isLoading && <p className="text-sm text-slate-400">Loading details…</p>}
          {isError && (
            <p className="text-sm text-red-600">
              Failed to load: {error instanceof Error ? error.message : 'unknown error'}
            </p>
          )}
          {data && <ChangeDetailContent detail={data} />}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-white px-4 py-2 text-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onReject(row)}
            disabled={busy}
            className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#FFB0A3] px-4 py-2 text-sm"
          >
            Reject
          </button>
          <button
            type="button"
            onClick={() => onApprove(row)}
            disabled={busy}
            className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#BCE3A0] px-4 py-2 text-sm"
          >
            Approve &amp; apply
          </button>
        </div>
      </div>
    </div>
  );
}

function ChangesSection() {
  const { data, isLoading, isError, error } = useAdminChangeRequests();
  const approve = useApproveChangeRequest();
  const reject = useRejectChangeRequest();
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<AdminChangeRequestRow | null>(null);

  const rows = data?.rows ?? [];
  const busy = approve.isPending || reject.isPending;

  function handleActionError(err: unknown) {
    if (err instanceof ApiError) {
      if (err.code === 'change_request_not_pending') {
        setActionError('This change request is no longer pending review.');
        return;
      }
      // tier_has_bookings / tier_capacity_below_sold / event_not_published /
      // change_request_stale carry actionable messages — show them verbatim.
      setActionError(err.message);
      return;
    }
    setActionError(err instanceof Error ? err.message : 'unknown error');
  }

  function onApprove(row: AdminChangeRequestRow) {
    setActionError(null);
    approve.mutate(
      { id: row.id },
      { onError: handleActionError, onSuccess: () => setSelectedRow(null) },
    );
  }

  function onReject(row: AdminChangeRequestRow) {
    const reason = window.prompt(`Reason for rejecting the changes to "${row.eventName}" (optional):`);
    if (reason == null) return; // cancelled
    const trimmed = reason.trim();
    setActionError(null);
    reject.mutate(
      { id: row.id, reason: trimmed === '' ? undefined : trimmed },
      { onError: handleActionError, onSuccess: () => setSelectedRow(null) },
    );
  }

  return (
    <>
      {actionError && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {actionError}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border-2 border-[#17151D] bg-white shadow-[4px_4px_0_#17151D]">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="border-b-2 border-[#17151D] bg-[#FAF3E8] text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2 font-medium">Org</th>
              <th className="px-4 py-2 font-medium">Event</th>
              <th className="px-4 py-2 font-medium">Changes</th>
              <th className="px-4 py-2 font-medium">Submitted</th>
              <th className="px-4 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-400">
                  Loading…
                </td>
              </tr>
            )}
            {isError && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-sm text-red-600">
                  Failed to load: {error instanceof Error ? error.message : 'unknown error'}
                </td>
              </tr>
            )}
            {!isLoading && !isError && rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-400">
                  No change requests awaiting review.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="transition-colors hover:bg-slate-50">
                <td className="px-4 py-2.5 text-slate-700">{r.tenantName}</td>
                <td className="px-4 py-2.5 font-medium text-slate-900">
                  {r.eventName}
                  <span className="ml-2 text-xs font-normal text-slate-400">
                    {fmtDatetime(r.eventStartsAt)}
                  </span>
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {changeFieldChips(r.fields).map((f) => (
                      <span
                        key={f}
                        className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600"
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-500">{fmtDate(r.createdAt)}</td>
                <td className="px-4 py-2.5 text-right">
                  <div className="inline-flex gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedRow(r)}
                      className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-white px-3 py-1 text-xs"
                    >
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => onApprove(r)}
                      disabled={busy}
                      className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#BCE3A0] px-3 py-1 text-xs"
                    >
                      {approve.isPending ? 'Working…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onReject(r)}
                      disabled={busy}
                      className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#FFB0A3] px-3 py-1 text-xs"
                    >
                      {reject.isPending ? 'Working…' : 'Reject'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedRow && (
        <ChangeDetailPanel
          row={selectedRow}
          onClose={() => setSelectedRow(null)}
          onApprove={onApprove}
          onReject={onReject}
          busy={busy}
        />
      )}
    </>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default function ListingsPage() {
  const [type, setType] = useState<Tab>('venue');

  const { data, isLoading, isError, error } = useAdminListings(
    type === 'changes' ? null : type,
    'pending_review',
  );

  const approve = useApproveListing();
  const reject = useRejectListing();
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<AdminListingRow | null>(null);

  const rows: AdminListingRow[] = useMemo(() => data?.rows ?? [], [data]);

  const busy = approve.isPending || reject.isPending;
  const activeType = TYPES.find((t) => t.id === type)!;

  function handleActionError(err: unknown) {
    if (err instanceof ApiError) {
      if (err.status === 409 || err.code === 'listing_not_pending') {
        setActionError('This listing is no longer pending review.');
        return;
      }
      setActionError(err.message);
      return;
    }
    setActionError(err instanceof Error ? err.message : 'unknown error');
  }

  function onApprove(row: AdminListingRow) {
    setActionError(null);
    approve.mutate(
      { type: row.type, id: row.id },
      {
        onError: handleActionError,
        onSuccess: () => setSelectedRow(null),
      },
    );
  }

  function onReject(row: AdminListingRow) {
    // The partner's email lists these as "What to fix" bullets, one per ";".
    const reason = window.prompt(
      `What should the partner fix in "${row.name}"? Separate fixes with ";" — each becomes a bullet in their email. (Optional)`,
    );
    if (reason == null) return; // cancelled
    const trimmed = reason.trim();
    setActionError(null);
    reject.mutate(
      { type: row.type, id: row.id, reason: trimmed === '' ? undefined : trimmed },
      {
        onError: handleActionError,
        onSuccess: () => setSelectedRow(null),
      },
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17151D]">Review queue</h1>
          <p className="text-sm text-slate-500">
            Listings awaiting Circls review before they go live.
          </p>
        </div>
        <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 shadow-sm">
          {TYPES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setType(t.id)}
              className={[
                'rounded px-3 py-1.5 text-sm font-medium transition-colors',
                type === t.id
                  ? 'bg-brand-600 text-slate-900 ring-1 ring-inset ring-[#17151D]'
                  : 'text-slate-600 hover:text-slate-900',
              ].join(' ')}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {type === 'changes' && <ChangesSection />}

      {type !== 'changes' && actionError && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {actionError}
        </div>
      )}

      {type !== 'changes' && (
      <div className="overflow-x-auto rounded-lg border-2 border-[#17151D] bg-white shadow-[4px_4px_0_#17151D]">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="border-b-2 border-[#17151D] bg-[#FAF3E8] text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2 font-medium">Venue / Org</th>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Submitted</th>
              <th className="px-4 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-400">
                  Loading…
                </td>
              </tr>
            )}
            {isError && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-sm text-red-600">
                  Failed to load: {error instanceof Error ? error.message : 'unknown error'}
                </td>
              </tr>
            )}
            {!isLoading && !isError && rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-400">
                  No {activeType.lower} awaiting review.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={`${r.type}:${r.id}`} className="transition-colors hover:bg-slate-50">
                <td className="px-4 py-2.5 text-slate-700">{r.tenantName}</td>
                <td className="px-4 py-2.5 font-medium text-slate-900">
                  {r.name}
                  {(r.seriesCount ?? 1) > 1 && (
                    <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                      recurring · {r.seriesCount} dates
                    </span>
                  )}
                  {r.resubmitted && (
                    <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                      resubmitted
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-500">{fmtDate(r.createdAt)}</td>
                <td className="px-4 py-2.5 text-right">
                  <div className="inline-flex gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedRow(r)}
                      className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-white px-3 py-1 text-xs"
                    >
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => onApprove(r)}
                      disabled={busy}
                      className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#BCE3A0] px-3 py-1 text-xs"
                    >
                      {approve.isPending ? 'Working…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onReject(r)}
                      disabled={busy}
                      className="rounded-md border-2 border-[#17151D] font-bold whitespace-nowrap text-[#17151D] shadow-[2px_2px_0_#17151D] transition-transform hover:-translate-y-0.5 disabled:opacity-50 disabled:hover:translate-y-0 bg-[#FFB0A3] px-3 py-1 text-xs"
                    >
                      {reject.isPending ? 'Working…' : 'Reject'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}

      {type !== 'changes' && selectedRow && (
        <DetailPanel
          row={selectedRow}
          onClose={() => setSelectedRow(null)}
          onApprove={onApprove}
          onReject={onReject}
          busy={busy}
        />
      )}
    </div>
  );
}

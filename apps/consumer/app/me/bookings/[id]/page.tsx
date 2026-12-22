'use client';
import { use, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Header } from '@/components/Header';
import { BackBar } from '@/components/BackBar';
import { LinkedText } from '@/components/LinkedText';
import { useMyBooking } from '@/lib/api/consumer';
import { useAuth } from '@/lib/firebase/auth_context';
import { formatDate, formatDateTime, formatPaise, formatTierWindow, formatTime, planLength } from '@/lib/format';
import { PostBookingRedirectPanel } from '@/components/PostBookingRedirect';
import { InviteButton } from '@/components/InviteButton';
import { ShareBookingButton, ticketHolder } from '@/components/ShareBooking';
import { inviteForBooking } from '@/lib/booking_invite';
import { QrTicketCard } from '@/lib/QrTicketCard';
import { Card, StatusPill } from '@/lib/ui';

const ITEM_TYPE_LABELS: Record<string, string> = {
  slot: 'Court booking',
  event: 'Event',
  membership: 'Membership',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  razorpay_route: 'Paid online',
  external: 'Paid at venue',
  free: 'Free',
};

/** A label/value row in the details list. */
function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="text-text-secondary">{label}</span>
      <span className="text-right font-medium text-ink">{value}</span>
    </div>
  );
}

export default function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user, loading } = useAuth();
  const router = useRouter();
  const bookingQ = useMyBooking(id);

  useEffect(() => {
    if (!loading && !user) router.replace(`/login?redirect=/me/bookings/${id}`);
  }, [loading, user, router, id]);

  const b = bookingQ.data;
  const invite = b ? inviteForBooking(b) : null;
  // A booking a friend shared a ticket of with you: their price, payment and
  // contact aren't yours to see, and only they can share or cancel it.
  const guest = Boolean(b?.sharedBy);

  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <BackBar fallbackHref="/me/bookings" />

        {loading || !user ? (
          <p className="mt-6 text-sm text-text-secondary">Loading…</p>
        ) : bookingQ.isLoading ? (
          <p className="mt-6 text-sm text-text-secondary">Loading booking…</p>
        ) : bookingQ.isError ? (
          <p className="mt-6 text-sm font-semibold text-petal-red">
            {bookingQ.error instanceof Error ? bookingQ.error.message : 'Failed to load booking'}
          </p>
        ) : !b ? (
          <p className="mt-6 text-sm text-text-secondary">Booking not found.</p>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            {/* Header: title, type, status, total */}
            <Card>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h1 className="font-display text-3xl font-extrabold text-ink">
                    {b.event?.name ?? b.membership?.name ?? b.venueName}
                  </h1>
                  <p className="mt-0.5 text-sm text-text-secondary">
                    {ITEM_TYPE_LABELS[b.itemType] ?? b.itemType}
                  </p>
                  {guest && (
                    <p className="mt-1 text-sm font-semibold text-ink">Shared with you by {b.sharedBy}</p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-2">
                  <StatusPill status={b.status} />
                  {!guest && (
                    <span className="text-lg font-semibold text-ink">{formatPaise(b.totalPaise, b.currency)}</span>
                  )}
                </div>
              </div>
              {(invite || b.canShare) && (
                <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                  {invite && <InviteButton invite={invite} from="booking" />}
                  {b.canShare && <ShareBookingButton booking={b} />}
                </div>
              )}
            </Card>

            {/* Court (slot) booking: list each booked slot */}
            {b.itemType === 'slot' && b.slots.length > 0 && (
              <Card title="Your slots">
                <div className="flex flex-col divide-y divide-ink/15">
                  {b.slots.map((s) => (
                    <div key={s.id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                      <div>
                        <p className="text-sm font-medium text-ink">{s.arenaName}</p>
                        <p className="mt-0.5 text-sm text-text-secondary">
                          {formatDate(s.startAt)} · {formatTime(s.startAt)} – {formatTime(s.endAt)}
                        </p>
                      </div>
                      {!guest && (
                        <span className="text-sm font-medium text-ink">{formatPaise(s.pricePaise, b.currency)}</span>
                      )}
                    </div>
                  ))}
                </div>
                {b.venueId && (
                  <Link href={`/venues/${b.venueId}`} className="mt-4 inline-block text-sm font-semibold text-coral-deep underline">
                    View {b.venueName}
                  </Link>
                )}
              </Card>
            )}

            {/* Event booking */}
            {b.itemType === 'event' && b.event && (
              <Card title="Event details">
                <p className="text-sm font-medium text-ink">{b.event.name}</p>
                <p className="mt-0.5 text-sm text-text-secondary">
                  {formatDateTime(b.event.startsAt)} – {formatTime(b.event.endsAt)}
                </p>
                {/* What was booked, with each sub-event and its own time. */}
                {(b.event.tickets ?? []).length > 0 && (
                  <ul className="mt-3 flex flex-col gap-1.5">
                    {b.event.tickets!.map((t, i) => (
                      <li key={i} className="text-sm">
                        <span className="font-semibold text-ink">
                          {t.groupName ? `${t.groupName} · ` : ''}
                          {t.tierName} ×{t.quantity}
                        </span>
                        {t.startsAt && t.endsAt && (
                          <span className="block text-xs text-text-secondary">{formatTierWindow(t.startsAt, t.endsAt)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {b.event.description && (
                  <LinkedText text={b.event.description} className="mt-3 text-sm text-text-secondary" />
                )}
                {/* The organiser's next step (form, group chat, waiver). Never
                    auto-navigates here — people reopen this page long after
                    booking and shouldn't be thrown off it. */}
                {b.event.postBookingRedirect && (
                  <div className="mt-4">
                    <PostBookingRedirectPanel redirect={b.event.postBookingRedirect} />
                  </div>
                )}
                {(b.event.answers ?? []).length > 0 && (
                  <div className="mt-3 flex flex-col divide-y divide-ink/15">
                    {b.event.answers.map((a) => (
                      <DetailRow key={a.label} label={a.label} value={a.answer} />
                    ))}
                  </div>
                )}
                <Link href={`/events/${b.event.id}`} className="mt-4 inline-block text-sm font-semibold text-coral-deep underline">
                  View event
                </Link>
              </Card>
            )}

            {/* Extras bought with the tickets or passes */}
            {(b.addOns ?? []).length > 0 && (
              <Card title="Add-ons">
                <ul className="flex flex-col gap-1.5">
                  {b.addOns!.map((a, i) => (
                    <li key={i} className="flex justify-between gap-3 text-sm">
                      <span className="font-semibold text-ink">
                        {a.name} ×{a.quantity}
                      </span>
                      <span className="text-text-secondary">{formatPaise(a.unitPricePaise * a.quantity, b.currency)}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {/* Membership purchase */}
            {b.itemType === 'membership' && b.membership && (
              <Card title="Membership">
                <p className="text-sm font-medium text-ink">{b.membership.name}</p>
                <p className="mt-0.5 text-sm text-text-secondary">
                  {(b.membership.passes ?? 1) > 1
                    ? `${b.membership.passes} passes${b.qrTickets.length > 0 ? ', each with its own QR below' : ''}`
                    : `Valid for ${planLength(b.membership)}`}
                  {(b.membership.passes ?? 1) === 1 && b.membership.durationHours && b.membership.endsAt
                    ? `, until ${formatDateTime(b.membership.endsAt)}`
                    : ''}
                </p>
                {b.membership.description && (
                  <LinkedText text={b.membership.description} className="mt-3 text-sm text-text-secondary" />
                )}
              </Card>
            )}

            {/* Entry tickets (only once the booking is confirmed) */}
            {b.status !== 'pending' && b.qrTickets.length > 0 && (
              <Card
                title={guest && b.qrTickets.length === 1 ? 'Your ticket' : 'Your tickets'}
                subtitle={guest ? 'Show it at the venue to check in' : 'Show these at the venue to check in'}
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  {b.qrTickets.map((t) => (
                    <div key={t.id} className="flex flex-col gap-2">
                      <QrTicketCard ticket={t} />
                      {/* Your own booking: who has each ticket you shared. */}
                      {t.share && <p className="text-center text-xs font-semibold text-ink">{ticketHolder(t)}</p>}
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {/* Booking metadata */}
            <Card title="Booking details">
              <div className="flex flex-col divide-y divide-ink/15">
                {guest ? (
                  <DetailRow label="Shared by" value={b.sharedBy} />
                ) : (
                  <>
                    <DetailRow label="Booked on" value={formatDateTime(b.createdAt)} />
                    <DetailRow label="Payment" value={PAYMENT_METHOD_LABELS[b.paymentMethod] ?? b.paymentMethod} />
                    {b.customerName && <DetailRow label="Name" value={b.customerName} />}
                    {b.customerContact && <DetailRow label="Contact" value={b.customerContact} />}
                    {b.note && <DetailRow label="Note" value={b.note} />}
                  </>
                )}
                <DetailRow label="Reference" value={<span className="font-mono text-xs">{b.id}</span>} />
              </div>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
}

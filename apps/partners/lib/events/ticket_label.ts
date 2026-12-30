import type { EventBookingTicketLine, MembershipTierGroup } from '@/lib/api/types';

/** How one ticket line reads: "Singles ×2", or with its sub-event. */
export type TicketLabeler = (t: EventBookingTicketLine) => string;

export const plainTicket: TicketLabeler = (t) => `${t.tierName} ×${t.quantity}`;

/**
 * "Sub-event A · Singles ×2": a ticket line with the sub-event it is under,
 * so two sub-events' "Adult" tiers can be told apart. Its time is on the
 * event page, not repeated on every registration.
 */
export function ticketLabeler(groups: readonly MembershipTierGroup[]): TicketLabeler {
  const names = new Map(groups.map((g) => [g.key, g.name]));
  return (t) => {
    const sub = t.groupKey ? names.get(t.groupKey) : null;
    return `${sub ? `${sub} · ` : ''}${t.tierName} ×${t.quantity}`;
  };
}

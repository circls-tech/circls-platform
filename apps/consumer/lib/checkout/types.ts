import type { CurrencyCode } from '@/lib/format';
import type { PublicEventQuestion } from '@/lib/api/types';
import type { BookingInvite } from '@/lib/booking_invite';

export type CheckoutLine = { tierId: string; tierName: string; quantity: number; unitPricePaise: number };

/** An add-on in the cart (shoe rental…), with what the summary shows. */
export type CheckoutAddOn = { addOnId: string; name: string; quantity: number; unitPricePaise: number };

/**
 * A slot held in a venue's cart, carrying the display info the cart summary
 * needs. Lives here rather than on the venue page so it can be persisted across
 * a sign-in redirect (see ./pending).
 */
export interface CartSlot {
  id: string;
  arenaId: string;
  arenaName: string;
  startAt: string;
  endAt: string;
  pricePaise: number;
}

/** Fields shared by every checkout item. `currency` only affects how the
 *  price breakdown is DISPLAYED (defaults to INR); the payment order itself
 *  comes from the API. */
interface CheckoutItemBase {
  title: string;
  currency?: CurrencyCode;
  /** What "Invite friends" sends from the success screen; without it there
   *  is no invite there. */
  invite?: BookingInvite;
}

export type CheckoutItem =
  | (CheckoutItemBase & { kind: 'slot'; slotIds: string[] })
  | (CheckoutItemBase & {
      kind: 'event';
      eventId: string;
      lines: CheckoutLine[];
      /** The event's registration questions — when present, the modal collects
       *  answers before payment. */
      questions?: PublicEventQuestion[];
      /** The code the viewer unlocked an invite-only event with. */
      accessCode?: string;
      /** Extras bought with the tickets. */
      addOns?: CheckoutAddOn[];
    })
  | (CheckoutItemBase & {
      kind: 'membership';
      membershipId: string;
      membershipTierId?: string;
      /** Several passes in one purchase: the tiers and how many of each. */
      lines?: { membershipTierId: string; quantity: number }[];
      /** Extras bought with the passes. */
      addOns?: CheckoutAddOn[];
    });

export interface CheckoutPrefill {
  name?: string;
  contact?: string;
  /** A coupon code to arrive with already applied (e.g. tapped on the event
   *  page's offers strip). Invalid codes surface the usual coupon error. */
  couponCode?: string;
}

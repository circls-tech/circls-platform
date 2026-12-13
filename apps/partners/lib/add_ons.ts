/**
 * Add-ons in the portal's forms: extras sold with an event's tickets or a
 * membership's passes (shoe rental, racquet hire). Pure helpers; the fields
 * live in components/AddOnsEditor.tsx.
 *
 * An add-on can be limited to some tiers. Tier ids change every time a draft
 * listing is saved, so while editing a tier is named by its draft's `key`, and
 * the payload sends positions in the tier list being saved (`tierIndexes`).
 */
import type { AddOn } from '@/lib/api/types';

export interface AddOnDraft {
  /** The saved add-on's id, so an edit keeps its sales; absent = new. */
  id?: string;
  name: string;
  description: string;
  /** Major units, as typed. */
  priceRupees: string;
  /** How many in all; blank = unlimited. */
  stock: string;
  /** How many one purchase may hold; blank = no cap. */
  maxPerOrder: string;
  /** The tiers (by draft key) it comes with; null = every tier. */
  tierKeys: string[] | null;
}

/** The add-on fields the API takes (lib/add_ons.ts there). */
export interface AddOnInput {
  id?: string;
  name: string;
  description: string | null;
  pricePaise: number;
  stock: number | null;
  maxPerOrder: number | null;
  tierIndexes: number[] | null;
}

let next = 0;
/** A fresh key for a tier draft, for add-ons to point at. */
export function newTierKey(): string {
  next += 1;
  return `t-${Date.now().toString(36)}-${next}`;
}

/** A tier draft's key; drafts autosaved before keys existed use their position. */
export function tierKeyOf(t: { key?: string | undefined }, index: number): string {
  return t.key ?? `i${index}`;
}

export function emptyAddOn(): AddOnDraft {
  return { name: '', description: '', priceRupees: '0', stock: '', maxPerOrder: '', tierKeys: null };
}

/** A saved add-on as a draft; `keyOfTierId` maps its tier ids to the tier drafts' keys. */
export function addOnDraftFromApi(a: AddOn, keyOfTierId: (id: string) => string | undefined): AddOnDraft {
  const keys = a.tierIds?.flatMap((id) => {
    const k = keyOfTierId(id);
    return k ? [k] : [];
  });
  return {
    id: a.id,
    name: a.name,
    description: a.description ?? '',
    priceRupees: String(a.pricePaise / 100),
    stock: a.stock == null ? '' : String(a.stock),
    maxPerOrder: a.maxPerOrder == null ? '' : String(a.maxPerOrder),
    tierKeys: keys && keys.length > 0 ? keys : null,
  };
}

/**
 * The add-ons as the API takes them. `sentTierKeys` is the key of each tier
 * in the list being saved alongside, in order. An add-on whose chosen tiers
 * were all removed is offered with every tier, as the API does.
 */
export function addOnsToPayload(drafts: readonly AddOnDraft[], sentTierKeys: readonly string[]): AddOnInput[] {
  return drafts
    .filter((a) => a.name.trim())
    .map((a) => {
      const indexes = a.tierKeys?.flatMap((k) => {
        const i = sentTierKeys.indexOf(k);
        return i >= 0 ? [i] : [];
      });
      return {
        ...(a.id ? { id: a.id } : {}),
        name: a.name.trim(),
        description: a.description.trim() || null,
        pricePaise: Math.round(parseFloat(a.priceRupees || '0') * 100),
        stock: a.stock.trim() ? parseInt(a.stock, 10) : null,
        maxPerOrder: a.maxPerOrder.trim() ? parseInt(a.maxPerOrder, 10) : null,
        tierIndexes: indexes && indexes.length > 0 ? indexes : null,
      };
    });
}

/** Why the add-ons can't be saved yet, or null. */
export function addOnsError(drafts: readonly AddOnDraft[]): string | null {
  for (const a of drafts) {
    const touched = parseFloat(a.priceRupees || '0') > 0 || a.description.trim() || a.stock.trim() || a.maxPerOrder.trim();
    if (!a.name.trim() && touched) return 'Give every add-on a name, or remove the empty ones.';
    if (a.tierKeys && a.tierKeys.length === 0) return `${a.name.trim() || 'An add-on'}: pick at least one tier, or offer it with every tier.`;
  }
  return null;
}

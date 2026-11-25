import { resolveHqAddress } from '../../magazin/domain/hq-address.resolver';
import {
  IdLike,
  LocationRef,
  RawLocation,
  ResolvedLocation,
  TeamScope,
} from './team-scope.types';

/**
 * Location helpers — PURE (TEAM-ACCOUNTS-PLAN § 3.1).
 *
 * No model, service or repository import: `test:team` drives every function here under bare
 * ts-node. (`hq-address.resolver` imports only a type from the magazin model, which TypeScript
 * erases.)
 *
 * The pipeline is always the same three steps:
 *
 *   1. `productLocation` / `orderItemLocation` — what the document NAMES (a {@link RawLocation}).
 *   2. `resolveLocation` — apply the primary-depot fallback, giving a {@link ResolvedLocation}.
 *   3. `locationMatches` — does a member's {@link TeamScope} cover it?
 *
 * Step 2 exists because of one trap: **`agency_address_id: null` means the agency's PRIMARY
 * depot**, and a depot id the agency has since deleted falls back to the primary too. That rule
 * lives in `resolveHqAddress` and nowhere else; a scope check that compared raw ids would hide
 * every legacy product from the clerk of the primary depot.
 */

const idOf = (value: IdLike | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
};

/**
 * The depot id used when an agency has NO depot on file at all, so nothing can be resolved.
 * It equals no real id, so only an all-locations scope covers it — never the unlocated bucket,
 * which would put warehoused goods in front of an "online & services" clerk.
 */
export const UNRESOLVED_DEPOT_ID = 'unresolved';

/** The slice of a product these helpers read (`catalog/models/product.model.ts`). */
export interface ProductLocationSource {
  type?: string | null;
  delivery?: {
    agency_id?: IdLike | null;
    pickup_location?: {
      source?: string | null;
      vendor_address_id?: IdLike | null;
      agency_address_id?: IdLike | null;
    } | null;
  } | null;
}

/**
 * What a product names as its location.
 *
 * @param fallbackAgencyId the vendor's `default_delivery_agency_id` — a product whose own
 *        `delivery.agency_id` is null is delivered (and stored) by that agency.
 */
export function productLocation(
  product: ProductLocationSource | null | undefined,
  fallbackAgencyId?: IdLike | null,
): RawLocation {
  if (!product) return null;
  // Digital products and services have no pickup address: the "online & services" bucket (Q-2).
  if (product.type && product.type !== 'physical') return null;

  const pickup = product.delivery?.pickup_location;
  if (!pickup) return null;

  if (pickup.source === 'vendor_address') {
    const addressId = idOf(pickup.vendor_address_id);
    return addressId ? { kind: 'vendor_address', id: addressId } : null;
  }

  if (pickup.source === 'agency_storage') {
    const agencyId = idOf(product.delivery?.agency_id) ?? idOf(fallbackAgencyId);
    if (!agencyId) return null;
    return { kind: 'agency_depot', id: idOf(pickup.agency_address_id), agency_id: agencyId };
  }

  return null;
}

/** The slice of an order item these helpers read (`orders/order.model.ts`, `items[].delivery`). */
export interface OrderItemLocationSource {
  delivery?: {
    agency_id?: IdLike | null;
    pickup_location?: {
      source?: string | null;
      vendor_address_id?: IdLike | null;
      agency_address_id?: IdLike | null;
    } | null;
  } | null;
}

/**
 * What an order item names as its location — the SAME rule as {@link productLocation}, applied
 * to the snapshot taken at checkout. History never moves: an item ordered from address A stays
 * at A after the product is moved to B.
 *
 * An item with no `delivery` block (digital, service) is unlocated.
 */
export function orderItemLocation(item: OrderItemLocationSource | null | undefined): RawLocation {
  const pickup = item?.delivery?.pickup_location;
  if (!pickup) return null;

  if (pickup.source === 'vendor_address') {
    const addressId = idOf(pickup.vendor_address_id);
    return addressId ? { kind: 'vendor_address', id: addressId } : null;
  }

  if (pickup.source === 'agency_storage') {
    const agencyId = idOf(item?.delivery?.agency_id);
    if (!agencyId) return null;
    return { kind: 'agency_depot', id: idOf(pickup.agency_address_id), agency_id: agencyId };
  }

  return null;
}

/**
 * Turns (agency, depot id or null) into the id of the depot that is ACTUALLY meant — the
 * primary for null or for an id the agency no longer has. Returns null when the agency has no
 * depot on file.
 */
export type DepotResolver = (agencyId: string, depotId: string | null) => string | null;

/** A {@link DepotResolver} over the batch shape `MagazinRepository.findHqAddressListsByAgencyIds` returns. */
export function makeDepotResolver(
  depotsByAgency: Map<string, Array<{ _id?: IdLike | null }>>,
): DepotResolver {
  return (agencyId, depotId) => {
    const depots = depotsByAgency.get(agencyId);
    // `resolveHqAddress` is typed for the magazin sub-document; only `_id` is read.
    const resolved = resolveHqAddress(depots as never, depotId);
    return idOf((resolved as { _id?: IdLike | null } | null)?._id);
  };
}

/** Step 2: apply the primary-depot fallback. `null` stays `null` (unlocated). */
export function resolveLocation(raw: RawLocation, resolveDepot: DepotResolver): ResolvedLocation {
  if (raw === null) return null;
  if (raw.kind === 'vendor_address') return { kind: 'vendor_address', id: String(raw.id) };

  const agencyId = String(raw.agency_id);
  const depotId = resolveDepot(agencyId, idOf(raw.id));
  return { kind: 'agency_depot', id: depotId ?? UNRESOLVED_DEPOT_ID, agency_id: agencyId };
}

export const UNLOCATED_LOCATION_KEY = 'unlocated';

/**
 * A stable string for one resolved location: `va:<addressId>`, `ad:<agencyId>:<depotId>`, or
 * `unlocated`. Used to compare locations, to group order items into parts, and as the
 * per-location analytics key.
 */
export function locationKey(location: ResolvedLocation): string {
  if (location === null) return UNLOCATED_LOCATION_KEY;
  return location.kind === 'vendor_address'
    ? `va:${String(location.id)}`
    : `ad:${String(location.agency_id)}:${String(location.id)}`;
}

/** Step 3: does this scope cover this (resolved) location? */
export function locationMatches(scope: TeamScope, location: ResolvedLocation): boolean {
  if (scope.all) return true;
  if (location === null) return scope.include_unlocated === true;
  const wanted = locationKey(location);
  return scope.locations.some((entry) => locationKey(entry) === wanted);
}

/** True when the scope covers EVERY one of these locations (cancel, cannot-fulfil alerts). */
export function scopeCoversAll(scope: TeamScope, locations: ResolvedLocation[]): boolean {
  return locations.every((location) => locationMatches(scope, location));
}

/** True when the scope covers AT LEAST ONE of these locations (seeing a mixed order). */
export function scopeCoversAny(scope: TeamScope, locations: ResolvedLocation[]): boolean {
  return locations.some((location) => locationMatches(scope, location));
}

/** De-duplicated copy of a location list, first occurrence kept. */
export function uniqueLocations<T extends LocationRef>(locations: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const location of locations) {
    const key = locationKey(location);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(location);
  }
  return out;
}

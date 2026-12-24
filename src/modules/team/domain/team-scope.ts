import { Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { TeamContext } from './team-context.types';
import {
  DepotResolver,
  UNRESOLVED_DEPOT_ID,
  locationKey,
  locationMatches,
  orderItemLocation,
  productLocation,
  resolveLocation,
  scopeCoversAll,
  scopeCoversAny,
  OrderItemLocationSource,
  ProductLocationSource,
} from './team-location';
import { IdLike, LocationRef, ResolvedLocation, TeamScope } from './team-scope.types';

/**
 * Location scope — what a location-limited team member may see and act on
 * (TEAM-ACCOUNTS-PLAN WP-6, owner decisions D-1, Q-1b, Q-2, Q-3).
 *
 * PURE. No model, repository or service import: `test:team-scope` drives every function here
 * under bare ts-node. (`mongoose` is imported for `Types.ObjectId` only — it opens no
 * connection — and `core/errors` is the error factory, which imports nothing but the code
 * registry.) The one impure companion is `team/services/team-scope-context.service.ts`, which
 * loads the facts these functions take as arguments.
 *
 * ── Three rules every function here keeps ───────────────────────────────────────
 *   1. The OWNER, and a member ticked "all locations", are never filtered: every builder answers
 *      `{}` and every predicate answers `true` for them, so owner flows are byte-identical.
 *   2. A miss is the resource's EXISTING 404, never a 403 — whether a product or order the
 *      member cannot reach exists is not information they are owed.
 *   3. ⚠ `agency_address_id: null` means the agency's PRIMARY depot, and a depot id the agency
 *      has since deleted falls back to the primary too (`resolveHqAddress`). A filter for a
 *      depot that IS the primary therefore matches "any id that is not one of the agency's
 *      OTHER depots" (`$nin`) — which covers null, the primary's own id and every dangling id
 *      in one clause.
 */

// ─── Facts the builders need (loaded by the impure service) ───────────────────

/**
 * Each agency's depot ids, IN ORDER — index 0 is the primary. The shape of
 * `MagazinRepository.findHqAddressListsByAgencyIds` reduced to ids.
 */
export type DepotIdsByAgency = Map<string, string[]>;

/** What a vendor business's product / order filters depend on besides the scope itself. */
export interface VendorScopeFacts {
  /** `vendor.default_delivery_agency_id` — a product with no agency of its own uses it. */
  defaultAgencyId: string | null;
  /** The depots of every agency named in the scope (and of any product being checked). */
  depotIdsByAgency: DepotIdsByAgency;
}

/** A {@link DepotResolver} over {@link DepotIdsByAgency} — the same fallback as `resolveHqAddress`. */
export function depotResolverFromIds(depotIdsByAgency: DepotIdsByAgency): DepotResolver {
  return (agencyId, depotId) => {
    const depots = depotIdsByAgency.get(String(agencyId)) ?? [];
    if (depots.length === 0) return null;
    if (depotId && depots.includes(String(depotId))) return String(depotId);
    return depots[0];
  };
}

/** True for the owner, for a member ticked "all locations", and for a missing context. */
export function isAllLocations(team: TeamContext | null | undefined): boolean {
  return !team || team.isOwner || team.scope.all === true;
}

const oid = (value: IdLike): Types.ObjectId => new Types.ObjectId(String(value));

/** A filter that matches nothing — a limited member with no location at all. */
export const MATCH_NOTHING: Readonly<Record<string, unknown>> = Object.freeze({ _id: { $in: [] } });

/**
 * The `agency_address_id` condition for one depot of one agency.
 * Primary depot → `$nin` the agency's other depots (null, itself, dangling); any other → the id.
 */
function depotIdCondition(agencyId: string, depotId: string, depotIdsByAgency: DepotIdsByAgency): unknown {
  const depots = depotIdsByAgency.get(agencyId) ?? [];
  if (depots.length > 0 && depots[0] === depotId) {
    return { $nin: depots.slice(1).map(oid) };
  }
  return oid(depotId);
}

const depotsOf = (scope: TeamScope): Array<{ id: string; agencyId: string }> =>
  scope.locations
    .filter((l) => l.kind === 'agency_depot')
    .map((l) => ({ id: String(l.id), agencyId: String((l as { agency_id: IdLike }).agency_id) }));

const addressesOf = (scope: TeamScope): string[] =>
  scope.locations.filter((l) => l.kind === 'vendor_address').map((l) => String(l.id));

// ─── Products ─────────────────────────────────────────────────────────────────

/**
 * A Mongo filter fragment over `products`, to be AND-ed with the vendor's own scoping
 * (`vendorId`, `deletedAt`). Owner / all locations → `{}`.
 *
 * - a vendor address  → physical, `vendor_address`, that address id;
 * - an agency depot   → physical, `agency_storage`, that agency (or `null` when the agency is
 *   the vendor's default — the product then uses it), the depot id (primary: see rule 3);
 * - "online & services" → everything {@link productLocation} calls unlocated: not physical, no
 *   pickup location, a vendor address with no id, or warehoused with no agency at all.
 */
export function productFilter(team: TeamContext | null | undefined, facts: VendorScopeFacts): Record<string, unknown> {
  if (isAllLocations(team)) return {};
  const scope = team!.scope;
  const clauses: Array<Record<string, unknown>> = [];

  for (const addressId of addressesOf(scope)) {
    clauses.push({
      type: 'physical',
      'delivery.pickup_location.source': 'vendor_address',
      'delivery.pickup_location.vendor_address_id': oid(addressId),
    });
  }

  for (const depot of depotsOf(scope)) {
    const agency = oid(depot.agencyId);
    clauses.push({
      type: 'physical',
      'delivery.pickup_location.source': 'agency_storage',
      'delivery.agency_id': facts.defaultAgencyId === depot.agencyId ? { $in: [agency, null] } : agency,
      'delivery.pickup_location.agency_address_id': depotIdCondition(depot.agencyId, depot.id, facts.depotIdsByAgency),
    });
  }

  if (scope.include_unlocated) {
    clauses.push(
      { type: { $ne: 'physical' } },
      { 'delivery.pickup_location': null },
      { 'delivery.pickup_location.source': 'vendor_address', 'delivery.pickup_location.vendor_address_id': null },
    );
    if (!facts.defaultAgencyId) {
      clauses.push({ 'delivery.pickup_location.source': 'agency_storage', 'delivery.agency_id': null });
    }
  }

  return clauses.length > 0 ? { $or: clauses } : { ...MATCH_NOTHING };
}

/** Where a product IS, after the primary-depot fallback. */
export function resolvedProductLocation(
  product: ProductLocationSource | null | undefined,
  facts: VendorScopeFacts,
): ResolvedLocation {
  return resolveLocation(productLocation(product, facts.defaultAgencyId), depotResolverFromIds(facts.depotIdsByAgency));
}

export function productInScope(
  product: ProductLocationSource | null | undefined,
  team: TeamContext | null | undefined,
  facts: VendorScopeFacts,
): boolean {
  if (isAllLocations(team)) return true;
  return locationMatches(team!.scope, resolvedProductLocation(product, facts));
}

/** Throws the product's existing 404 when the product is outside the member's locations. */
export function assertProductInScope(
  product: ProductLocationSource | null | undefined,
  team: TeamContext | null | undefined,
  facts: VendorScopeFacts,
): void {
  if (!productInScope(product, team, facts)) {
    throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);
  }
}

/**
 * A location-limited editor may only point a product at a place inside their scope
 * (`422 TEAM_LOCATION_UNKNOWN`). Owner / all locations → always allowed.
 */
export function assertPickupTargetInScope(
  team: TeamContext | null | undefined,
  target: ResolvedLocation,
): void {
  if (isAllLocations(team)) return;
  if (!locationMatches(team!.scope, target)) {
    throw createAppError(
      ERROR_CODES.TEAM_LOCATION_UNKNOWN,
      422,
      'You can only set a pickup location among the locations you work at',
    );
  }
}

/** The delivery fields a new draft starts with (the camelCase patch `mergeDeliveryConfig` takes). */
export interface DraftPickupDefault {
  /** Set for a depot only — the depot's agency becomes the product's own agency. */
  agencyId?: string;
  pickupLocation: { source: 'vendor_address' | 'agency_storage'; vendorAddressId: string | null; agencyAddressId: string | null };
  /** `first_location`, or `vendor_address_fallback` when the first location was an unusable depot. */
  reason: 'first_location' | 'vendor_address_fallback';
}

/**
 * Owner decision O-9 (2026-11-28): a PHYSICAL product created by a location-limited member
 * starts at THEIR location, so they keep seeing their own draft (otherwise it has no pickup,
 * i.e. it sits in "online & services", which they may not hold).
 *
 *   - first scope location is a business address → `vendor_address` + that id;
 *   - first is an agency depot → `agency_storage` + that depot, and the depot's agency as the
 *     product's own agency — IF `depotUsable(agency, depot)` (the agency stores goods and still
 *     has the depot); otherwise the first BUSINESS ADDRESS in the scope;
 *   - nothing usable (only "online & services", or only unusable depots) → `null`: today's
 *     behaviour, no pickup.
 *
 * `null` too for the owner, "all locations" and every non-physical product. Pure.
 */
export function draftPickupForScope(
  team: TeamContext | null | undefined,
  productType: string,
  depotUsable: (agencyId: string, depotId: string) => boolean,
): DraftPickupDefault | null {
  if (isAllLocations(team) || productType !== 'physical') return null;
  const locations = team!.scope.locations;
  if (locations.length === 0) return null;
  const addressPickup = (addressId: string, reason: DraftPickupDefault['reason']): DraftPickupDefault => ({
    pickupLocation: { source: 'vendor_address', vendorAddressId: addressId, agencyAddressId: null },
    reason,
  });

  const first = locations[0];
  if (first.kind === 'vendor_address') return addressPickup(String(first.id), 'first_location');

  const agencyId = String((first as { agency_id: IdLike }).agency_id);
  if (depotUsable(agencyId, String(first.id))) {
    return {
      agencyId,
      pickupLocation: { source: 'agency_storage', vendorAddressId: null, agencyAddressId: String(first.id) },
      reason: 'first_location',
    };
  }
  const address = locations.find((l) => l.kind === 'vendor_address');
  return address ? addressPickup(String(address.id), 'vendor_address_fallback') : null;
}

// ─── Order parts ──────────────────────────────────────────────────────────────

export const ORDER_PART_STATUSES = ['pending', 'confirmed', 'cannot_fulfil'] as const;
export type OrderPartStatus = (typeof ORDER_PART_STATUSES)[number];

/** A part's location as STORED on the order (the resolved depot id; `id: null` = unresolvable). */
export interface StoredPartLocation {
  kind: 'vendor_address' | 'agency_depot';
  id: IdLike | null;
  agency_id?: IdLike | null;
}

/** One `order.location_parts[]` entry as read from the database. */
export interface StoredOrderPart {
  _id?: IdLike;
  location: StoredPartLocation | null;
  item_ids: IdLike[];
  status: OrderPartStatus;
  decided_by_user_id?: IdLike | null;
  decided_at?: Date | null;
  reason?: string | null;
}

/** What a new part looks like at checkout (`_id` minted by Mongoose). */
export interface NewOrderPart {
  location: { kind: 'vendor_address' | 'agency_depot'; id: Types.ObjectId | null; agency_id: Types.ObjectId | null } | null;
  item_ids: Types.ObjectId[];
  status: 'pending';
  decided_by_user_id: null;
  decided_at: null;
  reason: null;
}

/**
 * A part as every reader sees it. An order created before parts existed has NO stored parts
 * and gets ONE implicit part covering every item, located at the UNION of the items'
 * locations (`implicit: true`, `id: null`) — so old orders keep working for owners and stay
 * visible to staff by item location. No backfill (pre-production rule).
 */
export interface EffectivePart {
  id: string | null;
  implicit: boolean;
  /** One entry for a stored part; the union for an implicit one. `null` = unlocated. */
  locations: ResolvedLocation[];
  itemIds: string[];
  status: OrderPartStatus;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  reason: string | null;
}

/** The slice of an order the part helpers read. */
export interface OrderPartsSource {
  _id?: IdLike;
  fulfillment_status?: string;
  items: Array<OrderItemLocationSource & { _id?: IdLike }>;
  location_parts?: StoredOrderPart[] | null;
}

const toObjectIdOrNull = (value: IdLike | null | undefined): Types.ObjectId | null =>
  value === null || value === undefined || !Types.ObjectId.isValid(String(value)) ? null : oid(value);

/** A stored part location back to a {@link ResolvedLocation}. */
export function storedPartLocation(location: StoredPartLocation | null | undefined): ResolvedLocation {
  if (!location) return null;
  if (location.kind === 'vendor_address') return { kind: 'vendor_address', id: String(location.id) };
  return {
    kind: 'agency_depot',
    id: location.id ? String(location.id) : UNRESOLVED_DEPOT_ID,
    agency_id: String(location.agency_id),
  };
}

function toStoredLocation(location: ResolvedLocation): NewOrderPart['location'] {
  if (location === null) return null;
  if (location.kind === 'vendor_address') {
    return { kind: 'vendor_address', id: toObjectIdOrNull(location.id), agency_id: null };
  }
  return {
    kind: 'agency_depot',
    id: String(location.id) === UNRESOLVED_DEPOT_ID ? null : toObjectIdOrNull(location.id),
    agency_id: toObjectIdOrNull(location.agency_id),
  };
}

/**
 * CHECKOUT: group a vendor order's items into location parts — one per distinct (resolved)
 * location, in first-seen order, each `pending`. Every order gets at least one part (a digital
 * order: one unlocated part). Items must already carry their `_id`.
 *
 * The RESOLVED depot id is stored, so a later reorder of the agency's depots never moves a part.
 */
export function buildLocationParts(
  items: Array<OrderItemLocationSource & { _id?: IdLike }>,
  resolveDepot: DepotResolver,
): NewOrderPart[] {
  const groups = new Map<string, { location: ResolvedLocation; itemIds: Types.ObjectId[] }>();
  for (const item of items) {
    const location = resolveLocation(orderItemLocation(item), resolveDepot);
    const key = locationKey(location);
    let group = groups.get(key);
    if (!group) {
      group = { location, itemIds: [] };
      groups.set(key, group);
    }
    const itemId = toObjectIdOrNull(item._id);
    if (itemId) group.itemIds.push(itemId);
  }
  return [...groups.values()].map((g) => ({
    location: toStoredLocation(g.location),
    item_ids: g.itemIds,
    status: 'pending' as const,
    decided_by_user_id: null,
    decided_at: null,
    reason: null,
  }));
}

function uniqueResolved(locations: ResolvedLocation[]): ResolvedLocation[] {
  const seen = new Set<string>();
  const out: ResolvedLocation[] = [];
  for (const location of locations) {
    const key = locationKey(location);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(location);
  }
  return out;
}

/**
 * The parts of an order — stored ones, or the single implicit one of an order that predates
 * parts. `resolveDepot` is needed for the implicit case only (it resolves the items' raw depots).
 */
export function effectiveParts(order: OrderPartsSource, resolveDepot: DepotResolver): EffectivePart[] {
  const stored = order.location_parts ?? [];
  if (stored.length > 0) {
    return stored.map((p) => ({
      id: p._id !== undefined && p._id !== null ? String(p._id) : null,
      implicit: false,
      locations: [storedPartLocation(p.location)],
      itemIds: (p.item_ids ?? []).map(String),
      status: p.status,
      decidedByUserId: p.decided_by_user_id ? String(p.decided_by_user_id) : null,
      decidedAt: p.decided_at ?? null,
      reason: p.reason ?? null,
    }));
  }
  const locations = uniqueResolved(
    order.items.map((item) => resolveLocation(orderItemLocation(item), resolveDepot)),
  );
  return [{
    id: null,
    implicit: true,
    locations,
    itemIds: order.items.map((i) => (i._id !== undefined && i._id !== null ? String(i._id) : '')).filter(Boolean),
    // The implicit part has no record of its own: it reads as decided once the order left `pending`.
    status: order.fulfillment_status === 'pending' || order.fulfillment_status === 'cancelled' ? 'pending' : 'confirmed',
    decidedByUserId: null,
    decidedAt: null,
    reason: null,
  }];
}

/** One part is in scope when the scope covers EVERY location it names (an implicit part may name several). */
export function partInScope(part: EffectivePart, team: TeamContext | null | undefined): boolean {
  if (isAllLocations(team)) return true;
  if (part.locations.length === 0) return false;
  return scopeCoversAll(team!.scope, part.locations);
}

export function partsInScope(parts: EffectivePart[], team: TeamContext | null | undefined): EffectivePart[] {
  return parts.filter((p) => partInScope(p, team));
}

/** Cancel, refund and the whole-order confirm need EVERY part (Q-1b). */
export function coversAllParts(parts: EffectivePart[], team: TeamContext | null | undefined): boolean {
  if (isAllLocations(team)) return true;
  return parts.every((p) => partInScope(p, team));
}

/** A member sees an order when ANY location of ANY part is theirs (a mixed order is visible). */
export function orderVisible(parts: EffectivePart[], team: TeamContext | null | undefined): boolean {
  if (isAllLocations(team)) return true;
  return parts.some((p) => scopeCoversAny(team!.scope, p.locations));
}

/** Throws the order's existing 404 when no part of it is the member's. */
export function assertOrderVisible(parts: EffectivePart[], team: TeamContext | null | undefined): void {
  if (!orderVisible(parts, team)) throw createAppError(ERROR_CODES.ORDER_NOT_FOUND, 404);
}

/** Throws `403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS` unless the session covers every part. */
export function assertCoversAllParts(
  parts: EffectivePart[],
  team: TeamContext | null | undefined,
  action: 'cancel' | 'confirm' | 'refund',
): void {
  if (coversAllParts(parts, team)) return;
  const message = action === 'cancel'
    ? undefined
    : action === 'confirm'
      ? 'Confirming the whole order needs access to every location it ships from. Confirm your own part instead'
      : 'Refunding an order needs access to every location it ships from. Ask the owner or a manager';
  throw createAppError(ERROR_CODES.ORDER_CANCEL_NEEDS_ALL_LOCATIONS, 403, message);
}

/** Every stored part confirmed — the moment the order itself moves to `processing`. */
export function allPartsConfirmed(parts: Array<{ status: OrderPartStatus }>): boolean {
  return parts.length > 0 && parts.every((p) => p.status === 'confirmed');
}

/**
 * May a location still say "cannot fulfil" for this part? (TEAM-ACCOUNTS-PLAN § 2.4 D-1, owner
 * 2026-12-24.) An unanswered part always may — whether the ORDER can still take it is the
 * caller's separate terminal-state check. A part the SYSTEM confirmed (payment success moves a
 * paid-online order to `processing` and confirms every pending part with
 * `decided_by_user_id: null`) may too, while the order is still `processing`: nobody at that
 * location ever answered it. A part a PERSON confirmed is final, and so is everything once the
 * order has moved past `processing` — goods are on their way.
 */
export function canDeclinePart(
  part: { status: OrderPartStatus; decidedByUserId: string | null },
  fulfillmentStatus: string,
): boolean {
  if (part.status === 'pending') return true;
  return part.status === 'confirmed' && part.decidedByUserId === null && fulfillmentStatus === 'processing';
}

/**
 * A system or whole-order move to `processing` marks every PENDING part confirmed (in memory,
 * on a loaded document). `cannot_fulfil` parts keep their answer. Returns how many it changed.
 */
export function confirmPendingPartsInPlace(
  parts: StoredOrderPart[] | null | undefined,
  at: Date,
  byUserId: IdLike | null,
): number {
  let changed = 0;
  for (const part of parts ?? []) {
    if (part.status !== 'pending') continue;
    part.status = 'confirmed';
    part.decided_at = at;
    part.decided_by_user_id = byUserId === null ? null : toObjectIdOrNull(byUserId);
    changed++;
  }
  return changed;
}

/**
 * The Mongo filter over a vendor's `orders` for a limited member: an order with stored parts
 * matches when any part's location is in scope; an order WITHOUT parts (created before them)
 * matches when any item's pickup is in scope (the implicit part's union). Owner → `{}`.
 */
export function orderFilter(team: TeamContext | null | undefined, facts: VendorScopeFacts): Record<string, unknown> {
  if (isAllLocations(team)) return {};
  const scope = team!.scope;
  const partClauses: Array<Record<string, unknown>> = [];
  const itemClauses: Array<Record<string, unknown>> = [];

  for (const addressId of addressesOf(scope)) {
    partClauses.push({ 'location.kind': 'vendor_address', 'location.id': oid(addressId) });
    itemClauses.push({
      'delivery.pickup_location.source': 'vendor_address',
      'delivery.pickup_location.vendor_address_id': oid(addressId),
    });
  }
  for (const depot of depotsOf(scope)) {
    partClauses.push({
      'location.kind': 'agency_depot',
      'location.agency_id': oid(depot.agencyId),
      'location.id': oid(depot.id),
    });
    itemClauses.push({
      'delivery.agency_id': oid(depot.agencyId),
      'delivery.pickup_location.source': 'agency_storage',
      'delivery.pickup_location.agency_address_id': depotIdCondition(depot.agencyId, depot.id, facts.depotIdsByAgency),
    });
  }
  if (scope.include_unlocated) {
    partClauses.push({ location: null });
    itemClauses.push(
      { 'delivery.pickup_location': null },
      { 'delivery.pickup_location.source': 'vendor_address', 'delivery.pickup_location.vendor_address_id': null },
    );
  }
  if (partClauses.length === 0) return { ...MATCH_NOTHING };

  return {
    $or: [
      { location_parts: { $elemMatch: { $or: partClauses } } },
      { 'location_parts.0': { $exists: false }, items: { $elemMatch: { $or: itemClauses } } },
    ],
  };
}

// ─── Agency depots (stock only — Q-3) ─────────────────────────────────────────

/**
 * The depot ids an AGENCY member may act on, or `null` for "every depot" (owner / all). Only
 * the agency's own depots count; the unlocated bucket means nothing for stock.
 * ⚠ An `unassigned` stock row (`location_id: null`, its depot gone) is visible to "all" only.
 */
export function agencyDepotScope(team: TeamContext | null | undefined, agencyId: IdLike): string[] | null {
  if (isAllLocations(team)) return null;
  return depotsOf(team!.scope).filter((d) => d.agencyId === String(agencyId)).map((d) => d.id);
}

/** Is a stock row at `locationId` (null = unassigned) inside the depot scope? */
export function depotInScope(scopeIds: string[] | null, locationId: IdLike | null | undefined): boolean {
  if (scopeIds === null) return true;
  if (locationId === null || locationId === undefined) return false;
  return scopeIds.includes(String(locationId));
}

// ─── Deleting a location (TEAM_LOCATION_IN_USE) ───────────────────────────────

/** The slice of a team row the in-use check reads. */
export interface ScopedMemberRow {
  _id?: IdLike;
  scope?: { all?: boolean; locations?: Array<{ kind: string; id: IdLike; agency_id?: IdLike | null }> } | null;
}

/**
 * Which of these (non-removed) rows name one of the locations being deleted. A member ticked
 * "all locations" names none — "all" follows the business, present and future.
 */
export function membersNamingLocations<T extends ScopedMemberRow>(rows: T[], removed: LocationRef[]): T[] {
  if (removed.length === 0) return [];
  const wanted = new Set(removed.map((l) => locationKey(l)));
  return rows.filter((row) => {
    if (!row.scope || row.scope.all) return false;
    return (row.scope.locations ?? []).some((l) => {
      const ref: LocationRef = l.kind === 'agency_depot'
        ? { kind: 'agency_depot', id: String(l.id), agency_id: String(l.agency_id) }
        : { kind: 'vendor_address', id: String(l.id) };
      return wanted.has(locationKey(ref));
    });
  });
}

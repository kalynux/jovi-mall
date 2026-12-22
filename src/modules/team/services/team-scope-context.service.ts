import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';
import { TeamContext } from '../domain/team-context.types';
import { LocationRef, ResolvedLocation } from '../domain/team-scope.types';
import { locationKey } from '../domain/team-location';
import {
  DepotIdsByAgency,
  EffectivePart,
  VendorScopeFacts,
  agencyDepotScope,
  assertOrderVisible,
  depotInScope,
  depotResolverFromIds,
  effectiveParts,
  isAllLocations,
  membersNamingLocations,
  orderFilter,
  partInScope,
  productFilter,
  productInScope,
  resolvedProductLocation,
  draftPickupForScope,
  DraftPickupDefault,
  OrderPartsSource,
  StoredOrderPart,
} from '../domain/team-scope';
import { teamMemberRepository } from '../repositories/team-member.repository';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { VendorModel } from '../../vendors/vendor.model';
import { AgencyMagazinModel } from '../../magazin/models/magazin.model';
import { ProductModel } from '../../catalog/models/product.model';
import { ProductVariantModel } from '../../catalog/models/product-variant.model';
import { OrderModel } from '../../orders/order.model';
import { AgencyStockLevelModel } from '../../inventory/models/agency-stock-level.model';
import { UserModel } from '../../users/user.model';
import { CustomerModel } from '../../customers/customer.model';
import { DeliveryAgencyModel } from '../../delivery/delivery-agency.model';

/**
 * Location scope — the IMPURE half (TEAM-ACCOUNTS-PLAN WP-6).
 *
 * `team/domain/team-scope.ts` decides; this file loads what it decides on (the vendor's
 * default agency, the depots of the agencies involved, a product's or an order's location
 * fields) and wires the decisions into Express. Every function is a NO-OP for the owner and for
 * a member with "all locations" — it returns before any query — so owner flows cost nothing
 * and behave exactly as before.
 *
 * Not exported from the team barrel on purpose: it imports catalog, orders and inventory
 * models, and the barrel sits under `requireAuth`.
 */

const isObjectId = (value: unknown): value is string => typeof value === 'string' && Types.ObjectId.isValid(value);

/** The team context of a request (owner when absent). */
export const scopeOf = (req: Request): TeamContext => teamContextOf(req);

/** The business (`role_entity`) of a request. */
// A narrow cast rather than the global `Request.auth` augmentation, which lives in
// auth.middleware.ts and is in scope only where that module is loaded — an offline suite that
// reaches this file through the depot guard (test:agency-inventory) does not load it.
const businessIdOf = (req: Request): string =>
  (req as Request & { auth?: { role_entity: { _id: { toString(): string } } } }).auth!.role_entity._id.toString();

async function depotIdsFor(agencyIds: string[]): Promise<DepotIdsByAgency> {
  const ids = [...new Set(agencyIds.filter(isObjectId))];
  const map: DepotIdsByAgency = new Map();
  if (ids.length === 0) return map;
  const rows = await AgencyMagazinModel.find({ agency_id: { $in: ids } })
    .select('agency_id headquarters_addresses._id')
    .lean()
    .exec();
  for (const row of rows as Array<{ agency_id: Types.ObjectId; headquarters_addresses?: Array<{ _id?: Types.ObjectId }> }>) {
    map.set(String(row.agency_id), (row.headquarters_addresses ?? []).map((d) => String(d._id)).filter(Boolean));
  }
  return map;
}

/**
 * The facts a vendor member's product / order filters need: the vendor's default agency and
 * the depots of every agency in the scope (plus `extraAgencyIds`, e.g. the agency of a product
 * being checked). Owner → empty facts, no query.
 */
export async function loadVendorScopeFacts(
  vendorId: string,
  team: TeamContext,
  extraAgencyIds: string[] = [],
): Promise<VendorScopeFacts> {
  if (isAllLocations(team)) return { defaultAgencyId: null, depotIdsByAgency: new Map() };
  const vendor = await VendorModel.findById(vendorId).select('default_delivery_agency_id').lean().exec();
  const defaultAgencyId = vendor?.default_delivery_agency_id ? String(vendor.default_delivery_agency_id) : null;
  const scopeAgencies = team.scope.locations
    .filter((l) => l.kind === 'agency_depot')
    .map((l) => String((l as { agency_id: unknown }).agency_id));
  const depotIdsByAgency = await depotIdsFor([
    ...scopeAgencies,
    ...extraAgencyIds,
    ...(defaultAgencyId ? [defaultAgencyId] : []),
  ]);
  return { defaultAgencyId, depotIdsByAgency };
}

// ─── Products ─────────────────────────────────────────────────────────────────

/** The product-list filter fragment for this request (`{}` for the owner). */
export async function productScopeFilterFor(req: Request): Promise<Record<string, unknown>> {
  const team = scopeOf(req);
  if (isAllLocations(team)) return {};
  return productFilter(team, await loadVendorScopeFacts(businessIdOf(req), team));
}

/** Is this one product (by id, within the vendor) inside the member's locations? `null` = no such product. */
export async function isProductInScope(vendorId: string, productId: string, team: TeamContext): Promise<boolean | null> {
  if (isAllLocations(team)) return true;
  if (!isObjectId(productId)) return null;
  const product = await ProductModel.findOne({ _id: productId, vendorId, deletedAt: null })
    .select('type delivery')
    .lean()
    .exec();
  if (!product) return null;
  const agencyId = product.delivery?.agency_id ? [String(product.delivery.agency_id)] : [];
  const facts = await loadVendorScopeFacts(vendorId, team, agencyId);
  return productInScope(product as never, team, facts);
}

/**
 * `router.param` handler for `:id` / `:productId` on the vendor product routers: a product
 * outside the member's locations answers `404 CATALOG_PRODUCT_NOT_FOUND` before the route runs.
 * A product that does not exist is left to the route (its own 404). Owner → `next()` at once.
 */
export function productParamInScope(req: Request, _res: Response, next: NextFunction, value: unknown): void {
  const team = scopeOf(req);
  if (isAllLocations(team) || !isObjectId(value)) return next();
  isProductInScope(businessIdOf(req), value, team)
    .then((inScope) => (inScope === false ? next(createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404)) : next()))
    .catch(next);
}

/** The ids of every product of this vendor inside the member's locations; `null` = all. */
export async function inScopeProductIds(vendorId: string, team: TeamContext): Promise<string[] | null> {
  if (isAllLocations(team)) return null;
  const facts = await loadVendorScopeFacts(vendorId, team);
  const rows = await ProductModel.find({ vendorId, ...productFilter(team, facts) }, { _id: 1 }).lean().exec();
  return rows.map((r) => String(r._id));
}

/** The ids of every variant of those products; `null` = all. */
export async function inScopeVariantIds(vendorId: string, team: TeamContext): Promise<string[] | null> {
  const productIds = await inScopeProductIds(vendorId, team);
  if (productIds === null) return null;
  if (productIds.length === 0) return [];
  const rows = await ProductVariantModel.find({ productId: { $in: productIds } }, { _id: 1 }).lean().exec();
  return rows.map((r) => String(r._id));
}

/**
 * Where a product WOULD be collected from after a write that sets these pickup fields —
 * merged over the stored product the way `mergeDeliveryConfig` merges (an explicit field wins,
 * an omitted one keeps the stored value), then resolved.
 */
export async function resolvePickupTarget(
  vendorId: string,
  team: TeamContext,
  stored: { type?: string | null; delivery?: { agencyId?: string | null; pickupLocation?: { source?: string | null; vendorAddressId?: string | null; agencyAddressId?: string | null } | null } | null } | null,
  input: { agencyId?: string | null; pickupLocation?: { source?: string | null; vendorAddressId?: string | null; agencyAddressId?: string | null } | null },
): Promise<ResolvedLocation> {
  const agencyId = input.agencyId !== undefined ? input.agencyId : (stored?.delivery?.agencyId ?? null);
  const pickup = input.pickupLocation !== undefined ? input.pickupLocation : (stored?.delivery?.pickupLocation ?? null);
  const facts = await loadVendorScopeFacts(vendorId, team, agencyId ? [agencyId] : []);
  const productShape = {
    type: stored?.type ?? 'physical',
    delivery: {
      agency_id: agencyId,
      pickup_location: pickup
        ? {
          source: pickup.source ?? null,
          vendor_address_id: pickup.source === 'vendor_address' ? (pickup.vendorAddressId ?? null) : null,
          agency_address_id: pickup.source === 'agency_storage' ? (pickup.agencyAddressId ?? null) : null,
        }
        : null,
    },
  };
  return resolvedProductLocation(productShape as never, facts);
}

/**
 * Where a new physical draft created by this member starts (owner decision O-9) — see
 * `draftPickupForScope`. A depot is usable when its agency offers storage-based fulfilment
 * (`policies.pricing.storage_based.enabled`, the rule `PickupLocationValidationService` applies
 * on every pickup write and at activation) and still has that depot. `null` for the owner,
 * "all locations", non-physical products and an "online & services"-only scope (no query then).
 */
export async function draftPickupFor(team: TeamContext, productType: string): Promise<DraftPickupDefault | null> {
  if (isAllLocations(team) || productType !== 'physical' || team.scope.locations.length === 0) return null;
  const first = team.scope.locations[0];
  let usable = new Set<string>();
  if (first.kind === 'agency_depot') {
    const agencyId = String((first as { agency_id: unknown }).agency_id);
    const [agency, depots] = await Promise.all([
      isObjectId(agencyId)
        ? DeliveryAgencyModel.findById(agencyId).select('policies.pricing.storage_based.enabled').lean().exec()
        : Promise.resolve(null),
      depotIdsFor([agencyId]),
    ]);
    const storageEnabled = (agency as { policies?: { pricing?: { storage_based?: { enabled?: boolean } } } } | null)
      ?.policies?.pricing?.storage_based?.enabled === true;
    if (storageEnabled) usable = new Set((depots.get(agencyId) ?? []).map((d) => `${agencyId}:${d}`));
  }
  return draftPickupForScope(team, productType, (agencyId, depotId) => usable.has(`${agencyId}:${depotId}`));
}

// ─── Orders ───────────────────────────────────────────────────────────────────

/** The vendor order-list filter fragment for this member (`{}` for the owner). */
export async function orderScopeFilterFor(vendorId: string, team: TeamContext): Promise<Record<string, unknown>> {
  if (isAllLocations(team)) return {};
  return orderFilter(team, await loadVendorScopeFacts(vendorId, team));
}

/** The agencies whose depots an order's IMPLICIT part needs (none once it has stored parts). */
function depotAgenciesOf(order: OrderPartsSource): string[] {
  if (order.location_parts && order.location_parts.length > 0) return [];
  return order.items
    .filter((i) => i.delivery?.pickup_location?.source === 'agency_storage' && i.delivery?.agency_id)
    .map((i) => String(i.delivery!.agency_id));
}

/** The effective parts of a loaded order (implicit for orders older than parts). */
export async function partsOfOrder(order: OrderPartsSource): Promise<EffectivePart[]> {
  const depots = await depotIdsFor(depotAgenciesOf(order));
  return effectiveParts(order, depotResolverFromIds(depots));
}

/** Load one vendor order's parts by id; `null` when the order is not this vendor's. */
export async function loadOrderParts(orderId: string, vendorId: string): Promise<{ order: OrderPartsSource; parts: EffectivePart[] } | null> {
  if (!isObjectId(orderId)) return null;
  const order = await OrderModel.findOne({ _id: orderId, vendor_id: vendorId })
    .select('fulfillment_status location_parts items._id items.delivery.agency_id items.delivery.pickup_location.source items.delivery.pickup_location.vendor_address_id items.delivery.pickup_location.agency_address_id')
    .lean()
    .exec();
  if (!order) return null;
  const source = order as unknown as OrderPartsSource;
  return { order: source, parts: await partsOfOrder(source) };
}

/**
 * Express guard for every `/orders/:id…` route of the vendor router: an order with no part in
 * the member's locations answers `404 ORDER_NOT_FOUND`. A non-ObjectId `:id` (`/orders/bulk/…`)
 * and a missing order are left to the route. Owner → `next()` at once.
 *
 * Mounted PATH-SCOPED (`router.use('/orders/:id', …)`) in the bare-mounted vendor router, so it
 * runs only for order paths — never for the later `/vendor/*` mounts.
 */
export function orderParamInScope(req: Request, _res: Response, next: NextFunction): void {
  const team = scopeOf(req);
  const orderId = req.params.id;
  if (isAllLocations(team) || !isObjectId(orderId)) return next();
  loadOrderParts(orderId, businessIdOf(req))
    .then((loaded) => {
      if (loaded) assertOrderVisible(loaded.parts, team);
      next();
    })
    .catch(next);
}

/** The DTO of one part, for the VENDOR order views only (never a customer or bot view). */
export interface LocationPartDto {
  id: string | null;
  implicit: boolean;
  /** The part's place; `null` = "online & services" (or an implicit part — see `locations`). */
  location: LocationDto | null;
  /** Every place the part covers: one for a stored part, the union for an implicit one. */
  locations: Array<LocationDto | null>;
  itemIds: string[];
  status: EffectivePart['status'];
  decidedByUserId: string | null;
  decidedAt: Date | null;
  reason: string | null;
  /** Whether the CALLER's locations cover this part (always true for the owner). */
  inScope: boolean;
}

export interface LocationDto {
  kind: 'vendor_address' | 'agency_depot';
  id: string;
  agencyId: string | null;
  /** The address / depot label, or null when it no longer exists. */
  label: string | null;
}

/** Labels of a vendor's addresses and of the depots named in these parts — two reads. */
async function labelsFor(vendorId: string, parts: EffectivePart[]): Promise<Map<string, string | null>> {
  const labels = new Map<string, string | null>();
  const locations = parts.flatMap((p) => p.locations).filter((l): l is LocationRef => l !== null);
  if (locations.length === 0) return labels;
  if (locations.some((l) => l.kind === 'vendor_address')) {
    const vendor = await VendorModel.findById(vendorId).select('business_addresses._id business_addresses.label').lean().exec();
    for (const a of (vendor?.business_addresses ?? []) as Array<{ _id: Types.ObjectId; label?: string }>) {
      labels.set(`va:${String(a._id)}`, a.label ?? null);
    }
  }
  const agencyIds = [...new Set(locations.filter((l) => l.kind === 'agency_depot').map((l) => String((l as { agency_id: unknown }).agency_id)))];
  if (agencyIds.length > 0) {
    const rows = await AgencyMagazinModel.find({ agency_id: { $in: agencyIds.filter(isObjectId) } })
      .select('agency_id headquarters_addresses._id headquarters_addresses.label headquarters_addresses.address_description')
      .lean()
      .exec();
    for (const row of rows as Array<{ agency_id: Types.ObjectId; headquarters_addresses?: Array<{ _id: Types.ObjectId; label?: string | null; address_description?: string | null }> }>) {
      for (const d of row.headquarters_addresses ?? []) {
        labels.set(`ad:${String(row.agency_id)}:${String(d._id)}`, d.label ?? d.address_description ?? null);
      }
    }
  }
  return labels;
}

function toLocationDto(location: ResolvedLocation, labels: Map<string, string | null>): LocationDto | null {
  if (location === null) return null;
  return {
    kind: location.kind,
    id: String(location.id),
    agencyId: location.kind === 'agency_depot' ? String(location.agency_id) : null,
    label: labels.get(locationKey(location)) ?? null,
  };
}

/** `locationParts` for the vendor order views. */
export async function locationPartsDto(
  vendorId: string,
  order: OrderPartsSource,
  team: TeamContext,
): Promise<LocationPartDto[]> {
  const parts = await partsOfOrder(order);
  const labels = await labelsFor(vendorId, parts);
  return parts.map((p) => toPartDto(p, labels, team));
}

/**
 * `locationParts` for a whole PAGE of vendor orders, keyed by order id — the list's form of
 * {@link locationPartsDto}. At most three reads for the page whatever its size (the depots of the
 * older orders' implicit parts, the vendor's address labels, the depot labels), where calling the
 * single form per order cost up to three reads per order, for the owner too.
 */
export async function locationPartsDtoByOrder(
  vendorId: string,
  orders: ReadonlyArray<OrderPartsSource & { _id: unknown }>,
  team: TeamContext,
): Promise<Map<string, LocationPartDto[]>> {
  const depots = await depotIdsFor(orders.flatMap(depotAgenciesOf));
  const resolver = depotResolverFromIds(depots);
  const partsById = orders.map((order) => [String(order._id), effectiveParts(order, resolver)] as const);
  const labels = await labelsFor(vendorId, partsById.flatMap(([, parts]) => parts));
  return new Map(partsById.map(([id, parts]) => [id, parts.map((p) => toPartDto(p, labels, team))]));
}

function toPartDto(p: EffectivePart, labels: Map<string, string | null>, team: TeamContext): LocationPartDto {
  return {
    id: p.id,
    implicit: p.implicit,
    location: p.implicit ? null : toLocationDto(p.locations[0] ?? null, labels),
    locations: p.locations.map((l) => toLocationDto(l, labels)),
    itemIds: p.itemIds,
    status: p.status,
    decidedByUserId: p.decidedByUserId,
    decidedAt: p.decidedAt,
    reason: p.reason,
    inScope: partInScope(p, team),
  };
}

/** Re-export for callers that read stored parts off a lean order. */
export type { StoredOrderPart };

// ─── The "online & services" bucket (bookings, listings, leads, digital entitlements) ─

/** An empty list response for a member who has no "online & services" location. */
export type EmptyListResponder = (req: Request, res: Response) => void;

const pageOf = (req: Request): { page: number; limit: number } => {
  const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limit = Math.max(1, parseInt(String(req.query.limit ?? '20'), 10) || 20);
  return { page, limit };
};

/** `{ data: [], meta: { total, page, limit, totalPages } }` — the bookings list shape. */
export const emptyPageWithTotalPages: EmptyListResponder = (req, res) => {
  res.json({ success: true, data: [], meta: { total: 0, ...pageOf(req), totalPages: 0 } });
};

/** `{ data: [], meta: { page, limit, total, pages } }` — the listings / leads list shape. */
export const emptyPageWithPages: EmptyListResponder = (req, res) => {
  res.json({ success: true, data: [], meta: { ...pageOf(req), total: 0, pages: 0 } });
};

/**
 * Router-level gate for everything that has NO pickup address — service bookings, provider
 * listings, leads, digital entitlements (owner decision Q-2: one "online & services" location).
 * A location-limited member WITHOUT that location sees none: a list in `emptyLists` (keyed by
 * the path inside the router) answers an empty page, anything else the resource's existing 404.
 * Owner, "all locations" and members holding the bucket pass untouched.
 *
 * ⚠ Mount only in a router at its OWN prefix, or path-scoped (`router.use('/x/:id', …)`) in a
 * bare-mounted one — a bare `router.use` in `/vendor` would gate every later `/vendor/*` mount.
 */
export function requireUnlocatedScope(
  notFoundCode: (typeof ERROR_CODES)[keyof typeof ERROR_CODES],
  emptyLists: Record<string, EmptyListResponder> = {},
  notFoundMessage?: string,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const team = scopeOf(req);
    if (isAllLocations(team) || team.scope.include_unlocated) return next();
    const empty = req.method === 'GET' ? emptyLists[req.path] : undefined;
    if (empty) return empty(req, res);
    return next(createAppError(notFoundCode, 404, notFoundMessage));
  };
}

// ─── Agency depots ────────────────────────────────────────────────────────────

/** The depots an agency member may act on for this request; `null` = every depot. */
export function agencyDepotScopeOf(req: Request): string[] | null {
  return agencyDepotScope(scopeOf(req), businessIdOf(req));
}

/** Product ids this agency stores at in-scope depots; `null` = all. */
export async function agencyInScopeProductIds(agencyId: string, scopeIds: string[] | null): Promise<string[] | null> {
  if (scopeIds === null) return null;
  if (scopeIds.length === 0) return [];
  const ids = await AgencyStockLevelModel.distinct('product_id', {
    agency_id: new Types.ObjectId(agencyId),
    deletedAt: null,
    location_id: { $in: scopeIds.filter(isObjectId).map((id) => new Types.ObjectId(id)) },
  }).exec();
  return (ids as unknown[]).map(String);
}

/** One stock row outside the member's depots reads as not found (`INVENTORY_STOCK_LEVEL_NOT_FOUND`). */
export async function assertAgencyStockRowInScope(req: Request, rowId: string): Promise<void> {
  const scopeIds = agencyDepotScopeOf(req);
  if (scopeIds === null || !isObjectId(rowId)) return;
  const row = await AgencyStockLevelModel.findOne({ _id: rowId, agency_id: businessIdOf(req), deletedAt: null })
    .select('location_id')
    .lean()
    .exec();
  if (row && !depotInScope(scopeIds, (row as { location_id?: unknown }).location_id as never)) {
    throw createAppError(ERROR_CODES.INVENTORY_STOCK_LEVEL_NOT_FOUND, 404, 'Inventory record not found.');
  }
}

/**
 * A stored product is the member's when EVERY shelf row of it at this agency is at one of their
 * depots (a product-level write — re-point, suspend — affects all of them). Otherwise it reads
 * as not stored here (`INVENTORY_PRODUCT_NOT_STORED_HERE`, the existing 404).
 */
export async function assertAgencyProductInScope(req: Request, productId: string): Promise<void> {
  const scopeIds = agencyDepotScopeOf(req);
  if (scopeIds === null || !isObjectId(productId)) return;
  const rows = await AgencyStockLevelModel.find({ agency_id: businessIdOf(req), product_id: productId, deletedAt: null })
    .select('location_id')
    .lean()
    .exec();
  if (rows.length > 0 && !rows.every((r) => depotInScope(scopeIds, (r as { location_id?: unknown }).location_id as never))) {
    throw createAppError(ERROR_CODES.INVENTORY_PRODUCT_NOT_STORED_HERE, 404, 'No agency-storage arrangement was found for this product.');
  }
}

/** A depot a member moves stock or a product TO must be theirs; `null` = the primary depot. */
export async function assertAgencyDepotTargetInScope(req: Request, locationId: string | null): Promise<void> {
  const scopeIds = agencyDepotScopeOf(req);
  if (scopeIds === null) return;
  let target = locationId;
  if (target === null) {
    const depots = (await depotIdsFor([businessIdOf(req)])).get(businessIdOf(req)) ?? [];
    target = depots[0] ?? null;
  }
  if (!depotInScope(scopeIds, target)) {
    throw createAppError(ERROR_CODES.TEAM_LOCATION_UNKNOWN, 422, 'You can only move stock to a depot you work at');
  }
}

// ─── Deleting a location ──────────────────────────────────────────────────────

/** How a member is named in `TEAM_LOCATION_IN_USE.details.members`. */
async function memberNames(rows: Array<{ user_id?: Types.ObjectId | null; invite?: { address?: string } | null }>): Promise<string[]> {
  const userIds = rows.map((r) => r.user_id).filter((id): id is Types.ObjectId => !!id);
  const [customers, users] = await Promise.all([
    userIds.length ? CustomerModel.find({ user_id: { $in: userIds } }).select('user_id name').lean().exec() : Promise.resolve([]),
    userIds.length ? UserModel.find({ _id: { $in: userIds } }).select('login_email login_phone').lean().exec() : Promise.resolve([]),
  ]);
  const nameByUser = new Map((customers as Array<{ user_id: Types.ObjectId; name?: string }>).map((c) => [String(c.user_id), c.name ?? null]));
  const loginByUser = new Map((users as Array<{ _id: Types.ObjectId; login_email?: string; login_phone?: string }>).map((u) => [String(u._id), u.login_email ?? u.login_phone ?? null]));
  return rows.map((r) => {
    const id = r.user_id ? String(r.user_id) : null;
    return (id && (nameByUser.get(id) || loginByUser.get(id))) || r.invite?.address || 'Team member';
  });
}

/**
 * Refuse to delete a location that appears in the scope of any non-removed team row of the
 * business: `409 TEAM_LOCATION_IN_USE`, `details: { members: string[] }` (the people's names —
 * the 409 boundary keeps `details`; see `core/error-detail-policy.ts`). The callers are the
 * vendor profile write (`store.edit`, so a business-page member may see colleagues' names — the
 * same business's own staff) and the two magazin writes (`magazin.edit`).
 */
export async function assertLocationsNotInTeamScope(
  businessType: TeamBusinessType,
  businessId: string,
  removed: LocationRef[],
): Promise<void> {
  if (removed.length === 0) return;
  const rows = await teamMemberRepository.listRemaining(businessType, businessId);
  const holding = membersNamingLocations(rows as never[], removed) as Array<{ user_id?: Types.ObjectId | null; invite?: { address?: string } | null }>;
  if (holding.length === 0) return;
  throw createAppError(ERROR_CODES.TEAM_LOCATION_IN_USE, 409, undefined, { members: await memberNames(holding) });
}

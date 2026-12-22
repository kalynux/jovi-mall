/**
 * Locations — the unit a team member is limited to (TEAM-ACCOUNTS-PLAN § 3.1, owner decision D-1).
 *
 * A location is a PLACE STOCK IS COLLECTED FROM, not a store: a vendor business address
 * (`vendor.business_addresses[]._id`) or an agency depot (`magazin.headquarters_addresses[]._id`).
 * A vendor's own list is its addresses plus every agency depot holding its stock; an agency's
 * list is its depots.
 *
 * Everything with no pickup address — digital products, service bookings, provider listings —
 * falls into ONE extra bucket, "online & services" (Q-2), which is `include_unlocated`.
 *
 * ── Ids are compared as STRINGS ────────────────────────────────────────────────
 * These types are used by pure helpers that an offline suite drives, and by request code that
 * holds a mix of `ObjectId`s (from documents) and hex strings (from tokens and bodies). `IdLike`
 * accepts both; every comparison goes through `String()`. Never compare two ids with `===`.
 */
export type IdLike = string | { toString(): string };

export const LOCATION_KINDS = ['vendor_address', 'agency_depot'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export interface VendorAddressLocation {
  kind: 'vendor_address';
  /** `vendor.business_addresses[]._id` */
  id: IdLike;
}

export interface AgencyDepotLocation {
  kind: 'agency_depot';
  /** `magazin.headquarters_addresses[]._id` — always a REAL depot id here, never null. */
  id: IdLike;
  agency_id: IdLike;
}

/** One concrete place. `null` beside it (see {@link ResolvedLocation}) means "unlocated". */
export type LocationRef = VendorAddressLocation | AgencyDepotLocation;

/** A resolved location, or `null` for the "online & services" bucket. */
export type ResolvedLocation = LocationRef | null;

/**
 * What a product or an order item NAMES, before the primary-depot fallback is applied.
 *
 * ⚠ `agency_depot` with `id: null` means **the agency's PRIMARY depot** — that is what every
 * product written before the depot picker existed carries, and what the auto-derive path still
 * writes. It is NOT "unlocated". Turn it into a {@link LocationRef} with `resolveLocation`
 * (team-location.ts), which applies the one fallback rule (`resolveHqAddress`).
 */
export type RawLocation =
  | VendorAddressLocation
  | { kind: 'agency_depot'; id: IdLike | null; agency_id: IdLike }
  | null;

/**
 * Which locations a team member may see and act on.
 *
 * The OWNER's scope is always `{ all: true }`. `all` means every location, present and future —
 * so a business that opens a new depot does not have to re-tick its managers.
 */
export interface TeamScope {
  /** true = every location, present and future, and the unlocated bucket. */
  all: boolean;
  /** Ignored when `all` is true. */
  locations: LocationRef[];
  /** "Online & services" (Q-2). Ignored when `all` is true. */
  include_unlocated: boolean;
}

/** The scope of an owner session, and of a member the owner ticked "all locations" for. */
export const ALL_LOCATIONS_SCOPE: TeamScope = Object.freeze({
  all: true,
  locations: Object.freeze([]) as unknown as LocationRef[],
  include_unlocated: true,
});

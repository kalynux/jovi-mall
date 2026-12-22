import { resolveHqAddress } from '../../magazin/domain/hq-address.resolver';
import type { IAgencyHeadquartersAddress } from '../../magazin/models/magazin.model';
import { TeamBusinessType } from './team-permission.catalog';
import { Violation } from './team-assignment';

/**
 * The locations a business can limit a team member to — `GET /team/locations` and the scope
 * check on invite / PATCH (TEAM-ACCOUNTS-PLAN § 3.1, D-1, Q-2). PURE: the service loads the rows,
 * this decides what they mean.
 *
 *   vendor: its own business addresses, plus every agency depot holding its stock — from
 *           `agency_stock_levels` (a counted depot) and from products stored at an agency
 *           (`delivery.pickup_location.source === 'agency_storage'`), plus the "online &
 *           services" pseudo-entry (Q-2) for everything without a pickup address;
 *   agency: its Magazin depots.
 *
 * ⚠ A product naming NO depot (`agency_address_id: null`) is at the agency's PRIMARY depot —
 * resolved through `resolveHqAddress`, the one place that fallback lives. A stock row whose
 * `location_id` is null names no depot at all (an unresolvable one) and contributes nothing.
 */

export const UNLOCATED_LOCATION_ID = 'unlocated';

export interface LocationEntry {
  kind: 'vendor_address' | 'agency_depot' | 'unlocated';
  id: string;
  /** `agency_depot` only. */
  agency_id?: string;
  label: string;
  city: string | null;
  region: string | null;
}

export interface VendorAddressFacts {
  _id: { toString(): string };
  label?: string | null;
  city?: string | null;
  state?: string | null;
  geo?: { components?: { region?: string | null; city?: string | null } | null } | null;
}

export interface AgencyDepotSource {
  agencyId: string;
  /** The agency's name (its Magazin), for the label. */
  agencyName: string | null;
  addresses: IAgencyHeadquartersAddress[];
  /** Depot ids this vendor's stock rows name (real ids, never null). */
  stockLocationIds: string[];
  /** Depot ids this vendor's agency-stored products name; `null` = the primary depot. */
  productDepotIds: Array<string | null>;
}

const depotEntry = (
  agencyId: string,
  agencyName: string | null,
  depot: IAgencyHeadquartersAddress,
  index: number,
): LocationEntry => ({
  kind: 'agency_depot',
  id: String(depot._id),
  agency_id: agencyId,
  label: depot.label?.trim() || (agencyName ? `${agencyName} — depot ${index + 1}` : `Depot ${index + 1}`),
  city: depot.city ?? depot.geo?.components?.city ?? null,
  region: depot.region ?? depot.geo?.components?.region ?? null,
});

/** The vendor's list: own addresses, then the depots holding its stock, then "online & services". */
export function vendorLocationCatalog(
  addresses: readonly VendorAddressFacts[],
  depots: readonly AgencyDepotSource[],
  unlocatedLabel = 'Online & services',
): LocationEntry[] {
  const out: LocationEntry[] = addresses.map((address, index) => ({
    kind: 'vendor_address',
    id: String(address._id),
    label: address.label?.trim() || `Address ${index + 1}`,
    city: address.city || address.geo?.components?.city || null,
    region: address.geo?.components?.region ?? address.state ?? null,
  }));

  for (const source of depots) {
    const wanted = new Set<string>();
    for (const id of source.stockLocationIds) {
      // A stock row names a REAL depot — only an id the agency still has counts.
      if (source.addresses.some((depot) => String(depot._id) === String(id))) wanted.add(String(id));
    }
    for (const id of source.productDepotIds) {
      // null (and a dangling id) is the primary depot — the resolver's one fallback rule.
      const depot = resolveHqAddress(source.addresses, id);
      if (depot) wanted.add(String(depot._id));
    }
    source.addresses.forEach((depot, index) => {
      if (wanted.has(String(depot._id))) out.push(depotEntry(source.agencyId, source.agencyName, depot, index));
    });
  }

  out.push({ kind: 'unlocated', id: UNLOCATED_LOCATION_ID, label: unlocatedLabel, city: null, region: null });
  return out;
}

/** The agency's list: its Magazin depots. Deliveries are never location-limited (Q-3). */
export function agencyLocationCatalog(
  agencyId: string,
  agencyName: string | null,
  addresses: readonly IAgencyHeadquartersAddress[],
): LocationEntry[] {
  return addresses.map((depot, index) => depotEntry(agencyId, agencyName, depot, index));
}

/** A scope as the API receives it. */
export interface ScopeInput {
  all: boolean;
  locations?: Array<{ kind: 'vendor_address' | 'agency_depot'; id: string; agencyId?: string | null }>;
  includeUnlocated?: boolean;
}

/** The stored form (`team_members.scope`), ids as strings (Mongoose casts them). */
export interface StoredScope {
  all: boolean;
  locations: Array<{ kind: 'vendor_address' | 'agency_depot'; id: string; agency_id: string | null }>;
  include_unlocated: boolean;
}

/**
 * `TEAM_LOCATION_UNKNOWN` unless every location named is in this business's catalog — matched on
 * kind, id AND (for a depot) agency. An agency has no "online & services" bucket, so asking for it
 * there is refused too rather than silently dropped. `all: true` ignores the rest, as § 3.1 says,
 * and is stored with an empty list.
 */
export function scopeViolation(
  businessType: TeamBusinessType,
  scope: ScopeInput,
  catalog: readonly LocationEntry[],
): Violation | null {
  if (scope.all) return null;
  const unknown: string[] = [];
  for (const location of scope.locations ?? []) {
    const hit = catalog.find((entry) =>
      entry.kind === location.kind
      && entry.id === String(location.id)
      && (location.kind !== 'agency_depot' || entry.agency_id === String(location.agencyId ?? '')));
    if (!hit) unknown.push(`${location.kind}:${location.id}`);
  }
  if (scope.includeUnlocated && businessType !== 'vendor') unknown.push(UNLOCATED_LOCATION_ID);
  if (unknown.length) return { code: 'TEAM_LOCATION_UNKNOWN', status: 422, details: { locations: unknown } };
  if ((scope.locations ?? []).length === 0 && !scope.includeUnlocated) {
    // A member limited to nothing could see nothing; ask for at least one place, or "all".
    return { code: 'VALIDATION_ERROR', status: 400, details: { field: 'scope', reason: 'empty' } };
  }
  return null;
}

export function toStoredScope(scope: ScopeInput): StoredScope {
  if (scope.all) return { all: true, locations: [], include_unlocated: false };
  const seen = new Set<string>();
  const locations: StoredScope['locations'] = [];
  for (const location of scope.locations ?? []) {
    const key = `${location.kind}:${location.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    locations.push({
      kind: location.kind,
      id: String(location.id),
      agency_id: location.kind === 'agency_depot' ? String(location.agencyId) : null,
    });
  }
  return { all: false, locations, include_unlocated: scope.includeUnlocated === true };
}

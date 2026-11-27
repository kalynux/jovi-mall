/**
 * The team permission catalog — a CLOSED list, in code (TEAM-ACCOUNTS-PLAN § 3.2, owner R5-4).
 *
 * A team member holds roles; a role is a list of these keys; a route declares the ONE key it
 * needs (`requirePermission('orders.manage')`). Custom roles store keys from this list and
 * nothing else — there is no free-form permission anywhere.
 *
 * ── Two catalogs, not one ──────────────────────────────────────────────────────
 * A vendor business and an agency business each have their own list. Some key STRINGS appear
 * in both (`tickets.manage`, `money.read`, …) and they are separate entries: a lookup is always
 * `(businessType, key)`, never the key alone. "Every key belongs to exactly one business type"
 * means every ENTRY does.
 *
 * ── The three flags that are rules, not labels ─────────────────────────────────
 *   `ownerOnly`  — never grantable. Not in a preset, not in a custom role, stripped by
 *                  `resolvePermissions` even if a stored role somehow names it. Only a session
 *                  with no `tm` claim (the owner) passes a route that needs one.
 *   `financial`  — grantable BY NAME only (owner decision D-5): never part of a preset, so
 *                  nobody receives money access by being made a "Manager".
 *   `kind`       — vendors only: which vendor kind the key means anything for. A key of the
 *                  other kind is INERT — dropped at resolution — because the routes behind it
 *                  refuse that kind anyway (`requireVendorKind`).
 *
 * `test:team` pins the invariants. Adding a key here is a product decision: it changes what an
 * owner can hand out.
 */
export const TEAM_BUSINESS_TYPES = ['vendor', 'agency'] as const;
export type TeamBusinessType = (typeof TEAM_BUSINESS_TYPES)[number];

export function isTeamBusinessType(value: unknown): value is TeamBusinessType {
  return typeof value === 'string' && (TEAM_BUSINESS_TYPES as readonly string[]).includes(value);
}

/** Mirrors `vendors/domain/vendor-kind.ts` without importing it (that file reaches listings). */
export type TeamVendorKind = 'seller' | 'provider';
export type TeamPermissionKind = TeamVendorKind | 'both';

/** How a permission relates to locations. Absent = not location-limited at all. */
export type TeamPermissionLocationRule =
  /** The thing itself has a location; out-of-scope reads answer 404. */
  | 'scoped'
  /** The thing has no pickup address: it lives in the "online & services" bucket. */
  | 'unlocated'
  /** A list/aggregate screen whose rows are FILTERED to the member's locations. */
  | 'filtered';

export interface TeamPermissionEntry {
  key: string;
  businessType: TeamBusinessType;
  label: string;
  description: string;
  /** Vendor entries only. */
  kind?: TeamPermissionKind;
  financial?: true;
  ownerOnly?: true;
  /** `true` exactly when `locationRule === 'scoped'`. */
  locationScoped?: true;
  locationRule?: TeamPermissionLocationRule;
}

const VENDOR = 'vendor' as const;
const AGENCY = 'agency' as const;

// ─────────────────────────────────────────────────────────────────────────────
//  Vendor
// ─────────────────────────────────────────────────────────────────────────────

export const VENDOR_PERMISSIONS = [
  {
    key: 'orders.read',
    businessType: VENDOR,
    kind: 'seller',
    label: 'See orders',
    description: 'Order list and detail, timeline, notes and invoices.',
    locationScoped: true,
    locationRule: 'scoped',
  },
  {
    key: 'orders.manage',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Handle orders',
    description:
      'Confirm an order or its part, mark a part "cannot fulfil", cancel, add notes, send to a delivery agency, change the agency, handle a refused delivery.',
    locationScoped: true,
    locationRule: 'scoped',
  },
  {
    // Owner decision 2026-11-27: refunds are grantable BY NAME and never in a preset, like money
    // access. Refunding is whole-order, like cancelling (Q-1b): WP-6 requires every location.
    key: 'orders.refund',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Refund orders',
    description: 'Refund a customer’s order, in part or in full. Needs access to every location of the order.',
    financial: true,
  },
  {
    key: 'catalog.read',
    businessType: VENDOR,
    kind: 'seller',
    label: 'See products',
    description: 'Products and their variants, read only.',
    locationScoped: true,
    locationRule: 'scoped',
  },
  {
    key: 'catalog.manage',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Edit products',
    description:
      'Create, edit, archive and delete products and variants, share a product, generate listing text, manage product photos.',
    locationScoped: true,
    locationRule: 'scoped',
  },
  {
    key: 'inventory.manage',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Manage stock',
    description: 'Stock levels, stock requests to agencies and the goods stored at an agency.',
    locationScoped: true,
    locationRule: 'scoped',
  },
  {
    key: 'bookings.read',
    businessType: VENDOR,
    kind: 'seller',
    label: 'See bookings',
    description: 'Service bookings and the calendar, read only.',
    locationRule: 'unlocated',
  },
  {
    key: 'bookings.manage',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Handle bookings',
    description:
      'Confirm, cancel and complete bookings, propose a price, send a reminder, set availability and calendar settings.',
    locationRule: 'unlocated',
  },
  {
    key: 'listings.manage',
    businessType: VENDOR,
    kind: 'provider',
    label: 'Manage service listings',
    description: 'Create and edit service listings and the listing settings.',
    locationRule: 'unlocated',
  },
  {
    key: 'leads.read',
    businessType: VENDOR,
    kind: 'provider',
    label: 'See leads',
    description: 'Customers who asked for the contact details of a listing, and lead reports.',
    locationRule: 'unlocated',
  },
  {
    key: 'customers.read',
    businessType: VENDOR,
    kind: 'seller',
    label: 'See customers',
    description: 'The customer list of the business.',
    locationRule: 'filtered',
  },
  {
    // Owner decision 2026-11-27.
    key: 'customers.manage',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Manage customers',
    description: 'Tag customers with the shop’s flags and correct their names in the customer list.',
    locationRule: 'filtered',
  },
  {
    key: 'delivery.manage',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Manage delivery',
    description:
      'Delivery agency connections, the default agency, delivery terms, delivery-fee proposals, storage invoices and cash-on-delivery limits.',
  },
  {
    key: 'store.edit',
    businessType: VENDOR,
    kind: 'both',
    label: 'Edit the business page',
    description: 'Store page, branding, policies, opening hours and business addresses.',
  },
  {
    key: 'reviews.reply',
    businessType: VENDOR,
    kind: 'both',
    label: 'Read and answer reviews',
    description: 'Customer reviews and the replies to them.',
    locationRule: 'filtered',
  },
  {
    key: 'tickets.manage',
    businessType: VENDOR,
    kind: 'both',
    label: 'Handle support tickets',
    description: 'The support tickets of the business.',
    locationRule: 'filtered',
  },
  {
    key: 'analytics.read',
    businessType: VENDOR,
    kind: 'seller',
    label: 'See sales figures',
    description: 'Analytics — sales figures. Net money needs "See money" as well.',
    locationRule: 'filtered',
  },
  {
    key: 'money.read',
    businessType: VENDOR,
    kind: 'both',
    label: 'See money',
    description: 'Earnings, transactions, statements and the net-money figures in analytics.',
    financial: true,
  },
  {
    key: 'billing.manage',
    businessType: VENDOR,
    kind: 'both',
    label: 'Manage the plan',
    description: 'Plans, plan purchases and credit top-ups.',
    financial: true,
  },
  {
    key: 'payouts.request',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Request payouts',
    description:
      'Create or cancel a payout request. The money still goes only to the destination the owner set.',
    financial: true,
  },
  {
    key: 'team.manage',
    businessType: VENDOR,
    kind: 'both',
    label: 'Manage the team',
    description: 'Invite, change, suspend and remove team members and roles; see the activity log.',
    ownerOnly: true,
  },
  {
    key: 'payouts.setup',
    businessType: VENDOR,
    kind: 'both',
    label: 'Set where payouts go',
    description: 'The payout destination and method.',
    ownerOnly: true,
  },
  {
    key: 'kyc.manage',
    businessType: VENDOR,
    kind: 'both',
    label: 'Identity verification',
    description: 'Submit and manage the identity verification of the business.',
    ownerOnly: true,
  },
  {
    key: 'business.close',
    businessType: VENDOR,
    kind: 'both',
    label: 'Close the business',
    description: 'Confirm or decline a request to close the business.',
    ownerOnly: true,
  },
  {
    key: 'calendar.connect',
    businessType: VENDOR,
    kind: 'seller',
    label: 'Connect Google Calendar',
    description: 'Connect or disconnect the Google Calendar of the business.',
    ownerOnly: true,
  },
] as const satisfies readonly TeamPermissionEntry[];

// ─────────────────────────────────────────────────────────────────────────────
//  Agency
// ─────────────────────────────────────────────────────────────────────────────

export const AGENCY_PERMISSIONS = [
  {
    key: 'shipments.read',
    businessType: AGENCY,
    label: 'See deliveries',
    description: 'Delivery list and detail, with the region and depot filters.',
  },
  {
    key: 'shipments.dispatch',
    businessType: AGENCY,
    label: 'Dispatch deliveries',
    description:
      'Assign, reassign and bulk-assign deliveries, change their status, hand over, propose delivery fees.',
  },
  {
    key: 'tracking.view',
    businessType: AGENCY,
    label: 'See the live map',
    description: 'The live board showing where delivery agents are.',
  },
  {
    key: 'agents.read',
    businessType: AGENCY,
    label: 'See delivery agents',
    description: 'The roster of delivery agents and their contracts, read only.',
  },
  {
    key: 'agents.manage',
    businessType: AGENCY,
    label: 'Manage delivery agents',
    description: 'Contracts and their terms, the agent directory and contract requests.',
  },
  {
    key: 'inventory.manage',
    businessType: AGENCY,
    label: 'Manage depot stock',
    description: 'Depot stock, stock movements, stored products and stock requests.',
    locationScoped: true,
    locationRule: 'scoped',
  },
  {
    key: 'vendors.manage',
    businessType: AGENCY,
    label: 'Manage vendor connections',
    description: 'Connections with vendors and storage invoices.',
  },
  {
    key: 'magazin.edit',
    businessType: AGENCY,
    label: 'Edit the agency page',
    description: 'The agency profile, coverage and depots.',
  },
  {
    key: 'reviews.reply',
    businessType: AGENCY,
    label: 'Read and answer reviews',
    description: 'Customer reviews and the replies to them.',
  },
  {
    key: 'tickets.manage',
    businessType: AGENCY,
    label: 'Handle support tickets',
    description: 'The support tickets of the agency.',
  },
  {
    key: 'analytics.read',
    businessType: AGENCY,
    label: 'See activity figures',
    description: 'Analytics — delivery activity figures.',
  },
  {
    key: 'cod.manage',
    businessType: AGENCY,
    label: 'Manage cash on delivery',
    description: 'Cash-on-delivery deposits, remittances, the pool and limits.',
    financial: true,
  },
  {
    key: 'money.read',
    businessType: AGENCY,
    label: 'See money',
    description: 'Earnings, transactions and statements.',
    financial: true,
  },
  {
    key: 'billing.manage',
    businessType: AGENCY,
    label: 'Manage the plan',
    description: 'Plans, plan purchases and credit top-ups.',
    financial: true,
  },
  {
    key: 'payouts.request',
    businessType: AGENCY,
    label: 'Request payouts',
    description:
      'Create or cancel a payout request. The money still goes only to the destination the owner set.',
    financial: true,
  },
  {
    key: 'team.manage',
    businessType: AGENCY,
    label: 'Manage the team',
    description: 'Invite, change, suspend and remove team members and roles; see the activity log.',
    ownerOnly: true,
  },
  {
    key: 'payouts.setup',
    businessType: AGENCY,
    label: 'Set where payouts go',
    description: 'The payout destination and method.',
    ownerOnly: true,
  },
  {
    key: 'kyc.manage',
    businessType: AGENCY,
    label: 'Identity verification',
    description: 'Submit and manage the identity verification of the agency.',
    ownerOnly: true,
  },
  {
    key: 'business.close',
    businessType: AGENCY,
    label: 'Close the business',
    description: 'Confirm or decline a request to close the agency.',
    ownerOnly: true,
  },
] as const satisfies readonly TeamPermissionEntry[];

export type VendorPermissionKey = (typeof VENDOR_PERMISSIONS)[number]['key'];
export type AgencyPermissionKey = (typeof AGENCY_PERMISSIONS)[number]['key'];
export type TeamPermissionKey = VendorPermissionKey | AgencyPermissionKey;

const BY_TYPE: Record<TeamBusinessType, readonly TeamPermissionEntry[]> = Object.freeze({
  vendor: VENDOR_PERMISSIONS,
  agency: AGENCY_PERMISSIONS,
});

const INDEX: Record<TeamBusinessType, ReadonlyMap<string, TeamPermissionEntry>> = Object.freeze({
  vendor: new Map(VENDOR_PERMISSIONS.map((entry) => [entry.key, entry as TeamPermissionEntry])),
  agency: new Map(AGENCY_PERMISSIONS.map((entry) => [entry.key, entry as TeamPermissionEntry])),
});

/** Every entry of one business type, in display order. */
export function permissionsFor(businessType: TeamBusinessType): readonly TeamPermissionEntry[] {
  return BY_TYPE[businessType];
}

export function findPermission(
  businessType: TeamBusinessType,
  key: string,
): TeamPermissionEntry | undefined {
  return INDEX[businessType].get(key);
}

export function isPermissionKey(businessType: TeamBusinessType, key: string): boolean {
  return INDEX[businessType].has(key);
}

/**
 * Does this entry mean anything for this vendor kind? Agency entries carry no kind and always do.
 * `vendorKind` null/undefined (an agency, or a caller that does not know) keeps everything.
 */
export function permissionAppliesToKind(
  entry: TeamPermissionEntry,
  vendorKind: TeamVendorKind | null | undefined,
): boolean {
  if (entry.businessType !== 'vendor' || !vendorKind) return true;
  return entry.kind === undefined || entry.kind === 'both' || entry.kind === vendorKind;
}

/** The catalog an owner of this business sees on the team screen. */
export function grantablePermissionsFor(
  businessType: TeamBusinessType,
  vendorKind?: TeamVendorKind | null,
): TeamPermissionEntry[] {
  return permissionsFor(businessType).filter(
    (entry) => !entry.ownerOnly && permissionAppliesToKind(entry, vendorKind),
  );
}

/** What an OWNER session holds: every key of the business type (§ 3.6). */
export function ownerPermissions(businessType: TeamBusinessType): ReadonlySet<string> {
  return new Set(permissionsFor(businessType).map((entry) => entry.key));
}

/** A stored role assignment (`team_members.roles[]`). */
export type TeamRoleAssignment =
  | { kind: 'preset'; key: string }
  | { kind: 'custom'; role_id: string | { toString(): string } };

/** The slice of a `team_roles` row resolution needs. */
export interface CustomRolePermissions {
  _id?: string | { toString(): string };
  id?: string;
  permissions: readonly string[];
}

/**
 * Why a list of keys cannot be stored in a custom role, or `null` when it can.
 * `unknown` wins over `ownerOnly` so a typo is reported as a typo.
 */
export function customRoleViolation(
  businessType: TeamBusinessType,
  keys: readonly string[],
): { reason: 'unknown' | 'ownerOnly'; keys: string[] } | null {
  const unknown = keys.filter((key) => !isPermissionKey(businessType, key));
  if (unknown.length > 0) return { reason: 'unknown', keys: unknown };
  const ownerOnly = keys.filter((key) => findPermission(businessType, key)?.ownerOnly === true);
  if (ownerOnly.length > 0) return { reason: 'ownerOnly', keys: ownerOnly };
  return null;
}

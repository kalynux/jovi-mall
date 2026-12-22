import { TeamBusinessType, findPermission } from './team-permission.catalog';

/**
 * Notification topics for team members (TEAM-ACCOUNTS-PLAN § 3.4, owner D-3 / R5-5).
 *
 * A topic is one of today's preference groups — the keys of `preferences` on
 * `{vendor,agency}-notification-preference.model.ts` — plus ONE new vendor topic,
 * `orderPartCannotFulfil`. `test:team` reads both preference models as text and fails if a
 * group exists there and not here, so a new preference group cannot be forgotten.
 *
 * ── Topics work like permissions (D-3) ─────────────────────────────────────────
 *   - a member ALWAYS receives the topics their permissions cover (`coveredTopics`), for their
 *     locations — a member cannot opt out of what their role is for;
 *   - the owner can GIVE extra topics by name (`team_members.extra_topics`), including the
 *     financial ones (D-5: payout notifications are grantable by name);
 *   - the OWNER receives everything, exactly as today.
 *
 * ── `locationMatch` — which members of a topic a given event reaches ───────────
 *   `order_parts`  the locations of the order's parts: a member receives it when their scope
 *                  covers at least one of them;
 *   `unlocated`    the "online & services" bucket (bookings have no pickup address);
 *   `depot`        the agency depot the event is about;
 *   `none`         not location-limited: every member holding the topic.
 *
 * `requiresAllLocations` is the one exception to "at least one": `orderPartCannotFulfil` goes
 * to members whose scope covers ALL of the order's locations — the people able to act on the
 * whole order (cancel it, move the part).
 *
 * Owner-only, never fanned out: team events, identity-verification results, account and
 * security messages, and any situation that belongs to no topic.
 */
export type TopicLocationMatch = 'order_parts' | 'unlocated' | 'depot' | 'none';

export interface TeamNotificationTopic {
  key: string;
  businessType: TeamBusinessType;
  /** The catalog key whose holders are covered. */
  permission: string;
  locationMatch: TopicLocationMatch;
  /** Covered by a financial permission — never reaches a member through a preset. */
  financial?: true;
  /** The member's scope must cover every location of the order, not just one. */
  requiresAllLocations?: true;
  /** Introduced by team accounts (its preference key, default ON, was added in WP-9). */
  isNew?: true;
}

const V = 'vendor' as const;
const A = 'agency' as const;

export const VENDOR_NOTIFICATION_TOPICS: readonly TeamNotificationTopic[] = Object.freeze([
  { key: 'orderCreated', businessType: V, permission: 'orders.read', locationMatch: 'order_parts' },
  { key: 'orderCancelled', businessType: V, permission: 'orders.read', locationMatch: 'order_parts' },
  { key: 'paymentReceivedPartial', businessType: V, permission: 'orders.read', locationMatch: 'order_parts' },
  { key: 'paymentReceivedFull', businessType: V, permission: 'orders.read', locationMatch: 'order_parts' },
  { key: 'shipmentRejected', businessType: V, permission: 'orders.manage', locationMatch: 'order_parts' },
  {
    key: 'orderPartCannotFulfil',
    businessType: V,
    permission: 'orders.manage',
    locationMatch: 'order_parts',
    requiresAllLocations: true,
    isNew: true,
  },
  { key: 'bookingCreated', businessType: V, permission: 'bookings.read', locationMatch: 'unlocated' },
  { key: 'bookingCancelled', businessType: V, permission: 'bookings.read', locationMatch: 'unlocated' },
  { key: 'bookingRescheduled', businessType: V, permission: 'bookings.read', locationMatch: 'unlocated' },
  // Owner decision O-19 (2026-11-29): a PROVIDER's service-listing news — approved, rejected,
  // paused, live again, video gone, a new listing review — reaches staff who manage listings.
  // Listings have no pickup address, so they follow the "online & services" bucket (Q-2).
  // Its preference key (default ON) arrived with it, so it is a preference group like the rest.
  { key: 'listingUpdates', businessType: V, permission: 'listings.manage', locationMatch: 'unlocated' },
  { key: 'connectionUpdated', businessType: V, permission: 'delivery.manage', locationMatch: 'none' },
  // Fee proposals are about ONE order's delivery, so they follow that order's locations.
  { key: 'deliveryFeeProposals', businessType: V, permission: 'delivery.manage', locationMatch: 'order_parts' },
  { key: 'codLimitUpdates', businessType: V, permission: 'delivery.manage', locationMatch: 'none' },
  { key: 'agencyStorageUpdates', businessType: V, permission: 'inventory.manage', locationMatch: 'depot' },
  // The media-file quota — shares only the word "storage" with the topic above.
  { key: 'storageAlert', businessType: V, permission: 'catalog.manage', locationMatch: 'none' },
  { key: 'payoutUpdates', businessType: V, permission: 'payouts.request', locationMatch: 'none', financial: true },
  { key: 'planUpdates', businessType: V, permission: 'billing.manage', locationMatch: 'none', financial: true },
]);

export const AGENCY_NOTIFICATION_TOPICS: readonly TeamNotificationTopic[] = Object.freeze([
  { key: 'shipmentAssigned', businessType: A, permission: 'shipments.read', locationMatch: 'none' },
  { key: 'deliveryFeeProposals', businessType: A, permission: 'shipments.dispatch', locationMatch: 'none' },
  { key: 'connectionUpdated', businessType: A, permission: 'vendors.manage', locationMatch: 'none' },
  { key: 'contractUpdated', businessType: A, permission: 'agents.manage', locationMatch: 'none' },
  { key: 'stockRequestUpdates', businessType: A, permission: 'inventory.manage', locationMatch: 'depot' },
  { key: 'codDepositUpdates', businessType: A, permission: 'cod.manage', locationMatch: 'none', financial: true },
  { key: 'codLimitUpdates', businessType: A, permission: 'cod.manage', locationMatch: 'none', financial: true },
  { key: 'storageAlert', businessType: A, permission: 'magazin.edit', locationMatch: 'none' },
  { key: 'payoutUpdates', businessType: A, permission: 'payouts.request', locationMatch: 'none', financial: true },
  { key: 'planUpdates', businessType: A, permission: 'billing.manage', locationMatch: 'none', financial: true },
]);

const TOPICS: Record<TeamBusinessType, readonly TeamNotificationTopic[]> = Object.freeze({
  vendor: VENDOR_NOTIFICATION_TOPICS,
  agency: AGENCY_NOTIFICATION_TOPICS,
});

export function topicsFor(businessType: TeamBusinessType): readonly TeamNotificationTopic[] {
  return TOPICS[businessType];
}

export function findTopic(businessType: TeamBusinessType, key: string): TeamNotificationTopic | undefined {
  return TOPICS[businessType].find((topic) => topic.key === key);
}

export function isTopicKey(businessType: TeamBusinessType, key: string): boolean {
  return findTopic(businessType, key) !== undefined;
}

/** What an OWNER session holds: every topic of the business type. */
export function ownerTopics(businessType: TeamBusinessType): ReadonlySet<string> {
  return new Set(TOPICS[businessType].map((topic) => topic.key));
}

/** The topics a set of permissions covers — the ones a member receives without being asked. */
export function coveredTopics(
  permissions: ReadonlySet<string> | readonly string[],
  businessType: TeamBusinessType,
): ReadonlySet<string> {
  const held = permissions instanceof Set ? permissions : new Set(permissions as readonly string[]);
  const covered = new Set<string>();
  for (const topic of TOPICS[businessType]) {
    if (held.has(topic.permission)) covered.add(topic.key);
  }
  return covered;
}

/**
 * Everything a member receives: covered ∪ extra. An extra topic that is not in the catalog of
 * this business type is ignored (a topic retired later must not break a stored row).
 */
export function memberTopics(
  permissions: ReadonlySet<string> | readonly string[],
  extraTopics: readonly string[] | null | undefined,
  businessType: TeamBusinessType,
): ReadonlySet<string> {
  const topics = new Set(coveredTopics(permissions, businessType));
  for (const key of extraTopics ?? []) {
    if (isTopicKey(businessType, key)) topics.add(key);
  }
  return topics;
}

/** Catalog integrity, for `test:team`: topics naming a permission that does not exist. */
export function topicsWithUnknownPermission(): TeamNotificationTopic[] {
  return [...VENDOR_NOTIFICATION_TOPICS, ...AGENCY_NOTIFICATION_TOPICS].filter(
    (topic) => findPermission(topic.businessType, topic.permission) === undefined,
  );
}

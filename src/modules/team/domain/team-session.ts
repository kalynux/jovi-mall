import { ALL_LOCATIONS_SCOPE, IdLike, LocationRef, TeamScope } from './team-scope.types';
import { isTeamBusinessType } from './team-permission.catalog';

/**
 * A staff session, the pure half (TEAM-ACCOUNTS-PLAN § WP-5). No Mongo, no Express.
 *
 * A staff token carries `tm` — a `team_members._id`. The row IS the access: `requireAuth` and
 * the refresh rotation load it on every use, so suspending or removing someone takes effect on
 * their NEXT request with no token blacklist. This file decides what a loaded row means; the
 * loading is `services/team-session.service.ts`.
 */

/** The slice of a `team_members` row the verdict needs. */
export interface TeamSessionRowFacts {
  user_id: IdLike | null;
  business_type: string;
  status: string;
}

/**
 * Why a `tm` claim may not be used, or `'ok'`.
 *
 *   - `invalid`   → `401 AUTH_TEAM_SESSION_INVALID`: no such row, a row of somebody else, a row of
 *                   the other business type than the token's `role`, or a row still `invited`
 *                   (an invitation is not a seat — nobody can hold a token for one).
 *   - `suspended` → `403 AUTH_TEAM_MEMBER_SUSPENDED`.
 *   - `removed`   → `403 AUTH_TEAM_MEMBER_REMOVED`.
 *
 * ⚠ The ownership checks come FIRST. A removed row of another person must answer `invalid`,
 * never `removed` — the second would confirm to a forger that the id names a real staff row.
 */
export type TeamSessionVerdict = 'ok' | 'invalid' | 'suspended' | 'removed';

export function teamSessionVerdict(
  row: TeamSessionRowFacts | null | undefined,
  userId: IdLike,
  role: string,
): TeamSessionVerdict {
  if (!row) return 'invalid';
  if (row.user_id === null || row.user_id === undefined || String(row.user_id) !== String(userId)) return 'invalid';
  if (!isTeamBusinessType(role) || row.business_type !== role) return 'invalid';
  switch (row.status) {
    case 'active':
      return 'ok';
    case 'suspended':
      return 'suspended';
    case 'removed':
      return 'removed';
    default:
      // `invited` and anything unknown: there is no seat behind this id.
      return 'invalid';
  }
}

/** A `tm` claim is well-formed only as a 24-hex ObjectId string. */
export function isWellFormedTeamClaim(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

/** The stored scope sub-document, as `TeamScope` (ids stay as stored; compare with `String()`). */
export function scopeFromRow(scope: {
  all?: boolean;
  locations?: ReadonlyArray<{ kind: string; id: IdLike; agency_id?: IdLike | null }>;
  include_unlocated?: boolean;
} | null | undefined): TeamScope {
  if (!scope || scope.all === true) return ALL_LOCATIONS_SCOPE;
  const locations: LocationRef[] = [];
  for (const location of scope.locations ?? []) {
    if (location.kind === 'vendor_address') {
      locations.push({ kind: 'vendor_address', id: location.id });
    } else if (location.kind === 'agency_depot' && location.agency_id) {
      locations.push({ kind: 'agency_depot', id: location.id, agency_id: location.agency_id });
    }
  }
  return { all: false, locations, include_unlocated: scope.include_unlocated === true };
}

/** A scope as plain JSON (ids as strings) — `GET /api/me/team-context`. */
export function scopeToJson(scope: TeamScope): {
  all: boolean;
  locations: Array<{ kind: string; id: string; agencyId?: string }>;
  includeUnlocated: boolean;
} {
  return {
    all: scope.all,
    locations: scope.all
      ? []
      : scope.locations.map((location) =>
          location.kind === 'agency_depot'
            ? { kind: location.kind, id: String(location.id), agencyId: String(location.agency_id) }
            : { kind: location.kind, id: String(location.id) },
        ),
    includeUnlocated: scope.all ? true : scope.include_unlocated,
  };
}

/**
 * The business profile as a STAFF session is shown it, wherever an auth response echoes
 * `role_entity` (login, `auth/me`, `auth-me`, the workspace endpoints).
 *
 * An owner's response carries the vendor / agency document unchanged — that is today's
 * contract. A staff member is a different person, so two fields that belong to the owner alone
 * are taken out:
 *
 *   - `payout_details` — where the business's money goes. Payout setup is owner-only (D-5) and
 *     never in a preset; echoing the destination in every sign-in response would hand it to every
 *     staff member regardless of what they were granted.
 *   - `kyc_details` — the owner's identity verification (`kyc.manage` is owner-only), including
 *     a national identity number. Reduced to the two verdict fields a dashboard badge reads.
 *
 * Everything else is kept so a dashboard that renders `role_entity` today keeps rendering it.
 */
export function staffRoleEntityView(entity: unknown): Record<string, unknown> | null {
  if (!entity || typeof entity !== 'object') return null;
  const source = entity as { toJSON?: () => unknown; toObject?: () => unknown };
  const plain = (typeof source.toJSON === 'function'
    ? source.toJSON()
    : typeof source.toObject === 'function'
      ? source.toObject()
      : { ...(entity as Record<string, unknown>) }) as Record<string, unknown>;

  const view: Record<string, unknown> = { ...plain };
  delete view.payout_details;
  const kyc = plain.kyc_details as { status?: unknown; legit_verified?: unknown } | null | undefined;
  view.kyc_details = kyc ? { status: kyc.status ?? null, legit_verified: kyc.legit_verified === true } : null;
  return view;
}

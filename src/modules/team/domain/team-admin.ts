import type { ReinstateVerdict } from './team-invitation';

/**
 * The ADMINISTRATOR's team verbs — the pure rules (TEAM-ACCOUNTS-PLAN § WP-12).
 *
 * wi-admin suspends, reinstates and removes one staff member through
 * `POST /api/internal/admin/team-members/:id/{suspend,reinstate,remove}`. Those routes call the
 * SAME `TeamManagementService` methods as the owner's verbs, with an administrator actor; what
 * differs is decided here, so `test:team-admin` can pin it DB-free:
 *
 *   suspend    writes `suspended_reason: 'admin'` (the owner's writes `'owner'`)
 *   reinstate  lifts ONLY an administrator's suspension. An owner's or a plan-quota one is not
 *              the administrator's to lift — `409 TEAM_MEMBER_STATUS_CONFLICT`, exactly as the
 *              owner may not lift an administrator's (`ownerReinstateVerdict`)
 *   remove     writes `ended_reason: 'admin_removed'` (the owner's writes `'removed_by_owner'`)
 *
 * Every history row carries `actor_source: 'admin'`, the administrator's id (a wi-admin
 * `admin_accounts._id`, which resolves to nothing in this database) and a NAME SNAPSHOT — the
 * `X-Actor-Name` header — because that id can never be looked up here (`actor-source.types.ts`).
 */

/** Who performs a member transition. The owner's path passes nothing and is unchanged. */
export type TeamVerbActorKind = 'owner' | 'admin';

/** The administrator behind an internal-admin call (`actorFromRequest` on that door). */
export interface AdminTeamActor {
  /** `X-Actor-Id` — a wi-admin `admin_accounts._id`. */
  userId: string;
  /** `X-Actor-Name` snapshot (null when wi-admin sent none). */
  name: string | null;
}

/** The actor stamp + history-row actor of an administrator. */
export function adminActorRef(admin: AdminTeamActor): { userId: string; source: 'admin'; name: string | null } {
  return { userId: admin.userId, source: 'admin', name: admin.name ?? null };
}

/** `suspended_reason` written by a suspension. */
export function suspensionReasonOf(by: TeamVerbActorKind): 'owner' | 'admin' {
  return by === 'admin' ? 'admin' : 'owner';
}

/** `ended_reason` written by a removal. */
export function removalReasonOf(by: TeamVerbActorKind): 'removed_by_owner' | 'admin_removed' {
  return by === 'admin' ? 'admin_removed' : 'removed_by_owner';
}

/** The `viewer.revoked` reason of a suspension / removal (stored on the outbox row only). */
export function revocationReasonOf(by: TeamVerbActorKind, verb: 'suspend' | 'remove'): 'owner' | 'admin' | 'removed' {
  if (by === 'admin') return 'admin';
  return verb === 'suspend' ? 'owner' : 'removed';
}

/**
 * Whose suspension may an ADMINISTRATOR lift? Only an administrator's. The owner lifts their own
 * from the team screen, and a plan-quota suspension returns when the plan allows it (WP-3) — an
 * administrator lifting either would undo somebody else's decision behind their back.
 */
export function adminReinstateVerdict(row: { status: string; suspended_reason?: string | null }): ReinstateVerdict {
  if (row.status === 'suspended' && row.suspended_reason === 'admin') return { ok: true };
  return { ok: false, status: row.status, suspendedReason: row.suspended_reason ?? null };
}

/** The bounds of an administrator's reason (required on all three verbs). */
export const ADMIN_TEAM_REASON_MIN = 3;
export const ADMIN_TEAM_REASON_MAX = 500;

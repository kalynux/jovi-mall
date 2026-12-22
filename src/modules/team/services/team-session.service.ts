import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { VendorRepository } from '../../vendors/vendor.repository';
import { DeliveryAgencyRepository } from '../../delivery/delivery-agency.repository';
import { vendorKindOf } from '../../vendors/domain/vendor-kind';
import { ITeamMember } from '../models/team-member.model';
import { ITeamRole } from '../models/team-role.model';
import { teamMemberRepository } from '../repositories/team-member.repository';
import { teamRoleRepository } from '../repositories/team-role.repository';
import { UserModel } from '../../users/user.model';
import { TeamBusinessType, TeamRoleAssignment } from '../domain/team-permission.catalog';
import { resolvePermissions } from '../domain/team-presets';
import { memberTopics } from '../domain/team-notification-topics';
import { TeamContext } from '../domain/team-context.types';
import { isWellFormedTeamClaim, scopeFromRow, teamSessionVerdict } from '../domain/team-session';

/**
 * Resolve a staff session's `tm` claim to the row, the business and the request's
 * `TeamContext` (TEAM-ACCOUNTS-PLAN § WP-5).
 *
 * Two callers, and they are the two credential paths every session already passes through:
 *
 *   - `requireAuth`, on EVERY request — what makes a suspension or removal effective on the
 *     member's next request;
 *   - `AuthService.rotateRefreshToken` — the 30-day eviction point. Without it a removed member's
 *     refresh cookie keeps minting access tokens that `requireAuth` then refuses one by one.
 *
 * ⚠ Not exported from the team barrel, deliberately: the barrel sits under `requireAuth` and must
 * stay services-free (see `modules/team/index.ts`). Import this file directly. It imports no
 * `AuthService`, so it cannot close the circular-import loop the barrel warns about.
 *
 * Cost on a staff request: the row (by `_id`), the business (by `_id`), its owner's status (by
 * `_id`, O-26), and — only when the member holds a custom role — one `find` for the custom roles.
 * An owner request pays nothing.
 */

export interface ResolvedTeamSession {
  member: ITeamMember;
  /** The vendor / agency profile the member acts for, or null when it no longer exists. */
  business: unknown | null;
  customRoles: ITeamRole[];
  context: TeamContext;
}

/**
 * `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'business_unavailable' }` — the business's OWNER is
 * suspended (owner decision O-26). The same refusal on every path: a request, a refresh, a
 * sign-in into the workspace, the workspace list's choice.
 */
export function businessUnavailableError(): ReturnType<typeof createAppError> {
  return createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403, 'This business is unavailable right now', {
    hint: 'business_unavailable',
  });
}

const vendorRepo = new VendorRepository();
const agencyRepo = new DeliveryAgencyRepository();

/** The custom-role ids named by a member's assignments. */
export function customRoleIdsOf(roles: ReadonlyArray<{ kind: string; role_id?: unknown }>): string[] {
  return roles
    .filter((role) => role.kind === 'custom' && role.role_id !== null && role.role_id !== undefined)
    .map((role) => String(role.role_id));
}

/** The stored assignments in the shape `resolvePermissions` / `roleLabels` read. */
export function assignmentsOf(roles: ITeamMember['roles']): TeamRoleAssignment[] {
  const out: TeamRoleAssignment[] = [];
  for (const role of roles ?? []) {
    if (role.kind === 'preset' && role.key) out.push({ kind: 'preset', key: role.key });
    else if (role.kind === 'custom' && role.role_id) out.push({ kind: 'custom', role_id: role.role_id });
  }
  return out;
}

export class TeamSessionService {
  /**
   * Load and judge a `tm` claim for this user and token role. Throws the § 3.7 codes:
   * `401 AUTH_TEAM_SESSION_INVALID`, `403 AUTH_TEAM_MEMBER_SUSPENDED`, `403 AUTH_TEAM_MEMBER_REMOVED`.
   *
   * Also `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'business_unavailable' }` when the business's
   * OWNER is suspended (O-26) — the one business fact judged here, because an owner session never
   * meets it: the owner's own suspension refuses the owner at `requireAuth` already.
   *
   * It does NOT judge the business beyond that — the caller applies the SAME entity checks
   * an owner session meets (missing profile, closed role, suspended vendor), so a staff session
   * can never be more permissive than its owner's.
   */
  async resolve(userId: string, role: string, tm: unknown): Promise<ResolvedTeamSession> {
    if (!isWellFormedTeamClaim(tm)) {
      throw createAppError(ERROR_CODES.AUTH_TEAM_SESSION_INVALID, 401);
    }

    const member = await teamMemberRepository.findById(tm);
    const verdict = teamSessionVerdict(member, userId, role);
    if (verdict === 'invalid') throw createAppError(ERROR_CODES.AUTH_TEAM_SESSION_INVALID, 401);
    if (verdict === 'suspended') throw createAppError(ERROR_CODES.AUTH_TEAM_MEMBER_SUSPENDED, 403);
    if (verdict === 'removed') throw createAppError(ERROR_CODES.AUTH_TEAM_MEMBER_REMOVED, 403);

    const row = member as ITeamMember;
    const businessType = row.business_type as TeamBusinessType;
    const businessId = String(row.business_id);

    const business = businessType === 'vendor'
      ? await vendorRepo.findById(businessId)
      : await agencyRepo.findById(businessId);

    // Owner decision O-26: a suspended OWNER locks the whole team out until reinstated. Their
    // personal account is the one `users` row behind the business; a missing row is left to the
    // entity checks (the owner cannot sign in either way). One indexed read by `_id`.
    const ownerId = (business as { user_id?: unknown } | null)?.user_id;
    if (ownerId) {
      const owner = await UserModel.findById(ownerId).select('status').lean<{ status?: string }>().exec();
      if (owner && owner.status !== 'active') throw businessUnavailableError();
    }

    const customIds = customRoleIdsOf(row.roles);
    const customRoles = customIds.length > 0
      ? await teamRoleRepository.findByIds(businessType, businessId, customIds)
      : [];

    const permissions = resolvePermissions(
      assignmentsOf(row.roles),
      customRoles.map((custom) => ({ _id: custom._id, permissions: custom.permissions })),
      businessType,
      businessType === 'vendor' ? vendorKindOf(business as { kind?: unknown } | null) : null,
    );

    const context: TeamContext = Object.freeze({
      isOwner: false,
      memberId: String(row._id),
      permissions,
      scope: scopeFromRow(row.scope),
      topics: memberTopics(permissions, row.extra_topics, businessType),
    });

    return { member: row, business, customRoles, context };
  }
}

export const teamSessionService = new TeamSessionService();

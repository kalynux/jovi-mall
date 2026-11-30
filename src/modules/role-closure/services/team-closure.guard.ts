import { ClientSession } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { teamMemberRepository } from '../../team/repositories/team-member.repository';
import type { TeamBusinessType } from '../../team/domain/team-permission.catalog';
import { VendorModel } from '../../vendors/vendor.model';
import { DeliveryAgencyModel } from '../../delivery/delivery-agency.model';
import { ClosableRole } from '../role-closure.types';

/**
 * A business cannot close while it still has staff (TEAM-ACCOUNTS-PLAN D-8 / Q-9, WP-11b).
 *
 * "Staff" is every `team_members` row that is `active`, `suspended`, or a LIVE invitation —
 * `teamMemberRepository.countRemaining`, the same filter the seat count and the roster use. An
 * expired invitation does not count: nobody can accept it any more, so it must not hold a
 * business open.
 *
 * ── Why a refusal, not a cascade ───────────────────────────────────────────────
 * Closing the business would otherwise have to end every staff seat on the owner's behalf. The
 * owner decided (D-8) that they do that themselves, one by one, from the team screen — so every
 * staff member is told the normal way and the owner sees who still had access.
 *
 * ── Two refusals, one per closure path (O-21) ──────────────────────────────────
 *   role closure  a BLOCKER, like every other "settle this first": `team_members` with `count`,
 *                 listed by `RoleClosureBlockersService` at request, at confirm and on the user's
 *                 closure screen, refused as `422 ROLE_CLOSURE_BLOCKED` with `details.blockers`.
 *                 The confirm ALSO re-counts inside its transaction (an invitation can land between
 *                 the blocker read and the write — the WP-4 guard reads outside any transaction)
 *                 and refuses with the same code and the same blocker shape (`roleTeamBlocked`).
 *   account       `409 TEAM_MEMBERS_REMAIN`, `details: { members }`: an owner closing their own
 *   closure       account (`AccountClosureService`), keyed on the business PROFILES the account
 *                 owns rather than on `users.roles`. Account closure has no blocker list.
 */

/** The team business type a closable role owns, or null (customers and agents have no staff). */
export function teamBusinessTypeOfRole(role: ClosableRole): TeamBusinessType | null {
  if (role === 'vendor') return 'vendor';
  if (role === 'agency') return 'agency';
  return null;
}

/** `409 TEAM_MEMBERS_REMAIN` with the count, or nothing. Pure, for the suites. */
export function teamMembersRemainError(members: number) {
  return members > 0
    ? createAppError(ERROR_CODES.TEAM_MEMBERS_REMAIN, 409, undefined, { members })
    : null;
}

/** Refuse while the business has any active, suspended or live-invited row. */
export async function assertNoTeamRemains(
  businessType: TeamBusinessType,
  businessId: string,
  now: Date,
  session?: ClientSession,
): Promise<void> {
  const members = await countTeamRemaining(businessType, businessId, now, session);
  const error = teamMembersRemainError(members);
  if (error) throw error;
}

/** Active + suspended + live-invited rows of one business — the `team_members` blocker's count. */
export async function countTeamRemaining(
  businessType: TeamBusinessType,
  businessId: string,
  now: Date,
  session?: ClientSession,
): Promise<number> {
  return await teamMemberRepository.countRemaining(businessType, businessId, now, session);
}

/**
 * The role-closure refusal for staff, as the blocker list renders it:
 * `422 ROLE_CLOSURE_BLOCKED`, `details: { role, blockers: [{ code: 'team_members', count }] }`.
 * Null with no staff. Pure, for the suites.
 */
export function roleTeamBlockedError(role: ClosableRole, count: number) {
  return count > 0
    ? createAppError(ERROR_CODES.ROLE_CLOSURE_BLOCKED, 422, undefined, {
      role,
      blockers: [{ code: 'team_members', count }],
    })
    : null;
}

/**
 * The confirm's in-transaction re-count for a closable role: a no-op for `customer` and `agent`.
 * Throws `roleTeamBlockedError` — the same refusal the blocker list gives before it.
 */
export async function assertRoleTeamEmptyInSession(
  role: ClosableRole,
  roleEntityId: string,
  now: Date,
  session: ClientSession,
): Promise<void> {
  const businessType = teamBusinessTypeOfRole(role);
  if (!businessType) return;
  const error = roleTeamBlockedError(role, await countTeamRemaining(businessType, roleEntityId, now, session));
  if (error) throw error;
}

/**
 * Every business the account OWNS that is not already closed — by profile, not by
 * `users.roles`, so an account whose role list and profiles disagree is still covered.
 */
export async function ownedOpenBusinesses(userId: string): Promise<Array<{ businessType: TeamBusinessType; businessId: string }>> {
  const [vendor, agency] = await Promise.all([
    VendorModel.findOne({ user_id: userId, closed_at: null }).select('_id').lean<{ _id: unknown }>().exec(),
    DeliveryAgencyModel.findOne({ user_id: userId, closed_at: null }).select('_id').lean<{ _id: unknown }>().exec(),
  ]);
  const owned: Array<{ businessType: TeamBusinessType; businessId: string }> = [];
  if (vendor) owned.push({ businessType: 'vendor', businessId: String(vendor._id) });
  if (agency) owned.push({ businessType: 'agency', businessId: String(agency._id) });
  return owned;
}

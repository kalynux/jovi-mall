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
 * staff member is told the normal way and the owner sees who still had access. The refusal is
 * `409 TEAM_MEMBERS_REMAIN` with `details: { members }`; 409 is `conflict`, so the boundary
 * keeps the details on both doors (`/api/me/closure-request/confirm` and wi-admin's
 * `/api/internal/admin/users/:userId/roles/:role/closure`).
 *
 * ── Where it runs ──────────────────────────────────────────────────────────────
 *   role closure  `request` (so the administrator learns now) AND `confirm` (an invitation can
 *                 be sent between the two — the WP-4 guard refuses invitations while a request
 *                 is pending, but it reads outside any transaction). The confirm checks once
 *                 before it starts and again INSIDE its transaction, in the session.
 *   account       an owner closing their own account (`AccountClosureService`), keyed on the
 *   closure       business PROFILES the account owns rather than on `users.roles`.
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
  const members = await teamMemberRepository.countRemaining(businessType, businessId, now, session);
  const error = teamMembersRemainError(members);
  if (error) throw error;
}

/** The same check for a closable role: a no-op for `customer` and `agent`. */
export async function assertRoleHasNoTeam(
  role: ClosableRole,
  roleEntityId: string,
  now: Date,
  session?: ClientSession,
): Promise<void> {
  const businessType = teamBusinessTypeOfRole(role);
  if (businessType) await assertNoTeamRemains(businessType, roleEntityId, now, session);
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

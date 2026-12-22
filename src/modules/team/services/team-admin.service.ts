import { Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { VendorModel } from '../../vendors/vendor.model';
import { DeliveryAgencyModel } from '../../delivery/delivery-agency.model';
import { vendorKindOf } from '../../vendors/domain/vendor-kind';
import { teamMemberRepository } from '../repositories/team-member.repository';
import { AdminTeamActor } from '../domain/team-admin';
import { MemberView } from '../domain/team-member-view';
import { TeamOwnerContext, teamManagementService } from './team-management.service';

/**
 * The administrator's three team verbs (TEAM-ACCOUNTS-PLAN § WP-12), behind
 * `POST /api/internal/admin/team-members/:id/{suspend,reinstate,remove}`.
 *
 * ── No second implementation ────────────────────────────────────────────────────
 * Each verb resolves the member's BUSINESS into the same `TeamOwnerContext` the owner's routes
 * build from their session, then calls the owner's method on `teamManagementService` with an
 * administrator actor. So the transaction, the `team_member_events` row, the compare-and-set, the
 * seat rule on reinstate, `viewer.revoked` (agency staff) and `quota.capacity_freed` (remove) are
 * the owner path's, line for line; only the reason codes and the actor differ
 * (`domain/team-admin.ts`).
 *
 * The path names a member, not a business: an administrator acts from the person or the business
 * detail in wi-admin, and the row itself says which business it belongs to. A business profile
 * that no longer exists does not block the verb — the context is built from the row, and the
 * owner's id is only informational on these three paths.
 */
export class TeamAdminService {
  async suspend(memberId: string, reason: string, admin: AdminTeamActor): Promise<MemberView> {
    const ctx = await this.contextOf(memberId);
    return await teamManagementService.suspend(ctx, memberId, reason, admin);
  }

  async reinstate(memberId: string, reason: string, admin: AdminTeamActor): Promise<MemberView> {
    const ctx = await this.contextOf(memberId);
    return await teamManagementService.reinstate(ctx, memberId, admin, reason);
  }

  async remove(memberId: string, reason: string, admin: AdminTeamActor): Promise<MemberView> {
    const ctx = await this.contextOf(memberId);
    return await teamManagementService.remove(ctx, memberId, reason, admin);
  }

  /** The member's business as an owner context (404 `TEAM_MEMBER_NOT_FOUND` for an unknown id). */
  private async contextOf(memberId: string): Promise<TeamOwnerContext> {
    const row = await teamMemberRepository.findById(memberId);
    if (!row) throw createAppError(ERROR_CODES.TEAM_MEMBER_NOT_FOUND, 404);
    const businessId = String(row.business_id);

    if (row.business_type === 'vendor') {
      const vendor = await VendorModel.findById(businessId).select('user_id kind').lean<{ user_id?: Types.ObjectId; kind?: unknown }>();
      return {
        businessType: 'vendor',
        businessId,
        ownerUserId: vendor?.user_id ? String(vendor.user_id) : '',
        ownerLogin: {},
        vendorKind: vendorKindOf(vendor ?? null),
      };
    }
    const agency = await DeliveryAgencyModel.findById(businessId).select('user_id').lean<{ user_id?: Types.ObjectId }>();
    return {
      businessType: 'agency',
      businessId,
      ownerUserId: agency?.user_id ? String(agency.user_id) : '',
      ownerLogin: {},
      vendorKind: null,
    };
  }
}

export const teamAdminService = new TeamAdminService();

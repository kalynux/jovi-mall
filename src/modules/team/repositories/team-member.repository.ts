import { ClientSession, FilterQuery, Types } from 'mongoose';
import {
  ITeamMember,
  REMAINING_TEAM_MEMBER_STATUSES,
  TeamMemberModel,
  TeamMemberStatus,
} from '../models/team-member.model';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { actorStampOrCleared } from '../../../core/types/actor-source.types';

/**
 * Reads of `team_members`, plus the two counting rules everything else depends on.
 *
 * ── Writes are added by the work package that owns them ─────────────────────────
 * Every status transition is a compare-and-set on the current status and writes its
 * `team_member_events` row in the same transaction; those methods arrive with the team API
 * (WP-4), not here. What lives here is what several packages read.
 *
 * ── "Live invitation" has ONE definition ────────────────────────────────────────
 * `status: 'invited'` AND `invite.expires_at > now`. Invitations expire lazily, so a row can
 * say `invited` long after it stopped counting. Use {@link liveInvitationFilter} rather than
 * re-deriving it: the seat count, the closure guard and the roster must agree.
 */
export function liveInvitationFilter(now: Date): FilterQuery<ITeamMember> {
  return { status: 'invited', 'invite.expires_at': { $gt: now } };
}

const businessFilter = (businessType: TeamBusinessType, businessId: string): FilterQuery<ITeamMember> => ({
  business_type: businessType,
  business_id: new Types.ObjectId(businessId),
});

export interface TeamSeatUsage {
  /** Active + suspended members. */
  members: number;
  /** Invitations that have not expired. */
  pendingInvites: number;
  /** What the plan limit is compared against (D-4/Q-7: pending invitations count). */
  used: number;
}

export class TeamMemberRepository {
  async findById(memberId: string, session?: ClientSession): Promise<ITeamMember | null> {
    if (!Types.ObjectId.isValid(memberId)) return null;
    return await TeamMemberModel.findById(memberId).session(session ?? null).exec();
  }

  /** One member of one business — the lookup every owner verb starts with (404 on a miss). */
  async findInBusiness(
    businessType: TeamBusinessType,
    businessId: string,
    memberId: string,
    session?: ClientSession,
  ): Promise<ITeamMember | null> {
    if (!Types.ObjectId.isValid(memberId) || !Types.ObjectId.isValid(businessId)) return null;
    return await TeamMemberModel.findOne({ _id: memberId, ...businessFilter(businessType, businessId) })
      .session(session ?? null)
      .exec();
  }

  /** A person's rows in the given statuses — the workspace list and account closure. */
  async listForUser(userId: string, statuses: readonly TeamMemberStatus[]): Promise<ITeamMember[]> {
    if (!Types.ObjectId.isValid(userId)) return [];
    return await TeamMemberModel.find({ user_id: userId, status: { $in: statuses } })
      .sort({ joined_at: 1 })
      .exec();
  }

  /** The row holding this person's seat in this business (active or suspended), if any. */
  async findSeat(
    businessType: TeamBusinessType,
    businessId: string,
    userId: string,
    session?: ClientSession,
  ): Promise<ITeamMember | null> {
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(businessId)) return null;
    return await TeamMemberModel.findOne({
      ...businessFilter(businessType, businessId),
      user_id: userId,
      is_member: true,
    })
      .session(session ?? null)
      .exec();
  }

  /** Seats in use: members holding a seat plus invitations that are still live. */
  async countSeats(
    businessType: TeamBusinessType,
    businessId: string,
    now: Date,
    session?: ClientSession,
  ): Promise<TeamSeatUsage> {
    const base = businessFilter(businessType, businessId);
    const [members, pendingInvites] = await Promise.all([
      TeamMemberModel.countDocuments({ ...base, is_member: true }).session(session ?? null).exec(),
      TeamMemberModel.countDocuments({ ...base, ...liveInvitationFilter(now) }).session(session ?? null).exec(),
    ]);
    return { members, pendingInvites, used: members + pendingInvites };
  }

  /**
   * Does this business still have staff — active, suspended, or validly invited?
   * The closure guard (D-8/Q-9). An EXPIRED invitation does not count: it can no longer be
   * accepted, so it must not hold a business open.
   */
  async countRemaining(
    businessType: TeamBusinessType,
    businessId: string,
    now: Date,
    session?: ClientSession,
  ): Promise<number> {
    return await TeamMemberModel.countDocuments({
      ...businessFilter(businessType, businessId),
      $or: [{ is_member: true }, liveInvitationFilter(now)],
    })
      .session(session ?? null)
      .exec();
  }

  /** Every non-removed row of a business — the roster, and scope checks on a location delete. */
  async listRemaining(
    businessType: TeamBusinessType,
    businessId: string,
    session?: ClientSession,
  ): Promise<ITeamMember[]> {
    return await TeamMemberModel.find({
      ...businessFilter(businessType, businessId),
      status: { $in: REMAINING_TEAM_MEMBER_STATUSES },
    })
      .sort({ joined_at: 1, created_at: 1 })
      .session(session ?? null)
      .exec();
  }

  /** Active members of a business — the notification fan-out reads this. */
  async listActive(businessType: TeamBusinessType, businessId: string): Promise<ITeamMember[]> {
    if (!Types.ObjectId.isValid(businessId)) return [];
    return await TeamMemberModel.find({ ...businessFilter(businessType, businessId), status: 'active' })
      .sort({ joined_at: 1 })
      .exec();
  }

  // ── Plan quota (TEAM-ACCOUNTS-PLAN WP-3) ────────────────────────────────────────
  //
  // The seat step of `PlanQuotaEnforcementService` reads with the first method and writes with
  // the next three. Every write is a COMPARE-AND-SET on the status the sweep read (and, for a
  // restore, on the quota reason), scoped to the business, so a row the owner or an administrator
  // changed in between is left alone and not reported. The caller writes the `team_member_events`
  // row in the SAME session; these return the updated row (or null on a CAS miss) so it can.
  //
  // The actor is the system: no person acted. The `*_by` stamps are therefore the CLEARED form
  // (`actorStampOrCleared(..., null)`: id null, source `platform`, name null) — `ActorSource`
  // has no `system` value; the reason (`plan_quota` / `invite_revoked_quota`) says who.

  /**
   * Every row that can hold a seat — `invited`, `active`, `suspended` — of one business, oldest
   * `joined_at` first with an `_id` tie-break (the pure planner re-sorts defensively). Expired
   * invitations are included and the planner ignores them, so "live" stays one definition.
   */
  async listSeatRowsForQuota(
    businessType: TeamBusinessType,
    businessId: string,
  ): Promise<TeamQuotaSeatRow[]> {
    if (!Types.ObjectId.isValid(businessId)) return [];
    const docs = await TeamMemberModel.find(
      { ...businessFilter(businessType, businessId), status: { $in: REMAINING_TEAM_MEMBER_STATUSES } },
      { status: 1, suspended_reason: 1, joined_at: 1, created_at: 1, user_id: 1, 'invite.expires_at': 1 },
    )
      .sort({ joined_at: 1, _id: 1 })
      .lean()
      .exec();
    return (docs as unknown as Array<{
      _id: Types.ObjectId;
      status: TeamMemberStatus;
      suspended_reason?: string | null;
      joined_at?: Date | null;
      created_at: Date;
      user_id?: Types.ObjectId | null;
      invite?: { expires_at?: Date | null } | null;
    }>).map((d) => ({
      id: d._id.toString(),
      status: d.status,
      suspendedReason: d.suspended_reason ?? null,
      joinedAt: d.joined_at ?? null,
      createdAt: d.created_at,
      inviteExpiresAt: d.invite?.expires_at ?? null,
      userId: d.user_id ? d.user_id.toString() : null,
    }));
  }

  /**
   * Revoke one LIVE invitation for the plan quota: `invited` → `removed`
   * (`invite_revoked_quota`), token hash nulled, `is_member` absent. CAS on `status: 'invited'`
   * and on the invitation still being live at `now`.
   */
  async revokeInvitationForQuota(
    businessType: TeamBusinessType,
    businessId: string,
    memberId: string,
    now: Date,
    session: ClientSession,
  ): Promise<ITeamMember | null> {
    if (!Types.ObjectId.isValid(memberId) || !Types.ObjectId.isValid(businessId)) return null;
    return await TeamMemberModel.findOneAndUpdate(
      {
        _id: memberId,
        ...businessFilter(businessType, businessId),
        status: 'invited',
        'invite.expires_at': { $gt: now },
      },
      {
        $set: {
          status: 'removed',
          'invite.token_hash': null,
          ended_at: now,
          ended_reason: 'invite_revoked_quota',
          ended_note: null,
          ...actorStampOrCleared('ended_by', null),
        },
        $unset: { is_member: 1 },
      },
      { new: true, session },
    ).exec();
  }

  /** Suspend one ACTIVE member for the plan quota (`plan_quota`). CAS on `status: 'active'`. */
  async suspendForQuota(
    businessType: TeamBusinessType,
    businessId: string,
    memberId: string,
    now: Date,
    session: ClientSession,
  ): Promise<ITeamMember | null> {
    if (!Types.ObjectId.isValid(memberId) || !Types.ObjectId.isValid(businessId)) return null;
    return await TeamMemberModel.findOneAndUpdate(
      { _id: memberId, ...businessFilter(businessType, businessId), status: 'active' },
      {
        $set: {
          status: 'suspended',
          is_member: true,
          suspended_at: now,
          suspended_reason: 'plan_quota',
          ...actorStampOrCleared('suspended_by', null),
        },
      },
      { new: true, session },
    ).exec();
  }

  /**
   * Lift ONE `plan_quota` suspension: back to `active`, suspension fields cleared. CAS on
   * `status: 'suspended'` AND `suspended_reason: 'plan_quota'` — an owner or admin suspension is
   * never lifted here, even if it replaced the quota one between the read and the write.
   */
  async restoreFromQuota(
    businessType: TeamBusinessType,
    businessId: string,
    memberId: string,
    session: ClientSession,
  ): Promise<ITeamMember | null> {
    if (!Types.ObjectId.isValid(memberId) || !Types.ObjectId.isValid(businessId)) return null;
    return await TeamMemberModel.findOneAndUpdate(
      {
        _id: memberId,
        ...businessFilter(businessType, businessId),
        status: 'suspended',
        suspended_reason: 'plan_quota',
      },
      {
        $set: {
          status: 'active',
          is_member: true,
          suspended_at: null,
          suspended_reason: null,
          ...actorStampOrCleared('suspended_by', null),
        },
      },
      { new: true, session },
    ).exec();
  }

  /**
   * Businesses currently holding at least one member back for the plan quota, as
   * `"<business_type>:<business_id>"` — the reconcile worker's "holding" set, so a seat freed
   * without a plan change (a member removed or leaving) brings the next-oldest back.
   */
  async businessesHoldingQuotaSuspensions(): Promise<string[]> {
    const rows = await TeamMemberModel.aggregate<{ _id: { t: string; b: Types.ObjectId } }>([
      { $match: { status: 'suspended', suspended_reason: 'plan_quota' } },
      { $group: { _id: { t: '$business_type', b: '$business_id' } } },
    ]);
    return rows.filter((r) => r._id?.t && r._id?.b).map((r) => `${r._id.t}:${r._id.b.toString()}`);
  }
}

/**
 * One row as the plan-quota seat step sees it (WP-3). Structurally the pure planner's
 * `TeamSeatRow` (`plan-quota/domain/team-seat-quota.ts`) plus `userId`; declared here so the
 * team module imports nothing from plan-quota.
 */
export interface TeamQuotaSeatRow {
  id: string;
  status: TeamMemberStatus;
  suspendedReason: string | null;
  joinedAt: Date | null;
  createdAt: Date;
  inviteExpiresAt: Date | null;
  userId: string | null;
}

export const teamMemberRepository = new TeamMemberRepository();

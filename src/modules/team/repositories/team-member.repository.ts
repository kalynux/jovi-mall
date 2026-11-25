import { ClientSession, FilterQuery, Types } from 'mongoose';
import {
  ITeamMember,
  REMAINING_TEAM_MEMBER_STATUSES,
  TeamMemberModel,
  TeamMemberStatus,
} from '../models/team-member.model';
import { TeamBusinessType } from '../domain/team-permission.catalog';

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
}

export const teamMemberRepository = new TeamMemberRepository();

import { Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { Language } from '../../../core/constants/languages';
import { transactionManager } from '../../../core/database/transaction.manager';
import { ITeamMember, SEATED_TEAM_MEMBER_STATUSES, TeamMemberModel } from '../models/team-member.model';
import { TeamRoleModel } from '../models/team-role.model';
import { teamMemberRepository } from '../repositories/team-member.repository';
import { teamMemberEventRepository } from '../repositories/team-member-event.repository';
import { emitViewerRevoked } from '../events/viewer-revoked.emitter';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { roleLabels } from '../domain/team-presets';
import { teamWorkspaceId } from '../domain/team-context.types';
import { assignmentsFromRow } from '../domain/team-member-view';
import { businessIdentity, personName } from './team-people';
import { publishSeatFreed } from './team-write-helpers';

/**
 * A STAFF member's own side (TEAM-ACCOUNTS-PLAN § WP-4): the person's seats, their personal
 * settings in the current seat, and leaving. Every route is `requirePermission.personal()` — it is
 * about the person, so any session reaches it — and every write is scoped to `user_id: <caller>`,
 * never to a business: a person can only ever touch their own rows here.
 */
export class TeamMeService {
  async memberships(userId: string) {
    const rows = await teamMemberRepository.listForUser(userId, SEATED_TEAM_MEMBER_STATUSES);
    const out = [];
    for (const row of rows) {
      const businessType = row.business_type as TeamBusinessType;
      const business = await businessIdentity(businessType, String(row.business_id));
      const language: Language = row.personal?.language ?? business.language;
      out.push({
        id: String(row._id),
        workspaceId: teamWorkspaceId(row._id),
        businessType,
        businessId: String(row.business_id),
        businessName: business.name,
        logo: business.logo,
        status: row.status,
        roleLabels: await this.labels(row, language),
        joinedAt: row.joined_at,
        personal: {
          notificationOptIn: row.personal?.notification_opt_in === true,
          language: row.personal?.language ?? null,
          timezone: row.personal?.timezone ?? null,
        },
      });
    }
    return out;
  }

  /**
   * `PATCH /api/me/team-settings` — the CURRENT staff seat's personal settings. Not an access
   * change, so there is no history row for it (the § 3.5 event types are access events only).
   */
  async updateSettings(
    userId: string,
    memberId: string,
    input: { notificationOptIn?: boolean; language?: Language | null; timezone?: string | null },
  ) {
    const set: Record<string, unknown> = {};
    if (input.notificationOptIn !== undefined) set['personal.notification_opt_in'] = input.notificationOptIn;
    if (input.language !== undefined) set['personal.language'] = input.language;
    if (input.timezone !== undefined) set['personal.timezone'] = input.timezone;
    const next = await TeamMemberModel.findOneAndUpdate(
      { _id: memberId, user_id: new Types.ObjectId(userId), status: 'active' },
      { $set: set },
      { new: true },
    );
    if (!next) throw createAppError(ERROR_CODES.TEAM_MEMBER_NOT_FOUND, 404);
    return {
      notificationOptIn: next.personal?.notification_opt_in === true,
      language: next.personal?.language ?? null,
      timezone: next.personal?.timezone ?? null,
    };
  }

  /** `POST /api/me/team-memberships/:id/leave` — the person ends their own seat. */
  async leave(userId: string, memberId: string): Promise<void> {
    if (!Types.ObjectId.isValid(memberId)) throw createAppError(ERROR_CODES.TEAM_MEMBER_NOT_FOUND, 404);
    const now = new Date();
    const name = await personName(userId);
    const left = await transactionManager.runInTransactionWithRetry(async (session) => {
      const before = await TeamMemberModel.findOne({ _id: memberId, user_id: new Types.ObjectId(userId) }).session(session);
      if (!before) throw createAppError(ERROR_CODES.TEAM_MEMBER_NOT_FOUND, 404);
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: memberId, user_id: new Types.ObjectId(userId), status: { $in: ['active', 'suspended'] } },
        {
          $set: {
            status: 'removed', ended_at: now, ended_reason: 'left', ended_note: null,
            ended_by_user_id: new Types.ObjectId(userId), ended_by_source: 'platform', ended_by_name: name,
          },
          $unset: { is_member: 1 },
        },
        { new: true, session },
      );
      if (!next) {
        throw createAppError(ERROR_CODES.TEAM_MEMBER_STATUS_CONFLICT, 409, undefined, { status: before.status });
      }
      await teamMemberEventRepository.record({
        businessType: next.business_type as TeamBusinessType,
        businessId: next.business_id,
        memberId: next._id,
        type: 'left',
        actor: { userId, source: 'platform', name },
        before: { status: before.status },
        after: { status: 'removed' },
      }, session);
      if (next.business_type === 'agency') {
        await emitViewerRevoked({
          agencyId: String(next.business_id), viewerUserId: userId, viewerTeamMemberId: String(next._id), reason: 'left',
        }, session);
      }
      return next;
    });
    publishSeatFreed(left.business_type as TeamBusinessType, String(left.business_id));
  }

  private async labels(row: ITeamMember, language: Language): Promise<string[]> {
    const ids = (row.roles ?? []).filter((role) => role.kind === 'custom' && role.role_id).map((role) => role.role_id);
    const custom = ids.length
      ? await TeamRoleModel.find({ _id: { $in: ids }, business_type: row.business_type, business_id: row.business_id })
        .select('_id name permissions').lean<Array<{ _id: Types.ObjectId; name: string; permissions: string[] }>>()
      : [];
    return roleLabels(assignmentsFromRow(row), custom, row.business_type as TeamBusinessType, language);
  }
}

export const teamMeService = new TeamMeService();

import { ClientSession, Types } from 'mongoose';
import { ITeamRole, TeamRoleModel } from '../models/team-role.model';
import { TeamBusinessType } from '../domain/team-permission.catalog';

/** Reads of `team_roles` (custom roles). Writes arrive with the team API (WP-4). */
export class TeamRoleRepository {
  /**
   * The custom roles named by a member's assignments — ONE query, scoped to the business so a
   * role id from another business resolves to nothing rather than to someone else's role.
   */
  async findByIds(
    businessType: TeamBusinessType,
    businessId: string,
    roleIds: ReadonlyArray<string | { toString(): string }>,
    session?: ClientSession,
  ): Promise<ITeamRole[]> {
    const ids = roleIds.map((id) => String(id)).filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0 || !Types.ObjectId.isValid(businessId)) return [];
    return await TeamRoleModel.find({
      _id: { $in: ids },
      business_type: businessType,
      business_id: businessId,
    })
      .session(session ?? null)
      .exec();
  }

  async listByBusiness(businessType: TeamBusinessType, businessId: string): Promise<ITeamRole[]> {
    if (!Types.ObjectId.isValid(businessId)) return [];
    return await TeamRoleModel.find({ business_type: businessType, business_id: businessId })
      .sort({ name_key: 1 })
      .exec();
  }

  async findInBusiness(
    businessType: TeamBusinessType,
    businessId: string,
    roleId: string,
    session?: ClientSession,
  ): Promise<ITeamRole | null> {
    if (!Types.ObjectId.isValid(roleId) || !Types.ObjectId.isValid(businessId)) return null;
    return await TeamRoleModel.findOne({ _id: roleId, business_type: businessType, business_id: businessId })
      .session(session ?? null)
      .exec();
  }
}

export const teamRoleRepository = new TeamRoleRepository();

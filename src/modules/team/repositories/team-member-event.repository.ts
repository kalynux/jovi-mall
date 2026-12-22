import { ClientSession, Types } from 'mongoose';
import {
  ITeamMemberEvent,
  TeamEventActorSource,
  TeamMemberEventModel,
  TeamMemberEventType,
} from '../models/team-member-event.model';
import { TeamBusinessType } from '../domain/team-permission.catalog';

export interface RecordTeamMemberEventInput {
  businessType: TeamBusinessType;
  businessId: string | Types.ObjectId;
  memberId: string | Types.ObjectId | null;
  type: TeamMemberEventType;
  actor: { userId: string | Types.ObjectId | null; source: TeamEventActorSource; name?: string | null };
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/**
 * The only writer of `team_member_events`.
 *
 * ── `session` is REQUIRED, and that is the guarantee ────────────────────────────
 * A history row is written in the same transaction as the change it describes, or not at all.
 * Unlike the tracking outbox there is no session-less caller to accommodate, so the parameter
 * is not optional: a call site that has no transaction has a bug this signature surfaces.
 *
 * ⚠ Array form. Mongoose reads `{ session }` only when the first argument is an array;
 * `create(doc, { session })` silently writes OUTSIDE the transaction.
 */
export class TeamMemberEventRepository {
  async record(input: RecordTeamMemberEventInput, session: ClientSession): Promise<ITeamMemberEvent> {
    const [doc] = await TeamMemberEventModel.create(
      [
        {
          business_type: input.businessType,
          business_id: input.businessId,
          member_id: input.memberId,
          actor_user_id: input.actor.userId,
          actor_source: input.actor.source,
          actor_name: input.actor.name ?? null,
          type: input.type,
          before: input.before ?? null,
          after: input.after ?? null,
        },
      ],
      { session },
    );
    return doc;
  }
}

export const teamMemberEventRepository = new TeamMemberEventRepository();

import { Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { ITeamActivity, TeamActivityModel, TeamActivityOutcome } from '../models/team-activity.model';
import { ITeamMemberEvent, TeamMemberEventModel, TeamMemberEventType } from '../models/team-member-event.model';
import { TeamMemberModel } from '../models/team-member.model';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import {
  ACTIVITY_MAX_DEPTH,
  ActivityLocation,
  MergeItem,
  TEAM_EVENTS_PERMISSION,
  isActivityPermissionFilter,
  mergeDepth,
  mergeNewestFirst,
  permissionLabelOf,
} from '../domain/team-activity';
import { peopleFacts } from './team-people';

/**
 * The owner's audit view — `GET /api/{vendor|agency}/team/activity` (TEAM-ACCOUNTS-PLAN § WP-10,
 * D-7/Q-8). WHAT was done (`team_activity`, 12 months) merged with WHO HAD ACCESS WHEN
 * (`team_member_events`, kept), newest first, one page at a time.
 *
 * ── Paginating a merge of two collections ───────────────────────────────────────
 * Both sources are read with the same filter window and the same order
 * (`{ created_at: -1, _id: -1 }`). For page `p` of size `l`, the first `p × l` rows of EACH are
 * read and merged by `mergeNewestFirst`, which returns rows `[(p−1)·l, p·l)` of the combined
 * order. That is exact, not approximate: a row on the merged page has at most `p·l − 1` rows ahead
 * of it in the merge, and every row ahead of it in its own source is among them. `total` is the
 * sum of both counts. The cost grows with the page number, so `page × limit` is capped at
 * {@link ACTIVITY_MAX_DEPTH} — a deeper page is refused (narrow the window instead), never served
 * by a scan.
 *
 * ── Names ────────────────────────────────────────────────────────────────────────
 * Every row names its actor: the owner by the business's owner name (the vendor / agency
 * account's `display_name`, read from the session — no query), a team member by
 * `team_members.display_name` (their own profile's name when that snapshot is empty), an
 * administrator by the name snapshotted on the event, the system as nobody. Permissions carry
 * their catalog label. Team events are filed under `team.manage`.
 *
 * Nothing here reads or returns a request body: there is none stored to return.
 */

export interface ActivityViewContext {
  businessType: TeamBusinessType;
  businessId: string;
  ownerUserId: string;
  /** The business's owner name, from the session's role entity. */
  ownerName: string | null;
}

export interface ActivityQuery {
  memberId?: string;
  permission?: string;
  from: Date;
  to: Date;
  page: number;
  limit: number;
}

export type ActivityActorKind = 'owner' | 'member' | 'admin' | 'system';

export interface ActivityRowView {
  id: string;
  kind: 'activity' | 'team_event';
  at: string;
  actor: { kind: ActivityActorKind; userId: string | null; memberId: string | null; name: string | null };
  permission: { key: string; label: string } | null;
  /** Set on `kind: 'activity'`. */
  activity: {
    method: string;
    route: string;
    targetIds: Record<string, string>;
    location: ActivityLocation | null;
    statusCode: number;
    outcome: TeamActivityOutcome;
    requestId: string | null;
  } | null;
  /** Set on `kind: 'team_event'`. */
  event: {
    type: TeamMemberEventType;
    memberId: string | null;
    memberName: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  } | null;
}

type ActivityLean = Pick<ITeamActivity, '_id' | 'actor_user_id' | 'actor_member_id' | 'permission' | 'method' | 'route' | 'target_ids' | 'location' | 'status_code' | 'outcome' | 'request_id' | 'created_at'>;
type EventLean = Pick<ITeamMemberEvent, '_id' | 'member_id' | 'actor_user_id' | 'actor_source' | 'actor_name' | 'type' | 'before' | 'after' | 'created_at'>;

type Merged = MergeItem & ({ source: 'activity'; row: ActivityLean } | { source: 'event'; row: EventLean });

const str = (value: unknown): string | null => (value == null ? null : String(value));

export class TeamActivityService {
  async list(ctx: ActivityViewContext, query: ActivityQuery): Promise<{ rows: ActivityRowView[]; total: number }> {
    if (query.permission !== undefined && !isActivityPermissionFilter(ctx.businessType, query.permission)) {
      throw createAppError(ERROR_CODES.VALIDATION_ERROR, 400, 'Unknown permission for this business', { field: 'permission' });
    }
    const depth = mergeDepth(query.page, query.limit);
    if (depth > ACTIVITY_MAX_DEPTH) {
      throw createAppError(ERROR_CODES.VALIDATION_ERROR, 400,
        `page × limit may not exceed ${ACTIVITY_MAX_DEPTH}; narrow the date window instead`, { field: 'page' });
    }

    const business = { business_type: ctx.businessType, business_id: new Types.ObjectId(ctx.businessId) };
    const window = { $gte: query.from, $lte: query.to };
    const memberOid = query.memberId ? new Types.ObjectId(query.memberId) : null;

    const activityFilter: Record<string, unknown> = { ...business, created_at: window };
    if (memberOid) activityFilter.actor_member_id = memberOid;
    if (query.permission !== undefined) activityFilter.permission = query.permission;

    // Team events are `team.manage`: a filter on any other permission excludes them all.
    const includeEvents = query.permission === undefined || query.permission === TEAM_EVENTS_PERMISSION;
    const eventFilter: Record<string, unknown> = { ...business, created_at: window };
    if (memberOid) eventFilter.member_id = memberOid;

    const sort = { created_at: -1 as const, _id: -1 as const };
    const [activity, activityTotal, events, eventTotal] = await Promise.all([
      TeamActivityModel.find(activityFilter).sort(sort).limit(depth).lean<ActivityLean[]>(),
      TeamActivityModel.countDocuments(activityFilter),
      includeEvents ? TeamMemberEventModel.find(eventFilter).sort(sort).limit(depth).lean<EventLean[]>() : Promise.resolve([] as EventLean[]),
      includeEvents ? TeamMemberEventModel.countDocuments(eventFilter) : Promise.resolve(0),
    ]);

    const page = mergeNewestFirst<Merged>(
      activity.map((row) => ({ at: row.created_at, id: String(row._id), source: 'activity' as const, row })),
      events.map((row) => ({ at: row.created_at, id: String(row._id), source: 'event' as const, row })),
      (query.page - 1) * query.limit,
      query.limit,
    );
    return { rows: await this.views(ctx, page), total: activityTotal + eventTotal };
  }

  private async views(ctx: ActivityViewContext, page: Merged[]): Promise<ActivityRowView[]> {
    // Every team row the page names — as an actor (activity) or as a subject (events) — in one read.
    const memberIds = new Set<string>();
    for (const item of page) {
      const id = item.source === 'activity' ? str(item.row.actor_member_id) : str(item.row.member_id);
      if (id) memberIds.add(id);
    }
    const members = memberIds.size
      ? await TeamMemberModel.find({ _id: { $in: [...memberIds] }, business_type: ctx.businessType, business_id: ctx.businessId })
        .select('_id user_id display_name').lean<Array<{ _id: Types.ObjectId; user_id: Types.ObjectId | null; display_name?: string | null }>>()
      : [];
    const unnamed = members.filter((m) => !m.display_name?.trim() && m.user_id).map((m) => String(m.user_id));
    const facts = unnamed.length ? await peopleFacts(unnamed) : new Map();
    const memberName = new Map<string, string | null>();
    const memberByUser = new Map<string, string>();
    for (const m of members) {
      memberName.set(String(m._id), m.display_name?.trim() || (m.user_id ? facts.get(String(m.user_id))?.name ?? null : null));
      if (m.user_id) memberByUser.set(String(m.user_id), String(m._id));
    }
    const ownerName = ctx.ownerName?.trim() || null;

    return page.map((item): ActivityRowView => {
      if (item.source === 'activity') {
        const row = item.row;
        const memberId = str(row.actor_member_id);
        return {
          id: String(row._id),
          kind: 'activity',
          at: row.created_at.toISOString(),
          actor: memberId
            ? { kind: 'member', userId: str(row.actor_user_id), memberId, name: memberName.get(memberId) ?? null }
            : { kind: 'owner', userId: str(row.actor_user_id), memberId: null, name: ownerName },
          permission: { key: row.permission, label: permissionLabelOf(ctx.businessType, row.permission) },
          activity: {
            method: row.method,
            route: row.route,
            targetIds: (row.target_ids ?? {}) as Record<string, string>,
            location: row.location
              ? { kind: row.location.kind, id: String(row.location.id), agency_id: str(row.location.agency_id) }
              : null,
            statusCode: row.status_code,
            outcome: row.outcome,
            requestId: row.request_id ?? null,
          },
          event: null,
        };
      }
      const row = item.row;
      const subject = str(row.member_id);
      const actorUser = str(row.actor_user_id);
      let actor: ActivityRowView['actor'];
      if (row.actor_source === 'admin') {
        actor = { kind: 'admin', userId: actorUser, memberId: null, name: row.actor_name ?? null };
      } else if (row.actor_source === 'system' || !actorUser) {
        actor = { kind: 'system', userId: null, memberId: null, name: null };
      } else if (actorUser === ctx.ownerUserId) {
        actor = { kind: 'owner', userId: actorUser, memberId: null, name: ownerName };
      } else {
        // A member acting on their own row (accepted, left).
        const actingMember = memberByUser.get(actorUser) ?? null;
        actor = {
          kind: 'member',
          userId: actorUser,
          memberId: actingMember,
          name: (actingMember ? memberName.get(actingMember) : null) ?? row.actor_name ?? null,
        };
      }
      return {
        id: String(row._id),
        kind: 'team_event',
        at: row.created_at.toISOString(),
        actor,
        permission: { key: TEAM_EVENTS_PERMISSION, label: permissionLabelOf(ctx.businessType, TEAM_EVENTS_PERMISSION) },
        activity: null,
        event: {
          type: row.type,
          memberId: subject,
          memberName: subject ? memberName.get(subject) ?? null : null,
          before: row.before ?? null,
          after: row.after ?? null,
        },
      };
    });
  }
}

export const teamActivityService = new TeamActivityService();

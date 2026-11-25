import mongoose, { Schema, Document, Types } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';
import { TEAM_BUSINESS_TYPES, TeamBusinessType } from '../domain/team-permission.catalog';

/**
 * The history of WHO HAD ACCESS WHEN — append-only (TEAM-ACCOUNTS-PLAN § 3.5).
 *
 * One row per change to a team member or a custom role. It is written **in the same
 * transaction as the change it describes** (array-form `create([doc], { session })`), so the
 * record and the access can never disagree.
 *
 * ── Kept indefinitely, unlike `team_activity` ───────────────────────────────────
 * "What did this person do" ages out after 12 months (Q-8). "Did this person have access to
 * the business in March" is a different question — the one asked after a dispute — and it has
 * no retention: there is NO TTL index here, and there must not be one.
 *
 * `before` / `after` hold the changed fields only (roles, scope, topics, status), never an
 * invitation token or its hash.
 */
export const TEAM_MEMBER_EVENT_TYPES = [
  'invited',
  'invite_resent',
  'invite_revoked',
  'invite_declined',
  'accepted',
  'roles_changed',
  'scope_changed',
  'topics_changed',
  'suspended',
  'reinstated',
  'removed',
  'left',
  'quota_suspended',
  'quota_restored',
  'role_created',
  'role_updated',
  'role_deleted',
] as const;
export type TeamMemberEventType = (typeof TEAM_MEMBER_EVENT_TYPES)[number];

/** `system` = no person acted: the plan-quota sweep, a closure cascade. */
export const TEAM_EVENT_ACTOR_SOURCES = ['platform', 'admin', 'system'] as const;
export type TeamEventActorSource = (typeof TEAM_EVENT_ACTOR_SOURCES)[number];

export interface ITeamMemberEvent extends Document {
  _id: Types.ObjectId;
  business_type: TeamBusinessType;
  business_id: Types.ObjectId;
  /** Null for the role events (`role_created` / `role_updated` / `role_deleted`). */
  member_id: Types.ObjectId | null;
  /** A `users._id`, a wi-admin `admin_accounts._id` (source `admin`), or null (`system`). */
  actor_user_id: Types.ObjectId | null;
  actor_source: TeamEventActorSource;
  /** Snapshot — an administrator's id does not resolve in this database. */
  actor_name: string | null;
  type: TeamMemberEventType;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  created_at: Date;
}

const TeamMemberEventSchema = new Schema<ITeamMemberEvent>(
  {
    business_type: { type: String, enum: TEAM_BUSINESS_TYPES, required: true },
    business_id: { type: Schema.Types.ObjectId, required: true },
    member_id: { type: Schema.Types.ObjectId, default: null },
    actor_user_id: { type: Schema.Types.ObjectId, default: null },
    actor_source: { type: String, enum: TEAM_EVENT_ACTOR_SOURCES, required: true, default: 'platform' },
    actor_name: { type: String, default: null, trim: true, maxlength: 200 },
    type: { type: String, enum: TEAM_MEMBER_EVENT_TYPES, required: true },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false }, minimize: false },
);

/** The owner's audit view, newest first. */
TeamMemberEventSchema.index(
  { business_type: 1, business_id: 1, created_at: -1 },
  { name: 'team_event_by_business' },
);

/** One member's history. */
TeamMemberEventSchema.index({ member_id: 1, created_at: -1 }, { name: 'team_event_by_member' });

export const TeamMemberEventModel = mongoose.model<ITeamMemberEvent>(
  MODELS.TEAM_MEMBER_EVENT,
  TeamMemberEventSchema,
  COLLECTIONS.TEAM_MEMBER_EVENT,
);

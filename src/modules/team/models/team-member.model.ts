import mongoose, { Schema, Document, Types } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';
import { SUPPORTED_LANGUAGES, Language } from '../../../core/constants/languages';
import { actorStampFields, ActorSource } from '../../../core/types/actor-source.types';
import { TEAM_BUSINESS_TYPES, TeamBusinessType } from '../domain/team-permission.catalog';
import { MAX_ROLES_PER_MEMBER, MIN_ROLES_PER_MEMBER } from '../domain/team-presets';
import { LOCATION_KINDS, LocationKind } from '../domain/team-scope.types';

/**
 * A team member — one person working inside one vendor or agency business
 * (TEAM-ACCOUNTS-PLAN § 3.5).
 *
 * ── The row IS the access ───────────────────────────────────────────────────────
 * A staff token carries only this row's id (the `tm` claim). `requireAuth` loads the row on
 * every request, so suspending or removing someone takes effect on their NEXT request — there
 * is no token blacklist and none is needed. `users.roles` is never touched: a staff member
 * does not become a `vendor` or an `agency`.
 *
 * ── Not "membership" ────────────────────────────────────────────────────────────
 * That word is taken: `agents/models/agent-agency-membership.model.ts` is the agent↔agency
 * CONTRACT. Riders are not agency staff. This concept is always "team member".
 *
 * ── Lifecycle ───────────────────────────────────────────────────────────────────
 *   invited ──accept──▶ active ◀──reinstate── suspended
 *      │                  │  └──suspend────────▶ │
 *      └─revoke/decline─▶ removed ◀──remove/leave─┘
 *
 * Every transition is a compare-and-set on the current status. `removed` is final: inviting
 * the person again creates a new row, so the history of the old one stays intact.
 *
 * ── Invitations expire LAZILY ───────────────────────────────────────────────────
 * Nothing sweeps. An `invited` row past `invite.expires_at` is treated as expired by every
 * reader, including the seat count; a new invitation to the same address first retires it.
 *
 * ── `is_member` exists only for an index ────────────────────────────────────────
 * "One seat per person per business" must hold for `active` AND `suspended` rows, and a
 * partial index filter accepts equality but not `$in`. So `is_member: true` is written exactly
 * when status ∈ {active, suspended}, and is ABSENT otherwise. It is not a second status —
 * never read it for a decision; read `status`.
 */
export const TEAM_MEMBER_STATUSES = ['invited', 'active', 'suspended', 'removed'] as const;
export type TeamMemberStatus = (typeof TEAM_MEMBER_STATUSES)[number];

/** Statuses that hold a seat and count as "the business still has staff" (D-8/Q-9). */
export const SEATED_TEAM_MEMBER_STATUSES: readonly TeamMemberStatus[] = ['active', 'suspended'];
/** Everything short of `removed`: what blocks closing the business. */
export const REMAINING_TEAM_MEMBER_STATUSES: readonly TeamMemberStatus[] = ['invited', 'active', 'suspended'];

export const TEAM_SUSPENSION_REASONS = ['owner', 'plan_quota', 'admin'] as const;
export type TeamSuspensionReason = (typeof TEAM_SUSPENSION_REASONS)[number];

export const TEAM_END_REASONS = [
  'removed_by_owner',
  'left',
  'invite_revoked',
  'invite_declined',
  'invite_revoked_quota',
  'account_closed',
  'business_closed',
  'admin_removed',
] as const;
export type TeamEndReason = (typeof TEAM_END_REASONS)[number];

export const TEAM_INVITE_CHANNELS = ['email', 'whatsapp'] as const;
export type TeamInviteChannel = (typeof TEAM_INVITE_CHANNELS)[number];

export const TEAM_ROLE_ASSIGNMENT_KINDS = ['preset', 'custom'] as const;

export interface ITeamMemberRole {
  kind: 'preset' | 'custom';
  /** Preset key (`manager`, `dispatcher`, …) when `kind === 'preset'`. */
  key?: string | null;
  /** `team_roles._id` when `kind === 'custom'`. */
  role_id?: Types.ObjectId | null;
}

export interface ITeamMemberLocation {
  kind: LocationKind;
  /** `vendor.business_addresses[]._id` or `magazin.headquarters_addresses[]._id`. */
  id: Types.ObjectId;
  /** Set for `agency_depot` only. */
  agency_id?: Types.ObjectId | null;
}

export interface ITeamMemberScope {
  all: boolean;
  locations: ITeamMemberLocation[];
  include_unlocated: boolean;
}

export interface ITeamMemberPersonal {
  /** Q-6: also receive the business's secondary channel at the member's own address. */
  notification_opt_in: boolean;
  language: Language | null;
  timezone: string | null;
}

export interface ITeamMemberInvite {
  channel: TeamInviteChannel;
  /** Normalised: lower-case email, or E.164 phone. */
  address: string;
  /** SHA-256 of the invitation token. Nulled on acceptance and on every exit from `invited`. */
  token_hash: string | null;
  expires_at: Date;
  sent_at: Date;
  resend_count: number;
  invited_by_user_id: Types.ObjectId;
}

export interface ITeamMember extends Document {
  _id: Types.ObjectId;
  business_type: TeamBusinessType;
  /** The vendor / agency PROFILE `_id` (the session's `role_entity._id`), not a user id. */
  business_id: Types.ObjectId;
  /** Null while `invited`. */
  user_id: Types.ObjectId | null;
  status: TeamMemberStatus;
  is_member?: true;

  roles: ITeamMemberRole[];
  extra_topics: string[];
  scope: ITeamMemberScope;
  personal: ITeamMemberPersonal;
  invite: ITeamMemberInvite;

  /** Orders the plan-quota sweep: the OLDEST members survive a downgrade. */
  joined_at: Date | null;

  /**
   * The member's name as the team screen shows it (WP-4). Written at acceptance: the name the
   * person typed when registering through the invitation, or a snapshot of their own profile's
   * name. Needed because a `users` row carries no name, and an account created by an invitation
   * (`roles: []`) has no profile to read one from.
   */
  display_name: string | null;

  suspended_at: Date | null;
  suspended_by_user_id: Types.ObjectId | null;
  suspended_by_source: ActorSource;
  suspended_by_name: string | null;
  suspended_reason: TeamSuspensionReason | null;

  ended_at: Date | null;
  ended_by_user_id: Types.ObjectId | null;
  ended_by_source: ActorSource;
  ended_by_name: string | null;
  ended_reason: TeamEndReason | null;
  ended_note: string | null;

  created_at: Date;
  updated_at: Date;
}

const RoleAssignmentSchema = new Schema<ITeamMemberRole>(
  {
    kind: { type: String, enum: TEAM_ROLE_ASSIGNMENT_KINDS, required: true },
    key: { type: String, default: null, trim: true, maxlength: 60 },
    role_id: { type: Schema.Types.ObjectId, default: null },
  },
  { _id: false },
);

const LocationSchema = new Schema<ITeamMemberLocation>(
  {
    kind: { type: String, enum: LOCATION_KINDS, required: true },
    id: { type: Schema.Types.ObjectId, required: true },
    agency_id: { type: Schema.Types.ObjectId, default: null },
  },
  { _id: false },
);

const TeamMemberSchema = new Schema<ITeamMember>(
  {
    business_type: { type: String, enum: TEAM_BUSINESS_TYPES, required: true },
    business_id: { type: Schema.Types.ObjectId, required: true },
    user_id: { type: Schema.Types.ObjectId, ref: MODELS.USER, default: null },
    status: { type: String, enum: TEAM_MEMBER_STATUSES, required: true, default: 'invited' },
    // No default: the field must be ABSENT unless the row holds a seat (see the header).
    is_member: { type: Boolean },

    roles: {
      type: [RoleAssignmentSchema],
      required: true,
      validate: {
        validator: (roles: ITeamMemberRole[]) =>
          Array.isArray(roles) && roles.length >= MIN_ROLES_PER_MEMBER && roles.length <= MAX_ROLES_PER_MEMBER,
        message: `A team member holds between ${MIN_ROLES_PER_MEMBER} and ${MAX_ROLES_PER_MEMBER} roles`,
      },
    },
    extra_topics: { type: [String], default: [] },

    scope: {
      type: new Schema<ITeamMemberScope>(
        {
          all: { type: Boolean, required: true, default: false },
          locations: { type: [LocationSchema], default: [] },
          include_unlocated: { type: Boolean, required: true, default: false },
        },
        { _id: false },
      ),
      required: true,
    },

    personal: {
      type: new Schema<ITeamMemberPersonal>(
        {
          notification_opt_in: { type: Boolean, default: false },
          language: { type: String, enum: [...SUPPORTED_LANGUAGES, null], default: null },
          timezone: { type: String, default: null, trim: true, maxlength: 64 },
        },
        { _id: false },
      ),
      default: () => ({ notification_opt_in: false, language: null, timezone: null }),
    },

    invite: {
      type: new Schema<ITeamMemberInvite>(
        {
          channel: { type: String, enum: TEAM_INVITE_CHANNELS, required: true },
          address: { type: String, required: true, trim: true, maxlength: 320 },
          token_hash: { type: String, default: null },
          expires_at: { type: Date, required: true },
          sent_at: { type: Date, required: true },
          resend_count: { type: Number, default: 0, min: 0 },
          invited_by_user_id: { type: Schema.Types.ObjectId, required: true },
        },
        { _id: false },
      ),
      required: true,
    },

    joined_at: { type: Date, default: null },
    display_name: { type: String, default: null, trim: true, maxlength: 120 },

    suspended_at: { type: Date, default: null },
    suspended_by_user_id: { type: Schema.Types.ObjectId, default: null },
    ...actorStampFields('suspended_by'),
    suspended_reason: { type: String, enum: [...TEAM_SUSPENSION_REASONS, null], default: null },

    ended_at: { type: Date, default: null },
    ended_by_user_id: { type: Schema.Types.ObjectId, default: null },
    ...actorStampFields('ended_by'),
    ended_reason: { type: String, enum: [...TEAM_END_REASONS, null], default: null },
    ended_note: { type: String, default: null, trim: true, maxlength: 500 },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

/**
 * Index names are chosen, and `scripts/migrate-team-indexes.ts` mirrors them BY NAME
 * (autoIndex is off in production). The three unique ones are correctness, not speed.
 */

/** One seat per person per business — active or suspended. The race guard behind acceptance. */
TeamMemberSchema.index(
  { business_type: 1, business_id: 1, user_id: 1 },
  { unique: true, partialFilterExpression: { is_member: true }, name: 'team_one_seat_per_user' },
);

/** One live invitation per address per business. */
TeamMemberSchema.index(
  { business_type: 1, business_id: 1, 'invite.address': 1 },
  { unique: true, partialFilterExpression: { status: 'invited' }, name: 'team_one_invite_per_address' },
);

/** The invitation token lookup, and proof that two invitations never share a token. */
TeamMemberSchema.index(
  { 'invite.token_hash': 1 },
  { unique: true, partialFilterExpression: { status: 'invited' }, name: 'team_invite_token' },
);

/** A person's workspaces (sign-in, the workspace list, account closure). */
TeamMemberSchema.index({ user_id: 1, status: 1 }, { name: 'team_by_user_status' });

/** A business's roster, and the plan-quota sweep (oldest first by `joined_at`). */
TeamMemberSchema.index(
  { business_type: 1, business_id: 1, status: 1, joined_at: 1 },
  { name: 'team_by_business_status_joined' },
);

export const TeamMemberModel = mongoose.model<ITeamMember>(
  MODELS.TEAM_MEMBER,
  TeamMemberSchema,
  COLLECTIONS.TEAM_MEMBER,
);

import mongoose, { Schema, Document, Types } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';
import { TEAM_BUSINESS_TYPES, TeamBusinessType } from '../domain/team-permission.catalog';
import { LOCATION_KINDS, LocationKind } from '../domain/team-scope.types';

/**
 * WHO DID WHAT inside a business — the owner's audit view (TEAM-ACCOUNTS-PLAN § 3.5, D-7/Q-8).
 *
 * One row per non-GET request made by any session of a vendor or agency business, owner
 * included. Written best-effort after the response: an activity-store outage must never fail
 * the request it describes.
 *
 * ── What is deliberately NOT here ───────────────────────────────────────────────
 * The request BODY. Bodies carry addresses, phone numbers and prices; the route template, the
 * path parameters and the outcome say what was done without copying any of it.
 *
 * ── Retention: 12 months, by TTL ────────────────────────────────────────────────
 * `created_at` carries a TTL index of {@link TEAM_ACTIVITY_TTL_SECONDS}. Who-had-access
 * (`team_member_events`) is the record that is kept; this one ages out.
 */
export const TEAM_ACTIVITY_OUTCOMES = ['success', 'refused', 'failed'] as const;
export type TeamActivityOutcome = (typeof TEAM_ACTIVITY_OUTCOMES)[number];

/** 365 days (Q-8). */
export const TEAM_ACTIVITY_TTL_SECONDS = 365 * 24 * 60 * 60;

export interface ITeamActivity extends Document {
  _id: Types.ObjectId;
  business_type: TeamBusinessType;
  business_id: Types.ObjectId;
  actor_user_id: Types.ObjectId;
  /** Null = the owner. */
  actor_member_id: Types.ObjectId | null;
  /** The catalog key the route declared, or `owner_only`. */
  permission: string;
  method: string;
  /** The route TEMPLATE (`/api/vendor/orders/:orderId/confirm`), never the concrete URL. */
  route: string;
  /** `req.params` — the ids the template's placeholders held. */
  target_ids: Record<string, string>;
  location: { kind: LocationKind; id: Types.ObjectId; agency_id?: Types.ObjectId | null } | null;
  status_code: number;
  outcome: TeamActivityOutcome;
  request_id: string | null;
  created_at: Date;
}

const TeamActivitySchema = new Schema<ITeamActivity>(
  {
    business_type: { type: String, enum: TEAM_BUSINESS_TYPES, required: true },
    business_id: { type: Schema.Types.ObjectId, required: true },
    actor_user_id: { type: Schema.Types.ObjectId, required: true },
    actor_member_id: { type: Schema.Types.ObjectId, default: null },
    permission: { type: String, required: true, maxlength: 60 },
    method: { type: String, required: true, maxlength: 10 },
    route: { type: String, required: true, maxlength: 300 },
    target_ids: { type: Schema.Types.Mixed, default: {} },
    location: {
      type: new Schema(
        {
          kind: { type: String, enum: LOCATION_KINDS, required: true },
          id: { type: Schema.Types.ObjectId, required: true },
          agency_id: { type: Schema.Types.ObjectId, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    status_code: { type: Number, required: true },
    outcome: { type: String, enum: TEAM_ACTIVITY_OUTCOMES, required: true },
    request_id: { type: String, default: null, maxlength: 100 },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false }, minimize: false },
);

/** Retention. Built by `migrate:team-indexes` — without it the collection grows forever. */
TeamActivitySchema.index(
  { created_at: 1 },
  { expireAfterSeconds: TEAM_ACTIVITY_TTL_SECONDS, name: 'team_activity_ttl' },
);

/** The owner's view, newest first. */
TeamActivitySchema.index(
  { business_type: 1, business_id: 1, created_at: -1 },
  { name: 'team_activity_by_business' },
);

/** The owner's view filtered to one person. */
TeamActivitySchema.index(
  { business_type: 1, business_id: 1, actor_user_id: 1, created_at: -1 },
  { name: 'team_activity_by_actor' },
);

export const TeamActivityModel = mongoose.model<ITeamActivity>(
  MODELS.TEAM_ACTIVITY,
  TeamActivitySchema,
  COLLECTIONS.TEAM_ACTIVITY,
);

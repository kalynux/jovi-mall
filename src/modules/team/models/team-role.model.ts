import mongoose, { Schema, Document, Types } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';
import { TEAM_BUSINESS_TYPES, TeamBusinessType } from '../domain/team-permission.catalog';

/**
 * A CUSTOM role — a business's own named list of catalog keys (TEAM-ACCOUNTS-PLAN § 3.5).
 *
 * Preset roles are code (`domain/team-presets.ts`) and have no row here. A custom role stores
 * permission KEYS and nothing else; the keys are validated against the closed catalog on every
 * write (`customRoleViolation`) and filtered again at resolution, so a key retired from the
 * catalog later simply stops granting anything.
 *
 * `name_key` is the name normalised for comparison (trimmed, lower-cased, inner whitespace
 * collapsed) so "Night shift" and "night  shift" are one role. Deleting a role still named by a
 * non-removed member is refused (`409 TEAM_ROLE_IN_USE`).
 */
export interface ITeamRole extends Document {
  _id: Types.ObjectId;
  business_type: TeamBusinessType;
  business_id: Types.ObjectId;
  name: string;
  name_key: string;
  description: string | null;
  permissions: string[];
  created_by_user_id: Types.ObjectId;
  created_at: Date;
  updated_at: Date;
}

/** The comparison form of a role name. */
export function teamRoleNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export const TEAM_ROLE_NAME_MAX = 60;
export const TEAM_ROLE_DESCRIPTION_MAX = 300;
/** A custom role cannot name more keys than the larger catalog holds; a generous ceiling. */
export const TEAM_ROLE_PERMISSIONS_MAX = 40;

const TeamRoleSchema = new Schema<ITeamRole>(
  {
    business_type: { type: String, enum: TEAM_BUSINESS_TYPES, required: true },
    business_id: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true, trim: true, maxlength: TEAM_ROLE_NAME_MAX },
    name_key: { type: String, required: true, maxlength: TEAM_ROLE_NAME_MAX },
    description: { type: String, default: null, trim: true, maxlength: TEAM_ROLE_DESCRIPTION_MAX },
    permissions: { type: [String], default: [] },
    created_by_user_id: { type: Schema.Types.ObjectId, required: true },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

/** One role per name per business — the readable face is `TEAM_ROLE_NAME_TAKEN`. */
TeamRoleSchema.index(
  { business_type: 1, business_id: 1, name_key: 1 },
  { unique: true, name: 'team_role_name_per_business' },
);

export const TeamRoleModel = mongoose.model<ITeamRole>(
  MODELS.TEAM_ROLE,
  TeamRoleSchema,
  COLLECTIONS.TEAM_ROLE,
);

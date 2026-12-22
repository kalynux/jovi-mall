import mongoose, { Schema, Document, Types } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';
import { ONE_TIME_CODE_PURPOSES, OneTimeCodePurpose } from '../domain/one-time-secret';
import { CALLING_APPS, CallingApp } from '../domain/workspace-decision';

/**
 * A single-use sign-in secret — a workspace ticket or a cross-app handoff code
 * (TEAM-ACCOUNTS-PLAN § WP-5; the secrets themselves are described in `domain/one-time-secret.ts`).
 *
 * ── Why Mongo and not the messaging-login Redis store ───────────────────────────
 * That store is shaped around a bot sign-in (one record, several credential pointers, an identity
 * pointer for revoke-on-reissue, a grace window that explains expiry); none of it fits a secret
 * that is minted for a person who is already authenticated and spent by a redirect. And the
 * property needed here — read-and-delete in ONE atomic operation — is native to Mongo
 * (`findOneAndDelete`) on every version, while on Redis it needs `GETDEL` (6.2+, absent from the
 * production Redis) or a Lua script. A row here is spent by exactly one redemption.
 *
 * ── Expiry is enforced by the QUERY, the TTL index only tidies ──────────────────
 * Mongo's TTL monitor runs about once a minute, so a row can outlive `expires_at` by that long.
 * Redemption therefore filters `expires_at > now` itself; the TTL index exists so the collection
 * does not grow, not so an expired secret is refused.
 *
 * Index names are chosen and `scripts/migrate-team-indexes.ts` builds them BY NAME (autoIndex is
 * off in production). `auth_otc_hash` is correctness: the lookup, and proof two secrets never
 * share a digest.
 */
export interface IAuthOneTimeCode extends Document {
  _id: Types.ObjectId;
  purpose: OneTimeCodePurpose;
  /** SHA-256 of `${purpose}:${secret}` — never the secret. */
  hash: string;
  user_id: Types.ObjectId;
  /** The SIGN-IN's `auth_time` (whole seconds), copied into the pair this redeems for. */
  auth_time: number;
  /** The workspace the pair is for (handoff codes); null on a ticket, where the person chooses. */
  workspace_id: string | null;
  /**
   * Tickets only: the app that asked at login (O-4 — `vendor` / `agency` / `website`), so the
   * redemption filters and hands off as that app would. Null for a client that sent none (WP-5
   * behaviour) and on every handoff code.
   */
  app: CallingApp | null;
  expires_at: Date;
  created_at: Date;
}

const AuthOneTimeCodeSchema = new Schema<IAuthOneTimeCode>(
  {
    purpose: { type: String, enum: ONE_TIME_CODE_PURPOSES, required: true },
    hash: { type: String, required: true },
    user_id: { type: Schema.Types.ObjectId, ref: MODELS.USER, required: true },
    auth_time: { type: Number, required: true, min: 0 },
    workspace_id: { type: String, default: null, maxlength: 64 },
    app: { type: String, enum: [...CALLING_APPS, null], default: null },
    expires_at: { type: Date, required: true },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false } },
);

/** The redemption lookup, and one digest per secret. */
AuthOneTimeCodeSchema.index({ hash: 1 }, { unique: true, name: 'auth_otc_hash' });

/** Housekeeping: Mongo removes a row once `expires_at` has passed (redemption does not rely on it). */
AuthOneTimeCodeSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'auth_otc_ttl' });

export const AuthOneTimeCodeModel = mongoose.model<IAuthOneTimeCode>(
  MODELS.AUTH_ONE_TIME_CODE,
  AuthOneTimeCodeSchema,
  COLLECTIONS.AUTH_ONE_TIME_CODE,
);

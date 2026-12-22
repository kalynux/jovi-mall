import { Types } from 'mongoose';
import { AuthOneTimeCodeModel, IAuthOneTimeCode } from '../models/auth-one-time-code.model';
import {
  OneTimeCodePurpose,
  ONE_TIME_CODE_TTL_SECONDS,
  generateOneTimeSecret,
  hashOneTimeSecret,
  isWellFormedOneTimeSecret,
  oneTimeCodeExpiry,
} from '../domain/one-time-secret';
import { CallingApp } from '../domain/workspace-decision';

/**
 * Mint and spend the workspace ticket and the handoff code (see `domain/one-time-secret.ts`).
 *
 * Spending is ONE `findOneAndDelete` filtered on the digest, the purpose and `expires_at > now`:
 * two concurrent redemptions of one secret produce exactly one winner, and an expired row is
 * never handed back even before the TTL monitor has removed it. A secret is spent by the attempt —
 * there is deliberately no "check, then delete" form that a caller could get wrong.
 */
export interface IssuedOneTimeCode {
  secret: string;
  expiresAt: Date;
  ttlSeconds: number;
}

export interface OneTimeCodeClaims {
  userId: string;
  authTime: number;
  workspaceId: string | null;
  /** The app that asked at login (tickets, O-4); null when none was sent. */
  app: CallingApp | null;
  /** When the secret was minted — dated against a password change at redemption. */
  createdAt: Date;
}

export class OneTimeCodeStore {
  async issue(
    purpose: OneTimeCodePurpose,
    claims: { userId: string; authTime: number; workspaceId?: string | null; app?: CallingApp | null },
    now: Date = new Date(),
  ): Promise<IssuedOneTimeCode> {
    const secret = generateOneTimeSecret();
    const expiresAt = oneTimeCodeExpiry(purpose, now);
    await AuthOneTimeCodeModel.create({
      purpose,
      hash: hashOneTimeSecret(purpose, secret),
      user_id: new Types.ObjectId(claims.userId),
      auth_time: claims.authTime,
      workspace_id: claims.workspaceId ?? null,
      app: claims.app ?? null,
      expires_at: expiresAt,
    });
    return { secret, expiresAt, ttlSeconds: ONE_TIME_CODE_TTL_SECONDS[purpose] };
  }

  /** Spend a secret. `null` for unknown, already spent, expired or malformed — one bucket. */
  async consume(purpose: OneTimeCodePurpose, secret: unknown, now: Date = new Date()): Promise<OneTimeCodeClaims | null> {
    if (!isWellFormedOneTimeSecret(secret)) return null;
    const row = await AuthOneTimeCodeModel.findOneAndDelete({
      hash: hashOneTimeSecret(purpose, secret),
      purpose,
      expires_at: { $gt: now },
    }).lean<IAuthOneTimeCode>().exec();
    if (!row) return null;
    return {
      userId: String(row.user_id),
      authTime: row.auth_time,
      workspaceId: row.workspace_id ?? null,
      app: row.app ?? null,
      createdAt: row.created_at,
    };
  }
}

export const oneTimeCodeStore = new OneTimeCodeStore();

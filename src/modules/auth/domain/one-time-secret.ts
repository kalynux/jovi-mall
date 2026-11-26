import { createHash, randomBytes } from 'crypto';

/**
 * The two single-use sign-in secrets of team accounts (TEAM-ACCOUNTS-PLAN § WP-5). Pure — no
 * Mongo, no Express — so `test:team` drives it with no infrastructure.
 *
 *   - **workspace ticket** — handed out by `login` when the person has several workspaces
 *     (`{ step: 'choose_workspace', ticket, workspaces }`); redeemed once at `POST …/workspace`.
 *     Five minutes: long enough to read a picker, short enough that a ticket left in a log is dead.
 *   - **handoff code** — handed out by `switch-workspace` when the chosen workspace lives in ANOTHER
 *     app; travels in a URL (`<APP_URL>/auth/handoff?code=…`) and is redeemed once at
 *     `POST …/handoff/redeem`. Sixty seconds: it is consumed by a redirect, not by a human.
 *
 * Both carry the SIGN-IN's `auth_time`, never a fresh one: choosing or switching a workspace proves
 * nothing new, so neither may reset the 90-day cap (Q-5, ADR-A03).
 *
 * ── Opaque, random, hashed at rest ──────────────────────────────────────────────
 * Same reasoning as the magic-link token (`messaging-login/domain/login-token.ts`): an opaque key
 * is revoked by deleting it, carries no account data into a URL bar, and needs no key management.
 * 32 random bytes as base64url (43 chars). The database holds only the SHA-256: a leaked
 * collection dump redeems nothing. No salt and no KDF on purpose — the input is 256 bits of
 * uniform randomness, so this is a lookup key, not a password hash, and a salt would break the
 * lookup.
 */

export const ONE_TIME_CODE_PURPOSES = ['workspace_ticket', 'handoff_code'] as const;
export type OneTimeCodePurpose = (typeof ONE_TIME_CODE_PURPOSES)[number];

/** Validity per purpose, in seconds. */
export const ONE_TIME_CODE_TTL_SECONDS: Readonly<Record<OneTimeCodePurpose, number>> = Object.freeze({
  workspace_ticket: 5 * 60,
  handoff_code: 60,
});

export const ONE_TIME_SECRET_BYTES = 32;
export const ONE_TIME_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A fresh secret. `randomBytes`, never `Math.random`; base64url so it is URL-safe as is. */
export function generateOneTimeSecret(): string {
  return randomBytes(ONE_TIME_SECRET_BYTES).toString('base64url');
}

/** Cheap pre-database reject for a value that cannot be one of ours. */
export function isWellFormedOneTimeSecret(value: unknown): value is string {
  return typeof value === 'string' && ONE_TIME_SECRET_PATTERN.test(value);
}

/**
 * The stored form. The PURPOSE is folded into the digest, so a workspace ticket presented as a
 * handoff code (or the reverse) misses the lookup by construction — on top of the `purpose`
 * filter the store also applies.
 */
export function hashOneTimeSecret(purpose: OneTimeCodePurpose, secret: string): string {
  return createHash('sha256').update(`${purpose}:${secret}`).digest('hex');
}

/** When a secret minted at `now` stops being redeemable. */
export function oneTimeCodeExpiry(purpose: OneTimeCodePurpose, now: Date): Date {
  return new Date(now.getTime() + ONE_TIME_CODE_TTL_SECONDS[purpose] * 1000);
}

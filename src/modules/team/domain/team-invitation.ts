import crypto from 'crypto';
import { normalizeEmailAddress, isEmailAddress } from '../../../core/validation/email';
import { normalizePhoneNumber, isE164 } from '../../../core/validation/phone';

/**
 * Invitations and the owner verbs — the PURE rules (TEAM-ACCOUNTS-PLAN § WP-4).
 *
 * No model, no repository, no clock: every function takes `now` and its inputs as arguments, so
 * `test:team-api` drives each rule DB-free. The services in `../services/` are the plumbing.
 *
 * ── The token ───────────────────────────────────────────────────────────────────
 * 32 random bytes, sent as base64url (43 characters), STORED as its SHA-256. The token is the
 * credential of three unauthenticated endpoints (preview, register, decline), so the database
 * never holds anything that would let a reader act on an invitation. Single use: every exit from
 * `invited` nulls the hash in the same write, and every lookup also requires `status: 'invited'`.
 * A resend ROTATES it — the old link stops working the moment the new one is minted.
 *
 * ── The address ─────────────────────────────────────────────────────────────────
 * D-6: an invitation is accepted only by the account holding the EXACT invited address. The
 * comparison is between two NORMALISED values — lower-cased email, or E.164 phone — produced by
 * the same functions that normalise `users.login_email` / `users.login_phone` on write
 * (`core/validation/{email,phone}`), so "exact" means the same thing on both sides.
 */

export const INVITE_TOKEN_BYTES = 32;
export const INVITE_TTL_DAYS = 7;
export const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
/** A resend rotates the token; an invitation may be resent this many times (plan § WP-4). */
export const MAX_INVITE_RESENDS = 5;

export type InviteChannel = 'email' | 'whatsapp';

/** A fresh invitation token (base64url, never stored). */
export function generateInviteToken(): string {
  return crypto.randomBytes(INVITE_TOKEN_BYTES).toString('base64url');
}

/** What is stored: the SHA-256 hex digest of the token. */
export function hashInviteToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A token is well-formed only as 43 base64url characters (32 bytes). Anything else is a 404. */
export function isWellFormedInviteToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function inviteExpiry(now: Date): Date {
  return new Date(now.getTime() + INVITE_TTL_MS);
}

/**
 * The stored form of an invited address, or `null` when it is not a valid one for the channel.
 * Email: trimmed + lower-cased, then the platform's email rule. WhatsApp: formatting stripped,
 * then E.164 — the same two functions `users.login_*` are normalised with.
 */
export function normalizeInviteAddress(channel: InviteChannel, raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (channel === 'email') {
    const email = normalizeEmailAddress(raw);
    return isEmailAddress(email) ? email : null;
  }
  const phone = normalizePhoneNumber(raw);
  return isE164(phone) ? phone : null;
}

/** The account login field an invitation of this channel is matched against. */
export function loginFieldFor(channel: InviteChannel): 'login_email' | 'login_phone' {
  return channel === 'email' ? 'login_email' : 'login_phone';
}

/**
 * D-6 — does this account hold the invited address? Both sides are normalised again here, so a
 * legacy row stored with formatting still compares on its canonical form. Never a substring or
 * case-insensitive "close enough": exact equality of the canonical values.
 */
export function accountHoldsInvitedAddress(
  invite: { channel: InviteChannel; address: string },
  account: { login_email?: string | null; login_phone?: string | null },
): boolean {
  const wanted = normalizeInviteAddress(invite.channel, invite.address);
  if (!wanted) return false;
  const held = normalizeInviteAddress(invite.channel, account[loginFieldFor(invite.channel)] ?? null);
  return held !== null && held === wanted;
}

/** Is this the OWNER's own address (`TEAM_CANNOT_INVITE_SELF`)? */
export function isOwnAddress(
  channel: InviteChannel,
  address: string,
  owner: { login_email?: string | null; login_phone?: string | null },
): boolean {
  return accountHoldsInvitedAddress({ channel, address }, owner);
}

/**
 * The invited address as an invitee preview shows it: enough to recognise, not enough to
 * harvest (`a•••@example.com`, `+237•••••4567`).
 */
export function maskInviteAddress(channel: InviteChannel, address: string): string {
  if (channel === 'email') {
    const at = address.lastIndexOf('@');
    if (at <= 0) return '•••';
    return `${address[0]}${'•'.repeat(Math.max(3, Math.min(at - 1, 6)))}${address.slice(at)}`;
  }
  if (address.length <= 8) return '•'.repeat(address.length);
  return `${address.slice(0, 4)}${'•'.repeat(address.length - 8)}${address.slice(-4)}`;
}

/** The lazy-expiry rule: an `invited` row is live until `invite.expires_at` (exclusive). */
export function isInvitationLive(row: { status: string; invite?: { expires_at?: Date | null } | null }, now: Date): boolean {
  const expires = row.invite?.expires_at;
  return row.status === 'invited' && !!expires && expires.getTime() > now.getTime();
}

// ─── Seats ──────────────────────────────────────────────────────────────────

/**
 * May one more seat be taken? `used` counts members holding a seat (active + suspended) AND live
 * invitations (D-4/Q-7); the owner holds none. `limit` is the plan's `max_team_members` — `0`
 * means no staff, and there is no unlimited value (WP-3).
 */
export function canTakeSeat(used: number, limit: number): boolean {
  const seats = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  return used < seats;
}

/**
 * May a SUSPENDED member come back? They already hold their seat (`is_member`), so the question
 * is whether the business is currently over its limit: `used ≤ limit`. When a downgrade left the
 * business over (plan-quota suspensions are counted too), an owner reinstatement would only make
 * the plan step suspend somebody else — refused instead (`TEAM_SEAT_LIMIT_REACHED`).
 */
export function canReinstateWithin(used: number, limit: number): boolean {
  const seats = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  return used <= seats;
}

/**
 * Whose suspension may the OWNER lift? Only their own. A plan-quota suspension returns when the
 * plan allows it (WP-3), an administrator's only through wi-admin (WP-12).
 */
export type ReinstateVerdict =
  | { ok: true }
  | { ok: false; status: string; suspendedReason: string | null };

export function ownerReinstateVerdict(row: { status: string; suspended_reason?: string | null }): ReinstateVerdict {
  if (row.status === 'suspended' && row.suspended_reason === 'owner') return { ok: true };
  return { ok: false, status: row.status, suspendedReason: row.suspended_reason ?? null };
}

/** The statuses each owner verb starts from — the CAS filter of each transition. */
export const VERB_FROM_STATUSES = Object.freeze({
  suspend: ['active'] as const,
  reinstate: ['suspended'] as const,
  remove: ['active', 'suspended'] as const,
  leave: ['active', 'suspended'] as const,
  revoke: ['invited'] as const,
  decline: ['invited'] as const,
  accept: ['invited'] as const,
  resend: ['invited'] as const,
  update: ['invited', 'active', 'suspended'] as const,
});

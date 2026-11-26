/**
 * The TEAM-SEAT axis of the plan quota (TEAM-ACCOUNTS-PLAN WP-3, D-4/Q-7) — pure.
 *
 * A vendor or agency plan grants `max_team_members` seats. A seat is held by a member who is
 * `active` or `suspended` (for any reason) and by an invitation that has not expired; the owner
 * holds none. A downgrade is enforced exactly as products are, and through the SAME cut-off
 * (`planCountCutoff`), so "oldest first" cannot mean two things on two axes:
 *
 *   1. members, oldest `joined_at` first (`_id` tie-break), keep their seats up to the limit;
 *      every other ACTIVE member is suspended `plan_quota` — never removed;
 *   2. members suspended by the OWNER or an ADMINISTRATOR are PINNED: they occupy a seat and
 *      are never suspended, restored or otherwise touched (room in a plan says nothing about
 *      why somebody else suspended them) — the disjointness rule products follow;
 *   3. live invitations get only the seats the members leave; any over that are revoked
 *      (`invite_revoked_quota`), NEWEST first. Invitations give way before members, which is
 *      what the plan's "pending invitations over the limit go first" means;
 *   4. an upgrade re-runs the identical computation against the bigger number, so `plan_quota`
 *      suspensions come back oldest-first by construction. A revoked invitation does NOT come
 *      back — `removed` is final; the owner invites again.
 *
 * ── Convergence ──────────────────────────────────────────────────────────────────
 * A `plan_quota`-suspended member is a `blocked` candidate: it holds its row but is what the
 * cut-off may release, so suspending one REDUCES the set the cut-off is trying to fit. That is
 * the products rule ("the count must exclude quota-suspended items"); without it a pass would
 * suspend the whole team and still find the business over its limit. Running the plan twice
 * against its own result changes nothing (pinned in `test:plan-quota`).
 *
 * Expired invitations are invisible here — they hold no seat (`liveInvitationFilter`) and are
 * never revoked by the quota; the lazy-expiry rule already treats them as gone.
 *
 * No database, no clock (the caller passes `now`), no I/O.
 */
import { planCountCutoff, QuotaCandidate } from './quota-cutoff';

/** The fields of one `team_members` row the seat step needs. */
export interface TeamSeatRow {
    id: string;
    status: 'invited' | 'active' | 'suspended' | 'removed';
    /** `owner` | `plan_quota` | `admin` on a suspended row; null otherwise. */
    suspendedReason: string | null;
    /** Seat order. Null on an invitation; a seated row without one falls back to `createdAt`. */
    joinedAt: Date | null;
    createdAt: Date;
    /** `invite.expires_at` — only read on an `invited` row. */
    inviteExpiresAt: Date | null;
}

/** What must change to bring a business's team inside its plan. */
export interface TeamSeatPlan {
    /** Live invitations to revoke (`invite_revoked_quota`), NEWEST first. */
    revokeInvites: string[];
    /** Active members to suspend (`plan_quota`), NEWEST first. */
    suspend: string[];
    /** `plan_quota`-suspended members to restore, OLDEST first. */
    restore: string[];
    /** Seated members holding a seat after the plan is applied (pinned included). */
    seatedAllowed: string[];
    /** Live invitations still holding a seat after the plan is applied. */
    invitesKept: string[];
}

export const TEAM_QUOTA_SUSPENSION_REASON = 'plan_quota';

const time = (d: Date | null | undefined): number => (d ? d.getTime() : 0);

/** Oldest first by the given instant, `_id` as the tie-break (fixed-length hex compares in order). */
function oldestFirst<T extends { id: string }>(rows: T[], at: (row: T) => number): T[] {
    return [...rows].sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Is this invitation still live at `now` (`status: 'invited'` and not past `expires_at`)? */
export function isLiveInvitation(row: TeamSeatRow, now: Date): boolean {
    return row.status === 'invited' && row.inviteExpiresAt !== null && row.inviteExpiresAt.getTime() > now.getTime();
}

/** The cut-off candidate for one seated member. */
export function toTeamSeatCandidate(row: TeamSeatRow): QuotaCandidate {
    const quotaSuspended = row.status === 'suspended' && row.suspendedReason === TEAM_QUOTA_SUSPENSION_REASON;
    return {
        id: row.id,
        blocked: quotaSuspended,
        // Suspended for anyone else's reason (owner, admin — or a reason-less legacy row, which
        // is treated as untouchable rather than guessed at): holds a seat, never moved.
        pinned: row.status === 'suspended' && !quotaSuspended,
    };
}

/**
 * Decide the seat transitions for one business.
 *
 * @param limit the plan's `max_team_members`. `0` means no staff; there is no unlimited value.
 *              A negative or non-finite number is treated as 0 (fail closed).
 */
export function planTeamSeats(rows: readonly TeamSeatRow[], limit: number, now: Date): TeamSeatPlan {
    const seats = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;

    const seated = oldestFirst(
        rows.filter((r) => r.status === 'active' || r.status === 'suspended'),
        (r) => time(r.joinedAt ?? r.createdAt),
    );
    const live = oldestFirst(rows.filter((r) => isLiveInvitation(r, now)), (r) => time(r.createdAt));

    const cut = planCountCutoff(seated.map(toTeamSeatCandidate), seats);

    const inviteBudget = Math.max(0, seats - cut.allowed.length);
    const invitesKept = live.slice(0, inviteBudget).map((r) => r.id);
    const revokeInvites = live.slice(inviteBudget).map((r) => r.id).reverse();

    return {
        revokeInvites,
        suspend: [...cut.toBlock].reverse(),
        restore: cut.toRelease,
        seatedAllowed: cut.allowed,
        invitesKept,
    };
}

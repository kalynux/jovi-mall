import type { ClientSession } from 'mongoose';

/**
 * `viewer.revoked` — cut a removed or suspended AGENCY staff member off the live map at once
 * (TEAM-ACCOUNTS-PLAN D-10, WP-11a/11b).
 *
 * ⚠ **A NO-OP TODAY.** TODO(WP-11b): write a `viewer.revoked` row through
 * `TrackingOutboxRepository.enqueue(..., session)` — array-form create, INSIDE the caller's
 * transaction — carrying `viewer_user_id` and `viewer_team_member_id`, and add both fields to
 * the explicit payload list in `tracking-dispatch.worker.ts`. It must not ship before WP-11a
 * (the geo-tracker consumer) is deployed: geo-tracker marks an unknown event type processed
 * and drops it, so a producer deployed first loses its first revocations for good.
 *
 * The call sites exist now so WP-11b changes ONE function rather than hunting for every place a
 * member stops having access. Callers today: the plan-quota seat step (`plan_quota`
 * suspensions of agency staff). WP-4 / WP-11b / WP-12 add the owner, admin, leave, role-change
 * and closure paths.
 *
 * `session` is required already, for the reason `teamMemberEventRepository.record` gives: the
 * revocation must commit with the change it describes, or not at all.
 */
export interface ViewerRevokedInput {
  /** The agency (profile `_id`) the person lost access to. Vendor staff never reach here. */
  agencyId: string;
  /** The person's `users._id`. */
  viewerUserId: string;
  /** The `team_members._id` — the `tm` claim their staff sockets were opened with. */
  viewerTeamMemberId: string;
  /** Why access ended — for the log line WP-11b may add; not part of the event contract yet. */
  reason: 'plan_quota' | 'owner' | 'admin' | 'removed' | 'left' | 'role_changed' | 'closed';
}

export async function emitViewerRevoked(input: ViewerRevokedInput, session: ClientSession): Promise<void> {
    // TODO(WP-11b): enqueue the `viewer.revoked` tracking-outbox row in `session`.
    void input;
    void session;
}

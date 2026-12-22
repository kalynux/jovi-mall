import { Types, type ClientSession } from 'mongoose';
import { TeamMemberModel } from '../models/team-member.model';
import { trackingOutboxEmitter } from '../../tracking-integration/services/tracking-outbox.emitter';

/**
 * `viewer.revoked` — cut a removed or suspended AGENCY staff member off the live map at once
 * (TEAM-ACCOUNTS-PLAN D-10, WP-11b; the geo-tracker consumer is WP-11a, `afe5497`).
 *
 * Writes one tracking-outbox row through `trackingOutboxEmitter.emitViewerRevoked` — the
 * outbox's only writer — which reaches `TrackingOutboxRepository.enqueue`'s ARRAY-form create
 * with the caller's `session`, so the row commits with the change it describes or not at all.
 * The dispatcher sends it as exactly
 * `{ eventId, type: 'viewer.revoked', viewerUserId, viewerTeamMemberId, occurredAt }`, and
 * geo-tracker drops every watcher of that (user, tm) pair with `authorization_expired`.
 *
 * ⚠ It must not reach a geo-tracker older than WP-11a: an unknown type is accepted with a 204
 * and marked processed, so a revocation sent first is lost for good (plan § 6: R2 before R3).
 *
 * Callers, every one inside its transaction: the plan-quota seat step (`plan_quota`), the
 * owner's suspend / remove, a member PATCH or a custom-role PATCH that loses `tracking.view`
 * (WP-4), leave (`team-me`), and the account-closure cascade (WP-11b,
 * `RoleClosureManifest.endTeamPresenceOfPerson`). WP-12 adds the administrator verbs, and owner
 * decision O-26 an administrator suspending an agency OWNER (`AdminUserService.suspend`: every
 * active staff seat of the agencies they own, reason `admin`).
 *
 * ── Agency staff only, checked against the row, not the caller ─────────────────
 * Vendors have no live map, and an owner session carries no `tm` — so a revocation is only ever
 * about an agency `team_members` row. The input names an agency but not a business TYPE, so the
 * row is read back IN THE SESSION (it sees the caller's own write) and the event is written only
 * when that row is an agency row of THAT agency held by THAT person. Anything else is ignored
 * with a warning rather than thrown: the caller is removing someone, and a removal must not roll
 * back because a revocation it did not need could not be written.
 */
export interface ViewerRevokedInput {
  /** The agency (profile `_id`) the person lost access to. Vendor staff never reach here. */
  agencyId: string;
  /** The person's `users._id`. */
  viewerUserId: string;
  /** The `team_members._id` — the `tm` claim their staff sockets were opened with. */
  viewerTeamMemberId: string;
  /** Why access ended. Stored on the outbox row (`reason`) for the operator; NOT sent on the wire. */
  reason: 'plan_quota' | 'owner' | 'admin' | 'removed' | 'left' | 'role_changed' | 'closed';
}

/** What the row check found — exported for `test:tracking-outbox`. */
export type ViewerRevokedVerdict = 'emit' | 'not_found' | 'not_agency' | 'other_business' | 'other_person' | 'missing_ids';

/** Pure: does this row justify a `viewer.revoked` for this input? */
export function viewerRevokedVerdict(
  input: Pick<ViewerRevokedInput, 'agencyId' | 'viewerUserId' | 'viewerTeamMemberId'>,
  row: { business_type?: string | null; business_id?: unknown; user_id?: unknown } | null,
): ViewerRevokedVerdict {
  if (!input.agencyId || !input.viewerUserId || !input.viewerTeamMemberId) return 'missing_ids';
  if (!row) return 'not_found';
  if (row.business_type !== 'agency') return 'not_agency';
  if (String(row.business_id) !== String(input.agencyId)) return 'other_business';
  if (String(row.user_id) !== String(input.viewerUserId)) return 'other_person';
  return 'emit';
}

export async function emitViewerRevoked(input: ViewerRevokedInput, session: ClientSession): Promise<void> {
    // Not caught: a read failing inside the transaction (a write conflict, a transient error) must
    // abort it so `runInTransactionWithRetry` retries the whole change, revocation included.
    const row = input.viewerTeamMemberId && Types.ObjectId.isValid(input.viewerTeamMemberId)
        ? await TeamMemberModel.findById(input.viewerTeamMemberId)
            .select('business_type business_id user_id')
            .session(session)
            .lean<{ business_type: string; business_id: unknown; user_id: unknown }>()
            .exec()
        : null;
    const verdict = viewerRevokedVerdict(input, row);
    if (verdict !== 'emit') {
        console.warn(
            `[viewer.revoked] not written (${verdict}) for team member ${input.viewerTeamMemberId || '∅'}, reason ${input.reason}`,
        );
        return;
    }
    await trackingOutboxEmitter.emitViewerRevoked(
        {
            agencyId: String(input.agencyId),
            viewerUserId: String(input.viewerUserId),
            viewerTeamMemberId: String(input.viewerTeamMemberId),
            reason: input.reason,
        },
        session,
    );
}

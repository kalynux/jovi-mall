import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { eventBus } from '../../../core/events/event-bus';
import { Violation } from '../domain/team-assignment';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { TeamMemberModel } from '../models/team-member.model';

/**
 * Small helpers the team services share (TEAM-ACCOUNTS-PLAN § WP-4). No service imports.
 */

/** A pure-rule refusal → the § 3.7 error. */
export function violationError(violation: Violation): ReturnType<typeof createAppError> {
  return createAppError(ERROR_CODES[violation.code], violation.status, undefined, violation.details);
}

/** MongoDB E11000, optionally on one named index. */
export function isDuplicateKey(error: unknown, indexName?: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const err = error as { code?: number; message?: string; errorResponse?: { errmsg?: string } };
  if (err.code !== 11000) return false;
  if (!indexName) return true;
  return `${err.message ?? ''} ${err.errorResponse?.errmsg ?? ''}`.includes(indexName);
}

/**
 * A compare-and-set missed: say why. The row is re-read OUTSIDE the transaction — a miss means
 * somebody else moved it, and the answer is its current status (`409 TEAM_MEMBER_STATUS_CONFLICT`,
 * `details.status`; conflict is a client-safe category, so the details reach the caller), or 404
 * when it is not this business's row at all.
 */
export async function casMissError(
  businessType: TeamBusinessType,
  businessId: string,
  memberId: string,
): Promise<ReturnType<typeof createAppError>> {
  const row = await TeamMemberModel.findOne({ _id: memberId, business_type: businessType, business_id: businessId })
    .select('status suspended_reason')
    .lean<{ status: string; suspended_reason?: string | null }>();
  if (!row) return createAppError(ERROR_CODES.TEAM_MEMBER_NOT_FOUND, 404);
  return createAppError(ERROR_CODES.TEAM_MEMBER_STATUS_CONFLICT, 409, undefined, {
    status: row.status,
    ...(row.status === 'suspended' ? { suspendedReason: row.suspended_reason ?? null } : {}),
  });
}

/**
 * A seat was freed (a member removed or leaving, an invitation revoked or declined) — tell the
 * plan-quota consumer, so a member suspended for the plan comes back NOW rather than at the
 * nightly sweep (WP-3). Post-commit and fire-and-forget, the bus convention: losing it costs
 * latency, never correctness, because the sweep's holding set still finds the business.
 */
/**
 * The invitee answered an invitation (owner decision 2026-12-23) — the vendor and agency
 * notification stacks tell the OWNER (`team.invitation_accepted` / `team.invitation_declined`,
 * owner-only). Post-commit and fire-and-forget like every bus event: the `team_member_events` row
 * written in the same transaction is the record, and the owner's activity view shows it either
 * way; losing this costs the notice, never the answer.
 *
 * `personName` is the name the member joined under (null when unknown, and always null on a
 * decline — nobody is signed in); `invitedAddress` is the address the OWNER typed, so showing it
 * back to them discloses nothing.
 */
export type TeamInvitationAnswer = 'team.invitation_accepted' | 'team.invitation_declined';
export interface TeamInvitationAnsweredPayload {
  businessType: TeamBusinessType;
  businessId: string;
  memberId: string;
  personName: string | null;
  invitedAddress: string;
}
export function publishInvitationAnswered(eventType: TeamInvitationAnswer, payload: TeamInvitationAnsweredPayload): void {
  void eventBus.publish(eventType, {
    eventType,
    aggregateId: payload.memberId,
    occurredAt: new Date(),
    payload,
  }).catch((error) => console.error(`[Team] ${eventType} publish failed:`, error));
}

export function publishSeatFreed(businessType: TeamBusinessType, businessId: string): void {
  void eventBus.publish('quota.capacity_freed', {
    eventType: 'quota.capacity_freed',
    aggregateId: businessId,
    occurredAt: new Date(),
    payload: { ownerType: businessType, ownerId: businessId },
  }).catch((error) => console.error('[Team] quota.capacity_freed publish failed:', error));
}

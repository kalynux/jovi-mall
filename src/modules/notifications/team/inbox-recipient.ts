import { Types } from 'mongoose';

/**
 * Whose inbox a vendor / agency notification query reads (TEAM-ACCOUNTS-PLAN WP-9). PURE.
 *
 * A notification row belongs to the business (`vendorId` / `agencyId`) AND to one recipient:
 * `recipientMemberId: null` is the OWNER's copy — every row written before team accounts, and
 * every owner row since — and a member id is that staff member's own copy.
 *
 * Every inbox query (list, unread count, mark one read, mark all read) spreads this filter, so:
 *   - the owner's queries carry `recipientMemberId: null` — which also matches a row with no
 *     such field at all, so no backfill was needed and the owner's inbox is byte-identical;
 *   - a staff member's carry their own member id — they can never read, count or mark the
 *     owner's notifications, or another member's.
 *
 * The member id comes from the SESSION (`req.auth.team.memberId`), never from a request.
 */
export function inboxRecipientFilter(
    recipientMemberId: string | Types.ObjectId | null | undefined,
): { recipientMemberId: Types.ObjectId | null } {
    return {
        recipientMemberId: recipientMemberId ? new Types.ObjectId(String(recipientMemberId)) : null,
    };
}

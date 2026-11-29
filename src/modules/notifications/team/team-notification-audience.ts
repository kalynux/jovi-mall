import { Types } from 'mongoose';
import { Language, isSupportedLanguage } from '../catalog/notification-i18n';
import {
    TeamBusinessType,
    TeamRoleAssignment,
    TeamVendorKind,
    CustomRolePermissions,
} from '../../team/domain/team-permission.catalog';
import { resolvePermissions } from '../../team/domain/team-presets';
import { findTopic, memberTopics, TeamNotificationTopic } from '../../team/domain/team-notification-topics';
import { locationMatches, scopeCoversAll, scopeCoversAny } from '../../team/domain/team-location';
import { scopeFromRow } from '../../team/domain/team-session';
import { ResolvedLocation, TeamScope } from '../../team/domain/team-scope.types';

/**
 * Who, besides the owner, receives a vendor or agency notification (TEAM-ACCOUNTS-PLAN WP-9,
 * § 3.4, owner decisions D-3 and Q-6). PURE — no model, repository or service import, so
 * `test:team-notify` drives every function here under bare ts-node.
 *
 * ── The rule, in one place ──────────────────────────────────────────────────────
 *   1. The OWNER receives every notification, exactly as before team accounts existed. Their
 *      delivery is not decided here; `dispatch` does it first and unchanged.
 *   2. A situation with NO topic (`topic: null`) is owner-only and reaches nobody else: team
 *      events, identity-verification results, account and security messages (a role-closure
 *      request), and any situation that belongs to no preference group.
 *   3. A member receives a topic when it is covered by their roles' permissions OR the owner
 *      gave it by name (`extra_topics`) — `memberTopics` over `resolvePermissions`, the same
 *      two functions `requireAuth` builds the session's `topics` with, so what a member's
 *      `team-context` says they receive is what they receive.
 *   4. …and when their locations match the event (`locationMatch` on the topic):
 *        none         every member holding the topic;
 *        unlocated    members holding "online & services" (bookings);
 *        order_parts  members covering AT LEAST ONE of the order's locations — or ALL of them
 *                     when the topic says `requiresAllLocations` (`orderPartCannotFulfil`);
 *        depot        members covering the depot the event is about.
 *      ⚠ When the event's locations could not be determined (an order that no longer exists, a
 *      product with no stock row), ONLY members ticked "all locations" receive it. A clerk
 *      limited to address A must never be told about an order nobody can place.
 *   5. Only `active` rows with a user. `invited`, `suspended` and `removed` receive nothing —
 *      the repository already reads `active` only; this is the second fence.
 */

/** The slice of a `team_members` row the decision reads. */
export interface AudienceMemberRow {
    _id: Types.ObjectId | string;
    user_id?: Types.ObjectId | string | null;
    status: string;
    roles?: ReadonlyArray<{ kind: string; key?: string | null; role_id?: unknown }> | null;
    extra_topics?: readonly string[] | null;
    scope?: Parameters<typeof scopeFromRow>[0];
    personal?: { notification_opt_in?: boolean | null; language?: string | null } | null;
}

export interface AudienceQuery {
    businessType: TeamBusinessType;
    /** The vendor's kind; null/undefined for an agency. */
    vendorKind?: TeamVendorKind | null;
    /** The situation's topic, or null for an owner-only situation. */
    topic: string | null;
    /**
     * The event's locations (resolved — `null` entries are the "online & services" bucket), or
     * `null` when they could not be determined. Ignored for `none` / `unlocated` topics.
     */
    locations: ResolvedLocation[] | null;
    /** People never copied (the business owner's own user id, the person who caused the event). */
    excludeUserIds?: ReadonlyArray<string | { toString(): string } | null | undefined>;
}

/** One member who receives the notification, with what delivery needs to know. */
export interface AudienceRecipient {
    memberId: string;
    userId: string;
    /** `personal.language` when the member set one; null = use the business's language. */
    language: Language | null;
    /** Q-6: the member opted in to the business's secondary channel. */
    optIn: boolean;
}

export interface AudiencePlan {
    /** Always true: the owner's delivery is unconditional (D-3: "the owner gets everything"). */
    owner: true;
    members: AudienceRecipient[];
}

/** The stored assignments in the shape `resolvePermissions` reads. */
export function assignmentsOfRow(roles: AudienceMemberRow['roles']): TeamRoleAssignment[] {
    const out: TeamRoleAssignment[] = [];
    for (const role of roles ?? []) {
        if (role.kind === 'preset' && role.key) out.push({ kind: 'preset', key: role.key });
        else if (role.kind === 'custom' && role.role_id) out.push({ kind: 'custom', role_id: String(role.role_id) });
    }
    return out;
}

/** The custom-role ids every row names — one `find` loads them all. */
export function customRoleIdsOfRows(rows: readonly AudienceMemberRow[]): string[] {
    const ids = new Set<string>();
    for (const row of rows) {
        for (const role of row.roles ?? []) {
            if (role.kind === 'custom' && role.role_id) ids.add(String(role.role_id));
        }
    }
    return [...ids];
}

/** Does a member's scope match this event for this topic? (rule 4) */
export function locationMatchFor(
    topic: TeamNotificationTopic,
    scope: TeamScope,
    locations: ResolvedLocation[] | null,
): boolean {
    if (scope.all) return true;
    switch (topic.locationMatch) {
        case 'none':
            return true;
        case 'unlocated':
            return locationMatches(scope, null);
        case 'depot':
        case 'order_parts': {
            if (!locations || locations.length === 0) return false; // unknown → "all locations" only
            return topic.requiresAllLocations
                ? scopeCoversAll(scope, locations)
                : scopeCoversAny(scope, locations);
        }
        default:
            return false;
    }
}

/** The topics one row receives (covered ∪ extra). */
export function rowTopics(
    row: AudienceMemberRow,
    customRoles: readonly CustomRolePermissions[],
    businessType: TeamBusinessType,
    vendorKind?: TeamVendorKind | null,
): ReadonlySet<string> {
    const permissions = resolvePermissions(assignmentsOfRow(row.roles), customRoles, businessType, vendorKind ?? null);
    return memberTopics(permissions, row.extra_topics ?? [], businessType);
}

/** Does this one row receive this event? (rules 2–5) */
export function memberReceives(
    row: AudienceMemberRow,
    customRoles: readonly CustomRolePermissions[],
    query: AudienceQuery,
): boolean {
    if (query.topic === null) return false;
    if (row.status !== 'active' || !row.user_id) return false;
    const excluded = new Set((query.excludeUserIds ?? []).filter((id) => id !== null && id !== undefined).map(String));
    if (excluded.has(String(row.user_id))) return false;

    const topic = findTopic(query.businessType, query.topic);
    if (!topic) return false;
    if (!rowTopics(row, customRoles, query.businessType, query.vendorKind).has(topic.key)) return false;

    return locationMatchFor(topic, scopeFromRow(row.scope ?? null), query.locations);
}

/**
 * The whole plan for one event: the owner (always) plus every member who receives it, in the
 * order the rows were given (the repository sorts by `joined_at`). One member per person: a
 * row naming the same user twice cannot happen (the unique seat index), but a duplicate here
 * would send them everything twice, so it is collapsed anyway.
 */
export function planAudience(
    rows: readonly AudienceMemberRow[],
    customRoles: readonly CustomRolePermissions[],
    query: AudienceQuery,
): AudiencePlan {
    const members: AudienceRecipient[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
        if (!memberReceives(row, customRoles, query)) continue;
        const userId = String(row.user_id);
        if (seen.has(userId)) continue;
        seen.add(userId);
        const language = row.personal?.language;
        members.push({
            memberId: String(row._id),
            userId,
            language: isSupportedLanguage(language) ? language : null,
            optIn: row.personal?.notification_opt_in === true,
        });
    }
    return { owner: true, members };
}

/** The language a member's copy is written in: their own choice, then the business's. */
export function recipientLanguage(memberLanguage: Language | null | undefined, businessLanguage: Language): Language {
    return memberLanguage && isSupportedLanguage(memberLanguage) ? memberLanguage : businessLanguage;
}

export type SecondaryChannel = 'telegram' | 'email' | 'whatsapp';

/** The channels the BUSINESS chose, read from its (owner-written) preference row. */
export interface BusinessChannelChoice {
    telegramEnabled?: boolean | null;
    emailEnabled?: boolean | null;
    whatsappEnabled?: boolean | null;
}

/** What the member has of their own. */
export interface MemberChannels {
    telegram: boolean;
    whatsapp: boolean;
    /** The member has a login email. */
    email: boolean;
}

/**
 * Q-6 / § 7: the secondary channel a member's copy also goes to, or null.
 *
 *   - only when the member OPTED IN (`personal.notification_opt_in`);
 *   - only the channel the BUSINESS chose (the owner's preference row — read, never written:
 *     staff cannot change it, the PATCH route is owner-only);
 *   - only when the member has that channel of their own (their own Telegram / WhatsApp
 *     connection, their own login email) — never the owner's address;
 *   - the platform's usual priority when several are on: telegram > email > whatsapp.
 */
export function memberSecondaryChannel(
    optIn: boolean,
    business: BusinessChannelChoice,
    member: MemberChannels,
): SecondaryChannel | null {
    if (!optIn) return null;
    if (business.telegramEnabled && member.telegram) return 'telegram';
    if (business.emailEnabled && member.email) return 'email';
    if (business.whatsappEnabled && member.whatsapp) return 'whatsapp';
    return null;
}

/** The idempotency key of a member's copy: one copy per member per notification, ever. */
export function memberCopyKey(ownerKey: string, memberId: string): string {
    return `${ownerKey}:tm:${memberId}`;
}

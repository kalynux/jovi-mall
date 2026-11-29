import { Types } from 'mongoose';
import { teamMemberRepository } from '../../team/repositories/team-member.repository';
import { teamRoleRepository } from '../../team/repositories/team-role.repository';
import { TeamBusinessType, TeamVendorKind } from '../../team/domain/team-permission.catalog';
import { findTopic } from '../../team/domain/team-notification-topics';
import { TeamContext } from '../../team/domain/team-context.types';
import { ResolvedLocation } from '../../team/domain/team-scope.types';
import { locationKey } from '../../team/domain/team-location';
import { resolvedProductLocation } from '../../team/domain/team-scope';
import { loadOrderParts, loadVendorScopeFacts } from '../../team/services/team-scope-context.service';
import { ProductModel } from '../../catalog/models/product.model';
import { AgencyStockLevelModel } from '../../inventory/models/agency-stock-level.model';
import { UserModel } from '../../users/user.model';
import { connectionService } from '../../channel-connections';
import { logger } from '../../../core/logging';
import {
    AudienceRecipient,
    MemberChannels,
    customRoleIdsOfRows,
    planAudience,
} from './team-notification-audience';

/**
 * The IMPURE half of the team fan-out (TEAM-ACCOUNTS-PLAN WP-9): it loads the facts
 * `team-notification-audience.ts` decides on — the business's active members and their custom
 * roles, the event's locations, a member's own channels.
 *
 * ⚠ Nothing here writes the business's preference row, or anything else: the secondary channel
 * a member's copy may use is read from that row by the handler and never changed (§ 7).
 *
 * Cost: a business with NO active staff pays one indexed query per notification and nothing
 * else — locations are resolved only once someone could receive the event.
 */

/** What an event says about where it happened. */
export type EventLocationSpec =
    /** An order of this vendor — its parts' locations (implicit part for an order older than parts). */
    | { order: string | Types.ObjectId | null | undefined }
    /** A product of this vendor — where it is collected from now. */
    | { product: string | Types.ObjectId | null | undefined }
    /** A product this AGENCY stores — the depots holding a shelf of it. */
    | { agencyProduct: string | Types.ObjectId | null | undefined }
    | undefined;

/** A context that is NOT the owner's, so `loadVendorScopeFacts` actually loads (it returns nothing for an owner). */
const FACTS_PROBE: TeamContext = Object.freeze({
    isOwner: false,
    memberId: null,
    permissions: new Set<string>(),
    scope: { all: false, locations: [], include_unlocated: false },
    topics: new Set<string>(),
});

const isId = (value: unknown): value is string | Types.ObjectId =>
    value !== null && value !== undefined && Types.ObjectId.isValid(String(value));

const unique = (locations: ResolvedLocation[]): ResolvedLocation[] => {
    const seen = new Set<string>();
    return locations.filter((l) => {
        const key = locationKey(l);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

/**
 * The event's locations, or `null` when they cannot be determined (then only "all locations"
 * members receive it — see the audience rules).
 */
export async function resolveEventLocations(
    businessType: TeamBusinessType,
    businessId: string,
    spec: EventLocationSpec,
): Promise<ResolvedLocation[] | null> {
    if (!spec) return null;

    if ('order' in spec) {
        if (businessType !== 'vendor' || !isId(spec.order)) return null;
        const loaded = await loadOrderParts(String(spec.order), businessId);
        if (!loaded) return null;
        return unique(loaded.parts.flatMap((part) => part.locations));
    }

    if ('product' in spec) {
        if (businessType !== 'vendor' || !isId(spec.product)) return null;
        const product = await ProductModel.findOne({ _id: spec.product, vendorId: businessId })
            .select('type delivery')
            .lean()
            .exec();
        if (!product) return null;
        const agencyId = (product as { delivery?: { agency_id?: unknown } }).delivery?.agency_id;
        const facts = await loadVendorScopeFacts(businessId, FACTS_PROBE, agencyId ? [String(agencyId)] : []);
        return [resolvedProductLocation(product as never, facts)];
    }

    if ('agencyProduct' in spec) {
        if (businessType !== 'agency' || !isId(spec.agencyProduct)) return null;
        const depotIds = await AgencyStockLevelModel.distinct('location_id', {
            agency_id: new Types.ObjectId(businessId),
            product_id: new Types.ObjectId(String(spec.agencyProduct)),
            deletedAt: null,
        }).exec();
        const locations = (depotIds as unknown[])
            .filter((id) => id !== null && id !== undefined)
            .map((id) => ({ kind: 'agency_depot' as const, id: String(id), agency_id: businessId }));
        return locations.length > 0 ? unique(locations) : null;
    }

    return null;
}

export interface AudienceRequest {
    businessType: TeamBusinessType;
    businessId: string;
    vendorKind?: TeamVendorKind | null;
    /** The situation's topic; `null` = owner-only, and nothing is loaded. */
    topic: string | null;
    locations?: EventLocationSpec;
    /** Never copied: the owner (they have their own delivery) and whoever caused the event. */
    excludeUserIds?: ReadonlyArray<string | { toString(): string } | null | undefined>;
}

/** The staff members who receive one event (the owner is handled by `dispatch` itself). */
export async function teamAudienceFor(request: AudienceRequest): Promise<AudienceRecipient[]> {
    if (request.topic === null) return [];
    const topic = findTopic(request.businessType, request.topic);
    if (!topic) {
        // A topic name the catalog does not know is a programming error at the call site; the
        // owner still got the notification, so log rather than throw.
        logger().warn({ topic: request.topic, businessType: request.businessType }, 'notifications: unknown team topic, no fan-out');
        return [];
    }

    const rows = await teamMemberRepository.listActive(request.businessType, request.businessId);
    if (rows.length === 0) return [];

    const customIds = customRoleIdsOfRows(rows as never[]);
    const customRoles = customIds.length > 0
        ? await teamRoleRepository.findByIds(request.businessType, request.businessId, customIds)
        : [];

    const needsLocations = topic.locationMatch === 'order_parts' || topic.locationMatch === 'depot';
    const locations = needsLocations
        ? await resolveEventLocations(request.businessType, request.businessId, request.locations)
        : null;

    return planAudience(
        rows as never[],
        customRoles.map((role) => ({ _id: role._id, permissions: role.permissions })),
        {
            businessType: request.businessType,
            vendorKind: request.vendorKind ?? null,
            topic: request.topic,
            locations,
            excludeUserIds: request.excludeUserIds,
        },
    ).members;
}

export interface MemberContacts {
    /** The member's own login email — never the business's address. */
    email: string | null;
    channels: MemberChannels;
}

/** A member's OWN channels: their login email and their own messaging connections. */
export async function memberContacts(userId: string): Promise<MemberContacts> {
    const [user, connections] = await Promise.all([
        UserModel.findById(userId).select('login_email').lean().exec(),
        connectionService.getConnectionMap(userId),
    ]);
    const email = (user as { login_email?: string } | null)?.login_email ?? null;
    return {
        email,
        channels: {
            telegram: !!connections.telegram,
            whatsapp: !!connections.whatsapp,
            email: !!email,
        },
    };
}

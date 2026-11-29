import { NextFunction, Request, Response } from 'express';
import { runAsDelegatedFollower } from './ticket-delegation.context';
import mongoose from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';
import { TeamContext } from '../../team/domain/team-context.types';
import { agencyDepotScope, isAllLocations, orderVisible, productFilter } from '../../team/domain/team-scope';
import {
    agencyInScopeProductIds,
    loadVendorScopeFacts,
    partsOfOrder,
} from '../../team/services/team-scope-context.service';
import { OrderModel } from '../../orders/order.model';
import { ShipmentModel } from '../../shipments/shipment.model';
import { ProductModel } from '../../catalog/models/product.model';
import { TicketFollowerModel } from '../models/ticket-follower.model';
import { TicketModel } from '../models/ticket.model';
import {
    TicketBusinessType,
    TicketScopeFacts,
    TicketScopeSubject,
    scopeLookupsFor,
    staffTicketVisible,
} from '../domain/ticket-team-scope';

/**
 * A STAFF member's access to the business's tickets (TEAM-ACCOUNTS-PLAN WP-9). The rule is
 * `domain/ticket-team-scope.ts`; this file loads its facts and wires it into Express.
 *
 * ── The owner is untouched ──────────────────────────────────────────────────────
 * Every function returns before any query for an owner session (`staffActorOf` → null), so the
 * owner's ticket list, detail and writes behave exactly as before: follower-keyed.
 *
 * ── How a staff member passes the follower checks ───────────────────────────────
 * The ticket services decide access with `isFollower(ticketId, userId)` in about ten places
 * (detail, status, priority, assign, edit, notes, attachments). A staff member is usually not a
 * follower — the BUSINESS is, through its owner. Rather than threading a second identity
 * through every one of those signatures (and attributing a member's note to the owner), the
 * route's `:id` / `:ticketId` param handler (`staffTicketParam`) decides the member's access
 * ONCE — the business is a party AND the ticket is inside their locations, else the existing
 * `404 TICKET_NOT_FOUND` — and, when it holds, runs the rest of the request inside an
 * AsyncLocalStorage scope that names (this user, this ticket). `TicketFollowerRepository
 * .isFollower` honours that scope for exactly that pair and nothing else, so authorship stays
 * the member's own and no follower row is ever written for them.
 *
 * ⚠ The scope is opened ONLY by `staffTicketParam`, which is mounted only on the vendor and
 * agency ticket routers. No customer, agent, bot or admin path can open it.
 */

/** A staff session acting for a business, or null (owner, or not a business session). */
export interface StaffTicketActor {
    team: TeamContext;
    businessType: TicketBusinessType;
    businessId: string;
    /** The business owner's user id — whose `role` follower row makes a ticket the business's. */
    ownerUserId: string;
    userId: string;
}

type AuthShape = {
    role?: string;
    user?: { id?: string; _id?: { toString(): string } };
    role_entity?: { _id?: { toString(): string }; user_id?: { toString(): string } };
};

export function staffActorOf(req: Request): StaffTicketActor | null {
    const team = teamContextOf(req);
    if (team.isOwner || !team.memberId) return null;
    const auth = (req as Request & { auth?: AuthShape }).auth;
    const role = auth?.role;
    if (role !== 'vendor' && role !== 'agency') return null;
    const businessId = auth?.role_entity?._id?.toString();
    const ownerUserId = auth?.role_entity?.user_id?.toString();
    const userId = auth?.user?.id ?? auth?.user?._id?.toString();
    if (!businessId || !ownerUserId || !userId) return null;
    return { team, businessType: role, businessId, ownerUserId, userId };
}

/** Every ticket the business is a party to (its owner follows it in the business role). */
export async function businessTicketIds(actor: StaffTicketActor): Promise<mongoose.Types.ObjectId[]> {
    const ids = await TicketFollowerModel.distinct('ticket_id', {
        user_id: new mongoose.Types.ObjectId(actor.ownerUserId),
        role: actor.businessType,
    }).exec();
    return ids as mongoose.Types.ObjectId[];
}

/** Load what `staffTicketVisible` needs for these tickets — one query per kind at most. */
export async function scopeFactsFor(
    actor: StaffTicketActor,
    tickets: readonly TicketScopeSubject[],
): Promise<TicketScopeFacts> {
    const empty = { orderVisible: new Map(), shipmentOrder: new Map(), productVisible: new Map() };
    if (isAllLocations(actor.team)) {
        return { allLocations: true, includeUnlocated: true, ...empty };
    }
    const facts: TicketScopeFacts & {
        orderVisible: Map<string, boolean>;
        shipmentOrder: Map<string, string | null>;
        productVisible: Map<string, boolean>;
    } = { allLocations: false, includeUnlocated: actor.team.scope.include_unlocated === true, ...empty };

    const { orderIds, shipmentIds, productIds } = scopeLookupsFor(tickets, actor.businessType);

    if (actor.businessType === 'agency') {
        if (productIds.length > 0) {
            const inScope = await agencyInScopeProductIds(actor.businessId, agencyDepotScope(actor.team, actor.businessId));
            const allowed = new Set(inScope ?? productIds);
            for (const id of productIds) facts.productVisible.set(id, allowed.has(id));
        }
        return facts;
    }

    if (shipmentIds.length > 0) {
        const shipments = await ShipmentModel.find({ _id: { $in: shipmentIds } }).select('order_id').lean().exec();
        for (const s of shipments as Array<{ _id: mongoose.Types.ObjectId; order_id?: mongoose.Types.ObjectId }>) {
            const orderId = s.order_id ? String(s.order_id) : null;
            facts.shipmentOrder.set(String(s._id), orderId);
            if (orderId) orderIds.push(orderId);
        }
    }

    if (orderIds.length > 0) {
        const orders = await OrderModel.find({ _id: { $in: [...new Set(orderIds)] }, vendor_id: actor.businessId })
            .select('fulfillment_status location_parts items._id items.delivery.agency_id items.delivery.pickup_location.source items.delivery.pickup_location.vendor_address_id items.delivery.pickup_location.agency_address_id')
            .lean()
            .exec();
        for (const order of orders) {
            const parts = await partsOfOrder(order as never);
            facts.orderVisible.set(String((order as { _id: unknown })._id), orderVisible(parts, actor.team));
        }
    }

    if (productIds.length > 0) {
        const scopeFacts = await loadVendorScopeFacts(actor.businessId, actor.team);
        const rows = await ProductModel.find({
            _id: { $in: productIds },
            vendorId: actor.businessId,
            ...productFilter(actor.team, scopeFacts),
        }, { _id: 1 }).lean().exec();
        const allowed = new Set(rows.map((r) => String(r._id)));
        for (const id of productIds) facts.productVisible.set(id, allowed.has(id));
    }

    return facts;
}

/** The business's tickets this member may see (the list's `_id` filter). */
export async function visibleBusinessTicketIds(actor: StaffTicketActor): Promise<mongoose.Types.ObjectId[]> {
    const ids = await businessTicketIds(actor);
    if (ids.length === 0 || isAllLocations(actor.team)) return ids;
    const tickets = await TicketModel.find({ _id: { $in: ids }, deletedAt: null })
        .select('entity_type entity_id')
        .lean()
        .exec();
    const subjects = tickets as unknown as Array<TicketScopeSubject & { _id: mongoose.Types.ObjectId }>;
    const facts = await scopeFactsFor(actor, subjects);
    return subjects.filter((t) => staffTicketVisible(t, actor.businessType, facts)).map((t) => t._id);
}

/** May this member reach this one ticket? (The business is a party, and it is in scope.) */
export async function staffCanReachTicket(actor: StaffTicketActor, ticketId: string): Promise<boolean> {
    if (!mongoose.Types.ObjectId.isValid(ticketId)) return false;
    const party = await TicketFollowerModel.exists({
        ticket_id: new mongoose.Types.ObjectId(ticketId),
        user_id: new mongoose.Types.ObjectId(actor.ownerUserId),
        role: actor.businessType,
    });
    if (!party) return false;
    const ticket = await TicketModel.findOne({ _id: ticketId, deletedAt: null }).select('entity_type entity_id').lean().exec();
    if (!ticket) return false;
    const subject = ticket as unknown as TicketScopeSubject;
    return staffTicketVisible(subject, actor.businessType, await scopeFactsFor(actor, [subject]));
}

/**
 * A staff member may open a ticket only about something inside their locations. The refusal is
 * the referenced resource's existing 404 (an order or product they cannot see "does not exist").
 */
export async function assertStaffMayReference(actor: StaffTicketActor, entityType: string, entityId: string): Promise<void> {
    const subject: TicketScopeSubject = { entity_type: entityType, entity_id: entityId };
    if (staffTicketVisible(subject, actor.businessType, await scopeFactsFor(actor, [subject]))) return;
    if (entityType === 'PRODUCT') throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);
    throw createAppError(ERROR_CODES.ORDER_NOT_FOUND, 404);
}

/**
 * `router.param` handler for `:id` and `:ticketId` on the VENDOR and AGENCY ticket routers.
 *
 *   - owner session → `next()` at once (no query, today's behaviour);
 *   - staff without `tickets.manage` → `next()`; the route's own `requirePermission` refuses;
 *   - staff who may not reach the ticket → `404 TICKET_NOT_FOUND` (never 403: whether a ticket
 *     they cannot reach exists is not theirs to learn);
 *   - staff who may → the rest of the request runs inside the delegation scope (see header).
 */
export function staffTicketParam(req: Request, _res: Response, next: NextFunction, value: unknown): void {
    const actor = staffActorOf(req);
    if (!actor || !actor.team.permissions.has('tickets.manage')) return next();
    const ticketId = String(value);
    staffCanReachTicket(actor, ticketId)
        .then((ok) => {
            if (!ok) return next(createAppError(ERROR_CODES.TICKET_NOT_FOUND, 404));
            runAsDelegatedFollower({ userId: actor.userId, ticketId }, () => next());
        })
        .catch(next);
}

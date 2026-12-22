import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { VendorOrderService } from '../../orders/vendor-order.service';
import { VendorRefundService } from '../service/vendor-refund.service';
import {
    ListOrdersQuerySchema,
    UpdateFulfillmentStatusSchema,
    BulkUpdateFulfillmentStatusSchema,
    BulkDispatchToAgencySchema,
    DispatchToAgencySchema,
    UpdateDeliveryAgencySchema,
    RevokeEntitlementSchema,
    RestoreEntitlementSchema,
    CreateNoteSchema,
    TimelineQuerySchema,
    RefundRequestSchema,
    OrderPartParamsSchema,
    CannotFulfilPartSchema
} from '../validators/vendor-order.validator';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';
import { assertCoversAllParts, isAllLocations } from '../../team/domain/team-scope';
import { loadOrderParts } from '../../team/services/team-scope-context.service';

const vendorOrderService = new VendorOrderService();
const vendorRefundService = new VendorRefundService();

/** The envelope `message` per refund-request status (REFUND-FLOW-PLAN § 4). */
const REFUND_STATUS_MESSAGE: Partial<Record<string, string>> = {
    completed: 'Refund completed',
    sending: 'Refund is being sent to the customer',
    approved: 'Refund approved and queued to send',
    awaiting_approval: 'Refund requested — waiting for an administrator to approve it',
    waiting_for_cash: 'Refund approved — waiting for the cash to reach the platform',
    failed: 'Refund could not be sent — an administrator will retry or settle it',
};

/**
 * Vendor Order Controller
 *
 * HTTP layer for vendor order management.
 *
 * RESPONSIBILITIES:
 * - Extract data from HTTP request
 * - Validate with Zod schemas
 * - Call service layer
 * - Format HTTP response
 *
 * Errors raised in services (createAppError) and Zod validation errors propagate
 * to the global error handler via asyncHandler — never written inline.
 *
 * SECURITY:
 * - All routes protected by requireAuth + requireRole(['vendor']) middleware
 * - Vendor can only access their own orders (extracted from req.auth)
 */
export class VendorOrderController {
    /**
     * GET /api/vendor/orders
     *
     * List orders with filters and pagination
     */
    static listOrders = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();

        // Validate query parameters
        const query = ListOrdersQuerySchema.parse(req.query);

        // Build filters
        const filters: any = {};
        if (query.status) filters.status = query.status;
        if (query.paymentStatus) filters.paymentStatus = query.paymentStatus;
        if (query.paymentMethod) filters.paymentMethod = query.paymentMethod;  // COD vs prepaid
        if (query.orderType) filters.orderType = query.orderType;  // NEW: Order type filter
        if (query.customerId) filters.customerId = query.customerId;  // NEW: Scope to one customer
        if (query.dateFrom) filters.dateFrom = new Date(query.dateFrom);
        if (query.dateTo) filters.dateTo = new Date(query.dateTo);
        if (query.q) filters.q = query.q;

        // Build pagination
        const pagination = {
            page: query.page,
            limit: query.limit,
            sort: { [query.sortBy]: query.sortOrder === 'asc' ? 1 as const : -1 as const }
        };

        // Location scope (TEAM-ACCOUNTS-PLAN WP-6): a limited member lists only orders with a
        // part at their locations; the owner's list is unchanged.
        const result = await vendorOrderService.listOrders(vendorId, filters, pagination, teamContextOf(req));

        res.json({
            success: true,
            data: result.data,
            meta: result.meta
        });
    });

    /**
     * GET /api/vendor/orders/:id
     *
     * Get order details
     */
    static getOrderDetails = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        const order = await vendorOrderService.getOrderDetails(orderId, vendorId, teamContextOf(req));

        res.json({
            success: true,
            data: order
        });
    });

    /**
     * PATCH /api/vendor/orders/:id/status
     *
     * Update fulfillment status
     *
     * BUSINESS RULES:
     * - Enforces state machine transitions
     * - Prevents updates to terminal states
     * - Validates payment status before advancing fulfillment
     */
    static updateFulfillmentStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        // Validate request body
        const { status } = UpdateFulfillmentStatusSchema.parse(req.body);

        // `processing` (confirm) and `cancelled` need EVERY location part for a limited member
        // (403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS); confirming one's own part is the parts route.
        const order = await vendorOrderService.updateFulfillmentStatus(orderId, vendorId, status, {
            team: teamContextOf(req),
            userId: req.auth!.user._id.toString(),
        });

        res.json({
            success: true,
            data: order,
            message: `Order status updated to '${status}'`
        });
    });

    /**
     * POST /api/vendor/orders/bulk/status
     *
     * Bulk-update fulfillment status for many orders at once. Each order is
     * validated independently (ownership, state machine, payment coupling,
     * dispute hold) — orders that fail their own check are reported in
     * `data.failed` without blocking the rest of the batch. Always returns 200
     * for a well-formed request; per-order outcomes live in the response body.
     */
    static bulkUpdateFulfillmentStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();

        const { orderIds, status } = BulkUpdateFulfillmentStatusSchema.parse(req.body);

        const result = await vendorOrderService.bulkUpdateFulfillmentStatus(orderIds, vendorId, status, {
            team: teamContextOf(req),
            userId: req.auth!.user._id.toString(),
        });

        res.json({
            success: true,
            data: result,
            message: `${result.succeeded.length} of ${result.total} order(s) updated to '${status}'`
                + (result.failed.length > 0 ? `, ${result.failed.length} failed` : '')
        });
    });

    /**
     * POST /api/vendor/orders/bulk/dispatch
     *
     * Bulk-dispatch many paid physical orders to their delivery agency/agencies.
     * Orders that aren't dispatchable (unpaid, digital, disputed, not found) are
     * reported in `data.failed` without blocking the rest of the batch.
     */
    static bulkDispatchToAgency = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();

        const { orderIds, force } = BulkDispatchToAgencySchema.parse(req.body);

        const result = await vendorOrderService.bulkDispatchToAgency(orderIds, vendorId, {
            force: force === true,
            userId: req.auth!.user.id,
            team: teamContextOf(req),
        });

        res.json({
            success: true,
            data: result,
            message: `${result.succeeded.length} of ${result.total} order(s) dispatched`
                + (result.failed.length > 0 ? `, ${result.failed.length} failed` : '')
        });
    });

    /**
     * POST /api/vendor/orders/:id/dispatch
     *
     * Explicitly dispatch a reviewed, paid order to its delivery agency —
     * advances `pending` shipments to `assigned`, making them visible on the
     * agency's own dashboard. The manual counterpart to the vendor's
     * `auto_redirect_orders_to_agency` setting.
     */
    static dispatchToAgency = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        const { force } = DispatchToAgencySchema.parse(req.body ?? {});

        const result = await vendorOrderService.dispatchToAgency(orderId, vendorId, {
            force: force === true,
            userId: req.auth!.user.id,
            team: teamContextOf(req),
        });

        res.json({
            success: true,
            data: result,
            message: result.dispatchedShipments > 0
                ? `Order dispatched to ${result.dispatchedShipments} shipment(s)' delivery agency`
                : 'Nothing to dispatch — order already dispatched or has no pending shipments'
        });
    });

    /**
     * GET /api/vendor/orders/:id/timeline
     *
     * Get order timeline (audit trail)
     */
    static getTimeline = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        // Validate query parameters
        const query = TimelineQuerySchema.parse(req.query);

        const pagination = {
            page: query.page,
            limit: query.limit,
            sort: { created_at: -1 as const }  // Newest first
        };

        const result = await vendorOrderService.getTimeline(orderId, vendorId, pagination);

        res.json({
            success: true,
            data: result.data,
            meta: result.meta
        });
    });

    /**
     * POST /api/vendor/orders/:id/notes
     *
     * Add vendor-internal note
     */
    static addNote = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const userId = req.auth!.user._id.toString();  // Note author
        const orderId = req.params.id;

        // Validate request body
        const { message } = CreateNoteSchema.parse(req.body);

        const note = await vendorOrderService.addNote(orderId, vendorId, userId, message);

        res.json({
            success: true,
            data: note,
            message: 'Note added successfully'
        });
    });

    /**
     * GET /api/vendor/orders/:id/notes/:noteId
     *
     * Get a single vendor-internal note by ID.
     * Used to fetch the full note content from a timeline noteId reference.
     */
    static getNote = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const noteId = req.params.noteId;

        const note = await vendorOrderService.getNoteById(noteId, vendorId);
        // The note must belong to THIS order: the location-scope guard checked `:id`, so a note
        // of another order must not be readable through it (WP-6).
        if (note.orderId !== req.params.id) throw createAppError(ERROR_CODES.ORDER_NOT_FOUND, 404);

        res.json({
            success: true,
            data: note
        });
    });

    /**
     * GET /api/vendor/orders/:id/notes
     *
     * Get vendor-internal notes for order
     */
    static getNotes = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        const notes = await vendorOrderService.getNotes(orderId, vendorId);

        res.json({
            success: true,
            data: notes
        });
    });

    /**
     * PATCH /api/vendor/orders/:id/delivery-agency
     *
     * Reassign the delivery agency for a single item of a physical order.
     *
     * BUSINESS RULES:
     * - Only for physical orders
     * - Item-scoped: other items keep their own agency (an order may be split
     *   across several agencies)
     * - Item must still be pending/assigned (not already dispatched)
     * - Not allowed for delivered/cancelled orders
     * - Timeline entry created
     */
    static updateDeliveryAgency = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        // Validate request body
        const { itemId, deliveryAgencyId, force } = UpdateDeliveryAgencySchema.parse(req.body);

        const order = await vendorOrderService.updateDeliveryAgency(
            orderId,
            vendorId,
            itemId,
            deliveryAgencyId,
            { force: force === true, userId: req.auth!.user.id }
        );

        res.json({
            success: true,
            data: order,
            message: 'Delivery agency updated successfully'
        });
    });

    /**
     * GET /api/vendor/orders/:id/entitlements
     *
     * Get digital entitlements for order
     *
     * NEW: Phase 2 - View entitlements
     */
    static getOrderEntitlements = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        const entitlements = await vendorOrderService.getOrderEntitlements(
            orderId,
            vendorId
        );

        res.json({
            success: true,
            data: entitlements,
            meta: {
                count: entitlements.length,
                activeCount: entitlements.filter(e => e.isActive).length,
                revokedCount: entitlements.filter(e => e.isRevoked).length,
                expiredCount: entitlements.filter(e => e.isExpired).length
            }
        });
    });

    /**
     * POST /api/vendor/entitlements/:id/revoke
     *
     * Revoke digital entitlement
     *
     * NEW: Phase 2 - Revoke customer access
     */
    static revokeEntitlement = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const entitlementId = req.params.id;

        // Validate request body
        const { reason } = RevokeEntitlementSchema.parse(req.body);

        const result = await vendorOrderService.revokeEntitlement(
            entitlementId,
            vendorId,
            reason
        );

        res.json({
            success: true,
            data: result,
            message: 'Entitlement revoked successfully'
        });
    });

    /**
     * POST /api/vendor/entitlements/:id/restore
     *
     * Restore revoked digital entitlement
     *
     * NEW: Phase 2 - Restore customer access
     */
    static restoreEntitlement = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const entitlementId = req.params.id;

        // Validate request body
        const { reason } = RestoreEntitlementSchema.parse(req.body);

        const result = await vendorOrderService.restoreEntitlement(
            entitlementId,
            vendorId,
            reason
        );

        res.json({
            success: true,
            data: result,
            message: 'Entitlement restored successfully'
        });
    });

    /**
     * GET /api/vendor/orders/:id/refund-eligibility
     *
     * Returns whether the order can be refunded under the vendor's return policy
     * and order state, plus the policy-allowed maximum. Frontend uses this to
     * show/hide the refund action and prefill the amount.
     */
    static getRefundEligibility = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const orderId = req.params.id;

        const eligibility = await vendorRefundService.getEligibility(vendorId, orderId);

        res.json({ success: true, data: eligibility });
    });

    /**
     * POST /api/vendor/orders/:id/refund
     *
     * Open a refund REQUEST on a paid, refundable order (REFUND-FLOW-PLAN § 4). Amount defaults
     * to the policy-computed maximum and may be overridden downward within that max. ⚠ The
     * answer is the request: `status` is `completed` (card), `sending` (a transfer to the number
     * that paid), `awaiting_approval` (an administrator decides — COD, no paying number) or
     * `failed`. See `api-doc/vendor/FRONTEND-CHANGELOG-refund-flow.md`.
     */
    static refundOrder = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const initiatedBy = req.auth!.user._id.toString();
        const orderId = req.params.id;

        const input = RefundRequestSchema.parse(req.body);

        // A refund is WHOLE-ORDER, like cancel (owner decision O-5): a limited member needs every
        // location part — 403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS otherwise. (Visibility was the
        // route guard's; an order with no part of theirs is already a 404.)
        const team = teamContextOf(req);
        if (!isAllLocations(team)) {
            const loaded = await loadOrderParts(orderId, vendorId);
            if (!loaded) throw createAppError(ERROR_CODES.ORDER_NOT_FOUND, 404);
            assertCoversAllParts(loaded.parts, team, 'refund');
        }

        const result = await vendorRefundService.refund(vendorId, orderId, input, initiatedBy);

        res.json({
            success: true,
            data: result,
            message: REFUND_STATUS_MESSAGE[result.status] ?? 'Refund request recorded'
        });
    });

    /**
     * POST /api/vendor/orders/:id/parts/:partId/confirm
     *
     * Confirm the caller's LOCATION PART of an order (TEAM-ACCOUNTS-PLAN WP-6, Q-1b). When it
     * is the last part to be confirmed, the order moves to `processing` through the same
     * transition the whole-order confirm uses (`data.advanced: true`).
     */
    static confirmPart = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id: orderId, partId } = OrderPartParamsSchema.parse(req.params);

        const order = await vendorOrderService.confirmPart(orderId, vendorId, partId, {
            team: teamContextOf(req),
            userId: req.auth!.user._id.toString(),
        });

        res.json({
            success: true,
            data: order,
            message: order.advanced ? 'Part confirmed — the order is now processing' : 'Part confirmed'
        });
    });

    /**
     * POST /api/vendor/orders/:id/parts/:partId/cannot-fulfil  { reason }
     *
     * Mark the caller's part as one their location cannot supply. The order does not move;
     * `order.part_cannot_fulfil` is published for the owner's and managers' alert.
     */
    static cannotFulfilPart = asyncHandler(async (req: Request, res: Response): Promise<void> => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id: orderId, partId } = OrderPartParamsSchema.parse(req.params);
        const { reason } = CannotFulfilPartSchema.parse(req.body ?? {});

        const order = await vendorOrderService.cannotFulfilPart(orderId, vendorId, partId, reason, {
            team: teamContextOf(req),
            userId: req.auth!.user._id.toString(),
        });

        res.json({ success: true, data: order, message: 'Part marked as cannot be fulfilled' });
    });
}

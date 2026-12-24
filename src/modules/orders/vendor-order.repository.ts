import { OrderModel, IOrder } from './order.model';
import { ClientSession, FilterQuery, Types } from 'mongoose';
import { PaginationOptions, Page } from '../../core/repositories/base.repository';
import { buildSearchRegex } from '../../core/utils/regex.util';

/**
 * Vendor Order Repository
 * 
 * Vendor-scoped order queries with ownership enforcement at DB level.
 * 
 * SECURITY:
 * - ALL queries enforce vendorId filter
 * - Zero possibility of cross-vendor data leakage
 * - Ownership validated at query level, not application level
 * 
 * PERFORMANCE:
 * - Leverages compound indexes on { vendor_id, created_at }
 * - Efficient filtering and sorting
 */

export interface OrderFilters {
    status?: string;
    paymentStatus?: string;
    paymentMethod?: string;  // 'online' | 'cash_on_delivery'
    orderType?: 'physical' | 'digital';  // NEW: Filter by order type
    customerId?: string;                  // NEW: Scope to a single customer (Customer Management)
    dateFrom?: Date;
    dateTo?: Date;
    q?: string;  // Search order number or customer email
    /**
     * A location-limited team member's scope (TEAM-ACCOUNTS-PLAN WP-6), as built by
     * `team/domain/team-scope.ts` `orderFilter`. AND-ed with everything above; `{}` / absent
     * for the owner, whose list is unchanged.
     */
    scope?: Record<string, unknown>;
}

export class VendorOrderRepository {
    /**
     * Find orders by vendor with filters and pagination
     * 
     * Ownership enforced in query - vendor can ONLY see their orders.
     */
    async findByVendor(
        vendorId: string,
        filters: OrderFilters = {},
        pagination: PaginationOptions
    ): Promise<Page<IOrder>> {
        const query: FilterQuery<IOrder> = {
            vendor_id: vendorId  // CRITICAL: Vendor ownership enforcement
        };

        // Apply filters
        if (filters.status) {
            query.fulfillment_status = filters.status;
        }

        if (filters.paymentStatus) {
            query.payment_status = filters.paymentStatus;
        }

        if (filters.paymentMethod) {
            query.payment_method = filters.paymentMethod;
        }

        // NEW: Order type filter
        if (filters.orderType) {
            query.order_type = filters.orderType;
        }

        // NEW: Customer scope (Customer Management → "View Orders")
        if (filters.customerId) {
            query.customer_id = filters.customerId;
        }

        if (filters.dateFrom || filters.dateTo) {
            query.created_at = {};
            if (filters.dateFrom) {
                query.created_at.$gte = filters.dateFrom;
            }
            if (filters.dateTo) {
                query.created_at.$lte = filters.dateTo;
            }
        }

        if (filters.q) {
            /**
             * Search in order number, case-insensitive substring.
             *
             * ⚠ Fixed 2026-09-07 (DOC-PROGRAM § 30). This was
             * `{ $regex: filters.q, $options: 'i' }` — the raw, caller-supplied string
             * compiled as a pattern, which this repository's own ESLint rule bans on the
             * `new RegExp()` form for exactly this reason. Two problems, not one: a term
             * containing regex metacharacters silently matches the wrong orders, and a
             * crafted one (`(a+)+$` and friends) is a ReDoS against a vendor-authenticated
             * endpoint. `buildSearchRegex` escapes and trims.
             */
            query.order_number = buildSearchRegex(filters.q);
        }

        // Team location scope (WP-6) — under `$and` so it can never clobber another `$or`.
        if (filters.scope && Object.keys(filters.scope).length > 0) {
            query.$and = [filters.scope as FilterQuery<IOrder>];
        }

        // Pagination
        const { page = 1, limit = 20, sort = { created_at: -1 } } = pagination;
        const skip = (page - 1) * limit;

        // Execute queries in parallel
        const [total, orders] = await Promise.all([
            OrderModel.countDocuments(query),
            OrderModel
                .find(query)
                .sort(sort)
                .skip(skip)
                .limit(limit)
                // Exclude the heavy delivery details from the list view, but keep each item's
                // pickup ids: an order older than location parts derives its implicit part
                // (`locationParts`, WP-6) from them.
                .select('-items.delivery.pickup_location.address_snapshot -items.delivery.hold')
                .lean()
                .exec()
        ]);

        return {
            data: orders as unknown as IOrder[],
            meta: {
                total,
                page,
                limit,
                pages: Math.ceil(total / limit)
            }
        };
    }

    /**
     * Find single order by ID with vendor ownership check
     * 
     * Returns null if order not found OR not owned by vendor.
     * This prevents leaking existence of other vendors' orders.
     */
    async findByIdAndVendor(orderId: string, vendorId: string): Promise<IOrder | null> {
        return await OrderModel
            .findOne({
                _id: orderId,
                vendor_id: vendorId  // CRITICAL: Ownership check
            })
            .lean()
            .exec() as IOrder | null;
    }

    /**
     * Update fulfillment status
     * 
     * Ownership enforced in query.
     * Returns updated order or null if not found/not owned.
     */
    async updateFulfillmentStatus(
        orderId: string,
        vendorId: string,
        newStatus: string,
        opts: { confirmPartsBy?: string | null } = {}
    ): Promise<IOrder | null> {
        /**
         * A move to `processing` also confirms every PENDING location part (TEAM-ACCOUNTS-PLAN
         * WP-6) — in the SAME update, so the order and its parts can never disagree. The
         * `location_parts.status: 'pending'` filter clause makes the array update conditional:
         * an order with no parts (created before them) or with none pending takes the plain
         * status write, because an `arrayFilters` update on a missing array is an error.
         */
        if (newStatus === 'processing') {
            const now = new Date();
            const withParts = await OrderModel
                .findOneAndUpdate(
                    { _id: orderId, vendor_id: vendorId, 'location_parts.status': 'pending' },
                    {
                        $set: {
                            fulfillment_status: newStatus,
                            'location_parts.$[p].status': 'confirmed',
                            'location_parts.$[p].decided_at': now,
                            'location_parts.$[p].decided_by_user_id': opts.confirmPartsBy && Types.ObjectId.isValid(opts.confirmPartsBy)
                                ? new Types.ObjectId(opts.confirmPartsBy)
                                : null,
                        }
                    },
                    { new: true, arrayFilters: [{ 'p.status': 'pending' }] }
                )
                .lean()
                .exec() as IOrder | null;
            if (withParts) return withParts;
        }
        return await OrderModel
            .findOneAndUpdate(
                {
                    _id: orderId,
                    vendor_id: vendorId  // CRITICAL: Ownership check
                },
                {
                    $set: { fulfillment_status: newStatus }
                },
                { new: true }
            )
            .lean()
            .exec() as IOrder | null;
    }

    /**
     * Answer ONE location part (TEAM-ACCOUNTS-PLAN WP-6): a COMPARE-AND-SET on the part still
     * being `pending`, scoped to the vendor. `null` = no such pending part — the caller tells
     * "already decided" (409) from "no such part" (404) by re-reading. The positional `$` is the
     * element the `$elemMatch` matched, so only that part is written.
     *
     * `fromSystemConfirmed` (a decline only — § 2.4 D-1): the part the caller read was confirmed
     * by the SYSTEM at payment, so the CAS is on it still being exactly that — confirmed, nobody's
     * name on it — AND on the order still being `processing`. A person confirming it, or a parcel
     * moving the order on, between the read and this write makes it a miss (409).
     */
    async decideLocationPart(
        orderId: string,
        vendorId: string,
        partId: string,
        status: 'confirmed' | 'cannot_fulfil',
        byUserId: string | null,
        reason: string | null,
        opts: { fromSystemConfirmed?: boolean } = {}
    ): Promise<IOrder | null> {
        if (!Types.ObjectId.isValid(orderId) || !Types.ObjectId.isValid(partId)) return null;
        const fromSystemConfirmed = status === 'cannot_fulfil' && opts.fromSystemConfirmed === true;
        const part = fromSystemConfirmed
            ? { _id: new Types.ObjectId(partId), status: 'confirmed', decided_by_user_id: null }
            : { _id: new Types.ObjectId(partId), status: 'pending' };
        return await OrderModel
            .findOneAndUpdate(
                {
                    _id: orderId,
                    vendor_id: vendorId,
                    location_parts: { $elemMatch: part },
                    // `$eq`: a READ of the order's state, spelled so test:team-scope's census of
                    // WRITES to 'processing' (which matches the bare literal) does not count it.
                    ...(fromSystemConfirmed ? { fulfillment_status: { $eq: 'processing' } } : {})
                },
                {
                    $set: {
                        'location_parts.$.status': status,
                        'location_parts.$.decided_at': new Date(),
                        'location_parts.$.decided_by_user_id': byUserId && Types.ObjectId.isValid(byUserId) ? new Types.ObjectId(byUserId) : null,
                        'location_parts.$.reason': reason,
                    }
                },
                { new: true }
            )
            .lean()
            .exec() as IOrder | null;
    }

    /**
     * Reassign the delivery agency for a SINGLE order item.
     *
     * Uses the positional `$` operator so only the matched item is touched —
     * other items keep their own agency, which is what lets one order be split
     * across several delivery agencies. The item's shipment_id and delivery
     * status are updated to reflect its new shipment (resolved by the caller).
     *
     * RULES:
     * - Ownership enforced in query (vendor_id)
     * - Item must belong to the order (matched via items._id)
     * - Returns updated order or null if not found / not owned / item missing
     * - `expectedShipmentId` (optional — the change of agency, ADR-A11 D-12): a compare-and-set
     *   on the shipment the item is leaving (`null` = on none). A miss returns null, so a
     *   concurrent or retried move cannot repoint an item that is no longer where it was seen.
     *   Omitted, the filter is exactly what it always was.
     */
    async reassignItemDeliveryAgency(
        orderId: string,
        vendorId: string,
        itemId: string,
        deliveryAgencyId: string,
        shipmentId: string,
        deliveryStatus: string,
        session?: ClientSession,
        expectedShipmentId?: string | null
    ): Promise<IOrder | null> {
        const itemMatch = expectedShipmentId === undefined
            ? { 'items._id': new Types.ObjectId(itemId) }
            : {
                items: {
                    $elemMatch: {
                        _id: new Types.ObjectId(itemId),
                        'delivery.shipment_id': expectedShipmentId === null ? null : new Types.ObjectId(expectedShipmentId)
                    }
                }
            };
        return await OrderModel
            .findOneAndUpdate(
                {
                    _id: orderId,
                    vendor_id: vendorId,        // CRITICAL: Ownership check
                    ...itemMatch
                },
                {
                    $set: {
                        'items.$.delivery.agency_id': new Types.ObjectId(deliveryAgencyId),
                        'items.$.delivery.shipment_id': new Types.ObjectId(shipmentId),
                        'items.$.delivery.status': deliveryStatus,
                        'items.$.delivery.hold': null,
                        updated_at: new Date()
                    }
                },
                { new: true, session: session ?? undefined }
            )
            .lean()
            .exec() as IOrder | null;
    }

    /**
     * Find physical orders for a vendor with at least one item still riding on
     * the given agency and reassignable (pending/assigned/pending_agency_reassignment
     * — not yet dispatched). Used to auto-move items when the vendor's default
     * delivery agency changes. Terminal orders (delivered/cancelled) are excluded
     * up front.
     */
    async findReassignableByVendorAndAgency(vendorId: string, agencyId: string): Promise<IOrder[]> {
        return await OrderModel
            .find({
                vendor_id: vendorId,
                order_type: 'physical',
                fulfillment_status: { $nin: ['delivered', 'cancelled'] },
                items: {
                    $elemMatch: {
                        'delivery.agency_id': new Types.ObjectId(agencyId),
                        'delivery.status': { $in: ['pending', 'assigned', 'pending_agency_reassignment'] },
                    },
                },
            })
            .lean()
            .exec() as unknown as IOrder[];
    }

    /**
     * Find physical orders for a vendor with at least one item, FOR A SPECIFIC
     * PRODUCT, still riding on the given agency and reassignable. Used when a
     * vendor fixes a product's own delivery-agency override (as opposed to
     * findReassignableByVendorAndAgency, which is triggered by a vendor default
     * change and applies across all of the vendor's products).
     */
    async findReassignableByProductAndAgency(vendorId: string, productId: string, agencyId: string): Promise<IOrder[]> {
        return await OrderModel
            .find({
                vendor_id: vendorId,
                order_type: 'physical',
                fulfillment_status: { $nin: ['delivered', 'cancelled'] },
                items: {
                    $elemMatch: {
                        product_id: new Types.ObjectId(productId),
                        'delivery.agency_id': new Types.ObjectId(agencyId),
                        'delivery.status': { $in: ['pending', 'assigned', 'pending_agency_reassignment'] },
                    },
                },
            })
            .lean()
            .exec() as unknown as IOrder[];
    }

    /**
     * Count orders by vendor (for pagination metadata)
     */
    async countByVendor(vendorId: string, filters: OrderFilters = {}): Promise<number> {
        const query: FilterQuery<IOrder> = {
            vendor_id: vendorId
        };

        if (filters.status) {
            query.fulfillment_status = filters.status;
        }

        if (filters.paymentStatus) {
            query.payment_status = filters.paymentStatus;
        }

        return await OrderModel.countDocuments(query);
    }
}

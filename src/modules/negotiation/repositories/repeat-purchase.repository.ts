/**
 * The read behind the repeat-purchase price (REPEAT-PURCHASE-PRICE-PLAN D-1): one customer's
 * recent order lines for one variant.
 *
 * ── Scoping ─────────────────────────────────────────────────────────────────
 *
 * `customerId` is the **Customer profile** id — `orders.customer_id` (ref `MODELS.CUSTOMER`),
 * the same id the cart, the negotiation session (`negotiation_sessions.customer_id`) and the
 * negotiated-price port's `context.customerId` all carry. Never a `users` id; the two are not
 * interchangeable (see `BotIdentityService`).
 *
 * ── What it returns ─────────────────────────────────────────────────────────
 *
 * Order items are EMBEDDED in the order document, so a "line" is one `items[]` element. The
 * unit price is the line's `price` (unit price at the time of order), never `total_amount` or
 * `price_breakdown.*`: the 2026-12-24 incident was the bot quoting 71 000 (items + delivery)
 * as the price of a 70 000 item (O-2).
 *
 * The query already leaves out cancelled and refunded orders, with a filter BUILT from the
 * rule's own exported lists so the two cannot disagree; the rule re-checks regardless. It reads
 * nothing older than `since` (the service passes the lapsed horizon), newest first, capped at
 * `limit` orders. Index: `order_customer_item_variant`
 * (`{ customer_id, items.variant_id, created_at: -1 }`, `migrate:repeat-price-index`).
 */
import { ClientSession, Types } from 'mongoose';

import { OrderModel } from '../../orders/order.model';
import {
    REPEAT_EXCLUDED_FULFILLMENT_STATUSES,
    REPEAT_EXCLUDED_PAYMENT_STATUSES,
    RepeatCandidateLine,
} from '../domain/repeat-price.rule';

export interface RepeatPurchaseQuery {
    customerId: string;
    variantId: string;
    /** Read no order created before this instant. */
    since: Date;
    /** At most this many orders. */
    limit: number;
}

export interface IRepeatPurchaseRepository {
    recentLines(query: RepeatPurchaseQuery, options?: { session?: ClientSession }): Promise<RepeatCandidateLine[]>;
}

interface OrderLinesRow {
    _id: Types.ObjectId;
    order_number: string;
    created_at: Date;
    fulfillment_status: string;
    payment_status: string;
    items: { variant_id: Types.ObjectId; price: number }[];
}

export class RepeatPurchaseRepositoryMongo implements IRepeatPurchaseRepository {
    /** `options.session` for the checkout recheck, which must see the order state it commits against. */
    async recentLines(
        query: RepeatPurchaseQuery,
        options?: { session?: ClientSession },
    ): Promise<RepeatCandidateLine[]> {
        // A malformed id cannot match anything; answering "no purchase" beats a CastError.
        if (!Types.ObjectId.isValid(query.customerId) || !Types.ObjectId.isValid(query.variantId)) return [];
        const variantObjectId = new Types.ObjectId(query.variantId);

        const rows = await OrderModel.find({
            customer_id: new Types.ObjectId(query.customerId),
            'items.variant_id': variantObjectId,
            created_at: { $gte: query.since },
            fulfillment_status: { $nin: [...REPEAT_EXCLUDED_FULFILLMENT_STATUSES] },
            payment_status: { $nin: [...REPEAT_EXCLUDED_PAYMENT_STATUSES] },
        }, null, options?.session ? { session: options.session } : {})
            .sort({ created_at: -1 })
            .limit(query.limit)
            .select('order_number created_at fulfillment_status payment_status items.variant_id items.price')
            .lean<OrderLinesRow[]>()
            .exec();

        const lines: RepeatCandidateLine[] = [];
        for (const row of rows) {
            for (const item of row.items ?? []) {
                if (!variantObjectId.equals(item.variant_id)) continue;
                lines.push({
                    unitPrice: item.price,
                    orderId: row._id.toString(),
                    orderNumber: row.order_number,
                    orderedAt: row.created_at,
                    fulfillmentStatus: row.fulfillment_status,
                    paymentStatus: row.payment_status,
                });
            }
        }
        return lines;
    }
}

export const repeatPurchaseRepository = new RepeatPurchaseRepositoryMongo();

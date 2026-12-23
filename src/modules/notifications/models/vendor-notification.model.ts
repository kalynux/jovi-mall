import mongoose, { Schema, Document } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';

/**
 * Notification Types
 * 
 * Covers all operationally critical vendor events.
 */
export type NotificationType =
    | 'order.created'
    | 'order.created.partial'
    | 'order.cancelled'
    /**
     * One LOCATION of a mixed order said it cannot supply its part (TEAM-ACCOUNTS-PLAN WP-6/WP-9,
     * owner decision Q-1b). Goes to the owner and to members with `orders.manage` covering ALL of
     * the order's locations — the people who can move the part or cancel the order. Gated by
     * `orderPartCannotFulfil` (default ON). No WhatsApp template yet: in-window only.
     */
    | 'order.part_cannot_fulfil'
    | 'booking.created'
    | 'booking.cancelled'
    // Appointment moves (2026-10-26, owner decisions D-8/D-9) — see notification-catalog.ts.
    | 'booking.rescheduled'
    | 'booking.reschedule_requested'
    | 'booking.reschedule_accepted'
    | 'booking.reschedule_declined'
    /** The customer used their one reminder on this appointment (BOOKING-PARTY-REMINDER-PLAN). */
    | 'booking.reminder'
    /** The customer's answer to the shop's proposed price (BOOKING-PRICE-PROPOSAL-PLAN). */
    | 'booking.price_accepted'
    | 'booking.price_declined'
    | 'payment.received.partial'
    | 'payment.received.full'
    | 'storage.alert'
    | 'connection.request_received'
    | 'connection.approved'
    | 'connection.rejected'
    | 'connection.reapproval_needed'
    | 'payout.requested'
    | 'payout.paid'
    | 'payout.rejected'
    /**
     * The gateway did not complete the transfer.
     *
     * ⚠ **Not terminal, and not a rejection.** A rejected payout returns the amount to the
     * available balance; this one leaves it held in `requested_balance`, so the vendor cannot
     * request again (one open request per owner) until an administrator retries the send or
     * rejects it. Published since the payout-execution work and consumed by nothing until
     * now — the only payout outcome where silence freezes money.
     */
    | 'payout.transfer_failed'
    // A delivery agency declined a shipment; the vendor must reassign it.
    | 'shipment.rejected'
    // Subscription plan lifecycle (billing).
    | 'plan.expiring'
    | 'plan.expired'
    /**
     * Stock adjustment on a SKU an agency warehouses for this vendor. On such a SKU
     * `variant.stock` moves only with both signatures, so:
     * `received` — the agency proposed a quantity, and it is the vendor's to answer;
     * `approved` / `rejected` — the agency answered a proposal the vendor made.
     *
     * No `withdrawn`, matching `connection.*`.
     */
    | 'storage.stock_request.received'
    | 'storage.stock_request.approved'
    | 'storage.stock_request.rejected'
    /**
     * Things the storage agency did unilaterally to one of this vendor's products.
     * These have no vendor-side decision to make — the agency's warehouse layout and
     * its rent are its own — but the vendor must not discover them by noticing a
     * product missing from the storefront.
     */
    | 'storage.depot_changed'
    | 'storage.product_suspended'
    | 'storage.product_unsuspended'
    /**
     * COD limits (2026-10-02). Auto-redirect did NOT dispatch one of this order's COD
     * shipments: handing it over would push the agency past its own cash limit, or past
     * this vendor's `maxCashPerAgency`. The order screen is where "dispatch anyway"
     * (force) and "change agency" live, so it deep-links there.
     */
    | 'shipment.cod_limit_held'
    /**
     * Per-shipment delivery-fee proposals (2026-10-02). `received` and `edited` are the
     * vendor's to answer (approve/reject on the order); `withdrawn` is informational — the
     * proposer took it back, or the shipment moved on and the system closed it.
     */
    | 'delivery_fee_proposal.received'
    | 'delivery_fee_proposal.edited'
    | 'delivery_fee_proposal.withdrawn'
    /** ADR-A11 (D-10): the customer declined a change-agency difference — the vendor covers it. */
    | 'delivery_fee_proposal.customer_declined'
    /** 2026-10-14 — the agency answered the fee THIS vendor proposed. */
    | 'delivery_fee_proposal.agency_approved'
    | 'delivery_fee_proposal.agency_rejected'
    /**
     * Role closure (ADR-A10). `account.closure_requested` — an administrator asked to close
     * this vendor's SHOP; nothing happens unless the vendor confirms while signed in. Gated by
     * NO preference: a setting that silenced it would let the request expire unseen. Copy
     * says "close", never "delete" (ADR-A02 D-2).
     * `connection.ended_by_closure` — the AGENCY on the other end of a connection closed its
     * account, so the connection ended. Gated by `connectionUpdated`, like every `connection.*`.
     */
    | 'account.closure_requested'
    | 'connection.ended_by_closure'
    /**
     * A PROVIDER's service listing (SERVICE-LISTINGS-PLAN § C-5): approved, rejected, paused
     * (out of credits, taken offline, over the plan), live again, or its YouTube video is gone.
     * Preference `listingUpdates` (owner decision O-19, 2026-11-29; default ON) mutes the
     * owner's copy only; staff holding `listings.manage` receive them as topic `listingUpdates`.
     */
    | 'listing.approved'
    | 'listing.rejected'
    | 'listing.suspended'
    | 'listing.resumed'
    | 'listing.video_unavailable'
    /**
     * A customer's review of the provider's listing went public (2026-11-08, owner RS-8). No
     * WhatsApp template (RS-11): in-window only, every other channel delivers.
     */
    | 'listing.review_published'
    /**
     * Team accounts (owner decision 2026-12-23): the person the OWNER invited accepted, or
     * declined. OWNER-ONLY (topic null — staff are not told about hiring), gated by no preference.
     * No WhatsApp template: in-window only, every other channel delivers.
     */
    | 'team.invitation_accepted'
    | 'team.invitation_declined';

/**
 * Aggregate Types
 *
 * The domain entity that triggered this notification.
 *
 * `storage` is MEDIA quota (`storage.alert`). Product warehousing gets its own two:
 * `stock_request` (a StockAdjustmentRequest) and `product` (the agency's unilateral
 * depot/suspension actions, which are keyed on the product). Reusing `storage` for
 * all of it would send three unrelated deep-links to one screen.
 */
export type AggregateType =
    | 'order'
    | 'booking'
    | 'payment'
    | 'storage'
    | 'connection'
    | 'payout'
    | 'plan'
    | 'stock_request'
    | 'product'
    /** A role-closure request (ADR-A10) — `aggregateId` is the request id. */
    | 'account'
    /** A provider's service listing — `aggregateId` is the listing id. */
    | 'listing'
    /** A team seat (team accounts) — `aggregateId` is the `team_members` row id. */
    | 'team';

/**
 * Delivery Channels
 * 
 * Historical snapshot of channels used at notification creation time.
 */
export type DeliveryChannel = 'in-app' | 'email' | 'telegram' | 'whatsapp' | 'push';

/**
 * Notification Action (deep-link)
 *
 * The clickable action for a notification, localized in the vendor's language.
 * Lets the frontend open the relevant page when a notification is clicked —
 * the same action surfaced as a button on the secondary channels.
 *
 * - `label`: localized button text, e.g. "View order"
 * - `path`:  relative deep-link the SPA can route to, e.g. "orders/665f…"
 * - `url`:   absolute deep-link (present only when VENDOR_APP_URL is configured)
 */
export interface NotificationAction {
    label: string;
    path: string;
    url?: string;
}

/**
 * Vendor Notification Interface
 *
 * In-app notifications are the primary source of truth.
 * Secondary channels (email, telegram, whatsapp) are fire-and-forget.
 */
export interface IVendorNotification extends Document {
    vendorId: mongoose.Types.ObjectId;
    type: NotificationType;
    title: string;
    message: string;
    aggregateType: AggregateType;
    aggregateId: mongoose.Types.ObjectId;
    action?: NotificationAction;
    deliveredVia: DeliveryChannel[];
    deliveryErrors?: Array<{ channel: DeliveryChannel; error: string; failedAt: Date }>;
    isRead: boolean;
    readAt: Date | null;
    idempotencyKey: string;
    /**
     * Whose copy this is (TEAM-ACCOUNTS-PLAN WP-9): `null` = the vendor OWNER's (every row
     * written before team accounts, where the field is absent, reads the same); otherwise the
     * `team_members._id` of the staff member it was fanned out to. See `team/inbox-recipient.ts`.
     */
    recipientMemberId: mongoose.Types.ObjectId | null;
    createdAt: Date;
}

const VendorNotificationSchema = new Schema<IVendorNotification>(
    {
        vendorId: {
            type: Schema.Types.ObjectId,
            ref: MODELS.VENDOR,
            required: true,
            index: true
        },
        type: {
            type: String,
            enum: [
                'order.created',
                'order.created.partial',
                'order.cancelled',
                // ⚠ Hand-kept: every member of the union above must be here too.
                'order.part_cannot_fulfil',
                'booking.created',
                'booking.cancelled',
                'booking.rescheduled',
                'booking.reschedule_requested',
                'booking.reschedule_accepted',
                'booking.reschedule_declined',
                'booking.reminder',
                'booking.price_accepted',
                'booking.price_declined',
                'payment.received.partial',
                'payment.received.full',
                'storage.alert',
                'connection.request_received',
                'connection.approved',
                'connection.rejected',
                'connection.reapproval_needed',
                'payout.requested',
                'payout.paid',
                'payout.rejected',
                // ⚠ Added here as well as to the union above — this list is hand-kept, so a
                // situation present in one and absent from the other throws a Mongoose
                // ValidationError at write time that no typecheck catches.
                'payout.transfer_failed',
                'shipment.rejected',
                'plan.expiring',
                'plan.expired',
                'storage.stock_request.received',
                'storage.stock_request.approved',
                'storage.stock_request.rejected',
                'storage.depot_changed',
                'storage.product_suspended',
                'storage.product_unsuspended',
                // ⚠ Hand-kept: every member of the union above must be here too.
                'shipment.cod_limit_held',
                'delivery_fee_proposal.received',
                'delivery_fee_proposal.edited',
                'delivery_fee_proposal.withdrawn',
                'delivery_fee_proposal.customer_declined',
                'delivery_fee_proposal.agency_approved',
                'delivery_fee_proposal.agency_rejected',
                // ⚠ Hand-kept: every member of the union above must be here too.
                'account.closure_requested',
                'connection.ended_by_closure',
                // ⚠ Hand-kept: every member of the union above must be here too.
                'listing.approved',
                'listing.rejected',
                'listing.suspended',
                'listing.resumed',
                'listing.video_unavailable',
                'listing.review_published',
                // ⚠ Hand-kept: every member of the union above must be here too.
                'team.invitation_accepted',
                'team.invitation_declined'
            ],
            required: true
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 200
        },
        message: {
            type: String,
            required: true,
            trim: true,
            maxlength: 1000
        },
        aggregateType: {
            type: String,
            // ⚠ Hand-kept: every member of `AggregateType` must be here too.
            enum: ['order', 'booking', 'payment', 'storage', 'connection', 'payout', 'plan', 'stock_request', 'product', 'account', 'listing', 'team'],
            required: true
        },
        aggregateId: {
            type: Schema.Types.ObjectId,
            required: true
        },
        action: {
            type: new Schema(
                {
                    label: { type: String, required: true },
                    path: { type: String, required: true },
                    url: { type: String }
                },
                { _id: false }
            ),
            default: undefined
        },
        deliveredVia: {
            type: [String],
            enum: ['in-app', 'email', 'telegram', 'whatsapp', 'push'],
            default: ['in-app'],
            required: true
        },
        deliveryErrors: {
            type: [
                new Schema(
                    {
                        channel: {
                            type: String,
                            enum: ['in-app', 'email', 'telegram', 'whatsapp', 'push'],
                            required: true
                        },
                        error: { type: String, required: true },
                        failedAt: { type: Date, required: true }
                    },
                    { _id: false }
                )
            ],
            default: undefined
        },
        isRead: {
            type: Boolean,
            default: false,
            required: true
        },
        readAt: {
            type: Date,
            default: null
        },
        idempotencyKey: {
            type: String,
            required: true,
            unique: true,
            index: true
        },
        // No backfill: an absent field matches `recipientMemberId: null` (the owner).
        recipientMemberId: {
            type: Schema.Types.ObjectId,
            ref: MODELS.TEAM_MEMBER,
            default: null
        }
    },
    {
        timestamps: { createdAt: true, updatedAt: false }
        // Physical collection name is set centrally via COLLECTIONS (3rd model() arg).
    }
);

// Indexes for efficient vendor-scoped queries
VendorNotificationSchema.index({ vendorId: 1, createdAt: -1 }); // List notifications
VendorNotificationSchema.index({ vendorId: 1, isRead: 1 }); // Unread queries + bulk read performance
// Each recipient's inbox (the owner's is `recipientMemberId: null`). Built by
// `migrate:team-scope-indexes` (autoIndex is off in production) — the name is mirrored there.
VendorNotificationSchema.index(
    { vendorId: 1, recipientMemberId: 1, isRead: 1 },
    { name: 'vendor_notification_recipient_inbox' }
);

// Ensure in-app is always included
VendorNotificationSchema.pre('save', function (next) {
    if (!this.deliveredVia.includes('in-app')) {
        this.deliveredVia.unshift('in-app');
    }
    next();
});

export const VendorNotificationModel =
    (mongoose.models.VendorNotification as mongoose.Model<IVendorNotification>) ||
    mongoose.model<IVendorNotification>(MODELS.VENDOR_NOTIFICATION, VendorNotificationSchema, COLLECTIONS.VENDOR_NOTIFICATION);

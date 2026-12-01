import mongoose, { Schema, Document } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';

/**
 * Vendor Notification Preferences
 * 
 * Controls which events trigger notifications and which channels are used.
 * 
 * Rules:
 * - in-app is always enabled (non-configurable)
 * - Only ONE secondary channel can be enabled at a time
 * - Secondary channels require verification before enabling
 * - When enabling a new secondary channel, others are auto-disabled
 */
export interface IVendorNotificationPreference extends Document {
    vendorId: mongoose.Types.ObjectId;

    // Channel enablement (only one secondary channel allowed)
    inAppEnabled: boolean; // Always true, non-configurable
    emailEnabled: boolean;
    telegramEnabled: boolean;
    whatsappEnabled: boolean;

    // Verification status (checked from vendor model and link services)
    emailVerified: boolean;
    telegramVerified: boolean;
    whatsappVerified: boolean;

    // Event type preferences
    preferences: {
        orderCreated: boolean;
        orderCancelled: boolean;
        bookingCreated: boolean;
        bookingCancelled: boolean;
        paymentReceivedPartial: boolean;
        paymentReceivedFull: boolean;
        storageAlert: boolean;
        /** Covers all four connection.* situations (request received, approved, rejected, reapproval needed). */
        connectionUpdated: boolean;
        /** Covers all three payout.* situations (requested, paid, rejected). */
        payoutUpdates: boolean;
        /** A delivery agency declined a shipment and the vendor must reassign it. */
        shipmentRejected: boolean;
        /** Subscription plan lifecycle (plan.expiring / plan.expired). */
        planUpdates: boolean;
        /**
         * Everything about a product an agency warehouses for this vendor: the
         * two-sided stock-adjustment requests (`storage.stock_request.*`) and the
         * agency's own unilateral actions (`storage.depot_changed`,
         * `storage.product_suspended`, `storage.product_unsuspended`).
         *
         * One flag rather than two, unlike the agency side, because from here they are
         * one relationship — "what is happening to my goods in someone else's
         * warehouse". Distinct from `storageAlert`, which is the media-file quota and
         * shares only the word.
         */
        agencyStorageUpdates: boolean;
        /**
         * COD limits (2026-10-02) — see each stack's situations. Defaults ON. Rows written
         * before this flag existed carry no value: handlers treat `undefined` as ON.
         */
        codLimitUpdates: boolean;
        /**
         * Per-shipment delivery-fee proposals (2026-10-02). Defaults ON; `undefined` = ON.
         */
        deliveryFeeProposals: boolean;
        /**
         * Appointment moves (2026-10-26): a customer moved one, asked to move one, or answered the
         * shop's proposal. Defaults ON; `undefined` = ON.
         */
        bookingRescheduled: boolean;
        /**
         * A location of a mixed order cannot fulfil its part (TEAM-ACCOUNTS-PLAN WP-9). Defaults
         * ON; rows written before this flag existed carry no value — `undefined` = ON. Mutes the
         * OWNER's copy only: members whose roles cover the topic still receive it (D-3).
         */
        orderPartCannotFulfil: boolean;
        /**
         * A provider's service-listing news — the six `listing.*` situations (owner decision
         * O-19, 2026-11-29). Defaults ON; `undefined` = ON. Mutes the OWNER's copy only: staff
         * holding `listings.manage` still receive theirs (D-3).
         */
        listingUpdates: boolean;
    };

    updatedAt: Date;
}

const VendorNotificationPreferenceSchema = new Schema<IVendorNotificationPreference>(
    {
        vendorId: {
            type: Schema.Types.ObjectId,
            ref: MODELS.VENDOR,
            required: true,
            unique: true,
            index: true
        },
        inAppEnabled: {
            type: Boolean,
            default: true,
            required: true
        },
        emailEnabled: {
            type: Boolean,
            default: false
        },
        telegramEnabled: {
            type: Boolean,
            default: false
        },
        whatsappEnabled: {
            type: Boolean,
            default: false
        },
        emailVerified: {
            type: Boolean,
            default: false
        },
        telegramVerified: {
            type: Boolean,
            default: false
        },
        whatsappVerified: {
            type: Boolean,
            default: false
        },
        preferences: {
            orderCreated: {
                type: Boolean,
                default: true
            },
            orderCancelled: {
                type: Boolean,
                default: true
            },
            bookingCreated: {
                type: Boolean,
                default: true
            },
            bookingCancelled: {
                type: Boolean,
                default: true
            },
            paymentReceivedPartial: {
                type: Boolean,
                default: true
            },
            paymentReceivedFull: {
                type: Boolean,
                default: true
            },
            storageAlert: {
                type: Boolean,
                default: true
            },
            connectionUpdated: {
                type: Boolean,
                default: true
            },
            payoutUpdates: {
                type: Boolean,
                default: true
            },
            shipmentRejected: {
                type: Boolean,
                default: true
            },
            planUpdates: {
                type: Boolean,
                default: true
            },
            agencyStorageUpdates: {
                type: Boolean,
                default: true
            },
            codLimitUpdates: {
                type: Boolean,
                default: true
            },
            deliveryFeeProposals: {
                type: Boolean,
                default: true
            },
            bookingRescheduled: {
                type: Boolean,
                default: true
            },
            orderPartCannotFulfil: {
                type: Boolean,
                default: true
            },
            listingUpdates: {
                type: Boolean,
                default: true
            }
        }
    },
    {
        timestamps: { createdAt: false, updatedAt: true }
        // Physical collection name is set centrally via COLLECTIONS (3rd model() arg).
    }
);

// Ensure in-app is always enabled
VendorNotificationPreferenceSchema.pre('save', function (next) {
    if (this.inAppEnabled === false) {
        this.inAppEnabled = true;
    }
    next();
});

export const VendorNotificationPreferenceModel =
    (mongoose.models.VendorNotificationPreference as mongoose.Model<IVendorNotificationPreference>) ||
    mongoose.model<IVendorNotificationPreference>(MODELS.VENDOR_NOTIFICATION_PREFERENCE, VendorNotificationPreferenceSchema, COLLECTIONS.VENDOR_NOTIFICATION_PREFERENCE);

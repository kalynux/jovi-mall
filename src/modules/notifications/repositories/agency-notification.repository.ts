import mongoose from 'mongoose';
import {
    AgencyNotificationModel,
    IAgencyNotification,
    AgencyNotificationType,
    AgencyAggregateType,
    AgencyNotificationAction,
    AgencyDeliveryChannel
} from '../models/agency-notification.model';
import { inboxRecipientFilter } from '../team/inbox-recipient';

/** Whose inbox (TEAM-ACCOUNTS-PLAN WP-9): `null` = the owner's, else a staff member's id. */
type RecipientId = string | mongoose.Types.ObjectId | null;

export interface CreateAgencyNotificationPayload {
    agencyId: mongoose.Types.ObjectId | string;
    type: AgencyNotificationType;
    title: string;
    message: string;
    aggregateType: AgencyAggregateType;
    aggregateId: mongoose.Types.ObjectId | string;
    action?: AgencyNotificationAction;
    deliveredVia: AgencyDeliveryChannel[];
    idempotencyKey: string;
    /** TEAM-ACCOUNTS-PLAN WP-9: a staff member's copy; omitted/null = the owner's. */
    recipientMemberId?: RecipientId;
}

export interface PaginationOptions {
    page: number;
    limit: number;
}

/**
 * AgencyNotificationRepository
 *
 * Agency-scoped notification persistence. Mirrors the shape of
 * VendorNotificationRepository, including per-channel delivery tracking —
 * see agency-notification.model.ts.
 */
export class AgencyNotificationRepository {
    async createIfNotExists(payload: CreateAgencyNotificationPayload): Promise<IAgencyNotification> {
        const result = await AgencyNotificationModel.findOneAndUpdate(
            { idempotencyKey: payload.idempotencyKey },
            {
                $setOnInsert: {
                    agencyId: new mongoose.Types.ObjectId(payload.agencyId),
                    type: payload.type,
                    title: payload.title,
                    message: payload.message,
                    aggregateType: payload.aggregateType,
                    aggregateId: new mongoose.Types.ObjectId(payload.aggregateId),
                    action: payload.action,
                    deliveredVia: payload.deliveredVia,
                    isRead: false,
                    readAt: null,
                    ...inboxRecipientFilter(payload.recipientMemberId)
                }
            },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );
        return result as IAgencyNotification;
    }

    /**
     * Record a secondary-channel delivery failure on a notification.
     * Best-effort: in-app remains the source of truth.
     */
    async recordDeliveryError(
        notificationId: string | mongoose.Types.ObjectId,
        channel: AgencyDeliveryChannel,
        message: string
    ): Promise<void> {
        await AgencyNotificationModel.updateOne(
            { _id: new mongoose.Types.ObjectId(notificationId) },
            {
                $push: {
                    deliveryErrors: {
                        channel,
                        error: message,
                        failedAt: new Date()
                    }
                }
            }
        );
    }

    /**
     * Add a delivery channel to a notification's deliveredVia snapshot.
     * Uses $addToSet so it is idempotent.
     */
    async addDeliveredChannel(
        notificationId: string | mongoose.Types.ObjectId,
        channel: AgencyDeliveryChannel
    ): Promise<void> {
        await AgencyNotificationModel.updateOne(
            { _id: new mongoose.Types.ObjectId(notificationId) },
            { $addToSet: { deliveredVia: channel } }
        );
    }

    async findByAgency(
        agencyId: string | mongoose.Types.ObjectId,
        pagination: PaginationOptions = { page: 1, limit: 20 },
        recipientMemberId: RecipientId = null
    ): Promise<{ data: IAgencyNotification[]; total: number }> {
        const { page, limit } = pagination;
        const skip = (page - 1) * limit;
        // One recipient's inbox: the owner's (`null`) or one staff member's (WP-9).
        const query = { agencyId: new mongoose.Types.ObjectId(agencyId), ...inboxRecipientFilter(recipientMemberId) };

        const [data, total] = await Promise.all([
            AgencyNotificationModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit),
            AgencyNotificationModel.countDocuments(query)
        ]);
        return { data, total };
    }

    async markAsRead(
        notificationId: string,
        agencyId: string | mongoose.Types.ObjectId,
        recipientMemberId: RecipientId = null
    ): Promise<IAgencyNotification | null> {
        return AgencyNotificationModel.findOneAndUpdate(
            // Another recipient's row is "not found" (WP-9).
            { _id: notificationId, agencyId: new mongoose.Types.ObjectId(agencyId), ...inboxRecipientFilter(recipientMemberId) },
            { $set: { isRead: true, readAt: new Date() } },
            { new: true }
        );
    }

    async markAllAsRead(agencyId: string | mongoose.Types.ObjectId, recipientMemberId: RecipientId = null): Promise<number> {
        const result = await AgencyNotificationModel.updateMany(
            { agencyId: new mongoose.Types.ObjectId(agencyId), ...inboxRecipientFilter(recipientMemberId), isRead: false },
            { $set: { isRead: true, readAt: new Date() } }
        );
        return result.modifiedCount;
    }

    async countUnread(agencyId: string | mongoose.Types.ObjectId, recipientMemberId: RecipientId = null): Promise<number> {
        return AgencyNotificationModel.countDocuments({
            agencyId: new mongoose.Types.ObjectId(agencyId),
            ...inboxRecipientFilter(recipientMemberId),
            isRead: false
        });
    }
}

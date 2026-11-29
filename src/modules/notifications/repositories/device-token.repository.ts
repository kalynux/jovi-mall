import mongoose from 'mongoose';
import { DeviceTokenModel, IDeviceToken, DevicePlatform } from '../models/device-token.model';
import { PushApp, deviceTokenFilter } from '../domain/push-app';

/** Plain device-token object (no Mongoose Document methods). */
export type LeanDeviceToken = {
    _id: mongoose.Types.ObjectId;
    userId: mongoose.Types.ObjectId;
    token: string;
    platform: DevicePlatform;
    userAgent?: string;
    app?: PushApp | null;
    lastUsedAt: Date;
    createdAt: Date;
};

/**
 * DeviceTokenRepository
 *
 * Persistence for FCM device tokens. Registration upserts on the globally
 * unique token; pruning removes tokens FCM reports as stale/invalid.
 */
export class DeviceTokenRepository {
    /**
     * Register (or refresh) a device token.
     *
     * Upserts on `token` so the same device keeps a single row even if it
     * re-registers or moves to a different user. Refreshes ownership, platform,
     * user agent, and lastUsedAt on every call.
     */
    async upsertToken(
        userId: string | mongoose.Types.ObjectId,
        token: string,
        platform: DevicePlatform,
        meta: { userAgent?: string; app?: PushApp | null } = {}
    ): Promise<IDeviceToken> {
        const result = await DeviceTokenModel.findOneAndUpdate(
            { token },
            {
                $set: {
                    userId: new mongoose.Types.ObjectId(userId),
                    platform,
                    userAgent: meta.userAgent,
                    // An FCM token is one app install, so the app that registers it last is the
                    // app it belongs to. A client that does not say → null (receives everything).
                    app: meta.app ?? null,
                    lastUsedAt: new Date()
                }
            },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );

        return result as IDeviceToken;
    }

    /**
     * Return the tokens registered to a user — all of them, or (O-2) only those of one app plus
     * the legacy tokens that never said which app they are (`deviceTokenFilter`).
     */
    async findActiveByUser(
        userId: string | mongoose.Types.ObjectId,
        app?: PushApp | null
    ): Promise<LeanDeviceToken[]> {
        return DeviceTokenModel.find(deviceTokenFilter(userId, app)).lean<LeanDeviceToken[]>();
    }

    /**
     * Remove a single token (used on logout / unregister).
     */
    async deleteByToken(token: string): Promise<void> {
        await DeviceTokenModel.deleteOne({ token });
    }

    /**
     * Remove many tokens at once (used to prune tokens FCM rejected as invalid).
     */
    async deleteManyTokens(tokens: string[]): Promise<void> {
        if (tokens.length === 0) return;
        await DeviceTokenModel.deleteMany({ token: { $in: tokens } });
    }
}

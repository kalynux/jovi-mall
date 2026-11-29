import { z } from 'zod';
import { PUSH_APPS } from '../domain/push-app';

/**
 * Register Device Token Schema
 *
 * Validates the FCM token registration payload.
 */
export const RegisterDeviceTokenSchema = z.object({
    token: z.string().min(1, 'token is required').max(4096),
    platform: z.enum(['web', 'android', 'ios']),
    userAgent: z.string().max(512).optional(),
    /**
     * Which Wi-Mall app is registering (owner decision O-2). Optional: a client that omits it
     * keeps today's behaviour and receives every push meant for this person.
     */
    app: z.enum(PUSH_APPS).optional()
});

export type RegisterDeviceToken = z.infer<typeof RegisterDeviceTokenSchema>;

/**
 * Unregister Device Token Schema
 *
 * Validates the token to remove (e.g. on logout).
 */
export const UnregisterDeviceTokenSchema = z.object({
    token: z.string().min(1, 'token is required').max(4096)
});

export type UnregisterDeviceToken = z.infer<typeof UnregisterDeviceTokenSchema>;

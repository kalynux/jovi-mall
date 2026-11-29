import { Types } from 'mongoose';

/**
 * Which Wi-Mall app a device token belongs to (TEAM-ACCOUNTS-PLAN WP-9, owner decision O-2).
 * PURE — `test:team-notify` drives it.
 *
 * ── Why ─────────────────────────────────────────────────────────────────────────
 * A token is keyed by USER, and one person can be signed into several Wi-Mall apps on one
 * phone — the vendor dashboard, the agency dashboard, the agent app, the shop. Before O-2 a
 * push to that person reached every one of them, so a rider's delivery offer could ring in the
 * vendor app and a shop's "new order" in the agent app.
 *
 * Now an app says who it is when it registers (`app` on `POST …/devices`), and every sender
 * names the app its alert belongs to. A token matches a send when its app IS that app, or when
 * it has NO app — a token registered by a client that predates this field keeps exactly
 * today's behaviour (it receives everything), so nothing breaks before the apps update.
 */
export const PUSH_APPS = ['vendor', 'agency', 'agent', 'customer'] as const;
export type PushApp = (typeof PUSH_APPS)[number];

export function isPushApp(value: unknown): value is PushApp {
    return typeof value === 'string' && (PUSH_APPS as readonly string[]).includes(value);
}

/** Does a stored token (`app`, possibly null/absent) receive a push meant for `wanted`? */
export function deviceMatchesApp(tokenApp: string | null | undefined, wanted: PushApp | null | undefined): boolean {
    if (!wanted) return true; // no filter: every device, as before O-2
    return tokenApp === null || tokenApp === undefined || tokenApp === wanted;
}

/**
 * The Mongo filter over `device_tokens` for one user and (optionally) one app. `$in: [app, null]`
 * matches a token whose `app` is that app, is null, or is ABSENT (rows written before the
 * field existed) — so no backfill.
 */
export function deviceTokenFilter(
    userId: string | Types.ObjectId,
    app?: PushApp | null,
): Record<string, unknown> {
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(String(userId)) };
    if (app) filter.app = { $in: [app, null] };
    return filter;
}

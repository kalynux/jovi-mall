import { z } from 'zod';
import { ALERT_KINDS, ALERT_URGENCIES, ANSWER_TEXT_MAX, DETAILS_MAX_REFS } from '../domain/vendor-tools.rules';

/**
 * Request bodies of the Vendor Tools doors. Strict on what is stored or shown, lenient on what
 * is not read: Vendor Tools' `assist_alerts_take()` sends a few fields (`vendor_id`, `language`,
 * `app`, `at`) this side has no use for, and refusing them would couple the two releases.
 */

const phone = z.string().trim().min(7).max(20);

const button = z.object({
    id: z.string().trim().min(1).max(30).regex(/^[a-z_]+$/),
    label: z.string().trim().min(1).max(60),
    link: z.string().trim().url().max(500).nullish(),
});

/** `POST /api/internal/vendor-tools/alerts` — one alert from the "VT · SUB · Notify" worker. */
export const NotifyAlertSchema = z.object({
    id: z.number().int().positive(),
    phone,
    kind: z.enum(ALERT_KINDS),
    urgency: z.enum(ALERT_URGENCIES),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(1500),
    buttons: z.array(button).max(4).default([]),
    draft: z.string().trim().max(1500).nullish(),
    group: z.string().trim().max(200).nullish(),
    shop: z.string().trim().max(200).nullish(),
});
export type NotifyAlertInput = z.infer<typeof NotifyAlertSchema>;

/** `POST /api/internal/vendor-tools/alerts/close` — Vendor Tools says these are over. */
export const CloseAlertsSchema = z.object({
    ids: z.array(z.number().int().positive()).min(1).max(200),
    reason: z.enum(['done', 'expired']).default('done'),
});

/** `POST /api/internal/vendor-tools/products` — one vendor's store, by their WhatsApp number. */
export const ProductsRequestSchema = z.object({ phone });

/** `POST /api/internal/vendor-tools/products/details` — a few of that vendor's products, in full. */
export const ProductDetailsRequestSchema = z.object({
    phone,
    refs: z.array(z.string().trim().regex(/^[a-f0-9]{24}$/i)).min(1).max(DETAILS_MAX_REFS),
});

/** `POST /api/{vendor|customer}/assistant/alerts/:id/answer` — the app, after a tap. */
export const AnswerAlertSchema = z.object({
    button: z.string().trim().min(1).max(30),
    text: z.string().max(ANSWER_TEXT_MAX * 2).nullish(),
});

export const ListAlertsQuerySchema = z.object({
    status: z.enum(['open', 'all']).default('open'),
    limit: z.coerce.number().int().min(1).max(50).default(20),
});

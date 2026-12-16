import mongoose, { Schema, Document } from 'mongoose';
import { MODELS, COLLECTIONS } from '../../../core/database/collections';
import { ALERT_KINDS, ALERT_URGENCIES, AlertButton, AlertKind, AlertUrgency } from '../domain/vendor-tools.rules';

/**
 * One alert from Vendor Tools' AI Group Assistance, waiting in a Wi-Mall app.
 *
 * ── Why not a row in the vendor/customer notification stacks ─────────────────
 * Those stacks render their copy from a five-language catalogue keyed by a domain event, and
 * carry one deep-link. These alerts are written by ANOTHER service, already in the vendor's
 * Vendor Tools language, and carry two to three answer buttons whose taps go back to that
 * service. Squeezing them into the catalogue would mean a catalogue entry whose every word is
 * a placeholder, and an `action` field that cannot hold buttons.
 *
 * ── Privacy ─────────────────────────────────────────────────────────────────
 * `body` and `draft` hold a group member's words. Vendor Tools deletes group messages after 48
 * hours; `purgeAt` (TTL) makes this copy go at the same time, answered or not.
 */
export type AssistantAlertStatus = 'open' | 'answered' | 'closed';

export interface IAssistantAlert extends Document {
    /** `assist_alerts.id` on the Vendor Tools side — the idempotency key of a delivery. */
    vtAlertId: number;
    /** The account it was delivered to (resolved from the phone at delivery time). */
    userId: mongoose.Types.ObjectId;
    app: 'vendor' | 'customer';
    /** Bare digits, as Vendor Tools knows the vendor. Sent back with an answer. */
    phone: string;
    kind: AlertKind;
    urgency: AlertUrgency;
    title: string;
    body: string;
    buttons: AlertButton[];
    /** The AI's proposed answer on a `draft` alert, so "Edit" can open pre-filled. */
    draft: string | null;
    groupName: string | null;
    shopName: string | null;
    status: AssistantAlertStatus;
    answer: { button: string; text: string | null; at: Date } | null;
    /** Why it closed without an answer here: 'already' | 'expired' | 'alert_unknown' | 'done'. */
    closedReason: string | null;
    /** How many device tokens the push was attempted against (0 = no device, or push off). */
    pushedTo: number;
    isRead: boolean;
    purgeAt: Date;
    createdAt: Date;
    updatedAt: Date;
}

const ButtonSchema = new Schema<AlertButton>(
    {
        id: { type: String, required: true, trim: true, maxlength: 30 },
        label: { type: String, required: true, trim: true, maxlength: 60 },
        link: { type: String, default: null, maxlength: 500 },
    },
    { _id: false }
);

const AssistantAlertSchema = new Schema<IAssistantAlert>(
    {
        vtAlertId: { type: Number, required: true },
        userId: { type: Schema.Types.ObjectId, ref: MODELS.USER, required: true },
        app: { type: String, enum: ['vendor', 'customer'], required: true },
        phone: { type: String, required: true, trim: true },
        kind: { type: String, enum: ALERT_KINDS as unknown as string[], required: true },
        urgency: { type: String, enum: ALERT_URGENCIES as unknown as string[], required: true },
        title: { type: String, required: true, trim: true, maxlength: 200 },
        body: { type: String, required: true, trim: true, maxlength: 1500 },
        buttons: { type: [ButtonSchema], default: [] },
        draft: { type: String, default: null, maxlength: 1500 },
        groupName: { type: String, default: null, maxlength: 200 },
        shopName: { type: String, default: null, maxlength: 200 },
        status: { type: String, enum: ['open', 'answered', 'closed'], default: 'open', required: true },
        answer: {
            type: new Schema(
                {
                    button: { type: String, required: true },
                    text: { type: String, default: null },
                    at: { type: Date, required: true },
                },
                { _id: false }
            ),
            default: null,
        },
        closedReason: { type: String, default: null },
        pushedTo: { type: Number, default: 0 },
        isRead: { type: Boolean, default: false },
        purgeAt: { type: Date, required: true },
    },
    { timestamps: true }
);

// One delivery per Vendor Tools alert: the Notify worker retries, and a retry must not
// produce a second card. Built in production by `migrate:declared-indexes`.
AssistantAlertSchema.index({ vtAlertId: 1 }, { unique: true, name: 'assistant_alert_vt_id' });
// The app's list: one account's alerts in one app, open first, newest first.
AssistantAlertSchema.index({ userId: 1, app: 1, status: 1, createdAt: -1 }, { name: 'assistant_alert_inbox' });
// The 48-hour rule. Mongo's TTL monitor deletes a row once `purgeAt` has passed.
AssistantAlertSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'assistant_alert_purge' });

export const AssistantAlertModel =
    (mongoose.models[MODELS.ASSISTANT_ALERT] as mongoose.Model<IAssistantAlert>) ||
    mongoose.model<IAssistantAlert>(MODELS.ASSISTANT_ALERT, AssistantAlertSchema, COLLECTIONS.ASSISTANT_ALERT);

import mongoose from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { logger } from '../../../core/logging';
import { FcmPushService } from '../../notifications/services/fcm-push.service';
import { AssistantAlertModel, IAssistantAlert } from '../models/assistant-alert.model';
import { ASSISTANT_ALERT_KEEP_HOURS, vendorToolsAnswerEnabled } from '../config/vendor-tools.config';
import { MissingStep, checkAnswer, readAnswerOutcome } from '../domain/vendor-tools.rules';
import { NotifyAlertInput } from '../validators/vendor-tools.validator';
import { VendorToolsAccountService } from './vendor-tools-account.service';
import { sendAnswerToVendorTools } from './vendor-tools-answer.client';

export type AlertApp = 'vendor' | 'customer';

export type DeliverResult =
    | { status: 'delivered'; app: AlertApp; alert: string; pushed: number; repeat: boolean }
    | { status: 'no_account' }
    | { status: 'not_verified'; need: MissingStep };

/** The push `type` the apps route on: open the assistant alert screen. */
export const ASSISTANT_PUSH_TYPE = 'assistant.alert';

const PUSH_BODY_MAX = 240;

/** What the apps receive for one alert. */
export function toAlertDto(a: IAssistantAlert) {
    return {
        id: String(a._id),
        kind: a.kind,
        urgency: a.urgency,
        title: a.title,
        body: a.body,
        buttons: a.buttons.map((b) => ({ id: b.id, label: b.label, link: b.link ?? null })),
        draft: a.draft,
        group: a.groupName,
        shop: a.shopName,
        status: a.status,
        answer: a.answer ? { button: a.answer.button, text: a.answer.text, at: a.answer.at } : null,
        closedReason: a.closedReason,
        isRead: a.isRead,
        createdAt: a.createdAt,
        expiresAt: a.purgeAt,
    };
}

/**
 * Assistant alerts: delivered by Vendor Tools, shown and answered in Wi-Vendor / Wi-Mall.
 *
 *   Vendor Tools ──POST /internal/vendor-tools/alerts──▶ deliver()  → stored + pushed
 *   app ──GET /{vendor|customer}/assistant/alerts──────▶ list()/get()
 *   app ──POST …/alerts/:id/answer────────────────────▶ answer()   → Vendor Tools webhook
 *   Vendor Tools ──POST /internal/vendor-tools/alerts/close─▶ close() (answered elsewhere, expired)
 */
export class AssistantAlertService {
    constructor(
        private readonly accounts = new VendorToolsAccountService(),
        private readonly push = new FcmPushService(),
    ) {}

    async deliver(input: NotifyAlertInput): Promise<DeliverResult> {
        const existing = await AssistantAlertModel.findOne({ vtAlertId: input.id });
        if (existing) return this.repeat(existing);

        const account = await this.accounts.resolve(input.phone);
        if (account.status !== 'found') return account;

        let alert: IAssistantAlert;
        try {
            alert = await AssistantAlertModel.create({
                vtAlertId: input.id,
                userId: account.user._id,
                app: account.app,
                phone: account.digits,
                kind: input.kind,
                urgency: input.urgency,
                title: input.title,
                body: input.body,
                buttons: input.buttons.map((b) => ({ id: b.id, label: b.label, link: b.link ?? null })),
                draft: input.draft ?? null,
                groupName: input.group ?? null,
                shopName: input.shop ?? null,
                purgeAt: new Date(Date.now() + ASSISTANT_ALERT_KEEP_HOURS * 3_600_000),
            });
        } catch (error) {
            // Two retries of one alert raced past the read above: the unique index kept one row.
            if ((error as { code?: number }).code === 11000) {
                const winner = await AssistantAlertModel.findOne({ vtAlertId: input.id });
                if (winner) return this.repeat(winner);
            }
            throw error;
        }

        let pushed = 0;
        try {
            // Push per app (team accounts WP-9): only the app the alert is addressed to — Wi-Vendor
            // or the Wi-Mall customer app. A device registered without an app still receives it.
            pushed = await this.push.sendToUser(
                account.user._id as mongoose.Types.ObjectId,
                {
                    title: alert.title,
                    body: alert.body.length > PUSH_BODY_MAX ? `${alert.body.slice(0, PUSH_BODY_MAX - 1)}…` : alert.body,
                    urgency: alert.urgency === 'urgent' ? 'high' : 'normal',
                    data: {
                        type: ASSISTANT_PUSH_TYPE,
                        aggregateType: 'assistant_alert',
                        aggregateId: String(alert._id),
                        path: `assistant/alerts/${String(alert._id)}`,
                    },
                },
                { app: account.app },
            );
        } catch (error) {
            // The alert is stored and listed; a push is a best-effort companion to it.
            logger().warn({ alert: String(alert._id), error: (error as Error).message }, 'vendor-tools: alert push failed');
        }
        if (pushed > 0) await AssistantAlertModel.updateOne({ _id: alert._id }, { $set: { pushedTo: pushed } });

        return { status: 'delivered', app: account.app, alert: String(alert._id), pushed, repeat: false };
    }

    private repeat(a: IAssistantAlert): DeliverResult {
        return { status: 'delivered', app: a.app, alert: String(a._id), pushed: a.pushedTo, repeat: true };
    }

    /** Vendor Tools says these alerts are over. Only open ones change; the count is returned. */
    async close(vtAlertIds: number[], reason: 'done' | 'expired'): Promise<number> {
        const res = await AssistantAlertModel.updateMany(
            { vtAlertId: { $in: vtAlertIds }, status: 'open' },
            { $set: { status: 'closed', closedReason: reason } },
        );
        return res.modifiedCount;
    }

    async list(userId: string, app: AlertApp, status: 'open' | 'all', limit: number) {
        const filter: Record<string, unknown> = { userId: new mongoose.Types.ObjectId(userId), app };
        if (status === 'open') filter.status = 'open';
        const [rows, open] = await Promise.all([
            AssistantAlertModel.find(filter).sort({ createdAt: -1 }).limit(limit),
            AssistantAlertModel.countDocuments({ userId: new mongoose.Types.ObjectId(userId), app, status: 'open' }),
        ]);
        return { alerts: rows.map(toAlertDto), openCount: open };
    }

    /** One alert; opening it marks it read. */
    async get(userId: string, app: AlertApp, id: string) {
        const alert = await this.findOwn(userId, app, id);
        if (!alert.isRead) await AssistantAlertModel.updateOne({ _id: alert._id }, { $set: { isRead: true } });
        alert.isRead = true;
        return toAlertDto(alert);
    }

    /**
     * A tap on one of the alert's buttons.
     *
     * The alert is CLAIMED first (open → answered, one atomic update), so a double tap or two
     * devices cannot both send. Then Vendor Tools is asked; anything short of its `ok` puts the
     * alert back the way it was — open for a fixable refusal or a failed call, closed when
     * Vendor Tools says it is over.
     */
    async answer(userId: string, app: AlertApp, id: string, button: string, text: string | null | undefined) {
        const alert = await this.findOwn(userId, app, id);
        if (alert.status !== 'open') throw createAppError(ERROR_CODES.ASSISTANT_ALERT_CLOSED, 409);

        const check = checkAnswer(alert.buttons, button, text);
        if (!check.ok) {
            throw createAppError(
                check.code === 'bad_text' ? ERROR_CODES.ASSISTANT_ALERT_BAD_TEXT : ERROR_CODES.ASSISTANT_ALERT_BAD_BUTTON,
                422,
            );
        }
        if (!vendorToolsAnswerEnabled()) throw createAppError(ERROR_CODES.VENDOR_TOOLS_ANSWER_NOT_CONFIGURED, 503);

        const at = new Date();
        const claimed = await AssistantAlertModel.findOneAndUpdate(
            { _id: alert._id, status: 'open' },
            { $set: { status: 'answered', isRead: true, answer: { button, text: check.text, at } } },
            { new: true },
        );
        if (!claimed) throw createAppError(ERROR_CODES.ASSISTANT_ALERT_CLOSED, 409);

        const reply = await sendAnswerToVendorTools({ alert_id: alert.vtAlertId, phone: alert.phone, button, text: check.text });
        const outcome = readAnswerOutcome(reply.httpOk, reply.body);
        const ours = { _id: alert._id, status: 'answered', 'answer.at': at };

        switch (outcome.kind) {
            case 'answered':
                return toAlertDto(claimed);
            case 'closed':
                await AssistantAlertModel.updateOne(ours, { $set: { status: 'closed', closedReason: outcome.reason, answer: null } });
                throw createAppError(ERROR_CODES.ASSISTANT_ALERT_CLOSED, 409, undefined, { reason: outcome.reason });
            case 'refused':
                await AssistantAlertModel.updateOne(ours, { $set: { status: 'open', answer: null } });
                // Out of credit: tell the app where the vendor tops up (§ 2.4 D-2; null when
                // Vendor Tools sent no address). A 422 is `business_rule`, whose details reach the app.
                if (outcome.code === 'no_credit') {
                    throw createAppError(ERROR_CODES.ASSISTANT_ALERT_NO_CREDIT, 422, undefined, { refillUrl: outcome.refillUrl });
                }
                throw createAppError(
                    outcome.code === 'bad_text' ? ERROR_CODES.ASSISTANT_ALERT_BAD_TEXT : ERROR_CODES.ASSISTANT_ALERT_BAD_BUTTON,
                    422,
                );
            case 'failed':
            default:
                await AssistantAlertModel.updateOne(ours, { $set: { status: 'open', answer: null } });
                throw createAppError(ERROR_CODES.VENDOR_TOOLS_ANSWER_FAILED, 502);
        }
    }

    /** The alert, if it belongs to this account in this app; 404 otherwise (never 403 — no probing). */
    private async findOwn(userId: string, app: AlertApp, id: string): Promise<IAssistantAlert> {
        if (!mongoose.Types.ObjectId.isValid(id)) throw createAppError(ERROR_CODES.ASSISTANT_ALERT_NOT_FOUND, 404);
        const alert = await AssistantAlertModel.findOne({
            _id: new mongoose.Types.ObjectId(id),
            userId: new mongoose.Types.ObjectId(userId),
            app,
        });
        if (!alert) throw createAppError(ERROR_CODES.ASSISTANT_ALERT_NOT_FOUND, 404);
        return alert;
    }
}

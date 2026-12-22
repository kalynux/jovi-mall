import {
    VENDOR_TOOLS_ANSWER_SECRET,
    VENDOR_TOOLS_ANSWER_TIMEOUT_MS,
    VENDOR_TOOLS_ANSWER_URL,
} from '../config/vendor-tools.config';
import { logger } from '../../../core/logging';

export interface AnswerToSend {
    alert_id: number;
    /** Bare digits, as Vendor Tools stored the vendor. It checks the alert belongs to them. */
    phone: string;
    button: string;
    text: string | null;
}

export interface AnswerReply {
    httpOk: boolean;
    body: unknown;
}

/**
 * Sends one tapped alert button to Vendor Tools (its n8n "assistant answer" webhook, which
 * calls `assist_alert_answer` and returns its `{ ok, code }`).
 *
 * Never throws: a network failure, a timeout or a non-JSON reply come back as
 * `{ httpOk: false }`, which `readAnswerOutcome` reads as "failed — keep the alert open".
 * The secret travels in a header, never in the URL, so it is not written to access logs.
 */
export async function sendAnswerToVendorTools(answer: AnswerToSend): Promise<AnswerReply> {
    try {
        const res = await fetch(VENDOR_TOOLS_ANSWER_URL(), {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-wimall-secret': VENDOR_TOOLS_ANSWER_SECRET(),
            },
            body: JSON.stringify(answer),
            signal: AbortSignal.timeout(VENDOR_TOOLS_ANSWER_TIMEOUT_MS),
        });
        const body = await res.json().catch(() => null);
        return { httpOk: res.ok, body };
    } catch (error) {
        logger().warn(
            { alertId: answer.alert_id, error: error instanceof Error ? error.message : String(error) },
            'vendor-tools: answer not delivered',
        );
        return { httpOk: false, body: null };
    }
}

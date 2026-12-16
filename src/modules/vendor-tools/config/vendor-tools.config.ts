/**
 * Vendor Tools — the WhatsApp assistant service that talks to this one (AI Group Assistance).
 *
 * Two secrets, one per direction, and neither is shared with any other caller:
 *
 *   VENDOR_TOOLS_SERVICE_TOKEN   Vendor Tools → jovi-mall, on `/api/internal/vendor-tools/*`.
 *                                Unset = that door is CLOSED (503), exactly like an unset
 *                                `INTERNAL_SERVICE_TOKEN` closes the agent one.
 *   VENDOR_TOOLS_ANSWER_URL      jovi-mall → Vendor Tools: where a tapped alert button is sent
 *   VENDOR_TOOLS_ANSWER_SECRET   (an n8n webhook), and the secret presented there in
 *                                `x-wimall-secret`. Either unset = answering is OFF (503).
 *
 * ── Why not `INTERNAL_SERVICE_TOKEN` ─────────────────────────────────────────
 * That one is geo-tracker's, the vectoriser's and the negotiation flow's. This door hands out a
 * vendor's group messages (in alerts) and pushes to any account's phone; a leak of either
 * secret must not open the other's doors, and each must be rotatable alone.
 *
 * Read through accessors rather than at module load, so a test can set the variables before
 * the first call without racing the import order.
 */

const MIN_TOKEN_LENGTH = 16;

const PLACEHOLDER_TOKENS = new Set(['changeme', 'secret', 'token', 'replace-me', 'replace_me']);

export function VENDOR_TOOLS_SERVICE_TOKEN(): string {
    return process.env.VENDOR_TOOLS_SERVICE_TOKEN || '';
}

export function vendorToolsApiEnabled(): boolean {
    return VENDOR_TOOLS_SERVICE_TOKEN() !== '';
}

export function VENDOR_TOOLS_ANSWER_URL(): string {
    return (process.env.VENDOR_TOOLS_ANSWER_URL || '').trim();
}

export function VENDOR_TOOLS_ANSWER_SECRET(): string {
    return process.env.VENDOR_TOOLS_ANSWER_SECRET || '';
}

export function vendorToolsAnswerEnabled(): boolean {
    return VENDOR_TOOLS_ANSWER_URL() !== '' && VENDOR_TOOLS_ANSWER_SECRET() !== '';
}

/** How long jovi-mall waits for Vendor Tools to take an answer before telling the app to retry. */
export const VENDOR_TOOLS_ANSWER_TIMEOUT_MS = 10_000;

/**
 * Hours an alert is kept, matching Vendor Tools' own 48-hour rule for group messages. An alert
 * carries a group message's words; it must not outlive the copy Vendor Tools itself deletes.
 */
export const ASSISTANT_ALERT_KEEP_HOURS = 48;

/** The most products one `/products` answer carries (Vendor Tools stores at most 300). */
export const VENDOR_TOOLS_MAX_PRODUCTS = 300;

/**
 * Boot-time check. Like `assertInternalAdminToken`, it does not require the secrets to be set
 * (a jovi-mall without Vendor Tools is a valid deployment); it refuses, in production, secrets
 * that are set to something worthless, and an answer URL that is not https.
 */
export function assertVendorToolsConfig(): void {
    if (process.env.NODE_ENV !== 'production') return;

    for (const [name, value] of [
        ['VENDOR_TOOLS_SERVICE_TOKEN', VENDOR_TOOLS_SERVICE_TOKEN()],
        ['VENDOR_TOOLS_ANSWER_SECRET', VENDOR_TOOLS_ANSWER_SECRET()],
    ] as const) {
        if (value === '') continue;
        if (value.length < MIN_TOKEN_LENGTH) {
            throw new RangeError(`${name} must be at least ${MIN_TOKEN_LENGTH} characters in production.`);
        }
        if (PLACEHOLDER_TOKENS.has(value.toLowerCase())) {
            throw new RangeError(`${name} is set to a placeholder value. Generate a real secret.`);
        }
    }

    const url = VENDOR_TOOLS_ANSWER_URL();
    if (url !== '' && !url.startsWith('https://')) {
        throw new RangeError('VENDOR_TOOLS_ANSWER_URL must be an https:// URL in production — it carries the answer secret.');
    }
}

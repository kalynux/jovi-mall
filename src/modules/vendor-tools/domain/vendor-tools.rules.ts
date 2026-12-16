/**
 * Vendor Tools — the decisions, as pure functions. DB-free; `test:vendor-tools` drives them.
 *
 * Everything here answers a question the services would otherwise each answer in their own
 * words: which app an alert goes to, what a phone looks like on each side, how a storefront
 * row becomes an assistant product, and what Vendor Tools' answer to a tapped button means.
 */
/**
 * The two apps an alert can go to. On the `team-accounts` branch this is
 * `Extract<PushApp, 'vendor' | 'customer'>` from `notifications/domain/push-app` (push per app,
 * WP-9); that module is not on this build, so the union is spelled out. Same two values.
 */
type AlertAppName = 'vendor' | 'customer';

// ─────────────────────────────────────────────────────────────────────────────
// Phones
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Vendor Tools stores a WhatsApp number as BARE DIGITS (`237600123456`), which is also what
 * a WhatsApp `channel_connections.external_id` is. `login_phone` is strict E.164. This takes
 * whatever Vendor Tools sent (digits, `+digits`, spaces) to bare digits, or null when it is
 * not a plausible number (E.164 allows 7–15 digits after the `+`).
 */
export function toBareDigits(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const digits = raw.replace(/\D/g, '');
    return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

/** The E.164 form of `toBareDigits`, for a `login_phone` lookup. */
export function toE164FromDigits(digits: string): string {
    return `+${digits}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Which account, which app
// ─────────────────────────────────────────────────────────────────────────────

/** The facts about one role profile the choice reads. */
export interface RoleFacts {
    /** `active` | `pending_verification` | `inactive` (closed, ADR-A10). */
    status: string;
}

export interface AccountFacts {
    userStatus: string;
    roles: readonly string[];
    vendor: RoleFacts | null;
    customer: RoleFacts | null;
    /**
     * The number reached us through a WhatsApp `channel_connections` row owned by this account:
     * the person has written to Wi-Mall's bot FROM this number, which proves they hold it.
     */
    provedByWhatsApp: boolean;
}

/** What is missing, so Vendor Tools can tell the vendor the one step to take. */
export type MissingStep = 'activate_vendor' | 'write_to_bot';

export type AppChoice =
    | { status: 'found'; app: AlertAppName }
    | { status: 'no_account' }
    | { status: 'not_verified'; need: MissingStep };

/**
 * Where an assistant alert for this account goes. The owner's rule (2026-12-16):
 *
 *   **Wi-Vendor**  — the account is a Wi-Mall vendor whose vendor account is ACTIVE.
 *                    (Activation itself requires a verified phone — `core/accounts/activation.ts`.)
 *   **Wi-Mall**    — otherwise, a customer account that has WRITTEN TO THE WI-MALL BOT from this
 *                    number (a WhatsApp `channel_connections` row). A `phone_verified` stamp
 *                    alone is not enough here: writing to the bot is the step asked of customers.
 *
 * ⚠ An alert carries a vendor's group messages, so a number that was merely typed at sign-up
 * never receives one. An account that exists but meets neither rule answers `not_verified`
 * with the step it is missing; a pending vendor is told to finish activating, anyone else to
 * write to the bot.
 *
 * A closed role (`status: 'inactive'`) is treated as absent.
 */
export function chooseAlertApp(facts: AccountFacts): AppChoice {
    if (facts.userStatus !== 'active') return { status: 'no_account' };

    const vendor = facts.roles.includes('vendor') && facts.vendor && facts.vendor.status !== 'inactive' ? facts.vendor : null;
    const customer = facts.roles.includes('customer') && facts.customer && facts.customer.status !== 'inactive' ? facts.customer : null;

    if (vendor && vendor.status === 'active') return { status: 'found', app: 'vendor' };
    if (customer && facts.provedByWhatsApp) return { status: 'found', app: 'customer' };
    if (!vendor && !customer) return { status: 'no_account' };
    return { status: 'not_verified', need: vendor ? 'activate_vendor' : 'write_to_bot' };
}

// ─────────────────────────────────────────────────────────────────────────────
// Alerts
// ─────────────────────────────────────────────────────────────────────────────

export const ALERT_KINDS = ['attention', 'draft', 'remove', 'join', 'unpaid', 'low_credit'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_URGENCIES = ['urgent', 'normal'] as const;
export type AlertUrgency = (typeof ALERT_URGENCIES)[number];

export interface AlertButton {
    id: string;
    label: string;
    /** Opened by the app instead of being sent back (e.g. "Refill" → the Vendor Tools page). */
    link?: string | null;
}

/** The one button whose answer carries the vendor's own words (Vendor Tools: 1–700 chars). */
export const TEXT_BUTTON = 'edit';
export const ANSWER_TEXT_MAX = 700;

export type AnswerCheck =
    | { ok: true; text: string | null }
    | { ok: false; code: 'bad_button' | 'bad_text' | 'link_button' };

/**
 * Is this tap answerable as sent? The same checks Vendor Tools makes, made first, so a
 * malformed tap costs no round trip and never consumes the alert.
 */
export function checkAnswer(buttons: readonly AlertButton[], buttonId: string, text: string | null | undefined): AnswerCheck {
    const button = buttons.find((b) => b.id === buttonId);
    if (!button) return { ok: false, code: 'bad_button' };
    if (button.link) return { ok: false, code: 'link_button' };
    if (buttonId !== TEXT_BUTTON) return { ok: true, text: null };
    const t = (text ?? '').trim();
    if (t === '' || t.length > ANSWER_TEXT_MAX) return { ok: false, code: 'bad_text' };
    return { ok: true, text: t };
}

/** What Vendor Tools' `assist_alert_answer` said, as jovi-mall acts on it. */
export type AnswerOutcome =
    | { kind: 'answered' }
    /** The alert is over on the Vendor Tools side: close it here too, tell the app. */
    | { kind: 'closed'; reason: 'already' | 'expired' | 'alert_unknown' }
    /** A refusal the vendor can fix; the alert stays open. */
    | { kind: 'refused'; code: 'bad_text' | 'bad_button' | 'no_credit' }
    /** Not an answer at all (network, 5xx, garbage): the alert stays open, the app may retry. */
    | { kind: 'failed' };

export function readAnswerOutcome(httpOk: boolean, body: unknown): AnswerOutcome {
    if (!httpOk || typeof body !== 'object' || body === null) return { kind: 'failed' };
    const b = body as { ok?: unknown; code?: unknown };
    if (b.ok === true) return { kind: 'answered' };
    switch (b.code) {
        case 'already':
        case 'expired':
        case 'alert_unknown':
            return { kind: 'closed', reason: b.code };
        case 'bad_text':
        case 'bad_button':
        case 'no_credit':
            return { kind: 'refused', code: b.code };
        default:
            return { kind: 'failed' };
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Products
// ─────────────────────────────────────────────────────────────────────────────

/** The storefront facts one product needs — a subset of `PublicProductListRow`. */
export interface StorefrontProductFacts {
    id: string;
    slug: string;
    title: string;
    price: number;
    priceMin: number;
    priceMax: number;
    inStock: boolean;
    negotiable: boolean;
}

/** One product as Vendor Tools' `shop_from_wimall` reads it (plus fields it may use later). */
export interface AssistantProduct {
    ref: string;
    name: string;
    /** The SHELF price — the bargainable variant's ask, never its floor. Whole FCFA. */
    price: number | null;
    price_min: number | null;
    price_max: number | null;
    /** Language-neutral: the price range when the options differ in price, else ''. */
    details: string;
    in_stock: boolean;
    negotiable: boolean;
    url: string | null;
}

function wholePrice(n: number): number | null {
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** `12 000` — the thin-space-free grouping Vendor Tools' prompt already uses for FCFA. */
export function groupThousands(n: number): string {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * ⚠ Built ONLY from the storefront read (`PublicCatalogRepositoryMongo`), whose pipeline never
 * projects `bargain.minPrice`. Do not feed this from a vendor-scoped product read: those carry
 * the floor, and Vendor Tools puts what it receives into an AI prompt that answers customers.
 */
export function toAssistantProduct(row: StorefrontProductFacts, url: string | null): AssistantProduct {
    const price = wholePrice(row.price);
    const min = wholePrice(row.priceMin);
    const max = wholePrice(row.priceMax);
    const details = min !== null && max !== null && min < max ? `${groupThousands(min)} – ${groupThousands(max)} FCFA` : '';
    return {
        ref: row.id,
        name: row.title.trim().slice(0, 120),
        price,
        price_min: min,
        price_max: max,
        details,
        in_stock: row.inStock,
        negotiable: row.negotiable,
        url,
    };
}

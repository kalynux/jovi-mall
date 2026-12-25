/**
 * Whether a returning customer is entitled to the price they last paid for a variant
 * (REPEAT-PURCHASE-PRICE-PLAN D-1): the whole of the decision, as a pure function.
 *
 * ── Why this is pure, and separate from the service ─────────────────────────
 *
 * Same argument as `lock-verdict.rule.ts`: a rule that decides what a customer is charged must
 * be exhaustively testable at its boundaries, and neither Mongo nor a clock belongs in it.
 * `RepeatPriceService` does the I/O (the customer's past lines, the variant's live window) and
 * hands both to `judgeRepeatPrice` with `now`; `test:repeat-price` reaches every branch below
 * without a database. This file imports nothing.
 *
 * ── What "cancelled" and "refunded" mean here (O-5) ─────────────────────────
 *
 * Read off the order document, because that is where both facts live:
 *
 *   cancelled — `orders.fulfillment_status === 'cancelled'`. Written by
 *               `OrderService.cancelOrder` (vendor, customer, admin and the unpaid-order sweep
 *               all route through it) and by a lost card dispute on goods not yet in motion.
 *   refunded  — `orders.payment_status === 'refunded'`. Written ONLY on a FULL refund
 *               (`refund-ledger.ts` `markSourceRefundedInSession`, the partial-return settlement
 *               and the dispute handler). A refund request is amount-based and names no line,
 *               so there is no line-level refund marker to read: a PARTIAL refund leaves the
 *               order `paid`/`partially_paid` and the purchase still counts.
 *
 *   returned  — `orders.fulfillment_status === 'returned'`: the delivery was refused or came
 *               back. Excluded by the owner on 2026-12-24 (see the list below).
 *
 * Everything else counts, including a placed-but-unpaid order (`pending`, `AWAITING_PAYMENT`)
 * — O-5 says so in as many words. An unpaid order that is abandoned stops counting the moment
 * the unpaid-order sweep cancels it, because that sweep goes through `cancelOrder`.
 *
 * ⚠ The two lists are exported so the repository's query filter is BUILT from them rather than
 * restating them. The rule re-checks anyway (a caller may pass lines from anywhere), so the
 * query filter is an efficiency and this file is the definition.
 *
 * ── The order of the checks ─────────────────────────────────────────────────
 *
 *   1. No window (the variant or its product is not on sale)           → `none`
 *   2. Candidate = the MOST RECENT counting line (O-8)                  → none found: `none`
 *   3. Older than the window but inside the lapsed horizon              → `lapsed`
 *      Older than the horizon                                           → `none`
 *   4. Inside the window: `previous ≥ listed`                           → `listed_is_lower` (O-7)
 *                         `previous < floor`                            → `price_went_up`   (O-6)
 *                         `floor ≤ previous < listed`                   → `repeat`          (O-1)
 *
 * Both age boundaries are INCLUSIVE of the boundary instant: an order placed exactly 14 days
 * ago still qualifies, 14 days and 1 ms ago is lapsed. Customer-favourable at the edge, and
 * the floor check — the vendor's protection — runs either way.
 */

/**
 * `orders.fulfillment_status` values that mean the purchase never happened.
 *
 * `returned` added by the owner on 2026-12-24: an order whose parcel was refused or came back
 * (typically COD, often `payment_status: 'failed'` with no refund) was not a real purchase, so a
 * customer cannot haggle, refuse the delivery and then claim that price as "last time". A
 * `failed` payment on an order that is NOT cancelled still counts, like any unpaid order: the
 * unpaid-order sweep cancels it if it is never paid.
 */
export const REPEAT_EXCLUDED_FULFILLMENT_STATUSES: readonly string[] = ['cancelled', 'returned'];
/** `orders.payment_status` values that mean the money went back. FULL refunds only. */
export const REPEAT_EXCLUDED_PAYMENT_STATUSES: readonly string[] = ['refunded'];

const DAY_MS = 24 * 60 * 60 * 1000;

/** One order line for this customer and variant, with the state of the order it sits on. */
export interface RepeatCandidateLine {
    /** `orders.items[].price` — the UNIT price at the time of order. Never a total (O-2). */
    unitPrice: number;
    orderId: string;
    orderNumber: string;
    /** `orders.created_at`. */
    orderedAt: Date;
    fulfillmentStatus: string;
    paymentStatus: string;
}

/** The variant's prices as they stand at THIS verdict. */
export interface RepeatPriceWindow {
    /** The vendor's minimum: `variant.price`. On a non-bargainable variant it equals `listed`. */
    floor: number;
    /** What the storefront displays: the ask on a bargainable variant, `variant.price` otherwise. */
    listed: number;
}

export interface RepeatPriceJudgement {
    lines: readonly RepeatCandidateLine[];
    /** `null` when the variant cannot be sold right now (archived, product inactive, gone). */
    window: RepeatPriceWindow | null;
    now: Date;
    /** O-4: 14 by default. */
    windowDays: number;
    /** Past the window but within this many days: `lapsed`. Beyond: `none`. 30 by default. */
    lapsedHorizonDays: number;
}

export type RepeatPriceVerdict =
    | { kind: 'repeat'; unitPrice: number; fromOrderId: string; orderNumber: string; orderedAt: Date }
    | { kind: 'listed_is_lower'; listedPrice: number; previousPrice: number; orderNumber: string }
    | { kind: 'price_went_up'; previousPrice: number; orderNumber: string; orderedAt: Date }
    | { kind: 'lapsed'; previousPrice: number; orderNumber: string; orderedAt: Date }
    | { kind: 'none' };

/** Whether a line's order counts as a real purchase (O-5). */
export function lineCounts(line: Pick<RepeatCandidateLine, 'fulfillmentStatus' | 'paymentStatus'>): boolean {
    return !REPEAT_EXCLUDED_FULFILLMENT_STATUSES.includes(line.fulfillmentStatus)
        && !REPEAT_EXCLUDED_PAYMENT_STATUSES.includes(line.paymentStatus);
}

/**
 * The most recent counting line (O-8), or null.
 *
 * Ties (two lines of one variant on ONE order, e.g. a haggled line beside a shelf-price one)
 * break to the LOWER price: both are equally "last time", the customer-favourable reading is
 * the honest one, and the floor check below still binds.
 */
export function latestCountingLine(lines: readonly RepeatCandidateLine[]): RepeatCandidateLine | null {
    let best: RepeatCandidateLine | null = null;
    for (const line of lines) {
        if (!lineCounts(line)) continue;
        if (best === null) {
            best = line;
            continue;
        }
        const diff = line.orderedAt.getTime() - best.orderedAt.getTime();
        if (diff > 0 || (diff === 0 && line.unitPrice < best.unitPrice)) best = line;
    }
    return best;
}

export function judgeRepeatPrice(input: RepeatPriceJudgement): RepeatPriceVerdict {
    const { lines, window, now, windowDays, lapsedHorizonDays } = input;

    // 1 · Nothing on sale → nothing to offer. The cart and the catalogue reads already answer
    //     an unavailable variant with their own codes; a repeat verdict adds nothing to that.
    if (window === null) return { kind: 'none' };

    // 2 · The most recent real purchase.
    const last = latestCountingLine(lines);
    if (last === null) return { kind: 'none' };

    // 3 · Age. Inclusive boundaries — see the header.
    const ageMs = now.getTime() - last.orderedAt.getTime();
    if (ageMs > windowDays * DAY_MS) {
        if (ageMs > lapsedHorizonDays * DAY_MS) return { kind: 'none' };
        return {
            kind: 'lapsed',
            previousPrice: last.unitPrice,
            orderNumber: last.orderNumber,
            orderedAt: last.orderedAt,
        };
    }

    // 4 · Inside the window, against the prices in force NOW.
    const previous = last.unitPrice;
    if (previous >= window.listed) {
        // O-7: the shelf is at or below what they paid — they simply get the shelf price.
        return {
            kind: 'listed_is_lower',
            listedPrice: window.listed,
            previousPrice: previous,
            orderNumber: last.orderNumber,
        };
    }
    if (previous < window.floor) {
        // O-6: the vendor's minimum has risen past it. Never sell below today's floor.
        return {
            kind: 'price_went_up',
            previousPrice: previous,
            orderNumber: last.orderNumber,
            orderedAt: last.orderedAt,
        };
    }
    return {
        kind: 'repeat',
        unitPrice: previous,
        fromOrderId: last.orderId,
        orderNumber: last.orderNumber,
        orderedAt: last.orderedAt,
    };
}

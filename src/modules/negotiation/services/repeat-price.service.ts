import { ClientSession } from 'mongoose';

import { NEGOTIATION_CONFIG } from '../config/negotiation.config';
import {
    judgeRepeatPrice,
    RepeatCandidateLine,
    RepeatPriceVerdict,
    RepeatPriceWindow,
} from '../domain/repeat-price.rule';
import { RepeatPurchaseQuery, repeatPurchaseRepository } from '../repositories/repeat-purchase.repository';
import { liveWindowReader } from './live-window.reader';

/**
 * "Repeat price for (customer, variant)?" — the one question every caller asks
 * (REPEAT-PURCHASE-PRICE-PLAN D-1). The cart's add and re-price (D-3), the checkout recheck
 * (D-5), the bargainer's context (D-7) and the bot's `catalog_repeat_price` read (D-8) all go
 * through here, so they cannot disagree about what a customer is entitled to.
 *
 * ── This class is I/O; the decision is `repeat-price.rule.ts` ───────────────
 *
 * Read the customer's recent lines for the variant, read the variant's prices as they stand
 * now, hand both to `judgeRepeatPrice` with the clock and the two configured horizons. Nothing
 * here judges a price.
 *
 * ── The prices come from the SHARED window reader ───────────────────────────
 *
 * `liveWindowReader.readPricing` — the same variant/product reads and the same "on sale" test
 * as the gate and the lock resolver, plus the storefront's own `publicDisplayPrice` for the
 * listed price. Any miss (variant archived, product off sale) is "no window", which the rule
 * answers `none`.
 *
 * ── `session` ───────────────────────────────────────────────────────────────
 *
 * Optional, for the checkout recheck (D-5): that verdict is taken inside the order's
 * transaction and must read the same snapshot as the write it authorises — the argument
 * `LiveWindowReader.read` makes for the lock consume.
 *
 * ── Dependencies are injected ───────────────────────────────────────────────
 *
 * So `test:repeat-price` drives the service against in-memory fakes and a frozen clock.
 * Production passes `MONGO_REPEAT_PRICE`.
 */

export interface RepeatPriceDeps {
    recentLines(query: RepeatPurchaseQuery, options?: { session?: ClientSession }): Promise<RepeatCandidateLine[]>;
    /** The variant's floor and listed price now, or null when it is not on sale. */
    readWindow(variantId: string, options?: { session?: ClientSession }): Promise<RepeatPriceWindow | null>;
    now(): Date;
    windowDays: number;
    lapsedHorizonDays: number;
}

/**
 * How many recent orders are read. The query already leaves out cancelled and refunded
 * orders, so the newest row is normally the answer; the rest are headroom for the rule's own
 * re-check and for ties inside one order.
 */
export const REPEAT_LOOKUP_ORDER_LIMIT = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

export class RepeatPriceService {
    constructor(private readonly deps: RepeatPriceDeps) {}

    async repeatPriceFor(
        customerId: string,
        variantId: string,
        options?: { session?: ClientSession },
    ): Promise<RepeatPriceVerdict> {
        const now = this.deps.now();
        const { windowDays, lapsedHorizonDays } = this.deps;

        // The lookup reaches no further back than the rule would ever report on.
        const horizonDays = Math.max(windowDays, lapsedHorizonDays);
        const since = new Date(now.getTime() - horizonDays * DAY_MS);

        const [lines, window] = await Promise.all([
            this.deps.recentLines({ customerId, variantId, since, limit: REPEAT_LOOKUP_ORDER_LIMIT }, options),
            this.deps.readWindow(variantId, options),
        ]);

        return judgeRepeatPrice({ lines, window, now, windowDays, lapsedHorizonDays });
    }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Production wiring
// ─────────────────────────────────────────────────────────────────────────────

export const MONGO_REPEAT_PRICE: RepeatPriceDeps = {
    // Both reads join the session: a vendor can move the floor, and a refund can land on the
    // earlier order, while a checkout is in flight (D-5 names both).
    recentLines: (query, options) => repeatPurchaseRepository.recentLines(query, options),

    async readWindow(variantId, options) {
        const read = await liveWindowReader.readPricing(variantId, options);
        return read.ok ? { floor: read.pricing.floor, listed: read.pricing.listed } : null;
    },

    now: () => new Date(),
    windowDays: NEGOTIATION_CONFIG.REPEAT_PRICE_WINDOW_DAYS,
    lapsedHorizonDays: NEGOTIATION_CONFIG.REPEAT_PRICE_LAPSED_HORIZON_DAYS,
};

export const repeatPriceService = new RepeatPriceService(MONGO_REPEAT_PRICE);

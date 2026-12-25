import type { RepeatPriceVerdict } from './repeat-price.rule';

/**
 * What the bargainer is told about this customer's previous purchase, and the ceiling it puts on
 * the session (REPEAT-PURCHASE-PRICE-PLAN D-7, story 18).
 *
 * ── The ceiling ──────────────────────────────────────────────────────────────
 *
 * On a `repeat` verdict the customer is already entitled to the price they last paid: the cart
 * applies it on any add with no haggle at all (D-3). A haggle on top of that can only ever go
 * DOWN from there, so the session carries the repeat price as a ceiling and the gate refuses any
 * offer above it (`negotiation-gate.rule.ts`, `above_repeat_price`). Without it the bargainer
 * restarts from the ask and offers a returning customer MORE than they just paid, calling it a
 * favour: the 2026-12-24 incident the plan opens with.
 *
 * It is a field on the session (`repeat_ceiling`), not a synthetic "round 0" turn and not a
 * pre-seeded `current_counter`: both of those would put a price the agent never said into the
 * rounds history the profile, the Lock-it-in press and the statements read, and the press would
 * then have an offer to accept that no message ever showed.
 *
 * ── ⛔ It only ever goes DOWN ────────────────────────────────────────────────
 *
 * `nextRepeatCeiling` is the one place a session's ceiling changes after it opens, and it can
 * lower the ceiling or leave it alone, never raise or remove it:
 *
 *   - a session opened on `repeat` starts with that price as its ceiling;
 *   - a later `repeat` at a LOWER price (the customer bought again, cheaper, mid-session) lowers it;
 *   - a later `repeat` at a higher price, or any other verdict (`price_went_up`, `lapsed`,
 *     `listed_is_lower`, `none`) leaves the ceiling exactly where it was.
 *
 * Removing it when the verdict disappears would let the agent's next offer go back above what the
 * customer was told they paid. The one case where a ceiling cannot be honoured, the vendor raising
 * the minimum above it mid-session, is handled in the GATE, not by removing the ceiling: there the
 * vendor's floor wins (story 28) and the ceiling simply stops binding (see `ceilingBinds`).
 *
 * ── Pure ─────────────────────────────────────────────────────────────────────
 *
 * No clock, no database. The service reads the verdict and the session and writes the result
 * through a guarded update that can only lower the stored value
 * (`NegotiationSessionStore.lowerRepeatCeilingIfOpen`).
 */

/** The ceiling a session carries, with the order it came from. Per unit. */
export interface RepeatCeiling {
    unitPrice: number;
    fromOrderId: string;
    orderNumber: string;
    orderedAt: Date;
}

/** The ceiling a session opened NOW should carry, or null. */
export function ceilingFromVerdict(verdict: RepeatPriceVerdict): RepeatCeiling | null {
    if (verdict.kind !== 'repeat') return null;
    return {
        unitPrice: verdict.unitPrice,
        fromOrderId: verdict.fromOrderId,
        orderNumber: verdict.orderNumber,
        orderedAt: verdict.orderedAt,
    };
}

/**
 * The ceiling an already-open session should carry after this verdict. Never higher than
 * `current`, and never null when `current` is not.
 */
export function nextRepeatCeiling(
    current: RepeatCeiling | null,
    verdict: RepeatPriceVerdict,
): { ceiling: RepeatCeiling | null; lowered: boolean } {
    const candidate = ceilingFromVerdict(verdict);
    if (candidate === null) return { ceiling: current, lowered: false };
    if (current !== null && candidate.unitPrice >= current.unitPrice) return { ceiling: current, lowered: false };
    return { ceiling: candidate, lowered: true };
}

/**
 * Whether a session's ceiling is the binding cap on this turn's price, given the live floor and
 * the previous counter. Shared by the gate so the decision has one definition.
 *
 * Not binding when:
 *   - there is none;
 *   - it is BELOW the live floor: the vendor has raised their minimum past the customer's old
 *     price (the verdict now reads `price_went_up`). No price can satisfy both, and the vendor's
 *     minimum is the hard boundary, so the agent bargains from the floor up, as O-6 says;
 *   - the previous counter is already at or below it: then the non-increasing rule is the tighter
 *     bound and reports itself (`price_increased`).
 */
export function ceilingBinds(
    ceiling: number | null,
    floor: number,
    previousCounter: number | null,
): ceiling is number {
    if (ceiling === null) return false;
    if (ceiling < floor) return false;
    return previousCounter === null || ceiling < previousCounter;
}

/**
 * The `repeatPrice` block of `negotiation_context`. Flat with explicit nulls, so a model reads one
 * shape whatever the verdict was.
 *
 * ⚠ **No floor here.** The context already carries `floor` at the top level (plan D-2); a second
 * copy would be a second exit to guard. `price_went_up` therefore says only that the old price no
 * longer works, and the agent compares `previousPrice` with `floor` itself.
 */
export interface NegotiationRepeatPriceBlock {
    /** The verdict (REPEAT-PURCHASE-PRICE-PLAN D-1). */
    kind: RepeatPriceVerdict['kind'];
    /** The unit price this customer last paid for this variant. Null on `none`. */
    previousPrice: number | null;
    /** On `repeat`: the price they are entitled to now (equal to `previousPrice`). Null otherwise. */
    unitPrice: number | null;
    /** On `listed_is_lower`: the shelf price, which is lower than what they paid. Null otherwise. */
    listedPrice: number | null;
    /** The earlier order's number, e.g. `ORD-2026-000039`. Null on `none`. */
    orderNumber: string | null;
    /** When it was placed. Null on `none` and on `listed_is_lower` (the verdict does not carry it). */
    orderedAt: Date | null;
    /**
     * The ceiling the gate enforces on THIS session, or null when none binds. Can be non-null
     * while `kind` is no longer `repeat`: a ceiling is never raised mid-session. Null when it sits
     * below today's floor, because then it cannot bind (see `ceilingBinds`).
     */
    ceiling: number | null;
}

export function repeatPriceBlockOf(
    verdict: RepeatPriceVerdict,
    sessionCeiling: number | null,
    floor: number,
): NegotiationRepeatPriceBlock {
    const ceiling = sessionCeiling !== null && sessionCeiling >= floor ? sessionCeiling : null;
    switch (verdict.kind) {
        case 'repeat':
            return {
                kind: 'repeat',
                previousPrice: verdict.unitPrice,
                unitPrice: verdict.unitPrice,
                listedPrice: null,
                orderNumber: verdict.orderNumber,
                orderedAt: verdict.orderedAt,
                ceiling,
            };
        case 'listed_is_lower':
            return {
                kind: 'listed_is_lower',
                previousPrice: verdict.previousPrice,
                unitPrice: null,
                listedPrice: verdict.listedPrice,
                orderNumber: verdict.orderNumber,
                orderedAt: null,
                ceiling,
            };
        case 'price_went_up':
        case 'lapsed':
            return {
                kind: verdict.kind,
                previousPrice: verdict.previousPrice,
                unitPrice: null,
                listedPrice: null,
                orderNumber: verdict.orderNumber,
                orderedAt: verdict.orderedAt,
                ceiling,
            };
        case 'none':
            return {
                kind: 'none',
                previousPrice: null,
                unitPrice: null,
                listedPrice: null,
                orderNumber: null,
                orderedAt: null,
                ceiling,
            };
    }
}

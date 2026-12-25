import { ClientSession } from 'mongoose';

/**
 * The repeat-price seam — how the CART (and the checkout behind it) asks "is this customer
 * entitled to the price they last paid for this variant?" without importing `negotiation`
 * (REPEAT-PURCHASE-PRICE-PLAN D-2 / D-3 / D-5).
 *
 * ── Why a port and not an import ────────────────────────────────────────────
 *
 * The answer lives in `negotiation/services/repeat-price.service.ts`, and `negotiation` already
 * imports the cart: `deal-basket.service.ts` constructs a `CartService` to place an agreed deal.
 * A direct import from `cart.service.ts` back into `negotiation` closes that REQUIRE CYCLE — the
 * class of boot crash `negotiated-price.port.ts` exists to prevent one module over. So the shape
 * is the same as that port: `cart` declares this interface, `negotiation` implements it, and
 * `negotiation.bootstrap.ts` registers it from `lifecycle.ts`.
 *
 * ── The answer type is declared HERE, not imported ──────────────────────────
 *
 * `RepeatPriceAnswer` is structurally the subset of `negotiation`'s `RepeatPriceVerdict` the
 * cart reads: on `repeat`, the price and the order it came from; on anything else, only that it
 * is not a repeat. `RepeatPriceVerdict` is assignable to it, and `test:repeat-price` pins that at
 * compile time, so the two cannot drift without a type error.
 *
 * ── ⚠ The default ANSWERS `none`, and that is the fail-safe direction here ──
 *
 * The opposite of `UnregisteredNegotiatedPriceResolver`, which THROWS. The asymmetry is
 * deliberate and follows from which way each failure costs the customer:
 *
 *   - an unresolvable LOCK falling through to the shelf price would charge MORE than the
 *     customer explicitly agreed — so that port refuses;
 *   - an unregistered repeat source answering `none` prices the line at the LISTED price, the
 *     price every customer is offered and the one the storefront displays. Nobody is charged
 *     below the vendor's minimum and nothing is promised that is then broken.
 *
 * But a quiet default is exactly what broke production for a day once (the negotiated-price
 * registration was missing and nothing said so), so the default LOGS on first use and
 * `test:repeat-price` asserts the bootstrap registers the real source and that `lifecycle.ts`
 * calls the bootstrap.
 */

/** What the cart needs from a repeat-price verdict. See the header. */
export type RepeatPriceAnswer =
    | { kind: 'repeat'; unitPrice: number; fromOrderId: string; orderNumber: string; orderedAt: Date }
    | { kind: 'listed_is_lower'; listedPrice: number }
    | { kind: 'price_went_up' | 'lapsed' | 'none' };

export interface IRepeatPriceSource {
    /** Stable name for diagnostics. */
    readonly name: string;
    /**
     * `customerId` is the **Customer profile** id — the cart's `userId`, `orders.customer_id`.
     * `options.session` for the checkout recheck, which must read the snapshot it commits against.
     */
    repeatPriceFor(
        customerId: string,
        variantId: string,
        options?: { session?: ClientSession },
    ): Promise<RepeatPriceAnswer>;
}

export class UnregisteredRepeatPriceSource implements IRepeatPriceSource {
    readonly name = 'unregistered';
    private warned = false;

    async repeatPriceFor(): Promise<RepeatPriceAnswer> {
        if (!this.warned) {
            this.warned = true;
            console.error(
                '[RepeatPrice] repeatPriceFor() was called but no source is registered. The negotiation '
                + 'module did not boot, or negotiation.bootstrap.ts was not called from lifecycle.ts. '
                + 'Every basket line is priced at the LISTED price until it is.',
            );
        }
        return { kind: 'none' };
    }
}

let activeSource: IRepeatPriceSource = new UnregisteredRepeatPriceSource();

export function setRepeatPriceSource(source: IRepeatPriceSource): void {
    activeSource = source;
}

export function getRepeatPriceSource(): IRepeatPriceSource {
    return activeSource;
}

/** Test seam: drop back to the listed-price default. */
export function resetRepeatPriceSource(): void {
    activeSource = new UnregisteredRepeatPriceSource();
}

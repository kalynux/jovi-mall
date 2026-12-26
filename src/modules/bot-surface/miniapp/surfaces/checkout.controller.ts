import { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../../api/middlewares/async-handler';
import { sendSuccess } from '../../../../core/responses';
import { AppError, createAppError } from '../../../../core/errors';
import { ERROR_CODES } from '../../../../core/error-codes';
import { CartService, CartResponse, CartPriceSource } from '../../../cart/services/cart.service';
import { CustomerModel, ICustomer, ICustomerSavedAddress } from '../../../customers/customer.model';
import { OrderService } from '../../../orders/order.service';
import { cartQuoteService, CartQuote } from '../../../orders/services/cart-quote.service';
import { StoreRepository } from '../../../store/repositories/store.repository';
import { PaymentOrchestratorService } from '../../../payments';
import { PaymentStatus } from '../../../payments/models/payment-transaction.model';
import { publicCatalogService } from '../../../catalog/services/public-catalog.service';
import { formatBotPrice, toPublicMediaUrl } from '../../domain/product-card';
import { BotDeliveryLine, deliveryLinesOf } from '../../domain/delivery-lines';
import { handsetStepOf } from '../../domain/checkout-chat-reply';
import { deliveryCashOfOrders } from '../../../orders/domain/delivery-payer';
import { cashDueAtDeliveryOf } from '../../../orders/domain/partial-payment';
import { botStorefrontLink, surfacePath } from '../../domain/bot-list-window';
import { maskPhone } from '../../dto/bot-projections';
import { composeTypedNumber, dialOptions } from '../../../../core/validation/dial-codes';
import { PaymentCodeSchema } from '../../../payments/validators/payment.validators';
import { InAppSurfaceSession, inAppSurfaceStore } from '../../services/inapp-surface.store';
import { accountIdentifier, maskAddress } from './checkout-masking';
import { ChatDestination, resolveChatDestination } from './checkout-destination';
import {
    assertMobileMoneyOffered,
    maskedPayerNumber,
    mobileMoneyRoute,
    paymentCodeAsk,
    routeNeedsPreChargeFacts,
    storedPayer,
    storedPayerNumber,
    validatedPayerNumber,
    payerPresentation,
} from './checkout-payer';

/**
 * ⚠ **Re-exported, not redefined.** The payment helpers moved to `checkout-payer.ts` so a
 * transport-free core can import them; they are re-exported here so every existing caller of
 * this module keeps working. New callers should import from `./checkout-payer` directly.
 */
export {
    assertMobileMoneyOffered,
    maskedPayerNumber,
    mobileMoneyRoute,
    storedPayer,
    storedPayerNumber,
    validatedPayerNumber,
};

/**
 * `inAppCheckout` — the screen that turns a basket into an order and a mobile-money prompt.
 *
 * ── ⚠ THIS IS THE ONE SCREEN WHOSE MISTAKES COST REAL MONEY ─────────────────
 * Every other handle on this surface has a worst case of *adding items to a stranger's
 * basket*. A `co` handle authorises **placing an order against a stranger's saved address and
 * starting a payment**, from a URL that carries no other credential and that a customer can
 * forward. Four protections hold that in place, and they are split across three files
 * deliberately so no single edit can remove them all:
 *
 *   1. **A ten-minute life** — `TTL_SECONDS.co` in `inapp-surface.store.ts`, strictly the
 *      shortest of the five, and `touch` refuses `co` outright so a page left open cannot
 *      keep an order-placing credential alive.
 *   2. **Single use on the write** — `placeCheckout` below calls `consume`, never `read`.
 *      Neither door has an `Idempotency-Key` (the page is browser traffic; the WhatsApp form is
 *      retried by Meta on its own schedule), so the store's Lua read-and-delete is the only
 *      thing standing between a double-tap or a retry and two orders.
 *   3. **Nothing sensitive is projected in full** — the address comes back coarse (see
 *      `maskAddress`) and the mobile-money number never reaches the page at all: it is the
 *      field's *placeholder*, and an empty field means "use the number on my account".
 *   4. **No money is quoted by the page** — `totalText` and every `lineTotalText` are
 *      formatted here. `test:inapp-checkout` § 1 refuses `toFixed`, `parseFloat` and
 *      `Intl.NumberFormat` in `co.html` for exactly that reason.
 *
 * ── ⚠ THE HANDLE IS SPENT EVEN WHEN THIS FILE THEN FAILS ────────────────────
 * That is the safe direction, and it is what the page's no-retry rule is built on: a customer
 * who loses a checkout re-taps in the chat and gets a fresh screen, whereas a handle that
 * survived a partial failure is a handle that can place the order twice. It also means
 * **nothing below may tell a customer their order was not placed** — once `consume` has
 * returned, an order may exist whatever happens next.
 *
 * ── THE SPECIFICATION IS THE PAGE ───────────────────────────────────────────
 * The `/data` response shape is written out as a contract in the opening comment of
 * `public/co.html`. If this file and that comment disagree, the page is right — it is what a
 * customer sees.
 *
 * ── ⚠ EVERY REFUSAL A CUSTOMER CAN ACT ON IS SHAPED TO LAND ON 404 OR 410 ───
 * `co.html`'s `explain()` maps those two statuses to `copy.expired` — *"ask me again in the
 * chat and I will open a fresh one"* — which is the page's own copy, in the customer's own
 * language, and is the only remedy that actually works for any of them. Every OTHER status
 * renders `error.message`, which is English. So a basket that has emptied is **404**, not the
 * 409 it would be on an API meant for machines. That is not a status-code flourish: it is the
 * difference between a French customer reading a French sentence and reading ours.
 *
 * ⚠ **One status per error code, platform-wide — `test:errors` enforces it.** The basket-gone
 * refusal was first raised as `CART_EMPTY_CHECKOUT` at 410, but that code is 400 everywhere else,
 * and a code that means two categories breaks every dashboard that groups by it. It now shares the
 * screen's handle-gone code at 404, which the page and the WhatsApp form both treat exactly as they
 * treated 410. Both move to the switchboard's screen-session code when it lands.
 */

/**
 * The HTTP body the page submits. Shape only — the VALUE of `phone` is validated inside
 * `placeCheckout`, so the page and the WhatsApp form are refused by one rule, not two.
 *
 * `dial` is the country picker's ISO code. It only ever COMPOSES the typed number
 * (`composeTypedNumber`): an unknown value composes nothing, and the number is then judged exactly
 * as it was before the picker existed.
 */
const PlaceBodySchema = z
    .object({
        phone: z.unknown().optional(),
        dial: z.unknown().optional(),
        /**
         * Cash for delivery (ADR-A11 § Cash for delivery, W-F): `cash_to_rider` charges the items
         * now and leaves the delivery fee to be paid to the rider in cash. Offered by the page only
         * when the data read's `deliveryFeeCash` is non-null.
         */
        deliveryFeePayment: z.enum(['with_order', 'cash_to_rider']).optional(),
        /**
         * The `CODE_FIRST` payment code (NovaSend Orange Money). The page asks for it only after a
         * `422 PAYMENT_CODE_REQUIRED` (`spent: false`), then submits again with it.
         */
        paymentCode: PaymentCodeSchema.optional(),
        /**
         * Pay part now (2026-11-01): how much the customer chose to pay online; the rest is paid in
         * cash at delivery. Offered by the page only when the data read's `partialPayment` is set.
         */
        partialAmount: z.number().int().positive().nullable().optional(),
    })
    .strict();

const cartService = new CartService();
const orderService = new OrderService();
const paymentOrchestrator = new PaymentOrchestratorService();
const storeRepository = new StoreRepository();

// ─────────────────────────────────────────────────────────────────────────────
//  THE CHECKOUT CORE — exported, transport-neutral, and the ONLY implementation
//
//  ⭐ **One read, one set of rules, two renderings.** The Telegram page (`co.html`, through the
//  controller below) and the WhatsApp form (`whatsapp/flows`, backend-ed's adapter) both call
//  these two functions. Neither may copy the projection or re-derive a rule, because every rule
//  here is one of the four protections that keep a `co` handle from placing an order against a
//  stranger's address — and a second copy is a copy that eventually lacks one.
//
//  Nothing below touches `req` or `res`. A refusal is an `AppError` carrying a status and
//  `details.spent`; each transport maps those to its own answer.
// ─────────────────────────────────────────────────────────────────────────────

/** One line as a screen draws it. Every money value is already a string. */
export interface CheckoutLine {
    title: string;
    variantLabel: string | null;
    quantity: number;
    lineTotalText: string;
    imageUrl: string | null;
    /**
     * The cart's own `priceSource`, passed through. `repeat` → the screen labels the line
     * `checkoutRepeatPrice` ("Same price as last time"). A label only: never a floor, a minimum
     * or the earlier order, which the screen has no use for.
     */
    priceSource: CartPriceSource;
}

/**
 * What a checkout screen shows. The page's opening comment is the contract for the first four
 * fields; `language` is here for a renderer that words its own labels.
 */
export interface CheckoutView {
    lines: CheckoutLine[];
    /** The one figure the customer is agreeing to pay. The screen adds nothing up. */
    totalText: string;
    /** ⚠ MASKED. `null` is the no-address state; `digital` swaps the heading. */
    address: { text: string; digital?: true } | null;
    /**
     * ⚠ Never the full number — a placeholder, and empty means "use this one". `dialCountry` is the
     * ISO code the country picker starts on: the account number's own country, else Cameroon.
     */
    payment: { phoneMasked: string | null; dialCountry: string };
    /**
     * ⭐ Non-null when the active aggregator needs a payment code BEFORE the charge for some mobile
     * provider (NovaSend Orange Money, `CODE_FIRST`): the page and the form then draw an optional
     * code field whose hint says what to dial (`ussd`). Null — the field is not drawn — for every
     * other aggregator. Optional in the TYPE only for the form's older fixtures.
     */
    paymentCode?: { ussd: string | null } | null;
    language: string | null;
    /**
     * The website's address page, in the customer's language — **only in the no-address state**,
     * null otherwise and null when `STOREFRONT_URL` is unset (the page then shows the sentence
     * and no link, never a dead one).
     *
     * ⚠ **Built HERE and never by the page**, through `botStorefrontLink(surfacePath('addresses'))`
     * — the one reader of the storefront origin and the locale rule, and the path table
     * `verify:landing-routes` checks. Owner's ruling 2026-09-20: an address is added on the
     * website; this screen captures none.
     *
     * Optional in the TYPE only because the WhatsApp form (on hold) does not draw it and its
     * fixtures predate it; `readCheckoutView` always sets it.
     */
    addAddressUrl?: string | null;
    /**
     * Every pay-on-delivery rule passes — the page then draws Pay on delivery beside Pay now.
     * Optional: absent means "do not offer", which is what every reader but the page assumes.
     */
    cashOnDelivery?: boolean;
    /**
     * ⭐ The delivery row(s), one per shop that ships (ADR-A11, customer-paid delivery): `label`
     * ("Delivery" / "Delivery · <shop>"), `valueText` (the formatted fee or "Free") and `hint`
     * (the non-blocking "add X more and delivery is free"). ALL strings, worded and formatted here
     * from the cart quote by `deliveryLinesOf` — the page draws them and adds nothing up; the
     * total is still `totalText`. `[]` for a download.
     *
     * Optional in the TYPE only because the WhatsApp form's fixtures predate it, exactly like
     * `addAddressUrl`; `readCheckoutView` always sets it.
     */
    delivery?: CheckoutDeliveryRow[];
    /**
     * ⭐ Cash for delivery (W-F): non-null when the items may be paid now and the delivery fee in
     * cash to the rider — every customer-paid shop's agencies accept it. Both strings are the
     * server's (`onlineText` = what Pay now would then charge, `toRiderText` = the cash for the
     * rider); the page draws a choice and computes nothing. Optional in the TYPE for the WhatsApp
     * form's fixtures, like `delivery`.
     */
    deliveryFeeCash?: CheckoutDeliveryFeeCash | null;
    /** Pay part now (2026-11-01): the limits, or null when it is not offered. */
    partialPayment?: CheckoutPartialPayment | null;
}

/** "Pay part now" as a screen or the chat offers it. The amounts judge the typed value; the texts show it. */
export interface CheckoutPartialPayment {
    minimumAmount: number;
    maximumAmount: number;
    minimumText: string;
    maximumText: string;
}

/** The quote's checkout-wide verdict, formatted — or null when not offered. */
function partialPaymentOf(quote: CartQuote): CheckoutPartialPayment | null {
    const partial = quote.partialPayment;
    if (!partial?.available) return null;
    return {
        minimumAmount: partial.minimumAmount,
        maximumAmount: partial.maximumAmount,
        minimumText: formatBotPrice(partial.minimumAmount, quote.currency),
        maximumText: formatBotPrice(partial.maximumAmount, quote.currency),
    };
}

/** The cash-for-delivery choice as a screen or the chat draws it — server-formatted strings. */
export interface CheckoutDeliveryFeeCash {
    onlineText: string;
    toRiderText: string;
}

/** The quote's checkout-wide cash-for-delivery verdict, formatted — or null when not offered. */
function deliveryFeeCashOf(quote: CartQuote): CheckoutDeliveryFeeCash | null {
    const cash = quote.deliveryFeeCash;
    if (!cash?.available) return null;
    return {
        onlineText: formatBotPrice(cash.amountDueOnline, quote.currency),
        toRiderText: formatBotPrice(cash.amountDueToRider, quote.currency),
    };
}

/** One delivery row as a screen draws it — every value already a string. */
export interface CheckoutDeliveryRow {
    label: string;
    valueText: string;
    hint: string | null;
}

/**
 * What placing a checkout answers.
 *
 * ⚠ **No amount, no address and no order numbers**, deliberately. The screen's only job after
 * this is to say "approve the payment on your phone" and close; everything the customer needs
 * next arrives in the chat, where it can be worded in their language and carry buttons. A
 * receipt rendered on a screen that is about to close is a receipt nobody reads.
 */
export interface CheckoutPlaced {
    orderCount: number;
    transactionId: string;
    /**
     * ⚠ **`FAILED` or `CANCELLED` here means the charge was refused AT OPEN — no prompt is coming
     * to the handset.** The orchestrator answers a gateway's refusal as a result rather than an
     * error (it throws only when the call itself failed), so a caller that reads only "did it
     * throw" tells the customer to approve a payment that does not exist. Every renderer must
     * read this field, and all three do: `co.html` and the WhatsApp form's `placedResponse` say
     * `failed` instead of "approve it on your phone", and the chat door reports `state: 'failed'`
     * (`stateOf`). Found 2026-09-22: the page said "approve it" for every 200.
     */
    status: PaymentStatus;
    /** What the customer must do on their phone, when the gateway says so — `handsetStepOf`. */
    handsetStep?: string | null;
}

/**
 * What `placeCheckout` knows after placing — a superset of `CheckoutPlaced`, for the CHAT door.
 *
 * ⚠ **The screen is sent `CheckoutPlaced` only, by explicit projection in
 * `CheckoutController.place`.** The extra fields are for a conversation the customer owns, which
 * can word them in their language beside Check-status and Try-again; a screen that is about to
 * close has no use for them, and a `co` URL is forwardable.
 */
export interface CheckoutPlacement extends CheckoutPlaced {
    orderNumbers: string[];
    /** The wallet the prompt went to, MASKED — the same mask the screen's placeholder uses. */
    payerMasked: string;
    /** The gateway's own instruction (a USSD code, "confirm on your phone"), relayed verbatim. */
    instructions: unknown;
    /** Cash for delivery (W-F): the delivery cash for the riders — 0 when paid with the order. */
    deliveryCashToRider: number;
    /** Pay part now: the cash still due at delivery — 0 on any other placement. */
    cashDueAtDelivery: number;
    currency: string | null;
}

/**
 * What only the CHAT door passes to `placeCheckout`.
 *
 * The screen has none of these: it has no identity but the handle, and no address picker by
 * design. The chat has both — the bot resolved the customer before the handler ran, and the
 * customer chose an address in words.
 */
export interface PlaceCheckoutOptions {
    /**
     * The customer the bot resolved. The handle must be theirs; and knowing them BEFORE the
     * spend is what lets the address and the wallet be checked while a refusal still costs the
     * customer nothing (`details.spent: false`).
     */
    callerCustomerId?: string;
    /** One of the customer's own saved addresses. Null → their default, exactly as the screen. */
    addressId?: string | null;
    /**
     * Cash for delivery (W-F) — the one option BOTH doors pass: the screen from its body, the chat
     * from the `yes:cof` tap. The chat door checks `cash_to_rider` against the quote BEFORE the spend; the screen is refused inside order creation.
     */
    deliveryFeePayment?: 'with_order' | 'cash_to_rider';
    /**
     * The `CODE_FIRST` payment code (NovaSend Orange Money), from any door that collected one.
     * Already validated by the door's schema. Forwarded to the charge and nowhere else.
     */
    paymentCode?: string | null;
    /**
     * Pay part now (2026-11-01): what the customer named to pay online. The orders are created as
     * partial and this is charged; the rest is paid in cash at delivery. Checked BEFORE the spend on
     * both doors, because the amount is the one thing here a customer simply mistypes.
     */
    partialAmount?: number | null;
}

/**
 * The checkout a handle opens, read live.
 *
 * ⚠ **Repeatable — `read`, never `consume`.** A screen reads on every open and every refresh,
 * and a WhatsApp form's INIT exchange may be retried by Meta on its own schedule.
 *
 * ⚠ **Read live on every call, and NOTHING is cached onto the session.** The `co` session holds
 * an owner, a conversation and a cart id — no prices, no lines, no total. A held total is a total
 * that can disagree with the basket by the time somebody pays, discovered by the customer at the
 * moment of the charge.
 *
 * Refuses with **404** — the handle is unknown, lapsed, malformed or the wrong kind, or the
 * basket has gone or been replaced since. Both carry `details.spent: false` — a read spends
 * nothing — and are told apart by their message.
 */
export async function readCheckoutView(handle: string): Promise<CheckoutView> {
    const session = await inAppSurfaceStore.read('co', plausibleHandle(handle));
    if (!session) throw handleGone(false);

    const cart = await cartService.getCart(session.customerId);
    assertBasketStillThere(cart, session, false);

    const customer = await loadCustomer(session.customerId);

    /**
     * ⚠ **The total is the SERVER's figure.** It comes from `cartQuoteService`, the service the
     * storefront cart and `cart_quote` call, so delivery, the vendor-absorbed fee, tax and
     * discount are decided in one place. A screen that summed the lines would be a second
     * implementation of all four, in the one place nothing tests.
     *
     * ⚠ **Quoted WITHOUT an address id, deliberately.** Passing one makes `quoteForCustomer`
     * validate it and throw `ORDER_DELIVERY_ADDRESS_REQUIRED` — which would turn the no-address
     * state, a real state with a real instruction, into an error. The address is resolved
     * separately and reported as data.
     */
    const quote = await cartQuoteService.quoteForCustomer(session.customerId);
    const address = await resolveDestination(cart, customer);

    return {
        lines: await toCheckoutLines(cart),
        totalText: formatBotPrice(quote.total, quote.currency),
        address,
        payment: await payerPresentation(customer),
        paymentCode: paymentCodeAsk(),
        language: session.language,
        addAddressUrl: address ? null : botStorefrontLink(surfacePath('addresses'), session.language),
        /** The page draws Pay on delivery only when this is true (owner decision, 2026-09-27). */
        cashOnDelivery: await cashOnDeliveryOffered(session.customerId, cart.productType ?? null),
        /**
         * ADR-A11 — the delivery row(s), from the SAME quote as `totalText`. Quoted at the default
         * address, which is exactly where this screen places (`createOrdersFromCart` resolves the
         * default), so the row and the charge describe one drop-off.
         */
        delivery: (await deliveryLinesFor(quote, session.language)).map(({ label, valueText, hint }) => ({ label, valueText, hint })),
        /** W-F — quoted at the same default address the screen places at. */
        deliveryFeeCash: address && !address.digital ? deliveryFeeCashOf(quote) : null,
        partialPayment: address && !address.digital ? partialPaymentOf(quote) : null,
    };
}

/**
 * The quote's delivery line(s), worded — the shop names from the Store (the business identity),
 * one batched read. See `domain/delivery-lines.ts`: every number is the quote's.
 */
async function deliveryLinesFor(quote: CartQuote, language: string | null): Promise<BotDeliveryLine[]> {
    const shipping = quote.perVendor.filter((line) => line.deliveryPayer !== null);
    if (shipping.length === 0) return [];
    const names = shipping.length > 1
        ? await storeRepository.findNamesByVendorIds(shipping.map((line) => line.vendorId))
        : new Map<string, { name: string }>();
    const shopNames = new Map<string, string | null>(
        shipping.map((line) => [line.vendorId, names.get(line.vendorId)?.name ?? null]),
    );
    return deliveryLinesOf(quote.perVendor, quote.currency, shopNames, language);
}

/**
 * Spend the handle, create the orders, open the charge.
 *
 * ── ⚠ `details.spent` IS ON EVERY REFUSAL, AND ABSENT MEANS SPENT ───────────
 * A caller deciding whether a retry is honest must know whether the handle survived, and the
 * status code cannot say: a 400 can come from the typed number (before the spend) or from order
 * creation (after it). So every `AppError` thrown here carries the answer.
 *
 * ⚠ **Treat a missing flag as `true`.** Over HTTP the platform strips `details` from every
 * external-service and internal error, so a 502 reaches a browser with no flag at all — and
 * anything that is not an `AppError` never had one. The safe reading of silence is "the order
 * may exist": send the customer to the chat, which knows the truth.
 *
 * ── THE ORDER OF THE WORK IS THE PROTECTION ─────────────────────────────────
 *   1. **Validate the number, then check mobile money is offered** — neither needs the session, both
 *      are deterministic, and a refusal here must not cost the customer their handle.
 *   2. **`consume`** — before anything that takes time. A double-tap, a refreshed tab, a
 *      forwarded URL and a Meta retry all find the handle gone, and no `Idempotency-Key`
 *      reaches this code from either transport, so the store's Lua read-and-delete is the only
 *      guard there is.
 *   3. **Everything else**, with every refusal marked spent.
 *
 * ⚠ **The ADDRESS is never free text and never a coordinate.** On the screen it is not an
 * argument at all — `createOrdersFromCart` resolves the customer's default. The chat door may name
 * ONE OF THE CUSTOMER'S OWN saved addresses by id (`options.addressId`), checked before the spend
 * by `resolveChatDestination` and then passed to `createOrdersFromCart` explicitly, so neither
 * door can send a delivery anywhere the customer has not saved and been shown.
 *
 * @param phone Whatever the screen submitted. `null`, `undefined`, `''` and whitespace all mean
 *   "use the number on my account"; anything else must be a valid phone number.
 * @param options The chat door's extras — see `PlaceCheckoutOptions`. The screen passes none.
 */
export async function placeCheckout(
    handle: string,
    phone: unknown,
    options: PlaceCheckoutOptions = {},
): Promise<CheckoutPlacement> {
    const typedNumber = validatedPayerNumber(phone);
    // Before the spend (ADR-A08): is any mobile provider on offer, and can a typed number's be routed?
    assertMobileMoneyOffered();
    if (typedNumber) mobileMoneyRoute(typedNumber, false);

    /**
     * ⚠ **The chat door is checked BEFORE the spend, because it can be.** The screen learns its
     * customer only from the session, so everything about them is necessarily after `consume`;
     * the chat knows the caller up front. A wrong address id or an account with no wallet is
     * then refused with the handle still alive, and the model can put it right in the same turn
     * instead of re-opening the checkout.
     */
    const addressId = options.callerCustomerId
        ? await precheckChatDoor(options.callerCustomerId, options.addressId ?? null, typedNumber)
        : null;

    /**
     * ⭐ Cash for delivery (W-F), checked BEFORE the spend on the chat door: the quote at the address
     * the orders will go to must still offer it (an agency may have switched it off since the
     * review). Refused with the handle alive (`spent: false`), so Pay now stays one tap away.
     * `createOrdersFromCart` re-checks it inside its transaction either way.
     */
    const partialAmount = options.partialAmount ?? null;
    if (partialAmount !== null) await precheckPartialAmount(handle, addressId, partialAmount);
    // A partial order is cash on delivery with a prepaid part: the fee is in the total, never apart.
    const deliveryFeePayment = options.deliveryFeePayment === 'cash_to_rider' && partialAmount === null ? 'cash_to_rider' : 'with_order';
    // The CHAT door only: it knows its caller before the spend. The screen learns its customer from
    // the session it consumes (no pre-spend check, by design) — `createOrdersFromCart` refuses there.
    if (deliveryFeePayment === 'cash_to_rider' && options.callerCustomerId) {
        const quote = await cartQuoteService.quoteForCustomer(options.callerCustomerId, addressId ?? undefined);
        if (!quote.deliveryFeeCash.available) {
            throw createAppError(ERROR_CODES.DELIVERY_FEE_CASH_NOT_AVAILABLE, 422, undefined, {
                reason: quote.deliveryFeeCash.reason,
                spent: false,
            });
        }
    }

    const paymentCode = options.paymentCode?.trim() || null;
    /**
     * ⭐ The payment code and the amount limit, BEFORE the spend (NovaSend, 2026-10-05). Both depend
     * on the payer's number and the total, which the screen otherwise learns only from the session
     * it consumes — so the session is READ here (`read` never spends). Without this, an Orange
     * customer on the account's own number would lose the handle to "enter your code", and an
     * order over the limit would be placed and left unpaid. Skipped entirely while the active
     * aggregator needs neither, so no other aggregator's door does any extra work.
     */
    if (routeNeedsPreChargeFacts()) {
        await precheckPreChargeFacts(handle, typedNumber, addressId, deliveryFeePayment, paymentCode, partialAmount);
    }

    const session = await inAppSurfaceStore.consume('co', plausibleHandle(handle));
    if (!session) throw handleGone(false);
    /**
     * ⚠ **A handle belongs to one customer, and the chat door proves it.** A `co` URL is
     * forwardable, so a handle a customer pasted into their own chat could otherwise place an
     * order for whoever it was minted for. Refused exactly like an unknown handle — anything
     * else would confirm the handle was real — and marked spent, because it now is.
     */
    if (options.callerCustomerId && session.customerId !== options.callerCustomerId) {
        throw handleGone(true);
    }

    try {
        const cart = await cartService.getCart(session.customerId);
        assertBasketStillThere(cart, session, true);

        const customer = await loadCustomer(session.customerId);
        const payer = typedNumber ? { number: typedNumber, savedProvider: null } : await storedPayer(customer);
        if (!payer) {
            throw createAppError(
                ERROR_CODES.PAYMENT_PAYER_NUMBER_REQUIRED,
                422,
                'A mobile money number is needed to take this payment',
                { spent: true },
            );
        }
        const payerNumber = payer.number;

        /**
         * ⚠ **Checked again for the ACCOUNT's number, and BEFORE the orders exist.** The typed
         * number was checked before the spend; the account's can only be known after it, because
         * the customer comes from the session. Past this point the handle is gone either way —
         * but refusing here rather than inside the gateway is the difference between "go back to
         * the chat" and "go back to the chat, and there is now an unpaid order and a thirty-minute
         * stock hold behind you that you never asked for".
         */
        const route = mobileMoneyRoute(payerNumber, true, payer.savedProvider, { paymentCode });

        /**
         * ⚠ **`'online'` — this function is Pay NOW.** Pay on delivery is its sibling,
         * `placeCheckoutCashOnDelivery` (owner decision 2026-09-27): a COD checkout takes no
         * payment, produces a delivery code per shipment, and is refused outright by
         * `initiatePaymentForCart`, so the two must never share this path. Pay part now does take a
         * payment, so it is here: `cash_on_delivery` with an online part, which that method accepts.
         */
        const { cartId, orders } = await orderService.createOrdersFromCart(
            session.customerId,
            partialAmount !== null ? 'cash_on_delivery' : 'online',
            { addressId, address: null },
            partialAmount !== null ? { partialPayment: true } : { deliveryFeePayment },
        );

        /**
         * ⚠ **The charge is opened and its RESULT is not waited for** — a mobile-money push is
         * approved on a handset minutes later, on a device that is not this screen. A failure of
         * THIS call is a failure to open the charge, not a failed payment: the orders exist and
         * await payment either way, and the chat can take the payment again.
         *
         * ⭐ **`originChat` is the conversation this session belongs to**, so the payment's
         * result is told THERE (`IPaymentTransaction.originChat`). Every road into this function
         * — the chat's own place, its Yes tap, the screen and the WhatsApp form — holds a `co`
         * handle minted in one chat, so every one of them has a conversation to answer in.
         * Measured 2026-09-22: without it, a WhatsApp order's "payment received" went to
         * Telegram, the account's first-priority channel.
         */
        const payment = await paymentOrchestrator.initiatePaymentForCart(cartId, route, {
            phoneNumber: payerNumber,
            customerName: customer.name,
            ...(paymentCode ? { paymentCode } : {}),
        }, { originChat: session.channel, ...(partialAmount !== null ? { amount: partialAmount } : {}) });

        return {
            /** Pay part now: the cash still due at delivery; 0 otherwise. */
            cashDueAtDelivery: partialAmount !== null ? cashDueAtDeliveryOf(orders, partialAmount) : 0,
            orderCount: orders.length,
            transactionId: payment.transactionId,
            status: payment.status,
            orderNumbers: orders.map((order) => order.order_number),
            payerMasked: maskPhone(payerNumber),
            instructions: payment.instructions ?? null,
            /** W-F — the cash the riders collect for delivery; 0 unless `cash_to_rider` took. */
            deliveryCashToRider: deliveryCashOfOrders(orders),
            currency: orders[0]?.currency ?? null,
        };
    } catch (error) {
        throw markedSpent(error);
    }
}

/**
 * The pre-spend half of the payment-code and amount checks (see `placeCheckout`). Every refusal
 * is `spent: false`. A handle that cannot be read, a customer with no wallet or a basket that
 * cannot be quoted is NOT refused here: the ordinary path after the spend already answers each of
 * those, in its own words, and this check must never invent a second wording for them.
 */
async function precheckPreChargeFacts(
    handle: string,
    typedNumber: string | null,
    addressId: string | null,
    deliveryFeePayment: 'with_order' | 'cash_to_rider',
    paymentCode: string | null,
    partialAmount: number | null = null,
): Promise<void> {
    const session = await inAppSurfaceStore.read('co', plausibleHandle(handle));
    if (!session) return;
    const payer = typedNumber
        ? { number: typedNumber, savedProvider: null }
        : await storedPayer(await loadCustomer(session.customerId));
    if (!payer) return;

    let amount: number | null;
    try {
        const quote = await cartQuoteService.quoteForCustomer(session.customerId, addressId ?? undefined);
        amount = partialAmount !== null
            ? partialAmount
            : deliveryFeePayment === 'cash_to_rider' && quote.deliveryFeeCash?.available
                ? quote.deliveryFeeCash.amountDueOnline
                : quote.total;
    } catch {
        amount = null; // the address or basket problem is reported after the spend, as before
    }
    mobileMoneyRoute(payer.number, false, payer.savedProvider, { paymentCode, amount });
}

/**
 * Pay part now, checked before the handle is spent (`read` never spends): the basket must still
 * allow it and the amount must be within its limits. Refused with `spent: false`, so the customer
 * can correct a mistyped amount without losing the checkout. Order creation re-checks all of it.
 */
async function precheckPartialAmount(handle: string, addressId: string | null, amount: number): Promise<void> {
    const session = await inAppSurfaceStore.read('co', plausibleHandle(handle));
    if (!session) return; // `consume` answers an unknown handle in its own words
    const { partialPayment } = await cartQuoteService.quoteForCustomer(session.customerId, addressId ?? undefined);
    if (!partialPayment.available) {
        throw createAppError(ERROR_CODES.PARTIAL_PAYMENT_NOT_AVAILABLE, 422, undefined, { reason: partialPayment.reason, spent: false });
    }
    if (amount < partialPayment.minimumAmount || amount > partialPayment.maximumAmount) {
        throw createAppError(
            ERROR_CODES.PARTIAL_PAYMENT_AMOUNT_OUT_OF_RANGE,
            422,
            `The amount must be between ${partialPayment.minimumAmount} and ${partialPayment.maximumAmount}`,
            { minimum: partialPayment.minimumAmount, maximum: partialPayment.maximumAmount, requested: amount, spent: false },
        );
    }
}

/** What a pay-on-delivery placement knows: orders, and no charge — the cash is taken at the door. */
export interface CashOnDeliveryPlacement {
    paymentMethod: 'cash_on_delivery';
    orderCount: number;
    orderNumbers: string[];
}

/**
 * Spend the handle and create the orders as PAY ON DELIVERY — no charge is opened.
 *
 * ── ⚠ THE SAME PROTECTIONS AS `placeCheckout`, IN THE SAME ORDER ──────────────
 *   1. **Before the spend** (the chat door, which knows its caller): the named address, the
 *      delivery minimum per shipment, and every pay-on-delivery rule (`cashOnDeliveryRefusal`) —
 *      each refused with `spent: false`, so the customer can still choose Pay now.
 *   2. **`consume`** — single use; a double tap finds the handle gone.
 *   3. **The handle must be the caller's** (chat door) — a forwarded one places nothing.
 *   4. **Orders are created by the SAME `createOrdersFromCart` the website calls**, with
 *      `'cash_on_delivery'` — which re-checks every agency inside its transaction, commits the
 *      stock, dispatches to the agencies and issues the delivery codes. Nothing of that is copied.
 *
 * ⚠ **The screen door has no caller up front**, exactly like `placeCheckout`: its rules are
 * re-asked AFTER the spend (from the session's customer), so a policy that changed in the minutes
 * since the screen drew the button costs the handle — the chat can open another. The screen only
 * draws the button when the read said yes.
 *
 * ⚠ **No `originChat` and no payment transaction**: there is no payment result to announce. The
 * customer hears about the order through the order's own notifications and the delivery code.
 */
export async function placeCheckoutCashOnDelivery(
    handle: string,
    options: PlaceCheckoutOptions = {},
): Promise<CashOnDeliveryPlacement> {
    const addressId = options.callerCustomerId
        ? await precheckChatDoor(options.callerCustomerId, options.addressId ?? null, null, 'cash_on_delivery')
        : null;

    const session = await inAppSurfaceStore.consume('co', plausibleHandle(handle));
    if (!session) throw handleGone(false);
    if (options.callerCustomerId && session.customerId !== options.callerCustomerId) {
        throw handleGone(true);
    }

    try {
        const cart = await cartService.getCart(session.customerId);
        assertBasketStillThere(cart, session, true);

        if (!options.callerCustomerId) {
            const refusal = await cashOnDeliveryRefusal(session.customerId, cart.productType ?? null);
            if (refusal) throw refusal;
        }

        const { orders } = await orderService.createOrdersFromCart(
            session.customerId,
            'cash_on_delivery',
            { addressId, address: null },
        );

        return {
            paymentMethod: 'cash_on_delivery',
            orderCount: orders.length,
            orderNumbers: orders.map((order) => order.order_number),
        };
    } catch (error) {
        throw markedSpent(error);
    }
}

/**
 * The checkout a CHAT would review — the screen's read, for a customer with no screen.
 *
 * ── ⭐ THE SAME PROJECTION AS `readCheckoutView`, NOT A SECOND ONE ───────────
 * Lines through `toCheckoutLines`, the total through `cartQuoteService`, the wallet through
 * `maskedPayerNumber`, the provider check through `assertMobileMoneyOffered` — every figure a customer is told
 * in the chat is the figure the screen would have shown them. What differs is only what a chat
 * can do and a screen deliberately cannot: choose among the saved addresses.
 *
 * ⚠ **Read live and holds nothing** — the handle the chat door mints beside it carries a cart id
 * and no money, exactly as the screen's does.
 *
 * ⚠ **Mobile money is asked for here, before anything is minted**, so a deployment offering no
 * mobile provider refuses in the review rather than after the customer has said yes.
 *
 * Refuses an empty basket with `CART_EMPTY_CHECKOUT` (400), the chat's own sentence for it — the
 * screen door (`POST /checkout/screen`) refuses it the same way.
 */
export async function readChatCheckout(
    customerId: string,
    requestedAddressId: string | null,
    language: string | null = null,
): Promise<ChatCheckoutView> {
    assertMobileMoneyOffered();

    const cart = await cartService.getCart(customerId);
    if (cart.items.length === 0 || !cart.cartId) {
        throw createAppError(ERROR_CODES.CART_EMPTY_CHECKOUT, 400, 'There is nothing in the basket to check out');
    }

    const customer = await loadCustomer(customerId);
    const addresses = customer.saved_addresses ?? [];
    const destination = resolveChatDestination(cart.productType, addresses, requestedAddressId);
    /**
     * ⚠ **Quoted AT the destination the review names (ADR-A11).** A customer-paid delivery fee
     * carries an out-of-region surcharge, so a total quoted for the default address would be the
     * wrong figure for a confirmation that names another one. Only a deliverable (geocoded)
     * address is passed — anything else is a blocked review, quoted as the screen quotes.
     */
    const quote = await cartQuoteService.quoteForCustomer(
        customerId,
        destination.kind === 'address' ? String(destination.address._id) : undefined,
    );
    const deliveryLines = await deliveryLinesFor(quote, language);

    return {
        cartId: cart.cartId,
        productType: cart.productType ?? null,
        lines: await toCheckoutLines(cart),
        totalText: formatBotPrice(quote.total, quote.currency),
        destination,
        addresses,
        accountIdentifier: accountIdentifier(customer),
        phoneMasked: await maskedPayerNumber(customer),
        deliveryShortfalls: await deliveryShortfallsOf(quote),
        cashOnDelivery: await cashOnDeliveryOffered(customerId, cart.productType ?? null),
        deliveryLines,
        deliveryCharged: deliveryLines.some((line) => line.charged),
        /** W-F — quoted at the destination the review names, like the total. */
        deliveryFeeCash: destination.kind === 'address' ? deliveryFeeCashOf(quote) : null,
        partialPayment: destination.kind === 'address' ? partialPaymentOf(quote) : null,
    };
}

/**
 * Whether to OFFER pay on delivery. ⚠ A fault in asking only hides the button — it never blocks
 * a review that mobile money can still complete; the placement re-asks before the spend anyway.
 */
async function cashOnDeliveryOffered(customerId: string, productType: string | null): Promise<boolean> {
    try {
        return (await cashOnDeliveryRefusal(customerId, productType)) === null;
    } catch (error) {
        console.warn('[BotSurface] could not decide pay on delivery for a checkout review:', (error as Error).message);
        return false;
    }
}

/**
 * ⭐ **Can this basket be paid ON DELIVERY?** — asked BEFORE any button is drawn and again before
 * the orders are created, with the rules order creation itself applies (owner decision
 * 2026-09-27: the bot offers pay on delivery, to anyone, wherever the website would allow it).
 *
 * ── WHY IT IS ASKED UP FRONT ─────────────────────────────────────────────────
 * `createOrdersFromCart` checks these rules INSIDE its transaction, after the checkout handle has
 * been spent. A Pay on delivery button that could only fail there would cost the customer their
 * checkout for a refusal we could have seen coming. So the review draws the button only when every
 * rule passes, and the placement re-asks before the spend (a shop may change its policy meanwhile).
 *
 * ── THE RULES, ALL BORROWED ─────────────────────────────────────────────────
 *   - **Physical goods only** — nothing is handed over for a download (`COD_NOT_AVAILABLE_FOR_DIGITAL`).
 *   - **Each shop's part meets its delivery minimum, checked PER SHIPMENT** — the quote's own COD
 *     verdict (ADR-A07), the one checkout uses.
 *   - **Every agency carrying a shipment accepts cash, is verified, and the shop's order is within
 *     its cash limit** — the cart quote's `cashOnDelivery` refusal (`quoteWithCodRefusal`), which
 *     is `codEligibilityService.assertVendorOrderEligible`, the call order creation
 *     makes, fed the agencies the quote grouped the shipments by and the shop's order total (the
 *     subtotal: delivery is the vendor's, tax and discount are pinned to 0).
 *
 * ⚠ **A shop the quote could not evaluate is NOT eligible.** "Not evaluated" is not "passed", and
 * drawing a button that order creation might refuse is the failure this function exists to avoid.
 *
 * Answers the refusal as an `AppError` rather than throwing it, so the review can simply omit the
 * button while the placement throws it with `spent: false`.
 */
export async function cashOnDeliveryRefusal(
    customerId: string,
    productType: string | null,
): Promise<AppError | null> {
    if (productType !== 'physical') {
        return createAppError(ERROR_CODES.COD_NOT_AVAILABLE_FOR_DIGITAL, 422, 'Cash on delivery is only available for physical orders');
    }

    /**
     * The eligibility half is the quote's own `cashOnDelivery` verdict (ADR-A09 G-10) — the same
     * refusal the web shop reads, so the bot and the website cannot disagree. Checkout asks
     * eligibility before the delivery minimum, and so does this.
     */
    const { quote, codRefusal } = await cartQuoteService.quoteWithCodRefusal(customerId, undefined, 'cash_on_delivery');
    if (codRefusal) return codRefusal;
    for (const line of quote.perVendor) {
        const minimum = line.deliveryMinimum;
        if (!minimum) {
            return createAppError(ERROR_CODES.COD_AGENCY_NOT_SUPPORTED, 422, undefined, { vendorId: line.vendorId });
        }
        if (!minimum.met) {
            return createAppError(ERROR_CODES.ORDER_BELOW_DELIVERY_MINIMUM, 422, undefined, { vendorId: line.vendorId });
        }
    }
    return null;
}

/**
 * The shops whose part of the basket is too small to carry its delivery (ADR-A07) — read from the
 * quote's own verdict, so the review and checkout cannot disagree about which shops fail.
 *
 * ⚠ **Online only**, because this door only ever places an online checkout. The shop is named by
 * its Store — the business identity — and `null` when it has none; the reply then says "this shop".
 */
async function deliveryShortfallsOf(quote: CartQuote): Promise<ChatDeliveryShortfall[]> {
    const short = quote.perVendor.filter((line) => line.deliveryMinimum?.met === false);
    if (short.length === 0) return [];

    const names = await storeRepository.findNamesByVendorIds(short.map((line) => line.vendorId));
    return short.map((line) => {
        const minimum = line.deliveryMinimum!;
        const payable = minimum.units.every((unit) => unit.met || unit.minimumSubtotal !== null);
        return {
            vendorId: line.vendorId,
            shopName: names.get(line.vendorId)?.name ?? null,
            shortfall: minimum.shortfall,
            shortfallText: formatBotPrice(minimum.shortfall, quote.currency),
            payable,
        };
    });
}

/** One shop below its delivery minimum, as the chat review reports it. */
export interface ChatDeliveryShortfall {
    vendorId: string;
    shopName: string | null;
    /** How much more is needed from THIS shop, minor units. */
    shortfall: number;
    shortfallText: string;
    /** `false` when no basket size from this shop can pass — adding more will not help. */
    payable: boolean;
}

/** What `readChatCheckout` answers. The chat controller shapes it for the model. */
export interface ChatCheckoutView {
    cartId: string;
    productType: string | null;
    lines: CheckoutLine[];
    totalText: string;
    destination: ChatDestination;
    /** In stored order. The chat controller projects them through `toBotAddressDto`. */
    addresses: ICustomerSavedAddress[];
    /** Where a DOWNLOAD lands — the screen's own wording for a digital basket. */
    accountIdentifier: string;
    phoneMasked: string | null;
    /** Shops below their delivery minimum (ADR-A07). Empty when the basket can be placed. */
    deliveryShortfalls: ChatDeliveryShortfall[];
    /** Every pay-on-delivery rule passes right now — `cashOnDeliveryRefusal`. */
    cashOnDelivery: boolean;
    /** The delivery line(s), worded in the review's language (ADR-A11) — `[]` for a download. */
    deliveryLines: BotDeliveryLine[];
    /** The customer pays delivery on some shop's part — see `ChatReviewForReply.deliveryCharged`. */
    deliveryCharged: boolean;
    /** Cash for delivery (W-F) is on offer at the reviewed address — see `CheckoutDeliveryFeeCash`. */
    deliveryFeeCash: CheckoutDeliveryFeeCash | null;
    /** Pay part now is on offer at the reviewed address — see `CheckoutPartialPayment`. */
    partialPayment: CheckoutPartialPayment | null;
}

export class CheckoutController {
    /** `GET /api/bot/miniapp/s/co/:handle/data` — the page's read. A thin wrapper; see `readCheckoutView`. */
    static data = asyncHandler(async (req: Request, res: Response) => {
        const view = await readCheckoutView(String(req.params.handle ?? ''));
        /** The page's contract is these five fields; `language` came in through the copy call. */
        sendSuccess(res, {
            lines: view.lines,
            totalText: view.totalText,
            address: view.address,
            payment: view.payment,
            /** The country picker's rows, in the customer's language — home country first. */
            dialOptions: dialOptions(view.language),
            addAddressUrl: view.addAddressUrl ?? null,
            cashOnDelivery: view.cashOnDelivery,
            /** ADR-A11 — the delivery row(s), every value a string. The page computes nothing. */
            delivery: view.delivery ?? [],
            /** W-F — the "delivery in cash" choice, or null when it is not offered. */
            deliveryFeeCash: view.deliveryFeeCash ?? null,
            /** Pay part now (2026-11-01): the limits, or null when it is not offered. */
            partialPayment: view.partialPayment ?? null,
            /** NovaSend `CODE_FIRST`: `{ ussd }` → draw the optional payment-code field; null → do not. */
            paymentCode: view.paymentCode ?? null,
        });
    });

    /**
     * `POST /api/bot/miniapp/s/co/:handle/place-cod` — **Pay on delivery**, from the screen. SPENDS
     * the handle, creates the orders as pay on delivery, opens no charge. A thin wrapper; see
     * `placeCheckoutCashOnDelivery`. Answers the count and the method only — order numbers are the
     * chat's, and this page is forwardable.
     */
    static placeCashOnDelivery = asyncHandler(async (req: Request, res: Response) => {
        const placed = await placeCheckoutCashOnDelivery(String(req.params.handle ?? ''));
        sendSuccess(res, { orderCount: placed.orderCount, paymentMethod: placed.paymentMethod });
    });

    /**
     * `POST /api/bot/miniapp/s/co/:handle/place` — the page's write. A thin wrapper; see `placeCheckout`.
     *
     * ⚠ **Projected to `CheckoutPlaced` field by field**, never the placement itself: order
     * numbers and the masked wallet are for the chat, and a spread would hand this forwardable
     * page whatever the placement gains next.
     */
    static place = asyncHandler(async (req: Request, res: Response) => {
        const { phone, dial, deliveryFeePayment, paymentCode, partialAmount } = PlaceBodySchema.parse(req.body ?? {});
        const placed = await placeCheckout(String(req.params.handle ?? ''), composeTypedNumber(phone, dial), {
            deliveryFeePayment,
            paymentCode: paymentCode ?? null,
            partialAmount: partialAmount ?? null,
        });
        const answer: CheckoutPlaced = {
            orderCount: placed.orderCount,
            transactionId: placed.transactionId,
            status: placed.status,
            handsetStep: handsetStepOf(placed.instructions),
        };
        sendSuccess(res, answer);
    });
}

// ─────────────────────────────────────────────────────────────────────────────
//  The rules the core applies
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A handle, or a value that cannot match one.
 *
 * ⚠ **Not a refusal.** An absurd value is simply absent — the store answers null for anything
 * without its prefix — so a malformed handle and a lapsed one are the same 404, which is the
 * position every handle on this surface takes: distinguishing them would confirm to a caller
 * that a handle it does not own is real.
 */
function plausibleHandle(handle: string): string {
    return typeof handle === 'string' && handle.length <= 128 ? handle.trim() : '';
}



/**
 * The chat door's refusals that can be made while the handle is still alive.
 *
 * Every one carries `spent: false`, and every one is something the model can put right in the
 * same turn — pick a deliverable address, list the addresses again, ask for a number — which is
 * exactly why it must not cost the customer their checkout.
 *
 * ⚠ **The same codes `createOrdersFromCart` raises for the same conditions**
 * (`ORDER_DELIVERY_ADDRESS_REQUIRED` 422 with the same `details.reason` values,
 * `CUSTOMER_ADDRESS_NOT_FOUND` 404), so a client handles one vocabulary whichever side of the
 * spend a refusal lands on.
 *
 * ⚠ **The account's number is network-checked here too** (`mobileMoneyRoute`, `spent: false`): a
 * number no network can be worked out for would otherwise be found only inside the gateway,
 * after the orders and their stock hold exist.
 *
 * @returns The address id to place the orders against — null for a digital basket.
 */
async function precheckChatDoor(
    customerId: string,
    requestedAddressId: string | null,
    typedNumber: string | null,
    /** Pay on delivery needs no wallet, and has its own rules — see `cashOnDeliveryRefusal`. */
    method: 'online' | 'cash_on_delivery' = 'online',
): Promise<string | null> {
    const cart = await cartService.getCart(customerId);
    if (cart.items.length === 0 || !cart.cartId) {
        throw createAppError(ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED, 404, 'That basket is no longer there', { spent: false });
    }

    /**
     * ⚠ **A physical basket must NAME its address on the chat door — the default is never
     * assumed at this step.** The review proposed one and the customer agreed to THAT one; had
     * the model chosen another address in the review and then omitted the id here, falling back
     * to the default would ship the parcel somewhere the customer was never shown. The same
     * reasoning that makes `deliveryAddressId` required on `checkout_create_orders`.
     */
    if (cart.productType !== 'digital' && !requestedAddressId) {
        throw createAppError(
            ERROR_CODES.ORDER_DELIVERY_ADDRESS_REQUIRED,
            422,
            'Name the delivery address: pass the address id the checkout review proposed.',
            { reason: 'address_not_named', spent: false },
        );
    }

    const customer = await loadCustomer(customerId);
    const destination = resolveChatDestination(cart.productType, customer.saved_addresses ?? [], requestedAddressId);

    if (destination.kind === 'blocked') {
        if (destination.blocker === 'address_not_found') {
            throw createAppError(ERROR_CODES.CUSTOMER_ADDRESS_NOT_FOUND, 404, 'That address is not one of yours', {
                spent: false,
            });
        }
        throw createAppError(
            ERROR_CODES.ORDER_DELIVERY_ADDRESS_REQUIRED,
            422,
            destination.blocker === 'no_saved_address'
                ? 'A delivery address is required. Add one on the website, then check out again.'
                : 'That address has no mapped location, so a delivery cannot be routed to it. Choose another.',
            {
                reason: destination.blocker === 'no_saved_address' ? 'no_delivery_address' : 'selected_address_not_geocoded',
                spent: false,
            },
        );
    }

    if (method === 'online' && !typedNumber) {
        const stored = await storedPayer(customer);
        if (!stored) {
            throw createAppError(
                ERROR_CODES.PAYMENT_PAYER_NUMBER_REQUIRED,
                422,
                'A mobile money number is needed to take this payment',
                { spent: false },
            );
        }
        mobileMoneyRoute(stored.number, false, stored.savedProvider);
    }

    /**
     * ⚠ **The delivery minimum (ADR-A07), before the spend** — a shop's part of the basket too
     * small to carry its delivery is something the customer fixes in the same turn by adding to
     * it. Checked for the method being PLACED: per order online, per shipment on delivery.
     * Checkout re-checks it exactly, with the negotiated floors this cart does not carry.
     */
    await cartQuoteService.assertDeliveryMinimum(cart, method, { spent: false });

    /**
     * ⚠ **Pay on delivery re-asks its own rules here, before the spend** — the review drew the
     * button minutes ago and an agency may have switched cash off since. Refused unspent, so the
     * customer can still pay now from the same checkout.
     */
    if (method === 'cash_on_delivery') {
        const refusal = await cashOnDeliveryRefusal(customerId, cart.productType ?? null);
        if (refusal) {
            throw new AppError(refusal.message, refusal.statusCode, refusal.code, refusal.isOperational, {
                ...(refusal.details ?? {}),
                spent: false,
            });
        }
    }

    return destination.kind === 'address' ? String(destination.address._id) : null;
}

/** The handle-gone refusal, one wording for the read and the write. */
function handleGone(spent: boolean): AppError {
    return createAppError(
        ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED,
        404,
        'That checkout is no longer held',
        { spent },
    );
}

/**
 * Mark a refusal as having happened after the handle was spent.
 *
 * ⚠ **Only an `AppError` can carry the flag**, so anything else is rethrown untouched — and a
 * caller reading no flag treats it as spent, which is the rule on `placeCheckout` and the reason
 * this function does not need to invent one.
 */
function markedSpent(error: unknown): unknown {
    if (!(error instanceof AppError)) return error;
    if (error.details?.spent === true) return error;
    return new AppError(
        error.message,
        error.statusCode,
        error.code,
        error.isOperational,
        { ...(error.details ?? {}), spent: true },
    );
}

/**
 * Refuse a checkout whose basket has gone or been replaced since the screen opened.
 *
 * ⚠ **404, and the status is the whole point** — see the header. `co.html` renders 404 (and 410)
 * as `copy.expired`, which says "ask me again in the chat and I will open a fresh one" in the
 * customer's own language. Any other status would render our English.
 *
 * ⚠ **Not `CART_EMPTY_CHECKOUT`**, which this once raised at 410: that code is 400 on the quote
 * path, and one code at two statuses is two categories — `test:errors` refuses it.
 *
 * ⚠ **This compares the basket's IDENTITY, not its contents**, and the limit is worth stating.
 * `clearCart` deletes the document, so a basket emptied and rebuilt gets a new id and is caught
 * here. A line ADDED to the same basket between the screen opening and the Pay tap is not
 * caught — the customer is charged for it, because the orders are built from the live basket
 * at `place` time rather than from anything the screen remembered. That is the correct
 * direction (nobody is ever charged a stale total), and closing the remaining gap would mean
 * the page sending back a total it had computed, which is the one thing this screen may not do.
 */
function assertBasketStillThere(
    cart: CartResponse,
    session: Extract<InAppSurfaceSession, { kind: 'co' }>,
    spent: boolean,
): void {
    if (cart.items.length === 0 || !cart.cartId) {
        throw createAppError(ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED, 404, 'That basket is no longer there', { spent });
    }
    if (session.cartId && session.cartId !== cart.cartId) {
        throw createAppError(ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED, 404, 'That basket has been replaced', { spent });
    }
}

async function loadCustomer(customerId: string): Promise<ICustomer> {
    const customer = await CustomerModel.findById(customerId)
        .select('name email phone saved_addresses')
        .lean<ICustomer>()
        .exec();
    if (!customer) {
        throw createAppError(ERROR_CODES.CUSTOMER_NOT_FOUND, 404, 'Customer not found');
    }
    return customer;
}

/**
 * The basket, line by line, with every money value already rendered.
 *
 * ⚠ **One products read for the whole basket, not one per line.** A basket is small but a
 * checkout screen is opened on a phone over a mobile connection, and the alternative is N round
 * trips to Mongo for N thumbnails nobody is going to look at closely.
 *
 * ⚠ **A missing picture is `null`, never a placeholder.** A chat card substitutes a stand-in
 * because a card with a hole in it reads as a broken bot; a screen has layout, and `co.html`
 * renders an empty thumbnail frame — which is what a product with no photograph is. The same
 * decision Stream B's detail screen records.
 */
async function toCheckoutLines(cart: CartResponse): Promise<CheckoutLine[]> {
    const images = await primaryImageUrls([...new Set(cart.items.map((item) => item.productId))]);

    return cart.items.map((item) => ({
        title: item.title,
        /**
         * ⚠ **Empty becomes null rather than an empty string.** `generateVariantTitle` answers
         * `''` for a product with no options — a digital download, a single-variant simple
         * product — and the page joins `variantLabel` with the quantity, so an empty string
         * would render as a stray separator under every such line.
         */
        variantLabel: item.variantTitle && item.variantTitle.length > 0 ? item.variantTitle : null,
        quantity: item.quantity,
        lineTotalText: formatBotPrice(item.price * item.quantity, item.currency),
        imageUrl: images.get(item.productId) ?? null,
        priceSource: item.priceSource,
    }));
}

/**
 * Each product's thumbnail, for a **browser** rather than for a platform's fetcher.
 *
 * ⚠ **Through `publicCatalogService`, never through the product model directly.** A product's
 * media is `file_references`, not a column, and `decorateRows` is what turns those into a
 * `FileDetail` with a servable URL — the same resolution the storefront grid and the chat cards
 * use. Reaching past it to read a document would be a second implementation of the storage
 * provider's URL rules, which is exactly the drift `STORAGE_PROVIDER` already produces silently.
 *
 * ⚠ **`toPublicMediaUrl` is applied and its verdict is then fallen back past**, which is the
 * same call Stream B's screens make and for the same reason. That helper exists because Telegram
 * and Meta fetch media server-side, so a private-host URL is a rejected *send*. Here the fetcher
 * is the customer's own phone inside a WebView, which on a development machine can reach exactly
 * the host that rule rejects. The origin rewrite is what makes the URL correct in production;
 * the rejection is not this surface's rule.
 *
 * ⚠ **A product that has been unpublished since it entered the basket simply has no row**, and
 * that is the right degradation: the line renders with an empty frame. Checkout will refuse the
 * basket for its own reasons if the product is genuinely gone; a missing thumbnail must never be
 * the thing that decides.
 */
async function primaryImageUrls(productIds: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (productIds.length === 0) return out;

    const hydrated = await publicCatalogService.listByIdsWithVariant(productIds);
    for (const [id, entry] of hydrated) {
        const raw = entry.item.image?.url ?? null;
        out.set(id, raw ? (toPublicMediaUrl(raw) ?? raw) : null);
    }
    return out;
}

/**
 * Where this basket is going, **masked**, or null when there is nowhere to send it.
 *
 * ── ⚠ A DIGITAL BASKET NEEDS NO DELIVERY ADDRESS, AND MUST NOT BE PARKED ────
 * `createOrdersFromCart` resolves a drop-off only for a PHYSICAL order; a digital one has no
 * delivery at all. Returning null for those would strand every download purchase in the
 * no-address state — a screen telling a customer to send an address for something that is
 * never carried anywhere. So a digital basket reports where the goods actually land: the
 * account itself, named by the masked identifier the customer already recognises.
 *
 * ⚠ **That line is deliberately composed of nothing but the customer's own data** — a masked
 * email, a masked phone, or their name — so it needs no copy key and reads correctly in all
 * five languages under the "Deliver to" heading.
 *
 * ── ⚠ IT MIRRORS `resolveDeliveryAddress` EXACTLY, INCLUDING ITS FALLBACK ───
 * Default saved address, else the first, and it must carry a geocoded `geo` — an address typed
 * by hand rather than picked from the address search has none, and checkout refuses it. Showing
 * a *different* address here from the one the order would use is the failure this whole screen
 * exists to avoid: a customer confirming one destination and a delivery leaving for another.
 */
async function resolveDestination(
    cart: CartResponse,
    customer: ICustomer,
): Promise<{ text: string; digital?: true } | null> {
    /**
     * ⚠ **`digital` changes the LABEL, not just the value**, which is why it is on the wire at
     * all. Under "Deliver to", a masked email reads as somebody's address having been mangled;
     * under `checkoutDigitalDelivery` — *"Sent to your account"* — the same string answers the
     * only question a download raises, which is *which* account. The page owns that choice
     * because the page owns the copy table; this flag is the one fact it cannot derive.
     */
    if (cart.productType === 'digital') {
        return { text: accountIdentifier(customer), digital: true };
    }

    const addresses = customer.saved_addresses ?? [];
    const chosen = addresses.find((address) => address.is_default) ?? addresses[0] ?? null;
    if (!chosen?.geo) return null;

    return { text: maskAddress(chosen) };
}





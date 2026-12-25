import { botChrome, botChromeFill } from './bot-chrome-copy';
import { cartViewActionId, openSurfaceActionId } from './bot-action-id';
import type { BotReplyOption } from './channel-reply';

/**
 * The two pieces of purchase wording that MORE THAN ONE DOOR produces — pure, and importable
 * by anything.
 *
 * ── ⚠ WHY THEY MOVED OUT OF THE CONTROLLER ──────────────────────────────────
 * Both used to live in `bot-purchase.controller.ts`, exported, and four callers imported them
 * from there: the cart controller, the negotiation controller, the WhatsApp form completion
 * command, and the controller itself. That worked at runtime and broke two other things.
 *
 *   - **A suite cannot import a controller here.** `test:whatsapp-flows` imports the form
 *     completion command, which reached `bot-purchase.controller.ts`, which reaches `orders/`
 *     and `payments/` — and those do work at import under bare `ts-node` and never return, so
 *     the run produces NO OUTPUT and reads as a broken test rather than a hung one.
 *   - **A WhatsApp customer was left in an empty thread.** A form's completion pushes nothing
 *     (`pushIntoConversation` belongs to the web screen's door, not the form's), so when a
 *     customer taps Bargain or Book inside a form, the CHAT has to answer the form's completion
 *     — with the same question the chat tap produces. The alternative was a second copy of that sentence, which is the drift
 *     `addedToCartActions`'s own comment warns about.
 *
 * ⚠ **This module imports NO service and no controller**, and must not start: that property is
 * the whole reason it exists. `bot-chrome-copy` and `bot-action-id` are pure domain, and
 * `channel-reply` is imported for its type alone.
 */

/**
 * View cart · Checkout · Browse more — the three things a customer wants after adding something.
 *
 * ⚠ **Four doors produce an "added to cart" turn** and they must offer the same three controls:
 * the purchase tap, `cart_add_item` when the customer typed their order, a won bargain, and a
 * WhatsApp form's completion. Two copies of this list is how one door quietly grows a fourth
 * button, or loses Checkout, and nothing fails.
 *
 * All three are tokens rather than typed words, per `bot-action-id.ts`'s rule: the label is
 * translated, the id is not.
 *
 * ⚠ **The Checkout token carries NO handle.** A `co` session is ten minutes and single-use, so
 * baking one into a button would produce a control that is dead before most customers tap it.
 * The server mints on the tap instead, which is the shape `open:ol` and `open:sl` already use.
 *
 * ⚠ **Exactly three, which is WhatsApp's hard cap.** A fourth is dropped by the renderer in
 * silence, so a fourth added here would disappear on one channel and not the other.
 */
export function addedToCartActions(language: string | null): BotReplyOption[] {
    return [
        { id: cartViewActionId(), label: botChrome('viewCartButton', language) },
        { id: openSurfaceActionId('co'), label: botChrome('checkoutButton', language) },
        { id: openSurfaceActionId('pl'), label: botChrome('browseMoreButton', language) },
    ];
}

/** The two rungs that write nothing and ask a question instead. */
export type PurchaseInviteVerb = 'bargain' | 'book';

/**
 * The product, then the question — for the two rungs that START A CONVERSATION rather than
 * writing to the basket.
 *
 * ⚠ **A question, never an announcement, and that is load-bearing rather than tone.** jovi-mall
 * cannot start a bargain: the agent lives in the automation layer and wakes on the customer's
 * NEXT INBOUND MESSAGE. A message that merely announced the haggle would reach the customer,
 * engage nobody, and leave the conversation dead. The same holds for a booking, which needs a
 * day and a time only the customer can give.
 *
 * ⚠ **The title is on its own line above the fixed sentence, never interpolated into it** —
 * the rule `bot-chrome-copy.ts` keeps, so no translation has to decide where a product name
 * belongs in its own word order.
 */
export function purchaseInvitePrompt(
    title: string,
    verb: PurchaseInviteVerb,
    language: string | null,
): string {
    const key = verb === 'bargain' ? 'bargainInvitePrompt' : 'bookInvitePrompt';
    return `${title}\n\n${botChrome(key, language)}`;
}

/**
 * **Add to cart** on a bargainable item (owner, 2026-10-25): the product, then "added at <price> —
 * make me an offer". The item is already in the basket; the question opens the haggle.
 */
export function addedThenBargainPrompt(title: string, priceText: string, language: string | null): string {
    return `${title}\n\n${botChromeFill('addedThenBargainPrompt', language, { price: priceText })}`;
}

/**
 * **Add to cart** on a bargainable item the customer bought recently, which the cart priced at what
 * they paid last time (REPEAT-PURCHASE-PRICE-PLAN D-3, ticket 03): the product, then "same price as
 * last time, <price> — it's in your basket". ⚠ **No question, deliberately** — unlike
 * {@link addedThenBargainPrompt} this must NOT invite an offer: the customer already has their price,
 * and a haggle opened from here would start ABOVE it.
 */
export function addedAtRepeatPricePrompt(title: string, priceText: string, language: string | null): string {
    return `${title}\n\n${botChromeFill('addedAtRepeatPrice', language, { price: priceText })}`;
}

/** The fields of a basket line {@link repeatPricedLine} reads — structurally a `CartResponse` line. */
export interface PricedBasketLine {
    variantId: string;
    price: number;
    currency: string;
    priceSource?: string;
    repeatOf?: { orderNumber: string | null; orderedAt: Date | null };
}

/**
 * The basket line for `variantId` when the cart priced it at the customer's PREVIOUS price, or null.
 *
 * ⚠ **The cart is the one that decides** (`CartService.addToCart` asks the repeat-price rule on every
 * add); a tap only reads the line it wrote back. So no door has to import the negotiation module to
 * know whether a repeat price applied — which `test:inapp-purchase` forbids the purchase path to do.
 */
export function repeatPricedLine<T extends PricedBasketLine>(lines: readonly T[], variantId: string): T | null {
    return lines.find((line) => line.variantId === variantId && line.priceSource === 'repeat') ?? null;
}

/**
 * The product line above an invite question — the title, and the VARIANT when there is a choice.
 *
 * ⚠ **The variant is named because the price button under the question is that variant's price.**
 * A card shows a product's price RANGE ("6 500 – 7 500 XAF"), and a Buy now tap haggles over the
 * default variant — so without its name the customer was offered a price for a colour nobody had
 * told them about (owner's handset, 2026-10-17). A one-variant product is just its title.
 */
export function purchaseInviteTitle(productTitle: string, variantName: string | null): string {
    return variantName ? `${productTitle} — ${variantName}` : productTitle;
}

/**
 * **Choose a time** — the one button under the Book question, opening the day-and-time picker.
 *
 * ⚠ **The question stays, and this is a second way to answer it, not a replacement.** A customer
 * with no screen (or who would rather type "Tuesday at 3") still answers in words; the button is
 * for everybody else. It carries the PRODUCT id and no screen handle: the `bk` session is minted
 * on the tap, by the server, for whoever tapped (`open:bk` in `bot-booking.controller.ts`).
 *
 * ⚠ **`bargain` gets a different one since 2026-10-17** — the listed price as a button
 * (`list-price-option.ts`). Its next step is still an offer only the customer can make; the button
 * is for the customer who would rather not haggle at all.
 */
export function bookInviteActions(productId: string, language: string | null): BotReplyOption[] {
    return [{ id: openSurfaceActionId('bk', productId), label: botChrome('bookChooseTimeButton', language) }];
}

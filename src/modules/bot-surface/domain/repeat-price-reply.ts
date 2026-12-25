import { botChrome, botChromeFill } from './bot-chrome-copy';
import { addToCartActionId, openSurfaceActionId } from './bot-action-id';
import type { BotReplyIntent } from './channel-reply';
import { formatBotPrice } from './product-card';
import { purchaseInviteTitle } from './purchase-chat-copy';
import type { BotRepeatPriceDto } from '../dto/bot-projections';

/**
 * The message `catalog_repeat_price` DRAWS — the question "shall I add it?", with two buttons
 * (REPEAT-PURCHASE-PRICE-PLAN O-13, owner decision 2026-12-25).
 *
 * ── Why the read draws at all ───────────────────────────────────────────────
 * The main agent cannot draw a button: only a successful tool's `reply` reaches the customer as
 * controls (the bot relays, never renders). The owner wants the bot to ASK before adding (O-3), and
 * a question whose answer is a typed "yes" is a question the next turn has to understand. So the
 * read answers its data AND the channel-ready question, and the yes is a tap.
 *
 * ── The two buttons, both EXISTING tokens ──────────────────────────────────
 *   [Yes, add it]  `add:<productId>:<variantId>` — the product card's own Add-to-cart tap. The cart
 *                  applies the repeat price on that add (D-3), so the button cannot promise a
 *                  price the add then refuses: both ask `repeatPriceService.repeatPriceFor`.
 *   [No thanks]    `open:pl` — the "keep shopping" tap `addedToCartActions` already draws. A
 *                  decline that leads somewhere, rather than a dead end; no new token format.
 *
 * ── What each verdict says ──────────────────────────────────────────────────
 *   repeat           the previous price, and the question
 *   listed_is_lower  it is cheaper now, the listed price, and the question
 *   price_went_up    it has gone up, today's price, the question, and that an offer is welcome —
 *                    a Yes adds at the listed price and opens the haggle, exactly as the card does
 *   lapsed           the earlier purchase was a while ago, today's price, and the question
 *   none             NOTHING is drawn (null): there is no earlier purchase to talk about, and the
 *                    model answers in its own words from the JSON
 *
 * ⛔ **Never a floor.** The only amounts placed are `unitPrice` (repeat) and `listedPrice` (every
 * other kind) — both from the projection, which carries no minimum. Never says how: no lock, no
 * "already used", no minimum (plan D-9).
 *
 * ⚠ Pure: no service, no controller — `test:bot-surface` imports and calls it.
 */
export function repeatPriceReply(
    dto: BotRepeatPriceDto,
    product: { title: string; variantName: string | null },
    language: string | null,
): BotReplyIntent | null {
    const sentence = repeatPriceSentence(dto, language);
    if (sentence === null) return null;
    return {
        kind: 'text',
        text: `${purchaseInviteTitle(product.title, product.variantName)}\n\n${sentence}`,
        actions: [
            { id: addToCartActionId(dto.productId, dto.variantId), label: botChrome('repeatPriceYesButton', language) },
            { id: openSurfaceActionId('pl'), label: botChrome('repeatPriceNoButton', language) },
        ],
    };
}

function repeatPriceSentence(dto: BotRepeatPriceDto, language: string | null): string | null {
    const listed = formatBotPrice(dto.listedPrice, dto.currency);
    switch (dto.kind) {
        case 'repeat':
            return dto.unitPrice === null
                ? null
                : botChromeFill('repeatPriceSame', language, { price: formatBotPrice(dto.unitPrice, dto.currency) });
        case 'listed_is_lower':
            return botChromeFill('repeatPriceCheaperNow', language, { price: listed });
        case 'price_went_up':
            return botChromeFill('repeatPriceWentUp', language, { price: listed });
        case 'lapsed':
            return botChromeFill('repeatPriceLapsed', language, { price: listed });
        case 'none':
        default:
            return null;
    }
}

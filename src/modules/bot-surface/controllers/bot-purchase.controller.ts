import { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendSuccess } from '../../../core/responses';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { CartService } from '../../cart/services/cart.service';
import { MessagingChannel } from '../../channel-connections';
import { PublicProductDetailDto } from '../../catalog/dto/public-product.dto';
import { publicCatalogService } from '../../catalog/services/public-catalog.service';
import { TelegramBotService } from '../../telegram/services/telegram-bot.service';
import { messagingPhoneToE164 } from '../../messaging-login/services/identity-resolver.service';
import { botCallerOf, botResponseLanguageOf } from '../middlewares/bot-identity.middleware';
import { setBotReply } from '../middlewares/bot-reply.middleware';
import { botChrome } from '../domain/bot-chrome-copy';
import { botStorefrontLink } from '../domain/bot-list-window';
import { BotReplyIntent, BotReplyOption } from '../domain/channel-reply';
// ⚠ `cartViewActionId` / `openSurfaceActionId` are deliberately NOT imported here any more:
// the three post-add buttons are built in `domain/purchase-chat-copy.ts` alone, and
// `test:inapp-purchase` fails if this file starts building them again.
import {
    BotActionHandlers,
    ParsedBotAction,
    unknownBotAction,
} from '../domain/bot-action-dispatch';
import { inAppBaseUrl, inAppScreenUrl } from '../domain/inapp-url';
import { PurchaseVerb, resolvePurchaseAffordance } from '../domain/purchase-affordance';
import {
    addedAtRepeatPricePrompt,
    addedThenBargainPrompt,
    addedToCartActions,
    bookInviteActions,
    purchaseInvitePrompt,
    purchaseInviteTitle,
    repeatPricedLine,
} from '../domain/purchase-chat-copy';
import { formatBotPrice } from '../domain/product-card';
import { ListedPrice, listPriceActions } from '../domain/list-price-option';
import { pushCardIntoConversation } from '../services/conversation-push';
import { serviceLocationKind } from '../miniapp/surfaces/booking.core';
import { startBookingAddressStep, startBookingAddressStepFor } from './bot-booking-address.controller';
import { conversationUrl } from '../domain/conversation-url';
import { inAppSurfaceStore } from '../services/inapp-surface.store';
import { pendingBargainStore } from '../services/pending-bargain.store';
import { productDisplayService } from '../services/product-display.service';
import { productDisplayStore } from '../services/product-display.store';

const cartService = new CartService();
const telegramBotService = new TelegramBotService();

/**
 * WHAT HAPPENS WHEN A CUSTOMER PRESSES A PURCHASE BUTTON.
 *
 * ── TWO DOORS, ONE DECISION ─────────────────────────────────────────────────
 * A customer reaches the four rungs — Bargain · Add to cart · Buy now · Book — from two
 * completely different places, and both land here:
 *
 *   `POST /catalog/action`        a tap in the chat, carrying a `<verb>:<argument>` token
 *   `POST /s/pd/:handle/act`      a press on the in-app detail screen, carrying a variant
 *
 * They authenticate differently (the first by the bot surface's two credentials, the second by
 * an opaque screen handle), they answer differently (a channel-ready `reply` versus a JSON
 * outcome the page acts on), and in between they run **the same function**. That is the whole
 * arrangement: `resolvePurchaseAffordance` decides which rung a product is on, one place
 * executes it, and a customer gets the same behaviour whichever control they pressed.
 *
 * ── ⚠ THE SERVER RE-RESOLVES THE RUNG. THE VERB IS NEVER TRUSTED ────────────
 * **`executePurchase` ignores the verb it was handed and derives the rung itself**, from the
 * product and the variant. Both callers are things a customer can edit — a callback payload is
 * whatever the client sent back, and a web page is a document with a console in it — so a
 * request that could NAME its own rung could ask to "buy now" something negotiable, or add a
 * service the cart refuses with `CART_SERVICE_PRODUCT_NOT_ALLOWED`. That refusal is not
 * hypothetical: it is the defect `purchase-affordance.ts` was written after.
 *
 * The token's verb survives for exactly two purposes — deciding whether to expect one id or
 * two, and refusing a token this service never minted. It decides nothing about what happens.
 *
 * ⚠ **So a product that MOVED between the drawing and the tap behaves correctly rather than
 * consistently.** A card drawn last month says "Add to cart"; if the vendor has since opened a
 * bargaining window, the tap opens a haggle instead. The customer gets something other than the
 * word they pressed, and that is the right outcome — the alternative is honouring a stale label
 * by selling at a price that is no longer on offer. A `book:` token carries no variant, so when
 * a product has moved the other way (service → physical) the default variant is used;
 * `defaultVariantId` is exactly the id a chat card would have carried for it.
 */
export class BotPurchaseController {
    /**
     * `POST /api/bot/miniapp/s/pd/:handle/act` — the in-app detail screen's purchase button.
     *
     * ── THE OTHER HALF OF THE B/C SEAM ──────────────────────────────────────
     * `GET /s/pd/:handle/data` renders the button from `resolvePurchaseAffordance()` verbatim;
     * this executes it, re-resolving from the session's product and the posted variant. The two
     * are not coupled at runtime — they simply agree, because one function answers for both.
     * The response shape is written out as a contract in the opening comment of `public/pd.html`;
     * **if this file and that comment ever disagree, the page is right** — it is what a customer
     * actually sees.
     *
     * ⚠ **The handle is the only credential, and it names the product.** The page sends a
     * variant id and the session supplies the product, so a page cannot buy something the
     * session was not opened for. It is `read`, not `consume`: a customer may press the button,
     * be refused by the cart, change variant and press again. Only the checkout handle — which
     * places an order — is single-use.
     *
     * ⚠ **There is no `req.bot` here.** This mount carries neither `INTERNAL_SERVICE_TOKEN` nor
     * `BOT_WEBHOOK_SECRET` (a browser can hold neither), so there is no bot caller and no
     * `reply`. The identity comes from the session and the page renders its own words.
     */
    static screenAct = asyncHandler(async (req: Request, res: Response) => {
        const { handle } = ScreenHandleSchema.parse(req.params);
        const { variantId } = ScreenActSchema.parse(req.body ?? {});

        const session = await inAppSurfaceStore.read('pd', handle);
        if (!session) {
            /**
             * ⚠ **404, because that is what the page can act on.** `pd.html` maps 404 and 410
             * onto its own "ask me again in the chat" copy, in the customer's language, and
             * anything else onto a generic failure. One refusal bucket for unknown, lapsed,
             * wrong-owner and wrong-kind alike — they share a remedy, and distinguishing them
             * would confirm that a handle the caller does not own is real.
             *
             * ⚠ The code is shared with a lapsed product LIST rather than given a name of its
             * own. The two are one shape of failure (a held handle has gone), and the listing
             * screen already answers with it; a fourth expiry code would have cost an edit to
             * `core/error-codes.ts`, which another session is editing in this same tree.
             */
            throw createAppError(
                ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED,
                404,
                'That screen is no longer available',
            );
        }

        const result = await executePurchase({
            userId: session.owner,
            customerId: session.customerId,
            channel: session.channel,
            externalId: session.externalId,
            language: session.language,
            productId: session.productId,
            variantId,
        });

        /**
         * ⚠ **Two of the four rungs cannot finish inside a screen, and the way out is a push.**
         * A Mini App cannot write to the chat — `Telegram.WebApp.sendData()` works only for an
         * app launched from a REPLY keyboard and this one is launched from an inline `web_app`
         * button — and a WhatsApp screen is a page in WhatsApp's browser, which cannot either.
         * So `bargain` and `book` are posted into the conversation by this service, which holds
         * both channels' credentials, and the page goes back to the chat onto the message.
         */
        /**
         * ⭐ Book with a picker to open: the page goes STRAIGHT there, in the same screen
         * (owner, 2026-09-27), so nothing is pushed into the chat — a question arriving in the
         * thread while the customer is choosing a time would be a second, stale conversation.
         */
        const straightToPicker = result.verb === 'book' && result.url !== null;
        /**
         * ⭐ A service that comes to the customer: the address step opens in the chat, pushed —
         * this screen cannot ask it (2026-10-27).
         */
        if (result.needsAddress) {
            const card = await startBookingAddressStepFor(
                { userId: session.owner, channel: session.channel },
                result.productId,
                session.language,
            );
            await pushCardIntoConversation({ channel: session.channel, externalId: session.externalId }, card);
        } else if (result.outcome === 'chat' && !straightToPicker) {
            /**
             * ⚠ **Recorded BEFORE the push**, so a customer quick enough to answer the pushed
             * question cannot reach `/identity/sync` ahead of the record. The question is what
             * they answer; the record is what routes that answer to the bargainer rather than
             * to an assistant with no product in view. See `pending-bargain.store.ts`.
             */
            if (result.verb === 'bargain' && result.variantId) {
                await pendingBargainStore.record(
                    { owner: session.owner, channel: session.channel, externalId: session.externalId },
                    { productId: result.productId, variantId: result.variantId },
                );
            }
            /**
             * ⭐ **The Buy-at-price button rides the pushed question too** (2026-10-17), so a
             * Bargain pressed on this screen lands on the same message a chat tap draws. A card
             * the platform refuses falls back to the plain question rather than to nothing.
             */
            const actions = result.listedPrice ? listPriceActions(result.listedPrice, session.language) : [];
            const pushedCard = actions.length > 0
                && await pushCardIntoConversation(
                    { channel: session.channel, externalId: session.externalId },
                    { text: result.message, actions },
                );
            if (!pushedCard) {
                await pushIntoConversation(session.channel, session.externalId, result.message);
            }
        }

        sendSuccess(res, {
            outcome: result.outcome,
            message: result.message,
            ...(result.outcome === 'checkout' || straightToPicker ? { url: result.url } : {}),
            /**
             * Where "Back to chat" goes, for a screen that cannot close itself (WhatsApp). A
             * Telegram page closes instead and ignores it; null draws no button.
             */
            chatUrl: conversationUrl(session.channel),
        });
    });
}

/** The page sends a variant and nothing else — see the class header on why never a verb. */
const ScreenHandleSchema = z.object({ handle: z.string().trim().min(3).max(64) });
const ScreenActSchema = z
    .object({ variantId: z.string().trim().regex(/^[0-9a-fA-F]{24}$/, 'variantId must be an id') })
    .strict();

// ─────────────────────────────────────────────────────────────────────────────
//  The verbs this stream owns, as handlers for the tap-code dispatcher
//
//  ⚠ **This file no longer opens the tap door; it answers the verbs routed to it.** The door —
//  parsing the token once and refusing an unknown verb in one place — is
//  `bot-action.controller.ts`. Every handler below receives the token already parsed and must
//  never re-read `req.body.token`, or it could disagree with the dispatcher about what was
//  pressed. See `domain/bot-action-dispatch.ts` for the contract.
// ─────────────────────────────────────────────────────────────────────────────

type PurchaseTapVerb = 'add' | 'buy' | 'bargain' | 'book';

const isPurchaseTapVerb = (verb: string): verb is PurchaseTapVerb =>
    verb === 'add' || verb === 'buy' || verb === 'bargain' || verb === 'book';

/**
 * `add:` · `buy:` · `bargain:` · `book:` — the four rungs.
 *
 * Every one of them carries ids and nothing else, and the rung is re-derived inside
 * `executePurchase` — see the class header. The verb decides only how many ids to read.
 */
async function handlePurchaseTap(req: Request, res: Response, action: ParsedBotAction): Promise<void> {
    /**
     * ⚠ Defensive, and it is what lets the type narrow. The registry only routes these four
     * verbs here, so this is unreachable — unless somebody registers this handler under a fifth,
     * in which case a refusal is the right answer and a crash is not.
     */
    if (!isPurchaseTapVerb(action.verb)) throw unknownBotAction();

    const caller = botCallerOf(req);
    const language = botResponseLanguageOf(req);
    const envelope = req.bot!.envelope;
    const ids = splitPurchaseToken(action.verb, action.argument);

    const result = await executePurchase({
        userId: caller.userId,
        customerId: caller.customerId,
        channel: envelope.channel,
        externalId: envelope.externalId,
        language,
        productId: ids.productId,
        variantId: ids.variantId,
        pressed: action.verb,
    });

    if (result.needsAddress) {
        await startBookingAddressStep(req, result.productId);
    } else {
        setBotReply(req, replyForPurchase(result, language));
    }

    sendSuccess(res, {
        outcome: result.outcome,
        /**
         * ⚠ **The rung the SERVER chose, not the one the button said**, so a model narrating this
         * turn describes what actually happened. A card drawn before a bargaining window opened
         * says `add` and this says `bargain`.
         */
        verb: result.verb,
        productId: result.productId,
        variantId: result.variantId,
        /**
         * ⭐ The automation layer files a Bargain tap in its list of the customer's OPEN haggles
         * (2026-10-25: several at once), and names them back to the bargaining agent so it can tell
         * which item a later message is about. Public catalogue text, nothing priced.
         */
        ...(result.verb === 'bargain' ? { productTitle: result.productTitle } : {}),
        // Add to cart on a bargainable item: it IS in the basket, and the haggle is open too.
        ...(result.addedToCart ? { addedToCart: true } : {}),
        /**
         * ⭐ Same price as last time (REPEAT-PURCHASE-PRICE-PLAN D-3): the line was priced at what the
         * customer paid on `repeatOf.orderNumber`. The reply already says so; this is for the model.
         */
        ...(result.priceSource ? { priceSource: result.priceSource, repeatOf: result.repeatOf ?? null } : {}),
        ...(result.outcome === 'checkout' ? { url: result.url } : {}),
    });
}

/**
 * `next:<setId>` — the next five cards IN THE CHAT.
 *
 * ⚠ **Not the same button as `more:`**, though the two ride on one message and share a set id.
 * This one keeps the customer in the conversation; that one hands them a screen.
 */
async function handleNextTap(req: Request, res: Response, action: ParsedBotAction): Promise<void> {
    await respondWithNextCards(req, res, botCallerOf(req).userId, action.argument);
}

/**
 * `more:<setId>` — open the held list as an in-app GRID.
 *
 * ⚠ **It falls back to the next page of chat cards when this deployment has no screen, and that
 * fallback is the path that actually runs today.** `BOT_MINIAPP_BASE_URL` is unset in
 * production, and `more:` buttons are already sitting in live chat histories where they mean
 * "five more cards". Degrading those to a storefront link would take a working control in
 * production and make it worse in order to serve a screen that is dark.
 */
async function handleMoreTap(req: Request, res: Response, action: ParsedBotAction): Promise<void> {
    const owner = botCallerOf(req).userId;
    if (await openHeldListing(req, owner, action.argument)) {
        sendSuccess(res, { opened: 'listing' });
        return;
    }
    await respondWithNextCards(req, res, owner, action.argument);
}

/**
 * `cart:view` — the basket.
 *
 * ⚠ **Answered as DATA with no `reply`, deliberately.** § 14.3's rule stands for a cart: one
 * basket is something the model narrates, in the conversation it is already having. Rendering it
 * here would make this file a second renderer of baskets with its own opinion about how to word
 * a total.
 */
async function handleCartTap(req: Request, res: Response, action: ParsedBotAction): Promise<void> {
    /** `cart:view` is the only argument minted. Anything else is not ours to guess at. */
    if (action.argument !== 'view') throw unknownBotAction();

    const cart = await cartService.getCart(botCallerOf(req).customerId);
    setBotReply(req, null);
    sendSuccess(res, cart);
}

/**
 * `open:co` — the Checkout button on an added-to-cart message.
 *
 * ⚠ **Registered under the PAIR `open:co`, not under `open`.** `open` is shared by every stream
 * that draws a screen, so the dispatcher routes it by surface; this stream owns exactly the two
 * surfaces it renders a button for. The token carries no reference — a `co` session is ten minutes
 * and single-use, so the server mints on the tap — which is why the argument must be empty.
 */
async function handleOpenCheckoutTap(req: Request, res: Response, action: ParsedBotAction): Promise<void> {
    if (action.argument !== '') throw unknownBotAction();

    await openCheckout(req, botCallerOf(req), req.bot!.envelope, botResponseLanguageOf(req));
    sendSuccess(res, { opened: 'checkout' });
}

/** `open:pl` — Browse more, on an added-to-cart message. The whole shelf; no reference. */
async function handleOpenListingTap(req: Request, res: Response, action: ParsedBotAction): Promise<void> {
    if (action.argument !== '') throw unknownBotAction();

    await openBrowseListing(req, botCallerOf(req), req.bot!.envelope, botResponseLanguageOf(req));
    sendSuccess(res, { opened: 'listing' });
}

/**
 * The verbs this stream answers, for the dispatcher's registry.
 *
 * ⚠ **Exported as a map rather than registered from here**, so the dispatcher's registry is the
 * one place a reader can see every routed verb. A stream that registered itself would be a
 * stream opening the dispatcher, which is exactly what the split exists to stop.
 */
export const PURCHASE_ACTION_HANDLERS: BotActionHandlers = Object.freeze({
    add: handlePurchaseTap,
    buy: handlePurchaseTap,
    bargain: handlePurchaseTap,
    book: handlePurchaseTap,
    next: handleNextTap,
    more: handleMoreTap,
    cart: handleCartTap,
    'open:co': handleOpenCheckoutTap,
    'open:pl': handleOpenListingTap,
});

/**
 * Everything a minted screen session needs to name its owner and its conversation.
 *
 * Separated from `PurchaseContext` below because minting a checkout has nothing to do with a
 * product: `open:co` is a customer asking to pay for what is already in their basket. Passing
 * the fuller shape would have meant inventing a product id at that call site, and an invented
 * value that is never read is the kind of thing somebody later starts reading.
 */
export interface SessionOwner {
    userId: string;
    customerId: string;
    channel: MessagingChannel;
    /** The conversation. A screen's push can be addressed nowhere else. */
    externalId: string;
    language: string | null;
}

/** Who is buying, and what. Both doors supply it; only its source differs. */
export interface PurchaseContext extends SessionOwner {
    productId: string;
    /** Null when the token carried none — a `book:` tap. */
    variantId: string | null;
    /**
     * The button the customer actually PRESSED, when the door knows it (the chat tap only).
     *
     * ⚠ It never chooses the rung — the ladder below still does, from live data. It changes one
     * thing: **Add to cart** on a bargainable variant writes the cart at the listed price and THEN
     * asks for an offer, instead of only asking (owner, 2026-10-25). Absent on the screen and the
     * WhatsApp form, which keep their behaviour.
     */
    pressed?: 'add' | 'buy' | 'bargain' | 'book';
}

/**
 * What one press resolved to. `url` is a screen address: the checkout for a `checkout`, the
 * day-and-time picker for a `book` (since 2026-09-27) — null wherever there is no screen.
 */
export interface PurchaseResult {
    /** The rung the SERVER chose. Never the one the caller named. */
    verb: PurchaseVerb;
    outcome: 'cart' | 'checkout' | 'chat';
    /** Always present, always translated. The page shows it; the chat sends it. */
    message: string;
    url: string | null;
    productId: string;
    variantId: string | null;
    productTitle: string;
    /**
     * The variant's LISTED price, on a `bargain` result only — what the Buy-at-price button under
     * the question shows and sells at (`list-price-option.ts`). Null on every other rung.
     * Optional in the TYPE only, so hand-built results in other streams' suites still compile;
     * `executePurchase` always sets it.
     */
    listedPrice?: ListedPrice | null;
    /**
     * True when a `bargain` result ALSO wrote the cart — Add to cart pressed on a bargainable item
     * (2026-10-25). The reply then offers the basket buttons instead of Buy-at-price, which would
     * add the same item a second time.
     */
    addedToCart?: boolean;
    /**
     * True on a `book` result for a service the provider travels to (2026-10-27): no picker was
     * minted, because the chat asks WHERE first (`bot-booking-address.controller.ts`). Each door
     * opens that step instead of drawing the Book question.
     */
    needsAddress?: boolean;
    /**
     * `'repeat'` when the basket line this press wrote is priced at what the customer paid last time
     * (REPEAT-PURCHASE-PRICE-PLAN D-3) — set on the Add-to-cart press of a bargainable item, which
     * then answers `add` / `cart` instead of opening a haggle. Absent otherwise.
     */
    priceSource?: 'repeat';
    /** On a `repeat` result: the earlier order the price came from, as the cart reports it. */
    repeatOf?: { orderNumber: string | null; orderedAt: Date | null } | null;
}

/**
 * Re-resolve the rung, then do it. **The one place the four rungs are executed.**
 *
 * Deliberately free of presentation: it decides and writes, and never touches a `reply`, a page
 * body or a messaging API. Its callers differ entirely in how they answer, and folding any one's
 * rendering in here is how a chat turn and a screen turn start to disagree about what a button
 * did.
 *
 * ── ⚠ EXPORTED, FOR THREE DOORS — AND WHAT EACH CALLER OWNS ────────────────
 * The chat tap, the Telegram detail screen, and the WhatsApp product-detail form all run THIS.
 * "One read, one set of rules, several renderings" — never a copy of the rules. So:
 *
 *   - **`productId` comes from a SESSION or a TOKEN the service minted, never from a form or page
 *     payload.** The handle names the product; a caller naming only the variant is what stops a
 *     form buying something it was not opened for.
 *   - **Refusals are THROWN, not returned** — an `AppError` for out of stock, the cart's own
 *     rules, a product taken off sale. A caller off the bot surface renders the customer sentence
 *     itself, from `bot-error-copy.ts` by code, so a refusal reads the same in every door.
 *   - **This function NEVER pushes a message.** The push for `bargain` / `book` belongs to the
 *     screen door (`screenAct`), because only a screen cannot write to the chat itself.
 *   - ⚠ **Idempotency is the CALLER's, and deliberately not a parameter here.** The three doors
 *     retry differently: the chat route already demands an `Idempotency-Key`; the Telegram screen
 *     repeats only on a human double tap; the WhatsApp form's platform retries on its own
 *     schedule. A key here would make all three fabricate one and dedupe the chat path twice. A
 *     caller with an automatic retrier claims before calling (`BotIdempotencyStore`: atomic claim,
 *     success replayed, failure released) — which is as strong as a key inside this function,
 *     since that would take the same Redis claim, just in this file. ⚠ Without that claim, a
 *     retried `add` doubles a basket line, because the cart ADDS rather than sets.
 *   - `url` on a `checkout` result is an in-app SCREEN address and means nothing to a caller that
 *     is not one; such a caller shows `message` and ignores it.
 */
export async function executePurchase(ctx: PurchaseContext): Promise<PurchaseResult> {
    const { customerId, productId, language } = ctx;

    /**
     * ⚠ **Read live, never from a session or a token.** The catalogue read is also the
     * publishability gate: `getProductById` refuses a draft, suspended, deleted or
     * unpublished-vendor product exactly as the storefront does, so a button on a card from
     * last month cannot sell something that has since been taken off sale.
     */
    const product: PublicProductDetailDto = await publicCatalogService.getProductById(productId);

    /**
     * ⚠ **The default variant is the fallback, and it is not a guess.** A `book:` token carries
     * no variant because a booking names a product and a slot; if that product is no longer a
     * service, the rung below needs a cart line, and `defaultVariantId` is precisely the id a
     * chat card would have carried for it.
     */
    const variant =
        (ctx.variantId ? product.variants.find((v) => v.id === ctx.variantId) : undefined)
        ?? product.variants.find((v) => v.id === product.defaultVariantId)
        ?? null;

    const affordance = resolvePurchaseAffordance({
        type: product.type,
        /**
         * ⚠ **Per VARIANT.** A product may sell one variant at a fixed price and another with a
         * window open, so the product cannot answer for the picker — which is the whole reason
         * `PublicVariantDto.negotiable` exists beside the list row's.
         */
        negotiable: variant?.negotiable ?? false,
        inStock: variant?.inStock ?? false,
        variantId: variant?.id ?? null,
    });

    /**
     * ⭐ **Buy now on a bargainable item goes straight to checkout at the LISTED price** (owner,
     * 2026-10-25). The ladder says `bargain`; a customer who pressed Buy now has said they do not
     * want to haggle, so the press runs the ordinary `buy` rung — the same cart write, no lock, the
     * same checkout. Chat tap only (`pressed`); the screen and the WhatsApp form are unchanged.
     * Answered as `buy`, so the automation layer opens no haggle.
     */
    const rung: PurchaseVerb = affordance.verb === 'bargain' && ctx.pressed === 'buy' ? 'buy' : affordance.verb;

    const base = {
        verb: rung,
        productId,
        variantId: variant?.id ?? null,
        productTitle: product.title,
        listedPrice: null,
    };

    /**
     * ⚠ **A disabled affordance is refused HERE rather than rendered.** The chat drops a
     * disabled button and the screen greys it, but neither is a guarantee: a variant can sell
     * out between the drawing and the press, and a card lives in a chat history indefinitely.
     * Letting it through would reach the cart and come back as an error the customer reads as
     * the shop being broken.
     */
    if (!affordance.enabled) {
        throw createAppError(
            ERROR_CODES.CATALOG_VARIANT_INSUFFICIENT_STOCK,
            422,
            'That item cannot be bought right now',
        );
    }

    switch (rung) {
        /**
         * ⚠ **`bargain` and `book` WRITE NOTHING**, and that is why they are separate rungs
         * rather than variations on a cart write. A haggle has no agreed price yet and a booking
         * has no slot yet; both are conversations, and the platform's job here is to start one.
         *
         * ⚠ **The message must INVITE A REPLY, and this is the part that is easy to get
         * wrong.** jovi-mall cannot start a bargain. The entire negotiation surface
         * (`/api/internal/negotiation/*`) is the n8n sub-agent calling IN; there is no outbound
         * path to it and nothing here drives a turn. The agent wakes on an INBOUND customer
         * message and on nothing else — so a message that merely announced the haggle would
         * reach the customer, engage nobody, and leave the conversation dead. A question is what
         * produces the reply that actually starts it.
         */
        case 'bargain':
            /**
             * ⭐ **Add to cart on a bargainable item: into the basket FIRST, then the haggle**
             * (owner, 2026-10-25 — a customer who pressed Add to cart was asked for an offer and the
             * item never reached the basket). The same cart write as the `add` rung, at the listed
             * price, no lock. Still answered as `bargain` / `chat`, which is what makes the
             * automation layer open the haggle on the customer's next message. If a price is then
             * agreed, the locked add REPLACES this line's price and quantity
             * (`CartService.addToCart`, "A LOCKED add SETS the line") — never a second line.
             */
            if (ctx.pressed === 'add') {
                const added = await cartService.addToCart(customerId, productId, variant!.id, 1);
                /**
                 * ⭐ **A returning customer: same price as last time, and NO haggle**
                 * (REPEAT-PURCHASE-PRICE-PLAN D-3 / O-1, ticket 03). The cart has already priced the
                 * line at what they last paid; opening a bargain now would start from the listed
                 * price, ABOVE that, which is the 2026-12-24 defect. So it is answered as a plain
                 * `add` / `cart` — the automation layer opens no haggle on that — with the "same price
                 * as last time" line and the basket's three buttons.
                 */
                const repeatLine = repeatPricedLine(added.items, variant!.id);
                if (repeatLine) {
                    return {
                        ...base,
                        verb: 'add',
                        outcome: 'cart',
                        message: addedAtRepeatPricePrompt(
                            purchaseInviteTitle(product.title, product.variants.length > 1 ? variant!.name : null),
                            formatBotPrice(repeatLine.price, repeatLine.currency),
                            language,
                        ),
                        url: null,
                        priceSource: 'repeat',
                        repeatOf: repeatLine.repeatOf ?? null,
                    };
                }
                return {
                    ...base,
                    outcome: 'chat',
                    message: addedThenBargainPrompt(
                        purchaseInviteTitle(product.title, product.variants.length > 1 ? variant!.name : null),
                        formatBotPrice(variant!.price, variant!.currency),
                        language,
                    ),
                    url: null,
                    addedToCart: true,
                };
            }
            return {
                ...base,
                outcome: 'chat',
                /**
                 * ⚠ **The variant is NAMED when there is a choice** — the button under the question
                 * carries THIS variant's price, and a card only ever showed the product's range.
                 */
                message: purchaseInvitePrompt(
                    purchaseInviteTitle(product.title, product.variants.length > 1 ? variant!.name : null),
                    'bargain',
                    language,
                ),
                url: null,
                // `bargain` is only ever resolved with a variant — `resolvePurchaseAffordance` needs one.
                listedPrice: {
                    productId,
                    variantId: variant!.id,
                    amount: variant!.price,
                    currency: variant!.currency,
                },
            };

        /**
         * ⭐ **Book goes straight to the picker** (owner, 2026-09-27): `url` is a freshly minted
         * `bk` screen for this customer and this product, so every door that runs this — the chat
         * tap, the product screen — can open it in ONE step. The question stays as `message`,
         * for the customer who would rather type a day and a time, and for a deployment with no
         * screen (`url` null), where the chat offers the `open:bk` button instead.
         */
        case 'book': {
            // A service that comes to the customer asks where before any picker (owner, A-4).
            const needsAddress = (await serviceLocationKind(productId)) === 'customer_address';
            return {
                ...base,
                outcome: 'chat',
                message: purchaseInvitePrompt(product.title, 'book', language),
                url: needsAddress ? null : await mintPickerUrl(ctx, productId),
                needsAddress,
            };
        }

        /**
         * `add` and `buy` are one cart write and two different next steps.
         *
         * ⚠ **"Buy now" is NOT a one-tap purchase on this platform, and pretending otherwise
         * would be the worst outcome available.** Checkout needs a delivery address and a
         * payment method, and a bot-registered customer routinely has neither — GAP-002 creates
         * the account on their first message and the address step is skippable. A button that
         * placed an order would have to invent one of those or fail at the moment of payment.
         *
         * ⚠ **The SAME `CartService.addToCart` the storefront and `cart_add_item` call.** Every
         * stock rule, price rule, digital cap and mixed-cart rule stays where the storefront
         * already exercises it. No `negotiationLockRef`: a bargained price is bound to a
         * conversation the model is having, and a button is not that conversation.
         */
        case 'add':
        case 'buy': {
            /**
             * ⚠ **The returned cart is KEPT, and it used to be discarded.** It is what lets the
             * checkout session below be stamped with the basket it was opened for, without a
             * second read — this path has just written to that cart, so it holds the freshest
             * answer anybody can get.
             */
            const cart = await cartService.addToCart(customerId, productId, variant!.id, 1);

            if (rung === 'add') {
                return {
                    ...base,
                    outcome: 'cart',
                    message: botChrome('addedToCart', language),
                    url: null,
                };
            }

            /**
             * A digital line is capped at quantity 1 and at one item per cart, so the basket can
             * only ever hold the one thing — a step, not a basket. Hence straight to checkout,
             * where there is a checkout screen to go to.
             *
             * ⚠ **`inAppScreenUrl` answers null whenever this deployment has no HTTPS in-app
             * origin, which is TRUE IN PRODUCTION TODAY**, so this degradation is the path that
             * runs rather than a rare fallback. It degrades to the cart outcome with checkout
             * NAMED — a turn the model can complete through `checkout_create_orders` — and never
             * to a button with an empty target, which is the one control that costs an order.
             */
            const url = await mintCheckoutUrl(ctx, cart.cartId ?? null);
            return {
                ...base,
                outcome: url ? 'checkout' : 'cart',
                message: botChrome('addedToCartCheckout', language),
                url,
            };
        }
    }
}

/**
 * Split a purchase token's argument into the ids it carries.
 *
 * ⚠ **Refused as a TOKEN rather than as a schema failure**, which is why this is not a Zod
 * object: a malformed token is not something the customer typed, and a validation error naming
 * fields they never sent is a sentence nobody can act on.
 */
function splitPurchaseToken(
    verb: 'add' | 'buy' | 'bargain' | 'book',
    argument: string,
): { productId: string; variantId: string | null } {
    const isId = (value: string | undefined): boolean => /^[0-9a-fA-F]{24}$/.test(value ?? '');
    const [productId, variantId] = argument.split(':');

    /** `book:<productId>` carries one id — a booking names a product and a slot, never a variant. */
    if (verb === 'book') {
        if (!isId(productId)) {
            throw unknownBotAction();
        }
        return { productId: productId!, variantId: null };
    }

    if (!isId(productId) || !isId(variantId)) {
        throw unknownBotAction();
    }
    return { productId: productId!, variantId: variantId! };
}

/**
 * The chat reply for one purchase.
 *
 * ⚠ **This sets the INTENT and takes no view on how many buttons a channel allows.**
 * `channel-reply.ts` composes every channel-ready body in one place, where `WA_MAX_BUTTONS` is
 * 3 and a fourth action is dropped before it ever reaches Meta. A second opinion about
 * WhatsApp's caps here is how two renderers start disagreeing about what a customer saw.
 */
function replyForPurchase(result: PurchaseResult, language: string | null): BotReplyIntent {
    /**
     * ⭐ **`bargain` carries ONE, since 2026-10-17: the listed price** (`Buy at 7 000 XAF`). This used
     * to say a button beside the offer question "is an invitation to answer it with a tap that means
     * nothing here" — the owner's handset showed the opposite: a customer told to make an offer had
     * no way to simply pay the price they had been shown. The question stays for the haggler.
     *
     * ⭐ **`book` carries ONE, since bookings phase 6: Choose a time** (`open:bk:<productId>`).
     * This comment used to say `book` needed none because the answer is "a day and a time" — true
     * of a customer typing it, and the reason the finished picker screen had no way in. The
     * question is kept for the customer who would rather type; the button opens the picker.
     */
    if (result.outcome === 'chat') {
        /** Already in the basket: the basket's own three buttons, never Buy-at-price (a second add). */
        if (result.addedToCart) {
            return { kind: 'text', text: result.message, actions: addedToCartActions(language) };
        }
        if (result.verb !== 'book') {
            const actions = result.listedPrice ? listPriceActions(result.listedPrice, language) : [];
            return actions.length > 0
                ? { kind: 'text', text: result.message, actions }
                : { kind: 'text', text: result.message };
        }
        /**
         * ⭐ Straight to the picker when there is one: the question AND a button that opens the
         * screen itself (owner, 2026-09-27 — two steps fewer than a tap that then offers a
         * second button). Without a screen, the `open:bk` tap button, which falls back to the
         * product's own page.
         */
        return result.url
            ? { kind: 'inapp', text: result.message, label: botChrome('bookChooseTimeButton', language), url: result.url }
            : { kind: 'text', text: result.message, actions: bookInviteActions(result.productId, language) };
    }

    /**
     * A digital "Buy now" with a real checkout screen to go to gets a button that OPENS it.
     * `inapp` rather than `link` because a Mini App opens inside the conversation and returns
     * the customer to the thread when it closes.
     */
    if (result.outcome === 'checkout' && result.url) {
        return {
            kind: 'inapp',
            text: result.message,
            label: botChrome('checkoutButton', language),
            url: result.url,
        };
    }

    return {
        kind: 'text',
        text: result.message,
        actions: addedToCartActions(language),
    };
}

/**
 * ⚠ **MOVED to `domain/purchase-chat-copy.ts`** (2026-09-20). Re-exported here only so that the
 * two call sites in other streams' files keep compiling until their owners switch the import;
 * it is a forwarding line and **not** a second definition.
 *
 * It had to move because a controller cannot be imported by a suite on this surface — this file
 * reaches `orders/` and `payments/`, which do work at import under bare `ts-node` and never
 * return — and because the WhatsApp form completion needs the same three buttons the chat tap
 * produces. ⛔ **Do not add a local copy back here**; import the domain module.
 */
export { addedToCartActions } from '../domain/purchase-chat-copy';

/**
 * Mint the checkout screen's session and return its URL, or null when there is no screen.
 *
 * ⚠ **The `cartId` is STAMPED, and it is the checkout screen's own guard that needs it.** Its
 * `place` handler compares the stamp against the live basket and refuses with 410 when they
 * differ. What that catches is narrow and real: `clearCart` DELETES the cart document, so a
 * basket emptied and rebuilt inside the ten-minute window comes back with a NEW id — and
 * without the stamp the customer pays for a basket they never reviewed on that screen.
 *
 * ⚠ **Required, not optional, so a new call site has to DECIDE.** The frozen session type
 * permits null and the screen degrades correctly on one (it skips the comparison), but an
 * optional parameter is how a third minter silently skips a guard it never knew about. This is
 * the same reason `PickupLocationValidationService` takes its depot ids as a required fourth
 * argument rather than an optional one.
 *
 * ⚠ **Coalesced, NEVER asserted, and never guessed.** `CartResponse.cartId` is declared
 * optional and built from `_id?.toString()`. In practice a non-empty basket always carries one
 * — `getCart` returns the bare `{ userId, items: [], totalItems: 0 }` shape only when there is
 * no cart document at all — but a guessed id is far worse than a null here: a null skips a
 * bonus guard, while a wrong one refuses a customer at the moment of payment on a handle that
 * is already spent.
 */
async function mintCheckoutUrl(ctx: SessionOwner, cartId: string | null): Promise<string | null> {
    /**
     * ⚠ **The origin is checked BEFORE minting.** A handle minted for a screen nobody can open
     * is a live order-placing credential sitting in Redis with no way to reach it — not a leak,
     * since nothing ever receives it, but it makes "how many live checkout handles exist" a
     * number that means nothing, which is the number somebody reaches for first in an incident.
     *
     * `inAppBaseUrl()` is the whole question in one call: it reads the variable once, refuses
     * anything that is not HTTPS, and requires an origin the platforms' servers can actually
     * reach. Asking it directly rather than probing `inAppScreenUrl` with a dummy handle keeps
     * the single reader of `BOT_MINIAPP_BASE_URL` that `inapp-url.ts` was extracted to be.
     */
    if (!inAppBaseUrl()) return null;

    const handle = await inAppSurfaceStore.mint({
        kind: 'co',
        owner: ctx.userId,
        customerId: ctx.customerId,
        channel: ctx.channel,
        externalId: ctx.externalId,
        language: ctx.language,
        cartId,
    });
    return inAppScreenUrl('co', handle, ctx.language);
}

/**
 * Mint the day-and-time picker for this customer and product, or null when there is no screen.
 *
 * Checked against `inAppBaseUrl()` first, for `mintCheckoutUrl`'s reason. ⚠ The session holds NO
 * slot — the hold is taken at Confirm — and lives fifteen minutes, so minting on every Book tap
 * costs one short-lived Redis key and takes nothing off anybody's calendar.
 */
async function mintPickerUrl(ctx: SessionOwner, productId: string): Promise<string | null> {
    if (!inAppBaseUrl()) return null;

    const handle = await inAppSurfaceStore.mint({
        kind: 'bk',
        owner: ctx.userId,
        customerId: ctx.customerId,
        channel: ctx.channel,
        externalId: ctx.externalId,
        language: ctx.language,
        productId,
        bookingId: null,
    });
    return inAppScreenUrl('bk', handle, ctx.language);
}

/** `open:co` — start a checkout. */
async function openCheckout(
    req: Request,
    caller: { userId: string; customerId: string },
    envelope: { channel: MessagingChannel; externalId: string },
    language: string | null,
): Promise<void> {
    /**
     * ⚠ **One read, and only when there is a screen to open.** Unlike the `buy` path, nothing
     * was just added here — this is Checkout pressed on a basket that already exists — so the
     * cart has to be fetched to stamp it. The origin check is repeated ahead of the read rather
     * than left to `mintCheckoutUrl`, because in production today there IS no screen, and a
     * database read to build a session nobody can open is work done for nothing on every tap.
     */
    const cartId = inAppBaseUrl()
        ? (await cartService.getCart(caller.customerId)).cartId ?? null
        : null;

    const url = await mintCheckoutUrl(
        {
            userId: caller.userId,
            customerId: caller.customerId,
            channel: envelope.channel,
            externalId: envelope.externalId,
            language,
        },
        cartId,
    );

    const text = botChrome('payPrompt', language);
    const label = botChrome('checkoutButton', language);

    if (url) {
        setBotReply(req, { kind: 'inapp', text, label, url });
        return;
    }

    /**
     * ⚠ **No screen means the storefront, and no storefront means NO BUTTON AT ALL.** A `link`
     * intent with an empty target is worse than no control, and this is the one message where a
     * dead button costs an order — the same rule `createPayLink` follows.
     */
    // ⚠ `/shop/cart` — the website has no `/cart` page (deploy-day link check, 2026-09-21).
    const fallback = botStorefrontLink('/shop/cart', language);
    setBotReply(req, fallback ? { kind: 'link', text, label, url: fallback } : null);
}

/** `open:pl` with no reference — browse the whole shelf. */
async function openBrowseListing(
    req: Request,
    caller: { userId: string; customerId: string },
    envelope: { channel: MessagingChannel; externalId: string },
    language: string | null,
): Promise<void> {
    const text = botChrome('browseProductsPrompt', language);
    const label = botChrome('browseMoreButton', language);

    if (inAppBaseUrl()) {
        const handle = await inAppSurfaceStore.mint({
            kind: 'pl',
            owner: caller.userId,
            customerId: caller.customerId,
            channel: envelope.channel,
            externalId: envelope.externalId,
            language,
            query: { q: null, category: null, storeSlug: null, productIds: null },
        });

        const url = inAppScreenUrl('pl', handle, language);
        if (url) {
            setBotReply(req, { kind: 'inapp', text, label, url });
            return;
        }
    }

    const fallback = botStorefrontLink('/shop', language);
    setBotReply(req, fallback ? { kind: 'link', text, label, url: fallback } : null);
}

/**
 * `more:<setId>` — open a HELD list as a grid, if this deployment has a screen.
 *
 * Returns false when it could not, so the caller falls back to chat cards. The set's ids are
 * carried onto the listing session rather than re-running a search: the held set is the model's
 * own selection, and re-searching for "the rest" can return different products at different
 * prices, which reads to a customer as the shop changing its mind.
 */
async function openHeldListing(req: Request, owner: string, setId: string): Promise<boolean> {
    const set = await productDisplayStore.read(owner, setId);
    if (!set) return false;
    if (!inAppBaseUrl()) return false;

    const handle = await inAppSurfaceStore.mint({
        kind: 'pl',
        owner: set.owner,
        customerId: set.customerId,
        channel: set.channel,
        externalId: set.externalId,
        language: set.language,
        query: { q: null, category: null, storeSlug: null, productIds: set.productIds },
    });

    const url = inAppScreenUrl('pl', handle, set.language);
    if (!url) return false;

    setBotReply(req, {
        kind: 'inapp',
        text: botChrome('moreProductsPrompt', set.language),
        label: botChrome('browseAllButton', set.language),
        url,
    });
    return true;
}

/**
 * The next five cards in the chat. Shared by `next:` and by `more:`'s fallback.
 *
 * ⚠ **The display engine belongs to the stream that draws cards** — this reads and calls it and
 * never edits it, which is what keeps one list renderer rather than two.
 */
async function respondWithNextCards(
    req: Request,
    res: Response,
    owner: string,
    setId: string,
): Promise<void> {
    const page = await productDisplayService.next(owner, setId);
    if (!page) {
        throw createAppError(
            ERROR_CODES.BOT_PRODUCT_LIST_EXPIRED,
            404,
            'That product list is no longer held',
        );
    }

    setBotReply(req, page.intent);
    sendSuccess(res, {
        shown: page.cards.length,
        total: page.total,
        hasMore: page.hasMore,
    });
}

/**
 * Post a message straight into the conversation a screen was opened from.
 *
 * ⛔ **This used to return early for WhatsApp, on the premise that a WhatsApp customer never
 * reaches this screen.** The premise was false: the listing screen is sent to WhatsApp as a URL
 * button, and its rows open this detail screen in WhatsApp's in-app browser. So Bargain there
 * pushed nothing, the page could not close, and the button "did nothing" — found on a handset,
 * 2026-09-22.
 *
 * ⚠ **A plain text, inside the customer-service window.** The customer reached this screen from
 * a message they sent moments ago, so the window is open and free text is allowed. The
 * messaging service still applies the window check; outside it the send is refused and logged,
 * and there is no template fallback — the page has already shown the customer the same question.
 *
 * ⚠ **Best-effort, and a failure never fails the request.** Both senders answer rather than
 * throw on a refused send, and the page has already been told what happened — turning a send
 * failure into a 500 would tell a customer their haggle failed when the only thing that failed
 * was the notification about it.
 */
async function pushIntoConversation(
    channel: MessagingChannel,
    externalId: string,
    message: string,
): Promise<void> {
    if (channel === 'telegram') {
        await telegramBotService.sendMessage(externalId, message);
        return;
    }

    try {
        /**
         * Lazily imported, as `PasswordResetService` and `SenderLoginDeliveryService` do: the
         * WhatsApp stack constructs its provider on load and throws when it is unconfigured,
         * which must not take the purchase path down with it.
         */
        const { WhatsAppServiceMessenger } = await import('../../whatsapp/services/whatsapp-service-messenger');
        /**
         * ⚠ **`externalId` is Meta's bare-digit `wa_id` (`237600123456`) and the messenger
         * refuses anything that is not strict E.164.** Sent raw, every push was refused with
         * `WHATSAPP_VALIDATION_ERROR`, so a WhatsApp Bargain press posted nothing (production
         * logs, 2026-10-01/02). Same repair `sender-login-delivery.service.ts` applies.
         */
        const sent = await new WhatsAppServiceMessenger().sendText({
            to: messagingPhoneToE164(externalId) ?? externalId,
            body: message,
        });
        if (!sent.success) {
            console.warn(`[BotSurface] screen push to WhatsApp was refused: ${sent.error?.code ?? 'unknown'}`);
        }
    } catch (err) {
        console.warn(`[BotSurface] screen push to WhatsApp failed: ${(err as Error).message}`);
    }
}

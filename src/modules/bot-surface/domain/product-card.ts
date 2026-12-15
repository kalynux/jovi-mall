import { PublicProductListItemDto } from '../../catalog/dto/public-product.dto';
import {
    addToCartActionId,
    buyNowActionId,
    openSurfaceActionId,
    saveForLaterActionId,
    similarItemsActionId,
} from './bot-action-id';
import { botStorefrontLink } from './bot-list-window';
import { botChrome, botChromeFill } from './bot-chrome-copy';
import type { VendorDeliveryTerms } from '../../vendors/domain/delivery-terms';

/**
 * ONE product, described the way a chat window can draw it — and channel-neutrally.
 *
 * ── WHY A SECOND SHAPE, WHEN `PublicProductListItemDto` ALREADY EXISTS ──────
 * That DTO is the storefront's projection: it answers *"what is this product"* and is
 * deliberately explicit so a field the model gains next is not published by accident. What a
 * card needs is a different question — *"what goes on the picture, the line under it, and the
 * three buttons"* — and every answer to it is a decision this service must take rather than
 * pass on:
 *
 *   - **the picture may not exist**, and a chat card with a hole in it reads as a broken bot
 *     rather than as a product with no photograph, so there is a placeholder;
 *   - **the picture may exist and be unfetchable**, which is a different failure and one no
 *     amount of correct JSON fixes — see `isReachableByPlatformServers`;
 *   - **the price is a rendered string**, because the number is formatted once here rather
 *     than in two renderers that would eventually disagree about a thousands separator;
 *   - **the button needs a VARIANT id**, which the list DTO does not carry.
 *
 * Keeping all four here is what lets `channel-reply.ts` stay a renderer: it places text and
 * ids into a platform body and decides nothing about the product.
 *
 * ⚠ **Pure — no clock, no database, no `await`.** `process.env` is read (the two base URLs),
 * which is the one concession, and it is read through functions rather than at module load so
 * a test can set them per case.
 */

/** What a channel renderer is given, per product. */
export interface BotProductCard {
    productId: string;
    /**
     * The default variant — what "Add to cart" adds.
     *
     * ⚠ **Nullable, and a null is not an error.** `PublicProductListRow.defaultVariantId` is
     * `string | null`, and a product whose variants were all withdrawn still lists. A card
     * with no variant keeps its picture and its Details link and **loses its buy buttons**,
     * which is the honest rendering: offering a button that cannot resolve a line is worse
     * than offering none.
     *
     * ⚠ **A SERVICE is nulled here too, and that was found live rather than reasoned.** A
     * bookable class rendered with a working-looking "Add to cart" button, and the tap came
     * back `400 CART_SERVICE_PRODUCT_NOT_ALLOWED` — *"Service products cannot be added to
     * cart"* — every single time. `CartService.addToCart` refuses them by design (they are
     * booked, not carted), so a card must not offer the action at all; the Details link goes
     * to the product page, which is where the booking flow lives.
     */
    variantId: string | null;
    title: string;
    /** Already formatted and already carrying the currency — see `formatBotPrice`. */
    priceText: string;
    storeName: string;
    inStock: boolean;
    /**
     * A URL Telegram's and Meta's servers can actually GET, the placeholder, or null.
     *
     * ⚠ **Never the raw `FileDetail.url`.** Both platforms fetch media server-side, so a URL
     * on a private, loopback or carrier-NAT host is not a slow image — it is a rejected send,
     * and on Telegram the whole `sendPhoto` fails rather than degrading.
     */
    imageUrl: string | null;
    /** The storefront product page, locale-prefixed. Null when `STOREFRONT_URL` is unset. */
    detailUrl: string | null;
    /**
     * The two callback tokens the buy buttons carry — **built here, never in the renderer.**
     *
     * ⚠ This mirrors `BotReplyOption.id`, and the reason is the same one stated at the top of
     * `channel-reply.ts`: that file places text and ids into a platform body and decides
     * nothing else. A renderer that composed `add:<product>:<variant>` would be a renderer
     * that has to know the action vocabulary, and the byte cap that goes with it.
     *
     * Both are null together, when `variantId` is null — there is nothing to add.
     */
    addToken: string | null;
    buyToken: string | null;
    /**
     * What an OUT-OF-STOCK card offers instead of the buy buttons: products like this one, and
     * saving it for later.
     *
     * ⚠ **Optional, and that is a compatibility decision rather than a design one.** A required
     * field would break every hand-built `BotProductCard` literal in the suites the moment it
     * landed, in files other streams own. `toBotProductCard` always sets both — null when there is
     * nothing to offer — so the absence only ever means "built by hand, long ago".
     *
     * ⛔ **Never set on a SERVICE, and the renderer depends on that.** A service has no buy tokens
     * by design (it is booked, not carted), so it takes the renderer's no-buttons path, where
     * WhatsApp draws a `cta_url` card whose Details link is the only route to the booking flow.
     * Putting a reply button on that card would replace the link — Meta permits a URL button or
     * reply buttons in one interactive message, never both — and silently close the booking door.
     *
     * ⚠ **Two buttons is the whole budget.** With "See more" on the last card of a page that is
     * exactly WhatsApp's cap of three; the renderer drops the overflow rather than erroring, so a
     * third card button added later would silently cost the last card its "See more".
     */
    similarToken?: string | null;
    saveToken?: string | null;
    /**
     * `open:pd:<productId>` — **See options**, on a card whose product comes in several variants
     * (owner, 2026-10-17). A card shows the product's price RANGE and its buttons act on the
     * default variant, so without this a customer could not learn which colour or size cost what.
     *
     * ⚠ **A tap token, not a link** (owner's choice, 2026-10-17). WhatsApp will not put a URL
     * button and reply buttons on one message, and a screen link minted into a card dies with its
     * 30-minute session. The tap mints the screen fresh and answers with an Open button, so the
     * card keeps Buy now · Add to cart and still works weeks later — at the cost of one extra tap.
     *
     * ⚠ **It is the card's THIRD button**, which is WhatsApp's whole budget, so on the last card of
     * a page "See more" moves to its own message (`whatsappProductList`). Only on a card that also
     * has its buy pair: a sold-out or service card is unchanged.
     *
     * Optional for `similarToken`'s compatibility reason.
     */
    optionsToken?: string | null;
    /**
     * `open:pd:<productId>` — **Details**, on a WhatsApp card whose product has NO options to
     * choose (owner, 2026-12-15). The same tap as `optionsToken`, under the Details label.
     *
     * ⚠ **Why it exists: on WhatsApp an in-stock card had no way into the product at all.** Its
     * buy pair are reply buttons, Meta will not put a URL button beside them, so the Details link
     * a service card carries could not ride here, and `optionsToken` stopped at one variant. A
     * customer asking for "the other photos" got the same one-photo card again. The product
     * screen holds the whole gallery, the description and the variants, for any product.
     *
     * ⚠ **Mutually exclusive with `optionsToken`**, never both: the budget is three and the buy
     * pair has spent two. Only beside a buy pair, for `optionsToken`'s reason.
     *
     * ⚠ **WhatsApp only.** Telegram already draws a Details URL row under every card that has a
     * `detailUrl`, so `telegramCardKeyboard` ignores this field rather than draw Details twice.
     *
     * Optional for `similarToken`'s compatibility reason.
     */
    detailsToken?: string | null;
    /**
     * The SHOP's free-delivery terms as one line (ADR-A11 D-1 — there is no product flag any more):
     * "Free delivery", "Free delivery from 20 000 XAF", or null (the shop charges delivery, shown
     * at checkout; or nothing ships). Built by `deliveryTermsLine`. Optional for the same
     * compatibility reason as `similarToken`; `toBotProductCard` always sets it.
     */
    deliveryText?: string | null;
    /**
     * Sellable variants, for the card's "Variants: 3" line — drawn only when above 1 (owner,
     * 2026-12-15). Optional for `similarToken`'s compatibility reason: absent draws no line.
     */
    variantCount?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Money
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `20 000 XAF`, and deliberately not `Intl.NumberFormat`.
 *
 * Two reasons, and the second is the one that would bite later. ICU renders XAF as
 * `20 000 F CFA` in French and `XAF 20,000` in English, with a **narrow no-break space** whose
 * code point differs between Node builds — so a snapshot assertion in `test:bot-surface` would
 * pass on one machine and fail on another. And the grouping character would then differ
 * between the card caption and every other price this platform prints, none of which goes
 * through ICU either.
 *
 * XAF has no minor unit, so a fractional amount is rounded rather than shown — the catalogue
 * stores whole francs and a `.5` here means somebody's arithmetic, not a price.
 */
export function formatBotPrice(amount: number, currency: string): string {
    const whole = Math.round(Number.isFinite(amount) ? amount : 0);
    const grouped = Math.abs(whole)
        .toString()
        .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return `${whole < 0 ? '-' : ''}${grouped} ${currency}`;
}

/** `9 000 – 22 000 XAF` when a product's variants do not agree on a price. */
export function formatBotPriceRange(min: number, max: number, currency: string): string {
    if (min === max) return formatBotPrice(min, currency);
    const low = formatBotPrice(min, currency).replace(` ${currency}`, '');
    return `${low} – ${formatBotPrice(max, currency)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Media
// ─────────────────────────────────────────────────────────────────────────────

/** The one route serving the placeholder. Kept beside its consumer so the two cannot drift. */
export const BOT_PLACEHOLDER_IMAGE_PATH = '/api/public/assets/no-product-image.png';

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');

/**
 * The public origin of THIS API, as the outside world reaches it.
 *
 * ⚠ **`BOT_MEDIA_PUBLIC_BASE_URL` is an ORIGIN, not a media path** — `https://api.example.com`,
 * never `https://api.example.com/api/files`. It exists because a media URL has to be fetched
 * by somebody else's servers, and the address this service knows itself by is routinely not
 * the address they can reach: a container hostname, a `localhost`, or — as on this platform
 * today — a Tailscale `100.x` address that is unroutable from the public internet.
 *
 * Falls back to `API_PUBLIC_URL`, which is what an ordinary single-origin deployment already
 * sets. Both are optional, and the absence of a usable one is a documented degradation rather
 * than a fault: cards render without pictures.
 */
function publicApiOrigin(): string | null {
    const explicit = stripTrailingSlashes(process.env.BOT_MEDIA_PUBLIC_BASE_URL ?? '');
    if (explicit) return explicit;
    const fallback = stripTrailingSlashes(process.env.API_PUBLIC_URL ?? '');
    return fallback || null;
}

/**
 * Hosts a platform's fetcher cannot reach, however correct the URL is.
 *
 * ⚠ **This is a reachability test, not a security check**, and it is worth having precisely
 * because the failure it prevents is silent in the worst way: Telegram answers
 * `400 failed to get HTTP URL content` and the entire `sendPhoto` is lost — caption, keyboard
 * and all — while Meta accepts the message and delivers a card with a grey box. Neither
 * reports anything this service can see.
 *
 * The ranges are the ones that are unroutable BY DEFINITION rather than by policy: loopback,
 * RFC1918, link-local, and **`100.64/10` (carrier-grade NAT, which is what Tailscale hands
 * out)** — the range this platform's own `STORAGE_LOCAL_URL` sits in today. A public host that
 * happens to be firewalled is not detectable from a string and is not attempted.
 */
export function isReachableByPlatformServers(rawUrl: string): boolean {
    let host: string;
    try {
        host = new URL(rawUrl).hostname.toLowerCase();
    } catch {
        return false;
    }

    if (host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.localhost')) {
        return false;
    }

    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!v4) return true; // a name, or an IPv6 literal that is not loopback

    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 0 || a === 10) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 169 && b === 254) return false;
    // 100.64.0.0/10 — carrier-grade NAT. Tailscale addresses live here.
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
}

/**
 * A stored file's URL, rewritten onto the public origin when it is one of ours.
 *
 * Only the ORIGIN is swapped; the path is the storage key and must survive byte-identical.
 * A URL whose origin is not ours — an object-storage or CDN provider — is passed through
 * untouched, because rewriting it would point at a path this API does not serve.
 *
 * Returns null when the result still could not be fetched, which is what makes the whole
 * feature degrade instead of failing: a card with no `imageUrl` renders as text.
 */
export function toPublicMediaUrl(rawUrl: string | null | undefined): string | null {
    if (!rawUrl) return null;

    const origin = publicApiOrigin();
    const ours = [process.env.STORAGE_LOCAL_URL, process.env.API_PUBLIC_URL]
        .map((value) => {
            try {
                return value ? new URL(value).origin : null;
            } catch {
                return null;
            }
        })
        .filter((value): value is string => value !== null);

    let candidate = rawUrl;
    if (origin) {
        try {
            const parsed = new URL(rawUrl);
            if (ours.includes(parsed.origin)) {
                candidate = `${origin}${parsed.pathname}${parsed.search}`;
            }
        } catch {
            return null;
        }
    }

    return isReachableByPlatformServers(candidate) ? candidate : null;
}

/** The stand-in picture, absolute — or null when there is no reachable origin to serve it from. */
export function botPlaceholderImageUrl(): string | null {
    const origin = publicApiOrigin();
    if (!origin) return null;
    const url = `${origin}${BOT_PLACEHOLDER_IMAGE_PATH}`;
    return isReachableByPlatformServers(url) ? url : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// The card
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One storefront row → one chat card.
 *
 * `item.image` is a `FileDetail`, so it is **already null** for a private or quota-blocked
 * file — `toFileDetail` decided that, and this must not second-guess it. What is added here is
 * the reachability rule and the placeholder, in that order: a real photograph that cannot be
 * fetched is replaced by the stand-in rather than dropped, because the customer should see a
 * card either way and the difference is invisible to them.
 */
export function toBotProductCard(
    item: PublicProductListItemDto,
    defaultVariantId: string | null,
    language: string | null | undefined,
    /** Sellable variants. Defaults to 1 — no "See options" — for a caller that does not know. */
    variantCount = 1,
): BotProductCard {
    const priceText = item.priceRange
        ? formatBotPriceRange(item.priceRange.min, item.priceRange.max, item.currency)
        : formatBotPrice(item.price, item.currency);

    /**
     * ⚠ **What may be bought FROM A BUTTON, which is narrower than what may be listed.**
     *
     * A service is bookable and not cartable — `CartService.addToCart` refuses one outright —
     * so it is shown, and shown without buy buttons. The check is on the type rather than on
     * a try-and-see, because the failure is a 400 the customer reads as the shop being
     * broken, and it happens on every tap rather than occasionally.
     *
     * ── ⛔ AND OUT OF STOCK IS THE SAME ARGUMENT, WHICH THIS FILE USED TO MISS ──
     * Until 2026-09-20 stock was not considered here at all, so an out-of-stock product drew
     * **Buy now** and **Add to cart** like any other. Both taps then died in `executePurchase`,
     * which re-resolves the affordance, finds it disabled and answers
     * `CATALOG_VARIANT_INSUFFICIENT_STOCK` — a pair of buttons that could only ever fail, on every
     * tap, for as long as the card sat in the chat history. (The design notes for this round
     * asserted the card "correctly drops them"; it did not. Measured, then fixed.)
     *
     * A sold-out card now carries what is actually useful instead: **Similar items** and **Save
     * for later**. ⛔ A service gets neither — see `similarToken` for why that would close the
     * booking door on WhatsApp.
     */
    const sellable = item.type !== 'service' ? defaultVariantId : null;
    const buyable = item.inStock ? sellable : null;

    /**
     * ⚠ **Only for something that could have been bought but cannot be right now.** A service is
     * excluded above; an in-stock product keeps its buy buttons and needs no consolation prize.
     * `saveToken` needs no variant — the wishlist holds products — but it is gated on the same
     * condition so the two buttons always appear together, as one designed pair.
     */
    const soldOut = item.type !== 'service' && !item.inStock;

    return {
        productId: item.id,
        variantId: buyable,
        title: item.title,
        priceText,
        storeName: item.store.name,
        inStock: item.inStock,
        imageUrl: toPublicMediaUrl(item.image?.url ?? null) ?? botPlaceholderImageUrl(),
        detailUrl: botStorefrontLink(
            `/shop/stores/${item.store.slug}/products/${item.slug}`,
            language,
        ),
        addToken: buyable ? addToCartActionId(item.id, buyable) : null,
        buyToken: buyable ? buyNowActionId(item.id, buyable) : null,
        similarToken: soldOut ? similarItemsActionId(item.id) : null,
        saveToken: soldOut ? saveForLaterActionId(item.id) : null,
        // Only beside a buy pair, and only when there is a choice to make.
        optionsToken: buyable && variantCount > 1 ? openSurfaceActionId('pd', item.id) : null,
        // The same screen with nothing to choose: its photos and description (WhatsApp only).
        detailsToken: buyable && variantCount <= 1 ? openSurfaceActionId('pd', item.id) : null,
        // Only a parcel is delivered — a download or a service has no delivery terms to state.
        deliveryText: item.type === 'physical' ? deliveryTermsLine(item.deliveryTerms, item.currency, language) : null,
        variantCount,
    };
}

/**
 * The shop's delivery terms as one card / detail line (ADR-A11 D-1 — free delivery is a SHOP
 * setting; the product `freeDelivery` flag is gone, and the derived DTO boolean says only "always"):
 *
 *   always  "Free delivery"
 *   above   "Free delivery from 20 000 XAF"
 *   never   null — nothing is drawn; the fee is shown at checkout, where it is known
 *
 * ⚠ **`null` for `never`, never "Delivery: X".** A card cannot know the fee: it depends on the
 * agency, the weight of the whole basket and the drop-off region, all of which checkout reads.
 * Re-exported by `delivery-lines.ts`, where every other delivery wording lives.
 */
export function deliveryTermsLine(
    terms: VendorDeliveryTerms | null | undefined,
    currency: string,
    language: string | null | undefined,
): string | null {
    if (!terms) return null;
    if (terms.mode === 'always') return botChrome('cardFreeDelivery', language);
    if (terms.mode === 'above' && typeof terms.freeAboveAmount === 'number' && terms.freeAboveAmount > 0) {
        return botChromeFill('cardFreeDeliveryFrom', language, { amount: formatBotPrice(terms.freeAboveAmount, currency) });
    }
    return null;
}

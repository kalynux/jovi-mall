import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendSuccess } from '../../../core/responses';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { PublicProductDetailDto } from '../../catalog/dto/public-product.dto';
import { publicCatalogService } from '../../catalog/services/public-catalog.service';
import { VariantRepositoryMongo } from '../../catalog/repositories/mongo/variant.repository.mongo';
import { repeatPriceService } from '../../negotiation/services/repeat-price.service';
import { botCallerOf, botResponseLanguageOf } from '../middlewares/bot-identity.middleware';
import { setBotReply } from '../middlewares/bot-reply.middleware';
import { toBotRepeatPriceDto } from '../dto/bot-projections';
import { BotRepeatPriceSchema } from '../validators/bot.validators';
import { repeatPriceReply } from '../domain/repeat-price-reply';

const variantRepository = new VariantRepositoryMongo();

/**
 * `POST /catalog/repeat-price` — `catalog_repeat_price` (REPEAT-PURCHASE-PRICE-PLAN D-8, ticket 03).
 *
 * "Can I have the same again for the same price?" — what this customer would pay for one unit of a
 * variant they bought before, and why. A READ: it writes nothing, adds nothing to the basket, and
 * ASKS before adding (plan O-3): since O-13 (owner, 2026-12-25) it DRAWS that question — the main
 * agent cannot draw a button — with [Yes, add it] (the card's own `add:` tap) and [No thanks]
 * (`open:pl`). The add itself prices the line through the same rule (`CartService.addToCart`,
 * D-3). `none` draws nothing; the model answers from the JSON. See `domain/repeat-price-reply.ts`.
 *
 * ── One rule, one service ───────────────────────────────────────────────────
 * The verdict is `repeatPriceService.repeatPriceFor` — the same call the cart, the checkout recheck
 * and the bargainer's context make — so this read cannot promise a price the add then refuses.
 * Nothing here judges a price.
 *
 * ── ⛔ Never a floor ────────────────────────────────────────────────────────
 * The rule reads the vendor's minimum to decide; the answer is built field by field in
 * `toBotRepeatPriceDto` and never carries it. The listed price comes from the PUBLIC catalogue (the
 * displayed price, the ask on a bargainable variant), which is also the publishability gate: a
 * product taken off sale is `CATALOG_PRODUCT_NOT_FOUND`, exactly as the storefront answers.
 *
 * ── Identity ────────────────────────────────────────────────────────────────
 * The customer is `botCallerOf(req).customerId` — the Customer profile id the cart and the orders
 * are keyed on. No body field names a customer; the schema is `.strict()`.
 */
export class BotRepeatPriceController {
    static read = asyncHandler(async (req: Request, res: Response) => {
        const body = BotRepeatPriceSchema.parse(req.body ?? {});
        const { product, variantId } = await resolveSubject(body);
        const variant = product.variants.find((v) => v.id === variantId)!;

        const verdict = await repeatPriceService.repeatPriceFor(botCallerOf(req).customerId, variantId);

        const dto = toBotRepeatPriceDto(verdict, {
            productId: product.id,
            variantId,
            listedPrice: variant.price,
            currency: variant.currency,
        });

        // The question, drawn from the PROJECTION (never the verdict), so it can place no floor.
        setBotReply(
            req,
            repeatPriceReply(
                dto,
                { title: product.title, variantName: product.variants.length > 1 ? variant.name : null },
                botResponseLanguageOf(req),
            ),
        );
        sendSuccess(res, dto);
    });
}

/**
 * The product (through the public catalogue's gate) and the variant the question is about.
 *
 * `{ productId }` alone names a product with ONE variant; with several, the model has to say which
 * (`CART_VARIANT_REQUIRED`, the code the cart answers for the same omission). `{ variantId }` alone is
 * resolved to its product first. A variant the public product does not list (archived, deleted, or
 * another product's) is `CATALOG_VARIANT_NOT_FOUND`.
 */
async function resolveSubject(body: { variantId?: string; productId?: string }): Promise<{
    product: PublicProductDetailDto;
    variantId: string;
}> {
    let productId = body.productId;
    if (!productId) {
        const stored = await variantRepository.findById(body.variantId!);
        if (!stored) throw createAppError(ERROR_CODES.CATALOG_VARIANT_NOT_FOUND, 404, 'That option is not on sale');
        productId = stored.productId;
    }

    const product = await publicCatalogService.getProductById(productId);

    if (!body.variantId) {
        if (product.variants.length !== 1) {
            throw createAppError(
                ERROR_CODES.CART_VARIANT_REQUIRED,
                400,
                'This product has several options; send the variantId of the one the customer means',
            );
        }
        return { product, variantId: product.variants[0].id };
    }

    if (!product.variants.some((v) => v.id === body.variantId)) {
        throw createAppError(ERROR_CODES.CATALOG_VARIANT_NOT_FOUND, 404, 'That option is not on sale');
    }
    return { product, variantId: body.variantId };
}

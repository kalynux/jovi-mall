import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';
import { ProductModel } from '../../catalog/models/product.model';
import { inScopeProductIds } from '../../team/services/team-scope-context.service';
import { reviewRepository } from '../repositories/review.repository';
import { toVendorProductReviewDto } from '../dto/review.dto';
import { VendorProductReviewQuerySchema } from '../validators/review.validator';

/**
 * `GET /api/vendor/product-reviews` — the reviews customers wrote about THIS SELLER's products
 * (TEAM-ACCOUNTS-PLAN WP-8, owner decision O-7: vendors had no screen for them; the vendor
 * `/reviews` routes are the ratings a vendor GIVES deliveries).
 *
 *   - Published, live rows only — `unpublished` is an administrator's take-down, not a state the
 *     seller moderates, so it stays out exactly as on the storefront.
 *   - Identity flows token → vendor (`target_vendor_id`); no vendor id in the path.
 *   - A location-limited member sees reviews of the products CURRENTLY at their locations
 *     (WP-6's `inScopeProductIds` → `productFilter`; products with no pickup are the
 *     "online & services" bucket). A `productId` outside their scope reads as an empty page —
 *     the same answer as a product with no review, so the route is not an existence oracle.
 *   - Rows carry no author identity — the public row plus the product (`toVendorProductReviewDto`).
 *
 * ⚠ There is NO reply: the review model has no reply field and none was invented. Answering a
 * review is an open owner question (see the WP-8 report).
 */
export class VendorProductReviewController {
  static list = asyncHandler(async (req: Request, res: Response) => {
    const query = VendorProductReviewQuerySchema.parse(req.query);
    const vendorId = req.auth!.role_entity._id.toString();

    const scoped = await inScopeProductIds(vendorId, teamContextOf(req));
    let productIds: string[] | null = scoped;
    if (query.productId) productIds = scoped === null || scoped.includes(query.productId) ? [query.productId] : [];

    const page = productIds !== null && productIds.length === 0
      ? { data: [], meta: { total: 0, page: query.page, limit: query.limit, pages: 0 } }
      : await reviewRepository.listPublishedForVendorProducts(vendorId, {
        productIds,
        rating: query.rating,
        page: query.page,
        limit: query.limit,
      });

    const ids = [...new Set(page.data.map((r) => r.subject_id.toString()))];
    const products = ids.length
      ? await ProductModel.find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) }, vendorId, deletedAt: null })
        .select('title')
        .lean<Array<{ _id: Types.ObjectId; title?: string }>>()
        .exec()
      : [];
    const titleOf = new Map(products.map((p) => [String(p._id), p.title ?? null]));

    res.json({
      success: true,
      data: page.data.map((r) => toVendorProductReviewDto(r, titleOf.get(r.subject_id.toString()) ?? null)),
      meta: { total: page.meta.total, page: page.meta.page, limit: page.meta.limit, totalPages: page.meta.pages },
    });
  });
}

import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { buildReviewController } from '../controllers/review.controller';

const router = Router();
const controller = buildReviewController('vendor');

/**
 * Vendor reviews — `/api/vendor/reviews`. **Deliveries only.**
 *
 * A vendor rates how their consignment was handled: collected on time, carried
 * intact, delivered to the right person. `roleMayReview` refuses them a product
 * review — that one belongs to the buyer, and a seller rating their own catalogue
 * is what verified-purchase gating exists to prevent.
 *
 * ── Why the vendor is a rating party at all ──────────────────────────────────
 * They are the one non-recipient who actually meets the agent: `vendor-order.service.ts`
 * puts the agent's name, phone and avatar on the vendor's order view, and the agent
 * collects from the vendor's own address. This closes the composite's `vendor_rating`
 * factor (weight 10), which has blended to the seed since the score existed.
 *
 * Identity flows token → vendor. There is no vendorId in any path.
 */
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — vendors review DELIVERIES; a provider has none.
router.use(requireVendorKind('seller'));

/** POST /api/vendor/reviews — `subjectType` must be `delivery`. */
router.post('/', requirePermission('reviews.reply'), controller.create);

/** GET /api/vendor/reviews/eligibility?subjectType=delivery&subjectId=<shipmentId> */
router.get('/eligibility', requirePermission('reviews.reply'), controller.eligibility);

/** GET /api/vendor/reviews — this vendor's own reviews, every status. */
router.get('/', requirePermission('reviews.reply'), controller.list);

export default router;

import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { aiCopyRateLimiter } from '../../../api/rate-limit/rate-limit.middleware';
import { VendorAiCopyController } from '../controllers/vendor-ai-copy.controller';

/**
 * `/api/vendor/ai` — the vendor dashboard's writing assistant.
 *
 * The rate limiter sits AFTER `requireRole`, so it counts per vendor (identity scope needs
 * `req.auth`) and an unauthenticated caller is refused before it spends a slot.
 */
const router = Router();
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — the writing assistant is not offered on listings in v1 (owner decision O-17).
router.use(requireVendorKind('seller'));

router.post('/listing-copy', requirePermission('catalog.manage'), aiCopyRateLimiter, VendorAiCopyController.generate);

export default router;

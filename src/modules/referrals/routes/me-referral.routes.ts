import { Router } from 'express';
import { requireAuth } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { MeReferralController } from '../controllers/me-referral.controller';

/**
 * The referral page, shared across every role. Mounted once at `/api/me/referral`, above the
 * catch-all `/me` router; the partner is resolved from `req.auth`.
 */
const router = Router();

router.use(requireAuth);

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): personal — the partner is keyed on the PERSON
// (`req.auth.user.id`), and its payout method is the person's referral payout, not the business's.
router.get('/', requirePermission.personal(), MeReferralController.overview);
router.post('/application', requirePermission.personal(), MeReferralController.apply);
router.get('/referred', requirePermission.personal(), MeReferralController.referred);
router.get('/rewards', requirePermission.personal(), MeReferralController.rewards);
router.get('/payouts', requirePermission.personal(), MeReferralController.payouts);
router.post('/payout', requirePermission.personal(), MeReferralController.requestPayout);
router.put('/payout-method', requirePermission.personal(), MeReferralController.setPayoutMethod);

export default router;

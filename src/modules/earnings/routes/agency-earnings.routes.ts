import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { AgencyEarningsController } from '../controllers/agency-earnings.controller';
import { PayoutRequestController } from '../controllers/payout-request.controller';
import { EarningsExplanationsController } from '../controllers/earnings-explanations.controller';

/**
 * Agency earnings routes. Mounted at `/api/agency` → `/agency/earnings`.
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['agency']));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1), PER ROUTE (bare /agency mount): reads are
// `money.read`, the payout REQUEST is `payouts.request` (both financial — by name only).
router.get('/earnings', requirePermission('money.read'), AgencyEarningsController.getEarnings);

// Why money was taken back (a refund at the delivery's fault, a damage claim) — 2026-10-22.
router.get('/earnings/adjustments', requirePermission('money.read'), EarningsExplanationsController.listMyAdjustments);
router.get('/earnings/claims', requirePermission('money.read'), EarningsExplanationsController.listAgencyClaims);

// Request a payout of the entire available balance; opens a PAYOUT_REQUEST ticket.
router.post('/earnings/payout', requirePermission('payouts.request'), PayoutRequestController.requestPayout);
router.get('/earnings/payout', requirePermission('money.read'), PayoutRequestController.getCurrent);

export default router;

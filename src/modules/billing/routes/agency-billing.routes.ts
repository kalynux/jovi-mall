import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { AgencyBillingController } from '../controllers/agency-billing.controller';

/**
 * Agency billing routes — plan discovery, current plan, credit balance, top-up
 * purchases and settings. Mounted at `/api/agency` → `/agency/plans`,
 * `/agency/credits`, `/agency/settings`, etc. Mirrors the vendor surface.
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['agency']));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `billing.manage` (financial — granted by name only)
// on every route, declared PER ROUTE: this router is mounted at bare /agency.
// Plans
router.get('/plans', requirePermission('billing.manage'), AgencyBillingController.listPlans);
router.get('/plan', requirePermission('billing.manage'), AgencyBillingController.getMyPlan);

// Self-serve plan purchase (auto-activates / queues on gateway confirmation)
router.post('/plans/:planId/purchase', requirePermission('billing.manage'), AgencyBillingController.purchasePlan);
// Mobile-money OTP relay (My-CoolPay Orange Money answers `requiresOtp` at purchase).
// Owner-scoped, unlike the payments module's open /payments/:id/authorize — see
// billing/domain/gateway-otp.ts for why that asymmetry is deliberate.
router.post('/plan-purchases/:id/authorize', requirePermission('billing.manage'), AgencyBillingController.authorizePlanPurchase);
router.post('/plan-purchases/:id/verify', requirePermission('billing.manage'), AgencyBillingController.verifyPlanPurchase);

// Credits
router.get('/credits', requirePermission('billing.manage'), AgencyBillingController.getBalance);
router.get('/credits/packs', requirePermission('billing.manage'), AgencyBillingController.listTopupPacks);
router.post('/credits/topups', requirePermission('billing.manage'), AgencyBillingController.initiateTopup);
router.post('/credits/topups/:id/authorize', requirePermission('billing.manage'), AgencyBillingController.authorizeTopup);
router.post('/credits/topups/:id/verify', requirePermission('billing.manage'), AgencyBillingController.verifyTopup);

// Settings (plan-expiry notification preference)
router.get('/settings', requirePermission('billing.manage'), AgencyBillingController.getSettings);
router.patch('/settings', requirePermission('billing.manage'), AgencyBillingController.updateSettings);

export default router;

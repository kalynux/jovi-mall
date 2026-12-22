import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { VendorBillingController } from '../controllers/vendor-billing.controller';

/**
 * Vendor billing routes — plan discovery, current plan, credit balance/ledger,
 * top-up purchases and settings. Mounted at `/api/vendor` → `/vendor/plans`,
 * `/vendor/credits`, `/vendor/settings`, etc.
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): BOTH — plans + credits — a provider pays per reveal from this wallet. Bare /vendor mount: only BOTH may be router-level here.
router.use(requireVendorKind('both'));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `billing.manage` (financial — granted by name only)
// on every route, declared PER ROUTE: this router is mounted at bare /vendor.
// Plans
router.get('/plans', requirePermission('billing.manage'), VendorBillingController.listPlans);
router.get('/plan', requirePermission('billing.manage'), VendorBillingController.getMyPlan);

// Self-serve plan purchase (auto-activates / queues on gateway confirmation)
// Purchase history moved to the unified GET /vendor/transactions feed.
router.post('/plans/:planId/purchase', requirePermission('billing.manage'), VendorBillingController.purchasePlan);
// Mobile-money OTP relay (My-CoolPay Orange Money answers `requiresOtp` at purchase).
// Owner-scoped, unlike the payments module's open /payments/:id/authorize — see
// billing/domain/gateway-otp.ts for why that asymmetry is deliberate.
router.post('/plan-purchases/:id/authorize', requirePermission('billing.manage'), VendorBillingController.authorizePlanPurchase);
router.post('/plan-purchases/:id/verify', requirePermission('billing.manage'), VendorBillingController.verifyPlanPurchase);

// Credits. History (ledger + top-ups) moved to GET /vendor/transactions.
router.get('/credits', requirePermission('billing.manage'), VendorBillingController.getBalance);
router.get('/credits/packs', requirePermission('billing.manage'), VendorBillingController.listTopupPacks);
router.post('/credits/topups', requirePermission('billing.manage'), VendorBillingController.initiateTopup);
router.post('/credits/topups/:id/authorize', requirePermission('billing.manage'), VendorBillingController.authorizeTopup);
router.post('/credits/topups/:id/verify', requirePermission('billing.manage'), VendorBillingController.verifyTopup);

// Vendor settings (currently the plan-expiry notification preference)
router.get('/settings', requirePermission('billing.manage'), VendorBillingController.getSettings);
router.patch('/settings', requirePermission('billing.manage'), VendorBillingController.updateSettings);

export default router;

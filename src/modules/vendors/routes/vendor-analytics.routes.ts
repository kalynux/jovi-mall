import { Router } from 'express';
import { VendorAnalyticsController } from '../controllers/vendor-analytics.controller';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `analytics.read`. ⚠ Until WP-8 these responses still
// carry the net-money figures; WP-8 withholds them from sessions without `money.read` / all
// locations. No staff session can exist before WP-5, so nothing is exposed in between.
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';

/**
 * Vendor Analytics Routes
 *
 * All routes require vendor authentication and use vendor-scoped data
 */

const router = Router();
const controller = new VendorAnalyticsController();

// All routes require authentication and the vendor role. The role guard is
// declared locally (not only inherited from the parent vendor router) so these
// endpoints stay vendor-only regardless of where the router is mounted.
router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — order-derived sales analytics; a provider has no orders (L-2).
router.use(requireVendorKind('seller'));

/**
 * GET /api/vendor/analytics/dashboard
 * Query params: from, to, timezone?, fiscalCalendar?
 */
router.get('/dashboard', requirePermission('analytics.read'), controller.getDashboard);

/**
 * GET /api/vendor/analytics/sales
 * Query params: from, to, timezone?, fiscalCalendar?, breakdown?
 */
router.get('/sales', requirePermission('analytics.read'), controller.getSales);

/**
 * GET /api/vendor/analytics/products
 * Query params: from, to, timezone?, fiscalCalendar?, limit?
 */
router.get('/products', requirePermission('analytics.read'), controller.getProducts);

/**
 * GET /api/vendor/analytics/customers
 * Query params: from, to, timezone?, fiscalCalendar?
 */
router.get('/customers', requirePermission('analytics.read'), controller.getCustomers);

export const vendorAnalyticsRouter = router;

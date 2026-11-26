import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { ConnectionController } from '../controllers/connection.controller';

/**
 * Vendor Agency-Connection Routes
 *
 * Path: /api/vendor/agency-connections
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['vendor']));
// Vendor kind (SERVICE-LISTINGS-PLAN § C-1): SELLER — delivery-agency links — a provider ships nothing.
router.use(requireVendorKind('seller'));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): agency connections are `delivery.manage` (§ 3.2).
router.post('/', requirePermission('delivery.manage'), ConnectionController.request);
router.get('/', requirePermission('delivery.manage'), ConnectionController.list);
router.get('/browse', requirePermission('delivery.manage'), ConnectionController.browseAgencies);
router.get('/:id', requirePermission('delivery.manage'), ConnectionController.getById);
router.post('/:id/approve', requirePermission('delivery.manage'), ConnectionController.approve);
router.post('/:id/reject', requirePermission('delivery.manage'), ConnectionController.reject);
router.post('/:id/withdraw', requirePermission('delivery.manage'), ConnectionController.withdraw);
router.post('/:id/terminate', requirePermission('delivery.manage'), ConnectionController.terminate);

export default router;

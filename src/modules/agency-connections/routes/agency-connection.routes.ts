import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { ConnectionController } from '../controllers/connection.controller';

/**
 * Agency Vendor-Connection Routes
 *
 * Path: /api/agency/vendor-connections
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['agency']));

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): vendor connections are `vendors.manage` (§ 3.2).
router.post('/', requirePermission('vendors.manage'), ConnectionController.request);
router.get('/', requirePermission('vendors.manage'), ConnectionController.list);
router.get('/browse', requirePermission('vendors.manage'), ConnectionController.browseVendors);
router.get('/:id', requirePermission('vendors.manage'), ConnectionController.getById);
router.post('/:id/approve', requirePermission('vendors.manage'), ConnectionController.approve);
router.post('/:id/reject', requirePermission('vendors.manage'), ConnectionController.reject);
router.post('/:id/withdraw', requirePermission('vendors.manage'), ConnectionController.withdraw);
router.post('/:id/terminate', requirePermission('vendors.manage'), ConnectionController.terminate);

export default router;

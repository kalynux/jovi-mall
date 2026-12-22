import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { assistantAlertController } from '../controllers/assistant-alert.controller';

/**
 * Wi-Vendor's assistant alerts — mounted at `/api/vendor/assistant`.
 *
 * OWNER ONLY. Vendor Tools links a WhatsApp number to ONE Wi-Mall account (the owner's), the
 * alerts are addressed to that account, and they carry the owner's group messages and the
 * power to remove members from the owner's WhatsApp groups — not a business permission a
 * staff member can be granted.
 */
const router = Router();
const controller = assistantAlertController('vendor');
const BOTH = requireVendorKind('both');

router.use(requireAuth);
router.use(requireRole(['vendor']));

/** GET /api/vendor/assistant/alerts?status=open|all&limit=20 */
router.get('/alerts', BOTH, requirePermission.ownerOnly(), controller.list);

/** GET /api/vendor/assistant/alerts/:id — marks it read */
router.get('/alerts/:id', BOTH, requirePermission.ownerOnly(), controller.get);

/** POST /api/vendor/assistant/alerts/:id/answer  { button, text? } */
router.post('/alerts/:id/answer', BOTH, requirePermission.ownerOnly(), controller.answer);

export default router;

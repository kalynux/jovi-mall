import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { assistantAlertController } from '../controllers/assistant-alert.controller';

/**
 * Wi-Vendor's assistant alerts — mounted at `/api/vendor/assistant`.
 *
 * OWNER ONLY. Vendor Tools links a WhatsApp number to ONE Wi-Mall account (the owner's), the
 * alerts are addressed to that account, and they carry the owner's group messages and the
 * power to remove members from the owner's WhatsApp groups — not a business permission a
 * staff member can be granted.
 *
 * ⚠ RELEASED AHEAD OF TEAM ACCOUNTS (2026-12-16). This build has no staff sessions, so every
 * vendor session IS the owner and no guard is needed. The `team-accounts` branch carries this
 * file with `requirePermission.ownerOnly()` on all three routes: when that branch merges, this
 * file conflicts (both sides added it) and THAT side's version must win — without the guard,
 * a staff member would read and answer the owner's alerts.
 */
const router = Router();
const controller = assistantAlertController('vendor');
const BOTH = requireVendorKind('both');

router.use(requireAuth);
router.use(requireRole(['vendor']));

/** GET /api/vendor/assistant/alerts?status=open|all&limit=20 */
router.get('/alerts', BOTH, controller.list);

/** GET /api/vendor/assistant/alerts/:id — marks it read */
router.get('/alerts/:id', BOTH, controller.get);

/** POST /api/vendor/assistant/alerts/:id/answer  { button, text? } */
router.post('/alerts/:id/answer', BOTH, controller.answer);

export default router;

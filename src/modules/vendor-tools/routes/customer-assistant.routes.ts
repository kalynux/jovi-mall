import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { assistantAlertController } from '../controllers/assistant-alert.controller';

/**
 * The Wi-Mall customer app's assistant alerts — mounted at `/api/customer/assistant`.
 *
 * For Vendor Tools vendors who sell on WhatsApp but are not Wi-Mall vendors: their alerts go
 * to the customer app (owner decision, 2026-12-15). Same controller as Wi-Vendor's, fixed to
 * the `customer` alerts.
 */
const router = Router();
const controller = assistantAlertController('customer');

router.use(requireAuth);
router.use(requireRole(['customer']));

/** GET /api/customer/assistant/alerts?status=open|all&limit=20 */
router.get('/alerts', controller.list);

/** GET /api/customer/assistant/alerts/:id — marks it read */
router.get('/alerts/:id', controller.get);

/** POST /api/customer/assistant/alerts/:id/answer  { button, text? } */
router.post('/alerts/:id/answer', controller.answer);

export default router;

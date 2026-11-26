import { Router } from 'express';
import { requireAuth } from '../../api/middlewares/auth.middleware';
import { requirePermission } from '../../api/middlewares/team-permission.middleware';
import { PaymentMethodController } from './controllers/payment-method.controller';

/**
 * Saved payment methods, shared across every user role. Mounted once at
 * `/api/me/payment-methods`; the owner is resolved from `req.auth`, so any
 * authenticated role can manage its own instruments.
 */
const router = Router();

router.use(requireAuth);

// Team permission (TEAM-ACCOUNTS-PLAN WP-1): `billing.manage`. The owner here is the ROLE ENTITY
// (`req.auth.role_entity._id`), so for a vendor/agency session these are the BUSINESS's saved
// instruments, used to pay plans and credits. Customer and agent sessions pass untouched.

/** GET /api/me/payment-methods */
router.get('/', requirePermission('billing.manage'), PaymentMethodController.list);

/** GET /api/me/payment-methods/default */
router.get('/default', requirePermission('billing.manage'), PaymentMethodController.getDefault);

/** POST /api/me/payment-methods */
router.post('/', requirePermission('billing.manage'), PaymentMethodController.add);

/** PATCH /api/me/payment-methods/:id/default */
router.patch('/:id/default', requirePermission('billing.manage'), PaymentMethodController.setDefault);

/** DELETE /api/me/payment-methods/:id */
router.delete('/:id', requirePermission('billing.manage'), PaymentMethodController.remove);

export default router;

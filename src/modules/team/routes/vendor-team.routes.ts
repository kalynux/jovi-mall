import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { TeamOwnerController } from '../controllers/team-owner.controller';
import { TeamActivityController } from '../controllers/team-activity.controller';

/**
 * `/api/vendor/team/*` — the vendor OWNER's team screen (TEAM-ACCOUNTS-PLAN § WP-4).
 *
 * Guards are ROUTER-level, which is safe here and only here: this router is mounted at its own
 * prefix (`/vendor/team`), never at bare `/vendor`, so its `use` runs only for requests that
 * enter `/vendor/team` (the bare-mount trap `vendor-kind.middleware.ts` warns about does not
 * apply). `requireVendorKind('both')` — sellers and providers both have staff (D-4/Q-7).
 * `requirePermission.ownerOnly()` — `team.manage` is never grantable (§ 3.2).
 *
 * ⚠ Literal segments before `:id` on every prefix (`/invitations/:id/resend` vs nothing else);
 * there is no `:id` sibling of a literal here, so route order cannot shadow anything.
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['vendor']));
router.use(requireVendorKind('both'));
router.use(requirePermission.ownerOnly());

router.get('/members', TeamOwnerController.listMembers);
router.patch('/members/:id', TeamOwnerController.updateMember);
router.post('/members/:id/suspend', TeamOwnerController.suspend);
router.post('/members/:id/reinstate', TeamOwnerController.reinstate);
router.delete('/members/:id', TeamOwnerController.removeMember);

router.get('/seats', TeamOwnerController.seats);
router.get('/locations', TeamOwnerController.locations);
router.get('/permissions', TeamOwnerController.permissions);

router.get('/roles', TeamOwnerController.listRoles);
router.post('/roles', TeamOwnerController.createRole);
router.patch('/roles/:id', TeamOwnerController.updateRole);
router.delete('/roles/:id', TeamOwnerController.deleteRole);

router.post('/invitations', TeamOwnerController.invite);
router.post('/invitations/:id/resend', TeamOwnerController.resendInvitation);
router.delete('/invitations/:id', TeamOwnerController.revokeInvitation);

// WP-10 — the owner's audit view. The router-level ownerOnly() above is its one declaration.
router.get('/activity', TeamActivityController.list);

export default router;

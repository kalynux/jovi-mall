import { Router } from 'express';
import { requireAuth, requireRole } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { TeamOwnerController } from '../controllers/team-owner.controller';
import { TeamActivityController } from '../controllers/team-activity.controller';

/**
 * `/api/agency/team/*` — the agency OWNER's team screen (TEAM-ACCOUNTS-PLAN § WP-4). The twin of
 * `vendor-team.routes.ts`, minus the vendor-kind declaration (an agency has no kind).
 *
 * Router-level guards: mounted at its own prefix (`/agency/team`), never at bare `/agency`.
 * `requirePermission.ownerOnly()` — `team.manage` is never grantable (§ 3.2).
 */
const router = Router();

router.use(requireAuth);
router.use(requireRole(['agency']));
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

import { Router } from 'express';
import { requireAuth } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { TeamMeController } from '../controllers/team-me.controller';

/**
 * The person's own seats (TEAM-ACCOUNTS-PLAN § WP-4):
 *
 *   GET   /api/me/team-memberships             every active / suspended seat of the person
 *   POST  /api/me/team-memberships/:id/leave   end one's own seat
 *   PATCH /api/me/team-settings                the CURRENT staff seat's personal settings
 *
 * Two routers mounted at their full paths in `api/index.ts`, ABOVE the account router at `/me`
 * (the WP-5 pattern), so `users/user.routes.ts` is not touched. Every route is about the PERSON:
 * `requirePermission.personal()`, and `requireVendorKind('both')` as the vendor-kind scan's
 * "decided: shared" — any session of any role reaches its own seats.
 */
const membershipsRouter = Router();
membershipsRouter.get('/', requireAuth, requireVendorKind('both'), requirePermission.personal(), TeamMeController.memberships);
membershipsRouter.post('/:id/leave', requireAuth, requireVendorKind('both'), requirePermission.personal(), TeamMeController.leave);

const settingsRouter = Router();
settingsRouter.patch('/', requireAuth, requireVendorKind('both'), requirePermission.personal(), TeamMeController.updateSettings);

export { membershipsRouter as meTeamMembershipsRoutes, settingsRouter as meTeamSettingsRoutes };

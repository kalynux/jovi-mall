import { Router } from 'express';
import { requireAuth } from '../../../api/middlewares/auth.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { MeWorkspaceController } from '../controllers/workspace-auth.controller';

/**
 * `GET /api/me/workspaces` and `GET /api/me/team-context` (TEAM-ACCOUNTS-PLAN § WP-5).
 *
 * Two single-route routers, mounted at their full paths in `api/index.ts` ABOVE the account
 * router at `/me` — a request is resolved here before it ever reaches that router, so adding
 * them touches no line of `users/user.routes.ts` (which WP-1 declares permissions on).
 *
 * Both are about the PERSON, not the business: any authenticated session passes, staff or owner,
 * of any role — hence `requirePermission.personal()`.
 */
const workspacesRouter = Router();
workspacesRouter.get('/', requireAuth, requirePermission.personal(), MeWorkspaceController.list);

const teamContextRouter = Router();
teamContextRouter.get('/', requireAuth, requirePermission.personal(), MeWorkspaceController.teamContext);

export { workspacesRouter as meWorkspacesRoutes, teamContextRouter as meTeamContextRoutes };

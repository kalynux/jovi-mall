import { RequestHandler, Router } from 'express';
import { TeamAdminController } from '../controllers/team-admin.controller';

/**
 * Team administration — the write surface wi-admin delegates to
 * (`/api/internal/admin/team-members`, TEAM-ACCOUNTS-PLAN § WP-12). Mounted ONCE, internal only,
 * like every admin router since the Phase 5 cutover: no public `/api/admin/*` twin.
 *
 * Every verb takes `{ reason }` (required, 3–500) and answers the member as the owner's team
 * screen shows it. They reuse the owner's service methods with an administrator actor
 * (`services/team-admin.service.ts`), so `viewer.revoked` and `quota.capacity_freed` fire
 * exactly as they do for the owner.
 *
 * No `requirePermission` here, deliberately: this door carries no user session and no team
 * context — the guard chain passed in (`requireAdminCaller`) is the whole authorisation, and
 * wi-admin grades the administrator (`users.team.manage`) before it calls.
 */
function attachRoutes(router: Router): Router {
    router.post('/:id/suspend', TeamAdminController.suspend);
    router.post('/:id/reinstate', TeamAdminController.reinstate);
    router.post('/:id/remove', TeamAdminController.remove);
    return router;
}

/** Build the team admin surface behind an arbitrary guard chain. */
export function buildAdminTeamRouter(guards: RequestHandler[]): Router {
    const router = Router();
    router.use(...guards);
    return attachRoutes(router);
}

import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendSuccess } from '../../../core/responses';
import { actorFromRequest } from '../../../core/types/actor-source.types';
import { AdminTeamActor } from '../domain/team-admin';
import { teamAdminService } from '../services/team-admin.service';
import { IdParamSchema } from '../validators/team.validators';
import { AdminTeamReasonSchema } from '../validators/admin-team.validators';

/**
 * `/api/internal/admin/team-members/:id/*` — the administrator's team verbs (WP-12), reached by
 * wi-admin only, behind `requireAdminCaller` at the mount.
 *
 * The actor is `actorFromRequest(req)`: on this door `requireAdminCaller` has fabricated
 * `req.auth` from `X-Actor-Id` / `X-Actor-Name` with role `admin`, so the source comes out
 * `'admin'` and the name is the snapshot. Nothing about the actor is read from the body.
 */
function adminOf(req: Request): AdminTeamActor {
  const actor = actorFromRequest(req);
  return { userId: actor.userId, name: actor.name ?? null };
}

const idOf = (req: Request): string => IdParamSchema.parse(req.params).id;

export class TeamAdminController {
  /** POST /team-members/:id/suspend — `{ reason }`. 409 unless the member is active. */
  static suspend = asyncHandler(async (req: Request, res: Response) => {
    const { reason } = AdminTeamReasonSchema.parse(req.body);
    sendSuccess(res, await teamAdminService.suspend(idOf(req), reason, adminOf(req)), { message: 'Team member suspended' });
  });

  /** POST /team-members/:id/reinstate — `{ reason }`. Lifts an ADMINISTRATOR's suspension only. */
  static reinstate = asyncHandler(async (req: Request, res: Response) => {
    const { reason } = AdminTeamReasonSchema.parse(req.body);
    sendSuccess(res, await teamAdminService.reinstate(idOf(req), reason, adminOf(req)), { message: 'Team member reinstated' });
  });

  /** POST /team-members/:id/remove — `{ reason }`. Active or suspended → removed (`admin_removed`). */
  static remove = asyncHandler(async (req: Request, res: Response) => {
    const { reason } = AdminTeamReasonSchema.parse(req.body);
    sendSuccess(res, await teamAdminService.remove(idOf(req), reason, adminOf(req)), { message: 'Team member removed' });
  });
}

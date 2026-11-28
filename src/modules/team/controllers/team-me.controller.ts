import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendSuccess } from '../../../core/responses';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { teamMeService } from '../services/team-me.service';
import { IdParamSchema, TeamSettingsSchema } from '../validators/team.validators';

/**
 * The person's own seats (TEAM-ACCOUNTS-PLAN § WP-4): `GET /api/me/team-memberships`,
 * `POST /api/me/team-memberships/:id/leave`, `PATCH /api/me/team-settings`. The person is always
 * `req.auth.user`; a seat id in the path is only ever matched together with that user id.
 */
export class TeamMeController {
  static memberships = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamMeService.memberships(req.auth!.user._id.toString()));
  });

  static leave = asyncHandler(async (req: Request, res: Response) => {
    const { id } = IdParamSchema.parse(req.params);
    await teamMeService.leave(req.auth!.user._id.toString(), id);
    sendSuccess(res, { left: true });
  });

  /**
   * Staff session only: the settings belong to the seat the session acts in. An owner (or any
   * session without a `tm` claim) has no seat to set them on — `403 AUTH_WORKSPACE_UNAVAILABLE`,
   * `details.hint: 'team_workspace_required'` (the hint is on the 403 allowlist).
   */
  static updateSettings = asyncHandler(async (req: Request, res: Response) => {
    const team = req.auth!.team;
    if (!team || team.isOwner || !team.memberId) {
      throw createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403, 'Team settings are set from a team workspace', {
        hint: 'team_workspace_required',
      });
    }
    const input = TeamSettingsSchema.parse(req.body);
    sendSuccess(res, await teamMeService.updateSettings(req.auth!.user._id.toString(), team.memberId, input));
  });
}

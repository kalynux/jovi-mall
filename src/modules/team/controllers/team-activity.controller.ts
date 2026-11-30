import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendPaginated } from '../../../core/responses';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { isTeamBusinessType } from '../domain/team-permission.catalog';
import { ActivityViewContext, teamActivityService } from '../services/team-activity.service';
import { ActivityQuerySchema } from '../validators/team-activity.validators';

/**
 * `GET /api/vendor/team/activity` and `GET /api/agency/team/activity` (TEAM-ACCOUNTS-PLAN § WP-10).
 *
 * Mounted on the owner team routers, so it inherits their router-level guards
 * (`requireAuth → requireRole → (vendor) requireVendorKind('both') → requirePermission.ownerOnly()`):
 * only the OWNER reads the log. The business is the session's `role_entity`, the owner its user;
 * nothing is read from a body (a GET has none) and the query is strictly validated.
 */
function viewContext(req: Request): ActivityViewContext {
  const auth = req.auth!;
  if (!isTeamBusinessType(auth.role)) throw createAppError(ERROR_CODES.AUTH_ROLE_NOT_FOUND, 403);
  const entity = auth.role_entity as { _id: { toString(): string }; display_name?: string | null };
  return {
    businessType: auth.role,
    businessId: entity._id.toString(),
    ownerUserId: auth.user._id.toString(),
    ownerName: typeof entity.display_name === 'string' ? entity.display_name : null,
  };
}

export class TeamActivityController {
  static list = asyncHandler(async (req: Request, res: Response) => {
    const query = ActivityQuerySchema.parse(req.query);
    const { rows, total } = await teamActivityService.list(viewContext(req), query);
    sendPaginated(res, rows, {
      total,
      page: query.page,
      limit: query.limit,
      pages: Math.ceil(total / query.limit),
      from: query.from.toISOString(),
      to: query.to.toISOString(),
    });
  });
}

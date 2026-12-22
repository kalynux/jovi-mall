import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendCreated, sendPaginated, sendSuccess } from '../../../core/responses';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { vendorKindOf } from '../../vendors/domain/vendor-kind';
import { isTeamBusinessType } from '../domain/team-permission.catalog';
import { TeamOwnerContext, teamManagementService } from '../services/team-management.service';
import {
  IdParamSchema,
  InviteSchema,
  MemberPatchSchema,
  MembersQuerySchema,
  ReasonSchema,
  RoleCreateSchema,
  RolePatchSchema,
} from '../validators/team.validators';

/**
 * `/api/vendor/team/*` and `/api/agency/team/*` (TEAM-ACCOUNTS-PLAN § WP-4). One controller for
 * both: the business type is the session's role, the business the session's `role_entity`, and the
 * owner the session's user. Every route is `requirePermission.ownerOnly()`, so a staff session never
 * reaches here; nothing is read from a body that names a business or an actor.
 */
function ownerContext(req: Request): TeamOwnerContext {
  const auth = req.auth!;
  if (!isTeamBusinessType(auth.role)) throw createAppError(ERROR_CODES.AUTH_ROLE_NOT_FOUND, 403);
  return {
    businessType: auth.role,
    businessId: auth.role_entity._id.toString(),
    ownerUserId: auth.user._id.toString(),
    ownerLogin: { login_email: auth.user.login_email ?? null, login_phone: auth.user.login_phone ?? null },
    vendorKind: auth.role === 'vendor' ? vendorKindOf(auth.role_entity as { kind?: unknown } | null) : null,
  };
}

const idOf = (req: Request): string => IdParamSchema.parse(req.params).id;

export class TeamOwnerController {
  static listMembers = asyncHandler(async (req: Request, res: Response) => {
    const query = MembersQuerySchema.parse(req.query);
    const { rows, total } = await teamManagementService.listMembers(ownerContext(req), query);
    sendPaginated(res, rows, { total, page: query.page, limit: query.limit, pages: Math.ceil(total / query.limit) });
  });

  static seats = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamManagementService.seats(ownerContext(req)));
  });

  static locations = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamManagementService.locations(ownerContext(req)));
  });

  static permissions = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, teamManagementService.permissions(ownerContext(req)));
  });

  static listRoles = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamManagementService.listRoles(ownerContext(req)));
  });

  static createRole = asyncHandler(async (req: Request, res: Response) => {
    const input = RoleCreateSchema.parse(req.body);
    sendCreated(res, await teamManagementService.createRole(ownerContext(req), input));
  });

  static updateRole = asyncHandler(async (req: Request, res: Response) => {
    const input = RolePatchSchema.parse(req.body);
    sendSuccess(res, await teamManagementService.updateRole(ownerContext(req), idOf(req), input));
  });

  static deleteRole = asyncHandler(async (req: Request, res: Response) => {
    await teamManagementService.deleteRole(ownerContext(req), idOf(req));
    sendSuccess(res, { deleted: true });
  });

  static invite = asyncHandler(async (req: Request, res: Response) => {
    const input = InviteSchema.parse(req.body);
    sendCreated(res, await teamManagementService.invite(ownerContext(req), input));
  });

  static resendInvitation = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamManagementService.resend(ownerContext(req), idOf(req)));
  });

  static revokeInvitation = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamManagementService.revoke(ownerContext(req), idOf(req)));
  });

  static updateMember = asyncHandler(async (req: Request, res: Response) => {
    const input = MemberPatchSchema.parse(req.body);
    sendSuccess(res, await teamManagementService.updateMember(ownerContext(req), idOf(req), input));
  });

  static suspend = asyncHandler(async (req: Request, res: Response) => {
    const { reason } = ReasonSchema.parse(req.body ?? {});
    sendSuccess(res, await teamManagementService.suspend(ownerContext(req), idOf(req), reason ?? null));
  });

  static reinstate = asyncHandler(async (req: Request, res: Response) => {
    ReasonSchema.parse(req.body ?? {});
    sendSuccess(res, await teamManagementService.reinstate(ownerContext(req), idOf(req)));
  });

  static removeMember = asyncHandler(async (req: Request, res: Response) => {
    const { reason } = ReasonSchema.parse(req.body ?? {});
    sendSuccess(res, await teamManagementService.remove(ownerContext(req), idOf(req), reason ?? null));
  });
}

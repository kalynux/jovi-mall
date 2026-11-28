import { Request, Response } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { sendSuccess } from '../../../core/responses';
import { teamInvitationService } from '../services/team-invitation.service';
import { InvitationTokenParamSchema, PreviewQuerySchema, RegisterSchema } from '../validators/team.validators';

/**
 * `/api/team-invitations/:token/*` — the invitee's side (TEAM-ACCOUNTS-PLAN § WP-4). The token in
 * the path is the credential of `GET`, `register` and `decline`; `accept` additionally needs a
 * session. None of these answers differs between "unknown", "expired", "revoked" and "used".
 */
const tokenOf = (req: Request): string => InvitationTokenParamSchema.parse(req.params).token;

export class TeamInvitationController {
  static preview = asyncHandler(async (req: Request, res: Response) => {
    const { lang } = PreviewQuerySchema.parse(req.query);
    sendSuccess(res, await teamInvitationService.preview(tokenOf(req), lang));
  });

  static accept = asyncHandler(async (req: Request, res: Response) => {
    sendSuccess(res, await teamInvitationService.accept(tokenOf(req), req.auth!.user));
  });

  static register = asyncHandler(async (req: Request, res: Response) => {
    const input = RegisterSchema.parse(req.body);
    sendSuccess(res, await teamInvitationService.register(tokenOf(req), input), { status: 201 });
  });

  static decline = asyncHandler(async (req: Request, res: Response) => {
    await teamInvitationService.decline(tokenOf(req));
    sendSuccess(res, { declined: true });
  });
}

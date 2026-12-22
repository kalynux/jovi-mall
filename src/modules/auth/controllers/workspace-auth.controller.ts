import { Request, Response, NextFunction, RequestHandler } from 'express';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { sendSuccess } from '../../../core/responses';
import { setAuthCookies } from '../../../config/cookie.config';
import { tokenEnvelope } from '../../../core/auth/token.issuer';
import { SUPPORTED_LANGUAGES, Language } from '../../../core/constants/languages';
import { vendorKindForRole } from '../../vendors/domain/vendor-kind';
import {
  HandoffRedeemSchema,
  SwitchWorkspaceSchema,
  WorkspaceListQuerySchema,
  WorkspaceTicketSchema,
} from '../auth.schemas';
import { handoffBody } from './workspace-response';
import { SignedInSession, workspaceService, workspaceView } from '../services/workspace.service';
import { currentWorkspaceId } from '../domain/workspace-decision';
import { teamMemberRepository } from '../../team/repositories/team-member.repository';
import { teamRoleRepository } from '../../team/repositories/team-role.repository';
import { roleLabels } from '../../team/domain/team-presets';
import { scopeToJson } from '../../team/domain/team-session';
import { ownerTeamContext } from '../../team/domain/team-context.types';
import { isTeamBusinessType } from '../../team/domain/team-permission.catalog';
import { assignmentsOf, customRoleIdsOf } from '../../team/services/team-session.service';

/**
 * Workspace sign-in endpoints (TEAM-ACCOUNTS-PLAN § WP-5) — one handler set per auth namespace.
 *
 * ── Why a factory over a DELIVERY, and not three copies or one branching handler ─────
 * Each namespace hands a session out its own way, and the three existing controllers are pinned
 * by source scans to exactly that: `/auth` sets both cookies with `setAuthCookies` and echoes the
 * session; `/auth/browser` sets both cookies and answers its slim `{ user: { id, email, role } }`;
 * `/auth/mobile` sets NO cookie and returns the pair as `data.tokens`. The workspace endpoints
 * follow `login`'s convention in each namespace, so the service call is shared and only the
 * last step — delivery — differs. Living in a file of their own keeps those scans (cookie
 * counts, `tokenEnvelope` counts, `vendorKind` counts) describing the files they were written
 * for.
 */

export type SessionDelivery = 'cookie' | 'browser' | 'mobile';

function deliverSession(res: Response, delivery: SessionDelivery, session: SignedInSession): void {
  const { user, role, role_entity, accessToken, refreshToken, workspaceId } = session;
  const vendorKind = vendorKindForRole(role, role_entity);

  if (delivery === 'mobile') {
    sendSuccess(res, {
      user,
      role,
      role_entity,
      vendorKind,
      workspaceId,
      tokens: tokenEnvelope({ accessToken, refreshToken }),
    });
    return;
  }

  setAuthCookies(res, accessToken, refreshToken);
  if (delivery === 'browser') {
    sendSuccess(res, { user: { id: user._id, email: user.login_email, role }, vendorKind, workspaceId });
    return;
  }
  sendSuccess(res, { user, role, role_entity, vendorKind, workspaceId });
}

export interface WorkspaceAuthHandlers {
  redeemTicket: RequestHandler;
  switchWorkspace: RequestHandler;
  redeemHandoff: RequestHandler;
}

export function buildWorkspaceAuthHandlers(delivery: SessionDelivery): WorkspaceAuthHandlers {
  return {
    /**
     * `POST …/workspace { ticket, workspaceId }` — public; the ticket is the credential (strict
     * credential rate-limit bucket). Spent by the attempt, whatever the outcome.
     */
    redeemTicket: asyncHandler(async (req: Request, res: Response) => {
      const { ticket, workspaceId } = WorkspaceTicketSchema.parse(req.body ?? {});
      const outcome = await workspaceService.redeemTicket(ticket, workspaceId);
      // The ticket's calling app (O-4) chose another app's workspace: no session here.
      if (outcome.kind === 'handoff') {
        sendSuccess(res, handoffBody(outcome.handoff));
        return;
      }
      deliverSession(res, delivery, outcome.session);
    }),

    /**
     * `POST …/switch-workspace { workspaceId, app? }` — behind `requireAuth`. Same app → a new pair
     * with the session's `auth_time`; another app → a handoff and THIS session is left exactly as it
     * is (no cookie, no tokens). Without `app` the handoff body is WP-5's `{ handoff }`; with one it
     * is `{ step: 'handoff', handoff }`, the shape every O-4 answer takes.
     */
    switchWorkspace: asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
      const user = req.auth?.user;
      const authTime = req.auth?.auth_time;
      if (!user || authTime === undefined) {
        return next(createAppError(ERROR_CODES.AUTH_MISSING_TOKEN, 401));
      }
      const { workspaceId, app } = SwitchWorkspaceSchema.parse(req.body ?? {});
      const outcome = await workspaceService.switchWorkspace(user, req.auth!.role, authTime, workspaceId, app);
      if (outcome.kind === 'handoff') {
        sendSuccess(res, app === undefined ? { handoff: outcome.handoff } : handoffBody(outcome.handoff));
        return;
      }
      deliverSession(res, delivery, outcome.session);
    }),

    /** `POST …/handoff/redeem { code }` — public; the 60-second code is the credential. */
    redeemHandoff: asyncHandler(async (req: Request, res: Response) => {
      const { code } = HandoffRedeemSchema.parse(req.body ?? {});
      deliverSession(res, delivery, await workspaceService.redeemHandoff(code));
    }),
  };
}

const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);

/** The person's own endpoints: `GET /api/me/workspaces` and `GET /api/me/team-context`. */
export class MeWorkspaceController {
  /**
   * The caller's workspaces, the session's own flagged `current: true`. `?app=vendor|agency`
   * lists only that app's workspaces, `?app=website` (or none) all of them (O-4).
   */
  static list = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const user = req.auth?.user;
    if (!user) return next(createAppError(ERROR_CODES.AUTH_MISSING_TOKEN, 401));
    const { app } = WorkspaceListQuerySchema.parse(req.query ?? {});
    const current = currentWorkspaceId(req.auth!.role, req.auth!.team?.memberId ?? null);
    const workspaces = await workspaceService.listForApp(user, app);
    sendSuccess(res, { current, workspaces: workspaces.map((workspace) => workspaceView(workspace, current)) });
  });

  /**
   * What THIS session may do inside its business — the dashboard drives its navigation from it
   * (§ 9.2). The backend still refuses on every route; this only saves a click on a button that
   * would be refused.
   */
  static teamContext = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth?.user) return next(createAppError(ERROR_CODES.AUTH_MISSING_TOKEN, 401));
    const role = req.auth.role;
    const team = req.auth.team ?? ownerTeamContext(role);

    let labels: string[] = [];
    if (!team.isOwner && team.memberId && isTeamBusinessType(role)) {
      const member = await teamMemberRepository.findById(team.memberId);
      if (member) {
        const businessId = String(member.business_id);
        const customIds = customRoleIdsOf(member.roles);
        const customRoles = customIds.length > 0 ? await teamRoleRepository.findByIds(role, businessId, customIds) : [];
        const language: Language = isLanguage(member.personal?.language) ? member.personal.language : 'en';
        labels = roleLabels(
          assignmentsOf(member.roles),
          customRoles.map((custom) => ({ _id: custom._id, name: custom.name, permissions: custom.permissions })),
          role,
          language,
        );
      }
    }

    sendSuccess(res, {
      workspaceId: currentWorkspaceId(role, team.memberId),
      isOwner: team.isOwner,
      roleLabels: labels,
      permissions: [...team.permissions].sort(),
      scope: scopeToJson(team.scope),
      topics: [...team.topics].sort(),
    });
  });
}

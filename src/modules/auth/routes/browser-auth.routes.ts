import { Router } from 'express';
import { BrowserAuthController } from '../controllers/browser-auth.controller';
import { requireJsonContent } from '../../../api/middlewares/session.middleware';
import { requireAuth } from '../../../api/middlewares/auth.middleware';
import { buildWorkspaceAuthHandlers } from '../controllers/workspace-auth.controller';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';

const router = Router();
const controller = new BrowserAuthController();

/**
 * Browser auth routes mounted at /api/auth/browser/*
 * These mirror the main /api/auth/* endpoints but exist in a
 * parallel namespace to support OAuth redirect flows that need a
 * stable login URL for browser-based clients.
 *
 * All routes use requireJsonContent for CSRF mitigation:
 * browsers cannot send application/json cross-origin without CORS preflight.
 */

/** POST /api/auth/browser/login — issue JWT cookies for browser clients */
router.post('/login', requireJsonContent, (req, res, next) => controller.login(req, res, next));

/** POST /api/auth/browser/refresh — issue new access_token cookie */
router.post('/refresh', requireJsonContent, (req, res, next) => controller.refresh(req, res, next));

/** POST /api/auth/browser/logout — clear both auth cookies */
router.post('/logout', requireJsonContent, (req, res, next) => controller.logout(req, res, next));

/**
 * Workspaces (TEAM-ACCOUNTS-PLAN § WP-5), delivered as `/browser/login` delivers: both cookies and
 * the slim `{ user: { id, email, role } }` body. `workspace` / `handoff/redeem` are public (the
 * secret is the credential, strict bucket); `switch-workspace` sits behind `requireAuth`.
 * `switch-workspace` declares `requirePermission.personal()` (sign-in plumbing is personal).
 */
const workspaceHandlers = buildWorkspaceAuthHandlers('browser');
router.post('/workspace', requireJsonContent, workspaceHandlers.redeemTicket);
router.post('/handoff/redeem', requireJsonContent, workspaceHandlers.redeemHandoff);
router.post(
    '/switch-workspace',
    requireJsonContent,
    requireAuth,
    requirePermission.personal(),
    workspaceHandlers.switchWorkspace,
);

export const browserAuthRoutes = router;

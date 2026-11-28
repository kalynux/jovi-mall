import { Router } from 'express';
import { TeamInvitationController } from '../controllers/team-invitation.controller';

/**
 * `/api/team-invitations/:token` — the invitee's UNAUTHENTICATED side (TEAM-ACCOUNTS-PLAN § WP-4):
 * the preview, register-and-accept, and decline. The token is the credential, so:
 *
 *   - the mount sits behind the STRICT credential rate limiter (20/IP, the bucket password reset
 *     uses — `api/rate-limit/auth-paths.ts` records the classification), mounted in front of this
 *     router in `api/index.ts`;
 *   - there is no `requireAuth` here, deliberately — the person may have no account yet, and
 *     `register` is how they get one. The session-holding half (`accept`) is its own router,
 *     `team-invitation.routes.ts`, so every route in THIS file is unauthenticated by construction
 *     and the permission scans (which look at files with `requireAuth`) classify each file whole.
 *
 * Literal segments only after `:token`; no `:param` sibling can shadow them.
 */
const router = Router();

router.get('/:token', TeamInvitationController.preview);
router.post('/:token/register', TeamInvitationController.register);
router.post('/:token/decline', TeamInvitationController.decline);

export default router;

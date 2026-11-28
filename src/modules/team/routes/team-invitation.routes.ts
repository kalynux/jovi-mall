import { Router } from 'express';
import { requireAuth } from '../../../api/middlewares/auth.middleware';
import { requireVendorKind } from '../../../api/middlewares/vendor-kind.middleware';
import { requirePermission } from '../../../api/middlewares/team-permission.middleware';
import { TeamInvitationController } from '../controllers/team-invitation.controller';

/**
 * `POST /api/team-invitations/:token/accept` — the invitee signed in, ANY role (TEAM-ACCOUNTS-PLAN
 * § WP-4). Accepting is about the PERSON (their own account takes a seat), so the declaration is
 * `requirePermission.personal()`; `requireVendorKind('both')` is the vendor-kind scan's
 * "decided: shared" — any session, of any role or kind, may accept an invitation addressed to it.
 *
 * Mounted at `/team-invitations` beside `team-invitation-public.routes.ts`, behind the same strict
 * credential limiter: the token is still the credential that names the seat.
 */
const router = Router();

router.post('/:token/accept', requireAuth, requireVendorKind('both'), requirePermission.personal(), TeamInvitationController.accept);

export default router;

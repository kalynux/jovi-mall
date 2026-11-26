import { Router } from 'express';
import { AuthController } from './auth.controller';
import { requireAuth } from '../../api/middlewares/auth.middleware';
import { ContactChangeController } from '../users/contact-change.controller';
import { buildWorkspaceAuthHandlers } from './controllers/workspace-auth.controller';
import { requirePermission } from '../../api/middlewares/team-permission.middleware';

const router = Router();

// ─── Public ──────────────────────────────────────────────────────────────────
router.post('/register', AuthController.register);
router.post('/login', AuthController.login);
/**
 * Registration email verification — TWO verbs on one path, and both must stay.
 *
 * The `POST` is what new mail reaches: the link now points at the storefront's
 * `/verify-email` page, which holds the token until a person acts and then POSTs it here.
 * The `GET` is a **mutating GET** and is therefore spent by anything that prefetches the
 * mail; it is kept only because these tokens live 24 hours, so links minted before that
 * deploy stay valid for a day after it. Same argument as `/email-change/confirm` below.
 *
 * Both are public — the token arrives in a mail client, which is routinely not the browser
 * that registered — and both inherit the `/auth` prefix's credential bucket (20/min/IP),
 * because each spends a bearer secret. `rate-limit/auth-paths.ts` is an allowlist, so not
 * naming this path there is how it gets the strict counter rather than the session one.
 */
router.get('/verify-email', AuthController.verifyEmail);       // legacy links — keep
router.post('/verify-email', AuthController.verifyEmailPost);  // what new mail points at

/**
 * Forgotten-password recovery. Both public, and both must be.
 *
 * `forgot-password` ALWAYS answers 200 — see the controller. `reset-password` takes a
 * single-use token and sets the new password without signing anybody in.
 *
 * Both inherit the credential bucket (20/min/IP) from the `/auth` mount in `api/index.ts`,
 * whose comment names password reset as one of the reasons it is mounted at the prefix
 * rather than per-route: a limiter attached by hand is one a new endpoint can forget.
 */
router.post('/forgot-password', AuthController.forgotPassword);
router.post('/reset-password', AuthController.resetPassword);

/**
 * Confirm a change of login email (Phase 6 · 6.D.1).
 *
 * **Public on purpose, and it sits here rather than under `/api/me` for two reasons.** The
 * token arrives in a mail client — routinely a different browser, often a different device
 * — so requiring the session that *started* the change would fail the flow for exactly the
 * people it is for. And it spends a bearer secret, which is what the `/auth` prefix's
 * credential bucket (20/min/IP) exists to bound; `rate-limit/auth-paths.ts` is an
 * allowlist, so **not** naming it there is how it gets the strict counter rather than the
 * looser session one.
 *
 * The request half of the flow — which is what needs the account — is
 * `PATCH /api/me/email`, behind `requireAuth`. `login_email` moves only here.
 *
 * A `POST`, not the `GET` its sibling `verify-email` uses above. `PasswordResetService`
 * makes the argument in full: mail clients and chat apps *prefetch* URLs to build preview
 * cards, so a `GET` that mutates is spent by a crawler before the person taps it. The link
 * in the message points at the storefront, which POSTs here.
 */
router.post('/email-change/confirm', ContactChangeController.confirmEmail);

// ─── Cookie Token Management ─────────────────────────────────────────────────
/** Clear both auth cookies (always succeeds) */
router.post('/logout', AuthController.logout);

// ─── Authenticated ───────────────────────────────────────────────────────────
router.get('/me', requireAuth, AuthController.me);
router.get('/auth-me/:role', requireAuth, AuthController.authMe);
router.post('/add-role', requireAuth, AuthController.addRole);
router.post('/send-email-verification', requireAuth, AuthController.sendEmailVerification);

/**
 * Workspaces (TEAM-ACCOUNTS-PLAN § WP-5) — the cookie twins of `/auth/browser/*` and
 * `/auth/mobile/*`, same service, delivered as `login` here delivers (both cookies + the session).
 *
 * `workspace` and `handoff/redeem` are public: the ticket / code IS the credential, so they stay
 * in the strict credential rate-limit bucket (`rate-limit/auth-paths.ts` is an allowlist and does
 * not name them). `switch-workspace` is session maintenance behind `requireAuth`.
 *
 * `switch-workspace` declares `requirePermission.personal()` — sign-in plumbing is about the
 * person, so every session (staff included) passes, and the declaration keeps WP-5's
 * undeclared-write detector quiet for it.
 */
const workspaceHandlers = buildWorkspaceAuthHandlers('cookie');
router.post('/workspace', workspaceHandlers.redeemTicket);
router.post('/handoff/redeem', workspaceHandlers.redeemHandoff);
router.post('/switch-workspace', requireAuth, requirePermission.personal(), workspaceHandlers.switchWorkspace);

/**
 * `POST /request-wa-verification` is GONE. It minted a code the user carried to
 * the WhatsApp bot; the direction is now inverted (the bot mints, the user
 * redeems) and the surface lives at `POST /api/me/connections`, which is
 * role-agnostic and rate-limited. See `modules/connections/`.
 */

export { router as authRouter };

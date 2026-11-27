import { Request, Response, NextFunction, RequestHandler } from 'express';
import { createAppError } from '../../core/errors';
import { ERROR_CODES } from '../../core/error-codes';
// Domain files, not the `modules/team` barrel: the barrel also exports the models and
// repositories, and this guard sits under every vendor/agency route — it must stay DB-free so
// an offline suite can drive it on a fake request.
import { TeamContext, ownerTeamContext } from '../../modules/team/domain/team-context.types';
import {
  TeamPermissionKey,
  findPermission,
  isTeamBusinessType,
} from '../../modules/team/domain/team-permission.catalog';

/**
 * `requirePermission` — what a vendor or agency route needs from a TEAM MEMBER
 * (TEAM-ACCOUNTS-PLAN § 3.2, WP-1).
 *
 * ⛔ **Every route a vendor or agency session can reach declares exactly one of three forms**,
 * and `test:team-routes` refuses a route that does not — the same way `test:service-listings`
 * refuses a vendor router with no `requireVendorKind`:
 *
 *   requirePermission('orders.manage')   the catalog key the route needs
 *   requirePermission.ownerOnly()        never grantable: payout setup, KYC, closure, the
 *                                        owner's channel choice …
 *   requirePermission.personal()         about the PERSON, not the business: `/me/*`, their own
 *                                        inbox and devices, sign-in plumbing. Any session passes.
 *
 * ── Who is constrained ──────────────────────────────────────────────────────────
 *   - The OWNER (no `tm` claim → `team.isOwner`) passes every form. Owners see no change at all.
 *   - A STAFF session passes `requirePermission(key)` iff its resolved permissions hold `key`
 *     AND `key` exists in the catalog of the session's business type (`req.auth.role`). A key of
 *     the other business type fails CLOSED: `'tracking.view'` on a vendor session is refused even
 *     if a corrupted set somehow carried the string.
 *   - Any other session (customer, agent, an admin caller) passes untouched: these guards only
 *     ever constrain staff. `requireRole` decides roles; this decides team permissions.
 *
 * ── The team context ─────────────────────────────────────────────────────────────
 * Read through {@link teamContextOf}: `req.auth.team` when `requireAuth` set it (WP-5), else the
 * owner context of the session's role. Until WP-5 lands every session is therefore an owner, and
 * this whole module is a declaration with no visible effect — which is WP-1's acceptance.
 *
 * ── `res.locals` ─────────────────────────────────────────────────────────────────
 * Every form stamps `res.locals.teamDeclared = true` and `res.locals.teamPermission` (the key,
 * `'owner_only'` or `'personal'`) BEFORE deciding, so a refusal is attributable too. WP-5's
 * "undeclared write" detector and WP-10's activity log read them; both hook in
 * {@link markDeclared}, the one place every form passes through.
 *
 * ⚠ **Never `router.use(requirePermission(...))` in a router mounted at bare `/vendor` or
 * `/agency`** (`vendor/routes.ts`, `delivery/agency.routes.ts`, the billing and earnings
 * routers). A sub-router's `use` runs for every request that ENTERS it, matched or not, and
 * the later `/vendor/*` / `/agency/*` mounts are entered through it — exactly the trap
 * `vendor-kind.middleware.ts` documents. Declare per route there; the scan enforces it.
 *
 * Mount AFTER `requireAuth` (+ `requireRole`). Refusal: `403 AUTH_TEAM_PERMISSION_FORBIDDEN`,
 * `details: { required: <key> | 'owner' }` (`required` is on the 403 `details` allowlist).
 */

/** What a route declared. `res.locals.teamPermission` holds one of these. */
export type TeamRouteDeclaration = TeamPermissionKey | 'owner_only' | 'personal';

/** The slice of `req.auth` this module reads. Kept local so it type-checks before and after WP-5. */
interface TeamAuthView {
  role?: string;
  team?: TeamContext;
}

function authOf(req: Request): TeamAuthView | undefined {
  // A narrow cast rather than the global `Request.auth` augmentation: that augmentation lives
  // in auth.middleware.ts (only in scope where that module was loaded) and gains `team` only in
  // WP-5. Reading through this view keeps the helper correct on both sides of that change.
  return (req as Request & { auth?: TeamAuthView }).auth;
}

/**
 * The team context of this request: `req.auth.team` when present, otherwise the owner context
 * of `req.auth.role` (the neutral personal context for a non-business role).
 */
export function teamContextOf(req: Request): TeamContext {
  const auth = authOf(req);
  return auth?.team ?? ownerTeamContext(auth?.role);
}

/**
 * The single point every declaration passes through. WP-5 (undeclared-write detector) and
 * WP-10 (activity log, `res.on('finish')`) add their hook HERE, so no form can skip it.
 */
function markDeclared(res: Response, declaration: TeamRouteDeclaration): void {
  res.locals.teamDeclared = true;
  res.locals.teamPermission = declaration;
}

/** A staff session acting for a vendor or agency business; `null` for everything else. */
function staffBusinessType(req: Request): 'vendor' | 'agency' | null {
  const role = authOf(req)?.role;
  if (!isTeamBusinessType(role)) return null;
  return teamContextOf(req).isOwner ? null : role;
}

function refuse(required: string): ReturnType<typeof createAppError> {
  return createAppError(ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN, 403, undefined, { required });
}

export interface RequirePermissionOptions {
  /**
   * Answer a refused staff session with this handler INSTEAD of the 403. For the one route
   * whose consumer treats any non-2xx as a different failure: `GET /api/tracking/visible-agents`
   * answers an empty set, because geo-tracker drops a watcher on a non-2xx with a misleading
   * reason (TEAM-ACCOUNTS-PLAN § 7). The declaration (`res.locals`) is unchanged.
   */
  onRefused?: (req: Request, res: Response, next: NextFunction) => void;
  /**
   * Body fields only the OWNER may write through this route. A staff request whose body
   * carries any of them (present and not `undefined`) is refused exactly like `.ownerOnly()`
   * (`details.required = 'owner'`); one that does not is judged by the key. For a route whose
   * one body mixes business-page fields with owner-only ones — `PATCH /profile` carries payout
   * and KYC details beside the addresses and opening hours `store.edit` covers (owner decision,
   * 2026-11-27).
   */
  ownerOnlyFields?: readonly string[];
}

function touchesOwnerOnlyField(req: Request, fields: readonly string[] | undefined): boolean {
  if (!fields || fields.length === 0) return false;
  const body = req.body as Record<string, unknown> | null | undefined;
  if (!body || typeof body !== 'object') return false;
  return fields.some((field) => Object.prototype.hasOwnProperty.call(body, field) && body[field] !== undefined);
}

function permissionGuard(key: TeamPermissionKey, options: RequirePermissionOptions = {}): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    markDeclared(res, key);
    const businessType = staffBusinessType(req);
    if (businessType === null) return next();
    const team = teamContextOf(req);
    if (touchesOwnerOnlyField(req, options.ownerOnlyFields)) return next(refuse('owner'));
    // Fail closed on a key of the wrong business type, whatever the set holds.
    if (findPermission(businessType, key) !== undefined && team.permissions.has(key)) return next();
    if (options.onRefused) return options.onRefused(req, res, next);
    return next(refuse(key));
  };
}

function ownerOnlyGuard(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    markDeclared(res, 'owner_only');
    if (staffBusinessType(req) === null) return next();
    return next(refuse('owner'));
  };
}

function personalGuard(): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction) => {
    markDeclared(res, 'personal');
    return next();
  };
}

export interface RequirePermission {
  (key: TeamPermissionKey, options?: RequirePermissionOptions): RequestHandler;
  /** Never grantable: only the owner (and non-business sessions) pass. */
  ownerOnly(): RequestHandler;
  /** The person's own things. Every session passes; this only declares. */
  personal(): RequestHandler;
}

export const requirePermission: RequirePermission = Object.assign(
  (key: TeamPermissionKey, options?: RequirePermissionOptions) => permissionGuard(key, options),
  { ownerOnly: ownerOnlyGuard, personal: personalGuard },
);

import {
  OWN_WORKSPACE_ROLES,
  OwnWorkspaceRole,
  ownWorkspaceId,
  parseWorkspaceId,
  teamWorkspaceId,
} from '../../team/domain/team-context.types';

/**
 * Workspaces and the sign-in decision — the PURE half of TEAM-ACCOUNTS-PLAN § WP-5 (D-2:
 * "sign in, then choose a workspace"). No Mongo, no Express, no service imports, so `test:team`
 * drives the whole matrix offline. The gathering of facts is `services/workspace.service.ts`.
 *
 * A WORKSPACE is one place a person can act: their own profile of a role (`own:<role>`), or one
 * business they work in as staff (`team:<memberId>`). Each belongs to exactly one APP, which is
 * what decides whether switching to it is a token re-issue or a handoff to another app.
 */

export type WorkspaceApp = 'customer' | 'vendor' | 'agency' | 'agent';

/**
 * Why a listed workspace cannot be entered right now.
 *   - `suspended`          — the owner (or a downgrade, or an administrator) suspended this seat;
 *   - `business_suspended` — the vendor itself is suspended by the platform (`Vendor.status ===
 *                            'inactive'`), which refuses its owner and its staff alike.
 *   - `business_unavailable` — the OWNER's personal account is suspended (`users.status`),
 *                            which locks their staff out too until it is reinstated (owner
 *                            decision O-26). Team workspaces only: the owner cannot sign in at all.
 */
export type WorkspaceUnavailableReason = 'suspended' | 'business_suspended' | 'business_unavailable';

export interface Workspace {
  id: string;
  kind: 'own' | 'team';
  role: OwnWorkspaceRole;
  app: WorkspaceApp;
  businessId?: string;
  businessName?: string | null;
  /** A resolved `FileDetail` (or null) — typed loosely so this file imports no read model. */
  logo?: unknown;
  /** Staff only: the labels of the roles the person holds there. */
  roleLabels?: string[];
  available: boolean;
  reason?: WorkspaceUnavailableReason;
}

/** The app each workspace role lives in. The names coincide today; the function is the rule. */
export function appOfRole(role: OwnWorkspaceRole): WorkspaceApp {
  return role;
}

// ─── Facts the service gathers ──────────────────────────────────────────────────

/** The person's own profile of one role. */
export interface OwnProfileFacts {
  role: OwnWorkspaceRole;
  /** The profile document exists. */
  exists: boolean;
  /** The role was closed (ADR-A10, `closed_at` on the profile). */
  closed: boolean;
  /** Vendor only: `status === 'inactive'` (the platform's suspension). */
  businessSuspended?: boolean;
  businessId?: string | null;
  businessName?: string | null;
  logo?: unknown;
}

/** One `team_members` row of the person, with its business. */
export interface TeamRowFacts {
  memberId: string;
  businessType: 'vendor' | 'agency';
  businessId: string;
  status: string;
  businessExists: boolean;
  businessClosed: boolean;
  businessSuspended: boolean;
  /** The owner's personal account exists and is not `active` (O-26). */
  ownerUnavailable?: boolean;
  businessName?: string | null;
  logo?: unknown;
  roleLabels: string[];
}

/**
 * The person's workspaces, in a stable order: own profiles (customer, vendor, agency, agent),
 * then team rows in the order given (the service passes them oldest-joined first).
 *
 *   - an OWN workspace exists for a role the account holds (`users.roles`), whose profile exists
 *     and is not closed. A platform-suspended vendor is LISTED but unavailable — hiding it would
 *     make a closed shop look like a deleted one.
 *   - a TEAM workspace exists for every `active` or `suspended` row whose business still exists
 *     and is not closed. `invited` and `removed` rows are never listed; a suspended row is shown
 *     `available: false, reason: 'suspended'` so the person knows why they cannot enter.
 */
export function buildWorkspaceList(
  heldRoles: readonly string[],
  own: readonly OwnProfileFacts[],
  team: readonly TeamRowFacts[],
): Workspace[] {
  const held = new Set(heldRoles);
  const byRole = new Map(own.map((facts) => [facts.role, facts]));
  const list: Workspace[] = [];

  for (const role of OWN_WORKSPACE_ROLES) {
    if (!held.has(role)) continue;
    const facts = byRole.get(role);
    if (!facts || !facts.exists || facts.closed) continue;
    const business = role === 'vendor' || role === 'agency';
    const suspended = role === 'vendor' && facts.businessSuspended === true;
    list.push({
      id: ownWorkspaceId(role),
      kind: 'own',
      role,
      app: appOfRole(role),
      ...(business && facts.businessId ? { businessId: facts.businessId } : {}),
      ...(business ? { businessName: facts.businessName ?? null, logo: facts.logo ?? null } : {}),
      available: !suspended,
      ...(suspended ? { reason: 'business_suspended' as const } : {}),
    });
  }

  for (const row of team) {
    if (row.status !== 'active' && row.status !== 'suspended') continue;
    if (!row.businessExists || row.businessClosed) continue;
    const reason: WorkspaceUnavailableReason | undefined =
      row.status === 'suspended' ? 'suspended'
        : row.businessSuspended ? 'business_suspended'
          : row.ownerUnavailable ? 'business_unavailable'
            : undefined;
    list.push({
      id: teamWorkspaceId(row.memberId),
      kind: 'team',
      role: row.businessType,
      app: appOfRole(row.businessType),
      businessId: row.businessId,
      businessName: row.businessName ?? null,
      logo: row.logo ?? null,
      roleLabels: [...row.roleLabels],
      available: reason === undefined,
      ...(reason ? { reason } : {}),
    });
  }

  return list;
}

// ─── The decision ───────────────────────────────────────────────────────────────

/** Why a sign-in into a workspace is refused. Each maps to exactly one error code. */
export type WorkspaceRefusal =
  /** `403 AUTH_ROLE_NOT_FOUND { role }` — a legacy `role` the person neither holds nor works in. */
  | 'role_not_found'
  /** `403 AUTH_WORKSPACE_UNAVAILABLE` — not in the person's list, or malformed. */
  | 'unavailable'
  /** `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'suspended' }`. */
  | 'suspended'
  /** `403 AUTH_VENDOR_SUSPENDED` — the code the owner of that vendor meets too. */
  | 'business_suspended'
  /** `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'business_unavailable' }` — the owner's account is suspended (O-26). */
  | 'business_unavailable'
  /** `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'no_workspace' }` — nothing to sign in to at all. */
  | 'no_workspace'
  /**
   * `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'other_app' }` — nothing in the CALLING app, but the
   * person has workspaces in another one (O-4). The client points them at the right app.
   * Since 2026-12-23 this means a BUSINESS or agent workspace elsewhere — see `customer_only`.
   */
  | 'other_app'
  /**
   * `403 AUTH_WORKSPACE_UNAVAILABLE { hint: 'customer_only' }` — nothing in the calling business
   * app, and the person's ONLY workspace is their customer one: a shopper account, whose place is
   * the website. Split from `other_app` (owner decision 2026-12-23) because the two needed
   * different words: a former staff member made a shopper (O-24) and a person whose seats are in
   * the OTHER business app both answered `other_app`, so neither could be told the truth.
   */
  | 'customer_only';

export type WorkspaceDecision =
  /** Sign in to the person's own profile of this role — today's path, unchanged. */
  | { kind: 'own'; role: OwnWorkspaceRole }
  /** Sign in as staff, through this team workspace. */
  | { kind: 'team'; workspace: Workspace; memberId: string }
  /** Several candidates: hand out a ticket and the (possibly filtered) list. */
  | { kind: 'choose'; workspaces: Workspace[] }
  /**
   * The chosen workspace lives in ANOTHER app than the one asking (O-4): mint NO pair here — send
   * the person to that app with a handoff (a 60-second code; the agent app: a plain link).
   * Only produced when the caller named its `app`.
   */
  | { kind: 'handoff'; workspaceId: string; app: WorkspaceApp }
  /**
   * `apps` — only on `other_app` / `customer_only` (§ 2.4 D-3): the apps the person's workspaces
   * ARE in, once each, never the calling one. The service turns them into `{ app, url }`.
   */
  | { kind: 'refuse'; refusal: WorkspaceRefusal; apps?: WorkspaceApp[] };

// ─── The calling app (owner decision O-4) ───────────────────────────────────────

/**
 * Which app is asking. The vendor app shows only vendor workspaces, the agency app only agency
 * ones; the website shows all of them (O-4, TEAM-ACCOUNTS-PLAN § 2.3). ABSENT — every client
 * built before O-4 — means "no filter, no handoff": exactly the WP-5 behaviour.
 */
export const CALLING_APPS = ['vendor', 'agency', 'website'] as const;
export type CallingApp = (typeof CALLING_APPS)[number];

/** Is this workspace LISTED to this app? */
export function appListsWorkspace(app: CallingApp | undefined, workspaceApp: WorkspaceApp): boolean {
  if (app === undefined || app === 'website') return true;
  return workspaceApp === app;
}

/**
 * Can this app SIGN IN to this workspace itself, or must it hand off? The website is the
 * storefront, so the only workspace it signs into is the customer one; everything else it lists
 * is handed off to its own app. No `app` → always "same app" (WP-5 behaviour).
 */
export function appSignsInto(app: CallingApp | undefined, workspaceApp: WorkspaceApp): boolean {
  if (app === undefined) return true;
  if (app === 'website') return workspaceApp === 'customer';
  return workspaceApp === app;
}

/** The workspaces this app lists. */
export function workspacesForApp(workspaces: readonly Workspace[], app: CallingApp | undefined): Workspace[] {
  return workspaces.filter((workspace) => appListsWorkspace(app, workspace.app));
}

/**
 * Turn an entering decision into a handoff when the workspace belongs to another app. A refusal
 * stays a refusal (a suspended seat is refused here, not after a pointless redirect), and so does
 * a platform-suspended own vendor, which would only be refused on arrival.
 */
export function routeToApp(
  decision: WorkspaceDecision,
  app: CallingApp | undefined,
  workspaces: readonly Workspace[],
): WorkspaceDecision {
  if (decision.kind !== 'own' && decision.kind !== 'team') return decision;
  const workspaceId = decision.kind === 'own' ? ownWorkspaceId(decision.role) : decision.workspace.id;
  const targetApp: WorkspaceApp = decision.kind === 'own' ? appOfRole(decision.role) : decision.workspace.app;
  if (appSignsInto(app, targetApp)) return decision;
  const listed = workspaces.find((workspace) => workspace.id === workspaceId);
  if (listed && !listed.available) {
    return { kind: 'refuse', refusal: refusalOf(listed.reason) };
  }
  return { kind: 'handoff', workspaceId, app: targetApp };
}

/**
 * Owner decision O-24 — does this refused sign-in make the person a SHOPPER instead?
 *
 * A person who joined only as staff holds no role of their own (`users.roles: []`). Once their
 * last seat is gone they have nothing to sign in to, and nowhere to close the account from
 * (closure needs a customer profile). So a sign-in by someone with NO own role and NO workspace
 * at all gives them the customer role, and they land on the website as an ordinary customer who
 * can shop and close the account there.
 *
 * Only when the request asked for nothing else: no `workspaceId`, and no `role` other than
 * `customer`. A suspended seat is still LISTED, so it never reaches here — the person is told
 * about their seat, not turned into a shopper.
 */
export function becomesShopper(
  decision: WorkspaceDecision,
  heldRoles: readonly string[],
  input: { role?: string; workspaceId?: string },
): boolean {
  if (decision.kind !== 'refuse' || heldRoles.length > 0 || input.workspaceId !== undefined) return false;
  if (decision.refusal === 'no_workspace') return input.role === undefined || input.role === 'customer';
  return decision.refusal === 'role_not_found' && input.role === 'customer';
}

/**
 * Nothing in the calling app, but something elsewhere: `customer_only` when every workspace the
 * person has is the customer one (a shopper — the website is their place), else `other_app`.
 */
export function elsewhereRefusal(workspaces: readonly Workspace[]): 'customer_only' | 'other_app' {
  return workspaces.every((workspace) => workspace.app === 'customer') ? 'customer_only' : 'other_app';
}

/** The order the wrong-app refusal names apps in: the business apps first, the website last. */
const APP_ORDER: readonly WorkspaceApp[] = ['vendor', 'agency', 'agent', 'customer'];

/**
 * Where to send someone refused with `other_app` / `customer_only` (§ 2.4 D-3, owner 2026-12-24):
 * every app one of these workspaces is in, once each, never the app that is asking. A suspended
 * seat still counts — that app is where they will be told about it.
 */
export function appsElsewhere(workspaces: readonly Workspace[], app: CallingApp | undefined): WorkspaceApp[] {
  const present = new Set(workspaces.map((workspace) => workspace.app));
  return APP_ORDER.filter((candidate) => present.has(candidate) && candidate !== app);
}

/**
 * `[{ app, url }]` for the wrong-app refusal: each app's plain sign-in address (its configured base
 * URL, no code — the person signs in again there), `url: null` when that app's URL is not set.
 * `env` is passed in so the rule stays pure.
 */
export function appLinks(
  apps: readonly WorkspaceApp[],
  env: Readonly<Record<string, string | undefined>>,
): Array<{ app: WorkspaceApp; url: string | null }> {
  return apps.map((app) => ({ app, url: handoffUrl(env[APP_URL_ENV[app]], null) }));
}

/** The refusal for an unavailable listed workspace (a missing reason is the seat's own suspension). */
export function refusalOf(reason: WorkspaceUnavailableReason | undefined): WorkspaceRefusal {
  return reason === 'business_suspended' || reason === 'business_unavailable' ? reason : 'suspended';
}

/** Enter one listed workspace. An own one always "enters" — its own checks run at issue time. */
function enter(workspace: Workspace): WorkspaceDecision {
  if (workspace.kind === 'own') return { kind: 'own', role: workspace.role };
  if (!workspace.available) {
    return { kind: 'refuse', refusal: refusalOf(workspace.reason) };
  }
  const parsed = parseWorkspaceId(workspace.id);
  return parsed?.kind === 'team'
    ? { kind: 'team', workspace, memberId: parsed.memberId }
    : { kind: 'refuse', refusal: 'unavailable' };
}

/**
 * A NAMED workspace — `login` with `workspaceId`, the ticket, the switch and the handoff all come
 * through here. It must be one of the person's listed workspaces; anything else (malformed, a
 * teammate's member id, an own role whose profile is gone) is `unavailable`, never more specific.
 * `role`, when also sent, must agree with it.
 */
export function decideNamedWorkspace(
  workspaces: readonly Workspace[],
  workspaceId: unknown,
  role?: string,
): WorkspaceDecision {
  const parsed = parseWorkspaceId(workspaceId);
  if (!parsed) return { kind: 'refuse', refusal: 'unavailable' };
  const workspace = workspaces.find((candidate) => candidate.id === (
    parsed.kind === 'own' ? ownWorkspaceId(parsed.role) : teamWorkspaceId(parsed.memberId)
  ));
  if (!workspace) return { kind: 'refuse', refusal: 'unavailable' };
  if (role !== undefined && workspace.role !== role) return { kind: 'refuse', refusal: 'unavailable' };
  return enter(workspace);
}

export interface LoginDecisionInput {
  workspaces: readonly Workspace[];
  /** `users.roles`, filtered to the authenticatable ones. */
  heldRoles: readonly string[];
  role?: string;
  workspaceId?: string;
  /** The calling app (O-4). Absent → no filter and no handoff: the WP-5 matrix unchanged. */
  app?: CallingApp;
}

/**
 * The login decision matrix (TEAM-ACCOUNTS-PLAN § WP-5, the `login` row).
 *
 * | body                    | outcome                                                              |
 * |-------------------------|----------------------------------------------------------------------|
 * | `workspaceId`           | that workspace (must be listed; `role`, if sent, must agree)          |
 * | `role`, held            | the own profile of that role — EXACTLY today's legacy path            |
 * | `role`, not held        | its team workspaces: one → it; several → choose (filtered); none →   |
 * |                         | `AUTH_ROLE_NOT_FOUND`, today's answer                                 |
 * | neither, 1 workspace    | that workspace — a single-workspace person signs in as today          |
 * | neither, 2+ workspaces  | choose (all) — REPLACES today's `400 AUTH_ROLE_REQUIRED`              |
 * | neither, 0 workspaces   | `AUTH_WORKSPACE_UNAVAILABLE { hint: 'no_workspace' }`                 |
 *
 * "held" is the legacy rule unchanged: `users.roles` includes it. It does not consult the list,
 * so a legacy `role` login is byte-identical to before, including its own refusals.
 *
 * ── With `app` (O-4) ───────────────────────────────────────────────────────────
 * The COUNTS above are taken over the workspaces that app lists (`workspacesForApp`): one
 * matching → it, several → choose (filtered), none while the person has workspaces elsewhere →
 * `AUTH_WORKSPACE_UNAVAILABLE { hint: 'other_app' }`, or `{ hint: 'customer_only' }` when the
 * only thing elsewhere is their customer workspace (`elsewhereRefusal`). A NAMED workspace (`workspaceId`) and a held
 * legacy `role` are judged over everything the person has, and whatever is entered is routed by
 * `routeToApp`: another app's workspace becomes a `handoff` and no pair is minted here.
 */
export function decideLogin(input: LoginDecisionInput): WorkspaceDecision {
  const app = input.app;
  const route = (decision: WorkspaceDecision): WorkspaceDecision => routeToApp(decision, app, input.workspaces);

  if (input.workspaceId !== undefined) {
    return route(decideNamedWorkspace(input.workspaces, input.workspaceId, input.role));
  }

  const listed = workspacesForApp(input.workspaces, app);

  if (input.role !== undefined) {
    if (input.heldRoles.includes(input.role)) {
      return route({ kind: 'own', role: input.role as OwnWorkspaceRole });
    }
    const isStaffOfRole = (workspace: Workspace) => workspace.kind === 'team' && workspace.role === input.role;
    const asStaff = listed.filter(isStaffOfRole);
    if (asStaff.length === 1) return route(enter(asStaff[0]));
    if (asStaff.length > 1) return { kind: 'choose', workspaces: asStaff };
    const elsewhere = input.workspaces.filter(isStaffOfRole);
    if (elsewhere.length > 0) return { kind: 'refuse', refusal: 'other_app', apps: appsElsewhere(elsewhere, app) };
    return { kind: 'refuse', refusal: 'role_not_found' };
  }

  if (listed.length === 0) {
    if (input.workspaces.length === 0) return { kind: 'refuse', refusal: 'no_workspace' };
    return { kind: 'refuse', refusal: elsewhereRefusal(input.workspaces), apps: appsElsewhere(input.workspaces, app) };
  }
  if (listed.length === 1) return route(enter(listed[0]));
  return { kind: 'choose', workspaces: listed };
}

/** A NAMED workspace for a calling app: the ticket, the switch and login with `workspaceId`. */
export function decideNamedForApp(
  workspaces: readonly Workspace[],
  workspaceId: unknown,
  app: CallingApp | undefined,
): WorkspaceDecision {
  return routeToApp(decideNamedWorkspace(workspaces, workspaceId), app, workspaces);
}

/** The id of the workspace a session is in: its `tm`, else its own role. */
export function currentWorkspaceId(role: string, memberId: string | null | undefined): string {
  return memberId ? teamWorkspaceId(memberId) : `own:${role}`;
}

/**
 * Where a switch lands: the same app → a fresh pair here; another app → a handoff.
 * The agent app keeps its own sign-in (D-2: "agent flow unchanged"), so it is handed no code.
 */
export type SwitchPlan =
  | { kind: 'reissue' }
  | { kind: 'handoff_code'; app: WorkspaceApp }
  | { kind: 'handoff_plain'; app: 'agent' };

export function planSwitch(currentRole: string, target: Workspace): SwitchPlan {
  if (target.app === currentRole) return { kind: 'reissue' };
  if (target.app === 'agent') return { kind: 'handoff_plain', app: 'agent' };
  return { kind: 'handoff_code', app: target.app };
}

/** `<APP_URL>/auth/handoff?code=…` — null when that app's URL is not configured. */
export function handoffUrl(appUrl: string | null | undefined, code: string | null): string | null {
  if (!appUrl) return null;
  const base = appUrl.replace(/\/+$/, '');
  return code === null ? base : `${base}/auth/handoff?code=${encodeURIComponent(code)}`;
}

/** The env variable holding each app's base URL (all four already exist — `.env.example` § 6). */
export const APP_URL_ENV: Readonly<Record<WorkspaceApp, string>> = Object.freeze({
  vendor: 'VENDOR_APP_URL',
  agency: 'AGENCY_APP_URL',
  agent: 'AGENT_APP_URL',
  customer: 'STOREFRONT_URL',
});

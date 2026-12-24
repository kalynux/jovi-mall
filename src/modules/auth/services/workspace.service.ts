import { Types } from 'mongoose';
import { IUser, UserModel } from '../../users/user.model';
import { UserRepository } from '../../users/user.repository';
import { CustomerRepository } from '../../customers/customer.repository';
import { VendorRepository } from '../../vendors/vendor.repository';
import { DeliveryAgencyRepository } from '../../delivery/delivery-agency.repository';
import { AgentRepository } from '../../agents';
import { VendorModel } from '../../vendors/vendor.model';
import { DeliveryAgencyModel } from '../../delivery/delivery-agency.model';
import { StoreModel } from '../../store/models/store.model';
import { AgencyMagazinModel } from '../../magazin/models/magazin.model';
import { FileRepositoryMongo } from '../../catalog/repositories/mongo/file.repository.mongo';
import { resolveFileDetails } from '../../catalog/read-models/file-detail.resolver';
import { getStorageProvider } from '../../../core/storage';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { SUPPORTED_LANGUAGES, Language } from '../../../core/constants/languages';
import { issueTokenPair } from '../../../core/auth/token.issuer';
import { isTokenPredatingPasswordChange } from '../../../core/auth/password-epoch';
import { isSessionCapReached } from '../../../core/auth/session-cap';
import { isAuthenticatableRole } from '../auth.schemas';
import { teamMemberRepository } from '../../team/repositories/team-member.repository';
import { TeamRoleModel } from '../../team/models/team-role.model';
import { ITeamMember, SEATED_TEAM_MEMBER_STATUSES } from '../../team/models/team-member.model';
import { roleLabels } from '../../team/domain/team-presets';
import { OwnWorkspaceRole } from '../../team/domain/team-context.types';
import { staffRoleEntityView } from '../../team/domain/team-session';
import { teamSessionService, assignmentsOf, customRoleIdsOf, businessUnavailableError } from '../../team/services/team-session.service';
import {
  APP_URL_ENV,
  CallingApp,
  OwnProfileFacts,
  TeamRowFacts,
  Workspace,
  WorkspaceApp,
  WorkspaceDecision,
  appLinks,
  buildWorkspaceList,
  currentWorkspaceId,
  decideNamedForApp,
  decideNamedWorkspace,
  handoffUrl,
  planSwitch,
  workspacesForApp,
} from '../domain/workspace-decision';
import { oneTimeCodeStore } from './one-time-code.store';

/**
 * Workspaces: listing them, and signing a person into one (TEAM-ACCOUNTS-PLAN § WP-5, D-2).
 *
 * Every path that ends in a token pair for a CHOSEN workspace — the ticket, the switch, the
 * handoff, and `login` with a team workspace — goes through {@link WorkspaceService.signIn}, so
 * the rules for entering a workspace exist once. `login`'s OWN-profile path stays in
 * `AuthService.login`, byte-for-byte what it was, because that is the path every existing client
 * uses and `test:mobile-auth` pins its text.
 *
 * ⚠ `auth_time` is never stamped here. The caller passes the sign-in's (`login`: fresh, it just
 * compared a password; the ticket / handoff: the one they carry; the switch: the session's), so
 * choosing or switching a workspace can never reset the 90-day cap (Q-5, ADR-A03).
 */

export interface SignedInSession {
  user: IUser;
  role: OwnWorkspaceRole;
  /** The profile the session acts for — the business for staff, shown through `staffRoleEntityView`. */
  role_entity: unknown;
  accessToken: string;
  refreshToken: string;
  /** The team-member id behind a staff session; null for an own profile. */
  tm: string | null;
  workspaceId: string;
}

export type SwitchOutcome =
  | { kind: 'session'; session: SignedInSession }
  | { kind: 'handoff'; handoff: { app: WorkspaceApp; url: string | null } };

/** What a client is shown of a workspace (all fields are already public-safe). */
export function workspaceView(workspace: Workspace, currentId?: string): Record<string, unknown> {
  return {
    ...workspace,
    ...(currentId !== undefined ? { current: workspace.id === currentId } : {}),
  };
}

interface CustomRoleLabelRow {
  _id: Types.ObjectId;
  name: string;
  permissions: string[];
  /** `vendor:<id>` / `agency:<id>` — which business the role belongs to. */
  businessKey: string;
}

const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);

/** The business behind a team row, as the workspace list reads it. */
interface TeamBusinessFacts {
  user_id?: unknown;
  closed_at?: Date | null;
  status?: string;
  display_name?: string | null;
  preferred_language?: string;
}

export class WorkspaceService {
  private readonly userRepo = new UserRepository();
  private readonly customerRepo = new CustomerRepository();
  private readonly vendorRepo = new VendorRepository();
  private readonly agencyRepo = new DeliveryAgencyRepository();
  private readonly agentRepo = new AgentRepository();
  private readonly fileRepo = new FileRepositoryMongo();

  // ─── Listing ─────────────────────────────────────────────────────────────────

  /**
   * The person's workspaces. Queries: one per own role held (≤ 4), the team rows, then — only if
   * any — their businesses, stores / magazins, custom roles and logos, each as ONE batch query.
   */
  async listFor(user: IUser): Promise<Workspace[]> {
    const userId = String(user._id);
    const heldRoles = user.roles.filter(isAuthenticatableRole);

    const own: OwnProfileFacts[] = [];
    for (const role of heldRoles) {
      const profile = await this.ownProfile(role, userId) as
        { _id?: unknown; closed_at?: Date | null; status?: string } | null;
      own.push({
        role,
        exists: !!profile,
        closed: !!profile?.closed_at,
        businessSuspended: role === 'vendor' && profile?.status === 'inactive',
        businessId: profile?._id ? String(profile._id) : null,
      });
    }

    // Oldest seat first, ties broken by id, so the picker's order never changes between calls.
    const rows = (await teamMemberRepository.listForUser(userId, SEATED_TEAM_MEMBER_STATUSES))
      .sort((a, b) =>
        (a.joined_at?.getTime() ?? 0) - (b.joined_at?.getTime() ?? 0) || String(a._id).localeCompare(String(b._id)));

    const vendorIds = new Set<string>();
    const agencyIds = new Set<string>();
    for (const facts of own) {
      if (facts.role === 'vendor' && facts.businessId) vendorIds.add(facts.businessId);
      if (facts.role === 'agency' && facts.businessId) agencyIds.add(facts.businessId);
    }
    for (const row of rows) {
      (row.business_type === 'vendor' ? vendorIds : agencyIds).add(String(row.business_id));
    }

    const identities = await this.businessIdentities([...vendorIds], [...agencyIds]);
    const businesses = await this.teamBusinesses(rows);
    const unavailableOwners = await this.unavailableOwnersOf([...businesses.values()]);
    const customRoles = await this.customRolesOf(rows);

    for (const facts of own) {
      if ((facts.role === 'vendor' || facts.role === 'agency') && facts.businessId) {
        const identity = identities.get(`${facts.role}:${facts.businessId}`);
        facts.businessName = identity?.name ?? null;
        facts.logo = identity?.logo ?? null;
      }
    }

    const team: TeamRowFacts[] = rows.map((row) => {
      const businessType = row.business_type as 'vendor' | 'agency';
      const businessId = String(row.business_id);
      const business = businesses.get(`${businessType}:${businessId}`);
      const identity = identities.get(`${businessType}:${businessId}`);
      const language: Language = isLanguage(row.personal?.language)
        ? row.personal.language
        : isLanguage(business?.preferred_language) ? business.preferred_language : 'en';
      return {
        memberId: String(row._id),
        businessType,
        businessId,
        status: row.status,
        businessExists: !!business,
        businessClosed: !!business?.closed_at,
        businessSuspended: businessType === 'vendor' && business?.status === 'inactive',
        ownerUnavailable: !!business?.user_id && unavailableOwners.has(String(business.user_id)),
        businessName: identity?.name ?? business?.display_name ?? null,
        logo: identity?.logo ?? null,
        // Only this business's custom roles: a role id of another business names nothing here.
        roleLabels: roleLabels(
          assignmentsOf(row.roles),
          customRoles.filter((role) => role.businessKey === `${businessType}:${businessId}`),
          businessType,
          language,
        ),
      };
    });

    return buildWorkspaceList(heldRoles, own, team);
  }

  // ─── Signing in ──────────────────────────────────────────────────────────────

  /**
   * Issue a pair for a decided workspace. Applies the checks the session would meet on its first
   * request anyway — a closed role, a suspended vendor, a suspended or removed seat — so nobody is
   * handed a pair that fails on first use. `requireAuth` remains what actually enforces them.
   */
  async signIn(
    user: IUser,
    decision: Extract<WorkspaceDecision, { kind: 'own' } | { kind: 'team' }>,
    authTime: number,
  ): Promise<SignedInSession> {
    const userId = String(user._id);

    if (decision.kind === 'own') {
      const role = decision.role;
      if (!user.roles.includes(role)) {
        throw createAppError(ERROR_CODES.AUTH_ROLE_NOT_FOUND, 403, undefined, { role });
      }
      const entity = await this.ownProfile(role, userId) as { closed_at?: Date | null; status?: string } | null;
      if (!entity) throw createAppError(ERROR_CODES.AUTH_ROLE_PROFILE_NOT_FOUND, 401);
      if (entity.closed_at) throw createAppError(ERROR_CODES.AUTH_ROLE_CLOSED, 403, undefined, { role });
      if (role === 'vendor' && entity.status === 'inactive') {
        throw createAppError(ERROR_CODES.AUTH_VENDOR_SUSPENDED, 403, 'This vendor account is suspended');
      }
      const tokens = issueTokenPair(userId, role, authTime);
      return { user, role, role_entity: entity, ...tokens, tm: null, workspaceId: currentWorkspaceId(role, null) };
    }

    const role = decision.workspace.role;
    const staff = await teamSessionService.resolve(userId, role, decision.memberId);
    const business = staff.business as { closed_at?: Date | null; status?: string } | null;
    if (!business) throw createAppError(ERROR_CODES.AUTH_ROLE_PROFILE_NOT_FOUND, 401);
    if (business.closed_at) throw createAppError(ERROR_CODES.AUTH_ROLE_CLOSED, 403, undefined, { role });
    if (role === 'vendor' && business.status === 'inactive') {
      throw createAppError(ERROR_CODES.AUTH_VENDOR_SUSPENDED, 403, 'This vendor account is suspended');
    }
    const tm = staff.context.memberId as string;
    const tokens = issueTokenPair(userId, role, authTime, tm);
    return {
      user,
      role,
      role_entity: staffRoleEntityView(business),
      ...tokens,
      tm,
      workspaceId: currentWorkspaceId(role, tm),
    };
  }

  /** Map a refused decision to its error (see `WorkspaceRefusal`). Never returns. */
  refuse(decision: Extract<WorkspaceDecision, { kind: 'refuse' }>, role?: string): never {
    switch (decision.refusal) {
      case 'role_not_found':
        throw createAppError(ERROR_CODES.AUTH_ROLE_NOT_FOUND, 403, undefined, { role });
      case 'business_suspended':
        throw createAppError(ERROR_CODES.AUTH_VENDOR_SUSPENDED, 403, 'This vendor account is suspended');
      case 'business_unavailable':
        throw businessUnavailableError();
      // `hint`, not `reason`: a 403 is the `authorization` category, whose `details` reach the
      // client through a short allowlist (`core/error-detail-policy.ts`) — `hint` is on it, and
      // so is `apps`, the wrong-app refusal's `[{ app, url }]` (§ 2.4 D-3).
      case 'suspended':
        throw createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403, undefined, { hint: 'suspended' });
      case 'no_workspace':
        throw createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403, undefined, { hint: 'no_workspace' });
      case 'other_app':
        throw createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403, undefined, { hint: 'other_app', apps: appLinks(decision.apps ?? [], process.env) });
      case 'customer_only':
        throw createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403, undefined, { hint: 'customer_only', apps: appLinks(decision.apps ?? [], process.env) });
      default:
        throw createAppError(ERROR_CODES.AUTH_WORKSPACE_UNAVAILABLE, 403);
    }
  }

  /** The workspaces this calling app lists (O-4) — all of them when `app` is absent or `website`. */
  async listForApp(user: IUser, app: CallingApp | undefined): Promise<Workspace[]> {
    return workspacesForApp(await this.listFor(user), app);
  }

  /**
   * "Go to the other app": `{ app, url }` with `url = <APP_URL>/auth/handoff?code=…`, the code
   * carrying the SIGN-IN's `auth_time` and the workspace. The agent app gets its plain base URL and
   * no code (its sign-in is unchanged, D-2). With no base URL configured for that app, no code is
   * minted — a live secret nobody can be sent to — and `url` is null ("open the other app").
   */
  async handoffTo(
    user: IUser,
    target: { app: WorkspaceApp; workspaceId: string },
    authTime: number,
  ): Promise<{ app: WorkspaceApp; url: string | null }> {
    const appUrl = process.env[APP_URL_ENV[target.app]] ?? null;
    if (target.app === 'agent') return { app: target.app, url: handoffUrl(appUrl, null) };
    if (!appUrl) return { app: target.app, url: null };
    const issued = await oneTimeCodeStore.issue('handoff_code', {
      userId: String(user._id),
      authTime,
      workspaceId: target.workspaceId,
    });
    return { app: target.app, url: handoffUrl(appUrl, issued.secret) };
  }

  /** Carry out a decision about ONE named workspace: refuse, hand off, or sign in. */
  private async enterDecided(user: IUser, decision: WorkspaceDecision, authTime: number): Promise<SwitchOutcome> {
    if (decision.kind === 'refuse') this.refuse(decision);
    if (decision.kind === 'choose') this.refuse({ kind: 'refuse', refusal: 'unavailable' });
    if (decision.kind === 'handoff') {
      return { kind: 'handoff', handoff: await this.handoffTo(user, decision, authTime) };
    }
    const entering = decision as Extract<WorkspaceDecision, { kind: 'own' } | { kind: 'team' }>;
    return { kind: 'session', session: await this.signIn(user, entering, authTime) };
  }

  /**
   * Enter a NAMED workspace of this person — the shared tail of the ticket, switch and handoff.
   * With a calling `app`, another app's workspace is handed off instead (O-4); without one, it is
   * signed into here, exactly as in WP-5.
   */
  async enterNamed(user: IUser, workspaceId: unknown, authTime: number, app?: CallingApp): Promise<SwitchOutcome> {
    const decision = decideNamedForApp(await this.listFor(user), workspaceId, app);
    return await this.enterDecided(user, decision, authTime);
  }

  // ─── The three flows ─────────────────────────────────────────────────────────

  /** Mint the ticket `login` hands out with `step: 'choose_workspace'`, recording the calling app. */
  async issueTicket(user: IUser, authTime: number, app?: CallingApp): Promise<{ ticket: string; expiresIn: number }> {
    const issued = await oneTimeCodeStore.issue('workspace_ticket', { userId: String(user._id), authTime, app: app ?? null });
    return { ticket: issued.secret, expiresIn: issued.ttlSeconds };
  }

  /**
   * `POST …/workspace { ticket, workspaceId }` — spend the ticket and enter the chosen workspace,
   * as the app recorded on the ticket would (O-4): another app's workspace → a handoff.
   */
  async redeemTicket(ticket: unknown, workspaceId: unknown): Promise<SwitchOutcome> {
    const claims = await oneTimeCodeStore.consume('workspace_ticket', ticket);
    if (!claims) throw createAppError(ERROR_CODES.AUTH_WORKSPACE_TICKET_INVALID, 401);
    const user = await this.loadForRedemption(claims.userId, claims.createdAt, claims.authTime);
    return await this.enterNamed(user, workspaceId, claims.authTime, claims.app ?? undefined);
  }

  /**
   * `POST …/handoff/redeem { code }` — spend the code, sign in to the workspace it names. It is
   * redeemed BY the receiving app, so it never hands off again.
   */
  async redeemHandoff(code: unknown): Promise<SignedInSession> {
    const claims = await oneTimeCodeStore.consume('handoff_code', code);
    if (!claims) throw createAppError(ERROR_CODES.AUTH_HANDOFF_CODE_INVALID, 401);
    const user = await this.loadForRedemption(claims.userId, claims.createdAt, claims.authTime);
    const outcome = await this.enterNamed(user, claims.workspaceId, claims.authTime);
    if (outcome.kind !== 'session') this.refuse({ kind: 'refuse', refusal: 'unavailable' });
    return (outcome as Extract<SwitchOutcome, { kind: 'session' }>).session;
  }

  /**
   * `POST …/switch-workspace { workspaceId, app? }`, behind `requireAuth`. Same app → a new pair
   * with the session's `auth_time`; another app → a handoff link carrying a 60-second code (the
   * agent app: a plain link, no code — its sign-in is unchanged). The current session is left as
   * it is on a handoff: this app keeps working until the person signs out of it.
   *
   * "Same app" is the CALLING app when the client names one (O-4 — the website signs in only to
   * the customer workspace), and the current session's role when it does not (WP-5).
   */
  async switchWorkspace(
    user: IUser,
    currentRole: string,
    authTime: number,
    workspaceId: unknown,
    app?: CallingApp,
  ): Promise<SwitchOutcome> {
    if (app !== undefined) return await this.enterNamed(user, workspaceId, authTime, app);

    const workspaces = await this.listFor(user);
    const decision = decideNamedWorkspace(workspaces, workspaceId);
    if (decision.kind === 'refuse') this.refuse(decision);
    if (decision.kind === 'choose') this.refuse({ kind: 'refuse', refusal: 'unavailable' });
    const entering = decision as Extract<WorkspaceDecision, { kind: 'own' } | { kind: 'team' }>;
    const target = workspaces.find((workspace) => workspace.id === String(workspaceId)) as Workspace;

    const plan = planSwitch(currentRole, target);
    if (plan.kind === 'reissue') {
      return { kind: 'session', session: await this.signIn(user, entering, authTime) };
    }
    return { kind: 'handoff', handoff: await this.handoffTo(user, { app: plan.app, workspaceId: target.id }, authTime) };
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  /**
   * The account gates a redeemed secret must still pass. A ticket or code is a pointer with a
   * deadline, never a snapshot: a suspension, a closure or a password change inside its few
   * minutes must be visible at redemption. Same codes as `rotateRefreshToken`.
   */
  private async loadForRedemption(userId: string, mintedAt: Date, authTime: number): Promise<IUser> {
    const user = await this.userRepo.findById(userId);
    if (!user) throw createAppError(ERROR_CODES.AUTH_USER_NOT_FOUND, 401);
    if (user.status === 'closed') throw createAppError(ERROR_CODES.AUTH_ACCOUNT_CLOSED, 403);
    if (user.status !== 'active') {
      throw createAppError(ERROR_CODES.AUTH_ACCOUNT_SUSPENDED, 403, 'This account is suspended');
    }
    if (isTokenPredatingPasswordChange(Math.floor(mintedAt.getTime() / 1000), user.password_changed_at)) {
      throw createAppError(ERROR_CODES.AUTH_PASSWORD_CHANGED, 401);
    }
    if (isSessionCapReached({ auth_time: authTime })) {
      throw createAppError(ERROR_CODES.AUTH_SESSION_CAP_REACHED, 401);
    }
    return user;
  }

  private async ownProfile(role: string, userId: string): Promise<unknown | null> {
    if (role === 'customer') return await this.customerRepo.findByUserId(userId);
    if (role === 'vendor') return await this.vendorRepo.findByUserId(userId);
    if (role === 'agency') return await this.agencyRepo.findByUserId(userId);
    if (role === 'agent') return await this.agentRepo.findByUserId(userId);
    return null;
  }

  /** The businesses behind the team rows, keyed `vendor:<id>` / `agency:<id>`. Two batch queries. */
  private async teamBusinesses(rows: ITeamMember[]): Promise<Map<string, TeamBusinessFacts>> {
    const vendorIds = rows.filter((row) => row.business_type === 'vendor').map((row) => row.business_id);
    const agencyIds = rows.filter((row) => row.business_type === 'agency').map((row) => row.business_id);
    const out = new Map<string, TeamBusinessFacts>();
    const fields = '_id user_id closed_at status display_name preferred_language';
    if (vendorIds.length > 0) {
      for (const vendor of await VendorModel.find({ _id: { $in: vendorIds } }).select(fields).lean()) {
        out.set(`vendor:${String(vendor._id)}`, vendor as never);
      }
    }
    if (agencyIds.length > 0) {
      for (const agency of await DeliveryAgencyModel.find({ _id: { $in: agencyIds } }).select(fields).lean()) {
        out.set(`agency:${String(agency._id)}`, agency as never);
      }
    }
    return out;
  }

  /**
   * The owners (`users._id`) of these businesses whose personal account exists and is not
   * `active` — ONE query. Their staff see the workspace as `business_unavailable` (O-26).
   */
  private async unavailableOwnersOf(businesses: TeamBusinessFacts[]): Promise<Set<string>> {
    const ownerIds = [...new Set(businesses.map((b) => b.user_id).filter(Boolean).map(String))];
    if (ownerIds.length === 0) return new Set();
    const owners = await UserModel.find({ _id: { $in: ownerIds }, status: { $ne: 'active' } }).select('_id').lean();
    return new Set(owners.map((owner) => String(owner._id)));
  }

  /** The custom roles named by any of the rows — ONE query, for their labels. */
  private async customRolesOf(rows: ITeamMember[]): Promise<CustomRoleLabelRow[]> {
    const ids = [...new Set(rows.flatMap((row) => customRoleIdsOf(row.roles)))]
      .filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) return [];
    const found = await TeamRoleModel.find({ _id: { $in: ids } })
      .select('_id name permissions business_type business_id')
      .lean();
    return found.map((role) => ({
      _id: role._id,
      name: role.name,
      permissions: role.permissions,
      businessKey: `${role.business_type}:${String(role.business_id)}`,
    }));
  }

  /**
   * Business name and logo — the Store for a vendor, the Magazin for an agency (the business
   * identity lives there, never on the account document). Keyed `vendor:<id>` / `agency:<id>`.
   */
  private async businessIdentities(vendorIds: string[], agencyIds: string[]): Promise<Map<string, { name: string | null; logo: unknown }>> {
    const out = new Map<string, { name: string | null; logo: unknown }>();
    const rows: Array<{ key: string; name: string | null; logoId: string | null }> = [];
    if (vendorIds.length > 0) {
      for (const store of await StoreModel.find({ vendor_id: { $in: vendorIds } }).select('vendor_id name logo_file_id').lean()) {
        rows.push({ key: `vendor:${String(store.vendor_id)}`, name: store.name ?? null, logoId: store.logo_file_id ? String(store.logo_file_id) : null });
      }
    }
    if (agencyIds.length > 0) {
      for (const magazin of await AgencyMagazinModel.find({ agency_id: { $in: agencyIds } }).select('agency_id name logo_file_id').lean()) {
        rows.push({ key: `agency:${String(magazin.agency_id)}`, name: magazin.name ?? null, logoId: magazin.logo_file_id ? String(magazin.logo_file_id) : null });
      }
    }
    if (rows.length === 0) return out;
    const logos = await resolveFileDetails(rows.map((row) => row.logoId), this.fileRepo, getStorageProvider());
    for (const row of rows) {
      out.set(row.key, { name: row.name, logo: (row.logoId && logos.get(row.logoId)) || null });
    }
    return out;
  }
}

export const workspaceService = new WorkspaceService();

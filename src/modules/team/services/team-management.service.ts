import { ClientSession, Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { Language } from '../../../core/constants/languages';
import { transactionManager } from '../../../core/database/transaction.manager';
import { actorStamp, actorStampOrCleared } from '../../../core/types/actor-source.types';
import { EntitlementService } from '../../billing/services/entitlement.service';
import { RoleClosureRequestRepository } from '../../role-closure/repositories/role-closure-request.repository';
import { UserModel } from '../../users/user.model';
import { ITeamMember, TeamMemberModel } from '../models/team-member.model';
import { ITeamRole, TeamRoleModel, teamRoleNameKey } from '../models/team-role.model';
import { teamMemberRepository } from '../repositories/team-member.repository';
import { teamMemberEventRepository } from '../repositories/team-member-event.repository';
import { TeamMemberEventType } from '../models/team-member-event.model';
import { emitViewerRevoked } from '../events/viewer-revoked.emitter';
import { TeamBusinessType, TeamVendorKind } from '../domain/team-permission.catalog';
import { roleLabels } from '../domain/team-presets';
import {
  CustomRoleFacts,
  RoleAssignmentInput,
  customRoleContentViolation,
  extraTopicsViolation,
  losesTrackingView,
  permissionCatalogView,
  permissionsOfAssignments,
  presetViews,
  roleAssignmentViolation,
  toStoredRoles,
} from '../domain/team-assignment';
import { ScopeInput, scopeViolation, toStoredScope } from '../domain/team-location-catalog';
import {
  InviteChannel,
  MAX_INVITE_RESENDS,
  canReinstateWithin,
  canTakeSeat,
  generateInviteToken,
  hashInviteToken,
  inviteExpiry,
  isInvitationLive,
  isOwnAddress,
  loginFieldFor,
  normalizeInviteAddress,
  ownerReinstateVerdict,
} from '../domain/team-invitation';
import { MemberView, assignmentsFromRow, eventSnapshot, memberView } from '../domain/team-member-view';
import {
  AdminTeamActor,
  adminActorRef,
  adminReinstateVerdict,
  removalReasonOf,
  revocationReasonOf,
  suspensionReasonOf,
} from '../domain/team-admin';
import { teamWhatsAppInvitesEnabled } from '../config/team.config';
import { teamLocationsService } from './team-locations.service';
import { businessIdentity, peopleFacts, personLanguage, personName } from './team-people';
import { deliverInvitation } from './team-invitation-delivery';
import { casMissError, isDuplicateKey, publishSeatFreed, violationError } from './team-write-helpers';

/**
 * The OWNER's team verbs (TEAM-ACCOUNTS-PLAN § WP-4): members, seats, locations, permissions,
 * custom roles, invitations, and the member transitions.
 *
 * ── Three rules every write here keeps ──────────────────────────────────────────
 *   1. ONE transaction per write, and its `team_member_events` row is written INSIDE it
 *      (`teamMemberEventRepository.record(…, session)` — array-form create). History and access
 *      cannot disagree.
 *   2. Every status transition is a COMPARE-AND-SET on the status it starts from
 *      (`findOneAndUpdate({ _id, …business, status: <from> })`). A miss is
 *      `409 TEAM_MEMBER_STATUS_CONFLICT` with `details.status` — never a silent overwrite.
 *   3. An agency member losing the live map (suspended, removed, or no longer holding
 *      `tracking.view`) calls `emitViewerRevoked` in the same transaction (D-10). A freed seat
 *      publishes `quota.capacity_freed` AFTER the commit.
 *
 * The owner context comes from `req.auth` (an owner session — every route is `ownerOnly()`), never
 * from a body.
 */

export interface TeamOwnerContext {
  businessType: TeamBusinessType;
  businessId: string;
  ownerUserId: string;
  ownerLogin: { login_email?: string | null; login_phone?: string | null };
  vendorKind: TeamVendorKind | null;
}

export interface InviteInput {
  channel: InviteChannel;
  address: string;
  roles: RoleAssignmentInput[];
  scope: ScopeInput;
  extraTopics?: string[];
}

export interface MemberPatchInput {
  roles?: RoleAssignmentInput[];
  scope?: ScopeInput;
  extraTopics?: string[];
}

const entitlements = new EntitlementService();
const closures = new RoleClosureRequestRepository();

const businessFilter = (ctx: TeamOwnerContext) => ({
  business_type: ctx.businessType,
  business_id: new Types.ObjectId(ctx.businessId),
});

const customFacts = (rows: ITeamRole[]): CustomRoleFacts[] =>
  rows.map((role) => ({ id: String(role._id), name: role.name, permissions: role.permissions }));

export class TeamManagementService {
  // ─── Reads ───────────────────────────────────────────────────────────────────

  async listMembers(
    ctx: TeamOwnerContext,
    query: { status?: string; page: number; limit: number; lang?: Language },
  ): Promise<{ rows: MemberView[]; total: number }> {
    const filter: Record<string, unknown> = { ...businessFilter(ctx) };
    if (query.status) filter.status = query.status;
    const [rows, total] = await Promise.all([
      TeamMemberModel.find(filter)
        .sort({ created_at: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean<ITeamMember[]>(),
      TeamMemberModel.countDocuments(filter),
    ]);
    return { rows: await this.views(ctx, rows, query.lang), total };
  }

  async seats(ctx: TeamOwnerContext): Promise<{ used: number; members: number; pendingInvites: number; limit: number }> {
    const [usage, limit] = await Promise.all([
      teamMemberRepository.countSeats(ctx.businessType, ctx.businessId, new Date()),
      this.seatLimit(ctx),
    ]);
    return { used: usage.used, members: usage.members, pendingInvites: usage.pendingInvites, limit };
  }

  async locations(ctx: TeamOwnerContext) {
    return await teamLocationsService.catalogFor(ctx.businessType, ctx.businessId);
  }

  permissions(ctx: TeamOwnerContext) {
    return permissionCatalogView(ctx.businessType, ctx.vendorKind);
  }

  async listRoles(ctx: TeamOwnerContext) {
    const custom = await TeamRoleModel.find(businessFilter(ctx)).sort({ name_key: 1 }).lean<ITeamRole[]>();
    const counts = custom.length
      ? await TeamMemberModel.aggregate<{ _id: Types.ObjectId; n: number }>([
        { $match: { ...businessFilter(ctx), status: { $ne: 'removed' }, 'roles.kind': 'custom' } },
        { $unwind: '$roles' },
        { $match: { 'roles.kind': 'custom' } },
        { $group: { _id: '$roles.role_id', n: { $sum: 1 } } },
      ])
      : [];
    const countOf = new Map(counts.map((row) => [String(row._id), row.n]));
    return {
      presets: presetViews(ctx.businessType, ctx.vendorKind),
      custom: custom.map((role) => this.roleView(role, countOf.get(String(role._id)) ?? 0)),
    };
  }

  // ─── Custom roles ────────────────────────────────────────────────────────────

  async createRole(ctx: TeamOwnerContext, input: { name: string; description?: string | null; permissions: string[] }) {
    const violation = customRoleContentViolation(ctx.businessType, input.permissions);
    if (violation) throw violationError(violation);
    const nameKey = teamRoleNameKey(input.name);
    if (await TeamRoleModel.exists({ ...businessFilter(ctx), name_key: nameKey })) {
      throw createAppError(ERROR_CODES.TEAM_ROLE_NAME_TAKEN, 409);
    }
    const actor = await this.actor(ctx);
    try {
      const role = await transactionManager.runInTransactionWithRetry(async (session) => {
        const [created] = await TeamRoleModel.create([{
          ...businessFilter(ctx),
          name: input.name.trim(),
          name_key: nameKey,
          description: input.description?.trim() || null,
          permissions: [...new Set(input.permissions)],
          created_by_user_id: new Types.ObjectId(ctx.ownerUserId),
        }], { session });
        await this.record(ctx, null, 'role_created', actor, null, this.roleSnapshot(created), session);
        return created;
      });
      return this.roleView(role, 0);
    } catch (error) {
      if (isDuplicateKey(error)) throw createAppError(ERROR_CODES.TEAM_ROLE_NAME_TAKEN, 409);
      throw error;
    }
  }

  async updateRole(
    ctx: TeamOwnerContext,
    roleId: string,
    input: { name?: string; description?: string | null; permissions?: string[] },
  ) {
    const role = await this.requireRole(ctx, roleId);
    if (input.permissions) {
      const violation = customRoleContentViolation(ctx.businessType, input.permissions);
      if (violation) throw violationError(violation);
    }
    const nameKey = input.name !== undefined ? teamRoleNameKey(input.name) : role.name_key;
    if (nameKey !== role.name_key && await TeamRoleModel.exists({ ...businessFilter(ctx), name_key: nameKey, _id: { $ne: role._id } })) {
      throw createAppError(ERROR_CODES.TEAM_ROLE_NAME_TAKEN, 409);
    }
    const nextPermissions = input.permissions ? [...new Set(input.permissions)] : role.permissions;
    const actor = await this.actor(ctx);

    try {
      const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
        const next = await TeamRoleModel.findOneAndUpdate(
          { _id: role._id, ...businessFilter(ctx), updated_at: role.updated_at },
          {
            $set: {
              ...(input.name !== undefined ? { name: input.name.trim(), name_key: nameKey } : {}),
              ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
              permissions: nextPermissions,
            },
          },
          { new: true, session },
        );
        if (!next) throw createAppError(ERROR_CODES.TEAM_MEMBER_STATUS_CONFLICT, 409, 'This role changed meanwhile. Refresh and try again', { status: 'changed' });
        await this.record(ctx, null, 'role_updated', actor, this.roleSnapshot(role), this.roleSnapshot(next), session);
        // D-10: an agency member whose ONLY path to the live map was this role loses it now.
        if (ctx.businessType === 'agency') await this.revokeLostTrackingForRole(ctx, role, next, session);
        return next;
      });
      const inUse = await TeamMemberModel.countDocuments({ ...businessFilter(ctx), status: { $ne: 'removed' }, roles: { $elemMatch: { kind: 'custom', role_id: role._id } } });
      return this.roleView(updated, inUse);
    } catch (error) {
      if (isDuplicateKey(error)) throw createAppError(ERROR_CODES.TEAM_ROLE_NAME_TAKEN, 409);
      throw error;
    }
  }

  async deleteRole(ctx: TeamOwnerContext, roleId: string): Promise<void> {
    const role = await this.requireRole(ctx, roleId);
    const actor = await this.actor(ctx);
    await transactionManager.runInTransactionWithRetry(async (session) => {
      const members = await TeamMemberModel.countDocuments({
        ...businessFilter(ctx),
        status: { $ne: 'removed' },
        roles: { $elemMatch: { kind: 'custom', role_id: role._id } },
      }).session(session);
      if (members > 0) throw createAppError(ERROR_CODES.TEAM_ROLE_IN_USE, 409, undefined, { members });
      const gone = await TeamRoleModel.deleteOne({ _id: role._id, ...businessFilter(ctx) }, { session });
      if (gone.deletedCount !== 1) throw createAppError(ERROR_CODES.TEAM_ROLE_NOT_FOUND, 404);
      await this.record(ctx, null, 'role_deleted', actor, this.roleSnapshot(role), null, session);
    });
  }

  // ─── Invitations ─────────────────────────────────────────────────────────────

  async invite(ctx: TeamOwnerContext, input: InviteInput): Promise<{ member: MemberView; delivery: 'sent' | 'failed' }> {
    // ⛔ Gate FIRST: while WhatsApp invitations are off, nothing is validated, written or sent.
    if (input.channel === 'whatsapp' && !teamWhatsAppInvitesEnabled()) {
      throw createAppError(ERROR_CODES.TEAM_WHATSAPP_INVITE_UNAVAILABLE, 422);
    }
    await this.assertNoPendingClosure(ctx);

    const address = normalizeInviteAddress(input.channel, input.address);
    if (!address) {
      throw createAppError(ERROR_CODES.VALIDATION_ERROR, 400, input.channel === 'email'
        ? 'The address must be a valid email address'
        : 'The number must be a valid phone number in international format (E.164)', { field: 'address' });
    }
    if (isOwnAddress(input.channel, address, ctx.ownerLogin)) {
      throw createAppError(ERROR_CODES.TEAM_CANNOT_INVITE_SELF, 422);
    }

    const customRoles = await this.validateAssignments(ctx, input.roles, input.scope, input.extraTopics ?? []);

    // An existing seat of whoever holds that address (`TEAM_ALREADY_MEMBER`). Live invitations to
    // the same address are refused by the same code below, and by the partial unique index.
    const holder = await UserModel.findOne({ [loginFieldFor(input.channel)]: address }).select('_id').lean<{ _id: Types.ObjectId }>();
    if (holder && String(holder._id) === ctx.ownerUserId) throw createAppError(ERROR_CODES.TEAM_CANNOT_INVITE_SELF, 422);
    if (holder && await teamMemberRepository.findSeat(ctx.businessType, ctx.businessId, String(holder._id))) {
      throw createAppError(ERROR_CODES.TEAM_ALREADY_MEMBER, 409);
    }

    const now = new Date();
    const limit = await this.seatLimit(ctx);
    const token = generateInviteToken();
    const actor = await this.actor(ctx);

    let created: ITeamMember;
    try {
      created = await transactionManager.runInTransactionWithRetry(async (session) => {
        const live = await TeamMemberModel.findOne({
          ...businessFilter(ctx), 'invite.address': address, status: 'invited', 'invite.expires_at': { $gt: now },
        }).session(session).select('_id');
        if (live) throw createAppError(ERROR_CODES.TEAM_ALREADY_MEMBER, 409);

        // An EXPIRED invitation to the same address still says `invited`, and the partial unique
        // index (one invitation per address) would refuse the new row. Retire it first.
        const stale = await TeamMemberModel.findOneAndUpdate(
          { ...businessFilter(ctx), 'invite.address': address, status: 'invited', 'invite.expires_at': { $lte: now } },
          {
            $set: {
              status: 'removed', 'invite.token_hash': null, ended_at: now, ended_reason: 'invite_revoked',
              ended_note: 'expired', ...actorStamp('ended_by', actor),
            },
            $unset: { is_member: 1 },
          },
          { new: true, session },
        );
        if (stale) {
          await this.record(ctx, stale._id, 'invite_revoked', actor, { status: 'invited' }, { status: 'removed', reason: 'expired' }, session);
        }

        const usage = await teamMemberRepository.countSeats(ctx.businessType, ctx.businessId, now, session);
        if (!canTakeSeat(usage.used, limit)) {
          throw createAppError(ERROR_CODES.TEAM_SEAT_LIMIT_REACHED, 409, undefined, { limit, used: usage.used });
        }

        const [row] = await TeamMemberModel.create([{
          ...businessFilter(ctx),
          user_id: null,
          status: 'invited',
          roles: toStoredRoles(input.roles),
          extra_topics: [...new Set(input.extraTopics ?? [])],
          scope: toStoredScope(input.scope),
          invite: {
            channel: input.channel,
            address,
            token_hash: hashInviteToken(token),
            expires_at: inviteExpiry(now),
            sent_at: now,
            resend_count: 0,
            invited_by_user_id: new Types.ObjectId(ctx.ownerUserId),
          },
        }], { session });
        await this.record(ctx, row._id, 'invited', actor, null, { ...eventSnapshot(row), channel: input.channel }, session);
        return row;
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw createAppError(ERROR_CODES.TEAM_ALREADY_MEMBER, 409);
      throw error;
    }

    const delivery = await this.send(ctx, created, token, customRoles, holder ? String(holder._id) : null, actor.name ?? null);
    const [view] = await this.views(ctx, [created.toObject() as ITeamMember]);
    return { member: view, delivery };
  }

  /** Resend: a NEW token (the old link dies), a fresh 7 days, at most five times. */
  async resend(ctx: TeamOwnerContext, memberId: string): Promise<{ member: MemberView; delivery: 'sent' | 'failed' }> {
    const row = await this.requireMember(ctx, memberId);
    if (row.status !== 'invited') throw await casMissError(ctx.businessType, ctx.businessId, memberId);
    if ((row.invite?.resend_count ?? 0) >= MAX_INVITE_RESENDS) {
      throw createAppError(ERROR_CODES.TEAM_INVITE_RESEND_LIMIT_REACHED, 409, undefined, { limit: MAX_INVITE_RESENDS });
    }
    if (row.invite.channel === 'whatsapp' && !teamWhatsAppInvitesEnabled()) {
      throw createAppError(ERROR_CODES.TEAM_WHATSAPP_INVITE_UNAVAILABLE, 422);
    }
    await this.assertNoPendingClosure(ctx);

    const now = new Date();
    // A LIVE invitation already holds its seat. An expired one does not, so reviving it takes one.
    const limit = isInvitationLive(row, now) ? null : await this.seatLimit(ctx);
    const token = generateInviteToken();
    const actor = await this.actor(ctx);

    const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
      if (limit !== null) {
        const usage = await teamMemberRepository.countSeats(ctx.businessType, ctx.businessId, now, session);
        if (!canTakeSeat(usage.used, limit)) {
          throw createAppError(ERROR_CODES.TEAM_SEAT_LIMIT_REACHED, 409, undefined, { limit, used: usage.used });
        }
      }
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: row._id, ...businessFilter(ctx), status: 'invited', 'invite.resend_count': { $lt: MAX_INVITE_RESENDS } },
        {
          $set: { 'invite.token_hash': hashInviteToken(token), 'invite.expires_at': inviteExpiry(now), 'invite.sent_at': now },
          $inc: { 'invite.resend_count': 1 },
        },
        { new: true, session },
      );
      if (!next) throw await casMissError(ctx.businessType, ctx.businessId, memberId);
      await this.record(ctx, next._id, 'invite_resent', actor, { resend_count: row.invite.resend_count ?? 0 }, { resend_count: next.invite.resend_count }, session);
      return next;
    });

    const customRoles = await this.customRolesOf(ctx, updated);
    const holder = await UserModel.findOne({ [loginFieldFor(updated.invite.channel)]: updated.invite.address }).select('_id').lean<{ _id: Types.ObjectId }>();
    const delivery = await this.send(ctx, updated, token, customRoles, holder ? String(holder._id) : null, actor.name ?? null);
    const [view] = await this.views(ctx, [updated.toObject() as ITeamMember]);
    return { member: view, delivery };
  }

  async revoke(ctx: TeamOwnerContext, memberId: string): Promise<MemberView> {
    await this.requireMember(ctx, memberId);
    const actor = await this.actor(ctx);
    const now = new Date();
    const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: memberId, ...businessFilter(ctx), status: 'invited' },
        {
          $set: { status: 'removed', 'invite.token_hash': null, ended_at: now, ended_reason: 'invite_revoked', ended_note: null, ...actorStamp('ended_by', actor) },
          $unset: { is_member: 1 },
        },
        { new: true, session },
      );
      if (!next) throw await casMissError(ctx.businessType, ctx.businessId, memberId);
      await this.record(ctx, next._id, 'invite_revoked', actor, { status: 'invited' }, { status: 'removed' }, session);
      return next;
    });
    publishSeatFreed(ctx.businessType, ctx.businessId);
    const [view] = await this.views(ctx, [updated.toObject() as ITeamMember]);
    return view;
  }

  // ─── Members ─────────────────────────────────────────────────────────────────

  async updateMember(ctx: TeamOwnerContext, memberId: string, input: MemberPatchInput): Promise<MemberView> {
    const row = await this.requireMember(ctx, memberId);
    if (!['invited', 'active', 'suspended'].includes(row.status)) {
      throw await casMissError(ctx.businessType, ctx.businessId, memberId);
    }
    const nextRoles = input.roles ?? null;
    const nextScope = input.scope ?? null;
    const nextTopics = input.extraTopics ?? null;
    await this.validateAssignments(
      ctx,
      nextRoles ?? this.inputRolesOf(row),
      nextScope ?? { all: true },
      nextTopics ?? [],
      { scope: nextScope !== null, topics: nextTopics !== null },
    );

    const before = eventSnapshot(row);
    const set: Record<string, unknown> = {};
    if (nextRoles) set.roles = toStoredRoles(nextRoles);
    if (nextScope) set.scope = toStoredScope(nextScope);
    if (nextTopics) set.extra_topics = [...new Set(nextTopics)];

    // D-10 — the permissions before and after, for the tracking.view check.
    const allCustom = await this.customRolesOf(ctx, row, nextRoles ?? []);
    const permsBefore = permissionsOfAssignments(ctx.businessType, assignmentsFromRow(row), customFacts(allCustom), ctx.vendorKind);
    const permsAfter = nextRoles
      ? permissionsOfAssignments(ctx.businessType, toStoredRoles(nextRoles), customFacts(allCustom), ctx.vendorKind)
      : permsBefore;

    const actor = await this.actor(ctx);
    const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
      // CAS on the status AND the version read: two owners' tabs must not silently overwrite.
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: row._id, ...businessFilter(ctx), status: row.status, updated_at: row.updated_at },
        { $set: set },
        { new: true, session },
      );
      if (!next) throw await casMissError(ctx.businessType, ctx.businessId, memberId);
      const after = eventSnapshot(next);
      if (nextRoles && JSON.stringify(before.roles) !== JSON.stringify(after.roles)) {
        await this.record(ctx, next._id, 'roles_changed', actor, { roles: before.roles }, { roles: after.roles }, session);
      }
      if (nextScope && JSON.stringify(before.scope) !== JSON.stringify(after.scope)) {
        await this.record(ctx, next._id, 'scope_changed', actor, { scope: before.scope }, { scope: after.scope }, session);
      }
      if (nextTopics && JSON.stringify(before.extra_topics) !== JSON.stringify(after.extra_topics)) {
        await this.record(ctx, next._id, 'topics_changed', actor, { extra_topics: before.extra_topics }, { extra_topics: after.extra_topics }, session);
      }
      if (next.user_id && losesTrackingView(ctx.businessType, permsBefore, permsAfter)) {
        await emitViewerRevoked({
          agencyId: ctx.businessId, viewerUserId: String(next.user_id), viewerTeamMemberId: String(next._id), reason: 'role_changed',
        }, session);
      }
      return next;
    });
    const [view] = await this.views(ctx, [updated.toObject() as ITeamMember]);
    return view;
  }

  /**
   * `admin` (WP-12) — the same transition performed by a wi-admin administrator: the suspension
   * reason becomes `admin`, the stamp and the event carry `source: 'admin'`. Omitted = the owner.
   */
  async suspend(ctx: TeamOwnerContext, memberId: string, reason: string | null, admin?: AdminTeamActor): Promise<MemberView> {
    await this.requireMember(ctx, memberId);
    const by = admin ? 'admin' : 'owner';
    const suspendedReason = suspensionReasonOf(by);
    const actor = admin ? adminActorRef(admin) : await this.actor(ctx);
    const now = new Date();
    const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: memberId, ...businessFilter(ctx), status: 'active' },
        { $set: { status: 'suspended', is_member: true, suspended_at: now, suspended_reason: suspendedReason, ...actorStamp('suspended_by', actor) } },
        { new: true, session },
      );
      if (!next) throw await casMissError(ctx.businessType, ctx.businessId, memberId);
      await this.record(ctx, next._id, 'suspended', actor, { status: 'active' }, { status: 'suspended', reason: suspendedReason, note: reason }, session);
      if (ctx.businessType === 'agency' && next.user_id) {
        await emitViewerRevoked({ agencyId: ctx.businessId, viewerUserId: String(next.user_id), viewerTeamMemberId: String(next._id), reason: revocationReasonOf(by, 'suspend') }, session);
      }
      return next;
    });
    const [view] = await this.views(ctx, [updated.toObject() as ITeamMember]);
    return view;
  }

  /**
   * Lift the OWNER's own suspension. A plan-quota or administrator suspension is not the owner's to
   * lift (`409 TEAM_MEMBER_STATUS_CONFLICT`, `details: { status, suspendedReason }`), and coming back
   * must fit the plan (`409 TEAM_SEAT_LIMIT_REACHED`).
   *
   * `admin` (WP-12) mirrors it for a wi-admin administrator: ONLY an administrator's suspension
   * (`adminReinstateVerdict`), the same seat rule, and `note` (the administrator's reason) on the
   * event. Omitted = the owner, unchanged.
   */
  async reinstate(ctx: TeamOwnerContext, memberId: string, admin?: AdminTeamActor, note: string | null = null): Promise<MemberView> {
    const row = await this.requireMember(ctx, memberId);
    const liftedReason = suspensionReasonOf(admin ? 'admin' : 'owner');
    const verdict = admin ? adminReinstateVerdict(row) : ownerReinstateVerdict(row);
    if (!verdict.ok) {
      throw createAppError(ERROR_CODES.TEAM_MEMBER_STATUS_CONFLICT, 409, verdict.status === 'suspended'
        ? (admin
          ? 'This suspension was not made by an administrator, so it cannot be lifted here'
          : 'This suspension was not made by you, so it cannot be lifted here')
        : undefined, {
        status: verdict.status,
        ...(verdict.status === 'suspended' ? { suspendedReason: verdict.suspendedReason } : {}),
      });
    }
    const limit = await this.seatLimit(ctx);
    const actor = admin ? adminActorRef(admin) : await this.actor(ctx);
    const now = new Date();
    const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
      const usage = await teamMemberRepository.countSeats(ctx.businessType, ctx.businessId, now, session);
      if (!canReinstateWithin(usage.used, limit)) {
        throw createAppError(ERROR_CODES.TEAM_SEAT_LIMIT_REACHED, 409, undefined, { limit, used: usage.used });
      }
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: memberId, ...businessFilter(ctx), status: 'suspended', suspended_reason: liftedReason },
        { $set: { status: 'active', is_member: true, suspended_at: null, suspended_reason: null, ...actorStampOrCleared('suspended_by', null) } },
        { new: true, session },
      );
      if (!next) throw await casMissError(ctx.businessType, ctx.businessId, memberId);
      await this.record(ctx, next._id, 'reinstated', actor, { status: 'suspended', reason: liftedReason }, admin ? { status: 'active', note } : { status: 'active' }, session);
      return next;
    });
    const [view] = await this.views(ctx, [updated.toObject() as ITeamMember]);
    return view;
  }

  /** `admin` (WP-12): the same removal by a wi-admin administrator — `ended_reason: 'admin_removed'`. */
  async remove(ctx: TeamOwnerContext, memberId: string, reason: string | null, admin?: AdminTeamActor): Promise<MemberView> {
    await this.requireMember(ctx, memberId);
    const by = admin ? 'admin' : 'owner';
    const endedReason = removalReasonOf(by);
    const actor = admin ? adminActorRef(admin) : await this.actor(ctx);
    const now = new Date();
    const updated = await transactionManager.runInTransactionWithRetry(async (session) => {
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: memberId, ...businessFilter(ctx), status: { $in: ['active', 'suspended'] } },
        {
          $set: { status: 'removed', ended_at: now, ended_reason: endedReason, ended_note: reason, ...actorStamp('ended_by', actor) },
          $unset: { is_member: 1 },
        },
        { new: false, session },
      );
      if (!next) throw await casMissError(ctx.businessType, ctx.businessId, memberId);
      await this.record(ctx, next._id, 'removed', actor, { status: next.status }, { status: 'removed', reason: endedReason, note: reason }, session);
      if (ctx.businessType === 'agency' && next.user_id) {
        await emitViewerRevoked({ agencyId: ctx.businessId, viewerUserId: String(next.user_id), viewerTeamMemberId: String(next._id), reason: revocationReasonOf(by, 'remove') }, session);
      }
      return await TeamMemberModel.findById(next._id).session(session);
    });
    publishSeatFreed(ctx.businessType, ctx.businessId);
    const [view] = await this.views(ctx, [(updated as ITeamMember).toObject() as ITeamMember]);
    return view;
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  /** The plan's `max_team_members` (WP-3). `0` = no staff. */
  private async seatLimit(ctx: TeamOwnerContext): Promise<number> {
    return (await entitlements.getMaxTeamMembers(ctx.businessType, ctx.businessId)).maxTeamMembers;
  }

  /** Invitations are refused while the business has a pending role-closure request (§ WP-4, WP-11b). */
  private async assertNoPendingClosure(ctx: TeamOwnerContext): Promise<void> {
    const pending = await closures.findPending(ctx.ownerUserId, ctx.businessType, new Date());
    if (pending) {
      throw createAppError(ERROR_CODES.ROLE_CLOSURE_ALREADY_PENDING, 409,
        'This business has a pending closure request. Invitations are closed until it is answered', {
          requestId: String(pending._id),
        });
    }
  }

  /** Validate roles, topics and (optionally) scope; returns the custom roles named. */
  private async validateAssignments(
    ctx: TeamOwnerContext,
    roles: RoleAssignmentInput[],
    scope: ScopeInput,
    extraTopics: string[],
    check: { scope: boolean; topics: boolean } = { scope: true, topics: true },
  ): Promise<ITeamRole[]> {
    const customIds = roles.filter((role) => role.kind === 'custom').map((role) => (role as { roleId: string }).roleId);
    const custom = customIds.length
      ? await TeamRoleModel.find({ _id: { $in: customIds.filter((id) => Types.ObjectId.isValid(id)) }, ...businessFilter(ctx) })
      : [];
    const roleViolation = roleAssignmentViolation(ctx.businessType, roles, customFacts(custom));
    if (roleViolation) throw violationError(roleViolation);
    if (check.topics) {
      const topicViolation = extraTopicsViolation(ctx.businessType, extraTopics);
      if (topicViolation) throw violationError(topicViolation);
    }
    if (check.scope) {
      const catalog = await teamLocationsService.catalogFor(ctx.businessType, ctx.businessId);
      const locationViolation = scopeViolation(ctx.businessType, scope, catalog);
      if (locationViolation) throw violationError(locationViolation);
    }
    return custom;
  }

  private inputRolesOf(row: ITeamMember): RoleAssignmentInput[] {
    return assignmentsFromRow(row).map((role) =>
      role.kind === 'preset' ? { kind: 'preset', key: role.key } : { kind: 'custom', roleId: String(role.role_id) });
  }

  private async customRolesOf(ctx: TeamOwnerContext, row: ITeamMember, extra: RoleAssignmentInput[] = []): Promise<ITeamRole[]> {
    const ids = [
      ...(row.roles ?? []).filter((role) => role.kind === 'custom' && role.role_id).map((role) => String(role.role_id)),
      ...extra.filter((role) => role.kind === 'custom').map((role) => (role as { roleId: string }).roleId),
    ].filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) return [];
    return await TeamRoleModel.find({ _id: { $in: [...new Set(ids)] }, ...businessFilter(ctx) });
  }

  private async requireMember(ctx: TeamOwnerContext, memberId: string): Promise<ITeamMember> {
    const row = await teamMemberRepository.findInBusiness(ctx.businessType, ctx.businessId, memberId);
    if (!row) throw createAppError(ERROR_CODES.TEAM_MEMBER_NOT_FOUND, 404);
    return row;
  }

  private async requireRole(ctx: TeamOwnerContext, roleId: string): Promise<ITeamRole> {
    if (!Types.ObjectId.isValid(roleId)) throw createAppError(ERROR_CODES.TEAM_ROLE_NOT_FOUND, 404);
    const role = await TeamRoleModel.findOne({ _id: roleId, ...businessFilter(ctx) });
    if (!role) throw createAppError(ERROR_CODES.TEAM_ROLE_NOT_FOUND, 404);
    return role;
  }

  /** The owner as the actor of a history row. */
  private async actor(ctx: TeamOwnerContext): Promise<{ userId: string; source: 'platform'; name: string | null }> {
    return { userId: ctx.ownerUserId, source: 'platform', name: await personName(ctx.ownerUserId) };
  }

  private async record(
    ctx: TeamOwnerContext,
    memberId: Types.ObjectId | null,
    type: TeamMemberEventType,
    actor: { userId: string; source: 'platform' | 'admin'; name: string | null },
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    session: ClientSession,
  ): Promise<void> {
    await teamMemberEventRepository.record({
      businessType: ctx.businessType,
      businessId: ctx.businessId,
      memberId,
      type,
      actor,
      before,
      after,
    }, session);
  }

  private roleSnapshot(role: ITeamRole): Record<string, unknown> {
    return { role_id: String(role._id), name: role.name, description: role.description ?? null, permissions: [...role.permissions] };
  }

  private roleView(role: ITeamRole, membersCount: number) {
    return {
      kind: 'custom' as const,
      id: String(role._id),
      name: role.name,
      description: role.description ?? null,
      permissions: [...role.permissions],
      membersCount,
      createdAt: role.created_at,
      updatedAt: role.updated_at,
    };
  }

  /** Every non-removed agency member holding this role who no longer reaches `tracking.view`. */
  private async revokeLostTrackingForRole(ctx: TeamOwnerContext, before: ITeamRole, after: ITeamRole, session: ClientSession): Promise<void> {
    if (!before.permissions.includes('tracking.view') || after.permissions.includes('tracking.view')) return;
    const holders = await TeamMemberModel.find({
      ...businessFilter(ctx),
      status: { $in: ['active', 'suspended'] },
      roles: { $elemMatch: { kind: 'custom', role_id: before._id } },
    }).session(session);
    for (const member of holders) {
      const others = await this.customRolesOf(ctx, member);
      const withOld = customFacts(others.map((role) => (String(role._id) === String(before._id) ? before : role)));
      const withNew = customFacts(others.map((role) => (String(role._id) === String(before._id) ? after : role)));
      const assignments = assignmentsFromRow(member);
      const was = permissionsOfAssignments(ctx.businessType, assignments, withOld, ctx.vendorKind);
      const now = permissionsOfAssignments(ctx.businessType, assignments, withNew, ctx.vendorKind);
      if (member.user_id && losesTrackingView(ctx.businessType, was, now)) {
        await emitViewerRevoked({ agencyId: ctx.businessId, viewerUserId: String(member.user_id), viewerTeamMemberId: String(member._id), reason: 'role_changed' }, session);
      }
    }
  }

  /** Deliver one invitation after commit; never throws (`'sent' | 'failed'`). */
  private async send(
    ctx: TeamOwnerContext,
    row: ITeamMember,
    token: string,
    customRoles: ITeamRole[],
    holderUserId: string | null,
    inviterName: string | null,
  ): Promise<'sent' | 'failed'> {
    try {
      const business = await businessIdentity(ctx.businessType, ctx.businessId);
      const language = (holderUserId ? await personLanguage(holderUserId) : null) ?? business.language;
      return await deliverInvitation({
        businessType: ctx.businessType,
        businessName: business.name,
        inviterName: inviterName ?? business.name,
        roleLabels: roleLabels(assignmentsFromRow(row), customRoles.map((role) => ({ _id: role._id, name: role.name, permissions: role.permissions })), ctx.businessType, language),
        channel: row.invite.channel,
        address: row.invite.address,
        token,
        language,
        deliveryKey: `${String(row._id)}:${row.invite.resend_count ?? 0}`,
      });
    } catch (error) {
      console.error('[Team] invitation delivery could not be prepared:', (error as Error)?.message ?? error);
      return 'failed';
    }
  }

  /** The owner's view of rows: names, avatars, channel flags and role labels in one batch each. */
  private async views(ctx: TeamOwnerContext, rows: ITeamMember[], lang?: Language): Promise<MemberView[]> {
    if (rows.length === 0) return [];
    const language = lang ?? (await businessIdentity(ctx.businessType, ctx.businessId)).language;
    const userIds = rows.map((row) => (row.user_id ? String(row.user_id) : null)).filter((id): id is string => !!id);
    const people = await peopleFacts(userIds);
    const customIds = [...new Set(rows.flatMap((row) => (row.roles ?? [])
      .filter((role) => role.kind === 'custom' && role.role_id).map((role) => String(role.role_id))))];
    const custom = customIds.length
      ? await TeamRoleModel.find({ _id: { $in: customIds }, ...businessFilter(ctx) }).select('_id name').lean<Array<{ _id: Types.ObjectId; name: string }>>()
      : [];
    const customNames = custom.map((role) => ({ id: String(role._id), name: role.name }));
    const now = new Date();
    return rows.map((row) => memberView(
      row,
      customNames,
      language,
      (row.user_id && people.get(String(row.user_id))) || { name: null, avatar: null, whatsapp: false, telegram: false },
      now,
    ));
  }
}

export const teamManagementService = new TeamManagementService();

import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { Language, SUPPORTED_LANGUAGES } from '../../../core/constants/languages';
import { transactionManager } from '../../../core/database/transaction.manager';
import { nowAuthTime } from '../../../core/auth/token.issuer';
import { IUser, UserModel } from '../../users/user.model';
import { workspaceService } from '../../auth/services/workspace.service';
import { TERMS_REQUIRED_MESSAGE } from '../../auth/auth.schemas';
import { teamWorkspaceId } from '../domain/team-context.types';
import { ITeamMember, TeamMemberModel } from '../models/team-member.model';
import { TeamRoleModel } from '../models/team-role.model';
import { teamMemberEventRepository } from '../repositories/team-member-event.repository';
import { TeamBusinessType } from '../domain/team-permission.catalog';
import { roleLabels } from '../domain/team-presets';
import { assignmentsFromRow } from '../domain/team-member-view';
import {
  accountHoldsInvitedAddress,
  hashInviteToken,
  isWellFormedInviteToken,
  loginFieldFor,
  maskInviteAddress,
} from '../domain/team-invitation';
import { businessIdentity, personName } from './team-people';
import { isDuplicateKey, publishInvitationAnswered, publishSeatFreed } from './team-write-helpers';

/**
 * The INVITEE's side of an invitation (TEAM-ACCOUNTS-PLAN § WP-4): preview, accept, register,
 * decline. The token is the credential of three of them; `accept` additionally needs a session.
 *
 * ── One lookup, three refusals folded into one ─────────────────────────────────
 * Unknown, expired, revoked, declined and already-used all answer `404 TEAM_INVITE_NOT_FOUND`
 * (§ 3.7: "do not distinguish") — the lookup requires `status: 'invited'`, the stored HASH, and
 * `invite.expires_at > now`, and every exit from `invited` nulls the hash in the same write.
 *
 * ── Acceptance is a compare-and-set ─────────────────────────────────────────────
 * `{ status: 'invited', 'invite.token_hash': <hash>, 'invite.expires_at': { $gt: now } }` →
 * `active`, `is_member: true`, `user_id`, `joined_at`, hash nulled — in ONE write, in the same
 * transaction as the `accepted` history row. Two accepts of one link produce one winner; the
 * loser's CAS misses and is told the invitation is gone. A person who already holds a seat in
 * the business trips `team_one_seat_per_user` (E11000) → `409 TEAM_ALREADY_MEMBER`.
 */

const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);

export interface InvitationPreview {
  businessType: TeamBusinessType;
  businessName: string;
  logo: unknown | null;
  roleLabels: string[];
  inviterName: string | null;
  channel: string;
  maskedAddress: string;
  expiresAt: Date;
  accountExists: boolean;
}

export class TeamInvitationService {
  /** The live invitation a token names, or `404 TEAM_INVITE_NOT_FOUND` (one bucket for every miss). */
  async findLive(token: unknown, now: Date = new Date()): Promise<ITeamMember> {
    if (!isWellFormedInviteToken(token)) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);
    const row = await TeamMemberModel.findOne({
      'invite.token_hash': hashInviteToken(token),
      status: 'invited',
      'invite.expires_at': { $gt: now },
    });
    if (!row) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);
    return row;
  }

  async preview(token: unknown, lang?: Language): Promise<InvitationPreview> {
    const row = await this.findLive(token);
    const businessType = row.business_type as TeamBusinessType;
    const business = await businessIdentity(businessType, String(row.business_id));
    if (!business.exists || business.closed) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);
    const language = lang ?? business.language;
    const holder = await UserModel.exists({ [loginFieldFor(row.invite.channel)]: row.invite.address });
    return {
      businessType,
      businessName: business.name,
      logo: business.logo,
      roleLabels: await this.labelsOf(row, language),
      inviterName: (await personName(String(row.invite.invited_by_user_id))) ?? business.name,
      channel: row.invite.channel,
      maskedAddress: maskInviteAddress(row.invite.channel, row.invite.address),
      expiresAt: row.invite.expires_at,
      accountExists: !!holder,
    };
  }

  /**
   * `POST …/accept` — the signed-in account must hold the EXACT invited address (D-6). The hint
   * tells the client what to do (sign in with the invited address); it is on the 403 allowlist.
   */
  async accept(token: unknown, user: IUser): Promise<{ workspaceId: string; memberId: string; businessType: TeamBusinessType; businessId: string }> {
    const now = new Date();
    const row = await this.findLive(token, now);
    if (!accountHoldsInvitedAddress(row.invite, user)) {
      throw createAppError(ERROR_CODES.TEAM_INVITE_ADDRESS_MISMATCH, 403, undefined, {
        hint: row.invite.channel === 'email' ? 'sign_in_with_invited_email' : 'sign_in_with_invited_phone',
      });
    }
    const businessType = row.business_type as TeamBusinessType;
    const business = await businessIdentity(businessType, String(row.business_id));
    if (!business.exists || business.closed) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);
    if (business.ownerUserId === String(user._id)) throw createAppError(ERROR_CODES.TEAM_CANNOT_INVITE_SELF, 422);

    const name = await personName(String(user._id));
    const accepted = await this.acceptRow(row, token as string, String(user._id), name, now);
    this.announceAccepted(accepted, name);
    return { workspaceId: teamWorkspaceId(accepted._id), memberId: String(accepted._id), businessType, businessId: String(accepted.business_id) };
  }

  /**
   * `POST …/register` — a NEW account for the invited address (possession of the link proves it),
   * created with `roles: []` (the schema default is `['customer']`, so it is passed explicitly: a
   * staff member does not become a customer, vendor or agency by being invited, § 2.2), then
   * accepted, in ONE transaction. Answers a workspace TICKET (WP-5) the client redeems at
   * `POST /api/auth/{,browser,mobile}/workspace` — the session is delivered by that namespace's
   * own convention, so this endpoint sets no cookie and returns no token.
   */
  async register(token: unknown, input: { password: string; displayName: string; terms_accepted?: boolean }): Promise<{
    ticket: string; ticketExpiresIn: number; workspaceId: string;
  }> {
    // O-11 — the schema refuses this already; repeated here so no caller can create an account
    // that never consented. Same answer as `POST /auth/register` (a 400 on `terms_accepted`).
    if (input.terms_accepted !== true) {
      throw createAppError(ERROR_CODES.VALIDATION_ERROR, 400, TERMS_REQUIRED_MESSAGE, { field: 'terms_accepted' });
    }
    const now = new Date();
    const row = await this.findLive(token, now);
    const business = await businessIdentity(row.business_type as TeamBusinessType, String(row.business_id));
    if (!business.exists || business.closed) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);

    const field = loginFieldFor(row.invite.channel);
    const takenCode = row.invite.channel === 'email' ? ERROR_CODES.AUTH_EMAIL_TAKEN : ERROR_CODES.AUTH_PHONE_TAKEN;
    const taken = 'An account already uses this address. Sign in with it and accept the invitation instead';
    if (await UserModel.exists({ [field]: row.invite.address })) throw createAppError(takenCode, 409, taken);

    // Same hashing as `AuthService.register` (bcrypt, cost 10).
    const passwordHash = await bcrypt.hash(input.password, 10);
    const displayName = input.displayName.trim();

    let user: IUser;
    let accepted: ITeamMember;
    try {
      ({ user, accepted } = await transactionManager.runInTransactionWithRetry(async (session) => {
        const [created] = await UserModel.create([{
          [field]: row.invite.address,
          password_hash: passwordHash,
          // ⛔ EXPLICIT: the schema default is ['customer'].
          roles: [],
          status: 'active',
          // O-11 — the consent record, exactly as `AuthService.register` writes it (`{ role,
          // accepted_at }` on create, in this same transaction). The role is the business type the
          // person signed up to work in — the role every session of theirs here carries.
          terms_acceptances: [{ role: row.business_type, accepted_at: now }],
        }], { session });
        const next = await this.casAccept(row, token as string, String(created._id), displayName, now, session);
        return { user: created, accepted: next };
      }));
    } catch (error) {
      if (isDuplicateKey(error, 'team_one_seat_per_user')) throw createAppError(ERROR_CODES.TEAM_ALREADY_MEMBER, 409);
      if (isDuplicateKey(error)) throw createAppError(takenCode, 409, taken);
      throw error;
    }

    this.announceAccepted(accepted, displayName);

    // FRESH `auth_time`: the password was just set — a credential proof, like registration.
    const workspaceId = teamWorkspaceId(accepted._id);
    const { ticket, expiresIn } = await workspaceService.issueTicket(user, nowAuthTime());
    return { ticket, ticketExpiresIn: expiresIn, workspaceId };
  }

  /** `POST …/decline` — no session: the token is the credential. */
  async decline(token: unknown): Promise<void> {
    const now = new Date();
    const row = await this.findLive(token, now);
    await transactionManager.runInTransactionWithRetry(async (session) => {
      const next = await TeamMemberModel.findOneAndUpdate(
        { _id: row._id, status: 'invited', 'invite.token_hash': hashInviteToken(token as string), 'invite.expires_at': { $gt: now } },
        {
          $set: {
            status: 'removed', 'invite.token_hash': null, ended_at: now, ended_reason: 'invite_declined', ended_note: null,
            ended_by_user_id: null, ended_by_source: 'platform', ended_by_name: null,
          },
          $unset: { is_member: 1 },
        },
        { new: true, session },
      );
      if (!next) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);
      await teamMemberEventRepository.record({
        businessType: next.business_type as TeamBusinessType,
        businessId: next.business_id,
        memberId: next._id,
        type: 'invite_declined',
        actor: { userId: null, source: 'platform', name: null },
        before: { status: 'invited' },
        after: { status: 'removed' },
      }, session);
    });
    publishSeatFreed(row.business_type as TeamBusinessType, String(row.business_id));
    publishInvitationAnswered('team.invitation_declined', {
      businessType: row.business_type as TeamBusinessType,
      businessId: String(row.business_id),
      memberId: String(row._id),
      personName: null,
      invitedAddress: row.invite.address,
    });
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  /** Post-commit: tell the owner (both accept paths — signed-in accept and invite → register). */
  private announceAccepted(accepted: ITeamMember, name: string | null): void {
    publishInvitationAnswered('team.invitation_accepted', {
      businessType: accepted.business_type as TeamBusinessType,
      businessId: String(accepted.business_id),
      memberId: String(accepted._id),
      personName: name,
      invitedAddress: accepted.invite.address,
    });
  }

  private async acceptRow(row: ITeamMember, token: string, userId: string, displayName: string | null, now: Date): Promise<ITeamMember> {
    try {
      return await transactionManager.runInTransactionWithRetry((session) =>
        this.casAccept(row, token, userId, displayName, now, session));
    } catch (error) {
      if (isDuplicateKey(error)) throw createAppError(ERROR_CODES.TEAM_ALREADY_MEMBER, 409);
      throw error;
    }
  }

  private async casAccept(
    row: ITeamMember,
    token: string,
    userId: string,
    displayName: string | null,
    now: Date,
    session: import('mongoose').ClientSession,
  ): Promise<ITeamMember> {
    const next = await TeamMemberModel.findOneAndUpdate(
      { _id: row._id, status: 'invited', 'invite.token_hash': hashInviteToken(token), 'invite.expires_at': { $gt: now } },
      {
        $set: {
          status: 'active',
          is_member: true,
          user_id: new Types.ObjectId(userId),
          joined_at: now,
          display_name: displayName,
          'invite.token_hash': null,
        },
      },
      { new: true, session },
    );
    if (!next) throw createAppError(ERROR_CODES.TEAM_INVITE_NOT_FOUND, 404);
    await teamMemberEventRepository.record({
      businessType: next.business_type as TeamBusinessType,
      businessId: next.business_id,
      memberId: next._id,
      type: 'accepted',
      actor: { userId, source: 'platform', name: displayName },
      before: { status: 'invited' },
      after: { status: 'active' },
    }, session);
    return next;
  }

  private async labelsOf(row: ITeamMember, language: Language): Promise<string[]> {
    const customIds = (row.roles ?? []).filter((role) => role.kind === 'custom' && role.role_id).map((role) => role.role_id);
    const custom = customIds.length
      ? await TeamRoleModel.find({ _id: { $in: customIds }, business_type: row.business_type, business_id: row.business_id })
        .select('_id name permissions').lean<Array<{ _id: Types.ObjectId; name: string; permissions: string[] }>>()
      : [];
    return roleLabels(assignmentsFromRow(row), custom, row.business_type as TeamBusinessType, isLanguage(language) ? language : 'en');
  }
}

export const teamInvitationService = new TeamInvitationService();

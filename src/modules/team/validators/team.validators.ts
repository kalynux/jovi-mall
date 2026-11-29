import { z } from 'zod';
import { SUPPORTED_LANGUAGES } from '../../../core/constants/languages';
import { PasswordStrengthSchema } from '../../users/user.validator';
import { TERMS_REQUIRED_MESSAGE } from '../../auth/auth.schemas';
import { TEAM_MEMBER_STATUSES } from '../models/team-member.model';
import { TEAM_ROLE_DESCRIPTION_MAX, TEAM_ROLE_NAME_MAX, TEAM_ROLE_PERMISSIONS_MAX } from '../models/team-role.model';
import { MAX_ROLES_PER_MEMBER, MIN_ROLES_PER_MEMBER } from '../domain/team-presets';

/**
 * Request schemas of the team API (TEAM-ACCOUNTS-PLAN § WP-4). Shape only: whether a key, a
 * preset, a custom role, a topic or a location EXISTS is decided against the live catalog and
 * this business's rows by the service (`domain/team-assignment.ts`, `team-location-catalog.ts`),
 * so nothing here repeats a key list.
 */

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Must be a 24-character id');

export const RoleAssignmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('preset'), key: z.string().trim().min(1).max(60) }).strict(),
  z.object({ kind: z.literal('custom'), roleId: objectId }).strict(),
]);

const RolesSchema = z.array(RoleAssignmentSchema).min(MIN_ROLES_PER_MEMBER).max(MAX_ROLES_PER_MEMBER);

export const ScopeSchema = z.object({
  all: z.boolean(),
  locations: z.array(z.object({
    kind: z.enum(['vendor_address', 'agency_depot']),
    id: objectId,
    agencyId: objectId.optional(),
  }).strict().refine((l) => l.kind !== 'agency_depot' || !!l.agencyId, { message: 'agencyId is required for an agency depot', path: ['agencyId'] }))
    .max(100)
    .optional(),
  includeUnlocated: z.boolean().optional(),
}).strict();

const TopicsSchema = z.array(z.string().trim().min(1).max(60)).max(40);

export const InviteSchema = z.object({
  channel: z.enum(['email', 'whatsapp']),
  address: z.string().trim().min(3).max(320),
  roles: RolesSchema,
  scope: ScopeSchema,
  extraTopics: TopicsSchema.optional(),
}).strict();

export const MemberPatchSchema = z.object({
  roles: RolesSchema.optional(),
  scope: ScopeSchema.optional(),
  extraTopics: TopicsSchema.optional(),
}).strict().refine((v) => v.roles !== undefined || v.scope !== undefined || v.extraTopics !== undefined, {
  message: 'Send at least one of roles, scope, extraTopics',
});

export const ReasonSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();

export const RoleCreateSchema = z.object({
  name: z.string().trim().min(1).max(TEAM_ROLE_NAME_MAX),
  description: z.string().trim().max(TEAM_ROLE_DESCRIPTION_MAX).nullish(),
  permissions: z.array(z.string().trim().min(1).max(60)).min(1).max(TEAM_ROLE_PERMISSIONS_MAX),
}).strict();

export const RolePatchSchema = z.object({
  name: z.string().trim().min(1).max(TEAM_ROLE_NAME_MAX).optional(),
  description: z.string().trim().max(TEAM_ROLE_DESCRIPTION_MAX).nullish(),
  permissions: z.array(z.string().trim().min(1).max(60)).min(1).max(TEAM_ROLE_PERMISSIONS_MAX).optional(),
}).strict().refine((v) => v.name !== undefined || v.description !== undefined || v.permissions !== undefined, {
  message: 'Send at least one of name, description, permissions',
});

export const MembersQuerySchema = z.object({
  status: z.enum(TEAM_MEMBER_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  lang: z.enum(SUPPORTED_LANGUAGES).optional(),
});

export const IdParamSchema = z.object({ id: objectId });

export const InvitationTokenParamSchema = z.object({ token: z.string().min(1).max(200) });

export const PreviewQuerySchema = z.object({ lang: z.enum(SUPPORTED_LANGUAGES).optional() });

/**
 * `POST /api/team-invitations/:token/register`. The password is held to `PasswordStrengthSchema`
 * — the rule `PATCH /api/me/password` and the reset flow use — not to `RegisterSchema`'s legacy
 * six characters: a new endpoint carries no back-compat debt (the reasoning `ResetPasswordSchema`
 * gives).
 */
export const RegisterSchema = z.object({
  password: PasswordStrengthSchema,
  displayName: z.string().trim().min(1).max(120),
  /**
   * Owner decision O-11: creating an account through an invitation REQUIRES consent to the Terms
   * of Service and Privacy Policy, exactly as a vendor / agency / agent sign-up does — the same
   * field (`terms_accepted`, snake_case like `POST /auth/register`), the same refusal (a 400
   * validation issue on `terms_accepted` carrying `TERMS_REQUIRED_MESSAGE`) and the same record
   * (`users.terms_acceptances[]`, written by the service in the transaction that creates the user).
   */
  terms_accepted: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.terms_accepted !== true) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['terms_accepted'], message: TERMS_REQUIRED_MESSAGE });
  }
});

/** `PATCH /api/me/team-settings`. */
export const TeamSettingsSchema = z.object({
  notificationOptIn: z.boolean().optional(),
  language: z.enum(SUPPORTED_LANGUAGES).nullable().optional(),
  timezone: z.string().trim().min(1).max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, { message: 'Must be an IANA time zone, e.g. Africa/Douala' })
    .nullable()
    .optional(),
}).strict().refine((v) => v.notificationOptIn !== undefined || v.language !== undefined || v.timezone !== undefined, {
  message: 'Send at least one of notificationOptIn, language, timezone',
});

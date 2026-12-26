import { z } from 'zod';
import {
  EMAIL_FORMAT_MESSAGE,
  isEmailAddress,
  normalizeEmailAddress,
  OptionalEmailAddressSchema,
} from '../../core/validation/email';
import {
  isE164,
  normalizePhoneNumber,
  PHONE_FORMAT_MESSAGE,
  PhoneNumberSchema,
} from '../../core/validation/phone';
// The documented single source of truth for password strength — shared with
// `PATCH /api/me/password` so a reset cannot land on a weaker rule than a change.
import { PasswordStrengthSchema } from '../users/user.validator';
import { SUPPORTED_LANGUAGES } from '../../core/constants/languages';
import { VENDOR_KINDS } from '../vendors/domain/vendor-kind';
import { CALLING_APPS } from './domain/workspace-decision';

/**
 * The roles a person may authenticate AS on this service.
 *
 * Deliberately NOT `UserRole` from the user model: that union still carries
 * `'admin'`, because the Mongoose enum describes what a legacy row may hold, not
 * what may be signed in as. Administrator identity lives in the separate
 * `wi-admin` database — an administrator holds no `users` row here at all, and
 * reaches this service through `requireAdminCaller`, never through a token.
 *
 * One list, four schemas. It used to be written out at each of them, and that is
 * exactly how `'admin'` came to be closed on register/add-role while staying open
 * on login/auth-me — a second, weaker administrator identity surviving in parallel
 * with the designed one. Derive from here; do not re-type the members.
 */
export const AUTHENTICATABLE_ROLES = ['customer', 'vendor', 'agency', 'agent'] as const;

export type AuthenticatableRole = (typeof AUTHENTICATABLE_ROLES)[number];

/**
 * Runtime counterpart to the list above, for the paths where a role arrives from a
 * stored `users.roles` array rather than from a parsed request body. Those are not
 * covered by the Zod enums and are the reason this guard exists rather than a cast:
 * a `roles: ['admin']` row auto-resolving to its single role would mint an admin
 * token without any request ever having named the role.
 */
export function isAuthenticatableRole(role: string): role is AuthenticatableRole {
  return (AUTHENTICATABLE_ROLES as readonly string[]).includes(role);
}

/**
 * Login accepts a phone number OR an email address in one field, so the rule is
 * "whichever one this is, it must be valid" rather than a laxer rule of its own.
 *
 * The `@` test is the same discriminator `AuthService.login` uses to choose
 * which repository lookup to run - deliberately, so the value that is validated
 * is the value that is looked up. Normalising here is what makes the lookup
 * work at all: `login_email` is stored lowercased and `login_phone` in E.164,
 * so an identifier typed as `John@Example.COM` or `+237 670 00 00 00` would
 * otherwise miss a row that exists.
 */
const LoginIdentifierSchema = z
  .string({ required_error: 'Phone or Email required' })
  .min(1, 'Phone or Email required')
  .transform((value) =>
    value.includes('@') ? normalizeEmailAddress(value) : normalizePhoneNumber(value)
  )
  .refine((value) => (value.includes('@') ? isEmailAddress(value) : isE164(value)), {
    message: `Identifier must be a valid email address or phone number. ${EMAIL_FORMAT_MESSAGE}. ${PHONE_FORMAT_MESSAGE}`,
  });

/**
 * Registration.
 *
 * ── `password` IS NOT REQUIRED FOR A CUSTOMER, AND IS STRIPPED IF SENT ───────
 * Customers are passwordless in practice: they sign in through `/login` on
 * WhatsApp or Telegram (`modules/messaging-login/`), and `AuthService.register`
 * gives them a random, hashed, never-disclosed one so `User.password_hash` stays
 * `required: true` and the reset flow has something to replace. See
 * `core/auth/system-password.ts`.
 *
 * Two properties are load-bearing and neither is the obvious implementation:
 *
 * **It is STRIPPED for a customer, not merely optional.** Accepting a
 * caller-supplied password would create accounts whose password somebody else
 * chose and knows — a storefront, an integration, whoever posted the form. A
 * field that is ignored cannot quietly become a back door because a call site
 * started forwarding it.
 *
 * **Every other role still requires it**, enforced in the `superRefine` below
 * rather than by the field, because the rule depends on a sibling value. Note
 * `role` carries `.default('vendor')`, so a body that omits both is a
 * VENDOR registration missing its password — which is refused, exactly as
 * before. Nothing about the non-customer paths changed.
 *
 * ⚠ Existing customer-registration clients that send a password keep working and
 * get a 201; their password is simply no longer honoured, and
 * `POST /auth/login` will not accept it. That is the intended behaviour change,
 * and it is why the storefront must route customers to the messaging flow.
 */
/**
 * Consent to the Terms of Service and Privacy Policy (hosted on the CDN).
 *
 * REQUIRED for vendor, agency and agent accounts, on register AND add-role — the
 * owner's decision of 2026-09-28. Every Wi-Mall frontend that creates one ships the
 * checkbox (landing /register + /add-role, the vendor and agency dashboards, the
 * agent app from 0.1.3).
 *
 * ⚠ The agent app drew its checkbox a build BEFORE it sent the field: 0.1.2 showed
 * the box and posted nothing, so no agent acceptance was ever recorded. That is
 * why 'agent' joined this list in the same change that made the app send it.
 *
 * Not required for customers — they register through the bot, whose last
 * onboarding step (`terms`, `bot-surface/domain/bot-onboarding.ts`) records the
 * same `{ role: 'customer' }` entry. The field is accepted and recorded when sent.
 *
 * ⚠ Enforced immediately: an older vendor, agency or agent app build that
 * predates the checkbox can no longer create an account. That was the decision.
 *
 * The acceptance is stamped on the user as `terms_acceptances[]` by AuthService.
 */
export const TERMS_REQUIRED_ROLES: readonly string[] = ['vendor', 'agency', 'agent'];

export const TERMS_REQUIRED_MESSAGE = 'You must accept the Terms of Service and Privacy Policy';

const TermsAcceptedSchema = z.boolean().optional();

/**
 * The vendor kind chosen at sign-up (SERVICE-LISTINGS-PLAN L-1, § C-1): `seller` sells goods and
 * services through Wi-Mall, `provider` publishes informational service listings. ONE per
 * account and never changeable by the vendor — this body and `add-role`'s are the only
 * writers. Absent means `seller`, so every existing client keeps registering sellers.
 *
 * camelCase although the rest of this body is snake_case: `vendorKind` is the field's name on
 * every surface (the owner's brief), and one name is worth more than a consistent body.
 */
const VendorKindSchema = z.enum(VENDOR_KINDS).optional();

/**
 * The language on screen when the account is created (owner decision 2026-12-26). It is written
 * to the NEW role profile only, so the first WhatsApp code and every notification after it are
 * in that language instead of the model's default, `en`.
 *
 * Never refuses a registration: a missing or unknown value is dropped and the profile keeps the
 * default, so older clients are unaffected.
 */
const PreferredLanguageSchema = z.enum(SUPPORTED_LANGUAGES).optional().catch(undefined);

function requireVendorKindOnlyForVendor(
  value: { role: string; vendorKind?: string },
  ctx: z.RefinementCtx,
): void {
  if (value.vendorKind !== undefined && value.role !== 'vendor') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['vendorKind'],
      message: 'vendorKind is only accepted with role "vendor"',
    });
  }
}

function requireTermsForRole(
  value: { role: string; terms_accepted?: boolean },
  ctx: z.RefinementCtx,
): void {
  if (TERMS_REQUIRED_ROLES.includes(value.role) && value.terms_accepted !== true) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['terms_accepted'],
      message: TERMS_REQUIRED_MESSAGE,
    });
  }
}

export const RegisterSchema = z.object({
  // Required, and the account's unique key - so it is held to full E.164 here,
  // where the account is created, rather than being repaired later.
  phone: PhoneNumberSchema,
  email: OptionalEmailAddressSchema,
  name: z.string().min(2, "Name required"),
  password: z.string().min(6, "Password must be at least 6 characters").optional(),
  // 'admin' is NOT registerable. This endpoint is public (no auth middleware), so
  // accepting it here let anyone POST themselves a platform administrator and get a
  // signed admin token back in the same response. Administrators are created only by
  // the admin service's bootstrap CLI, in the separate `wi-admin` database.
  role: z.enum(AUTHENTICATABLE_ROLES).default('vendor'),
  business_name: z.string().optional(), // For vendors
  agency_name: z.string().optional(), // For agencies
  vendorKind: VendorKindSchema,         // For vendors — see VendorKindSchema
  terms_accepted: TermsAcceptedSchema,
  preferred_language: PreferredLanguageSchema,
  // Optional, and a bad one never refuses a registration: it is simply ignored.
  referral_code: z.string().trim().max(40).optional(),
})
  .superRefine((value, ctx) => {
    if (value.role !== 'customer' && !value.password) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['password'],
        message: 'Password required',
      });
    }
    requireTermsForRole(value, ctx);
    requireVendorKindOnlyForVendor(value, ctx);
  })
  // Runs AFTER the refinement, so a customer's password is dropped rather than
  // validated-then-honoured. `AuthService.register` sees `undefined` and mints one.
  .transform((value) =>
    value.role === 'customer' ? { ...value, password: undefined } : value
  );

/**
 * Which app is calling — owner decision O-4 (TEAM-ACCOUNTS-PLAN § 2.3): the vendor app lists only
 * vendor workspaces, the agency app only agency ones, the website all of them, and choosing a
 * workspace of ANOTHER app answers a handoff instead of a session. Optional: a client that sends
 * none gets exactly the WP-5 behaviour. A hint about presentation, never an authorization input —
 * every workspace is still one of the caller's own, whatever app they claim to be.
 */
const CallingAppSchema = z.enum(CALLING_APPS).optional();

// 'admin' is NOT loggable-in-as, for the same reason it is not registerable. Both of
// these mint a token pair, so leaving it here kept a second administrator identity
// alive in parallel with the designed one — one with no MFA, no session revocation,
// no permission tier and no audit trail, and honoured by 26 route guards.
export const LoginSchema = z.object({
  identifier: LoginIdentifierSchema,
  password: z.string().min(1, "Password required"),
  role: z.enum(AUTHENTICATABLE_ROLES).optional(),
  /**
   * Sign straight into one workspace (`own:<role>` / `team:<memberId>`) — TEAM-ACCOUNTS-PLAN
   * § WP-5. Shape only; whether it is one of the person's is decided after the password check,
   * where an unknown one answers `403 AUTH_WORKSPACE_UNAVAILABLE` (never a 400 that would
   * distinguish "not yours" from "not well-formed" to a caller who has not proved anything).
   */
  workspaceId: z.string().trim().min(1).max(64).optional(),
  app: CallingAppSchema,
});

/**
 * `POST /auth/…/workspace` — redeem the ticket a `choose_workspace` login answered with.
 * Bounded so a pathological body is refused by the schema rather than reaching the store; a
 * near-miss ticket is an INVALID ticket (`401 AUTH_WORKSPACE_TICKET_INVALID`), not a 400.
 */
export const WorkspaceTicketSchema = z.object({
  ticket: z.string().trim().min(1, 'A workspace ticket is required').max(512),
  workspaceId: z.string().trim().min(1, 'A workspace is required').max(64),
});

/** `POST /auth/…/switch-workspace` (behind `requireAuth`). */
export const SwitchWorkspaceSchema = z.object({
  workspaceId: z.string().trim().min(1, 'A workspace is required').max(64),
  app: CallingAppSchema,
});

/** `GET /api/me/workspaces?app=…` — the same optional calling app. */
export const WorkspaceListQuerySchema = z.object({ app: CallingAppSchema });

/** `POST /auth/…/handoff/redeem` — the 60-second code from `<APP_URL>/auth/handoff?code=…`. */
export const HandoffRedeemSchema = z.object({
  code: z.string().trim().min(1, 'A handoff code is required').max(512),
});

/**
 * `POST /auth/forgot-password`.
 *
 * The **same** identifier schema `login` uses, deliberately: it normalises email to
 * lowercase and phone to E.164 exactly as the stored `login_email` / `login_phone` are, so
 * the reset lookup finds precisely the row a login would. A second, looser schema here is
 * how "I can log in but reset says no such account" happens.
 *
 * Note this schema can still reject — a malformed identifier is a 400. That is not an
 * enumeration leak: it says the *input* is not a well-formed address or number, which the
 * caller can see for themselves. The non-leaking part is that a well-formed identifier
 * always yields the same 200 whether or not it matches an account.
 */
export const ForgotPasswordSchema = z.object({
  identifier: LoginIdentifierSchema,
});

/**
 * `POST /auth/reset-password`.
 *
 * `newPassword` uses `PasswordStrengthSchema` — 8 chars + upper + lower + digit + symbol —
 * which is the documented single source of truth for password strength and what
 * `PATCH /api/me/password` already enforces.
 *
 * ⚠️ That is deliberately **stricter than `RegisterSchema`**, which still accepts 6
 * characters with no complexity rule. The two disagree, and this is the right side of the
 * disagreement: raising registration is a breaking change for existing clients and was left
 * out of scope, but a *new* password set through a *new* endpoint has no back-compat debt.
 */
export const ResetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token required'),
  newPassword: PasswordStrengthSchema,
});

// Same rule, and this one is the role SWITCHER — it re-issues the pair for another of
// the caller's roles, so accepting 'admin' let any signed-in user ask to be handed an
// admin token and be refused only by whether they happened to hold the role.
export const AuthMeSchema = z.object({
  userId: z.string().min(1, "User ID required"),
  role: z.enum(AUTHENTICATABLE_ROLES),
});

export const AddRoleSchema = z.object({
  // 'admin' is NOT addable — this route only requires `requireAuth`, so accepting it
  // let any signed-in customer promote themselves. An admin holds no other role at
  // all: admin identity lives in `wi-admin` and is not a role on a platform User.
  role: z.enum(AUTHENTICATABLE_ROLES),
  name: z.string().min(2, 'Name required').optional(),          // customer / agent
  business_name: z.string().optional(),                          // vendor
  agency_name: z.string().optional(),                            // agency
  vendorKind: VendorKindSchema,                                  // vendor
  terms_accepted: TermsAcceptedSchema,
  preferred_language: PreferredLanguageSchema,
}).superRefine((value, ctx) => {
  requireTermsForRole(value, ctx);
  requireVendorKindOnlyForVendor(value, ctx);
});

/**
 * `POST /auth/mobile/refresh`.
 *
 * The bearer twin of the refresh cookie. Shape only — every real check (signature, the
 * `type: 'refresh'` claim, the account status, the password epoch) belongs to
 * `AuthService.rotateRefreshToken`, which the cookie path also goes through, so the two
 * cannot drift on what counts as a valid session.
 *
 * An absent or blank token is raised as `AUTH_MISSING_TOKEN 401` in the controller rather
 * than left to Zod's 400 — it matches `POST /auth/browser/refresh`, and a client's branch is
 * the same in both cases (sign out), so one "no session" code family is what it should read.
 */
export const MobileRefreshSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token required'),
});

/**
 * `POST /auth/verify-email` — spend a registration-verification token deliberately.
 *
 * Mirrors `ConfirmEmailChangeSchema`, including the generous 512-character bound and for
 * the same reason: the token this service mints is 64 hex characters, the bound is there so
 * a pathological body is refused by the schema rather than reaching Redis, and a *near*
 * miss should be told the token is **invalid** rather than **malformed** — a mail client
 * that wraps a URL is a real thing.
 *
 * `.strict()`, so a client sending the token as a query parameter *and* a body key hears
 * about it instead of having one silently ignored.
 */
export const VerifyEmailSchema = z
  .object({ token: z.string().trim().min(1, 'A verification token is required').max(512) })
  .strict();

export type RegisterInput = z.infer<typeof RegisterSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
/**
 * `tm` is NOT in the schema and never comes from a client: the controller adds the VERIFIED
 * team-member id `requireAuth` resolved (`req.auth.team.memberId`), and only when the requested
 * role is the session's own — that is how `auth-me` COPIES a staff session the way it copies
 * `auth_time`. Absent or null means an owner re-issue, exactly as before.
 */
export type AuthMeInput = z.infer<typeof AuthMeSchema> & { tm?: string | null };
export type AddRoleInput = z.infer<typeof AddRoleSchema>;

/**
 * test:team-api — the team management API and invitations (TEAM-ACCOUNTS-PLAN § WP-4). DB-free.
 *
 *   § 1  the invitation token: 32 bytes, base64url, stored as SHA-256, single use
 *   § 2  address normalisation and the EXACT-address match (D-6)
 *   § 3  seat arithmetic: pending invitations count, expiry is lazy and exclusive
 *   § 4  role contents and assignments, against the LIVE catalog (no key list here)
 *   § 5  the permissions catalog the team screen shows
 *   § 6  the reinstate rule (only the owner's own suspension)
 *   § 7  locations and scope validation (null depot = the primary)
 *   § 8  the invitation copy in all five languages, the template names, the link
 *   § 9  the owner DTO never carries the token or its hash
 *   § 10 ⛔ source scans: event row in the SAME transaction (array form), every transition a CAS,
 *        WhatsApp gated, `roles: []`, emitViewerRevoked / quota.capacity_freed where required,
 *        route declarations, the strict credential limiter, the personal-route audit
 *   § 11 O-11: signing up through an invitation requires `terms_accepted: true` and records it
 *
 * Run: npm run test:team-api
 */
import { readFileSync } from 'fs';
import path from 'path';

import {
  INVITE_TTL_MS,
  MAX_INVITE_RESENDS,
  accountHoldsInvitedAddress,
  canReinstateWithin,
  canTakeSeat,
  generateInviteToken,
  hashInviteToken,
  inviteExpiry,
  isInvitationLive,
  isOwnAddress,
  isWellFormedInviteToken,
  maskInviteAddress,
  normalizeInviteAddress,
  ownerReinstateVerdict,
} from '../../src/modules/team/domain/team-invitation';
import {
  customRoleContentViolation,
  extraTopicsViolation,
  losesTrackingView,
  permissionCatalogView,
  presetViews,
  roleAssignmentViolation,
} from '../../src/modules/team/domain/team-assignment';
import {
  UNLOCATED_LOCATION_ID,
  agencyLocationCatalog,
  scopeViolation,
  toStoredScope,
  vendorLocationCatalog,
} from '../../src/modules/team/domain/team-location-catalog';
import {
  TEAM_INVITATION_TEMPLATE_NAMES,
  invitationCopyLanguages,
  invitationEmailCopy,
  invitationLink,
  invitationUrlSuffix,
  invitationWhatsAppBody,
  invitationWhatsAppButtonLabel,
  invitationWhatsAppParams,
} from '../../src/modules/team/domain/team-invitation-copy';
import { memberView } from '../../src/modules/team/domain/team-member-view';
import { suspensionReasonOf } from '../../src/modules/team/domain/team-admin';
import { liveInvitationFilter } from '../../src/modules/team/repositories/team-member.repository';
import {
  findPermission,
  grantablePermissionsFor,
  permissionsFor,
} from '../../src/modules/team/domain/team-permission.catalog';
import { findPreset, MAX_ROLES_PER_MEMBER } from '../../src/modules/team/domain/team-presets';
import { topicsFor } from '../../src/modules/team/domain/team-notification-topics';
import { teamWhatsAppInvitesEnabled } from '../../src/modules/team/config/team.config';
import { STRICT_CREDENTIAL_MOUNTS } from '../../src/api/rate-limit/auth-paths';
import { SUPPORTED_LANGUAGES } from '../../src/core/constants/languages';
import { ERROR_CODES } from '../../src/core/error-codes';
import { DEFAULT_ERROR_MESSAGES } from '../../src/core/errors';
import { RegisterSchema as InviteRegisterSchema } from '../../src/modules/team/validators/team.validators';
import {
  RegisterSchema as AuthRegisterSchema,
  TERMS_REQUIRED_MESSAGE,
  TERMS_REQUIRED_ROLES,
} from '../../src/modules/auth/auth.schemas';

let passed = 0;
let failed = 0;

function assert(name: string, fn: () => boolean): void {
  let ok: boolean;
  try {
    ok = fn();
  } catch (err) {
    console.error(`  ❌ THROW: ${name} — ${(err as Error).message}`);
    failed++;
    return;
  }
  if (ok) {
    console.log(`  ✅ ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}`);
    failed++;
  }
}

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

/** Same character walk as test:team-routes — a regex stripper eats real code. */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += next ?? ''; i += 2; continue; }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The text between the `(` at `open` and its matching `)`. */
function callArgs(code: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return code.slice(open + 1, i); }
  }
  return code.slice(open + 1);
}

/** Every call of `name(` in `code`, as its argument text. */
function callsOf(code: string, name: string): string[] {
  const out: string[] = [];
  let at = code.indexOf(`${name}(`);
  while (at !== -1) {
    out.push(callArgs(code, at + name.length));
    at = code.indexOf(`${name}(`, at + name.length);
  }
  return out;
}

/** The first argument (the filter) of a `findOneAndUpdate(…)` call. */
function firstArg(args: string): string {
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) return args.slice(0, i);
  }
  return args;
}

/**
 * A method body: from the first `{` that ENDS A LINE after `signature` (the body brace — a return
 * type literal such as `Promise<{ member: … }>` never ends a line) to its matching `}`.
 */
function methodBody(code: string, signature: string): string {
  const at = code.indexOf(signature);
  if (at === -1) return '';
  const rel = code.slice(at).search(/[)>]\s*\{\s*\r?\n/);
  if (rel === -1) return '';
  const open = code.indexOf('{', at + rel);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') { depth--; if (depth === 0) return code.slice(open, i + 1); }
  }
  return code.slice(open);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 1 the invitation token');

const tokenA = generateInviteToken();
const tokenB = generateInviteToken();
assert('a token is 43 base64url characters (32 random bytes)', () =>
  /^[A-Za-z0-9_-]{43}$/.test(tokenA) && Buffer.from(tokenA, 'base64url').length === 32);
assert('two tokens differ', () => tokenA !== tokenB);
assert('isWellFormedInviteToken accepts a generated token and refuses junk', () =>
  isWellFormedInviteToken(tokenA) && !isWellFormedInviteToken('short') && !isWellFormedInviteToken(`${tokenA}=`)
  && !isWellFormedInviteToken(undefined) && !isWellFormedInviteToken(tokenA.slice(0, 42) + '+'));
assert('stored form is SHA-256 hex (64 chars), deterministic, and never the token', () => {
  const h = hashInviteToken(tokenA);
  return /^[a-f0-9]{64}$/.test(h) && h === hashInviteToken(tokenA) && h !== hashInviteToken(tokenB) && !h.includes(tokenA);
});
assert('expiry is exactly 7 days', () => {
  const now = new Date('2026-11-27T10:00:00Z');
  return INVITE_TTL_MS === 7 * 86_400_000 && inviteExpiry(now).getTime() - now.getTime() === INVITE_TTL_MS;
});
assert('the resend ceiling is 5', () => MAX_INVITE_RESENDS === 5);

const invitationService = stripComments(read('src/modules/team/services/team-invitation.service.ts'));
assert('⛔ single use: every invitee lookup and CAS requires status invited + the hash + expires_at > now', () => {
  const lookups = callsOf(invitationService, 'TeamMemberModel.findOne').concat(callsOf(invitationService, 'TeamMemberModel.findOneAndUpdate').map(firstArg));
  return lookups.length >= 3 && lookups.every((l) =>
    /status:\s*'invited'/.test(l) && /'invite\.token_hash':\s*hashInviteToken\(/.test(l) && /'invite\.expires_at':\s*\{\s*\$gt:\s*now\s*\}/.test(l));
});
assert('⛔ accept and decline null the hash in the same write', () =>
  callsOf(invitationService, 'TeamMemberModel.findOneAndUpdate').every((args) => /'invite\.token_hash':\s*null/.test(args)));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2 address normalisation and the exact match (D-6)');

assert('email: trimmed and lower-cased', () => normalizeInviteAddress('email', '  Ada.N@Example.COM ') === 'ada.n@example.com');
assert('email: an invalid address is null', () => normalizeInviteAddress('email', 'not-an-email') === null);
assert('whatsapp: formatting stripped to E.164', () => normalizeInviteAddress('whatsapp', '+237 690-00 01 04') === '+237690000104');
assert('whatsapp: a number without + is not E.164 → null', () => normalizeInviteAddress('whatsapp', '237690000104') === null);
assert('an email invitation matches the account\'s login_email (case-insensitively, by normalisation)', () =>
  accountHoldsInvitedAddress({ channel: 'email', address: 'ada@example.com' }, { login_email: 'ADA@example.com' }));
assert('⛔ …and never login_phone', () =>
  !accountHoldsInvitedAddress({ channel: 'email', address: 'ada@example.com' }, { login_phone: '+237690000104' }));
assert('a WhatsApp invitation matches login_phone exactly', () =>
  accountHoldsInvitedAddress({ channel: 'whatsapp', address: '+237690000104' }, { login_phone: '+237690000104' }));
assert('⛔ a different number, a prefix or a suffix is refused', () =>
  !accountHoldsInvitedAddress({ channel: 'whatsapp', address: '+237690000104' }, { login_phone: '+237690000105' })
  && !accountHoldsInvitedAddress({ channel: 'whatsapp', address: '+237690000104' }, { login_phone: '+2376900001040' })
  && !accountHoldsInvitedAddress({ channel: 'email', address: 'ada@example.com' }, { login_email: 'ada@example.com.evil' }));
assert('⛔ an account with no login field of that channel never matches', () =>
  !accountHoldsInvitedAddress({ channel: 'email', address: 'ada@example.com' }, {}));
assert('TEAM_CANNOT_INVITE_SELF: the owner\'s own email / phone is recognised', () =>
  isOwnAddress('email', 'owner@shop.cm', { login_email: 'Owner@Shop.cm' })
  && isOwnAddress('whatsapp', '+237690000101', { login_phone: '+237690000101' })
  && !isOwnAddress('email', 'staff@shop.cm', { login_email: 'owner@shop.cm' }));
assert('the preview masks the address', () =>
  maskInviteAddress('email', 'ada@example.com').endsWith('@example.com') && !maskInviteAddress('email', 'ada@example.com').includes('ada')
  && maskInviteAddress('whatsapp', '+237690000104') === '+237•••••0104');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 3 seats (D-4/Q-7: pending invitations count; expiry is lazy)');

assert('a seat may be taken while used < limit', () => canTakeSeat(2, 3) && !canTakeSeat(3, 3) && !canTakeSeat(4, 3));
assert('limit 0 = no staff at all; a negative / NaN limit fails closed', () =>
  !canTakeSeat(0, 0) && !canTakeSeat(0, -1) && !canTakeSeat(0, Number.NaN));
const now = new Date('2026-11-27T10:00:00Z');
assert('an invitation is live strictly BEFORE expires_at, never at it', () =>
  isInvitationLive({ status: 'invited', invite: { expires_at: new Date(now.getTime() + 1) } }, now)
  && !isInvitationLive({ status: 'invited', invite: { expires_at: now } }, now)
  && !isInvitationLive({ status: 'active', invite: { expires_at: new Date(now.getTime() + 1000) } }, now));
assert('the seat count\'s live-invitation filter is the same rule ($gt now)', () =>
  JSON.stringify(liveInvitationFilter(now)) === JSON.stringify({ status: 'invited', 'invite.expires_at': { $gt: now } }));
assert('3 members + 1 live invite on a limit of 4 → full; the same with an EXPIRED invite → one free', () =>
  !canTakeSeat(3 + 1, 4) && canTakeSeat(3 + 0, 4));
assert('reinstate fits while used ≤ limit (the suspended member already holds their seat)', () =>
  canReinstateWithin(3, 3) && !canReinstateWithin(4, 3) && !canReinstateWithin(1, 0));

const management = stripComments(read('src/modules/team/services/team-management.service.ts'));
assert('the invite seat check is `countSeats(...).used` against getMaxTeamMembers, INSIDE the transaction', () => {
  const invite = methodBody(management, 'async invite(');
  const tx = callsOf(invite, 'transactionManager.runInTransactionWithRetry')[0] ?? '';
  return /countSeats\([^)]*session\)/.test(tx) && /canTakeSeat\(usage\.used,\s*limit\)/.test(tx)
    && /getMaxTeamMembers/.test(management) && /TEAM_SEAT_LIMIT_REACHED,\s*409,\s*undefined,\s*\{\s*limit,\s*used:/.test(tx);
});
assert('⛔ an EXPIRED invitation to the same address is retired (→ removed, invite_revoked) before the new row', () => {
  const tx = callsOf(methodBody(management, 'async invite('), 'transactionManager.runInTransactionWithRetry')[0] ?? '';
  const retire = tx.indexOf("'invite.expires_at': { $lte: now }");
  const create = tx.indexOf('TeamMemberModel.create([');
  return retire !== -1 && create !== -1 && retire < create && /ended_reason:\s*'invite_revoked'/.test(tx);
});
assert('a resend of an EXPIRED invitation re-checks the seat (it takes one again); a live one does not', () =>
  /isInvitationLive\(row,\s*now\)\s*\?\s*null\s*:\s*await this\.seatLimit\(ctx\)/.test(methodBody(management, 'async resend(')));
assert('invitations are refused during a pending role closure (invite AND resend)', () =>
  /closures\.findPending\(ctx\.ownerUserId,\s*ctx\.businessType/.test(management)
  && /assertNoPendingClosure\(ctx\)/.test(methodBody(management, 'async invite('))
  && /assertNoPendingClosure\(ctx\)/.test(methodBody(management, 'async resend(')));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 4 role contents and assignments — the LIVE catalog');

const vendorOwnerOnly = permissionsFor('vendor').filter((e) => e.ownerOnly).map((e) => e.key);
const agencyOwnerOnly = permissionsFor('agency').filter((e) => e.ownerOnly).map((e) => e.key);
assert('every owner-only key of the catalog is refused in a custom role (vendor + agency)', () =>
  vendorOwnerOnly.length > 0 && agencyOwnerOnly.length > 0
  && vendorOwnerOnly.every((k) => customRoleContentViolation('vendor', ['orders.read', k])?.code === 'TEAM_PERMISSION_OWNER_ONLY')
  && agencyOwnerOnly.every((k) => customRoleContentViolation('agency', [k])?.code === 'TEAM_PERMISSION_OWNER_ONLY'));
assert('an unknown key is TEAM_PERMISSION_UNKNOWN (and wins over owner-only), details.keys names it', () => {
  const v = customRoleContentViolation('vendor', ['team.manage', 'orders.teleport']);
  return v?.code === 'TEAM_PERMISSION_UNKNOWN' && v.status === 422 && JSON.stringify(v.details.keys) === '["orders.teleport"]';
});
assert('a key of the OTHER business type is unknown here', () =>
  customRoleContentViolation('vendor', ['tracking.view'])?.code === 'TEAM_PERMISSION_UNKNOWN');
assert('every grantable key of the live catalog is accepted, financial ones included (D-5: by name)', () =>
  customRoleContentViolation('vendor', grantablePermissionsFor('vendor').map((e) => e.key)) === null
  && customRoleContentViolation('agency', grantablePermissionsFor('agency').map((e) => e.key)) === null);
assert('the d0b04af keys are live: orders.refund (financial) grantable by name; customers.manage in Order handler', () =>
  findPermission('vendor', 'orders.refund')?.financial === true
  && customRoleContentViolation('vendor', ['orders.refund']) === null
  && (findPreset('vendor', 'order_handler')?.permissions ?? []).includes('customers.manage'));
assert('an empty custom role is a schema refusal', () => customRoleContentViolation('vendor', [])?.status === 400);

const custom = { id: '65a0000000000000000000c1', name: 'Night shift', permissions: ['orders.read'] };
const tainted = { id: '65a0000000000000000000c2', name: 'Tainted', permissions: ['payouts.setup'] };
assert('1–5 roles: zero and six are refused', () =>
  roleAssignmentViolation('vendor', [], [])?.status === 400
  && roleAssignmentViolation('vendor', Array.from({ length: MAX_ROLES_PER_MEMBER + 1 }, (_, i) => ({ kind: 'custom' as const, roleId: `65a00000000000000000000${i}` })), [])?.status === 400);
assert('a duplicate role is refused', () =>
  roleAssignmentViolation('vendor', [{ kind: 'preset', key: 'manager' }, { kind: 'preset', key: 'manager' }], [])?.status === 400);
assert('an unknown preset key → TEAM_PERMISSION_UNKNOWN', () =>
  roleAssignmentViolation('vendor', [{ kind: 'preset', key: 'dispatcher' }], [])?.code === 'TEAM_PERMISSION_UNKNOWN'
  && roleAssignmentViolation('agency', [{ kind: 'preset', key: 'dispatcher' }], []) === null);
assert('a custom role not of this business (not among those found) → TEAM_PERMISSION_UNKNOWN', () =>
  roleAssignmentViolation('vendor', [{ kind: 'custom', roleId: custom.id }], [])?.code === 'TEAM_PERMISSION_UNKNOWN'
  && roleAssignmentViolation('vendor', [{ kind: 'custom', roleId: custom.id }, { kind: 'preset', key: 'support' }], [custom]) === null);
assert('⛔ a stored custom role naming an owner-only key → TEAM_PERMISSION_OWNER_ONLY', () =>
  roleAssignmentViolation('vendor', [{ kind: 'custom', roleId: tainted.id }], [tainted])?.code === 'TEAM_PERMISSION_OWNER_ONLY');
assert('extra topics: catalog topics pass, an unknown one is TEAM_PERMISSION_UNKNOWN', () =>
  extraTopicsViolation('vendor', topicsFor('vendor').map((t) => t.key)) === null
  && extraTopicsViolation('vendor', ['shipmentAssigned'])?.code === 'TEAM_PERMISSION_UNKNOWN');
assert('every error code the rules return is a registered code with a registry message', () =>
  ['TEAM_PERMISSION_UNKNOWN', 'TEAM_PERMISSION_OWNER_ONLY', 'TEAM_LOCATION_UNKNOWN', 'TEAM_INVITE_RESEND_LIMIT_REACHED']
    .every((c) => (ERROR_CODES as Record<string, string>)[c] === c && !!(DEFAULT_ERROR_MESSAGES as Record<string, string>)[c]));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 5 the permissions catalog the team screen shows');

const vendorView = permissionCatalogView('vendor', 'seller');
assert('it is exactly the grantable catalog (derived — no hard-coded list)', () =>
  JSON.stringify(vendorView.permissions.map((p) => p.key)) === JSON.stringify(grantablePermissionsFor('vendor', 'seller').map((e) => e.key)));
assert('⛔ no owner-only key is ever listed', () =>
  !vendorView.permissions.some((p) => vendorOwnerOnly.includes(p.key))
  && !permissionCatalogView('agency', null).permissions.some((p) => agencyOwnerOnly.includes(p.key)));
assert('a provider is not offered seller-only keys (inert for its kind)', () => {
  const provider = permissionCatalogView('vendor', 'provider').permissions.map((p) => p.key);
  return provider.includes('listings.manage') && !provider.includes('orders.read');
});
assert('flags and covered topics come through (financial, orders.read covers orderCreated)', () =>
  vendorView.permissions.find((p) => p.key === 'money.read')?.financial === true
  && (vendorView.permissions.find((p) => p.key === 'orders.read')?.coveredTopics ?? []).includes('orderCreated'));
assert('presets are listed read-only with five-language labels', () =>
  presetViews('vendor', 'seller').every((p) => SUPPORTED_LANGUAGES.every((l) => !!p.labels[l])));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 6 the reinstate rule');

assert('the OWNER\'s own suspension may be lifted', () => ownerReinstateVerdict({ status: 'suspended', suspended_reason: 'owner' }).ok);
assert('⛔ a plan-quota or admin suspension may not — the verdict carries status + reason for details', () => {
  const q = ownerReinstateVerdict({ status: 'suspended', suspended_reason: 'plan_quota' });
  const a = ownerReinstateVerdict({ status: 'suspended', suspended_reason: 'admin' });
  return !q.ok && !a.ok && (q as { suspendedReason: string }).suspendedReason === 'plan_quota'
    && (a as { status: string }).status === 'suspended';
});
assert('an active or removed member is not "reinstated"', () =>
  !ownerReinstateVerdict({ status: 'active' }).ok && !ownerReinstateVerdict({ status: 'removed' }).ok);
// WP-12 (admin verbs) made the lifted reason a variable: the owner path lifts ONLY `owner`
// suspensions and the administrator path ONLY `admin` ones — still enforced in the CAS FILTER.
assert('the reinstate CAS repeats the rule in its filter (status suspended AND the lifted reason)', () =>
  callsOf(methodBody(management, 'async reinstate('), 'TeamMemberModel.findOneAndUpdate').map(firstArg)
    .some((f) => /status:\s*'suspended'/.test(f) && /suspended_reason:\s*liftedReason\b/.test(f)));
assert('…and the lifted reason is the actor\'s own: owner → "owner", admin → "admin" (never plan_quota)', () =>
  /const liftedReason = suspensionReasonOf\(admin \? 'admin' : 'owner'\);/.test(methodBody(management, 'async reinstate('))
  && suspensionReasonOf('owner') === 'owner' && suspensionReasonOf('admin') === 'admin');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 7 locations and scope validation');

const depot1 = { _id: '65a0000000000000000000d1', label: 'Akwa depot', region: 'Littoral', city: 'Douala', geo: null } as never;
const depot2 = { _id: '65a0000000000000000000d2', label: null, region: null, city: null, geo: { components: { city: 'Yaoundé', region: 'Centre' } } } as never;
const agencyId = '65a0000000000000000000a1';
const vendorCatalog = vendorLocationCatalog(
  [{ _id: '65a0000000000000000000e1', label: 'Shop', city: 'Douala', state: null, geo: { components: { region: 'Littoral', city: 'Douala' } } }],
  [{ agencyId, agencyName: 'Fast', addresses: [depot1, depot2], stockLocationIds: [], productDepotIds: [null] }],
);
assert('vendor: own address + the depot its stock is at + "online & services"', () =>
  vendorCatalog.map((e) => `${e.kind}:${e.id}`).join(',')
    === `vendor_address:65a0000000000000000000e1,agency_depot:65a0000000000000000000d1,unlocated:${UNLOCATED_LOCATION_ID}`);
assert('⛔ a product naming NO depot is at the agency\'s PRIMARY (resolveHqAddress)', () =>
  vendorCatalog.some((e) => e.kind === 'agency_depot' && e.id === '65a0000000000000000000d1' && e.agency_id === agencyId));
assert('a counted stock row names its real depot; an id the agency no longer has contributes nothing', () => {
  const c = vendorLocationCatalog([], [{ agencyId, agencyName: null, addresses: [depot1, depot2], stockLocationIds: ['65a0000000000000000000d2', '65a0000000000000000000ff'], productDepotIds: [] }]);
  return c.filter((e) => e.kind === 'agency_depot').map((e) => e.id).join(',') === '65a0000000000000000000d2';
});
assert('each entry carries { kind, id, agency_id?, label, city, region }', () => {
  const d = vendorLocationCatalog([], [{ agencyId, agencyName: 'Fast', addresses: [depot1, depot2], stockLocationIds: ['65a0000000000000000000d2'], productDepotIds: [] }])[0];
  return d.label === 'Fast — depot 2' && d.city === 'Yaoundé' && d.region === 'Centre' && d.agency_id === agencyId;
});
const agencyCatalog = agencyLocationCatalog(agencyId, 'Fast', [depot1, depot2]);
assert('agency: its Magazin depots only — no "online & services"', () =>
  agencyCatalog.length === 2 && agencyCatalog.every((e) => e.kind === 'agency_depot'));
assert('scope: a location in the catalog passes; all:true ignores the list', () =>
  scopeViolation('vendor', { all: false, locations: [{ kind: 'vendor_address', id: '65a0000000000000000000e1' }] }, vendorCatalog) === null
  && scopeViolation('vendor', { all: true, locations: [{ kind: 'vendor_address', id: '65a00000000000000000beef' }] }, vendorCatalog) === null);
assert('⛔ a location the business does not have → TEAM_LOCATION_UNKNOWN', () =>
  scopeViolation('vendor', { all: false, locations: [{ kind: 'vendor_address', id: '65a00000000000000000beef' }] }, vendorCatalog)?.code === 'TEAM_LOCATION_UNKNOWN');
assert('⛔ the right depot id under the WRONG agency → TEAM_LOCATION_UNKNOWN', () =>
  scopeViolation('vendor', { all: false, locations: [{ kind: 'agency_depot', id: '65a0000000000000000000d1', agencyId: '65a0000000000000000000a2' }] }, vendorCatalog)?.code === 'TEAM_LOCATION_UNKNOWN');
assert('"online & services" is a vendor bucket; an agency asking for it is refused, not silently dropped', () =>
  scopeViolation('vendor', { all: false, locations: [], includeUnlocated: true }, vendorCatalog) === null
  && scopeViolation('agency', { all: false, locations: [{ kind: 'agency_depot', id: '65a0000000000000000000d1', agencyId }], includeUnlocated: true }, agencyCatalog)?.code === 'TEAM_LOCATION_UNKNOWN');
assert('a scope limited to nothing is a schema refusal', () =>
  scopeViolation('vendor', { all: false, locations: [] }, vendorCatalog)?.status === 400);
assert('stored scope: all:true stores an empty list; duplicates collapse; depots keep agency_id', () => {
  const s = toStoredScope({ all: false, locations: [{ kind: 'agency_depot', id: 'd', agencyId: 'a' }, { kind: 'agency_depot', id: 'd', agencyId: 'a' }] });
  return toStoredScope({ all: true, locations: [{ kind: 'vendor_address', id: 'x' }] }).locations.length === 0
    && s.locations.length === 1 && s.locations[0].agency_id === 'a';
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 8 the invitation copy — five languages');

const ctx = { businessName: 'Chez Ada', inviterName: 'Ada', roleLabels: 'Order handler', expiresInDays: 7 };
assert('every one of the five languages has every piece of copy', () =>
  JSON.stringify(invitationCopyLanguages()) === JSON.stringify(SUPPORTED_LANGUAGES));
assert('the email copy fills business, inviter, roles and days in every language', () =>
  SUPPORTED_LANGUAGES.every((lang) => {
    const c = invitationEmailCopy(lang, ctx);
    const all = `${c.subject} ${c.heading} ${c.message} ${c.expiry}`;
    return all.includes('Chez Ada') && all.includes('Ada') && c.message.includes('Order handler') && c.expiry.includes('7') && !/\{[a-z]+\}/.test(all);
  }));
assert('an unknown language falls back to English', () => invitationEmailCopy('xx', ctx).subject === invitationEmailCopy('en', ctx).subject);
assert('the WhatsApp body names {{1}} {{2}} {{3}} once each, in every language, and never opens or closes on one', () =>
  SUPPORTED_LANGUAGES.every((lang) => {
    const body = invitationWhatsAppBody(lang);
    const bare = body.replace(/\*/g, '');
    return ['{{1}}', '{{2}}', '{{3}}'].every((p) => body.split(p).length === 2)
      && !/^\s*\{\{\d\}\}/.test(bare) && !/\{\{\d\}\}[\s.]*$/.test(bare);
  }));
assert('the button label fits Meta\'s 25 characters in every language', () =>
  SUPPORTED_LANGUAGES.every((lang) => invitationWhatsAppButtonLabel(lang).length <= 25));
assert('body parameters are business · inviter · roles, in that order', () =>
  JSON.stringify(invitationWhatsAppParams(ctx)) === JSON.stringify(['Chez Ada', 'Ada', 'Order handler']));
assert('one template per app host: team_invitation_vendor / team_invitation_agency', () =>
  TEAM_INVITATION_TEMPLATE_NAMES.vendor === 'team_invitation_vendor' && TEAM_INVITATION_TEMPLATE_NAMES.agency === 'team_invitation_agency');
assert('the link is <APP_URL>/team-invitation?token=…; no base URL → no link', () =>
  invitationLink('https://vendor.wi-mall.com/', 'abc') === 'https://vendor.wi-mall.com/team-invitation?token=abc'
  && invitationLink(undefined, 'abc') === null && invitationUrlSuffix('a b') === 'team-invitation?token=a%20b');
const templatesDoc = read('api-doc/notifications/whatsapp-templates.md');
assert('both template names have approval copy in whatsapp-templates.md, all five languages', () =>
  templatesDoc.includes('`team_invitation_vendor`') && templatesDoc.includes('`team_invitation_agency`')
  && SUPPORTED_LANGUAGES.every((lang) => templatesDoc.includes(invitationWhatsAppButtonLabel(lang))));
const generator = stripComments(read('scripts/generate-whatsapp-templates.ts'));
assert('the generator emits them from the SAME copy file the send uses', () =>
  /from '\.\.\/src\/modules\/team\/domain\/team-invitation-copy'/.test(generator)
  && /invitationWhatsAppBody\(/.test(generator) && /\.\.\.teamInvitationPayloads/.test(generator));
assert('the email template exists and is requested by its literal name', () =>
  read('src/modules/mail/templates/team-invitation.hbs').includes('mail-button')
  && /template:\s*'team-invitation'/.test(read('src/modules/team/services/team-invitation-delivery.ts')));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 9 the owner DTO never carries the token or its hash');

const row = {
  _id: '65a0000000000000000000f1',
  business_type: 'vendor',
  status: 'invited',
  user_id: null,
  roles: [{ kind: 'preset', key: 'order_handler' }],
  extra_topics: [],
  scope: { all: true, locations: [], include_unlocated: false },
  invite: { channel: 'email', address: 'ada@example.com', token_hash: hashInviteToken(tokenA), expires_at: new Date(now.getTime() + 1000), sent_at: now, resend_count: 0 },
  created_at: now,
};
const view = memberView(row as never, [], 'en', { name: null, avatar: null, whatsapp: false, telegram: false }, now);
const serialised = JSON.stringify(view);
assert('⛔ no key named token / token_hash / tokenHash at any depth, and the digest is nowhere', () =>
  !/"token(_hash|Hash)?"\s*:/.test(serialised) && !serialised.includes(hashInviteToken(tokenA)));
assert('the view is whitelisted (memberView never spreads the row)', () =>
  !/\.\.\.row\b/.test(methodBody(stripComments(read('src/modules/team/domain/team-member-view.ts')), 'export function memberView(')));
assert('role labels resolve in the requested language; invitationLive reflects expiry', () =>
  memberView(row as never, [], 'fr', { name: null, avatar: null, whatsapp: false, telegram: false }, now).roleLabels[0] === 'Gestionnaire des commandes'
  && view.invitationLive === true
  && memberView(row as never, [], 'en', { name: null, avatar: null, whatsapp: false, telegram: false }, new Date(now.getTime() + 5000)).invitationLive === false);
assert('the owner controller answers only service views (no raw model access)', () =>
  !/TeamMemberModel|token_hash/.test(stripComments(read('src/modules/team/controllers/team-owner.controller.ts'))));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 10 ⛔ source scans');

const meService = stripComments(read('src/modules/team/services/team-me.service.ts'));
const services = { management, invitation: invitationService, me: meService };

assert('every transaction block writes its team_member_events row (record(…, session)) inside it', () => {
  const blocks = Object.values(services).flatMap((code) => callsOf(code, 'transactionManager.runInTransactionWithRetry'));
  const bad = blocks.filter((b) => !/\.record\(/.test(b) && !/this\.casAccept\(/.test(b));
  if (bad.length) console.error(`      blocks without an event row: ${bad.length}`);
  return blocks.length >= 12 && bad.length === 0;
});
assert('…and casAccept (shared by accept and register) records `accepted` in the session it is handed', () =>
  /type:\s*'accepted'[\s\S]*?\},\s*session\)/.test(methodBody(invitationService, 'private async casAccept(')));
assert('⛔ every Model.create in the team services is the ARRAY form with { session }', () => {
  const creates = Object.values(services).flatMap((code) => [...code.matchAll(/\b(\w+Model)\.create\(/g)].map((m) => callArgs(code, (m.index ?? 0) + m[0].length - 1)));
  return creates.length >= 3 && creates.every((args) => /^\s*\[/.test(args) && /\{\s*session\s*\}\s*$/.test(args));
});
assert('⛔ every team-row transition is a CAS: each findOneAndUpdate filter names the status it starts from', () => {
  const filters = Object.values(services).flatMap((code) => callsOf(code, 'TeamMemberModel.findOneAndUpdate').map(firstArg));
  const bad = filters.filter((f) => !/\bstatus:/.test(f));
  if (bad.length) console.error(`      filters without a status: ${bad.join(' | ')}`);
  return filters.length >= 10 && bad.length === 0;
});
assert('the member PATCH CAS also pins the version read (updated_at) — two tabs cannot overwrite', () =>
  callsOf(methodBody(management, 'async updateMember('), 'TeamMemberModel.findOneAndUpdate').map(firstArg)
    .some((f) => /updated_at:\s*row\.updated_at/.test(f)));
assert('a CAS miss answers 409 TEAM_MEMBER_STATUS_CONFLICT with details.status (casMissError)', () => {
  const helpers = stripComments(read('src/modules/team/services/team-write-helpers.ts'));
  return /TEAM_MEMBER_STATUS_CONFLICT,\s*409,\s*undefined,\s*\{\s*status:\s*row\.status/.test(helpers)
    && (management.match(/casMissError\(/g) ?? []).length >= 7;
});
assert('⛔ WhatsApp is gated: invite checks the flag FIRST (before any validation or write), resend too, the sender too', () => {
  const invite = methodBody(management, 'async invite(');
  const gate = invite.indexOf('teamWhatsAppInvitesEnabled()');
  return gate !== -1 && gate < invite.indexOf('assertNoPendingClosure') && gate < invite.indexOf('runInTransactionWithRetry')
    && /TEAM_WHATSAPP_INVITE_UNAVAILABLE,\s*422/.test(invite)
    && /teamWhatsAppInvitesEnabled\(\)/.test(methodBody(management, 'async resend('))
    && /if \(!teamWhatsAppInvitesEnabled\(\)\) return 'failed'/.test(stripComments(read('src/modules/team/services/team-invitation-delivery.ts')));
});
assert('the flag defaults to OFF and is documented in .env.example', () => {
  const saved = process.env.TEAM_WHATSAPP_INVITES_ENABLED;
  delete process.env.TEAM_WHATSAPP_INVITES_ENABLED;
  const off = teamWhatsAppInvitesEnabled() === false;
  process.env.TEAM_WHATSAPP_INVITES_ENABLED = 'true';
  const on = teamWhatsAppInvitesEnabled() === true;
  if (saved === undefined) delete process.env.TEAM_WHATSAPP_INVITES_ENABLED; else process.env.TEAM_WHATSAPP_INVITES_ENABLED = saved;
  return off && on && /^# TEAM_WHATSAPP_INVITES_ENABLED=false/m.test(read('.env.example'));
});
assert('⛔ register creates the user with roles: [] passed EXPLICITLY (the schema default is [\'customer\'])', () =>
  /UserModel\.create\(\[\{[\s\S]*?roles:\s*\[\],[\s\S]*?\}\],\s*\{\s*session\s*\}\)/.test(methodBody(invitationService, 'async register(')));
assert('register refuses an address an account already holds, and answers a workspace TICKET (no token, no cookie)', () => {
  const body = methodBody(invitationService, 'async register(');
  return /UserModel\.exists\(\{\s*\[field\]:\s*row\.invite\.address\s*\}\)/.test(body)
    && /workspaceService\.issueTicket\(user,\s*nowAuthTime\(\)\)/.test(body) && !/issueTokenPair|setAuthCookies/.test(body);
});
assert('accept refuses a mismatched address (TEAM_INVITE_ADDRESS_MISMATCH, hint) and maps E11000 to TEAM_ALREADY_MEMBER', () =>
  /TEAM_INVITE_ADDRESS_MISMATCH,\s*403,\s*undefined,\s*\{\s*hint:/.test(invitationService)
  && /isDuplicateKey\(error\)\)\s*throw createAppError\(ERROR_CODES\.TEAM_ALREADY_MEMBER,\s*409\)/.test(invitationService));
assert('⛔ emitViewerRevoked in suspend, remove, member PATCH (tracking.view lost), role PATCH and leave', () =>
  ['async suspend(', 'async remove(', 'async updateMember('].every((m) => /emitViewerRevoked\(/.test(methodBody(management, m)))
  && /emitViewerRevoked\(/.test(methodBody(management, 'private async revokeLostTrackingForRole('))
  && /revokeLostTrackingForRole\(/.test(methodBody(management, 'async updateRole('))
  && /emitViewerRevoked\(/.test(methodBody(meService, 'async leave(')));
assert('…each INSIDE the transaction (it is handed the session)', () =>
  [...management.matchAll(/emitViewerRevoked\(/g), ...meService.matchAll(/emitViewerRevoked\(/g)].length >= 5
  && callsOf(management, 'emitViewerRevoked').concat(callsOf(meService, 'emitViewerRevoked')).every((a) => /,\s*session\s*$/.test(a.trim())));
assert('⛔ quota.capacity_freed is published AFTER commit when a seat is freed: remove, leave, revoke, decline', () => {
  const after = (body: string) => body.indexOf('publishSeatFreed(') > body.lastIndexOf('runInTransactionWithRetry(');
  return after(methodBody(management, 'async remove(')) && after(methodBody(management, 'async revoke('))
    && after(methodBody(meService, 'async leave(')) && after(methodBody(invitationService, 'async decline('))
    && /eventBus\.publish\('quota\.capacity_freed'/.test(read('src/modules/team/services/team-write-helpers.ts'));
});
assert('custom roles: name unique (pre-check AND E11000), in-use delete refused with details.members', () =>
  /TEAM_ROLE_NAME_TAKEN/.test(methodBody(management, 'async createRole('))
  && /isDuplicateKey\(error\)\)\s*throw createAppError\(ERROR_CODES\.TEAM_ROLE_NAME_TAKEN/.test(methodBody(management, 'async createRole('))
  && /TEAM_ROLE_IN_USE,\s*409,\s*undefined,\s*\{\s*members\s*\}/.test(methodBody(management, 'async deleteRole(')));
assert('the resend ceiling is enforced in the pre-check AND the CAS filter', () => {
  const body = methodBody(management, 'async resend(');
  return /TEAM_INVITE_RESEND_LIMIT_REACHED/.test(body) && /'invite\.resend_count':\s*\{\s*\$lt:\s*MAX_INVITE_RESENDS\s*\}/.test(body);
});

// Routes and mounts
const vendorTeam = stripComments(read('src/modules/team/routes/vendor-team.routes.ts'));
const agencyTeam = stripComments(read('src/modules/team/routes/agency-team.routes.ts'));
assert('owner routers: requireAuth → requireRole → (vendor) requireVendorKind(both) → ownerOnly(), router-level, in that order', () => {
  const order = (code: string, steps: string[]) => steps.every((s, i) => i === 0 || code.indexOf(s) > code.indexOf(steps[i - 1]));
  return order(vendorTeam, ['router.use(requireAuth)', "router.use(requireRole(['vendor']))", "router.use(requireVendorKind('both'))", 'router.use(requirePermission.ownerOnly())', 'router.get('])
    && order(agencyTeam, ['router.use(requireAuth)', "router.use(requireRole(['agency']))", 'router.use(requirePermission.ownerOnly())', 'router.get(']);
});
// 15 (WP-4) + `GET /activity` (WP-10, the owner's audit view).
assert('the two owner routers serve the same 16 routes', () => {
  const routes = (code: string) => [...code.matchAll(/router\.(get|post|patch|delete)\('([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`).sort().join(',');
  return routes(vendorTeam) === routes(agencyTeam) && routes(vendorTeam).split(',').length === 16;
});
const publicRoutes = stripComments(read('src/modules/team/routes/team-invitation-public.routes.ts'));
const acceptRoutes = stripComments(read('src/modules/team/routes/team-invitation.routes.ts'));
const meRoutes = stripComments(read('src/modules/team/routes/me-team.routes.ts'));
assert('the invitee public router has no requireAuth (preview / register / decline only)', () =>
  !/requireAuth/.test(publicRoutes) && (publicRoutes.match(/router\.(get|post)\(/g) ?? []).length === 3 && !/accept/.test(publicRoutes));
assert('accept is requireAuth + personal(); every /me team route is requireAuth + personal()', () =>
  /'\/:token\/accept',\s*requireAuth,\s*requireVendorKind\('both'\),\s*requirePermission\.personal\(\)/.test(acceptRoutes)
  && (meRoutes.match(/requireAuth,\s*requireVendorKind\('both'\),\s*requirePermission\.personal\(\)/g) ?? []).length === 3);
const index = stripComments(read('src/api/index.ts'));
assert('api/index.ts mounts /vendor/team, /agency/team, /me/team-memberships, /me/team-settings ABOVE /me', () => {
  const me = index.indexOf("router.use('/me', userAccountRoutes)");
  return ["router.use('/vendor/team', vendorTeamRoutes)", "router.use('/agency/team', agencyTeamRoutes)"].every((m) => index.includes(m))
    && ["router.use('/me/team-memberships'", "router.use('/me/team-settings'"].every((m) => index.indexOf(m) !== -1 && index.indexOf(m) < me);
});
assert('⛔ /team-invitations runs the STRICT credential limiter BEFORE both invitation routers', () => {
  const limiter = index.indexOf("router.use('/team-invitations', authRateLimiter)");
  return limiter !== -1
    && limiter < index.indexOf("router.use('/team-invitations', teamInvitationRoutes)")
    && limiter < index.indexOf("router.use('/team-invitations', teamInvitationPublicRoutes)");
});
assert('…and auth-paths.ts classifies it, with a reason', () =>
  STRICT_CREDENTIAL_MOUNTS.some((e) => e.prefix === '/api/team-invitations' && e.reason.length > 40));

// The personal-route audit
assert('⛔ personal routes never hand a staff session\'s BUSINESS to the person\'s own operations', () => {
  const files = [
    'src/modules/users/contact-change.controller.ts',
    'src/modules/phone-verification/phone-verification.controller.ts',
  ];
  const userController = stripComments(read('src/modules/users/user.controller.ts'));
  return files.every((f) => {
    const code = stripComments(read(f));
    return !/role_entity\._id/.test(code) && /personalRoleEntityId\(req\)/.test(code);
  }) && /roleEntityId:\s*await personalRoleEntityId\(req\)/.test(methodBody(userController, 'static updatePassword'));
});
assert('the referral application files a staff session under the PERSON\'s own role, never the business type', () => {
  const code = stripComments(read('src/modules/referrals/controllers/me-referral.controller.ts'));
  return /referralPartnerService\.apply\(req\.auth!\.user\.id,\s*applyingRoleOf\(req\)/.test(code) && /isStaffSession\(req\)/.test(code);
});
assert('personalRoleEntityId: owner path reads role_entity, staff path looks up the person\'s OWN profile by user_id', () => {
  const code = stripComments(read('src/modules/team/services/personal-actor.ts'));
  return /if \(!isStaffSession\(req\)\) return auth\.role_entity/.test(code) && /findOne\(\{\s*user_id:\s*userId\s*\}\)/.test(code);
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 11 O-11 — signing up through an invitation requires the Terms, as every sign-up does');

const termsIssue = (r: { success: boolean; error?: { issues: Array<{ path: Array<string | number>; message: string }> } }) =>
  !r.success && !!r.error?.issues.some((i) => i.path.join('.') === 'terms_accepted' && i.message === TERMS_REQUIRED_MESSAGE);
const goodBody = { password: 'Verify-Team-Pass-1!', displayName: 'Ada' };
assert('⛔ register without terms_accepted → refused on `terms_accepted` with the sign-up message', () =>
  termsIssue(InviteRegisterSchema.safeParse(goodBody) as never));
assert('⛔ terms_accepted: false → refused the same way', () =>
  termsIssue(InviteRegisterSchema.safeParse({ ...goodBody, terms_accepted: false }) as never));
assert('terms_accepted: true → accepted', () =>
  InviteRegisterSchema.safeParse({ ...goodBody, terms_accepted: true }).success);
assert('a non-boolean is a schema refusal, never coerced', () =>
  !InviteRegisterSchema.safeParse({ ...goodBody, terms_accepted: 'yes' }).success);
assert('the field and the message are the ones POST /auth/register uses (TERMS_REQUIRED_ROLES covers vendor + agency)', () => {
  const r = AuthRegisterSchema.safeParse({ phone: '+237690000199', name: 'Ada', password: 'secret12', role: 'vendor' });
  return termsIssue(r as never) && ['vendor', 'agency'].every((role) => TERMS_REQUIRED_ROLES.includes(role));
});
const registerBody = methodBody(invitationService, 'async register(');
assert('the service refuses without it too (defence in depth) — 400 VALIDATION_ERROR, the same message', () =>
  /if \(input\.terms_accepted !== true\)\s*\{\s*throw createAppError\(ERROR_CODES\.VALIDATION_ERROR,\s*400,\s*TERMS_REQUIRED_MESSAGE/.test(registerBody)
  && registerBody.indexOf('input.terms_accepted !== true') < registerBody.indexOf('runInTransactionWithRetry'));
assert('⛔ the acceptance is recorded ON CREATE, in the transaction, as AuthService.register records it ({ role, accepted_at })', () =>
  /UserModel\.create\(\[\{[\s\S]*?terms_acceptances:\s*\[\{\s*role:\s*row\.business_type,\s*accepted_at:\s*now\s*\}\][\s\S]*?\}\],\s*\{\s*session\s*\}\)/.test(registerBody)
  && /terms_acceptances:\s*input\.terms_accepted\s*\?\s*\[\{\s*role,\s*accepted_at:/.test(stripComments(read('src/modules/auth/auth.service.ts'))));
assert('the controller parses with the team RegisterSchema (the terms rule) before calling the service', () =>
  /const input = RegisterSchema\.parse\(req\.body\);\s*sendSuccess\(res, await teamInvitationService\.register\(tokenOf\(req\), input\)/
    .test(stripComments(read('src/modules/team/controllers/team-invitation.controller.ts'))));

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

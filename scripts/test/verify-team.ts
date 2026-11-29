/**
 * verify:team — team accounts against REAL infrastructure (TEAM-ACCOUNTS-PLAN § WP-13).
 *
 * Grows with each work package. Today it covers WP-5 (staff sessions + workspace sign-in): the
 * flows `test:team` can only pin by pure function and source scan. Booted in-process, called over
 * real HTTP, so cookies, the bearer envelope and `requireAuth` are exercised rather than asserted.
 *
 *   - a single-workspace login is unchanged (body shape, cookies, no `step`);
 *   - a multi-workspace login answers `choose_workspace` with a ticket and sets NO cookie;
 *   - the ticket redeems ONCE, into a staff session that acts as the business;
 *   - a staff session is refused outside its permissions and inside them is served;
 *   - suspension and removal bite on the NEXT request, on the access path AND the refresh path;
 *   - refresh and auth-me keep `tm`; auth-me for the person's own role drops it;
 *   - switch-workspace re-issues in the same app and hands off to another; the handoff code
 *     redeems once; `auth_time` survives all of it (the 90-day cap is never reset).
 *
 * ⛔ It REFUSES any MongoDB other than localhost / 127.0.0.1 and never reads `.env`'s MONGO_URI:
 * pass one on the command line (default `mongodb://127.0.0.1:27117/?replicaSet=rs0`). It works
 * in its own database, `verify_team`, which it drops before and after. Redis is forced to
 * `redis://127.0.0.1:6379` (the rate limiter fails open without it, but a hanging connect slows
 * every request).
 *
 * Seeds its own users / vendors / agency / team rows directly for the WP-5 sections, and since
 * WP-4 drives the team API itself (§ 8): invite → accept, invite → register (ticket → sign-in),
 * the address mismatch, seats incl. pending invitations, custom roles (owner-only key refused,
 * role in use refused), revoke, resend, decline, suspend / reinstate (and the two reinstatements
 * an owner may not do), removal on the next request, leave, a pending role closure, the WhatsApp
 * gate, and the expired-invitation re-invite. Mail goes to the CONSOLE provider (forced below):
 * invitation tokens are never returned by the API, so the suite plants a known one on the row
 * after each invite — exactly what reading the link out of the message would give.
 *
 * Run (throwaway replica set):
 *   mongod --replSet rs0 --port 27117 --dbpath <scratch>   (+ rs.initiate())
 *   redis-server --port 6379 --save "" --appendonly no
 *   MONGO_URI=mongodb://127.0.0.1:27117/?replicaSet=rs0 npm run verify:team
 */
const CLI_MONGO_URI = process.env.MONGO_URI;

import dotenv from 'dotenv';
dotenv.config();

process.env.JWT_SECRET ||= 'verify-team-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET ||= 'verify-team-refresh-secret-0123456789abcdef';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
// This suite signs in ~20 times a minute from one IP, which is exactly what the 20/min credential
// bucket exists to refuse. Raised for THIS process only; the production number is untouched.
process.env.RATE_LIMIT_AUTH_PER_MIN = '1000';
// The handoff URLs this suite expects. Overridden so a developer's .env cannot change the answer.
process.env.VENDOR_APP_URL = 'https://vendor.verify.test';
process.env.AGENCY_APP_URL = 'https://agency.verify.test';
process.env.STOREFRONT_URL = 'https://shop.verify.test';
// WP-4: invitations must never leave this machine — the console provider prints and delivers
// nothing — and WhatsApp invitations are proven OFF by default.
process.env.MAIL_PROVIDER = 'console';
process.env.TEAM_WHATSAPP_INVITES_ENABLED = 'false';

import http from 'http';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';

import { app } from '../../src/app';
import { UserModel } from '../../src/modules/users/user.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { DeliveryAgencyModel } from '../../src/modules/delivery/delivery-agency.model';
import { StoreModel } from '../../src/modules/store/models/store.model';
import { AgencyMagazinModel } from '../../src/modules/magazin/models/magazin.model';
import { TeamMemberModel } from '../../src/modules/team/models/team-member.model';
import { AuthOneTimeCodeModel } from '../../src/modules/auth/models/auth-one-time-code.model';
import { closeRedisClients } from '../../src/infra/redis/redis.factory';
import { TeamRoleModel } from '../../src/modules/team/models/team-role.model';
import { TeamMemberEventModel } from '../../src/modules/team/models/team-member-event.model';
import { PricingPlanModel } from '../../src/modules/billing/models/pricing-plan.model';
import { SubscriberPlanModel } from '../../src/modules/billing/models/subscriber-plan.model';
import { RoleClosureRequestModel } from '../../src/modules/role-closure/models/role-closure-request.model';
import { generateInviteToken, hashInviteToken } from '../../src/modules/team/domain/team-invitation';

const DEFAULT_URI = 'mongodb://127.0.0.1:27117/?replicaSet=rs0';
const DB_NAME = 'verify_team';
const PASSWORD = 'Verify-Team-Pass-1!';

let passed = 0;
let failed = 0;

async function assert(name: string, fn: () => Promise<boolean> | boolean): Promise<void> {
  try {
    if (await fn()) {
      console.log(`  ✅ ${name}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${name}`);
      failed++;
    }
  } catch (err) {
    console.error(`  ❌ THROW: ${name} — ${(err as Error).message}`);
    failed++;
  }
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────

let base = '';

interface Reply {
  status: number;
  body: { success?: boolean; data?: Record<string, any>; error?: { code?: string; details?: Record<string, unknown> } };
  cookies: Record<string, string>;
}

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}): Promise<Reply> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const cookies: Record<string, string> = {};
  for (const raw of res.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const at = pair.indexOf('=');
    cookies[pair.slice(0, at)] = pair.slice(at + 1);
  }
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {}, cookies };
}

const cookieHeader = (cookies: Record<string, string>): string =>
  Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
const claims = (token: string | undefined): Record<string, any> => (token ? jwt.decode(token) as Record<string, any> : {});
const codeOf = (reply: Reply): string | undefined => reply.body.error?.code;

// ── Fixtures ─────────────────────────────────────────────────────────────────

const ids = {
  ownerP: new Types.ObjectId(), vendorV2: new Types.ObjectId(),
  ownerO: new Types.ObjectId(), vendorV: new Types.ObjectId(),
  ownerA: new Types.ObjectId(), agencyA: new Types.ObjectId(),
  staffS: new Types.ObjectId(), customerS: new Types.ObjectId(),
  staffT: new Types.ObjectId(),
  rowSV: new Types.ObjectId(), rowSV2: new Types.ObjectId(), rowSA: new Types.ObjectId(), rowTV: new Types.ObjectId(),
};
const PHONE = {
  P: '+237690000101', O: '+237690000102', A: '+237690000103', S: '+237690000104', T: '+237690000105',
};

/** Distinct join dates, oldest first, so the expected workspace order is a fact, not a race. */
let joinedOffset = 0;

function teamRow(_id: Types.ObjectId, businessType: 'vendor' | 'agency', businessId: Types.ObjectId, userId: Types.ObjectId, preset: string) {
  joinedOffset += 1;
  return {
    _id,
    business_type: businessType,
    business_id: businessId,
    user_id: userId,
    status: 'active',
    is_member: true,
    roles: [{ kind: 'preset', key: preset }],
    scope: { all: true, locations: [], include_unlocated: true },
    invite: {
      channel: 'email',
      address: `staff-${String(_id).slice(-6)}@verify.test`,
      token_hash: null,
      expires_at: new Date(Date.now() + 86_400_000),
      sent_at: new Date(),
      invited_by_user_id: new Types.ObjectId(),
    },
    joined_at: new Date(Date.UTC(2026, 0, 1) + joinedOffset * 60_000),
  };
}

async function seed(): Promise<void> {
  const hash = await bcrypt.hash(PASSWORD, 10);
  await UserModel.create([
    { _id: ids.ownerP, login_phone: PHONE.P, password_hash: hash, roles: ['vendor'], status: 'active' },
    { _id: ids.ownerO, login_phone: PHONE.O, password_hash: hash, roles: ['vendor'], status: 'active' },
    { _id: ids.ownerA, login_phone: PHONE.A, password_hash: hash, roles: ['agency'], status: 'active' },
    { _id: ids.staffS, login_phone: PHONE.S, password_hash: hash, roles: ['customer'], status: 'active' },
    // A brand-new staff account holds NO role of its own (§ 2.2) — `[]`, not the schema default.
    { _id: ids.staffT, login_phone: PHONE.T, password_hash: hash, roles: [], status: 'active' },
  ]);
  await VendorModel.create([
    { _id: ids.vendorV2, user_id: ids.ownerP, display_name: 'Owner P', phone: PHONE.P, kind: 'seller' },
    { _id: ids.vendorV, user_id: ids.ownerO, display_name: 'Owner O', phone: PHONE.O, kind: 'seller' },
  ]);
  // A payout destination on the owner's vendor — written raw, the suite only needs it PRESENT so
  // it can prove a staff session is never shown it.
  await VendorModel.collection.updateOne(
    { _id: ids.vendorV },
    { $set: { payout_details: [{ kind: 'mobile_money', phone_number: '+237690000999', account_name: 'Owner O' }] } },
  );
  await StoreModel.create([
    { vendor_id: ids.vendorV, name: 'Verify Shop O', slug: 'verify-team-shop-o' },
    { vendor_id: ids.vendorV2, name: 'Verify Shop P', slug: 'verify-team-shop-p' },
  ]);
  await DeliveryAgencyModel.create([{ _id: ids.agencyA, user_id: ids.ownerA, display_name: 'Owner A', phone: PHONE.A }]);
  await AgencyMagazinModel.collection.insertOne({ agency_id: ids.agencyA, name: 'Verify Agency A' });
  await CustomerModel.create([{ _id: ids.customerS, user_id: ids.staffS, name: 'Staff S', phone: PHONE.S }]);
  await TeamMemberModel.create([
    teamRow(ids.rowSV, 'vendor', ids.vendorV, ids.staffS, 'order_handler'),
    teamRow(ids.rowSV2, 'vendor', ids.vendorV2, ids.staffS, 'manager'),
    teamRow(ids.rowSA, 'agency', ids.agencyA, ids.staffS, 'dispatcher'),
    teamRow(ids.rowTV, 'vendor', ids.vendorV, ids.staffT, 'manager'),
  ]);
}

// ── The suite ────────────────────────────────────────────────────────────────

async function run(): Promise<void> {
  console.log('\n▶ 1. A single-workspace login is unchanged');

  const pLogin = await call('POST', '/api/auth/login', { body: { identifier: PHONE.P, password: PASSWORD } });
  await assert('no role, one workspace → 200, signed in as the vendor, both cookies', () =>
    pLogin.status === 200 && pLogin.body.data?.role === 'vendor'
    && String(pLogin.body.data?.role_entity?._id) === String(ids.vendorV2)
    && !!pLogin.cookies.access_token && !!pLogin.cookies.refresh_token);
  await assert('…the body is today\'s shape: no `step`, no `workspaceId`, no tokens', () =>
    Object.keys(pLogin.body.data ?? {}).sort().join(',') === 'role,role_entity,user,vendorKind');
  await assert('…and the owner token carries no `tm` claim', () => !('tm' in claims(pLogin.cookies.access_token)));
  const pLegacy = await call('POST', '/api/auth/login', { body: { identifier: PHONE.P, password: PASSWORD, role: 'vendor' } });
  await assert('legacy `role` still works the same way', () => pLegacy.status === 200 && pLegacy.body.data?.role === 'vendor');
  const pCtx = await call('GET', '/api/me/team-context', { cookie: cookieHeader(pLogin.cookies) });
  await assert('an owner\'s team context: isOwner, every permission, all locations', () =>
    pCtx.status === 200 && pCtx.body.data?.isOwner === true && pCtx.body.data?.workspaceId === 'own:vendor'
    && (pCtx.body.data?.permissions as string[]).includes('money.read') && pCtx.body.data?.scope?.all === true);

  console.log('\n▶ 2. A multi-workspace login answers choose_workspace');

  const sLogin = await call('POST', '/api/auth/login', { body: { identifier: PHONE.S, password: PASSWORD } });
  const workspaces = (sLogin.body.data?.workspaces ?? []) as Array<Record<string, any>>;
  await assert('200 { step: choose_workspace, ticket, workspaces } and NO cookie', () =>
    sLogin.status === 200 && sLogin.body.data?.step === 'choose_workspace'
    && typeof sLogin.body.data?.ticket === 'string' && sLogin.body.data?.ticketExpiresIn === 300
    && Object.keys(sLogin.cookies).length === 0);
  await assert('the list: own customer + two vendor seats + one agency seat, with business names and labels', () =>
    workspaces.map((w) => w.id).join(',')
      === ['own:customer', `team:${ids.rowSV}`, `team:${ids.rowSV2}`, `team:${ids.rowSA}`].join(',')
    && workspaces[1].businessName === 'Verify Shop O' && workspaces[3].businessName === 'Verify Agency A'
    && Array.isArray(workspaces[1].roleLabels) && workspaces[1].roleLabels.length === 1);
  await assert('the ticket is stored HASHED (the raw value is nowhere in the collection)', async () => {
    const rows = await AuthOneTimeCodeModel.find({}).lean();
    return rows.length === 1 && !JSON.stringify(rows).includes(sLogin.body.data?.ticket);
  });
  const ticketAuthTime = (await AuthOneTimeCodeModel.findOne({}).lean())?.auth_time;

  console.log('\n▶ 3. The ticket redeems once, into a staff session acting as the business');

  const redeem = await call('POST', '/api/auth/workspace', { body: { ticket: sLogin.body.data?.ticket, workspaceId: `team:${ids.rowSV}` } });
  const staffCookie = cookieHeader(redeem.cookies);
  const staffAccess = claims(redeem.cookies.access_token);
  await assert('200, both cookies, role vendor, role_entity is the BUSINESS, workspaceId team:<id>', () =>
    redeem.status === 200 && !!redeem.cookies.access_token && !!redeem.cookies.refresh_token
    && redeem.body.data?.role === 'vendor' && String(redeem.body.data?.role_entity?._id) === String(ids.vendorV)
    && redeem.body.data?.workspaceId === `team:${ids.rowSV}`);
  await assert('both tokens carry tm, and auth_time is the ticket\'s (not re-stamped)', () =>
    staffAccess.tm === String(ids.rowSV) && claims(redeem.cookies.refresh_token).tm === String(ids.rowSV)
    && staffAccess.auth_time === ticketAuthTime && claims(redeem.cookies.refresh_token).auth_time === ticketAuthTime);
  await assert('the business as staff see it carries no payout destination', () =>
    !('payout_details' in (redeem.body.data?.role_entity ?? {})));
  const again = await call('POST', '/api/auth/workspace', { body: { ticket: sLogin.body.data?.ticket, workspaceId: `team:${ids.rowSV}` } });
  await assert('the same ticket again → 401 AUTH_WORKSPACE_TICKET_INVALID', () =>
    again.status === 401 && codeOf(again) === 'AUTH_WORKSPACE_TICKET_INVALID');

  const me = await call('GET', '/api/auth/me', { cookie: staffCookie });
  await assert('GET /auth/me as staff: the staff USER, the vendor role, the business entity', () =>
    me.status === 200 && String(me.body.data?.user?._id) === String(ids.staffS)
    && me.body.data?.role === 'vendor' && String(me.body.data?.role_entity?._id) === String(ids.vendorV)
    && !('payout_details' in (me.body.data?.role_entity ?? {})));
  const ctx = await call('GET', '/api/me/team-context', { cookie: staffCookie });
  await assert('team context: not owner, order_handler keys, no money, its labels', () =>
    ctx.status === 200 && ctx.body.data?.isOwner === false && ctx.body.data?.workspaceId === `team:${ids.rowSV}`
    && (ctx.body.data?.permissions as string[]).includes('orders.manage')
    && !(ctx.body.data?.permissions as string[]).includes('money.read')
    && (ctx.body.data?.roleLabels as string[]).length === 1);
  const orders = await call('GET', '/api/vendor/orders', { cookie: staffCookie });
  await assert('a permitted route (orders.read) is served for the business', () => orders.status === 200);
  const profile = await call('GET', '/api/vendor/profile', { cookie: staffCookie });
  await assert('a route outside the roles (store.edit) → 403 AUTH_TEAM_PERMISSION_FORBIDDEN (WP-1 declaration)', () =>
    profile.status === 403 && codeOf(profile) === 'AUTH_TEAM_PERMISSION_FORBIDDEN');
  const list = await call('GET', '/api/me/workspaces', { cookie: staffCookie });
  await assert('GET /api/me/workspaces flags the current one', () =>
    list.status === 200 && list.body.data?.current === `team:${ids.rowSV}`
    && (list.body.data?.workspaces as Array<Record<string, any>>).filter((w) => w.current === true).length === 1);

  console.log('\n▶ 4. Suspension and removal bite on the NEXT request');

  await TeamMemberModel.updateOne({ _id: ids.rowSV }, { $set: { status: 'suspended' } });
  const suspended = await call('GET', '/api/auth/me', { cookie: staffCookie });
  await assert('suspended → the next request is 403 AUTH_TEAM_MEMBER_SUSPENDED', () =>
    suspended.status === 403 && codeOf(suspended) === 'AUTH_TEAM_MEMBER_SUSPENDED');
  const refreshWhileSuspended = await call('POST', '/api/auth/mobile/refresh', { body: { refreshToken: redeem.cookies.refresh_token } });
  await assert('…and the refresh token is refused too (the 30-day eviction point)', () =>
    refreshWhileSuspended.status === 403 && codeOf(refreshWhileSuspended) === 'AUTH_TEAM_MEMBER_SUSPENDED');
  await TeamMemberModel.updateOne({ _id: ids.rowSV }, { $set: { status: 'active' } });
  await assert('reinstated → the same session works again (no blacklist)', async () =>
    (await call('GET', '/api/auth/me', { cookie: staffCookie })).status === 200);

  console.log('\n▶ 5. Bearer namespace: login into a workspace, refresh and auth-me keep tm');

  const mLogin = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.S, password: PASSWORD, workspaceId: `team:${ids.rowSA}` } });
  const mTokens = mLogin.body.data?.tokens ?? {};
  const mAuthTime = claims(mTokens.accessToken).auth_time;
  await assert('login with workspaceId → data.tokens with tm, role agency, NO cookie', () =>
    mLogin.status === 200 && mLogin.body.data?.role === 'agency' && claims(mTokens.accessToken).tm === String(ids.rowSA)
    && Object.keys(mLogin.cookies).length === 0);
  const mRefresh = await call('POST', '/api/auth/mobile/refresh', { body: { refreshToken: mTokens.refreshToken } });
  await assert('refresh: the new pair keeps tm AND auth_time', () =>
    mRefresh.status === 200 && claims(mRefresh.body.data?.tokens?.accessToken).tm === String(ids.rowSA)
    && claims(mRefresh.body.data?.tokens?.refreshToken).tm === String(ids.rowSA)
    && claims(mRefresh.body.data?.tokens?.accessToken).auth_time === mAuthTime);
  const mAuthMe = await call('GET', '/api/auth/mobile/auth-me/agency', { bearer: mTokens.accessToken });
  await assert('auth-me for the session\'s role keeps tm and auth_time; role_entity is the agency', () =>
    mAuthMe.status === 200 && claims(mAuthMe.body.data?.tokens?.accessToken).tm === String(ids.rowSA)
    && claims(mAuthMe.body.data?.tokens?.accessToken).auth_time === mAuthTime
    && String(mAuthMe.body.data?.role_entity?._id) === String(ids.agencyA));
  const mOwn = await call('GET', '/api/auth/mobile/auth-me/customer', { bearer: mTokens.accessToken });
  await assert('auth-me for the person\'s OWN role (customer) drops tm — the legacy role switch', () =>
    mOwn.status === 200 && mOwn.body.data?.role === 'customer' && !('tm' in claims(mOwn.body.data?.tokens?.accessToken))
    && claims(mOwn.body.data?.tokens?.accessToken).auth_time === mAuthTime);
  const legacyAgency = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.S, password: PASSWORD, role: 'agency' } });
  await assert('legacy role not held, ONE seat of it → straight into that seat', () =>
    legacyAgency.status === 200 && claims(legacyAgency.body.data?.tokens?.accessToken).tm === String(ids.rowSA));
  const legacyVendor = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.S, password: PASSWORD, role: 'vendor' } });
  await assert('legacy role not held, TWO seats of it → choose_workspace filtered to that role', () =>
    legacyVendor.status === 200 && legacyVendor.body.data?.step === 'choose_workspace'
    && (legacyVendor.body.data?.workspaces as Array<Record<string, any>>).length === 2);
  const notYours = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.S, password: PASSWORD, workspaceId: `team:${ids.rowTV}` } });
  await assert('a workspaceId that is someone else\'s seat → 403 AUTH_WORKSPACE_UNAVAILABLE', () =>
    notYours.status === 403 && codeOf(notYours) === 'AUTH_WORKSPACE_UNAVAILABLE');
  const wrongPassword = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.S, password: 'nope', workspaceId: `team:${ids.rowTV}` } });
  await assert('…and with a WRONG password it is the credential error, never a workspace oracle', () =>
    wrongPassword.status === 401 && codeOf(wrongPassword) === 'AUTH_INVALID_CREDENTIALS');

  const tLogin = await call('POST', '/api/auth/login', { body: { identifier: PHONE.T, password: PASSWORD } });
  await assert('a person who is ONLY staff (roles: []) signs straight in as staff', () =>
    tLogin.status === 200 && tLogin.body.data?.role === 'vendor' && claims(tLogin.cookies.access_token).tm === String(ids.rowTV));

  console.log('\n▶ 6. switch-workspace: same app re-issues, another app hands off; auth_time survives');

  const sameApp = await call('POST', '/api/auth/switch-workspace', { cookie: staffCookie, body: { workspaceId: `team:${ids.rowSV2}` } });
  await assert('vendor → another vendor seat: new cookies, new tm, SAME auth_time', () =>
    sameApp.status === 200 && claims(sameApp.cookies.access_token).tm === String(ids.rowSV2)
    && claims(sameApp.cookies.access_token).auth_time === ticketAuthTime
    && sameApp.body.data?.workspaceId === `team:${ids.rowSV2}`);
  const toAgency = await call('POST', '/api/auth/switch-workspace', { cookie: staffCookie, body: { workspaceId: `team:${ids.rowSA}` } });
  const handoffUrl = String(toAgency.body.data?.handoff?.url ?? '');
  await assert('vendor → agency seat: { handoff: { app: agency, url: <AGENCY_APP_URL>/auth/handoff?code=… } }, no cookie', () =>
    toAgency.status === 200 && toAgency.body.data?.handoff?.app === 'agency'
    && handoffUrl.startsWith('https://agency.verify.test/auth/handoff?code=') && Object.keys(toAgency.cookies).length === 0);
  const code = decodeURIComponent(handoffUrl.split('code=')[1] ?? '');
  const handoff = await call('POST', '/api/auth/mobile/handoff/redeem', { body: { code } });
  await assert('the code redeems into the agency seat with the ORIGINAL auth_time', () =>
    handoff.status === 200 && claims(handoff.body.data?.tokens?.accessToken).tm === String(ids.rowSA)
    && claims(handoff.body.data?.tokens?.accessToken).auth_time === ticketAuthTime);
  const handoffAgain = await call('POST', '/api/auth/mobile/handoff/redeem', { body: { code } });
  await assert('the same code again → 401 AUTH_HANDOFF_CODE_INVALID', () =>
    handoffAgain.status === 401 && codeOf(handoffAgain) === 'AUTH_HANDOFF_CODE_INVALID');
  const toCustomer = await call('POST', '/api/auth/switch-workspace', { cookie: staffCookie, body: { workspaceId: 'own:customer' } });
  await assert('vendor → own customer: handoff to the storefront', () =>
    toCustomer.status === 200 && String(toCustomer.body.data?.handoff?.url ?? '').startsWith('https://shop.verify.test/auth/handoff?code='));
  const toNowhere = await call('POST', '/api/auth/switch-workspace', { cookie: staffCookie, body: { workspaceId: 'own:agency' } });
  await assert('a workspace the person does not have → 403 AUTH_WORKSPACE_UNAVAILABLE', () =>
    toNowhere.status === 403 && codeOf(toNowhere) === 'AUTH_WORKSPACE_UNAVAILABLE');

  console.log('\n▶ 6b. Per-app workspaces (owner decision O-4)');

  const vendorApp = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.S, password: PASSWORD, app: 'vendor' } });
  const vendorList = (vendorApp.body.data?.workspaces ?? []) as Array<Record<string, any>>;
  await assert('a vendor-app login lists ONLY the vendor seats — no agency seat, no customer', () =>
    vendorApp.status === 200 && vendorApp.body.data?.step === 'choose_workspace'
    && vendorList.map((w) => w.id).join(',') === `team:${ids.rowSV},team:${ids.rowSV2}`);
  const vendorTicketAuthTime = (await AuthOneTimeCodeModel.findOne({ purpose: 'workspace_ticket', app: 'vendor' }).lean())?.auth_time;
  await assert('…and the ticket records the calling app', () => typeof vendorTicketAuthTime === 'number');
  const pickAgency = await call('POST', '/api/auth/mobile/workspace', {
    body: { ticket: vendorApp.body.data?.ticket, workspaceId: `team:${ids.rowSA}` },
  });
  const pickUrl = String(pickAgency.body.data?.handoff?.url ?? '');
  await assert('picking the agency seat from the vendor app → { step: handoff }, NO tokens, NO cookie', () =>
    pickAgency.status === 200 && pickAgency.body.data?.step === 'handoff' && pickAgency.body.data?.handoff?.app === 'agency'
    && pickUrl.startsWith('https://agency.verify.test/auth/handoff?code=')
    && !('tokens' in (pickAgency.body.data ?? {})) && Object.keys(pickAgency.cookies).length === 0);
  const inAgency = await call('POST', '/api/auth/mobile/handoff/redeem', {
    body: { code: decodeURIComponent(pickUrl.split('code=')[1] ?? '') },
  });
  await assert('…and the agency app redeems it: the agency seat, with the vendor-app sign-in\'s auth_time', () =>
    inAgency.status === 200 && claims(inAgency.body.data?.tokens?.accessToken).tm === String(ids.rowSA)
    && claims(inAgency.body.data?.tokens?.accessToken).auth_time === vendorTicketAuthTime);

  const website = await call('POST', '/api/auth/login', { body: { identifier: PHONE.S, password: PASSWORD, app: 'website' } });
  await assert('a website login lists ALL workspaces (and sets no cookie yet)', () =>
    website.status === 200 && website.body.data?.step === 'choose_workspace'
    && (website.body.data?.workspaces as unknown[]).length === 4 && Object.keys(website.cookies).length === 0);
  const websiteCustomer = await call('POST', '/api/auth/login', {
    body: { identifier: PHONE.S, password: PASSWORD, app: 'website', workspaceId: 'own:customer' },
  });
  await assert('the website signs the CUSTOMER workspace in itself (cookies, role customer)', () =>
    websiteCustomer.status === 200 && websiteCustomer.body.data?.role === 'customer' && !!websiteCustomer.cookies.access_token);
  const websiteVendor = await call('POST', '/api/auth/login', {
    body: { identifier: PHONE.S, password: PASSWORD, app: 'website', workspaceId: `team:${ids.rowSV}` },
  });
  await assert('the website hands a vendor seat off to the vendor app — no cookie', () =>
    websiteVendor.status === 200 && websiteVendor.body.data?.step === 'handoff'
    && String(websiteVendor.body.data?.handoff?.url ?? '').startsWith('https://vendor.verify.test/auth/handoff?code=')
    && Object.keys(websiteVendor.cookies).length === 0);
  const agencyOnly = await call('GET', '/api/me/workspaces?app=agency', { cookie: staffCookie });
  await assert('GET /api/me/workspaces?app=agency lists only the agency seat', () =>
    agencyOnly.status === 200
    && (agencyOnly.body.data?.workspaces as Array<Record<string, any>>).map((w) => w.id).join(',') === `team:${ids.rowSA}`);
  const switchApp = await call('POST', '/api/auth/switch-workspace', { cookie: staffCookie, body: { workspaceId: `team:${ids.rowSA}`, app: 'vendor' } });
  await assert('switch-workspace with app=vendor to the agency seat → { step: handoff }, no cookie', () =>
    switchApp.status === 200 && switchApp.body.data?.step === 'handoff' && switchApp.body.data?.handoff?.app === 'agency'
    && Object.keys(switchApp.cookies).length === 0);
  const otherApp = await call('POST', '/api/auth/mobile/login', { body: { identifier: PHONE.P, password: PASSWORD, app: 'agency' } });
  await assert('nothing in the calling app but workspaces elsewhere → 403 AUTH_WORKSPACE_UNAVAILABLE, hint other_app', () =>
    otherApp.status === 403 && codeOf(otherApp) === 'AUTH_WORKSPACE_UNAVAILABLE'
    && otherApp.body.error?.details?.hint === 'other_app');

  console.log('\n▶ 7. Removal');

  await TeamMemberModel.updateOne({ _id: ids.rowSV }, { $set: { status: 'removed' }, $unset: { is_member: '' } });
  const removed = await call('GET', '/api/vendor/orders', { cookie: staffCookie });
  await assert('removed → the next request is 403 AUTH_TEAM_MEMBER_REMOVED', () =>
    removed.status === 403 && codeOf(removed) === 'AUTH_TEAM_MEMBER_REMOVED');
  const listAfter = await call('POST', '/api/auth/login', { body: { identifier: PHONE.S, password: PASSWORD } });
  await assert('…and the removed seat is no longer offered at sign-in', () =>
    !(listAfter.body.data?.workspaces as Array<Record<string, any>>).some((w) => w.id === `team:${ids.rowSV}`));
  const forged = jwt.sign({ userId: String(ids.staffS), role: 'agency', auth_time: Math.floor(Date.now() / 1000), tm: String(ids.rowSV) },
    process.env.JWT_SECRET as string, { expiresIn: 60 });
  const crossType = await call('GET', '/api/auth/me', { bearer: forged });
  await assert('a tm of the other business type than the token role → 401 AUTH_TEAM_SESSION_INVALID', () =>
    crossType.status === 401 && codeOf(crossType) === 'AUTH_TEAM_SESSION_INVALID');

  await runTeamApi();
}

// ── § 8 · The team API and invitations (WP-4) ────────────────────────────────

const Q = {
  owner: new Types.ObjectId(), vendor: new Types.ObjectId(), address: new Types.ObjectId(),
  u1: new Types.ObjectId(), c1: new Types.ObjectId(),
  email: 'owner-q@verify.test', phone: '+237690000106',
  invitee1: 'invitee1@verify.test', invitee2: 'invitee2@verify.test',
};

async function seedTeamApi(): Promise<void> {
  const hash = await bcrypt.hash(PASSWORD, 10);
  await PricingPlanModel.create([
    { role: 'vendor', code: 'starter', name: 'Starter', price: 0, credit_allowance: 0, max_team_members: 2 },
    { role: 'agency', code: 'agency_free', name: 'Agency Free', price: 0, credit_allowance: 0, max_team_members: 3 },
  ]);
  await UserModel.create([
    { _id: Q.owner, login_email: Q.email, login_phone: Q.phone, password_hash: hash, roles: ['vendor'], status: 'active' },
    { _id: Q.u1, login_email: Q.invitee1, login_phone: '+237690000107', password_hash: hash, roles: ['customer'], status: 'active' },
  ]);
  await VendorModel.create([{ _id: Q.vendor, user_id: Q.owner, display_name: 'Owner Q', phone: Q.phone, kind: 'seller' }]);
  await VendorModel.collection.updateOne({ _id: Q.vendor }, {
    $set: { business_addresses: [{ _id: Q.address, label: 'Akwa shop', address_line1: 'Rue 1', address_line2: null, city: 'Douala', state: 'Littoral', geo: null }] },
  });
  await StoreModel.create([{ vendor_id: Q.vendor, name: 'Verify Shop Q', slug: 'verify-team-shop-q' }]);
  await CustomerModel.create([{ _id: Q.c1, user_id: Q.u1, name: 'Invitee One', phone: '+237690000107' }]);
  await AgencyMagazinModel.collection.updateOne({ agency_id: ids.agencyA }, {
    $set: { headquarters_addresses: [{ _id: new Types.ObjectId(), label: 'Bonaberi depot', region: 'Littoral', city: 'Douala', address_description: 'x', support_contact: {}, geo: null }] },
  });
}

/** Read the link out of the message: plant a known token on the row (the API never returns it). */
async function plantToken(memberId: string): Promise<string> {
  const token = generateInviteToken();
  await TeamMemberModel.updateOne({ _id: memberId }, { $set: { 'invite.token_hash': hashInviteToken(token) } });
  return token;
}

async function runTeamApi(): Promise<void> {
  console.log('\n▶ 8. The team API and invitations (WP-4)');
  await seedTeamApi();

  const owner = await call('POST', '/api/auth/login', { body: { identifier: Q.phone, password: PASSWORD } });
  const oc = cookieHeader(owner.cookies);
  await assert('the vendor owner signs in as before', () => owner.status === 200 && owner.body.data?.role === 'vendor');

  const seats0 = await call('GET', '/api/vendor/team/seats', { cookie: oc });
  await assert('GET /seats: nothing used, the plan\'s limit (2)', () =>
    seats0.status === 200 && seats0.body.data?.used === 0 && seats0.body.data?.limit === 2);
  const locations = await call('GET', '/api/vendor/team/locations', { cookie: oc });
  const locs = (locations.body.data ?? []) as unknown as Array<Record<string, any>>;
  await assert('GET /locations: the business address + "online & services", each { kind, id, label, city, region }', () =>
    locations.status === 200 && locs.length === 2 && locs[0].kind === 'vendor_address' && locs[0].id === String(Q.address)
    && locs[0].label === 'Akwa shop' && locs[0].city === 'Douala' && locs[1].kind === 'unlocated');
  const perms = await call('GET', '/api/vendor/team/permissions', { cookie: oc });
  const keys = ((perms.body.data?.permissions ?? []) as Array<{ key: string }>).map((p) => p.key);
  await assert('GET /permissions: the live grantable catalog (orders.refund + customers.manage in, team.manage out)', () =>
    perms.status === 200 && keys.includes('orders.refund') && keys.includes('customers.manage') && !keys.includes('team.manage'));

  const badRole = await call('POST', '/api/vendor/team/roles', { cookie: oc, body: { name: 'Sneaky', permissions: ['orders.read', 'payouts.setup'] } });
  await assert('a custom role with an owner-only key → 422 TEAM_PERMISSION_OWNER_ONLY, nothing stored', async () =>
    badRole.status === 422 && codeOf(badRole) === 'TEAM_PERMISSION_OWNER_ONLY' && (await TeamRoleModel.countDocuments({})) === 0);
  const role = await call('POST', '/api/vendor/team/roles', { cookie: oc, body: { name: 'Night shift', permissions: ['orders.read'] } });
  const roleId = String(role.body.data?.id ?? '');
  await assert('a custom role is created (201) and its role_created event written', async () =>
    role.status === 201 && Types.ObjectId.isValid(roleId) && (await TeamMemberEventModel.countDocuments({ type: 'role_created' })) === 1);
  const dupRole = await call('POST', '/api/vendor/team/roles', { cookie: oc, body: { name: 'night  SHIFT', permissions: ['orders.read'] } });
  await assert('the same name (normalised) again → 409 TEAM_ROLE_NAME_TAKEN', () => dupRole.status === 409 && codeOf(dupRole) === 'TEAM_ROLE_NAME_TAKEN');

  const rowsBefore = await TeamMemberModel.countDocuments({ business_id: Q.vendor });
  const wa = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'whatsapp', address: '+237690000150', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  await assert('⛔ a WhatsApp invitation while the flag is off → 422 TEAM_WHATSAPP_INVITE_UNAVAILABLE and NOTHING created', async () =>
    wa.status === 422 && codeOf(wa) === 'TEAM_WHATSAPP_INVITE_UNAVAILABLE'
    && (await TeamMemberModel.countDocuments({ business_id: Q.vendor })) === rowsBefore);

  const scopeA = { all: false, locations: [{ kind: 'vendor_address', id: String(Q.address) }], includeUnlocated: false };
  const inv1 = await call('POST', '/api/vendor/team/invitations', {
    cookie: oc,
    body: { channel: 'email', address: 'Invitee1@Verify.test', roles: [{ kind: 'preset', key: 'order_handler' }, { kind: 'custom', roleId }], scope: scopeA },
  });
  const m1 = String(inv1.body.data?.member?.id ?? '');
  await assert('email invitation → 201, status invited, delivery sent (console), address normalised', () =>
    inv1.status === 201 && inv1.body.data?.member?.status === 'invited' && inv1.body.data?.delivery === 'sent'
    && inv1.body.data?.member?.invite?.address === Q.invitee1);
  await assert('⛔ the owner\'s response carries no token and no hash', async () => {
    const stored = (await TeamMemberModel.findById(m1).lean())?.invite?.token_hash ?? '';
    return stored.length === 64 && !JSON.stringify(inv1.body).includes(stored) && !/token_hash|tokenHash/.test(JSON.stringify(inv1.body));
  });
  await assert('the invited event is written in the same transaction', async () =>
    (await TeamMemberEventModel.countDocuments({ member_id: new Types.ObjectId(m1), type: 'invited' })) === 1);

  const self = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: Q.email, roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  await assert('inviting the owner\'s own address → 422 TEAM_CANNOT_INVITE_SELF', () => self.status === 422 && codeOf(self) === 'TEAM_CANNOT_INVITE_SELF');
  const again = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: Q.invitee1, roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  await assert('a second live invitation to the same address → 409 TEAM_ALREADY_MEMBER', () => again.status === 409 && codeOf(again) === 'TEAM_ALREADY_MEMBER');
  const unknownLoc = await call('POST', '/api/vendor/team/invitations', {
    cookie: oc, body: { channel: 'email', address: 'x@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: false, locations: [{ kind: 'vendor_address', id: String(new Types.ObjectId()) }] } },
  });
  await assert('a location the business does not have → 422 TEAM_LOCATION_UNKNOWN', () => unknownLoc.status === 422 && codeOf(unknownLoc) === 'TEAM_LOCATION_UNKNOWN');

  const inv2 = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: Q.invitee2, roles: [{ kind: 'preset', key: 'catalog_editor' }], scope: { all: true } } });
  const m2 = String(inv2.body.data?.member?.id ?? '');
  const full = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: 'third@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  await assert('⛔ seats count PENDING invitations: two invited on a limit of 2 → the third is 409 TEAM_SEAT_LIMIT_REACHED { limit, used }', () =>
    inv2.status === 201 && full.status === 409 && codeOf(full) === 'TEAM_SEAT_LIMIT_REACHED'
    && full.body.error?.details?.limit === 2 && full.body.error?.details?.used === 2);

  // ── invite → accept ──
  const t1 = await plantToken(m1);
  const preview = await call('GET', `/api/team-invitations/${t1}`);
  await assert('preview: business name, role labels, inviter, masked address, accountExists', () =>
    preview.status === 200 && preview.body.data?.businessName === 'Verify Shop Q' && preview.body.data?.businessType === 'vendor'
    && (preview.body.data?.roleLabels as string[]).join('|') === 'Order handler|Night shift'
    && preview.body.data?.inviterName === 'Owner Q' && preview.body.data?.accountExists === true
    && !String(preview.body.data?.maskedAddress).includes('invitee1'));
  const junk = await call('GET', `/api/team-invitations/${generateInviteToken()}`);
  await assert('an unknown token → 404 TEAM_INVITE_NOT_FOUND', () => junk.status === 404 && codeOf(junk) === 'TEAM_INVITE_NOT_FOUND');

  const sOwn = await call('POST', '/api/auth/login', { body: { identifier: PHONE.S, password: PASSWORD, workspaceId: 'own:customer' } });
  const mismatch = await call('POST', `/api/team-invitations/${t1}/accept`, { cookie: cookieHeader(sOwn.cookies) });
  await assert('⛔ accepting with an account that does NOT hold the invited address → 403 TEAM_INVITE_ADDRESS_MISMATCH (+ hint)', () =>
    mismatch.status === 403 && codeOf(mismatch) === 'TEAM_INVITE_ADDRESS_MISMATCH' && typeof mismatch.body.error?.details?.hint === 'string');

  const u1 = await call('POST', '/api/auth/login', { body: { identifier: Q.invitee1, password: PASSWORD } });
  const accept = await call('POST', `/api/team-invitations/${t1}/accept`, { cookie: cookieHeader(u1.cookies) });
  await assert('the invited account accepts → 200 { workspaceId: team:<id> }', () =>
    u1.status === 200 && accept.status === 200 && accept.body.data?.workspaceId === `team:${m1}`);
  await assert('…the row is active, is_member, user_id set, joined_at set, hash nulled, display name snapshotted', async () => {
    const r = await TeamMemberModel.findById(m1).lean();
    return r?.status === 'active' && r?.is_member === true && String(r?.user_id) === String(Q.u1) && !!r?.joined_at
      && r?.invite?.token_hash === null && r?.display_name === 'Invitee One';
  });
  const reuse = await call('POST', `/api/team-invitations/${t1}/accept`, { cookie: cookieHeader(u1.cookies) });
  await assert('⛔ single use: the same link again → 404', () => reuse.status === 404 && codeOf(reuse) === 'TEAM_INVITE_NOT_FOUND');

  const s1 = await call('POST', '/api/auth/mobile/login', { body: { identifier: Q.invitee1, password: PASSWORD, workspaceId: `team:${m1}` } });
  const s1b = s1.body.data?.tokens?.accessToken as string;
  await assert('the new member signs into the seat (tm = the row)', () => s1.status === 200 && claims(s1b).tm === m1);
  const members = await call('GET', '/api/vendor/team/members?status=active', { cookie: oc });
  await assert('GET /members: the member with name, labels and scope summary', () => {
    const row = ((members.body.data ?? []) as unknown as Array<Record<string, any>>)[0];
    return members.status === 200 && row?.id === m1 && row?.displayName === 'Invitee One'
      && row?.roleLabels?.length === 2 && row?.scopeSummary?.locations === 1;
  });
  const staffTeam = await call('GET', '/api/vendor/team/members', { bearer: s1b });
  await assert('⛔ a STAFF session is refused the team screen (ownerOnly) → 403 AUTH_TEAM_PERMISSION_FORBIDDEN', () =>
    staffTeam.status === 403 && codeOf(staffTeam) === 'AUTH_TEAM_PERMISSION_FORBIDDEN');

  // ── invite → register ──
  const t2 = await plantToken(m2);
  const weak = await call('POST', `/api/team-invitations/${t2}/register`, { body: { password: 'short', displayName: 'Two', terms_accepted: true } });
  await assert('register holds the password to the strength rule (400)', () => weak.status === 400);
  // O-11 — the Terms are required, exactly as on POST /auth/register.
  const noTerms = await call('POST', `/api/team-invitations/${t2}/register`, { body: { password: PASSWORD, displayName: 'Invitee Two' } });
  const falseTerms = await call('POST', `/api/team-invitations/${t2}/register`, { body: { password: PASSWORD, displayName: 'Invitee Two', terms_accepted: false } });
  const termsRefused = (r: Reply) => r.status === 400 && codeOf(r) === 'VALIDATION_ERROR'
    && JSON.stringify(r.body.error?.details ?? {}).includes('terms_accepted');
  await assert('⛔ O-11: register without terms_accepted, or with false → 400 VALIDATION_ERROR on terms_accepted; nothing created', async () =>
    termsRefused(noTerms) && termsRefused(falseTerms)
    && !(await UserModel.exists({ login_email: Q.invitee2 }))
    && (await TeamMemberModel.findById(m2).lean())?.status === 'invited');
  const reg = await call('POST', `/api/team-invitations/${t2}/register`, { body: { password: PASSWORD, displayName: 'Invitee Two', terms_accepted: true } });
  await assert('register → 201 { ticket, ticketExpiresIn, workspaceId }, no cookie, no tokens', () =>
    reg.status === 201 && typeof reg.body.data?.ticket === 'string' && reg.body.data?.workspaceId === `team:${m2}`
    && Object.keys(reg.cookies).length === 0 && !('tokens' in (reg.body.data ?? {})));
  await assert('⛔ the new account holds roles: [] (not the [\'customer\'] default) and the invited address as login', async () => {
    const u = await UserModel.findOne({ login_email: Q.invitee2 }).lean();
    return !!u && Array.isArray(u.roles) && u.roles.length === 0 && !u.login_phone;
  });
  await assert('O-11: the acceptance is recorded on the account — one { role: vendor, accepted_at }', async () => {
    const u = await UserModel.findOne({ login_email: Q.invitee2 }).lean();
    const entries = (u?.terms_acceptances ?? []) as Array<{ role: string; accepted_at: Date }>;
    return entries.length === 1 && entries[0].role === 'vendor' && entries[0].accepted_at instanceof Date;
  });
  const redeem2 = await call('POST', '/api/auth/workspace', { body: { ticket: reg.body.data?.ticket, workspaceId: reg.body.data?.workspaceId } });
  await assert('the ticket redeems into the staff seat (cookies, tm)', () =>
    redeem2.status === 200 && claims(redeem2.cookies.access_token).tm === m2);
  const signIn2 = await call('POST', '/api/auth/login', { body: { identifier: Q.invitee2, password: PASSWORD } });
  await assert('…and the person signs in later with the invited address + their password, straight into the seat', () =>
    signIn2.status === 200 && claims(signIn2.cookies.access_token).tm === m2);
  const regAgain = await call('POST', `/api/team-invitations/${t2}/register`, { body: { password: PASSWORD, displayName: 'Again', terms_accepted: true } });
  await assert('register with a spent link → 404', () => regAgain.status === 404);

  // ── suspend / reinstate ──
  const sus = await call('POST', `/api/vendor/team/members/${m1}/suspend`, { cookie: oc, body: { reason: 'holiday' } });
  const susNext = await call('GET', '/api/vendor/orders', { bearer: s1b });
  await assert('suspend → 200, and the member\'s NEXT request is 403 AUTH_TEAM_MEMBER_SUSPENDED', () =>
    sus.status === 200 && sus.body.data?.status === 'suspended' && susNext.status === 403 && codeOf(susNext) === 'AUTH_TEAM_MEMBER_SUSPENDED');
  const susAgain = await call('POST', `/api/vendor/team/members/${m1}/suspend`, { cookie: oc, body: {} });
  await assert('suspending again is a CAS miss → 409 TEAM_MEMBER_STATUS_CONFLICT, details.status', () =>
    susAgain.status === 409 && codeOf(susAgain) === 'TEAM_MEMBER_STATUS_CONFLICT' && susAgain.body.error?.details?.status === 'suspended');
  await PricingPlanModel.updateOne({ code: 'starter' }, { $set: { max_team_members: 1 } });
  const over = await call('POST', `/api/vendor/team/members/${m1}/reinstate`, { cookie: oc, body: {} });
  await assert('⛔ reinstating while over the plan limit → 409 TEAM_SEAT_LIMIT_REACHED', () =>
    over.status === 409 && codeOf(over) === 'TEAM_SEAT_LIMIT_REACHED');
  await PricingPlanModel.updateOne({ code: 'starter' }, { $set: { max_team_members: 2 } });
  const rein = await call('POST', `/api/vendor/team/members/${m1}/reinstate`, { cookie: oc, body: {} });
  await assert('reinstate within the limit → active, and the same session works again', async () =>
    rein.status === 200 && rein.body.data?.status === 'active' && (await call('GET', '/api/vendor/orders', { bearer: s1b })).status === 200);
  await TeamMemberModel.updateOne({ _id: m1 }, { $set: { status: 'suspended', suspended_reason: 'plan_quota' } });
  const quota = await call('POST', `/api/vendor/team/members/${m1}/reinstate`, { cookie: oc, body: {} });
  await assert('⛔ a PLAN-QUOTA suspension is not the owner\'s to lift → 409 TEAM_MEMBER_STATUS_CONFLICT { status, suspendedReason }', () =>
    quota.status === 409 && codeOf(quota) === 'TEAM_MEMBER_STATUS_CONFLICT'
    && quota.body.error?.details?.status === 'suspended' && quota.body.error?.details?.suspendedReason === 'plan_quota');
  await TeamMemberModel.updateOne({ _id: m1 }, { $set: { status: 'active', suspended_reason: null, suspended_at: null } });

  // ── member PATCH ──
  const patch = await call('PATCH', `/api/vendor/team/members/${m1}`, { cookie: oc, body: { scope: { all: true }, extraTopics: ['payoutUpdates'] } });
  await assert('PATCH member: scope + topics changed, one event each', async () =>
    patch.status === 200 && patch.body.data?.scope?.all === true
    && (await TeamMemberEventModel.countDocuments({ member_id: new Types.ObjectId(m1), type: { $in: ['scope_changed', 'topics_changed'] } })) === 2);

  // ── role in use ──
  const inUse = await call('DELETE', `/api/vendor/team/roles/${roleId}`, { cookie: oc });
  await assert('⛔ deleting a role a member holds → 409 TEAM_ROLE_IN_USE, details.members = 1', () =>
    inUse.status === 409 && codeOf(inUse) === 'TEAM_ROLE_IN_USE' && inUse.body.error?.details?.members === 1);

  // ── removal ──
  const s2 = redeem2.cookies;
  const rm = await call('DELETE', `/api/vendor/team/members/${m2}`, { cookie: oc, body: { reason: 'left the company' } });
  const rmNext = await call('GET', '/api/auth/me', { cookie: cookieHeader(s2) });
  await assert('remove → 200, and the member\'s NEXT request is 403 AUTH_TEAM_MEMBER_REMOVED', () =>
    rm.status === 200 && rm.body.data?.status === 'removed' && rmNext.status === 403 && codeOf(rmNext) === 'AUTH_TEAM_MEMBER_REMOVED');
  const seats1 = await call('GET', '/api/vendor/team/seats', { cookie: oc });
  await assert('the seat is freed (used 1)', () => seats1.body.data?.used === 1);

  // ── resend, revoke, decline ──
  const inv3 = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: 'third@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  const m3 = String(inv3.body.data?.member?.id ?? '');
  const hashBefore = (await TeamMemberModel.findById(m3).lean())?.invite?.token_hash;
  const resend = await call('POST', `/api/vendor/team/invitations/${m3}/resend`, { cookie: oc });
  const afterResend = (await TeamMemberModel.findById(m3).lean())?.invite;
  await assert('resend → a NEW token (the old link dies), resend_count 1, delivery reported', () =>
    resend.status === 200 && resend.body.data?.delivery === 'sent' && !!afterResend?.token_hash
    && afterResend.token_hash !== hashBefore && afterResend.resend_count === 1);
  const revoke = await call('DELETE', `/api/vendor/team/invitations/${m3}`, { cookie: oc });
  await assert('revoke → removed (invite_revoked), hash nulled', async () => {
    const r = await TeamMemberModel.findById(m3).lean();
    return revoke.status === 200 && r?.status === 'removed' && r?.ended_reason === 'invite_revoked' && r?.invite?.token_hash === null;
  });
  const inv4 = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: 'fourth@verify.test', roles: [{ kind: 'custom', roleId }], scope: { all: true } } });
  const m4 = String(inv4.body.data?.member?.id ?? '');
  const t4 = await plantToken(m4);
  const decline = await call('POST', `/api/team-invitations/${t4}/decline`);
  await assert('decline (no session) → removed (invite_declined) with its event', async () => {
    const r = await TeamMemberModel.findById(m4).lean();
    return decline.status === 200 && r?.status === 'removed' && r?.ended_reason === 'invite_declined'
      && (await TeamMemberEventModel.countDocuments({ member_id: new Types.ObjectId(m4), type: 'invite_declined' })) === 1;
  });

  // ── an EXPIRED invitation is retired by a re-invite ──
  const inv5 = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: 'fifth@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  const m5 = String(inv5.body.data?.member?.id ?? '');
  await TeamMemberModel.updateOne({ _id: m5 }, { $set: { 'invite.expires_at': new Date(Date.now() - 1000) } });
  const reInvite = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: 'fifth@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  await assert('re-inviting an address whose invitation EXPIRED → 201; the stale row is removed (invite_revoked)', async () => {
    const stale = await TeamMemberModel.findById(m5).lean();
    return reInvite.status === 201 && stale?.status === 'removed' && stale?.ended_reason === 'invite_revoked';
  });
  await call('DELETE', `/api/vendor/team/invitations/${reInvite.body.data?.member?.id}`, { cookie: oc });

  // ── a pending role closure ──
  await RoleClosureRequestModel.create([{
    user_id: Q.owner, role: 'vendor', role_entity_id: Q.vendor, status: 'pending', reason: 'verify', requested_by_user_id: new Types.ObjectId(),
    requested_at: new Date(), expires_at: new Date(Date.now() + 86_400_000),
  }]);
  const closing = await call('POST', '/api/vendor/team/invitations', { cookie: oc, body: { channel: 'email', address: 'sixth@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true } } });
  await assert('⛔ invitations are refused while a role closure is pending → 409 ROLE_CLOSURE_ALREADY_PENDING', () =>
    closing.status === 409 && codeOf(closing) === 'ROLE_CLOSURE_ALREADY_PENDING');
  await RoleClosureRequestModel.deleteMany({ user_id: Q.owner });

  // ── the staff side: memberships, settings, leave ──
  const mine = await call('GET', '/api/me/team-memberships', { cookie: cookieHeader(u1.cookies) });
  await assert('GET /api/me/team-memberships lists the seat with its business and labels', () =>
    mine.status === 200 && (mine.body.data as unknown as Array<Record<string, any>>)?.[0]?.businessName === 'Verify Shop Q');
  const settingsOwner = await call('PATCH', '/api/me/team-settings', { cookie: cookieHeader(u1.cookies), body: { notificationOptIn: true } });
  await assert('team settings from a NON-staff session → 403 AUTH_WORKSPACE_UNAVAILABLE', () =>
    settingsOwner.status === 403 && codeOf(settingsOwner) === 'AUTH_WORKSPACE_UNAVAILABLE');
  const settings = await call('PATCH', '/api/me/team-settings', { bearer: s1b, body: { notificationOptIn: true, language: 'fr', timezone: 'Africa/Douala' } });
  await assert('team settings from the staff session → 200, stored on the seat', async () => {
    const r = await TeamMemberModel.findById(m1).lean();
    return settings.status === 200 && r?.personal?.notification_opt_in === true && r?.personal?.language === 'fr' && r?.personal?.timezone === 'Africa/Douala';
  });
  const leave = await call('POST', `/api/me/team-memberships/${m1}/leave`, { cookie: cookieHeader(u1.cookies) });
  await assert('leave → removed (left) with its event; the staff session is refused next', async () => {
    const r = await TeamMemberModel.findById(m1).lean();
    const next = await call('GET', '/api/vendor/orders', { bearer: s1b });
    return leave.status === 200 && r?.status === 'removed' && r?.ended_reason === 'left'
      && (await TeamMemberEventModel.countDocuments({ member_id: new Types.ObjectId(m1), type: 'left' })) === 1
      && next.status === 403 && codeOf(next) === 'AUTH_TEAM_MEMBER_REMOVED';
  });
  const delRole = await call('DELETE', `/api/vendor/team/roles/${roleId}`, { cookie: oc });
  await assert('…and once nobody holds it the role deletes (role_deleted)', async () =>
    delRole.status === 200 && (await TeamMemberEventModel.countDocuments({ type: 'role_deleted' })) === 1);

  // ── agency ──
  const agencyOwner = await call('POST', '/api/auth/login', { body: { identifier: PHONE.A, password: PASSWORD } });
  const agencyLocs = await call('GET', '/api/agency/team/locations', { cookie: cookieHeader(agencyOwner.cookies) });
  await assert('agency GET /locations: its Magazin depots, no "online & services"', () =>
    agencyLocs.status === 200 && (agencyLocs.body.data as unknown as Array<Record<string, any>>).length === 1
    && (agencyLocs.body.data as unknown as Array<Record<string, any>>)[0].kind === 'agency_depot');
  const agencySeats = await call('GET', '/api/agency/team/seats', { cookie: cookieHeader(agencyOwner.cookies) });
  await assert('agency GET /seats: its plan\'s limit (3), its one seated member counted', () =>
    agencySeats.status === 200 && agencySeats.body.data?.limit === 3 && agencySeats.body.data?.members === 1);
}

async function main(): Promise<void> {
  const uri = CLI_MONGO_URI ?? DEFAULT_URI;
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$|\?)/.test(uri)) {
    console.error('Refusing to run: verify:team only runs against a LOCAL MongoDB (localhost / 127.0.0.1). It writes users and team rows.');
    process.exit(1);
  }

  let server: http.Server | null = null;
  try {
    await mongoose.connect(uri, { dbName: DB_NAME });
    await mongoose.connection.dropDatabase();
    for (const model of [
      UserModel, CustomerModel, VendorModel, DeliveryAgencyModel, StoreModel, AgencyMagazinModel, TeamMemberModel, AuthOneTimeCodeModel,
      // WP-4: the unique indexes are correctness here (one seat per person, one live invitation
      // per address, one role per name) — autoIndex builds them silently, so build them now.
      TeamRoleModel, TeamMemberEventModel, PricingPlanModel, SubscriberPlanModel, RoleClosureRequestModel,
    ]) {
      await (model as typeof UserModel).createCollection();
      await (model as typeof UserModel).syncIndexes();
    }
    await seed();

    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    await run();
  } catch (err) {
    console.error('  ❌ THROW (suite):', err);
    failed++;
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      await mongoose.connection.dropDatabase();
    } catch {
      /* nothing more can be done from here */
    }
    await mongoose.disconnect();
    await closeRedisClients();
  }

  console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main();

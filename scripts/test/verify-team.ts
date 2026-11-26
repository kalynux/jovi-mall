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
 * Seeds its own users / vendors / agency / team rows directly (WP-4's API does not exist yet).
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
    for (const model of [UserModel, CustomerModel, VendorModel, DeliveryAgencyModel, StoreModel, AgencyMagazinModel, TeamMemberModel, AuthOneTimeCodeModel]) {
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

/**
 * verify:team-admin — the administrator's team verbs against REAL infrastructure
 * (TEAM-ACCOUNTS-PLAN § WP-12). Booted in-process and called over real HTTP through the real
 * `requireAdminCaller` door, the real error handler and real Mongo transactions.
 * `test:team-admin` pins the same rules DB-free.
 *
 *   1. the door — no token 401, no X-Actor-Id 400, unknown member 404, reason required + strict
 *   2. admin suspend — `suspended_reason: 'admin'`, the `suspended_by_*` stamp with source
 *      `admin` + the X-Actor-Name snapshot, the event `actor_source: 'admin'`; a second suspend 409
 *   3. the reinstate rule — the OWNER cannot lift the admin's suspension; the admin can; the admin
 *      cannot lift an OWNER's suspension nor a PLAN-QUOTA one (409 TEAM_MEMBER_STATUS_CONFLICT,
 *      `details.suspendedReason`), and those rows are left untouched
 *   4. admin remove — `ended_reason: 'admin_removed'`, `ended_note`, the stamp, the event, the seat
 *      freed (`quota.capacity_freed`); a second remove 409
 *   5. agency staff — suspend and remove each write a `viewer.revoked` outbox row (reason `admin`)
 *
 * ⛔ It REFUSES any MongoDB other than localhost / 127.0.0.1 and never reads `.env`'s MONGO_URI:
 * pass one on the command line (default `mongodb://127.0.0.1:27138/?replicaSet=rs0`). It works in
 * its own database, `verify_team_admin`, which it drops before and after. Redis is forced to
 * `REDIS_URL_VERIFY` from the command line or `redis://127.0.0.1:6409`. Mail goes to the console.
 *
 * Run (throwaway replica set):
 *   mongod --replSet rs0 --port 27138 --dbpath <scratch>   (+ rs.initiate())
 *   redis-server --port 6409 --save "" --appendonly no
 *   MONGO_URI=mongodb://127.0.0.1:27138/?replicaSet=rs0 npm run verify:team-admin
 */
const CLI_MONGO_URI = process.env.MONGO_URI;
const CLI_REDIS_URL = process.env.REDIS_URL_VERIFY;

import dotenv from 'dotenv';
dotenv.config();

process.env.JWT_SECRET = 'verify-team-admin-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'verify-team-admin-refresh-secret-0123456789abcdef';
process.env.REDIS_URL = CLI_REDIS_URL ?? 'redis://127.0.0.1:6409';
process.env.MAIL_PROVIDER = 'console';
process.env.INTERNAL_ADMIN_SERVICE_TOKEN = 'verify-team-admin-internal-token-0123456789abcdef';
// The outbox row is what is asserted; nothing dispatches it.
delete process.env.GEO_TRACKER_BASE_URL;

import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';

import { app } from '../../src/app';
import { UserModel } from '../../src/modules/users/user.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { DeliveryAgencyModel } from '../../src/modules/delivery/delivery-agency.model';
import { StoreModel } from '../../src/modules/store/models/store.model';
import { AgencyMagazinModel } from '../../src/modules/magazin/models/magazin.model';
import { PricingPlanModel } from '../../src/modules/billing/models/pricing-plan.model';
import { SubscriberPlanModel } from '../../src/modules/billing/models/subscriber-plan.model';
import { TeamMemberModel } from '../../src/modules/team/models/team-member.model';
import { TeamMemberEventModel } from '../../src/modules/team/models/team-member-event.model';
import { TrackingOutboxModel } from '../../src/modules/tracking-integration/models/tracking-outbox.model';
import { eventBus } from '../../src/core/events/event-bus';
import { closeRedisClients } from '../../src/infra/redis/redis.factory';

const DEFAULT_URI = 'mongodb://127.0.0.1:27138/?replicaSet=rs0';
const DB_NAME = 'verify_team_admin';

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

// ── HTTP ─────────────────────────────────────────────────────────────────────

let base = '';

interface Reply {
  status: number;
  body: { success?: boolean; data?: any; message?: string; error?: { code?: string; category?: string; details?: Record<string, any> } };
}

const ADMIN_ID = new Types.ObjectId();
const ADMIN_NAME = 'Verify Admin';

async function raw(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}
const ADMIN_HEADERS = {
  'X-Service-Token': process.env.INTERNAL_ADMIN_SERVICE_TOKEN as string,
  'X-Actor-Id': String(ADMIN_ID),
  'X-Actor-Name': ADMIN_NAME,
  'X-Actor-Tier': '2',
};
const admin = (verb: 'suspend' | 'reinstate' | 'remove', memberId: Types.ObjectId | string, body: unknown = { reason: 'Verify admin reason' }) =>
  raw('POST', `/api/internal/admin/team-members/${memberId}/${verb}`, ADMIN_HEADERS, body);
const codeOf = (r: Reply): string | undefined => r.body.error?.code;
const show = (r: Reply): string => `${r.status} ${codeOf(r) ?? ''}`;

function ownerToken(userId: Types.ObjectId, role: 'vendor' | 'agency'): string {
  return jwt.sign({ userId: String(userId), role, auth_time: Math.floor(Date.now() / 1000) }, process.env.JWT_SECRET as string, { expiresIn: 600 });
}
const owner = (token: string, method: string, path: string, body?: unknown) =>
  raw(method, path, { Authorization: `Bearer ${token}` }, body);

// ── Fixtures ─────────────────────────────────────────────────────────────────

const ids = {
  vOwner: new Types.ObjectId(), vendor: new Types.ObjectId(),
  aOwner: new Types.ObjectId(), agency: new Types.ObjectId(),
  s1: new Types.ObjectId(), row1: new Types.ObjectId(), // vendor: admin suspend → reinstate → remove
  s2: new Types.ObjectId(), row2: new Types.ObjectId(), // vendor: OWNER-suspended
  s3: new Types.ObjectId(), row3: new Types.ObjectId(), // vendor: PLAN-QUOTA-suspended
  s4: new Types.ObjectId(), row4: new Types.ObjectId(), // agency: admin suspend → remove
};

let joined = 0;
function teamRow(_id: Types.ObjectId, businessType: 'vendor' | 'agency', businessId: Types.ObjectId, userId: Types.ObjectId, preset: string, extra: Record<string, unknown> = {}) {
  joined += 1;
  return {
    _id,
    business_type: businessType,
    business_id: businessId,
    user_id: userId,
    status: 'active',
    is_member: true,
    roles: [{ kind: 'preset', key: preset }],
    display_name: `Staff ${String(_id).slice(-4)}`,
    scope: { all: true, locations: [], include_unlocated: true },
    invite: {
      channel: 'email', address: `staff-${String(_id).slice(-6)}@verify.test`, token_hash: null,
      expires_at: new Date(Date.now() + 86_400_000), sent_at: new Date(), invited_by_user_id: businessType === 'vendor' ? ids.vOwner : ids.aOwner,
    },
    joined_at: new Date(Date.UTC(2026, 0, 1) + joined * 60_000),
    ...extra,
  };
}

async function seed(): Promise<void> {
  await UserModel.collection.insertMany([
    { _id: ids.vOwner, login_email: 'owner-v@verify.test', login_phone: '+237690000401', password_hash: 'x', roles: ['vendor'], status: 'active', password_changed_at: null },
    { _id: ids.aOwner, login_email: 'owner-a@verify.test', login_phone: '+237690000402', password_hash: 'x', roles: ['agency'], status: 'active', password_changed_at: null },
    ...[ids.s1, ids.s2, ids.s3, ids.s4].map((id, i) => ({
      _id: id, login_phone: `+23769000041${i}`, password_hash: 'x', roles: [], status: 'active', password_changed_at: null,
    })),
  ]);
  await VendorModel.create([{ _id: ids.vendor, user_id: ids.vOwner, display_name: 'Vera Vendor', phone: '+237690000401', kind: 'seller' }]);
  await StoreModel.create([{ vendor_id: ids.vendor, name: 'Verify Admin Shop', slug: 'verify-team-admin-shop' }]);
  await DeliveryAgencyModel.create([{ _id: ids.agency, user_id: ids.aOwner, display_name: 'Abe Agency', phone: '+237690000402' }]);
  await AgencyMagazinModel.collection.insertOne({ agency_id: ids.agency, name: 'Verify Admin Agency', headquarters_addresses: [] });
  const [vPlan, aPlan] = await PricingPlanModel.create([
    { role: 'vendor', code: 'starter', name: 'Starter', price: 0, credit_allowance: 0, max_team_members: 10, is_active: true },
    { role: 'agency', code: 'agency_free', name: 'Agency Free', price: 0, credit_allowance: 0, max_team_members: 10, is_active: true },
  ]);
  // An ACTIVE term each, so the reinstate's seat check reads a plan and never lazily creates one.
  await SubscriberPlanModel.collection.insertMany([
    { owner_type: 'vendor', owner_id: ids.vendor, plan_id: vPlan._id, plan_code: 'starter', status: 'active', started_at: new Date(), expires_at: null, created_at: new Date(), updated_at: new Date() },
    { owner_type: 'agency', owner_id: ids.agency, plan_id: aPlan._id, plan_code: 'agency_free', status: 'active', started_at: new Date(), expires_at: null, created_at: new Date(), updated_at: new Date() },
  ]);
  await TeamMemberModel.create([
    teamRow(ids.row1, 'vendor', ids.vendor, ids.s1, 'order_handler'),
    teamRow(ids.row2, 'vendor', ids.vendor, ids.s2, 'support'),
    teamRow(ids.row3, 'vendor', ids.vendor, ids.s3, 'support', {
      status: 'suspended', suspended_at: new Date(), suspended_reason: 'plan_quota',
    }),
    teamRow(ids.row4, 'agency', ids.agency, ids.s4, 'dispatcher'),
  ]);
}

const lastEvent = async (memberId: Types.ObjectId, type: string) =>
  TeamMemberEventModel.findOne({ member_id: memberId, type }).sort({ created_at: -1, _id: -1 }).lean();

// ── The suite ────────────────────────────────────────────────────────────────

async function run(): Promise<void> {
  const freed: Array<{ ownerType: string; ownerId: string }> = [];
  eventBus.subscribe('quota.capacity_freed', async (event) => {
    freed.push((event as unknown as { payload: { ownerType: string; ownerId: string } }).payload);
  }, 'verify-team-admin');
  const vOwner = ownerToken(ids.vOwner, 'vendor');

  console.log('\n▶ 1. The door');

  const noToken = await raw('POST', `/api/internal/admin/team-members/${ids.row1}/suspend`, { 'X-Actor-Id': String(ADMIN_ID) }, { reason: 'x'.repeat(10) });
  await assert(`no service token → 401 (${show(noToken)})`, () => noToken.status === 401);
  const noActor = await raw('POST', `/api/internal/admin/team-members/${ids.row1}/suspend`,
    { 'X-Service-Token': process.env.INTERNAL_ADMIN_SERVICE_TOKEN as string }, { reason: 'x'.repeat(10) });
  await assert(`no X-Actor-Id → 400 AUTH_ADMIN_CALLER_ACTOR_MISSING (${show(noActor)})`, () =>
    noActor.status === 400 && codeOf(noActor) === 'AUTH_ADMIN_CALLER_ACTOR_MISSING');
  const unknown = await admin('suspend', new Types.ObjectId());
  await assert(`an unknown member → 404 TEAM_MEMBER_NOT_FOUND (${show(unknown)})`, () =>
    unknown.status === 404 && codeOf(unknown) === 'TEAM_MEMBER_NOT_FOUND');
  const badId = await admin('suspend', 'not-an-id');
  await assert(`a malformed id → 400 or 404, never 500 (${show(badId)})`, () => badId.status === 400 || badId.status === 404);
  const noReason = await admin('suspend', ids.row1, {});
  await assert(`no reason → 400 (${show(noReason)})`, () => noReason.status === 400);
  const shortReason = await admin('suspend', ids.row1, { reason: ' ab ' });
  await assert(`a 2-character reason → 400 (${show(shortReason)})`, () => shortReason.status === 400);
  const extra = await admin('suspend', ids.row1, { reason: 'Valid reason', businessId: String(ids.vendor) });
  await assert(`an extra body field → 400 (${show(extra)})`, () => extra.status === 400);
  await assert('…and none of the refusals touched the row', async () =>
    (await TeamMemberModel.findById(ids.row1).lean())?.status === 'active');

  console.log('\n▶ 2. Admin suspend');

  const sus = await admin('suspend', ids.row1, { reason: '  Fraud report 1042  ' });
  await assert(`POST suspend → 200 (${show(sus)})`, () => sus.status === 200 && sus.body.data?.status === 'suspended');
  await assert('…the answer is the member view (suspension.reason admin, bySource admin, byName)', () =>
    sus.body.data?.id === String(ids.row1) && sus.body.data?.suspension?.reason === 'admin'
    && sus.body.data?.suspension?.bySource === 'admin' && sus.body.data?.suspension?.byName === ADMIN_NAME);
  const r1 = await TeamMemberModel.findById(ids.row1).lean();
  await assert('the row: suspended_reason admin, suspended_by_{user_id,source,name} = the administrator, seat kept', () =>
    r1?.status === 'suspended' && r1.suspended_reason === 'admin' && r1.is_member === true
    && String(r1.suspended_by_user_id) === String(ADMIN_ID) && r1.suspended_by_source === 'admin' && r1.suspended_by_name === ADMIN_NAME);
  const e1 = await lastEvent(ids.row1, 'suspended');
  await assert('the event: suspended, actor_source admin, actor id + name, after { reason admin, note = trimmed reason }', () =>
    !!e1 && e1.actor_source === 'admin' && String(e1.actor_user_id) === String(ADMIN_ID) && e1.actor_name === ADMIN_NAME
    && (e1.after as any)?.reason === 'admin' && (e1.after as any)?.note === 'Fraud report 1042' && (e1.before as any)?.status === 'active');
  await assert('a vendor member writes NO viewer.revoked (no live map)', async () =>
    (await TrackingOutboxModel.countDocuments({ type: 'viewer.revoked', viewer_team_member_id: String(ids.row1) })) === 0);
  const again = await admin('suspend', ids.row1);
  await assert(`suspending again → 409 TEAM_MEMBER_STATUS_CONFLICT, details { status, suspendedReason: admin } (${show(again)})`, () =>
    again.status === 409 && codeOf(again) === 'TEAM_MEMBER_STATUS_CONFLICT'
    && again.body.error?.details?.status === 'suspended' && again.body.error?.details?.suspendedReason === 'admin');

  console.log('\n▶ 3. The reinstate rule');

  const ownerTry = await owner(vOwner, 'POST', `/api/vendor/team/members/${ids.row1}/reinstate`, {});
  await assert(`⛔ the OWNER cannot lift the administrator's suspension → 409 (${show(ownerTry)})`, () =>
    ownerTry.status === 409 && codeOf(ownerTry) === 'TEAM_MEMBER_STATUS_CONFLICT' && ownerTry.body.error?.details?.suspendedReason === 'admin');
  const rein = await admin('reinstate', ids.row1, { reason: 'Report was mistaken' });
  await assert(`the administrator lifts it → 200 active (${show(rein)})`, () => rein.status === 200 && rein.body.data?.status === 'active');
  const r1b = await TeamMemberModel.findById(ids.row1).lean();
  await assert('…the row: active, suspension fields cleared, seat kept', () =>
    r1b?.status === 'active' && r1b.suspended_reason === null && r1b.suspended_at === null && r1b.suspended_by_name === null && r1b.is_member === true);
  const e2 = await lastEvent(ids.row1, 'reinstated');
  await assert('…the event: reinstated, actor_source admin, before.reason admin, after.note = reason', () =>
    !!e2 && e2.actor_source === 'admin' && e2.actor_name === ADMIN_NAME
    && (e2.before as any)?.reason === 'admin' && (e2.after as any)?.note === 'Report was mistaken');

  const ownerSus = await owner(vOwner, 'POST', `/api/vendor/team/members/${ids.row2}/suspend`, { reason: 'Holiday' });
  await assert(`the owner suspends member 2 (${show(ownerSus)})`, () => ownerSus.status === 200);
  await assert('…the owner path is unchanged: suspended_reason owner, source platform, event actor_source platform', async () => {
    const row = await TeamMemberModel.findById(ids.row2).lean();
    const ev = await lastEvent(ids.row2, 'suspended');
    return row?.suspended_reason === 'owner' && row.suspended_by_source === 'platform' && String(row.suspended_by_user_id) === String(ids.vOwner)
      && ev?.actor_source === 'platform' && (ev.after as any)?.reason === 'owner';
  });
  const adminOnOwner = await admin('reinstate', ids.row2);
  await assert(`⛔ the administrator cannot lift the OWNER's suspension → 409, suspendedReason owner (${show(adminOnOwner)})`, () =>
    adminOnOwner.status === 409 && codeOf(adminOnOwner) === 'TEAM_MEMBER_STATUS_CONFLICT'
    && adminOnOwner.body.error?.details?.status === 'suspended' && adminOnOwner.body.error?.details?.suspendedReason === 'owner');
  await assert('…the row is untouched and no reinstated event was written', async () => {
    const row = await TeamMemberModel.findById(ids.row2).lean();
    return row?.status === 'suspended' && row.suspended_reason === 'owner'
      && (await TeamMemberEventModel.countDocuments({ member_id: ids.row2, type: 'reinstated' })) === 0;
  });
  const adminOnQuota = await admin('reinstate', ids.row3);
  await assert(`⛔ …nor a PLAN-QUOTA suspension → 409, suspendedReason plan_quota (${show(adminOnQuota)})`, () =>
    adminOnQuota.status === 409 && adminOnQuota.body.error?.details?.suspendedReason === 'plan_quota');
  await assert('…untouched', async () => (await TeamMemberModel.findById(ids.row3).lean())?.suspended_reason === 'plan_quota');
  const adminOnActive = await admin('reinstate', ids.row1);
  await assert(`reinstating an active member → 409, details.status active (${show(adminOnActive)})`, () =>
    adminOnActive.status === 409 && adminOnActive.body.error?.details?.status === 'active');
  const ownerReinstates = await owner(vOwner, 'POST', `/api/vendor/team/members/${ids.row2}/reinstate`, {});
  await assert(`…while the owner still lifts their own (${show(ownerReinstates)})`, () =>
    ownerReinstates.status === 200 && ownerReinstates.body.data?.status === 'active');

  console.log('\n▶ 4. Admin remove');

  const freedBefore = freed.length;
  const rem = await admin('remove', ids.row1, { reason: 'Account compromised' });
  await assert(`POST remove → 200 removed (${show(rem)})`, () => rem.status === 200 && rem.body.data?.status === 'removed'
    && rem.body.data?.ended?.reason === 'admin_removed' && rem.body.data?.ended?.note === 'Account compromised');
  const r1c = await TeamMemberModel.findById(ids.row1).lean();
  await assert('the row: ended_reason admin_removed, ended_note, ended_by_{user_id,source admin,name}, seat released', () =>
    r1c?.status === 'removed' && r1c.ended_reason === 'admin_removed' && r1c.ended_note === 'Account compromised'
    && String(r1c.ended_by_user_id) === String(ADMIN_ID) && r1c.ended_by_source === 'admin' && r1c.ended_by_name === ADMIN_NAME
    && r1c.is_member === undefined);
  const e3 = await lastEvent(ids.row1, 'removed');
  await assert('the event: removed, actor_source admin, after { reason admin_removed, note }', () =>
    !!e3 && e3.actor_source === 'admin' && String(e3.actor_user_id) === String(ADMIN_ID)
    && (e3.after as any)?.reason === 'admin_removed' && (e3.after as any)?.note === 'Account compromised' && (e3.before as any)?.status === 'active');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert('quota.capacity_freed was published for the vendor (the seat came free)', () =>
    freed.slice(freedBefore).some((p) => p.ownerType === 'vendor' && p.ownerId === String(ids.vendor)));
  const remAgain = await admin('remove', ids.row1);
  await assert(`removing again → 409, details.status removed (${show(remAgain)})`, () =>
    remAgain.status === 409 && remAgain.body.error?.details?.status === 'removed');

  console.log('\n▶ 5. Agency staff: viewer.revoked');

  const aSus = await admin('suspend', ids.row4, { reason: 'Leaking positions' });
  await assert(`admin suspends the agency dispatcher (${show(aSus)})`, () => aSus.status === 200);
  const revoked1 = await TrackingOutboxModel.find({ type: 'viewer.revoked', viewer_team_member_id: String(ids.row4) }).lean();
  await assert(`…one viewer.revoked row, the person + tm, agency, reason admin (${revoked1.length})`, () =>
    revoked1.length === 1 && revoked1[0].viewer_user_id === String(ids.s4) && revoked1[0].agency_id === String(ids.agency)
    && revoked1[0].reason === 'admin');
  const aRem = await admin('remove', ids.row4, { reason: 'Contract ended' });
  await assert(`admin removes the (suspended) dispatcher (${show(aRem)})`, () => aRem.status === 200 && aRem.body.data?.status === 'removed');
  const revoked2 = await TrackingOutboxModel.find({ type: 'viewer.revoked', viewer_team_member_id: String(ids.row4) }).lean();
  await assert(`…a second viewer.revoked row (reason admin) (${revoked2.length})`, () =>
    revoked2.length === 2 && revoked2.every((row) => row.reason === 'admin'));
  await assert('…and both events name the administrator', async () => {
    const rows = await TeamMemberEventModel.find({ member_id: ids.row4 }).lean();
    return rows.length === 2 && rows.every((row) => row.actor_source === 'admin' && row.actor_name === ADMIN_NAME);
  });
}

async function main(): Promise<void> {
  const uri = CLI_MONGO_URI ?? DEFAULT_URI;
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$|\?)/.test(uri)) {
    console.error('Refusing to run: verify:team-admin only runs against a LOCAL MongoDB (localhost / 127.0.0.1). It writes vendors and team rows.');
    process.exit(1);
  }

  let server: http.Server | null = null;
  try {
    await mongoose.connect(uri, { dbName: DB_NAME });
    await mongoose.connection.dropDatabase();
    for (const model of [UserModel, VendorModel, StoreModel, DeliveryAgencyModel, AgencyMagazinModel, PricingPlanModel,
      SubscriberPlanModel, TeamMemberModel, TeamMemberEventModel, TrackingOutboxModel]) {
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

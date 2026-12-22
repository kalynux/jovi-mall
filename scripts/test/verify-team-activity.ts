/**
 * verify:team-activity — the owner's activity log against REAL infrastructure
 * (TEAM-ACCOUNTS-PLAN WP-10). Booted in-process, called over real HTTP, so the real router stack,
 * `requireAuth`'s team context, the real error handler (a refusal really is a 403 that still
 * fires `finish`), the real writes and the real merged read are exercised. `test:team-activity`
 * pins the same rules DB-free.
 *
 * The plan's acceptance, plus the brief's cases:
 *   - a staff write appears in the owner's view within seconds (actor name, permission label);
 *   - a read does not;
 *   - a refused write appears as `refused` — per-route (`orders.manage`) AND router-level
 *     (the owner-only team router, where no route has matched yet);
 *   - team events (an invitation, a suspension) are merged in, newest first;
 *   - the `memberId` and `permission` filters, and pages that tile the merged list exactly;
 *   - the strict query (an unknown parameter → 400) and the owner-only guard on the view itself;
 *   - an activity-store failure (the model's `create` stubbed to reject) does not fail the request.
 *
 * ⛔ It REFUSES any MongoDB other than localhost / 127.0.0.1 and never reads `.env`'s MONGO_URI:
 * pass one on the command line (default `mongodb://127.0.0.1:27118/?replicaSet=rs0`). It works in
 * its own database, `verify_team_activity`, which it drops before and after. Redis is forced to
 * `REDIS_URL_VERIFY` from the command line or `redis://127.0.0.1:6389`. Mail goes to the console.
 *
 * Signs in by minting access tokens with the process's own `JWT_SECRET` (the claims `requireAuth`
 * reads: userId, role, auth_time, tm).
 *
 * Run (throwaway replica set):
 *   mongod --replSet rs0 --port 27118 --dbpath <scratch>   (+ rs.initiate())
 *   redis-server --port 6389 --save "" --appendonly no
 *   MONGO_URI=mongodb://127.0.0.1:27118/?replicaSet=rs0 npm run verify:team-activity
 */
const CLI_MONGO_URI = process.env.MONGO_URI;
const CLI_REDIS_URL = process.env.REDIS_URL_VERIFY;

import dotenv from 'dotenv';
dotenv.config();

process.env.JWT_SECRET = 'verify-team-activity-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'verify-team-activity-refresh-secret-0123456789abcdef';
process.env.REDIS_URL = CLI_REDIS_URL ?? 'redis://127.0.0.1:6389';
process.env.MAIL_PROVIDER = 'console';

import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';

import { app } from '../../src/app';
import { UserModel } from '../../src/modules/users/user.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { StoreModel } from '../../src/modules/store/models/store.model';
import { PricingPlanModel } from '../../src/modules/billing/models/pricing-plan.model';
import { ProductModel } from '../../src/modules/catalog/models/product.model';
import { TeamMemberModel } from '../../src/modules/team/models/team-member.model';
import { TeamMemberEventModel } from '../../src/modules/team/models/team-member-event.model';
import { TeamActivityModel } from '../../src/modules/team/models/team-activity.model';
import { teamActivityWriteFailures } from '../../src/modules/team/services/team-activity.recorder';
import { closeRedisClients } from '../../src/infra/redis/redis.factory';

const DEFAULT_URI = 'mongodb://127.0.0.1:27118/?replicaSet=rs0';
const DB_NAME = 'verify_team_activity';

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
  body: { success?: boolean; data?: any; meta?: any; error?: { code?: string; details?: Record<string, any> } };
}

async function call(method: string, path: string, bearer: string, body?: unknown): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}
const codeOf = (r: Reply): string | undefined => r.body.error?.code;
const show = (r: Reply): string => `${r.status} ${codeOf(r) ?? ''}`;

function tokenFor(userId: Types.ObjectId, tm?: Types.ObjectId): string {
  const payload: Record<string, unknown> = { userId: String(userId), role: 'vendor', auth_time: Math.floor(Date.now() / 1000) };
  if (tm) payload.tm = String(tm);
  return jwt.sign(payload, process.env.JWT_SECRET as string, { expiresIn: 600 });
}

/** The row is written after the response: wait for it (the acceptance says "within seconds"). */
async function waitForActivity(filter: Record<string, unknown>, count: number, ms = 3000): Promise<number> {
  const until = Date.now() + ms;
  let n = 0;
  while (Date.now() < until) {
    n = await TeamActivityModel.countDocuments(filter);
    if (n >= count) return n;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return n;
}
const settle = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Fixtures ─────────────────────────────────────────────────────────────────

const ids = {
  owner: new Types.ObjectId(), vendor: new Types.ObjectId(), addr: new Types.ObjectId(),
  clerk: new Types.ObjectId(), rowClerk: new Types.ObjectId(),
  other: new Types.ObjectId(), rowOther: new Types.ObjectId(),
  product: new Types.ObjectId(), order: new Types.ObjectId(),
};

function teamRow(_id: Types.ObjectId, userId: Types.ObjectId, displayName: string, roles: unknown[]) {
  return {
    _id,
    business_type: 'vendor',
    business_id: ids.vendor,
    user_id: userId,
    status: 'active',
    is_member: true,
    roles,
    display_name: displayName,
    scope: { all: true, locations: [], include_unlocated: true },
    invite: {
      channel: 'email', address: `member-${String(_id).slice(-6)}@verify.test`, token_hash: null,
      expires_at: new Date(Date.now() + 86_400_000), sent_at: new Date(), invited_by_user_id: ids.owner,
    },
    joined_at: new Date(),
  };
}

async function seed(): Promise<void> {
  await UserModel.collection.insertMany([
    { _id: ids.owner, login_email: 'owner-act@verify.test', login_phone: '+237690000301', password_hash: 'x', roles: ['vendor'], status: 'active', password_changed_at: null },
    { _id: ids.clerk, login_phone: '+237690000302', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: ids.other, login_phone: '+237690000303', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
  ]);
  await VendorModel.create([{ _id: ids.vendor, user_id: ids.owner, display_name: 'Olive Owner', phone: '+237690000301', kind: 'seller' }]);
  await VendorModel.collection.updateOne({ _id: ids.vendor }, {
    $set: { business_addresses: [{ _id: ids.addr, label: 'Shop', address_line1: 'Shop street 1', address_line2: null, city: 'Douala', state: null, geo: null }] },
  });
  await StoreModel.create([{ vendor_id: ids.vendor, name: 'Verify Activity Shop', slug: 'verify-team-activity-shop' }]);
  await PricingPlanModel.create([{
    role: 'vendor', code: 'starter', name: 'Verify Starter', price: 0, currency: 'XAF',
    term_days: null, credit_allowance: 0, max_active_products: null, max_storage_bytes: 1_000_000,
    commission_percent: 5, max_unterminated_shipments: null, live_tracking_enabled: true, is_active: true,
    max_team_members: 10,
  }]);
  await TeamMemberModel.create([
    teamRow(ids.rowClerk, ids.clerk, 'Clerk Carla', [{ kind: 'preset', key: 'catalog_editor' }]),
    teamRow(ids.rowOther, ids.other, 'Other Oscar', [{ kind: 'preset', key: 'support' }]),
  ]);
  await ProductModel.collection.insertOne({
    _id: ids.product, vendorId: ids.vendor, type: 'physical', status: 'draft', mode: 'advanced', title: 'Activity product',
    description: 'Activity product description', slug: `verify-activity-${String(ids.product).slice(-8)}`, deletedAt: null,
    categoryIds: [], fileIds: [], tags: [],
    delivery: { agency_id: null, pickup_location: { source: 'vendor_address', vendor_address_id: ids.addr, agency_address_id: null } },
    createdAt: new Date(), updatedAt: new Date(),
  } as never);
}

// ── The suite ────────────────────────────────────────────────────────────────

async function run(): Promise<void> {
  const owner = tokenFor(ids.owner);
  const clerk = tokenFor(ids.clerk, ids.rowClerk);
  const business = { business_type: 'vendor', business_id: ids.vendor };

  console.log('\n▶ 1. What is recorded');

  const write = await call('PATCH', `/api/vendor/products/${ids.product}`, clerk, { title: 'Renamed by Carla' });
  await assert(`a staff write succeeds (${show(write)})`, () => write.status === 200);
  const n1 = await waitForActivity({ ...business, actor_member_id: ids.rowClerk, permission: 'catalog.manage' }, 1);
  await assert(`…and its row lands within seconds (${n1})`, () => n1 === 1);
  const row1 = await TeamActivityModel.findOne({ ...business, actor_member_id: ids.rowClerk, permission: 'catalog.manage' }).lean();
  await assert('…the row: template route, target id, PATCH, success, request id, actor; NO body', () =>
    !!row1 && row1.route === '/api/vendor/products/:id' && row1.target_ids?.id === String(ids.product)
    && row1.method === 'PATCH' && row1.outcome === 'success' && row1.status_code === 200
    && typeof row1.request_id === 'string' && row1.request_id.length > 0
    && String(row1.actor_user_id) === String(ids.clerk) && row1.location === null
    && !/Renamed by Carla/.test(JSON.stringify(row1)));

  const before = await TeamActivityModel.countDocuments(business);
  const read = await call('GET', '/api/vendor/products?limit=5', clerk);
  await settle();
  await assert(`a read (${show(read)}) writes no row`, async () => read.status === 200 && (await TeamActivityModel.countDocuments(business)) === before);

  const refused = await call('PATCH', `/api/vendor/orders/${ids.order}/status`, clerk, { status: 'processing' });
  await assert(`a write without the permission → 403 AUTH_TEAM_PERMISSION_FORBIDDEN (${show(refused)})`, () =>
    refused.status === 403 && codeOf(refused) === 'AUTH_TEAM_PERMISSION_FORBIDDEN');
  const n2 = await waitForActivity({ ...business, permission: 'orders.manage', outcome: 'refused' }, 1);
  await settle();
  await assert(`…recorded EXACTLY once, as refused, with its template (${n2})`, async () => {
    const rows = await TeamActivityModel.find({ ...business, permission: 'orders.manage' }).lean();
    return rows.length === 1 && rows[0].outcome === 'refused' && rows[0].status_code === 403
      && rows[0].route === '/api/vendor/orders/:id/status' && rows[0].target_ids?.id === String(ids.order);
  });

  const teamRefused = await call('POST', '/api/vendor/team/invitations', clerk, {
    channel: 'email', address: 'sneaky@verify.test', roles: [{ kind: 'preset', key: 'manager' }], scope: { all: true },
  });
  await assert(`a staff session on the owner-only team router → 403 (${show(teamRefused)})`, () => teamRefused.status === 403);
  const n3 = await waitForActivity({ ...business, permission: 'owner_only', outcome: 'refused' }, 1);
  await settle();
  await assert(`…recorded exactly once as refused, route /api/vendor/team/invitations (router-level: no route had matched) (${n3})`, async () => {
    const rows = await TeamActivityModel.find({ ...business, permission: 'owner_only', outcome: 'refused' }).lean();
    return rows.length === 1 && rows[0].route === '/api/vendor/team/invitations' && String(rows[0].actor_member_id) === String(ids.rowClerk);
  });

  console.log('\n▶ 2. Team events');

  const invite = await call('POST', '/api/vendor/team/invitations', owner, {
    channel: 'email', address: 'newcomer@verify.test', roles: [{ kind: 'preset', key: 'support' }], scope: { all: true },
  });
  await assert(`the owner invites (${show(invite)})`, () => invite.status === 201);
  const suspend = await call('POST', `/api/vendor/team/members/${ids.rowOther}/suspend`, owner, { reason: 'Holiday' });
  await assert(`the owner suspends Oscar (${show(suspend)})`, () => suspend.status === 200);
  const n4 = await waitForActivity({ ...business, actor_member_id: null, permission: 'owner_only', outcome: 'success' }, 2);
  await assert(`…the owner's two writes are recorded too, with a null member (${n4})`, () => n4 === 2);
  await assert('…and the team writes produced their events (invited, suspended)', async () =>
    (await TeamMemberEventModel.countDocuments({ ...business, type: { $in: ['invited', 'suspended'] } })) === 2);

  console.log('\n▶ 3. The owner\'s view');

  const view = await call('GET', '/api/vendor/team/activity?limit=100', owner);
  const rows = (view.body.data ?? []) as Array<Record<string, any>>;
  await assert(`GET /team/activity → 200, total = activity + events (${show(view)}, ${rows.length}, ${view.body.meta?.total})`, async () =>
    view.status === 200 && view.body.meta?.total === rows.length
    && rows.length === (await TeamActivityModel.countDocuments(business)) + (await TeamMemberEventModel.countDocuments(business)));
  await assert('…newest first across both sources', () =>
    rows.every((r, i) => i === 0 || Date.parse(rows[i - 1].at) >= Date.parse(r.at)));
  await assert('…the staff write is there, named "Clerk Carla", labelled "Edit products"', () =>
    rows.some((r) => r.kind === 'activity' && r.actor?.kind === 'member' && r.actor?.name === 'Clerk Carla'
      && r.permission?.key === 'catalog.manage' && r.permission?.label === 'Edit products'
      && r.activity?.outcome === 'success' && r.activity?.route === '/api/vendor/products/:id'));
  await assert('…the refused write is there as refused ("Handle orders")', () =>
    rows.some((r) => r.kind === 'activity' && r.activity?.outcome === 'refused' && r.permission?.label === 'Handle orders'));
  await assert('…the read is NOT there', () => !rows.some((r) => r.activity?.method === 'GET'));
  await assert('…the invite and the suspension are merged in as team events, by the owner ("Olive Owner"), filed under team.manage', () => {
    const invited = rows.find((r) => r.kind === 'team_event' && r.event?.type === 'invited');
    const suspended = rows.find((r) => r.kind === 'team_event' && r.event?.type === 'suspended');
    return !!invited && !!suspended && suspended.event.memberId === String(ids.rowOther) && suspended.event.memberName === 'Other Oscar'
      && suspended.actor?.kind === 'owner' && suspended.actor?.name === 'Olive Owner'
      && suspended.permission?.key === 'team.manage' && suspended.permission?.label === 'Manage the team';
  });
  await assert('…the owner\'s own writes are named as the owner', () =>
    rows.some((r) => r.kind === 'activity' && r.actor?.kind === 'owner' && r.actor?.name === 'Olive Owner' && r.permission?.key === 'owner_only'));
  await assert('…the meta carries the window it read', () =>
    typeof view.body.meta?.from === 'string' && typeof view.body.meta?.to === 'string');

  const pages: Array<Record<string, any>> = [];
  for (let page = 1; page <= Math.ceil(rows.length / 2) + 1; page++) {
    const p = await call('GET', `/api/vendor/team/activity?limit=2&page=${page}`, owner);
    pages.push(...((p.body.data ?? []) as Array<Record<string, any>>));
  }
  await assert(`pages of 2 tile the merged list exactly — same rows, same order, no duplicate (${pages.length})`, () =>
    JSON.stringify(pages.map((r) => r.id)) === JSON.stringify(rows.map((r) => r.id)));

  const byMember = await call('GET', `/api/vendor/team/activity?memberId=${ids.rowClerk}`, owner);
  await assert(`?memberId=Carla → only Carla's rows (${show(byMember)}, ${byMember.body.data?.length})`, () =>
    byMember.status === 200 && byMember.body.data.length === 3
    && byMember.body.data.every((r: any) => r.kind === 'activity' && r.actor.memberId === String(ids.rowClerk)));
  const byOscar = await call('GET', `/api/vendor/team/activity?memberId=${ids.rowOther}`, owner);
  await assert(`?memberId=Oscar → the event about Oscar (his suspension) (${show(byOscar)})`, () =>
    byOscar.status === 200 && byOscar.body.data.length === 1 && byOscar.body.data[0].event?.type === 'suspended');
  const byPermission = await call('GET', '/api/vendor/team/activity?permission=catalog.manage', owner);
  await assert(`?permission=catalog.manage → only that write, no team events (${show(byPermission)})`, () =>
    byPermission.status === 200 && byPermission.body.data.length === 1 && byPermission.body.data[0].permission.key === 'catalog.manage');
  const byTeam = await call('GET', '/api/vendor/team/activity?permission=team.manage', owner);
  await assert(`?permission=team.manage → the team events only (${show(byTeam)})`, () =>
    byTeam.status === 200 && byTeam.body.data.length === 2 && byTeam.body.data.every((r: any) => r.kind === 'team_event'));
  const past = await call('GET', '/api/vendor/team/activity?from=2026-01-01&to=2026-01-31', owner);
  await assert(`a window with nothing in it → 200, empty (${show(past)})`, () => past.status === 200 && past.body.data.length === 0);

  const unknown = await call('GET', '/api/vendor/team/activity?memberID=x', owner);
  await assert(`⛔ strict query: an unknown parameter → 400 (${show(unknown)})`, () => unknown.status === 400);
  const wide = await call('GET', '/api/vendor/team/activity?from=2026-01-01&to=2026-11-01', owner);
  await assert(`⛔ a window over 90 days → 400 (${show(wide)})`, () => wide.status === 400);
  const otherType = await call('GET', '/api/vendor/team/activity?permission=tracking.view', owner);
  await assert(`an agency key on the vendor view → 400 (${show(otherType)})`, () => otherType.status === 400);
  const deep = await call('GET', '/api/vendor/team/activity?page=51&limit=100', owner);
  await assert(`page × limit over 5000 → 400 (${show(deep)})`, () => deep.status === 400);
  const staffView = await call('GET', '/api/vendor/team/activity', clerk);
  await assert(`⛔ a staff session cannot read the log → 403, details.required owner (${show(staffView)})`, () =>
    staffView.status === 403 && staffView.body.error?.details?.required === 'owner');

  console.log('\n▶ 4. An activity-store outage never fails the request');

  const model = TeamActivityModel as unknown as { create: (...args: unknown[]) => unknown };
  const original = model.create;
  const failuresBefore = teamActivityWriteFailures();
  const countBefore = await TeamActivityModel.countDocuments(business);
  model.create = () => Promise.reject(new TypeError('activity store down (stubbed)'));
  let outage: Reply;
  try {
    outage = await call('PATCH', `/api/vendor/products/${ids.product}`, clerk, { title: 'During the outage' });
    await settle();
  } finally {
    model.create = original;
  }
  await assert(`the write still answers 200 (${show(outage)})`, async () =>
    outage.status === 200 && (await ProductModel.findById(ids.product).lean())?.title === 'During the outage');
  await assert('…no row was written, and the failure was counted', async () =>
    (await TeamActivityModel.countDocuments(business)) === countBefore && teamActivityWriteFailures() === failuresBefore + 1);
}

async function main(): Promise<void> {
  const uri = CLI_MONGO_URI ?? DEFAULT_URI;
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$|\?)/.test(uri)) {
    console.error('Refusing to run: verify:team-activity only runs against a LOCAL MongoDB (localhost / 127.0.0.1). It writes vendors and team rows.');
    process.exit(1);
  }

  let server: http.Server | null = null;
  try {
    await mongoose.connect(uri, { dbName: DB_NAME });
    await mongoose.connection.dropDatabase();
    for (const model of [UserModel, VendorModel, StoreModel, ProductModel, TeamMemberModel, TeamMemberEventModel, TeamActivityModel]) {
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

/**
 * verify:team-scope — location scope and order parts against REAL infrastructure
 * (TEAM-ACCOUNTS-PLAN WP-6). Booted in-process, called over real HTTP, so the router param
 * hooks, the path-scoped order guard, `requireAuth`'s team context and the real Mongo filters
 * (`$nin` on the primary depot, `$elemMatch` over parts, `arrayFilters`) are exercised rather
 * than asserted. `test:team-scope` pins the same rules DB-free.
 *
 * The plan's acceptance, plus the owner's flows:
 *   - a clerk at address A cannot see or edit address B's products (404), cannot move A's
 *     product to B (422), and lists only A's;
 *   - they see a mixed order, confirm only part A, and can neither cancel, whole-confirm nor
 *     refund it (403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS); an order only at B is a 404;
 *   - a part decision is a compare-and-set (409 the second time);
 *   - the LAST part's confirm (by the clerk at B) moves the order to processing;
 *   - cannot-fulfil records the answer and publishes `order.part_cannot_fulfil`;
 *   - (§ 2.4 D-1) …also on a part payment confirmed, while the order is processing; a part a
 *     person confirmed, and a shipped order's, stay final (409);
 *   - deleting an address in someone's scope is refused (409 TEAM_LOCATION_IN_USE, names);
 *   - the owner sees everything, and a whole-order confirm marks every pending part;
 *   - (O-9) a limited member's new draft starts at their location — an address, or a depot
 *     with its agency — so they still see it; the owner's draft is unchanged.
 *   - (WP-8) a member at A sees only A's product reviews, customers and sales (the nightly
 *     per-location rollup really runs and is read back); an all-locations Accountant sees sales
 *     without net, and with `money.read` the net; an agency analytics member without
 *     `money.read` gets no earnings, COD cash or payout figures. (O-16 / O-17) a booking lands on
 *     "online & services" and a refund's goods come off the refunded items' location.
 *
 * ⛔ It REFUSES any MongoDB other than localhost / 127.0.0.1 and never reads `.env`'s MONGO_URI:
 * pass one on the command line (default `mongodb://127.0.0.1:27118/?replicaSet=rs0`). It works in
 * its own database, `verify_team_scope`, which it drops before and after. Redis is forced to
 * `REDIS_URL` from the command line or `redis://127.0.0.1:6389`.
 *
 * Signs in by minting access tokens with the process's own `JWT_SECRET` (the claims `requireAuth`
 * reads: userId, role, auth_time, tm) — sign-in itself is `verify:team`'s subject, not this one's.
 *
 * Run (throwaway replica set):
 *   mongod --replSet rs0 --port 27118 --dbpath <scratch>   (+ rs.initiate())
 *   redis-server --port 6389 --save "" --appendonly no
 *   MONGO_URI=mongodb://127.0.0.1:27118/?replicaSet=rs0 npm run verify:team-scope
 */
const CLI_MONGO_URI = process.env.MONGO_URI;
const CLI_REDIS_URL = process.env.REDIS_URL_VERIFY;

import dotenv from 'dotenv';
dotenv.config();

process.env.JWT_SECRET = 'verify-team-scope-access-secret-0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'verify-team-scope-refresh-secret-0123456789abcdef';
process.env.REDIS_URL = CLI_REDIS_URL ?? 'redis://127.0.0.1:6389';

import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';

import { app } from '../../src/app';
import { UserModel } from '../../src/modules/users/user.model';
import { CustomerModel } from '../../src/modules/customers/customer.model';
import { VendorModel } from '../../src/modules/vendors/vendor.model';
import { StoreModel } from '../../src/modules/store/models/store.model';
import { DeliveryAgencyModel } from '../../src/modules/delivery/delivery-agency.model';
import { AgencyMagazinModel } from '../../src/modules/magazin/models/magazin.model';
import { PricingPlanModel } from '../../src/modules/billing/models/pricing-plan.model';
import { ProductModel } from '../../src/modules/catalog/models/product.model';
import { OrderModel } from '../../src/modules/orders/order.model';
import { TeamMemberModel } from '../../src/modules/team/models/team-member.model';
import { TeamRoleModel } from '../../src/modules/team/models/team-role.model';
import { eventBus } from '../../src/core/events/event-bus';
import { closeRedisClients } from '../../src/infra/redis/redis.factory';
// WP-8 (per-location reviews, customers, analytics).
import { ReviewModel } from '../../src/modules/reviews/models/review.model';
import { VendorCustomerModel } from '../../src/modules/vendors/models/vendor-customer.model';
import { EarningsAllocationModel } from '../../src/modules/earnings/models/earnings-allocation.model';
import { VendorLocationSalesDailyModel } from '../../src/modules/vendors/models/vendor-location-sales-daily.model';
import { analyticsAggregationWorker } from '../../src/core/jobs/aggregation-scheduler';
import { addDays, localDay } from '../../src/modules/vendors/analytics/net-revenue';
import { RefundRequestModel } from '../../src/modules/payments/models/refund-request.model';
import { RefundTransactionModel } from '../../src/modules/payments/models/refund-transaction.model';

const DEFAULT_URI = 'mongodb://127.0.0.1:27118/?replicaSet=rs0';
const DB_NAME = 'verify_team_scope';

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

// ── Fixtures ─────────────────────────────────────────────────────────────────

const ids = {
  owner: new Types.ObjectId(), vendor: new Types.ObjectId(),
  clerkA: new Types.ObjectId(), clerkB: new Types.ObjectId(),
  rowA: new Types.ObjectId(), rowB: new Types.ObjectId(), refundRole: new Types.ObjectId(),
  addrA: new Types.ObjectId(), addrB: new Types.ObjectId(), agency: new Types.ObjectId(),
  buyerUser: new Types.ObjectId(), buyer: new Types.ObjectId(),
  pA: new Types.ObjectId(), pB: new Types.ObjectId(),
  mixed: new Types.ObjectId(), mixed2: new Types.ObjectId(), onlyB: new Types.ObjectId(),
  oldA: new Types.ObjectId(), ownerOrder: new Types.ObjectId(), ownerCancel: new Types.ObjectId(),
  partA: new Types.ObjectId(), partB: new Types.ObjectId(),
  part2A: new Types.ObjectId(), part2B: new Types.ObjectId(),
  partOA: new Types.ObjectId(), partOB: new Types.ObjectId(),
  clerkD: new Types.ObjectId(), rowD: new Types.ObjectId(), depot: new Types.ObjectId(),
};

const address = (id: Types.ObjectId, label: string) => ({
  _id: id, label, address_line1: `${label} street 1`, address_line2: null, city: 'Douala', state: null, geo: null,
});

function teamRow(_id: Types.ObjectId, userId: Types.ObjectId, addressId: Types.ObjectId, roles: unknown[]) {
  return {
    _id,
    business_type: 'vendor',
    business_id: ids.vendor,
    user_id: userId,
    status: 'active',
    is_member: true,
    roles,
    scope: { all: false, locations: [{ kind: 'vendor_address', id: addressId }], include_unlocated: false },
    invite: {
      channel: 'email', address: `clerk-${String(_id).slice(-6)}@verify.test`, token_hash: null,
      expires_at: new Date(Date.now() + 86_400_000), sent_at: new Date(), invited_by_user_id: ids.owner,
    },
    joined_at: new Date(),
  };
}

const product = (_id: Types.ObjectId, title: string, addressId: Types.ObjectId) => ({
  _id, vendorId: ids.vendor, type: 'physical', status: 'draft', mode: 'advanced', title, description: `${title} description`,
  slug: `verify-scope-${String(_id).slice(-8)}`, deletedAt: null, categoryIds: [], fileIds: [], tags: [],
  delivery: { agency_id: null, pickup_location: { source: 'vendor_address', vendor_address_id: addressId, agency_address_id: null } },
  createdAt: new Date(), updatedAt: new Date(),
});

let orderSeq = 0;
function line(addressId: Types.ObjectId) {
  return {
    _id: new Types.ObjectId(), variant_id: new Types.ObjectId(), sku: `SKU-${++orderSeq}`, variant_title: 'Default', options_snapshot: '',
    product_id: new Types.ObjectId(), title: `Item ${orderSeq}`, vendor_id: ids.vendor, product_type: 'physical',
    quantity: 1, price: 1000, currency: 'XAF',
    delivery: {
      agency_id: ids.agency, shipment_id: null, status: 'pending', hold: null,
      pickup_location: { source: 'vendor_address', vendor_address_id: addressId, agency_address_id: null, address_snapshot: null },
    },
  };
}
function order(_id: Types.ObjectId, items: ReturnType<typeof line>[], parts: Array<{ _id: Types.ObjectId; at: Types.ObjectId; items: ReturnType<typeof line>[] }> | null) {
  return {
    _id, order_number: `ORD-VSCOPE-${String(_id).slice(-6)}`, order_type: 'physical', cart_id: new Types.ObjectId(),
    vendor_id: ids.vendor, customer_id: ids.buyer, items, currency: 'XAF',
    price_breakdown: { base: 1000 * items.length, delivery: 0, delivery_cash: 0, tax: 0, discount: 0, total: 1000 * items.length },
    total_amount: 1000 * items.length, payment_method: 'cash_on_delivery', payment_status: 'AWAITING_PAYMENT',
    fulfillment_status: 'pending', delivery_payer: 'vendor', delivery_address: null,
    completion: { confirmed_at: null, confirmed_by: null, auto: false },
    dispute_hold: { active: false, disputed_at: null, resolved_at: null, gateway_dispute_id: null, reason: null },
    created_at: new Date(Date.now() - (10 - orderSeq) * 1000), updated_at: new Date(),
    ...(parts ? {
      location_parts: parts.map((p) => ({
        _id: p._id, location: { kind: 'vendor_address', id: p.at, agency_id: null }, item_ids: p.items.map((i) => i._id),
        status: 'pending', decided_by_user_id: null, decided_at: null, reason: null,
      })),
    } : {}),
  };
}

async function seed(): Promise<void> {
  await UserModel.collection.insertMany([
    { _id: ids.owner, login_phone: '+237690000201', password_hash: 'x', roles: ['vendor'], status: 'active', password_changed_at: null },
    { _id: ids.clerkA, login_phone: '+237690000202', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: ids.clerkB, login_phone: '+237690000203', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: ids.buyerUser, login_phone: '+237690000204', password_hash: 'x', roles: ['customer'], status: 'active', password_changed_at: null },
    { _id: ids.clerkD, login_phone: '+237690000205', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
  ]);
  await CustomerModel.create([
    { _id: ids.buyer, user_id: ids.buyerUser, name: 'Buyer', phone: '+237690000204' },
    { user_id: ids.clerkA, name: 'Clerk Alice', phone: '+237690000202' },
  ]);
  await VendorModel.create([{ _id: ids.vendor, user_id: ids.owner, display_name: 'Scope Vendor', phone: '+237690000201', kind: 'seller' }]);
  await VendorModel.collection.updateOne({ _id: ids.vendor }, { $set: { business_addresses: [address(ids.addrA, 'Shop A'), address(ids.addrB, 'Shop B')] } });
  await StoreModel.create([{ vendor_id: ids.vendor, name: 'Verify Scope Shop', slug: 'verify-team-scope-shop' }]);
  // The seller free tier, so a product create's plan check (`entitlementService`) resolves.
  await PricingPlanModel.create([{
    role: 'vendor', code: 'starter', name: 'Verify Starter', price: 0, currency: 'XAF',
    term_days: null, credit_allowance: 0, max_active_products: null, max_storage_bytes: 1_000_000,
    commission_percent: 5, max_unterminated_shipments: null, live_tracking_enabled: true, is_active: true,
  }]);
  await TeamRoleModel.create([{
    _id: ids.refundRole, business_type: 'vendor', business_id: ids.vendor, name: 'Refunds', name_key: 'refunds',
    description: null, permissions: ['orders.refund'], created_by_user_id: ids.owner,
  }]);
  await TeamMemberModel.create([
    teamRow(ids.rowA, ids.clerkA, ids.addrA, [
      { kind: 'preset', key: 'order_handler' }, { kind: 'preset', key: 'catalog_editor' }, { kind: 'custom', role_id: ids.refundRole },
    ]),
    teamRow(ids.rowB, ids.clerkB, ids.addrB, [{ kind: 'preset', key: 'order_handler' }]),
    // A catalog editor limited to ONE agency depot (O-9's depot case).
    {
      ...teamRow(ids.rowD, ids.clerkD, ids.addrA, [{ kind: 'preset', key: 'catalog_editor' }]),
      scope: { all: false, locations: [{ kind: 'agency_depot', id: ids.depot, agency_id: ids.agency }], include_unlocated: false },
    },
  ]);
  // The agency warehousing this shop's stock: storage-based fulfilment on, one depot.
  await DeliveryAgencyModel.collection.insertOne({
    _id: ids.agency, user_id: new Types.ObjectId(), display_name: 'Verify Scope Agency', status: 'active',
    policies: { pricing: { storage_based: { enabled: true }, pickup_based: { enabled: true } } },
  } as never);
  await AgencyMagazinModel.collection.insertOne({
    agency_id: ids.agency, name: 'Verify Scope Magazin',
    headquarters_addresses: [{ _id: ids.depot, label: 'Depot One', address_description: 'Depot One, Douala' }],
  } as never);
  await ProductModel.collection.insertMany([product(ids.pA, 'Product at A', ids.addrA), product(ids.pB, 'Product at B', ids.addrB)]);

  const a1 = line(ids.addrA); const b1 = line(ids.addrB);
  const a2 = line(ids.addrA); const b2 = line(ids.addrB);
  const bOnly = line(ids.addrB); const aOld = line(ids.addrA);
  const oa = line(ids.addrA); const ob = line(ids.addrB);
  const ca = line(ids.addrA); const cb = line(ids.addrB);
  await OrderModel.collection.insertMany([
    order(ids.mixed, [a1, b1], [{ _id: ids.partA, at: ids.addrA, items: [a1] }, { _id: ids.partB, at: ids.addrB, items: [b1] }]),
    order(ids.mixed2, [a2, b2], [{ _id: ids.part2A, at: ids.addrA, items: [a2] }, { _id: ids.part2B, at: ids.addrB, items: [b2] }]),
    order(ids.onlyB, [bOnly], [{ _id: new Types.ObjectId(), at: ids.addrB, items: [bOnly] }]),
    order(ids.oldA, [aOld], null), // created "before parts": no location_parts at all
    order(ids.ownerOrder, [oa, ob], [{ _id: ids.partOA, at: ids.addrA, items: [oa] }, { _id: ids.partOB, at: ids.addrB, items: [ob] }]),
    order(ids.ownerCancel, [ca, cb], [{ _id: new Types.ObjectId(), at: ids.addrA, items: [ca] }, { _id: new Types.ObjectId(), at: ids.addrB, items: [cb] }]),
  ] as never[]);
}

// ── The suite ────────────────────────────────────────────────────────────────

async function run(): Promise<void> {
  const owner = tokenFor(ids.owner);
  const clerkA = tokenFor(ids.clerkA, ids.rowA);
  const clerkB = tokenFor(ids.clerkB, ids.rowB);

  console.log('\n▶ 1. Products: a clerk at A never reaches B\'s');

  const listA = await call('GET', '/api/vendor/products?limit=50', clerkA);
  const listIds = (listA.body.data ?? []).map((p: any) => String(p.id));
  await assert(`clerk A lists A's product and not B's (${show(listA)})`, () =>
    listA.status === 200 && listIds.includes(String(ids.pA)) && !listIds.includes(String(ids.pB)) && listA.body.meta?.total === 1);
  const getB = await call('GET', `/api/vendor/products/${ids.pB}`, clerkA);
  await assert(`GET B's product → 404 CATALOG_PRODUCT_NOT_FOUND (${show(getB)})`, () =>
    getB.status === 404 && codeOf(getB) === 'CATALOG_PRODUCT_NOT_FOUND');
  const patchB = await call('PATCH', `/api/vendor/products/${ids.pB}`, clerkA, { title: 'Hijacked' });
  await assert(`PATCH B's product → 404, and nothing was written (${show(patchB)})`, async () =>
    patchB.status === 404 && (await ProductModel.findById(ids.pB).lean())?.title === 'Product at B');
  const archiveB = await call('DELETE', `/api/vendor/products/${ids.pB}`, clerkA);
  await assert(`archive B's product → 404 (${show(archiveB)})`, () => archiveB.status === 404);
  const variantsB = await call('GET', `/api/vendor/products/${ids.pB}/variants`, clerkA);
  await assert(`B's variants (a :id sub-route) → 404 (${show(variantsB)})`, () => variantsB.status === 404);
  const getA = await call('GET', `/api/vendor/products/${ids.pA}`, clerkA);
  await assert(`GET A's product → 200 (${show(getA)})`, () => getA.status === 200);
  const moveA = await call('PATCH', `/api/vendor/products/${ids.pA}`, clerkA, {
    delivery: { pickupLocation: { source: 'vendor_address', vendorAddressId: String(ids.addrB) } },
  });
  await assert(`moving A's product to B → 422 TEAM_LOCATION_UNKNOWN (${show(moveA)})`, async () =>
    moveA.status === 422 && codeOf(moveA) === 'TEAM_LOCATION_UNKNOWN'
    && String((await ProductModel.findById(ids.pA).lean())?.delivery?.pickup_location?.vendor_address_id) === String(ids.addrA));
  const bulk = await call('POST', '/api/vendor/products/bulk/archive', clerkA, { productIds: [String(ids.pB)] });
  await assert(`bulk archive naming B's product: 0 archived, reported as not found (${show(bulk)})`, async () =>
    bulk.status === 200 && bulk.body.data?.success === 0 && bulk.body.data?.failed === 1
    && (await ProductModel.findById(ids.pB).lean())?.status === 'draft');
  const ownerList = await call('GET', '/api/vendor/products?limit=50', owner);
  await assert(`the owner lists both (${show(ownerList)})`, () => ownerList.status === 200 && ownerList.body.meta?.total === 2);

  console.log('\n▶ 2. Orders: a mixed order is visible, only part A is the clerk\'s');

  const orders = await call('GET', '/api/vendor/orders?limit=50', clerkA);
  const orderIds = (orders.body.data ?? []).map((o: any) => String(o.id));
  await assert(`clerk A lists the mixed orders and the old A order, not the B-only one (${show(orders)})`, () =>
    orders.status === 200 && orderIds.includes(String(ids.mixed)) && orderIds.includes(String(ids.oldA))
    && !orderIds.includes(String(ids.onlyB)) && orders.body.meta?.total === 5);
  await assert('…each list row carries locationParts; the old order one implicit part', () => {
    const old = (orders.body.data ?? []).find((o: any) => String(o.id) === String(ids.oldA));
    const mixed = (orders.body.data ?? []).find((o: any) => String(o.id) === String(ids.mixed));
    return old?.locationParts?.length === 1 && old.locationParts[0].implicit === true
      && mixed?.locationParts?.length === 2;
  });
  const onlyB = await call('GET', `/api/vendor/orders/${ids.onlyB}`, clerkA);
  await assert(`GET the B-only order → 404 ORDER_NOT_FOUND (${show(onlyB)})`, () => onlyB.status === 404 && codeOf(onlyB) === 'ORDER_NOT_FOUND');
  const onlyBTimeline = await call('GET', `/api/vendor/orders/${ids.onlyB}/timeline`, clerkA);
  await assert(`…and its timeline (any /orders/:id route) → 404 (${show(onlyBTimeline)})`, () => onlyBTimeline.status === 404);
  const mixed = await call('GET', `/api/vendor/orders/${ids.mixed}`, clerkA);
  const parts = (mixed.body.data?.locationParts ?? []) as any[];
  await assert(`GET the mixed order → 200, two parts, A in scope, B not, with labels (${show(mixed)})`, () =>
    mixed.status === 200 && parts.length === 2
    && parts.find((p) => p.id === String(ids.partA))?.inScope === true
    && parts.find((p) => p.id === String(ids.partB))?.inScope === false
    && parts.find((p) => p.id === String(ids.partA))?.location?.label === 'Shop A');

  const cancel = await call('PATCH', `/api/vendor/orders/${ids.mixed}/status`, clerkA, { status: 'cancelled' });
  await assert(`cancel → 403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS (${show(cancel)})`, () =>
    cancel.status === 403 && codeOf(cancel) === 'ORDER_CANCEL_NEEDS_ALL_LOCATIONS');
  const whole = await call('PATCH', `/api/vendor/orders/${ids.mixed}/status`, clerkA, { status: 'processing' });
  await assert(`whole-order confirm → 403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS (${show(whole)})`, () =>
    whole.status === 403 && codeOf(whole) === 'ORDER_CANCEL_NEEDS_ALL_LOCATIONS');
  const refund = await call('POST', `/api/vendor/orders/${ids.mixed}/refund`, clerkA, {});
  await assert(`refund (whole-order, O-5) → 403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS (${show(refund)})`, () =>
    refund.status === 403 && codeOf(refund) === 'ORDER_CANCEL_NEEDS_ALL_LOCATIONS');
  const wrongPart = await call('POST', `/api/vendor/orders/${ids.mixed}/parts/${ids.partB}/confirm`, clerkA);
  await assert(`confirming part B → 404 ORDER_PART_NOT_FOUND (${show(wrongPart)})`, () =>
    wrongPart.status === 404 && codeOf(wrongPart) === 'ORDER_PART_NOT_FOUND');
  const confirmA = await call('POST', `/api/vendor/orders/${ids.mixed}/parts/${ids.partA}/confirm`, clerkA);
  await assert(`confirming part A → 200, advanced false, the order still pending (${show(confirmA)})`, async () => {
    const doc = await OrderModel.findById(ids.mixed).lean();
    const pA = doc?.location_parts?.find((p) => String(p._id) === String(ids.partA));
    return confirmA.status === 200 && confirmA.body.data?.advanced === false && doc?.fulfillment_status === 'pending'
      && pA?.status === 'confirmed' && String(pA?.decided_by_user_id) === String(ids.clerkA);
  });
  const again = await call('POST', `/api/vendor/orders/${ids.mixed}/parts/${ids.partA}/confirm`, clerkA);
  await assert(`confirming part A again → 409 ORDER_PART_ALREADY_DECIDED (${show(again)})`, () =>
    again.status === 409 && codeOf(again) === 'ORDER_PART_ALREADY_DECIDED');

  console.log('\n▶ 3. The last part\'s confirm moves the order on');

  const confirmB = await call('POST', `/api/vendor/orders/${ids.mixed}/parts/${ids.partB}/confirm`, clerkB);
  await assert(`clerk B confirms part B → 200, advanced true, the order is processing (${show(confirmB)})`, async () => {
    const doc = await OrderModel.findById(ids.mixed).lean();
    return confirmB.status === 200 && confirmB.body.data?.advanced === true && doc?.fulfillment_status === 'processing'
      && (doc?.location_parts ?? []).every((p) => p.status === 'confirmed');
  });

  console.log('\n▶ 4. Cannot fulfil records and publishes');

  const published: any[] = [];
  eventBus.subscribe('order.part_cannot_fulfil', async (event) => { published.push(event.payload); }, 'verify-team-scope');
  const cannot = await call('POST', `/api/vendor/orders/${ids.mixed2}/parts/${ids.part2A}/cannot-fulfil`, clerkA, { reason: 'Out of stock at shop A' });
  for (let i = 0; i < 20 && published.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
  await assert(`cannot-fulfil part A → 200, the part is cannot_fulfil with the reason, the order stays pending (${show(cannot)})`, async () => {
    const doc = await OrderModel.findById(ids.mixed2).lean();
    const p = doc?.location_parts?.find((x) => String(x._id) === String(ids.part2A));
    return cannot.status === 200 && p?.status === 'cannot_fulfil' && p?.reason === 'Out of stock at shop A'
      && doc?.fulfillment_status === 'pending';
  });
  await assert('…and order.part_cannot_fulfil was published with { orderId, vendorId, partId, location, reason, decidedByUserId }', () =>
    published.length === 1 && published[0].orderId === String(ids.mixed2) && published[0].vendorId === String(ids.vendor)
    && published[0].partId === String(ids.part2A) && published[0].location?.kind === 'vendor_address'
    && published[0].reason === 'Out of stock at shop A' && published[0].decidedByUserId === String(ids.clerkA));
  const cannotAgain = await call('POST', `/api/vendor/orders/${ids.mixed2}/parts/${ids.part2A}/confirm`, clerkA);
  await assert(`a part already answered cannot be confirmed → 409 (${show(cannotAgain)})`, () => cannotAgain.status === 409);

  console.log('\n▶ 5. Deleting a location someone is limited to is refused');

  const vendorDoc = await VendorModel.findById(ids.vendor).lean();
  const del = await call('PATCH', '/api/vendor/profile', owner, {
    version: vendorDoc?.version ?? 0,
    business_addresses: [{ _id: String(ids.addrB), label: 'Shop B', address_line1: 'Shop B street 1', address_line2: null, city: 'Douala', state: null, geo: null }],
  });
  await assert(`removing address A → 409 TEAM_LOCATION_IN_USE naming the clerk (${show(del)})`, async () =>
    del.status === 409 && codeOf(del) === 'TEAM_LOCATION_IN_USE'
    && Array.isArray(del.body.error?.details?.members) && del.body.error!.details!.members.includes('Clerk Alice')
    && ((await VendorModel.findById(ids.vendor).lean())?.business_addresses ?? []).length === 2);

  console.log('\n▶ 6. The owner\'s flows are unchanged');

  const ownerOrders = await call('GET', '/api/vendor/orders?limit=50', owner);
  await assert(`the owner lists every order (${show(ownerOrders)})`, () => ownerOrders.status === 200 && ownerOrders.body.meta?.total === 6);
  const ownerDetail = await call('GET', `/api/vendor/orders/${ids.onlyB}`, owner);
  await assert(`the owner reads any order; every part inScope (${show(ownerDetail)})`, () =>
    ownerDetail.status === 200 && (ownerDetail.body.data?.locationParts ?? []).every((p: any) => p.inScope === true));
  const ownerConfirm = await call('PATCH', `/api/vendor/orders/${ids.ownerOrder}/status`, owner, { status: 'processing' });
  await assert(`the owner's whole-order confirm → processing, and EVERY pending part confirmed in the same write (${show(ownerConfirm)})`, async () => {
    const doc = await OrderModel.findById(ids.ownerOrder).lean();
    return ownerConfirm.status === 200 && doc?.fulfillment_status === 'processing'
      && (doc?.location_parts ?? []).every((p) => p.status === 'confirmed' && String(p.decided_by_user_id) === String(ids.owner));
  });
  const ownerOld = await call('PATCH', `/api/vendor/orders/${ids.oldA}/status`, owner, { status: 'processing' });
  await assert(`an order with no parts (pre-WP-6) still confirms for the owner (${show(ownerOld)})`, async () =>
    ownerOld.status === 200 && (await OrderModel.findById(ids.oldA).lean())?.fulfillment_status === 'processing');
  const ownerCancel = await call('PATCH', `/api/vendor/orders/${ids.ownerCancel}/status`, owner, { status: 'cancelled' });
  await assert(`the owner cancels a mixed order (${show(ownerCancel)})`, async () =>
    ownerCancel.status === 200 && (await OrderModel.findById(ids.ownerCancel).lean())?.fulfillment_status === 'cancelled');

  console.log('\n▶ 6b. Cannot fulfil after payment (TEAM-ACCOUNTS-PLAN § 2.4 D-1)');

  // Payment moved these orders to processing and confirmed every part with nobody's name on it
  // (`confirmPendingPartsInPlace(…, null)`); part B of the paid order was then confirmed by a
  // PERSON. Inserted here and deleted at the end of the section, so the counts and the paid-sales
  // rollups the other sections read are untouched.
  const paidId = new Types.ObjectId(); const shippedId = new Types.ObjectId();
  const paidPartA = new Types.ObjectId(); const paidPartB = new Types.ObjectId(); const shippedPartA = new Types.ObjectId();
  const pa = line(ids.addrA); const pb = line(ids.addrB); const sa = line(ids.addrA);
  const paidAt = new Date(Date.now() - 60_000);
  const asPaid = (o: ReturnType<typeof order>, status: string) => ({
    ...o, payment_method: 'mobile_money', payment_status: 'paid', fulfillment_status: status,
    location_parts: (o.location_parts ?? []).map((p) => ({ ...p, status: 'confirmed', decided_at: paidAt, decided_by_user_id: null })),
  });
  const paid = asPaid(order(paidId, [pa, pb], [{ _id: paidPartA, at: ids.addrA, items: [pa] }, { _id: paidPartB, at: ids.addrB, items: [pb] }]), 'processing');
  paid.location_parts[1] = { ...paid.location_parts[1], decided_by_user_id: ids.clerkB } as never;
  await OrderModel.collection.insertMany([
    paid,
    asPaid(order(shippedId, [sa], [{ _id: shippedPartA, at: ids.addrA, items: [sa] }]), 'shipped'),
  ] as never[]);

  published.length = 0;
  const afterPay = await call('POST', `/api/vendor/orders/${paidId}/parts/${paidPartA}/cannot-fulfil`, clerkA, { reason: 'Last one broke' });
  for (let i = 0; i < 20 && published.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
  await assert(`a part the SYSTEM confirmed at payment can still be declined → 200; the order stays processing (${show(afterPay)})`, async () => {
    const doc = await OrderModel.findById(paidId).lean();
    const p = doc?.location_parts?.find((x) => String(x._id) === String(paidPartA));
    return afterPay.status === 200 && p?.status === 'cannot_fulfil' && p?.reason === 'Last one broke'
      && String(p?.decided_by_user_id) === String(ids.clerkA) && doc?.fulfillment_status === 'processing'
      && doc?.payment_status === 'paid';
  });
  await assert('…and the owner\'s alert is published exactly as for an unpaid order', () =>
    published.length === 1 && published[0].orderId === String(paidId) && published[0].partId === String(paidPartA)
    && published[0].reason === 'Last one broke' && published[0].decidedByUserId === String(ids.clerkA));
  const afterPayAgain = await call('POST', `/api/vendor/orders/${paidId}/parts/${paidPartA}/cannot-fulfil`, clerkA, { reason: 'Again' });
  await assert(`declining it a second time → 409 ORDER_PART_ALREADY_DECIDED (${show(afterPayAgain)})`, () =>
    afterPayAgain.status === 409 && codeOf(afterPayAgain) === 'ORDER_PART_ALREADY_DECIDED');
  const byPerson = await call('POST', `/api/vendor/orders/${paidId}/parts/${paidPartB}/cannot-fulfil`, clerkB, { reason: 'Changed my mind' });
  await assert(`a part a PERSON confirmed stays final → 409, untouched (${show(byPerson)})`, async () => {
    const p = (await OrderModel.findById(paidId).lean())?.location_parts?.find((x) => String(x._id) === String(paidPartB));
    return byPerson.status === 409 && codeOf(byPerson) === 'ORDER_PART_ALREADY_DECIDED' && p?.status === 'confirmed';
  });
  const shipped = await call('POST', `/api/vendor/orders/${shippedId}/parts/${shippedPartA}/cannot-fulfil`, clerkA, { reason: 'Too late' });
  await assert(`once the order has shipped, a system-confirmed part is final → 409, untouched (${show(shipped)})`, async () => {
    const p = (await OrderModel.findById(shippedId).lean())?.location_parts?.find((x) => String(x._id) === String(shippedPartA));
    return shipped.status === 409 && codeOf(shipped) === 'ORDER_PART_ALREADY_DECIDED' && p?.status === 'confirmed';
  });
  await OrderModel.collection.deleteMany({ _id: { $in: [paidId, shippedId] } });

  console.log('\n▶ 7. A limited member\'s new draft starts at their location (owner decision O-9)');

  const draftBody = (title: string) => ({ type: 'physical', title, description: `${title} description`, category: 'Verify Scope Kitchen' });
  const clerkDraft = await call('POST', '/api/vendor/products', clerkA, draftBody('Clerk A draft'));
  const clerkDraftId = String(clerkDraft.body.data?.id ?? '');
  await assert(`clerk A creates a physical draft → 201, collected from address A (${show(clerkDraft)})`, async () => {
    const doc = await ProductModel.findById(clerkDraftId).lean();
    return clerkDraft.status === 201 && doc?.status === 'draft'
      && doc?.delivery?.pickup_location?.source === 'vendor_address'
      && String(doc?.delivery?.pickup_location?.vendor_address_id) === String(ids.addrA)
      && (doc?.delivery?.agency_id ?? null) === null;
  });
  const seeDraft = await call('GET', `/api/vendor/products/${clerkDraftId}`, clerkA);
  const listAfter = await call('GET', '/api/vendor/products?limit=50', clerkA);
  await assert(`…and still sees it: detail 200, and it is in their list (${show(seeDraft)})`, () =>
    seeDraft.status === 200 && (listAfter.body.data ?? []).some((p: any) => String(p.id) === clerkDraftId));
  const clerkBList = await call('GET', '/api/vendor/products?limit=50', clerkB);
  await assert('…while the clerk at B does not see it', () =>
    !(clerkBList.body.data ?? []).some((p: any) => String(p.id) === clerkDraftId));

  const depotDraft = await call('POST', '/api/vendor/products', depotClerk(), draftBody('Depot clerk draft'));
  const depotDraftId = String(depotDraft.body.data?.id ?? '');
  await assert(`a depot clerk's draft → agency_storage at THEIR depot, the depot's agency as the product's (${show(depotDraft)})`, async () => {
    const doc = await ProductModel.findById(depotDraftId).lean();
    return depotDraft.status === 201 && doc?.delivery?.pickup_location?.source === 'agency_storage'
      && String(doc?.delivery?.pickup_location?.agency_address_id) === String(ids.depot)
      && String(doc?.delivery?.agency_id) === String(ids.agency);
  });
  const depotSees = await call('GET', `/api/vendor/products/${depotDraftId}`, depotClerk());
  await assert(`…and the depot clerk still sees it (${show(depotSees)})`, () => depotSees.status === 200);

  const ownerDraft = await call('POST', '/api/vendor/products', owner, draftBody('Owner draft'));
  await assert(`the owner's draft is unchanged: no pickup (${show(ownerDraft)})`, async () => {
    const doc = await ProductModel.findById(String(ownerDraft.body.data?.id ?? '')).lean();
    return ownerDraft.status === 201 && !doc?.delivery?.pickup_location;
  });
}

const depotClerk = (): string => tokenFor(ids.clerkD, ids.rowD);

// ── WP-8: per-location reviews, customers, analytics ─────────────────────────

function tokenAs(role: 'vendor' | 'agency', userId: Types.ObjectId, tm?: Types.ObjectId): string {
  const payload: Record<string, unknown> = { userId: String(userId), role, auth_time: Math.floor(Date.now() / 1000) };
  if (tm) payload.tm = String(tm);
  return jwt.sign(payload, process.env.JWT_SECRET as string, { expiresIn: 600 });
}

const wp8 = {
  insightUser: new Types.ObjectId(), insightRow: new Types.ObjectId(), insightRole: new Types.ObjectId(),
  accUser: new Types.ObjectId(), accRow: new Types.ObjectId(),
  accMoneyUser: new Types.ObjectId(), accMoneyRow: new Types.ObjectId(), moneyRole: new Types.ObjectId(),
  agencyOwner: new Types.ObjectId(), agencyStaffUser: new Types.ObjectId(), agencyStaffRow: new Types.ObjectId(),
  buyer2User: new Types.ObjectId(), buyer2: new Types.ObjectId(),
  oA: new Types.ObjectId(), oB: new Types.ObjectId(), oAToday: new Types.ObjectId(),
  // O-16 / O-17: an "online & services"-only member, a booking, and a refund on A's order.
  onlineUser: new Types.ObjectId(), onlineRow: new Types.ObjectId(),
  booking: new Types.ObjectId(), refundRequest: new Types.ObjectId(),
};

async function seedInsights(): Promise<{ yesterday: string; today: string }> {
  for (const model of [ReviewModel, VendorCustomerModel, EarningsAllocationModel, VendorLocationSalesDailyModel]) {
    await (model as unknown as typeof UserModel).createCollection();
    await (model as unknown as typeof UserModel).syncIndexes();
  }
  await UserModel.collection.insertMany([
    { _id: wp8.insightUser, login_phone: '+237690000211', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: wp8.accUser, login_phone: '+237690000212', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: wp8.accMoneyUser, login_phone: '+237690000213', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: wp8.agencyOwner, login_phone: '+237690000214', password_hash: 'x', roles: ['agency'], status: 'active', password_changed_at: null },
    { _id: wp8.agencyStaffUser, login_phone: '+237690000215', password_hash: 'x', roles: [], status: 'active', password_changed_at: null },
    { _id: wp8.buyer2User, login_phone: '+237690000216', password_hash: 'x', roles: ['customer'], status: 'active', password_changed_at: null },
  ]);
  await CustomerModel.create([{ _id: wp8.buyer2, user_id: wp8.buyer2User, name: 'Buyer at B', phone: '+237690000216' }]);
  // The agency gets a real owner, so its owner session resolves.
  await DeliveryAgencyModel.collection.updateOne({ _id: ids.agency }, { $set: { user_id: wp8.agencyOwner } });
  await TeamRoleModel.create([
    {
      _id: wp8.insightRole, business_type: 'vendor', business_id: ids.vendor, name: 'Insights', name_key: 'insights',
      description: null, permissions: ['reviews.reply', 'customers.read', 'customers.manage', 'analytics.read'], created_by_user_id: ids.owner,
    },
    {
      _id: wp8.moneyRole, business_type: 'vendor', business_id: ids.vendor, name: 'Money', name_key: 'money',
      description: null, permissions: ['money.read'], created_by_user_id: ids.owner,
    },
  ]);
  const all = { all: true, locations: [], include_unlocated: true };
  await TeamMemberModel.create([
    teamRow(wp8.insightRow, wp8.insightUser, ids.addrA, [{ kind: 'custom', role_id: wp8.insightRole }]),
    { ...teamRow(wp8.accRow, wp8.accUser, ids.addrA, [{ kind: 'preset', key: 'accountant' }]), scope: all },
    { ...teamRow(wp8.accMoneyRow, wp8.accMoneyUser, ids.addrA, [{ kind: 'preset', key: 'accountant' }, { kind: 'custom', role_id: wp8.moneyRole }]), scope: all },
    {
      ...teamRow(wp8.agencyStaffRow, wp8.agencyStaffUser, ids.addrA, [{ kind: 'preset', key: 'accountant' }]),
      business_type: 'agency', business_id: ids.agency, scope: all,
    },
  ]);

  // Reviews: two published on A's product (5★, 2★), one unpublished on A, one published on B.
  const review = (productId: Types.ObjectId, rating: number, status: 'published' | 'unpublished') => ({
    subject_type: 'product', subject_id: productId, author_user_id: new Types.ObjectId(), author_role: 'customer',
    rating, title: `Rated ${rating}`, body: null, status, published_at: new Date(), moderation: null,
    order_id: new Types.ObjectId(), shipment_id: null, target_product_id: productId, target_agent_id: null,
    target_agency_id: null, target_listing_id: null, target_vendor_id: ids.vendor, deletedAt: null,
    createdAt: new Date(), updatedAt: new Date(),
  });
  await ReviewModel.collection.insertMany([
    review(ids.pA, 5, 'published'), review(ids.pA, 2, 'published'), review(ids.pA, 1, 'unpublished'), review(ids.pB, 4, 'published'),
  ]);

  // Paid prepaid orders: A for the buyer (yesterday + today), B only for buyer2 (yesterday).
  const paid = (o: ReturnType<typeof order>, customer: Types.ObjectId, at: Date) => ({
    ...o, customer_id: customer, payment_method: 'mobile_money', payment_status: 'paid', created_at: at,
  });
  const yesterdayAt = new Date(Date.now() - 86_400_000);
  const lineA = { ...line(ids.addrA), price: 2_000, quantity: 2 };
  const lineB = { ...line(ids.addrB), price: 7_000, quantity: 1 };
  const lineAToday = { ...line(ids.addrA), price: 500, quantity: 1 };
  await OrderModel.collection.insertMany([
    paid(order(wp8.oA, [lineA], [{ _id: new Types.ObjectId(), at: ids.addrA, items: [lineA] }]), ids.buyer, yesterdayAt),
    paid(order(wp8.oB, [lineB], [{ _id: new Types.ObjectId(), at: ids.addrB, items: [lineB] }]), wp8.buyer2, yesterdayAt),
    paid(order(wp8.oAToday, [lineAToday], [{ _id: new Types.ObjectId(), at: ids.addrA, items: [lineAToday] }]), ids.buyer, new Date()),
  ] as never[]);
  await VendorCustomerModel.collection.insertMany([
    { vendor_id: ids.vendor, customer_id: ids.buyer, display_name_override: null, flag_ids: [], source: 'order', order_count: 8, total_spent: 4_500, last_order_at: new Date(), deletedAt: null, created_at: new Date(), updated_at: new Date() },
    { vendor_id: ids.vendor, customer_id: wp8.buyer2, display_name_override: null, flag_ids: [], source: 'order', order_count: 1, total_spent: 7_000, last_order_at: yesterdayAt, deletedAt: null, created_at: new Date(), updated_at: new Date() },
  ]);
  // The allocations the earnings split would have written: vendor net + platform commission (10%).
  const allocation = (orderId: Types.ObjectId, gross: number, beneficiary: 'vendor' | 'platform', at: Date) => ({
    source_type: 'order', source_id: orderId, beneficiary_type: beneficiary, beneficiary_id: beneficiary === 'vendor' ? ids.vendor : null,
    gross_snapshot: gross, commission_percent_snapshot: 10, amount: beneficiary === 'vendor' ? gross * 0.9 : gross * 0.1,
    clawed_amount: 0, currency: 'XAF', status: 'held', requires_cash_settlement: false, created_at: at, updated_at: at,
  });
  await EarningsAllocationModel.collection.insertMany([
    allocation(wp8.oA, 4_000, 'vendor', yesterdayAt), allocation(wp8.oA, 4_000, 'platform', yesterdayAt),
    allocation(wp8.oB, 7_000, 'vendor', yesterdayAt), allocation(wp8.oB, 7_000, 'platform', yesterdayAt),
    allocation(wp8.oAToday, 500, 'vendor', new Date()), allocation(wp8.oAToday, 500, 'platform', new Date()),
    // O-16: a service booking paid yesterday (15000), on "online & services".
    { ...allocation(wp8.booking, 15_000, 'vendor', yesterdayAt), source_type: 'booking' },
    { ...allocation(wp8.booking, 15_000, 'platform', yesterdayAt), source_type: 'booking' },
  ]);
  // O-17: 1800 refunded yesterday on A's order, 1500 of it goods (the request's attribution) —
  // only the goods come off A's sales.
  await RefundRequestModel.collection.insertOne({
    _id: wp8.refundRequest, source_kind: 'order', source_id: wp8.oA, vendor_id: ids.vendor, customer_id: ids.buyer,
    reason_kind: 'return', attribution: { goods: 1_500, delivery: 300 }, gross_amount: 1_800, net_amount: 1_800,
    currency: 'XAF', status: 'completed', completed_at: yesterdayAt,
  } as never);
  await RefundTransactionModel.collection.insertOne({
    orderId: wp8.oA, bookingId: null, vendorId: ids.vendor, userId: ids.buyerUser, refundAmount: 1_800, currency: 'XAF',
    status: 'completed', refundRequestId: wp8.refundRequest, initiatedBy: ids.owner, initiatedByRole: 'vendor',
    completedAt: yesterdayAt, createdAt: yesterdayAt, updatedAt: yesterdayAt,
  } as never);
  await UserModel.collection.insertOne({ _id: wp8.onlineUser, login_phone: '+237690000217', password_hash: 'x', roles: [], status: 'active', password_changed_at: null } as never);
  await TeamMemberModel.create([{
    ...teamRow(wp8.onlineRow, wp8.onlineUser, ids.addrA, [{ kind: 'custom', role_id: wp8.insightRole }]),
    scope: { all: false, locations: [], include_unlocated: true },
  }]);
  const today = localDay(new Date(), 'Africa/Douala');
  return { yesterday: addDays(today, -1), today };
}

const MONEY_KEYS = ['netRevenue', 'commission', 'bargainFee', 'deliveryFee', 'codFee', 'netEarnings', 'adjustments', 'netFormula'];
const moneyKeysIn = (value: unknown): string[] => MONEY_KEYS.filter((k) => JSON.stringify(value).includes(`"${k}"`));

async function runInsights(): Promise<void> {
  const { yesterday, today } = await seedInsights();
  const owner = tokenAs('vendor', ids.owner);
  const clerk = tokenAs('vendor', wp8.insightUser, wp8.insightRow);
  const accountant = tokenAs('vendor', wp8.accUser, wp8.accRow);
  const accountantMoney = tokenAs('vendor', wp8.accMoneyUser, wp8.accMoneyRow);

  console.log('\n▶ 8. (WP-8) Product reviews: a member at A sees only A\'s');

  const revA = await call('GET', '/api/vendor/product-reviews', clerk);
  const revIds = (revA.body.data ?? []).map((r: any) => r.productId);
  await assert(`the member at A lists the 2 PUBLISHED reviews of A's product, none of B's (${show(revA)})`, () =>
    revA.status === 200 && revA.body.meta?.total === 2 && revIds.every((p: string) => p === String(ids.pA))
    && revA.body.data[0].productTitle === 'Product at A');
  await assert('…and no row carries any author identity', () =>
    !/author|userId|customer/i.test(JSON.stringify(revA.body.data)));
  const rev5 = await call('GET', '/api/vendor/product-reviews?rating=5', clerk);
  await assert(`?rating=5 narrows to one (${show(rev5)})`, () => rev5.status === 200 && rev5.body.meta?.total === 1 && rev5.body.data[0].rating === 5);
  const revB = await call('GET', `/api/vendor/product-reviews?productId=${ids.pB}`, clerk);
  await assert(`?productId=<B's product> → an empty page, not a 404 (${show(revB)})`, () => revB.status === 200 && revB.body.meta?.total === 0);
  const revOwner = await call('GET', '/api/vendor/product-reviews', owner);
  await assert(`the owner sees all 3 published reviews, never the unpublished one (${show(revOwner)})`, () =>
    revOwner.status === 200 && revOwner.body.meta?.total === 3 && !(revOwner.body.data ?? []).some((r: any) => r.rating === 1));
  const revNoPerm = await call('GET', '/api/vendor/product-reviews', accountant);
  await assert(`a member without reviews.reply → 403 AUTH_TEAM_PERMISSION_FORBIDDEN (${show(revNoPerm)})`, () =>
    revNoPerm.status === 403 && codeOf(revNoPerm) === 'AUTH_TEAM_PERMISSION_FORBIDDEN');

  console.log('\n▶ 9. (WP-8) Customers: computed from A\'s orders');

  const custs = await call('GET', '/api/vendor/customers?limit=50', clerk);
  const buyerRow = (custs.body.data ?? []).find((c: any) => c.customerId === String(ids.buyer));
  await assert(`the member at A lists the buyer and not the B-only buyer (${show(custs)})`, () =>
    custs.status === 200 && custs.body.meta?.total === 1 && !!buyerRow
    && !(custs.body.data ?? []).some((c: any) => c.customerId === String(wp8.buyer2)));
  await assert('…with totals of A\'s items of PAID orders only (2 × 2000 + 500), orders with an A item (7)', () =>
    buyerRow?.totalSpent === 4_500 && buyerRow?.orderCount === 7);
  const detailB = await call('GET', `/api/vendor/customers/${wp8.buyer2}`, clerk);
  await assert(`the B-only buyer's detail → 404 VENDOR_CUSTOMER_NOT_FOUND (${show(detailB)})`, () =>
    detailB.status === 404 && codeOf(detailB) === 'VENDOR_CUSTOMER_NOT_FOUND');
  const renameB = await call('PATCH', `/api/vendor/customers/${wp8.buyer2}/name`, clerk, { displayName: 'Hijacked' });
  await assert(`renaming the B-only buyer (customers.manage) → 404, nothing written (${show(renameB)})`, async () =>
    renameB.status === 404
    && (await VendorCustomerModel.findOne({ vendor_id: ids.vendor, customer_id: wp8.buyer2 }).lean())?.display_name_override === null);
  const renameA = await call('PATCH', `/api/vendor/customers/${ids.buyer}/name`, clerk, { displayName: 'Regular at A' });
  await assert(`renaming the A buyer → 200, and the detail answers with A's figures (${show(renameA)})`, () =>
    renameA.status === 200 && renameA.body.data?.displayName === 'Regular at A' && renameA.body.data?.totalSpent === 4_500);
  const ownerCusts = await call('GET', '/api/vendor/customers?limit=50', owner);
  await assert(`the owner keeps the vendor_customers summary: both buyers (${show(ownerCusts)})`, () =>
    ownerCusts.status === 200 && ownerCusts.body.meta?.total === 2
    && (ownerCusts.body.data ?? []).find((c: any) => c.customerId === String(wp8.buyer2))?.totalSpent === 7_000);

  console.log('\n▶ 10. (WP-8) Analytics: sales per location, net only with money.read on all locations');

  const pass = await analyticsAggregationWorker.runOnce();
  await assert(`the nightly pass ran and filled yesterday's per-location rows (${JSON.stringify(pass)})`, async () => {
    const rows = await VendorLocationSalesDailyModel.find({ vendor_id: ids.vendor, day: yesterday }).lean();
    const a = rows.find((r) => r.location_key === `va:${ids.addrA}`);
    const b = rows.find((r) => r.location_key === `va:${ids.addrB}`);
    const marker = await VendorLocationSalesDailyModel.findOne({ vendor_id: null, location_key: 'covered:v2:Africa/Douala', day: yesterday }).lean();
    return pass !== null && pass.failures === 0 && a?.gross_items_amount === 4_000 && a?.units === 2
      && b?.gross_items_amount === 7_000 && !!marker;
  });
  await assert('…with the O-17 refund\'s GOODS on A (1500 of 1800) and the O-16 booking on "online & services"', async () => {
    const rows = await VendorLocationSalesDailyModel.find({ vendor_id: ids.vendor, day: yesterday }).lean();
    const a = rows.find((r) => r.location_key === `va:${ids.addrA}`);
    const b = rows.find((r) => r.location_key === `va:${ids.addrB}`);
    const online = rows.find((r) => r.location_key === 'unlocated');
    return a?.refunded_amount === 1_500 && b?.refunded_amount === 0
      && online?.booking_amount === 15_000 && (online?.bookings ?? []).map(String).includes(String(wp8.booking));
  });
  const q = `from=${yesterday}&to=${today}`;
  const clerkSales = await call('GET', `/api/vendor/analytics/sales?${q}&breakdown=daily`, clerk);
  await assert(`the member at A: view location_sales, A's sales only — 4000 stored yesterday + 500 live today (${show(clerkSales)})`, () =>
    clerkSales.status === 200 && clerkSales.body.meta?.view === 'location_sales'
    && clerkSales.body.data?.totals?.grossSales === 4_500 && clerkSales.body.data?.totals?.orderCount === 2
    && clerkSales.body.data?.daily?.find((d: any) => d.date === yesterday)?.grossSales === 4_000);
  await assert('…and not one money field', () => moneyKeysIn(clerkSales.body).length === 0);
  await assert('(O-17) …refundedAmount 1500 and netSales 3000 (gross − refunded); no booking at A', () =>
    clerkSales.body.data?.totals?.refundedAmount === 1_500 && clerkSales.body.data?.totals?.netSales === 3_000
    && clerkSales.body.data?.daily?.find((d: any) => d.date === yesterday)?.refundedAmount === 1_500
    && clerkSales.body.data?.totals?.bookings?.count === 0);
  const online = tokenAs('vendor', wp8.onlineUser, wp8.onlineRow);
  const onlineDash = await call('GET', `/api/vendor/analytics/dashboard?${q}`, online);
  await assert(`(O-16) an "online & services" member sees the booking: 1, 15000, and none of A's or B's sales (${show(onlineDash)})`, () =>
    onlineDash.status === 200 && onlineDash.body.meta?.view === 'location_sales'
    && onlineDash.body.data?.bookings?.count === 1 && onlineDash.body.data?.bookings?.grossRevenue === 15_000
    && onlineDash.body.data?.sales?.grossSales === 0 && moneyKeysIn(onlineDash.body).length === 0);
  const clerkDash = await call('GET', `/api/vendor/analytics/dashboard?${q}`, clerk);
  await assert(`the member's dashboard: A's sales, no money (${show(clerkDash)})`, () =>
    clerkDash.status === 200 && clerkDash.body.data?.sales?.grossSales === 4_500 && moneyKeysIn(clerkDash.body).length === 0);

  const accSales = await call('GET', `/api/vendor/analytics/sales?${q}`, accountant);
  await assert(`the Accountant (all locations, no money.read): view sales, every location's gross (${show(accSales)})`, () =>
    accSales.status === 200 && accSales.body.meta?.view === 'sales' && accSales.body.data?.totals?.grossSales === 11_500);
  await assert('…and NO net (no netRevenue, commission, formula)', () => moneyKeysIn(accSales.body).length === 0);
  const accDash = await call('GET', `/api/vendor/analytics/dashboard?${q}`, accountant);
  await assert(`the Accountant's dashboard: no netEarnings / adjustments (${show(accDash)})`, () =>
    accDash.status === 200 && moneyKeysIn(accDash.body).length === 0 && accDash.body.data?.sales?.orderCount === 3);

  const accMoneySales = await call('GET', `/api/vendor/analytics/sales?${q}`, accountantMoney);
  await assert(`the Accountant WITH money.read: view full, the net is there (${show(accMoneySales)})`, () =>
    accMoneySales.status === 200 && accMoneySales.body.meta?.view === 'full'
    && accMoneySales.body.data?.totals?.netRevenue === 10_350 && accMoneySales.body.data?.totals?.commission === 1_150);
  const ownerSales = await call('GET', `/api/vendor/analytics/sales?${q}`, owner);
  await assert(`the owner: view full, same figures (${show(ownerSales)})`, () =>
    ownerSales.status === 200 && ownerSales.body.meta?.view === 'full' && ownerSales.body.data?.totals?.netRevenue === 10_350
    && typeof ownerSales.body.meta?.netFormula === 'string');

  console.log('\n▶ 11. (WP-8) Agency analytics: money parts only with money.read');

  const agencyStaff = tokenAs('agency', wp8.agencyStaffUser, wp8.agencyStaffRow);
  const agencyOwner = tokenAs('agency', wp8.agencyOwner);
  const staffAnalytics = await call('GET', `/api/agency/analytics?${q}`, agencyStaff);
  await assert(`an agency Accountant (analytics.read, no money.read) → 200, view activity (${show(staffAnalytics)})`, () =>
    staffAnalytics.status === 200 && staffAnalytics.body.meta?.view === 'activity'
    && typeof staffAnalytics.body.data?.deliveries?.delivered === 'number');
  await assert('…with no earnings, COD cash or payout figure', () => {
    const d = staffAnalytics.body.data ?? {};
    return d.cod === undefined && d.payouts === undefined && d.earnings?.agencyNet === undefined
      && d.earnings?.netEarnings === undefined && Object.keys(d.earnings ?? {}).join() === 'deliveriesCredited';
  });
  const ownerAnalytics = await call('GET', `/api/agency/analytics?${q}`, agencyOwner);
  await assert(`the agency owner → view full, COD and payouts present (${show(ownerAnalytics)})`, () =>
    ownerAnalytics.status === 200 && ownerAnalytics.body.meta?.view === 'full'
    && ownerAnalytics.body.data?.cod !== undefined && ownerAnalytics.body.data?.payouts !== undefined);
}

async function main(): Promise<void> {
  const uri = CLI_MONGO_URI ?? DEFAULT_URI;
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$|\?)/.test(uri)) {
    console.error('Refusing to run: verify:team-scope only runs against a LOCAL MongoDB (localhost / 127.0.0.1). It writes vendors, orders and team rows.');
    process.exit(1);
  }

  let server: http.Server | null = null;
  try {
    await mongoose.connect(uri, { dbName: DB_NAME });
    await mongoose.connection.dropDatabase();
    for (const model of [UserModel, CustomerModel, VendorModel, StoreModel, ProductModel, OrderModel, TeamMemberModel, TeamRoleModel]) {
      await (model as typeof UserModel).createCollection();
      await (model as typeof UserModel).syncIndexes();
    }
    await seed();

    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    await run();
    await runInsights();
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

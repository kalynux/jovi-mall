/**
 * test:team-insights — per-location reviews, customers and analytics (TEAM-ACCOUNTS-PLAN WP-8).
 * DB-free.
 *
 *   § 1  who sees what — `analyticsViewOf` / `holdsMoneyRead` for the owner, an all-locations
 *        member with and without `money.read`, a limited member (with `money.read` too)
 *   § 2  the money projection — dashboard and sales lose every net-money field and keep the sales
 *   § 3  where each item is — stored parts first, the item snapshot (primary-depot fallback) else
 *   § 4  the customer-from-orders reduction a limited member's customer list is built from
 *   § 5  the daily rollup keyed by location, dated by when the money arrived, and its reader merge
 *   § 5b bookings on "online & services" (O-16) and refunds subtracted per location (O-17)
 *   § 6  the agency analytics' money stripping (Q-3: no location filter there)
 *   § 7  ⛔ source scans — every listed controller applies the scope or the projection; the routes
 *        carry their declarations; NET_FORMULA and the money rollup are untouched (`git show HEAD`);
 *        the index migration mirrors the schemas and is registered above the catch-all
 *
 * ⚠ Imports only pure files and the index plan. Never `orders/order.service` or
 * `modules/payments` (they hang bare ts-node); the services that touch models are SCANNED.
 *
 * Run: npm run test:team-insights
 */
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import path from 'path';
import { Types } from 'mongoose';

import {
    analyticsViewOf,
    buildLocationSalesRows,
    customersFromOrders,
    holdsMoneyRead,
    InsightOrderSource,
    itemLocationKeys,
    itemMoment,
    keyInScope,
    mergeLocationRows,
    MoneyMoments,
    orderLocationWeights,
    refundGoodsShare,
    repeatCustomers,
    splitByWeights,
    scopeLocationKeys,
    sortCustomers,
    stripDashboardMoney,
    stripSalesMoney,
} from '../../src/modules/vendors/analytics/team-insights';
import { agencyActivityOnly, projectAgencyAnalytics } from '../../src/modules/earnings/analytics/delivery-analytics-view';
import { ownerTeamContext, TeamContext } from '../../src/modules/team/domain/team-context.types';
import { depotResolverFromIds } from '../../src/modules/team/domain/team-scope';
import { LocationRef, TeamScope } from '../../src/modules/team/domain/team-scope.types';
import { PLANNED } from '../migrate-team-insights-indexes';
import { MIGRATIONS } from '../migrate';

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
const stripComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const oid = (): string => new Types.ObjectId().toString();

// ── Fixtures ───────────────────────────────────────────────────────────────────

const addrA = oid();
const addrB = oid();
const agency = oid();
const depotPrimary = oid();
const depotSecond = oid();
const depots = new Map([[agency, [depotPrimary, depotSecond]]]);
const resolveDepot = depotResolverFromIds(depots);

function staff(permissions: string[], scope: TeamScope): TeamContext {
    return { isOwner: false, memberId: oid(), permissions: new Set(permissions), scope, topics: new Set() };
}
const ALL: TeamScope = { all: true, locations: [], include_unlocated: true };
const atA: TeamScope = { all: false, locations: [{ kind: 'vendor_address', id: addrA }], include_unlocated: false };
const atPrimaryDepot: TeamScope = {
    all: false,
    locations: [{ kind: 'agency_depot', id: depotPrimary, agency_id: agency } as LocationRef],
    include_unlocated: true,
};

const owner = ownerTeamContext('vendor');
const accountant = staff(['orders.read', 'analytics.read'], ALL);
const accountantWithMoney = staff(['orders.read', 'analytics.read', 'money.read'], ALL);
const clerkA = staff(['orders.read', 'analytics.read', 'customers.read', 'reviews.reply'], atA);
const clerkAWithMoney = staff(['analytics.read', 'money.read'], atA);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 1 who sees what (Q-4b)');

assert('the owner: full view, holds money.read', () => analyticsViewOf(owner) === 'full' && holdsMoneyRead(owner));
assert('an all-locations Accountant WITHOUT money.read: sales view', () =>
    analyticsViewOf(accountant) === 'sales' && !holdsMoneyRead(accountant));
assert('…WITH money.read: full view', () => analyticsViewOf(accountantWithMoney) === 'full');
assert('a location-limited member: location_sales', () => analyticsViewOf(clerkA) === 'location_sales');
assert('⛔ a location-limited member holding money.read STILL gets location_sales (net needs every location)', () =>
    analyticsViewOf(clerkAWithMoney) === 'location_sales');
assert('a missing context is the owner', () => analyticsViewOf(undefined) === 'full' && holdsMoneyRead(null));
assert('scope keys: the owner / all → null (every location)', () => scopeLocationKeys(owner) === null && scopeLocationKeys(accountant) === null);
assert('scope keys: an address member → [va:A]', () => JSON.stringify(scopeLocationKeys(clerkA)) === JSON.stringify([`va:${addrA}`]));
assert('scope keys: a depot member with "online & services" → [ad:agency:depot, unlocated]', () =>
    JSON.stringify(scopeLocationKeys(staff([], atPrimaryDepot))) === JSON.stringify([`ad:${agency}:${depotPrimary}`, 'unlocated']));
assert('keyInScope: null covers everything; a list only its keys', () =>
    keyInScope(null, 'anything') && keyInScope([`va:${addrA}`], `va:${addrA}`) && !keyInScope([`va:${addrA}`], `va:${addrB}`));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2 the money projection (all locations, no money.read)');

const dashboard = {
    data: {
        sales: { grossSales: 10_000, bargainFee: 300, commission: 970, deliveryFee: 1_000, codFee: 0, deliveryAndCodFees: 1_000, netRevenue: 7_730, orderCount: 2, aov: 5_000 },
        bookings: { count: 1, grossRevenue: 5_000, commission: 500, netRevenue: 4_500 },
        adjustments: { deliveryFeesReturned: 200, earningsReversed: 100 },
        netEarnings: 12_330,
        refunds: { count: 1, amount: 2_000 },
    },
    meta: { from: '2026-11-01', to: '2026-11-28', timezone: 'Africa/Douala', netFormula: 'net = …', currency: 'XAF' },
};
const MONEY_KEYS = ['bargainFee', 'commission', 'deliveryFee', 'codFee', 'deliveryAndCodFees', 'netRevenue', 'netEarnings', 'adjustments', 'netFormula', 'deliveryFeesReturned', 'earningsReversed'];
const hasMoneyKey = (value: unknown): string[] => {
    const text = JSON.stringify(value);
    return MONEY_KEYS.filter((k) => text.includes(`"${k}"`));
};
const strippedDash = stripDashboardMoney(dashboard);
assert('dashboard: no net-money key survives anywhere', () => hasMoneyKey(strippedDash).length === 0);
assert('dashboard: gross, orders, AOV, booking count + gross, refunds stay', () => {
    const d = strippedDash.data as any;
    return d.sales.grossSales === 10_000 && d.sales.orderCount === 2 && d.sales.aov === 5_000
        && d.bookings.count === 1 && d.bookings.grossRevenue === 5_000 && d.refunds.amount === 2_000;
});
assert('dashboard: the rest of meta is kept (period, currency)', () =>
    strippedDash.meta.from === '2026-11-01' && strippedDash.meta.currency === 'XAF');
const sales = {
    data: {
        totals: dashboard.data.sales,
        daily: [{ date: '2026-11-01', ...dashboard.data.sales }],
    },
    meta: { breakdown: 'daily', netFormula: 'net = …' },
};
const strippedSales = stripSalesMoney(sales);
assert('sales: no net-money key in totals or daily', () => hasMoneyKey(strippedSales).length === 0);
assert('sales: daily rows keep date + gross + orders', () => {
    const d = strippedSales.data as any;
    return d.daily.length === 1 && d.daily[0].date === '2026-11-01' && d.daily[0].grossSales === 10_000 && d.totals.orderCount === 2;
});
assert('sales without a breakdown has no daily key', () =>
    !('daily' in (stripSalesMoney({ data: { totals: dashboard.data.sales }, meta: {} }).data as object)));
assert('the projection never mutates the full result (the owner path reads the same object type)', () =>
    dashboard.data.sales.netRevenue === 7_730 && 'netFormula' in dashboard.meta);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 3 where each order item is');

const item = (at: { addr?: string; depot?: string | null }, price = 1_000, quantity = 1, shipment: string | null = null) => ({
    _id: oid(),
    variant_id: oid(),
    price,
    quantity,
    delivery: at.addr
        ? { shipment_id: shipment, agency_id: agency, pickup_location: { source: 'vendor_address', vendor_address_id: at.addr, agency_address_id: null } }
        : at.depot !== undefined
            ? { shipment_id: shipment, agency_id: agency, pickup_location: { source: 'agency_storage', vendor_address_id: null, agency_address_id: at.depot } }
            : null,
});

const legacyItems = [item({ addr: addrA }), item({ depot: null }), item({ depot: depotSecond }), item({})];
const legacyOrder: InsightOrderSource = { _id: oid(), customer_id: oid(), items: legacyItems };
const legacyKeys = itemLocationKeys(legacyOrder, resolveDepot);
assert('an order with no parts: the item snapshot, address → va:A', () => legacyKeys.get(String(legacyItems[0]._id)) === `va:${addrA}`);
assert('⚠ agency_address_id null → the PRIMARY depot', () => legacyKeys.get(String(legacyItems[1]._id)) === `ad:${agency}:${depotPrimary}`);
assert('a named depot stays that depot', () => legacyKeys.get(String(legacyItems[2]._id)) === `ad:${agency}:${depotSecond}`);
assert('no pickup (digital / service) → unlocated', () => legacyKeys.get(String(legacyItems[3]._id)) === 'unlocated');

const partItems = [item({ addr: addrB }), item({ addr: addrB })];
const partOrder: InsightOrderSource = {
    _id: oid(),
    customer_id: oid(),
    items: partItems,
    location_parts: [
        { location: { kind: 'vendor_address', id: addrA, agency_id: null }, item_ids: [partItems[0]._id], status: 'pending' },
    ],
};
const partKeys = itemLocationKeys(partOrder, resolveDepot);
assert('a STORED part wins over the item snapshot (history never moves)', () => partKeys.get(String(partItems[0]._id)) === `va:${addrA}`);
assert('an item no part lists falls back to its snapshot', () => partKeys.get(String(partItems[1]._id)) === `va:${addrB}`);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 4 the customer list of a location-limited member (computed from in-scope items)');

const alice = oid();
const bob = oid();
const t = (iso: string) => new Date(iso);
const orders: InsightOrderSource[] = [
    // Alice: a mixed order (A 1000×2 + B 5000), paid.
    { _id: oid(), customer_id: alice, payment_status: 'paid', created_at: t('2026-11-10T10:00:00Z'), items: [item({ addr: addrA }, 1_000, 2), item({ addr: addrB }, 5_000)] },
    // Alice: an A order, not paid yet — counted as an order, not as spent.
    { _id: oid(), customer_id: alice, payment_status: 'AWAITING_PAYMENT', created_at: t('2026-11-20T10:00:00Z'), items: [item({ addr: addrA }, 3_000)] },
    // Bob: only B.
    { _id: oid(), customer_id: bob, payment_status: 'paid', created_at: t('2026-11-15T10:00:00Z'), items: [item({ addr: addrB }, 9_000)] },
];
const keysA = scopeLocationKeys(clerkA);
const forA = customersFromOrders(orders, keysA, resolveDepot);
assert('the clerk at A sees Alice and not Bob', () => forA.has(alice) && !forA.has(bob) && forA.size === 1);
assert('orderCount: both of Alice\'s orders have an item at A', () => forA.get(alice)!.orderCount === 2);
assert('⛔ totalSpent: only the IN-SCOPE items of PAID orders (2 × 1000, never the B item or the unpaid one)', () =>
    forA.get(alice)!.totalSpent === 2_000);
assert('lastOrderAt: the latest in-scope order', () => forA.get(alice)!.lastOrderAt!.toISOString() === '2026-11-20T10:00:00.000Z');
const forAll = customersFromOrders(orders, null, resolveDepot);
assert('with every location (null keys) the reduction covers every item', () =>
    forAll.get(alice)!.totalSpent === 7_000 && forAll.get(bob)!.totalSpent === 9_000);
assert('an order with no customer is skipped', () =>
    customersFromOrders([{ _id: oid(), customer_id: null, items: [item({ addr: addrA })] }], keysA, resolveDepot).size === 0);
const sorted = sortCustomers([...forAll.values()], 'totalSpent', 'desc');
assert('sorting by totalSpent desc puts Bob (9000) before Alice (7000)', () => sorted[0].customerId === bob);
assert('sorting by lastOrderAt asc puts the earliest first, a missing date lowest', () => {
    const rows = [
        { customerId: 'b', orderCount: 1, totalSpent: 0, lastOrderAt: t('2026-11-02T00:00:00Z') },
        { customerId: 'a', orderCount: 1, totalSpent: 0, lastOrderAt: null },
        { customerId: 'c', orderCount: 1, totalSpent: 0, lastOrderAt: t('2026-11-01T00:00:00Z') },
    ];
    return sortCustomers(rows, 'lastOrderAt', 'asc').map((r) => r.customerId).join('') === 'acb';
});
assert('ties are broken by customer id (stable pages)', () =>
    sortCustomers([
        { customerId: 'z', orderCount: 1, totalSpent: 5, lastOrderAt: null },
        { customerId: 'y', orderCount: 1, totalSpent: 5, lastOrderAt: null },
    ], 'orderCount', 'desc').map((r) => r.customerId).join('') === 'yz');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 5 the daily rollup keyed by location (dated by when the money arrived)');

const tz = 'Africa/Douala'; // UTC+1
const shipA = oid();
const shipB = oid();
const prepaid: InsightOrderSource = { _id: oid(), customer_id: alice, items: [item({ addr: addrA }, 1_000, 3), item({ addr: addrB }, 2_000)] };
const cod: InsightOrderSource = { _id: oid(), customer_id: bob, items: [item({ addr: addrA }, 500, 2, shipA), item({ addr: addrB }, 4_000, 1, shipB)] };
const moments: MoneyMoments = {
    byOrder: new Map([
        [String(prepaid._id), t('2026-11-10T22:30:00Z')], // 23:30 local → still the 10th
        [String(cod._id), t('2026-11-11T09:00:00Z')],     // the order's FIRST money (parcel A)
    ]),
    byShipment: new Map([
        [shipA, t('2026-11-11T09:00:00Z')],
        [shipB, t('2026-11-13T09:00:00Z')],              // parcel B's cash two days later
    ]),
};
assert('itemMoment: a COD item is sold when ITS parcel\'s cash arrived', () =>
    itemMoment(cod, cod.items[1], moments)!.toISOString() === '2026-11-13T09:00:00.000Z');
assert('itemMoment: a prepaid item falls back to the order\'s money', () =>
    itemMoment(prepaid, prepaid.items[0], moments)!.toISOString() === '2026-11-10T22:30:00.000Z');
assert('itemMoment: an item whose order has no money yet → null (not sold)', () =>
    itemMoment({ _id: oid(), items: [] }, prepaid.items[0], moments) === null);

const days = new Set(['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13']);
const rows = buildLocationSalesRows([prepaid, cod], moments, resolveDepot, tz, days);
const row = (key: string, day: string) => rows.find((r) => r.location_key === key && r.day === day);
assert('one row per (location, day) with sales — four here', () => rows.length === 4);
assert('the 10th at A: the prepaid order, 3 units, 3000 (the local day, not UTC)', () => {
    const r = row(`va:${addrA}`, '2026-11-10');
    return !!r && r.units === 3 && r.gross_items_amount === 3_000 && r.orders.length === 1 && r.customers[0] === alice;
});
assert('the 10th at B: the prepaid order\'s B item', () => row(`va:${addrB}`, '2026-11-10')?.gross_items_amount === 2_000);
assert('the 11th at A: the COD parcel A (2 × 500)', () => row(`va:${addrA}`, '2026-11-11')?.gross_items_amount === 1_000);
assert('⛔ the COD parcel B is dated the 13th, when ITS cash arrived — not the 11th', () =>
    row(`va:${addrB}`, '2026-11-13')?.gross_items_amount === 4_000 && !row(`va:${addrB}`, '2026-11-11'));
const only13 = buildLocationSalesRows([prepaid, cod], moments, resolveDepot, tz, new Set(['2026-11-13']));
assert('an item sold on a day outside the window is not counted (re-computing one night never doubles)', () =>
    only13.length === 1 && only13[0].day === '2026-11-13');
assert('the sums are additive: all rows together = every item once', () =>
    rows.reduce((s, r) => s + r.gross_items_amount, 0) === 3_000 + 2_000 + 1_000 + 4_000);

const clerkRows = rows.filter((r) => keyInScope(keysA, r.location_key));
const merged = mergeLocationRows(clerkRows);
assert('the clerk at A merges only A\'s rows: 4000 gross, 2 distinct orders, 5 units, 2 customers', () =>
    merged.grossSales === 4_000 && merged.orderCount === 2 && merged.units === 5 && merged.customers === 2 && merged.aov === 2_000);
assert('⛔ a merged location total carries NO money field', () => hasMoneyKey(merged).length === 0);
assert('distinct orders across days: the COD order on two A days would count once', () =>
    mergeLocationRows([
        { orders: ['o1'], customers: ['c1'], units: 1, gross_items_amount: 100 },
        { orders: ['o1'], customers: ['c1'], units: 1, gross_items_amount: 100 },
    ]).orderCount === 1);
assert('an empty set merges to zeros', () => {
    const z = mergeLocationRows([]);
    return z.grossSales === 0 && z.orderCount === 0 && z.aov === 0 && z.units === 0 && z.customers === 0;
});
assert('repeatCustomers: two orders of one customer → a repeat', () => {
    const r = repeatCustomers(new Map([['o1', 'c1'], ['o2', 'c1'], ['o3', 'c2']]));
    return r.total === 2 && r.repeat === 1 && r.repeatRate === 50;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 5b bookings on "online & services" (O-16) and refunds subtracted per location (O-17)');

assert('refundGoodsShare: the goods part of a transaction, by the request\'s attribution', () =>
    refundGoodsShare(6_000, { gross_amount: 6_000, attribution: { goods: 5_000 } }) === 5_000
    && refundGoodsShare(3_000, { gross_amount: 6_000, attribution: { goods: 5_000 } }) === 2_500);
assert('refundGoodsShare: a delivery-only refund takes nothing off the sales', () =>
    refundGoodsShare(1_000, { gross_amount: 1_000, attribution: { goods: 0 } }) === 0);
assert('refundGoodsShare: a legacy row (no request) is all goods, capped at the order\'s item total', () =>
    refundGoodsShare(9_000, null) === 9_000 && refundGoodsShare(9_000, null, 7_000) === 7_000);
assert('splitByWeights: whole units that always add up, largest remainder', () => {
    const s = splitByWeights(1_000, new Map([['a', 1], ['b', 1], ['c', 1]]));
    return [...s.values()].reduce((x, y) => x + y, 0) === 1_000 && s.get('a') === 334 && s.get('b') === 333 && s.get('c') === 333;
});
assert('splitByWeights: a whole-goods refund gives each location exactly its item amount', () => {
    const s = splitByWeights(5_000, new Map([['va:A', 3_000], ['va:B', 2_000]]));
    return s.get('va:A') === 3_000 && s.get('va:B') === 2_000;
});
assert('splitByWeights: no positive weight → everything on the first key', () =>
    splitByWeights(700, new Map([['unlocated', 0]])).get('unlocated') === 700);
assert('orderLocationWeights: item amounts per location (the prepaid order: A 3000, B 2000)', () => {
    const w = orderLocationWeights(prepaid, resolveDepot);
    return w.get(`va:${addrA}`) === 3_000 && w.get(`va:${addrB}`) === 2_000;
});

const bookingId = oid();
const extraRows = buildLocationSalesRows([prepaid, cod], moments, resolveDepot, tz, days, {
    bookings: [
        { bookingId, at: t('2026-11-12T09:00:00Z'), gross: 15_000 },
        { bookingId: oid(), at: t('2026-11-20T09:00:00Z'), gross: 99_000 }, // outside the window
    ],
    refunds: [
        // The whole prepaid order's goods back on the 13th: A loses 3000, B 2000.
        { at: t('2026-11-13T12:00:00Z'), orderId: String(prepaid._id), bookingId: null, goodsAmount: 5_000 },
        // Part of the booking back on the 12th.
        { at: t('2026-11-12T15:00:00Z'), orderId: null, bookingId, goodsAmount: 5_000 },
        // Nothing of goods (delivery money only) — no row is made for it.
        { at: t('2026-11-11T15:00:00Z'), orderId: String(cod._id), bookingId: null, goodsAmount: 0 },
    ],
});
const xrow = (key: string, day: string) => extraRows.find((r) => r.location_key === key && r.day === day);
assert('a booking is sold on "online & services" on the day its money arrived; one outside the window is not', () => {
    const r = xrow('unlocated', '2026-11-12');
    return !!r && r.bookings.length === 1 && r.bookings[0] === bookingId && r.booking_amount === 15_000
        && !extraRows.some((x) => x.booking_amount === 99_000);
});
assert('…and its refund is booking_refunded_amount on the same row', () => xrow('unlocated', '2026-11-12')?.booking_refunded_amount === 5_000);
assert('⛔ a refund lands on the refunded items\' locations, dated when it completed (a day with no sale)', () =>
    xrow(`va:${addrA}`, '2026-11-13')?.refunded_amount === 3_000 && xrow(`va:${addrA}`, '2026-11-13')?.gross_items_amount === 0
    && xrow(`va:${addrB}`, '2026-11-13')?.refunded_amount === 2_000 && xrow(`va:${addrB}`, '2026-11-13')?.gross_items_amount === 4_000);
assert('a goods share of 0 creates no row', () => !xrow(`va:${addrB}`, '2026-11-11') && !xrow(`va:${addrA}`, '2026-11-11')?.refunded_amount);
assert('the sales rows themselves are unchanged by the extras', () =>
    extraRows.reduce((s, r) => s + r.gross_items_amount, 0) === 10_000);

const clerkTotals = mergeLocationRows(extraRows.filter((r) => keyInScope(keysA, r.location_key)));
assert('the clerk at A: gross 4000, refunded 3000, netSales 1000 — and no booking (they do not hold "online & services")', () =>
    clerkTotals.grossSales === 4_000 && clerkTotals.refundedAmount === 3_000 && clerkTotals.netSales === 1_000
    && clerkTotals.bookings.count === 0 && clerkTotals.bookings.grossRevenue === 0);
const onlineKeys = scopeLocationKeys(staff([], { all: false, locations: [], include_unlocated: true }));
const onlineTotals = mergeLocationRows(extraRows.filter((r) => keyInScope(onlineKeys, r.location_key)));
assert('an "online & services" member sees the booking: 1, 15000 gross, 5000 refunded, 10000 net', () =>
    onlineTotals.bookings.count === 1 && onlineTotals.bookings.grossRevenue === 15_000
    && onlineTotals.bookings.refundedAmount === 5_000 && onlineTotals.bookings.netSales === 10_000 && onlineTotals.grossSales === 0);
assert('distinct bookings across days: one booking on two rows counts once', () =>
    mergeLocationRows([
        { orders: [], customers: [], units: 0, gross_items_amount: 0, bookings: ['b1'], booking_amount: 100 },
        { orders: [], customers: [], units: 0, gross_items_amount: 0, bookings: ['b1'], booking_amount: 0 },
    ]).bookings.count === 1);
assert('⛔ still no money field in a location total with refunds and bookings', () => hasMoneyKey(onlineTotals).length === 0);

const locService = stripComments(read('src/modules/vendors/analytics/location-sales.service.ts'));
assert('the rollup reads booking allocations, completed refund transactions and their requests\' attribution', () =>
    /source_type: \{ \$in: \['order', 'cod_collection', 'booking'\] \}/.test(locService)
    && /RefundTransactionModel\.find\(\{ vendorId: vendor, status: 'completed', completedAt: window \}\)/.test(locService)
    && /RefundRequestModel\.find\(/.test(locService) && /refundGoodsShare\(/.test(locService)
    && /\{ bookings, refunds \}/.test(locService));
assert('the nightly vendor list includes vendors with only a booking or a refund in the span', () =>
    /RefundTransactionModel\.distinct\('vendorId', \{ status: 'completed', completedAt: span \}\)/.test(locService));
const locModel = stripComments(read('src/modules/vendors/models/vendor-location-sales-daily.model.ts'));
assert('the row stores bookings, booking_amount, refunded_amount, booking_refunded_amount', () =>
    ['bookings:', 'booking_amount:', 'refunded_amount:', 'booking_refunded_amount:'].every((f) => locModel.includes(f)));
assert('the coverage marker is versioned (v2), so days covered before bookings/refunds are recomputed', () =>
    /LOCATION_SALES_ROLLUP_VERSION = 'v2'/.test(locModel) && locModel.includes('`covered:${LOCATION_SALES_ROLLUP_VERSION}:${timezone}`'));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 6 agency analytics: money parts only with money.read');

const agencyData = {
    earnings: { deliveriesCredited: 4, deliveryFeesEarned: 6_000, codFees: 100, agentShares: 2_000, agencyNet: 4_100, byStatus: { held: 1, released: 2, reversed: 0 }, reversedInPeriod: 0, netEarnings: 4_100 },
    deliveries: { delivered: 3, returned: 1, failed: 0 },
    cod: { collectedByAgents: 50_000, depositsConfirmed: 0, remittedToPlatform: 0, liabilityNow: 50_000 },
    perAgent: [{ agentId: 'a1', name: 'Rider', deliveriesCredited: 4, agentShare: 2_000, codCollected: 50_000 }],
    payouts: { paidInPeriod: 0, lifetimePaidOut: 0 },
};
const AGENCY_MONEY = ['deliveryFeesEarned', 'codFees', 'agentShares', 'agencyNet', 'byStatus', 'reversedInPeriod', 'netEarnings', 'cod', 'payouts', 'agentShare', 'codCollected', 'collectedByAgents', 'liabilityNow'];
const activity = agencyActivityOnly(agencyData);
assert('the activity view keeps deliveries, runs credited, and per rider how many', () =>
    activity.deliveries.delivered === 3 && activity.earnings.deliveriesCredited === 4
    && activity.perAgent[0].agentId === 'a1' && activity.perAgent[0].deliveriesCredited === 4);
assert('⛔ the activity view carries NO earnings, COD cash or payout key', () => {
    const text = JSON.stringify(activity);
    return AGENCY_MONEY.every((k) => !text.includes(`"${k}"`));
});
const agencyOwner = ownerTeamContext('agency');
const agencyAccountant = staff(['analytics.read', 'shipments.read'], ALL);
assert('owner → full (the response unchanged)', () => {
    const p = projectAgencyAnalytics(agencyData, holdsMoneyRead(agencyOwner));
    return p.view === 'full' && p.data === agencyData;
});
assert('an agency Accountant without money.read → activity', () =>
    projectAgencyAnalytics(agencyData, holdsMoneyRead(agencyAccountant)).view === 'activity');
assert('…with money.read → full', () =>
    projectAgencyAnalytics(agencyData, holdsMoneyRead(staff(['analytics.read', 'money.read'], ALL))).view === 'full');
assert('a depot-limited agency member is NOT location-filtered here (Q-3) — only money decides', () =>
    projectAgencyAnalytics(agencyData, holdsMoneyRead(staff(['analytics.read', 'money.read'], atPrimaryDepot))).view === 'full');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 7 ⛔ source scans');

const vendorRoutes = stripComments(read('src/modules/vendor/routes.ts'));
const agencyRoutes = stripComments(read('src/modules/delivery/agency.routes.ts'));
const analyticsRoutes = stripComments(read('src/modules/vendors/routes/vendor-analytics.routes.ts'));
assert('GET /api/vendor/product-reviews: SELLER + reviews.reply, on ONE line', () =>
    /^router\.get\('\/product-reviews', SELLER, requirePermission\('reviews\.reply'\), VendorProductReviewController\.list\);$/m.test(vendorRoutes));
assert('GET /api/agency/analytics is re-declared analytics.read (no longer money.read)', () =>
    /router\.get\('\/analytics', requirePermission\('analytics\.read'\), DeliveryAnalyticsController\.agency\)/.test(agencyRoutes)
    && !/router\.get\('\/analytics', requirePermission\('money\.read'\)/.test(agencyRoutes));
assert('the four vendor analytics routes stay analytics.read', () =>
    (analyticsRoutes.match(/requirePermission\('analytics\.read'\)/g) ?? []).length === 4);
assert('the customer routes keep customers.read / customers.manage', () =>
    /router\.get\('\/customers', SELLER, requirePermission\('customers\.read'\)/.test(vendorRoutes)
    && /router\.put\('\/customers\/:id\/flags', SELLER, requirePermission\('customers\.manage'\)/.test(vendorRoutes));

/** The text of the first call `<callee>(…);` in `code` (to its `;`), or null. */
const callText = (code: string, callee: string): string | null => {
    const at = code.indexOf(`${callee}(`);
    return at < 0 ? null : code.slice(at, code.indexOf(';', at));
};
const analyticsController = stripComments(read('src/modules/vendors/controllers/vendor-analytics.controller.ts'));
assert('vendor analytics controller: all four reads go through the scoped service with the team context', () =>
    ['dashboard', 'sales', 'products', 'customers'].every((m) =>
        callText(analyticsController, `this.scoped.${m}`)?.includes('teamContextOf(req)') === true)
    && !/analyticsService\./.test(analyticsController));
const scoped = stripComments(read('src/modules/vendors/analytics/scoped-analytics.service.ts'));
assert('the scoped service branches on analyticsViewOf in every read, stripping money for the sales view', () =>
    (scoped.match(/analyticsViewOf\(team\)/g) ?? []).length === 4
    && /stripDashboardMoney\(full\)/.test(scoped) && /stripSalesMoney\(full\)/.test(scoped));
assert('a limited member\'s dashboard / sales / customers read the per-location rollup', () =>
    (scoped.match(/this\.locations\.rowsFor\(/g) ?? []).length === 3);

const customerController = stripComments(read('src/modules/vendor/controller/vendor-customer.controller.ts'));
assert('customer controller: list, detail, name and flags all pass teamContextOf(req)', () =>
    ['listCustomers', 'getCustomerDetail', 'updateCustomerName', 'setCustomerFlags'].every((m) =>
        callText(customerController, `vendorCustomerService.${m}`)?.includes('teamContextOf(req)') === true));
assert('flag DEFINITIONS take no team context (shop data, not location data)', () =>
    ['listFlags', 'createFlag', 'updateFlag', 'deleteFlag'].every((m) => {
        const call = callText(customerController, `vendorCustomerService.${m}`);
        return call !== null && !call.includes('teamContextOf');
    }));
const customerService = stripComments(read('src/modules/vendor/service/vendor-customer.service.ts'));
assert('customer service: a limited list is computed from orders (orderFilter + customersFromOrders)', () =>
    /if \(!isAllLocations\(team\)\) return this\.listScopedCustomers\(/.test(customerService)
    && /\.\.\.orderFilter\(team, facts\)/.test(customerService) && /customersFromOrders\(/.test(customerService));
assert('customer service: the detail 404s a customer with no in-scope order', () =>
    /if \(scoped && !scoped\.has\(customerId\)\)\s*\{\s*throw createAppError\(ERROR_CODES\.VENDOR_CUSTOMER_NOT_FOUND, 404/.test(customerService));
assert('customer service: the customers.manage writes are refused (404) outside scope', () =>
    /await this\.assertCustomerOfVendor\(vendorId, customerId, team\);[\s\S]*upsertOverride/.test(customerService)
    && /await this\.assertCustomerOfVendor\(vendorId, customerId, team\);[\s\S]*setFlags/.test(customerService)
    && /!isAllLocations\(team\) && !\(await this\.scopedCustomerFigures\(vendorId, team, customerId\)\)\.has\(customerId\)/.test(customerService));

const reviewController = stripComments(read('src/modules/reviews/controllers/vendor-product-review.controller.ts'));
assert('product reviews: scoped by inScopeProductIds (WP-6 productFilter), published only, DTO without author', () =>
    /inScopeProductIds\(vendorId, teamContextOf\(req\)\)/.test(reviewController)
    && /toVendorProductReviewDto\(/.test(reviewController)
    && !/author_user_id|authorUserId|toAdminReviewDto|toAuthorReviewDto/.test(reviewController));
const reviewRepo = stripComments(read('src/modules/reviews/repositories/review.repository.ts'));
const vendorList = reviewRepo.slice(reviewRepo.indexOf('async listPublishedForVendorProducts('), reviewRepo.indexOf('async listByAuthor('));
assert('the vendor list filters product + target_vendor_id + published + live', () =>
    /subject_type: 'product'/.test(vendorList) && /target_vendor_id:/.test(vendorList)
    && /status: 'published'/.test(vendorList) && /deletedAt: null/.test(vendorList));
const dto = stripComments(read('src/modules/reviews/dto/review.dto.ts'));
const vendorDto = dto.slice(dto.indexOf('export function toVendorProductReviewDto('), dto.indexOf('export function toAuthorReviewDto('));
assert('⛔ the vendor DTO is the public row + the product, nothing about the author', () =>
    /\.\.\.toPublicReviewDto\(review\)/.test(vendorDto) && !/author/.test(vendorDto));
const listingRoutes = stripComments(read('src/modules/listings/routes/vendor-listing.routes.ts'));
assert('the provider\'s listing-review list sits behind the "online & services" gate (WP-6)', () =>
    /router\.use\(requireUnlocatedScope\(/.test(listingRoutes) && /'\/:id\/reviews', requirePermission\('reviews\.reply'\)/.test(listingRoutes)
    && listingRoutes.indexOf('requireUnlocatedScope(') < listingRoutes.indexOf("'/:id/reviews'"));

const deliveryController = stripComments(read('src/modules/earnings/analytics/delivery-analytics.controller.ts'));
assert('agency analytics controller projects by holdsMoneyRead(teamContextOf(req)); the agent one is unchanged', () =>
    /projectAgencyAnalytics\(result\.data, holdsMoneyRead\(teamContextOf\(req\)\)\)/.test(deliveryController)
    && /forAgent\(req\.auth!\.role_entity\._id\.toString\(\), periodOf\(req\)\);\s*sendSuccess\(res, result\.data, \{ meta: result\.meta \}\)/.test(deliveryController));

// The worker: same pass, same lock, the new rollup after the money one.
const worker = stripComments(read('src/core/jobs/aggregation-scheduler.ts'));
assert('the nightly pass fills the location rollup inside aggregate() (so inside withWorkerLock), after the money zones', () => {
    const body = worker.slice(worker.indexOf('private async aggregate('), worker.indexOf('private async aggregateZone('));
    return /withWorkerLock\('analytics-aggregation', \(\) => this\.aggregate\(\)\)/.test(worker)
        && body.indexOf('this.aggregateZone(timezone)') < body.indexOf('locationSalesService.aggregateZone(timezone)')
        && body.includes('locationSalesService.aggregateZone(timezone)');
});
const locationService = stripComments(read('src/modules/vendors/analytics/location-sales.service.ts'));
assert('the location rollup never touches vendor_money_daily, NET_FORMULA, commission or net', () =>
    !/VendorMoneyDaily|NET_FORMULA|commission|netRevenue|vendorSaleBreakdown/.test(locationService));
assert('its coverage markers are written only when every vendor of the zone succeeded', () =>
    /if \(failures === 0\)[\s\S]*vendor_id: null, location_key: coverageKey/.test(locationService));

// ⛔ NET_FORMULA and the existing money rollup are untouched (compared with HEAD).
const head = (rel: string): string | null => {
    try {
        return execSync(`git show HEAD:${rel}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
        return null;
    }
};
const lf = (s: string | null): string | null => (s === null ? null : s.replace(/\r\n/g, '\n'));
const formulaOf = (s: string | null): string | null => /export const NET_FORMULA = '([^']+)';/.exec(s ?? '')?.[1] ?? null;
const headNet = lf(head('src/modules/vendors/analytics/net-revenue.ts'));
assert('⛔ NET_FORMULA is byte-identical to HEAD', () =>
    headNet !== null && formulaOf(headNet) !== null && formulaOf(headNet) === formulaOf(lf(read('src/modules/vendors/analytics/net-revenue.ts'))));
assert('⛔ net-revenue.ts as a whole is unchanged from HEAD', () => headNet === lf(read('src/modules/vendors/analytics/net-revenue.ts')));
assert('⛔ the vendor_money_daily model is unchanged from HEAD', () =>
    lf(head('src/modules/vendors/models/vendor-money-daily.model.ts')) === lf(read('src/modules/vendors/models/vendor-money-daily.model.ts')));
const slice = (s: string | null, from: string, to: string): string | null => {
    if (s === null || !s.includes(from) || !s.includes(to)) return null;
    return s.slice(s.indexOf(from), s.indexOf(to));
};
const headWorker = lf(head('src/core/jobs/aggregation-scheduler.ts'));
const nowWorker = lf(read('src/core/jobs/aggregation-scheduler.ts'));
assert('⛔ the money rollup (aggregateZone) is byte-identical to HEAD', () => {
    const a = slice(headWorker, 'private async aggregateZone(', 'export const analyticsAggregationWorker');
    return a !== null && a === slice(nowWorker, 'private async aggregateZone(', 'export const analyticsAggregationWorker');
});
const headSvc = lf(head('src/modules/vendors/services/vendor-analytics.service.ts'));
const nowSvc = lf(read('src/modules/vendors/services/vendor-analytics.service.ts'));
assert('⛔ the money computation (loadMoney → factsFor) is byte-identical to HEAD', () => {
    const a = slice(headSvc, 'async loadMoney(', '    // Reads');
    return a !== null && a === slice(nowSvc, 'async loadMoney(', '    // Reads');
});

// The index migration.
const model = stripComments(read('src/modules/vendors/models/vendor-location-sales-daily.model.ts'));
const reviewModel = stripComments(read('src/modules/reviews/models/review.model.ts'));
assert('the rollup model declares the UNIQUE (vendor_id, location_key, day) under the migration\'s name', () => {
    const p = PLANNED.find((x) => x.name === 'vendor_location_sales_day_unique');
    return !!p && p.unique && JSON.stringify(p.key) === JSON.stringify({ vendor_id: 1, location_key: 1, day: 1 })
        && /\{ vendor_id: 1, location_key: 1, day: 1 \},\s*\{ unique: true, name: 'vendor_location_sales_day_unique' \}/.test(model);
});
assert('the review model declares review_by_vendor_product with the migration\'s key', () => {
    const p = PLANNED.find((x) => x.name === 'review_by_vendor_product');
    return !!p && !p.unique && JSON.stringify(p.key) === JSON.stringify({ target_vendor_id: 1, subject_type: 1, status: 1, createdAt: -1 })
        && /\{ target_vendor_id: 1, subject_type: 1, status: 1, createdAt: -1 \},\s*\{ name: 'review_by_vendor_product' \}/.test(reviewModel);
});
assert('migrate:team-insights-indexes is registered, with --dry-run, above the catch-all', () => {
    const names = MIGRATIONS.map((m) => m.name);
    const at = names.indexOf('migrate:team-insights-indexes');
    return at >= 0 && at < names.indexOf('migrate:declared-indexes') && MIGRATIONS[at].dryRun === true;
});
const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
assert('package.json binds migrate:team-insights-indexes and test:team-insights', () =>
    pkg.scripts['migrate:team-insights-indexes'] === 'ts-node scripts/migrate-team-insights-indexes.ts'
    && pkg.scripts['test:team-insights'] === 'ts-node scripts/test/test-team-insights.ts');

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

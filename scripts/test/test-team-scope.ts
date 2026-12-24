/**
 * test:team-scope — location scope and order parts (TEAM-ACCOUNTS-PLAN WP-6). DB-free.
 *
 *   § 1  the filter builders (`productFilter`, `orderFilter`) — owner, address, depot, the
 *        PRIMARY-depot `$nin` (null + dangling), the default-agency `null`, unlocated, nothing
 *   § 2  parts — checkout grouping, implicit parts for old orders, partsInScope / coversAllParts /
 *        orderVisible, the asserts' codes, the in-place confirm
 *   § 3  agency depots, the in-use check, the stock-row filter
 *   § 4  ⛔ source scans — every listed surface applies the scope; every move to `processing`
 *        marks the parts; cancel / refund / whole-order confirm are guarded; each part decision
 *        is a compare-and-set; checkout writes parts; customer / bot views never carry them
 *   § 5  the index migration mirrors the schema declarations by name
 *
 * ⚠ Imports only pure files (plus the stock-level repository for its pure `applyLocationFilters`
 * — models are declared, no connection). Never `orders/order.service` or `modules/payments`:
 * they hang bare ts-node, so they are SCANNED.
 *
 * Run: npm run test:team-scope
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { Types } from 'mongoose';

import {
    MATCH_NOTHING,
    VendorScopeFacts,
    agencyDepotScope,
    allPartsConfirmed,
    assertCoversAllParts,
    assertOrderVisible,
    assertPickupTargetInScope,
    assertProductInScope,
    buildLocationParts,
    canDeclinePart,
    confirmPendingPartsInPlace,
    coversAllParts,
    depotInScope,
    depotResolverFromIds,
    draftPickupForScope,
    effectiveParts,
    isAllLocations,
    membersNamingLocations,
    orderFilter,
    orderVisible,
    partsInScope,
    productFilter,
    productInScope,
    StoredOrderPart,
} from '../../src/modules/team/domain/team-scope';
import { ownerTeamContext, TeamContext } from '../../src/modules/team/domain/team-context.types';
import { LocationRef, TeamScope } from '../../src/modules/team/domain/team-scope.types';
import { ERROR_CODES } from '../../src/core/error-codes';
import { applyLocationFilters } from '../../src/modules/inventory/repositories/agency-stock-level.repository';
import { PLANNED } from '../migrate-team-scope-indexes';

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

const codeOf = (fn: () => void): string | null => {
    try { fn(); return null; } catch (err) { return (err as { code?: string }).code ?? 'NO_CODE'; }
};
const statusOf = (fn: () => void): number | null => {
    try { fn(); return null; } catch (err) { return (err as { statusCode?: number }).statusCode ?? -1; }
};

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
const code = (rel: string): string => stripComments(read(rel));

/**
 * The body of a function. A signature ending in `(` is a method / function: its parameter list is
 * paren-matched (defaults like `opts = {}` contain braces) and the return type's `<…>` skipped.
 * Any other signature (`static x = asyncHandler`) is an arrow: the body follows the first `=>`.
 */
function bodyOf(src: string, signature: string): string {
    const at = src.indexOf(signature);
    if (at === -1) return '';
    let from: number;
    if (signature.endsWith('(')) {
        let depth = 0;
        let i = at + signature.length - 1;
        for (; i < src.length; i++) {
            if (src[i] === '(') depth++;
            else if (src[i] === ')') { depth--; if (depth === 0) break; }
        }
        let angle = 0;
        for (i = i + 1; i < src.length; i++) {
            if (src[i] === '<') angle++;
            else if (src[i] === '>' && src[i - 1] !== '=') angle = Math.max(0, angle - 1);
            else if (src[i] === '{' && angle === 0) break;
        }
        from = i;
    } else {
        const arrow = src.indexOf('=>', at);
        from = src.indexOf('{', arrow);
    }
    const open = from;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open, i + 1); }
    }
    return src.slice(open);
}

// ─── Fixtures ─────────────────────────────────────────────────────────────────
const id = (): string => new Types.ObjectId().toString();
const ADDR_A = id();
const ADDR_B = id();
const AGENCY = id();
const DEPOT_PRIMARY = id();
const DEPOT_TWO = id();
const OTHER_AGENCY = id();
const OTHER_DEPOT = id();

const facts = (defaultAgencyId: string | null = null): VendorScopeFacts => ({
    defaultAgencyId,
    depotIdsByAgency: new Map([[AGENCY, [DEPOT_PRIMARY, DEPOT_TWO]], [OTHER_AGENCY, [OTHER_DEPOT]]]),
});

function member(scope: Partial<TeamScope>): TeamContext {
    return {
        isOwner: false,
        memberId: id(),
        permissions: new Set(['orders.read', 'orders.manage', 'catalog.read', 'catalog.manage']),
        scope: { all: false, locations: [], include_unlocated: false, ...scope },
        topics: new Set(),
    };
}
const atA = member({ locations: [{ kind: 'vendor_address', id: ADDR_A }] });
const atB = member({ locations: [{ kind: 'vendor_address', id: ADDR_B }] });
const atPrimary = member({ locations: [{ kind: 'agency_depot', id: DEPOT_PRIMARY, agency_id: AGENCY }] });
const atDepotTwo = member({ locations: [{ kind: 'agency_depot', id: DEPOT_TWO, agency_id: AGENCY }] });
const onlineOnly = member({ include_unlocated: true });
const nowhere = member({});
const allMember = member({ all: true });
const owner = ownerTeamContext('vendor');

const json = (v: unknown): string => JSON.stringify(v);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 1 the filter builders');

assert('owner, "all locations" and a missing context → no filter at all ({})', () =>
    json(productFilter(owner, facts())) === '{}' && json(productFilter(allMember, facts())) === '{}'
    && json(productFilter(undefined, facts())) === '{}' && json(orderFilter(owner, facts())) === '{}');
assert('isAllLocations: owner / all / missing true; a limited member false', () =>
    isAllLocations(owner) && isAllLocations(allMember) && isAllLocations(null) && !isAllLocations(atA));
assert('a member with no location and no "online & services" matches NOTHING (never everything)', () =>
    json(productFilter(nowhere, facts())) === json(MATCH_NOTHING) && json(orderFilter(nowhere, facts())) === json(MATCH_NOTHING));

assert('product · vendor address → physical + vendor_address + that address id', () => {
    const f = productFilter(atA, facts()) as { $or: Array<Record<string, unknown>> };
    return f.$or.length === 1 && f.$or[0].type === 'physical'
        && f.$or[0]['delivery.pickup_location.source'] === 'vendor_address'
        && String(f.$or[0]['delivery.pickup_location.vendor_address_id']) === ADDR_A;
});
assert('⛔ product · PRIMARY depot → agency_address_id $nin the agency\'s OTHER depots (covers null + dangling)', () => {
    const f = productFilter(atPrimary, facts()) as { $or: Array<Record<string, unknown>> };
    const cond = f.$or[0]['delivery.pickup_location.agency_address_id'] as { $nin: unknown[] };
    return Array.isArray(cond.$nin) && cond.$nin.length === 1 && String(cond.$nin[0]) === DEPOT_TWO
        && String(f.$or[0]['delivery.agency_id']) === AGENCY;
});
assert('product · non-primary depot → that exact depot id (null does NOT match it)', () => {
    const f = productFilter(atDepotTwo, facts()) as { $or: Array<Record<string, unknown>> };
    return String(f.$or[0]['delivery.pickup_location.agency_address_id']) === DEPOT_TWO;
});
assert('⛔ product · the depot\'s agency is the vendor DEFAULT → delivery.agency_id $in [agency, null]', () => {
    const f = productFilter(atPrimary, facts(AGENCY)) as { $or: Array<Record<string, unknown>> };
    const cond = f.$or[0]['delivery.agency_id'] as { $in: unknown[] };
    return Array.isArray(cond.$in) && cond.$in.length === 2 && cond.$in.includes(null);
});
assert('product · unlocated → not physical | no pickup | address with no id | (no default) agency with no agency', () => {
    const f = productFilter(onlineOnly, facts(null)) as { $or: Array<Record<string, unknown>> };
    const withDefault = productFilter(onlineOnly, facts(AGENCY)) as { $or: Array<Record<string, unknown>> };
    return f.$or.length === 4 && withDefault.$or.length === 3
        && f.$or.some((c) => json(c) === json({ type: { $ne: 'physical' } }))
        && f.$or.some((c) => json(c) === json({ 'delivery.pickup_location': null }));
});

assert('order · stored parts by location OR (no parts) items by pickup — the two branches', () => {
    const f = orderFilter(atA, facts()) as { $or: Array<Record<string, unknown>> };
    return f.$or.length === 2 && 'location_parts' in f.$or[0]
        && json(f.$or[1]['location_parts.0']) === json({ $exists: false }) && 'items' in f.$or[1];
});
assert('⛔ order · old-order branch uses the same primary-depot $nin on the items', () => {
    const f = orderFilter(atPrimary, facts()) as { $or: Array<Record<string, any>> };
    const items = f.$or[1].items.$elemMatch.$or as Array<Record<string, any>>;
    return items.length === 1 && Array.isArray(items[0]['delivery.pickup_location.agency_address_id'].$nin);
});
assert('order · unlocated → a part with location null / an item with no pickup', () => {
    const f = orderFilter(onlineOnly, facts()) as { $or: Array<Record<string, any>> };
    const parts = f.$or[0].location_parts.$elemMatch.$or as Array<Record<string, unknown>>;
    return parts.some((c) => json(c) === json({ location: null }));
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2 parts');

const resolve = depotResolverFromIds(facts().depotIdsByAgency);
const item = (pickup: Record<string, unknown> | null, agencyId: string = AGENCY) => ({
    _id: new Types.ObjectId(),
    delivery: pickup ? { agency_id: agencyId, pickup_location: pickup } : undefined,
});
const itemA1 = item({ source: 'vendor_address', vendor_address_id: ADDR_A });
const itemA2 = item({ source: 'vendor_address', vendor_address_id: ADDR_A });
const itemB = item({ source: 'vendor_address', vendor_address_id: ADDR_B });
const itemNullDepot = item({ source: 'agency_storage', agency_address_id: null });
const itemDangling = item({ source: 'agency_storage', agency_address_id: id() });
const itemDigital = { _id: new Types.ObjectId() };

assert('depotResolverFromIds: null → primary, a live id → itself, a dangling id → primary', () =>
    resolve(AGENCY, null) === DEPOT_PRIMARY && resolve(AGENCY, DEPOT_TWO) === DEPOT_TWO
    && resolve(AGENCY, id()) === DEPOT_PRIMARY && resolve(id(), null) === null);

const mixed = buildLocationParts([itemA1, itemB, itemA2], resolve);
assert('checkout: items grouped by location, first-seen order, all pending, one part per place', () =>
    mixed.length === 2 && mixed[0].item_ids.length === 2 && mixed[1].item_ids.length === 1
    && String(mixed[0].location!.id) === ADDR_A && String(mixed[1].location!.id) === ADDR_B
    && mixed.every((p) => p.status === 'pending' && p.decided_at === null && p.reason === null));
assert('⛔ checkout: a null depot and a dangling depot both STORE the resolved primary id (one part)', () => {
    const parts = buildLocationParts([itemNullDepot, itemDangling], resolve);
    return parts.length === 1 && String(parts[0].location!.id) === DEPOT_PRIMARY
        && String(parts[0].location!.agency_id) === AGENCY && parts[0].location!.kind === 'agency_depot';
});
assert('checkout: a digital order → exactly one unlocated part with every item', () => {
    const parts = buildLocationParts([itemDigital, { _id: new Types.ObjectId() }], () => null);
    return parts.length === 1 && parts[0].location === null && parts[0].item_ids.length === 2;
});
assert('checkout: an agency with no depot on file → id null (only "all" covers it)', () => {
    const parts = buildLocationParts([item({ source: 'agency_storage', agency_address_id: null }, id())], resolve);
    return parts.length === 1 && parts[0].location!.id === null;
});

const storedOrder = (statuses: StoredOrderPart['status'][] = ['pending', 'pending']) => ({
    fulfillment_status: 'pending',
    items: [itemA1, itemB],
    location_parts: [
        { _id: new Types.ObjectId(), location: { kind: 'vendor_address' as const, id: ADDR_A, agency_id: null }, item_ids: [itemA1._id], status: statuses[0] },
        { _id: new Types.ObjectId(), location: { kind: 'vendor_address' as const, id: ADDR_B, agency_id: null }, item_ids: [itemB._id], status: statuses[1] },
    ] as StoredOrderPart[],
});
const oldOrder = { fulfillment_status: 'pending', items: [itemA1, itemB] };

assert('stored parts read back as they are (one location each, ids as strings)', () => {
    const parts = effectiveParts(storedOrder(), resolve);
    return parts.length === 2 && parts.every((p) => !p.implicit && p.id !== null && p.locations.length === 1);
});
assert('⛔ an order with NO parts → one implicit part, id null, at the UNION of its items\' locations', () => {
    const parts = effectiveParts(oldOrder, resolve);
    return parts.length === 1 && parts[0].implicit && parts[0].id === null && parts[0].locations.length === 2
        && parts[0].itemIds.length === 2 && parts[0].status === 'pending';
});
assert('an implicit part reads confirmed once the order has left pending', () =>
    effectiveParts({ ...oldOrder, fulfillment_status: 'processing' }, resolve)[0].status === 'confirmed');
assert('an EMPTY stored array is "no parts" too (implicit)', () =>
    effectiveParts({ ...oldOrder, location_parts: [] }, resolve)[0].implicit);

const parts = effectiveParts(storedOrder(), resolve);
const implicit = effectiveParts(oldOrder, resolve);
assert('partsInScope: the clerk at A gets part A only; the owner gets both', () =>
    partsInScope(parts, atA).length === 1 && partsInScope(parts, atA)[0].locations[0]!.id === ADDR_A
    && partsInScope(parts, owner).length === 2);
assert('⛔ coversAllParts: A-only does not cover a mixed order; owner / all do', () =>
    !coversAllParts(parts, atA) && coversAllParts(parts, owner) && coversAllParts(parts, allMember)
    && coversAllParts(parts, member({ locations: [{ kind: 'vendor_address', id: ADDR_A }, { kind: 'vendor_address', id: ADDR_B }] })));
assert('orderVisible: ANY part (a mixed order is visible to A and B); not to a depot clerk', () =>
    orderVisible(parts, atA) && orderVisible(parts, atB) && !orderVisible(parts, atPrimary) && !orderVisible(parts, nowhere));
assert('old orders: visible by any item location, covered only with every item location', () =>
    orderVisible(implicit, atA) && !coversAllParts(implicit, atA) && partsInScope(implicit, atA).length === 0);
assert('⛔ assertOrderVisible → ORDER_NOT_FOUND 404 (never 403)', () =>
    codeOf(() => assertOrderVisible(parts, atPrimary)) === ERROR_CODES.ORDER_NOT_FOUND
    && statusOf(() => assertOrderVisible(parts, atPrimary)) === 404 && codeOf(() => assertOrderVisible(parts, atA)) === null);
assert('⛔ assertCoversAllParts → 403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS for cancel, confirm AND refund', () =>
    (['cancel', 'confirm', 'refund'] as const).every((a) =>
        codeOf(() => assertCoversAllParts(parts, atA, a)) === ERROR_CODES.ORDER_CANCEL_NEEDS_ALL_LOCATIONS
        && statusOf(() => assertCoversAllParts(parts, atA, a)) === 403
        && codeOf(() => assertCoversAllParts(parts, owner, a)) === null));
assert('allPartsConfirmed: only when every part is confirmed (cannot_fulfil blocks it)', () =>
    allPartsConfirmed([{ status: 'confirmed' }, { status: 'confirmed' }])
    && !allPartsConfirmed([{ status: 'confirmed' }, { status: 'pending' }])
    && !allPartsConfirmed([{ status: 'confirmed' }, { status: 'cannot_fulfil' }]) && !allPartsConfirmed([]));
assert('confirmPendingPartsInPlace: pending → confirmed (system: by null), cannot_fulfil kept, count returned', () => {
    const o = storedOrder(['pending', 'cannot_fulfil']);
    const at = new Date();
    const n = confirmPendingPartsInPlace(o.location_parts, at, null);
    return n === 1 && o.location_parts[0].status === 'confirmed' && o.location_parts[0].decided_at === at
        && o.location_parts[0].decided_by_user_id === null && o.location_parts[1].status === 'cannot_fulfil';
});
assert('confirmPendingPartsInPlace on an order with no parts is a no-op (old orders)', () =>
    confirmPendingPartsInPlace(undefined, new Date(), null) === 0);

// TEAM-ACCOUNTS-PLAN § 2.4 D-1 (owner, 2026-12-24): payment confirms every part with no person's
// name on it, so "cannot fulfil" must stay open on such a part while the order is being prepared.
const USER = String(new Types.ObjectId());
assert('canDeclinePart: an unanswered part can be declined (any order state — the terminal check is separate)', () =>
    canDeclinePart({ status: 'pending', decidedByUserId: null }, 'pending')
    && canDeclinePart({ status: 'pending', decidedByUserId: null }, 'processing'));
assert('canDeclinePart: a part the SYSTEM confirmed (payment) can be declined while the order is processing', () =>
    canDeclinePart({ status: 'confirmed', decidedByUserId: null }, 'processing'));
assert('canDeclinePart: a part a PERSON confirmed is final', () =>
    !canDeclinePart({ status: 'confirmed', decidedByUserId: USER }, 'processing')
    && !canDeclinePart({ status: 'confirmed', decidedByUserId: USER }, 'pending'));
assert('canDeclinePart: once anything shipped (or the order ended) a system-confirmed part is final', () =>
    ['partially_shipped', 'shipped', 'partially_delivered', 'delivered', 'cancelled', 'returned', 'fulfilled', 'pending']
        .every((s) => !canDeclinePart({ status: 'confirmed', decidedByUserId: null }, s)));
assert('canDeclinePart: a part already marked cannot-fulfil cannot be marked again', () =>
    !canDeclinePart({ status: 'cannot_fulfil', decidedByUserId: null }, 'processing')
    && !canDeclinePart({ status: 'cannot_fulfil', decidedByUserId: USER }, 'pending'));

const productAt = (pickup: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
    ({ type: 'physical', delivery: { agency_id: AGENCY, pickup_location: pickup, ...extra } });
assert('productInScope: A sees A, not B; a null depot is the primary depot clerk\'s', () =>
    productInScope(productAt({ source: 'vendor_address', vendor_address_id: ADDR_A }), atA, facts())
    && !productInScope(productAt({ source: 'vendor_address', vendor_address_id: ADDR_B }), atA, facts())
    && productInScope(productAt({ source: 'agency_storage', agency_address_id: null }), atPrimary, facts())
    && !productInScope(productAt({ source: 'agency_storage', agency_address_id: null }), atDepotTwo, facts()));
assert('productInScope: a product with no own agency uses the vendor default', () =>
    productInScope({ type: 'physical', delivery: { agency_id: null, pickup_location: { source: 'agency_storage', agency_address_id: null } } }, atPrimary, facts(AGENCY))
    && !productInScope({ type: 'physical', delivery: { agency_id: null, pickup_location: { source: 'agency_storage', agency_address_id: null } } }, atPrimary, facts(null)));
assert('productInScope: services / digital are "online & services"', () =>
    productInScope({ type: 'service' }, onlineOnly, facts()) && !productInScope({ type: 'digital' }, atA, facts()));
assert('⛔ assertProductInScope → CATALOG_PRODUCT_NOT_FOUND 404', () =>
    codeOf(() => assertProductInScope(productAt({ source: 'vendor_address', vendor_address_id: ADDR_B }), atA, facts())) === ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND
    && statusOf(() => assertProductInScope(productAt({ source: 'vendor_address', vendor_address_id: ADDR_B }), atA, facts())) === 404);
assert('assertPickupTargetInScope → 422 TEAM_LOCATION_UNKNOWN outside; silent inside / for the owner', () =>
    codeOf(() => assertPickupTargetInScope(atA, { kind: 'vendor_address', id: ADDR_B })) === ERROR_CODES.TEAM_LOCATION_UNKNOWN
    && statusOf(() => assertPickupTargetInScope(atA, { kind: 'vendor_address', id: ADDR_B })) === 422
    && codeOf(() => assertPickupTargetInScope(atA, { kind: 'vendor_address', id: ADDR_A })) === null
    && codeOf(() => assertPickupTargetInScope(owner, null)) === null
    && codeOf(() => assertPickupTargetInScope(atA, null)) === ERROR_CODES.TEAM_LOCATION_UNKNOWN);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2b a limited member\'s new draft starts at their location (owner decision O-9)');

const always = (): boolean => true;
const never = (): boolean => false;
assert('owner / "all locations" / non-physical → no default (today\'s behaviour)', () =>
    draftPickupForScope(owner, 'physical', always) === null && draftPickupForScope(allMember, 'physical', always) === null
    && draftPickupForScope(atA, 'digital', always) === null && draftPickupForScope(atA, 'service', always) === null);
assert('"online & services" only (no place) → no default', () =>
    draftPickupForScope(onlineOnly, 'physical', always) === null && draftPickupForScope(nowhere, 'physical', always) === null);
assert('first location a business address → vendor_address + that id, no agency of its own', () => {
    const d = draftPickupForScope(atA, 'physical', always);
    return d !== null && d.pickupLocation.source === 'vendor_address' && d.pickupLocation.vendorAddressId === ADDR_A
        && d.pickupLocation.agencyAddressId === null && d.agencyId === undefined && d.reason === 'first_location';
});
assert('first location a usable depot → agency_storage + that depot, the depot\'s agency as the product\'s', () => {
    const d = draftPickupForScope(atDepotTwo, 'physical', (a, dep) => a === AGENCY && dep === DEPOT_TWO);
    return d !== null && d.pickupLocation.source === 'agency_storage' && d.pickupLocation.agencyAddressId === DEPOT_TWO
        && d.pickupLocation.vendorAddressId === null && d.agencyId === AGENCY && d.reason === 'first_location';
});
const depotThenAddress = member({ locations: [{ kind: 'agency_depot', id: DEPOT_TWO, agency_id: AGENCY }, { kind: 'vendor_address', id: ADDR_B }] });
assert('an UNUSABLE first depot falls back to the first business address in the scope', () => {
    const d = draftPickupForScope(depotThenAddress, 'physical', never);
    return d !== null && d.pickupLocation.source === 'vendor_address' && d.pickupLocation.vendorAddressId === ADDR_B
        && d.agencyId === undefined && d.reason === 'vendor_address_fallback';
});
assert('…and to nothing when the scope has no business address', () =>
    draftPickupForScope(atDepotTwo, 'physical', never) === null);
assert('the default is always INSIDE the member\'s scope (productInScope of the resulting product)', () => {
    const product = (d: ReturnType<typeof draftPickupForScope>) => ({
        type: 'physical',
        delivery: {
            agency_id: d?.agencyId ?? null,
            pickup_location: d ? { source: d.pickupLocation.source, vendor_address_id: d.pickupLocation.vendorAddressId, agency_address_id: d.pickupLocation.agencyAddressId } : null,
        },
    });
    return productInScope(product(draftPickupForScope(atA, 'physical', always)), atA, facts())
        && productInScope(product(draftPickupForScope(atDepotTwo, 'physical', always)), atDepotTwo, facts())
        && productInScope(product(draftPickupForScope(depotThenAddress, 'physical', never)), depotThenAddress, facts());
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 3 agency depots, the in-use check, the stock-row filter');

const agencyMember = member({ locations: [{ kind: 'agency_depot', id: DEPOT_TWO, agency_id: AGENCY }, { kind: 'agency_depot', id: OTHER_DEPOT, agency_id: OTHER_AGENCY }] });
assert('agencyDepotScope: owner → null (all); a member → only THIS agency\'s depots', () =>
    agencyDepotScope(ownerTeamContext('agency'), AGENCY) === null
    && json(agencyDepotScope(agencyMember, AGENCY)) === json([DEPOT_TWO]));
assert('depotInScope: unassigned (null) rows are "all locations" only', () =>
    depotInScope(null, null) && !depotInScope([DEPOT_TWO], null) && depotInScope([DEPOT_TWO], DEPOT_TWO) && !depotInScope([DEPOT_TWO], DEPOT_PRIMARY));

const rows = [
    { _id: id(), scope: { all: false, locations: [{ kind: 'vendor_address', id: ADDR_A }] } },
    { _id: id(), scope: { all: true, locations: [{ kind: 'vendor_address', id: ADDR_A }] } },
    { _id: id(), scope: { all: false, locations: [{ kind: 'agency_depot', id: DEPOT_TWO, agency_id: AGENCY }] } },
];
assert('membersNamingLocations: names the members limited to a removed place; "all" never counts', () => {
    const a: LocationRef[] = [{ kind: 'vendor_address', id: ADDR_A }];
    const d: LocationRef[] = [{ kind: 'agency_depot', id: DEPOT_TWO, agency_id: AGENCY }];
    return membersNamingLocations(rows, a).length === 1 && membersNamingLocations(rows, a)[0] === rows[0]
        && membersNamingLocations(rows, d).length === 1 && membersNamingLocations(rows, []).length === 0
        && membersNamingLocations(rows, [{ kind: 'vendor_address', id: ADDR_B }]).length === 0;
});

assert('applyLocationFilters: owner keeps today\'s behaviour (none / a depot / unassigned)', () => {
    const a: Record<string, unknown> = {}; applyLocationFilters(a, {});
    const b: Record<string, unknown> = {}; applyLocationFilters(b, { locationId: DEPOT_TWO });
    const c: Record<string, unknown> = {}; applyLocationFilters(c, { locationId: 'unassigned' });
    return !('location_id' in a) && String(b.location_id) === DEPOT_TWO && c.location_id === null;
});
assert('⛔ applyLocationFilters: a member → $in their depots; another depot or unassigned → nothing', () => {
    const a: Record<string, any> = {}; applyLocationFilters(a, { scopeLocationIds: [DEPOT_TWO] });
    const b: Record<string, any> = {}; applyLocationFilters(b, { scopeLocationIds: [DEPOT_TWO], locationId: DEPOT_PRIMARY });
    const c: Record<string, any> = {}; applyLocationFilters(c, { scopeLocationIds: [DEPOT_TWO], locationId: 'unassigned' });
    const d: Record<string, any> = {}; applyLocationFilters(d, { scopeLocationIds: [DEPOT_TWO], locationId: DEPOT_TWO });
    return a.location_id.$in.length === 1 && b.location_id.$in.length === 0 && c.location_id.$in.length === 0
        && String(d.location_id) === DEPOT_TWO;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 4 ⛔ source scans');

const productRoutes = code('src/modules/catalog/routes/vendor-products.routes.ts');
assert('vendor products router: router.param on id AND productId → productParamInScope; ruleId → unlocated', () =>
    /router\.param\('id', productParamInScope\)/.test(productRoutes)
    && /router\.param\('productId', productParamInScope\)/.test(productRoutes)
    && /router\.param\('ruleId',[\s\S]*?requireUnlocatedScope\(ERROR_CODES\.AVAILABILITY_RULE_NOT_FOUND,/.test(productRoutes));
assert('…and it is declared BEFORE the first route (a param hook after a route never runs for it)', () =>
    productRoutes.indexOf("router.param('id'") < productRoutes.indexOf('router.get('));

const productCtl = code('src/modules/catalog/controllers/vendor-product.controller.ts');
assert('product list applies productScopeFilterFor; bulk archive / status split by scope', () =>
    /productScopeFilterFor\(req\)/.test(bodyOf(productCtl, 'static listProducts'))
    && /splitByScope\(/.test(bodyOf(productCtl, 'static bulkArchive'))
    && /splitByScope\(/.test(bodyOf(productCtl, 'static bulkStatusChange')));
assert('product update guards the pickup DESTINATION (assertPickupTargetInScope)', () =>
    /assertPickupTargetInScope\(/.test(bodyOf(productCtl, 'static updateProduct')));
assert('O-9: the full-editor create AND duplicate give a limited member\'s draft their location', () => {
    const create = bodyOf(productCtl, 'static createProduct');
    const dup = bodyOf(productCtl, 'static duplicateProduct');
    return /draftPickupFor\(teamContextOf\(req\), input\.type\)/.test(create) && /delivery: \{/.test(create)
        && /draftPickupFor\(teamContextOf\(req\), duplicatedProduct\.type\)/.test(dup) && /mergeDeliveryConfig\(undefined,/.test(dup);
});
assert('O-9: ProductDraftService persists a given delivery (physical only, via mergeDeliveryConfig)', () =>
    /input\.delivery && input\.type === 'physical'[\s\S]{0,120}mergeDeliveryConfig\(undefined, input\.delivery\)/.test(
        code('src/modules/catalog/domain/services/ProductDraftService.ts')));
assert('O-9: a depot is usable only when its agency offers storage AND still has it', () => {
    const body = bodyOf(code('src/modules/team/services/team-scope-context.service.ts'), 'export async function draftPickupFor(');
    return /storage_based\?\.enabled === true/.test(body) && /depotIdsFor\(\[agencyId\]\)/.test(body) && /isAllLocations\(team\)/.test(body);
});
const simpleCtl = code('src/modules/catalog/controllers/vendor-simple-product.controller.ts');
assert('simple product create AND update guard the pickup destination', () =>
    /assertPickupTargetInScope\(/.test(bodyOf(simpleCtl, 'static createSimpleProduct'))
    && /assertPickupTargetInScope\(/.test(bodyOf(simpleCtl, 'static updateSimpleProduct')));

const invCtl = code('src/modules/catalog/controllers/vendor-inventory.controller.ts');
assert('vendor stock: alerts, bulk-update, history and reservations all read the scope', () =>
    /inScopeProductIds\(/.test(bodyOf(invCtl, 'getAlerts = asyncHandler'))
    && ['bulkUpdate = asyncHandler', 'getHistory = asyncHandler', 'getReservations = asyncHandler']
        .every((h) => /inScopeVariantIds\(/.test(bodyOf(invCtl, h))));

const srCtl = code('src/modules/stock-requests/controllers/stock-request.controller.ts');
assert('stock requests (both routers): create + list scoped, every :id verb asserts the request in scope', () =>
    /scopeProductIdsOf\(role, req\)/.test(bodyOf(srCtl, 'create: asyncHandler'))
    && /scopeProductIds/.test(bodyOf(srCtl, 'list: asyncHandler'))
    && ['getById: asyncHandler', 'approve: asyncHandler', 'reject: asyncHandler', 'withdraw: asyncHandler']
        .every((h) => /assertRequestInScope\(role, req, id\)/.test(bodyOf(srCtl, h))));
const srRepo = code('src/modules/stock-requests/repositories/stock-adjustment-request.repository.ts');
assert('…and the repository honours scopeProductIds', () => /filters\.scopeProductIds/.test(srRepo));

const agencyInv = code('src/modules/inventory/controllers/agency-inventory.controller.ts');
assert('agency inventory: every :id handler asserts the row, every :productId the product', () => {
    const ids = agencyInv.split('StockLevelIdParamSchema.parse(req.params);').slice(1);
    const prods = agencyInv.split('StoredProductIdParamSchema.parse(req.params);').slice(1);
    return ids.length === 6 && ids.every((s) => /^\s*await assertAgencyStockRowInScope\(req, id\)/.test(s))
        && prods.length === 3 && prods.every((s) => /^\s*await assertAgencyProductInScope\(req, productId\)/.test(s));
});
assert('agency inventory: list + summary pass the depot scope; transfer + change-depot guard the target', () =>
    /list\(selfId\(req\), query, agencyDepotScopeOf\(req\)\)/.test(agencyInv)
    && /summary\(selfId\(req\), query, agencyDepotScopeOf\(req\)\)/.test(agencyInv)
    && /assertAgencyDepotTargetInScope\(req, body\.toLocationId\)/.test(agencyInv)
    && /assertAgencyDepotTargetInScope\(req, locationId\)/.test(agencyInv));

for (const [file, codeName] of [
    ['src/modules/booking/routes/vendor-booking.routes.ts', 'BOOKING_NOT_FOUND'],
    ['src/modules/listings/routes/vendor-listing.routes.ts', 'LISTING_NOT_FOUND'],
    ['src/modules/listings/routes/vendor-lead.routes.ts', 'LISTING_LEAD_NOT_FOUND'],
] as const) {
    assert(`${path.basename(file)}: router-level "online & services" gate (${codeName})`, () =>
        code(file).replace(/\s+/g, '').includes(`router.use(requireUnlocatedScope(ERROR_CODES.${codeName}`));
}

const vendorRoutes = code('src/modules/vendor/routes.ts');
assert('vendor router: path-scoped order guard + entitlement gate, never a bare router.use', () =>
    /router\.use\('\/orders\/:id', orderParamInScope\)/.test(vendorRoutes)
    && /router\.use\('\/entitlements\/:id', requireUnlocatedScope\(/.test(vendorRoutes)
    && !/router\.use\(\s*orderParamInScope/.test(vendorRoutes) && !/router\.use\(\s*requireUnlocatedScope/.test(vendorRoutes));
assert('the two part routes exist and declare orders.manage', () =>
    /router\.post\('\/orders\/:id\/parts\/:partId\/confirm', SELLER, requirePermission\('orders\.manage'\), VendorOrderController\.confirmPart\)/.test(vendorRoutes)
    && /router\.post\('\/orders\/:id\/parts\/:partId\/cannot-fulfil', SELLER, requirePermission\('orders\.manage'\), VendorOrderController\.cannotFulfilPart\)/.test(vendorRoutes));

const orderCtl = code('src/modules/vendor/controller/vendor-order.controller.ts');
assert('vendor order controller: list, detail, status, bulk status, dispatch pass the team context', () =>
    ['static listOrders', 'static getOrderDetails', 'static updateFulfillmentStatus', 'static bulkUpdateFulfillmentStatus',
        'static dispatchToAgency', 'static bulkDispatchToAgency']
        .every((h) => /teamContextOf\(req\)/.test(bodyOf(orderCtl, h))));
assert('⛔ refund is WHOLE-ORDER like cancel (O-5): assertCoversAllParts(…, \'refund\') before the service', () => {
    const body = bodyOf(orderCtl, 'static refundOrder');
    return /assertCoversAllParts\(loaded\.parts, team, 'refund'\)/.test(body)
        && body.indexOf('assertCoversAllParts') < body.indexOf('vendorRefundService.refund');
});
assert('a note is read only through its own order (the guard checked :id)', () =>
    /note\.orderId !== req\.params\.id/.test(bodyOf(orderCtl, 'static getNote')));

const orderSvc = code('src/modules/orders/vendor-order.service.ts');
const updateBody = bodyOf(orderSvc, 'async updateFulfillmentStatus(');
assert('⛔ whole-order confirm and CANCEL need every part (assertCoversAllParts on processing | cancelled)', () =>
    /newStatus === 'processing' \|\| newStatus === 'cancelled'/.test(updateBody)
    && /assertCoversAllParts\(parts, team, newStatus === 'cancelled' \? 'cancel' : 'confirm'\)/.test(updateBody)
    && /assertOrderVisible\(parts, team\)/.test(updateBody));
assert('the whole-order write passes confirmPartsBy (pending parts confirmed in the same update)', () =>
    /updateFulfillmentStatus\(\s*orderId,\s*vendorId,\s*newStatus,\s*\{ confirmPartsBy:/.test(updateBody));
const confirmBody = bodyOf(orderSvc, 'async confirmPart(');
assert('⛔ confirmPart: CAS via decideLocationPart (409 on a miss), then the EXISTING transition', () =>
    /decideLocationPart\(orderId, vendorId, partId, 'confirmed'/.test(confirmBody)
    && /ORDER_PART_ALREADY_DECIDED, 409/.test(confirmBody)
    && /this\.updateFulfillmentStatus\(orderId, vendorId, 'processing', \{[^}]*viaParts: true/.test(confirmBody)
    && /this\.assertVendorTransition\(order, 'processing'\)/.test(confirmBody));
const cannotBody = bodyOf(orderSvc, 'async cannotFulfilPart(');
assert('⛔ cannotFulfilPart: judged by canDeclinePart (D-1), and the CAS is told which state it found', () =>
    /if \(!canDeclinePart\(part, order\.fulfillment_status\)\) throw createAppError\(ERROR_CODES\.ORDER_PART_ALREADY_DECIDED, 409\)/.test(cannotBody)
    && !/part\.status !== 'pending'/.test(cannotBody)
    && /\{ fromSystemConfirmed \}/.test(cannotBody));
assert('⛔ cannotFulfilPart: CAS, then order.part_cannot_fulfil published with the WP-9 payload', () =>
    /decideLocationPart\(orderId, vendorId, partId, 'cannot_fulfil'/.test(cannotBody)
    && /eventBus\.publish\('order\.part_cannot_fulfil'/.test(cannotBody)
    && ['orderId', 'vendorId', 'partId', 'location:', 'reason', 'decidedByUserId:'].every((k) => cannotBody.includes(k))
    && cannotBody.indexOf('decideLocationPart') < cannotBody.indexOf('eventBus.publish'));
assert('parts are answerable only when in the caller\'s scope (else ORDER_PART_NOT_FOUND)', () =>
    /!part \|\| !partInScope\(part, team\)\) throw createAppError\(ERROR_CODES\.ORDER_PART_NOT_FOUND, 404\)/.test(bodyOf(orderSvc, 'private async loadPartForDecision(')));
assert('list + detail: scope filter on the list, visibility on the detail, locationParts in both DTOs', () =>
    /orderScopeFilterFor\(vendorId, team\)/.test(bodyOf(orderSvc, 'async listOrders('))
    && /locationParts: partsByOrder\.get/.test(bodyOf(orderSvc, 'async listOrders('))
    && /assertOrderVisible\(/.test(bodyOf(orderSvc, 'async getOrderDetails('))
    && /^\s*locationParts,$/m.test(bodyOf(orderSvc, 'async getOrderDetails(')));
assert('the list builds locationParts in ONE batch for the page, never a lookup per order', () => {
    const list = bodyOf(orderSvc, 'async listOrders(');
    const batch = bodyOf(code('src/modules/team/services/team-scope-context.service.ts'), 'export async function locationPartsDtoByOrder(');
    return /locationPartsDtoByOrder\(vendorId, result\.data/.test(list)
        && !/locationPartsDto\(/.test(list)
        // one depot read for every order, one label pass for every part
        && (batch.match(/await depotIdsFor\(/g) ?? []).length === 1
        && (batch.match(/await labelsFor\(/g) ?? []).length === 1
        && !/for \(|\.map\(async/.test(batch);
});

const orderRepo = code('src/modules/orders/vendor-order.repository.ts');
const decideBody = bodyOf(orderRepo, 'async decideLocationPart(');
assert('⛔ decideLocationPart is a compare-and-set on the part being pending', () =>
    /\{ _id: new Types\.ObjectId\(partId\), status: 'pending' \}/.test(decideBody)
    && /location_parts: \{ \$elemMatch: part \}/.test(decideBody));
assert('⛔ D-1: …or, for a decline, on the part still being SYSTEM-confirmed on a processing order', () =>
    /\{ _id: new Types\.ObjectId\(partId\), status: 'confirmed', decided_by_user_id: null \}/.test(decideBody)
    // a READ of the order's state (`$eq`), so the census of writes to processing below ignores it
    && /fromSystemConfirmed \? \{ fulfillment_status: \{ \$eq: 'processing' \} \} : \{\}/.test(decideBody)
    && /status === 'cannot_fulfil' && opts\.fromSystemConfirmed/.test(decideBody));
assert('⛔ the repository\'s move to processing confirms pending parts in the SAME update', () => {
    const body = bodyOf(orderRepo, 'async updateFulfillmentStatus(');
    return /newStatus === 'processing'/.test(body) && /'location_parts\.\$\[p\]\.status': 'confirmed'/.test(body)
        && /arrayFilters: \[\{ 'p\.status': 'pending' \}\]/.test(body) && /'location_parts\.status': 'pending'/.test(body);
});

// Every move of an order to `processing`, anywhere in src/. A new one must be added HERE and must
// mark the parts confirmed.
function srcFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...srcFiles(full));
        else if (entry.endsWith('.ts')) out.push(full);
    }
    return out;
}
const processingWrites: string[] = [];
for (const abs of srcFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    const src = stripComments(readFileSync(abs, 'utf8'));
    const hits = src.match(/fulfillment_status\s*=\s*'processing'|fulfillment_status:\s*'processing'|\$set:\s*\{\s*fulfillment_status:\s*newStatus/g) ?? [];
    for (let i = 0; i < hits.length; i++) processingWrites.push(rel);
}
assert(`⛔ the census of order writes to processing is exactly the reviewed list (${processingWrites.length})`, () => {
    const expected = [
        'src/modules/orders/order.service.ts', 'src/modules/orders/order.service.ts', // payment success: physical, digital
        'src/modules/orders/vendor-order.repository.ts', 'src/modules/orders/vendor-order.repository.ts', // vendor status change (with parts / without)
    ];
    const ok = JSON.stringify([...processingWrites].sort()) === JSON.stringify(expected.sort());
    if (!ok) console.error(`      got: ${processingWrites.join(', ')}`);
    return ok;
});
const orderService = code('src/modules/orders/order.service.ts');
assert('⛔ payment success: EVERY `fulfillment_status = \'processing\'` is followed by confirmPendingPartsInPlace', () => {
    const chunks = orderService.split("fulfillment_status = 'processing';").slice(1);
    return chunks.length === 2 && chunks.every((c) => /^\s*confirmPendingPartsInPlace\(order\.location_parts/.test(c));
});
assert('⛔ the shipment aggregation confirms pending parts when it moves an order out of pending', () =>
    /order\.fulfillment_status === 'pending'\)\s*\{\s*confirmPendingPartsInPlace\(/.test(
        code('src/modules/orders/domain/services/OrderFulfillmentAggregationService.ts')));
assert('⛔ checkout writes parts in BOTH branches (physical: resolved depots; digital: one unlocated part)', () => {
    const body = bodyOf(orderService, 'private async buildVendorOrder(');
    return /order\.location_parts = buildLocationParts\(order\.items, makeDepotResolver\(depotsByAgency\)\)/.test(body)
        && /buildLocationParts\(orderItemsPayload, \(\) => null\)/.test(body) && /location_parts: digitalParts/.test(body)
        && body.indexOf('order.location_parts = buildLocationParts') < body.indexOf('await order.save({ session })');
});

const customerSurfaces = [
    'src/modules/orders/dto/customer-order.dto.ts',
    'src/modules/orders/customer-order.controller.ts',
    'src/modules/orders/services/customer-order-view.service.ts',
    ...srcFiles(path.join(ROOT, 'src/modules/bot-surface')).map((a) => path.relative(ROOT, a).split(path.sep).join('/')),
];
assert(`⛔ no customer DTO / bot-surface file mentions locationParts or location_parts (${customerSurfaces.length} files)`, () => {
    const leaks = customerSurfaces.filter((f) => /locationParts|location_parts/.test(code(f)));
    if (leaks.length) console.error(`      leaks: ${leaks.join(', ')}`);
    return leaks.length === 0;
});

assert('⛔ deleting a location in someone\'s scope: both delete paths call assertLocationsNotInTeamScope', () =>
    /assertLocationsNotInTeamScope\(\s*'vendor'/.test(bodyOf(code('src/modules/vendor/service/vendor-profile.service.ts'), 'private async assertRemovedAddressesNotInUse('))
    && /assertLocationsNotInTeamScope\(\s*'agency'/.test(bodyOf(code('src/modules/inventory/domain/services/depot-removal.guard.ts'), 'export async function assertRemovedDepotsAreEmpty(')));
assert('…which answers 409 TEAM_LOCATION_IN_USE with details.members', () =>
    /createAppError\(ERROR_CODES\.TEAM_LOCATION_IN_USE, 409, undefined, \{ members:/.test(code('src/modules/team/services/team-scope-context.service.ts')));
assert('every scope helper is a no-op for the owner (isAllLocations checked before any query)', () => {
    const svc = code('src/modules/team/services/team-scope-context.service.ts');
    return ['export async function loadVendorScopeFacts(', 'export async function productScopeFilterFor(',
        'export async function isProductInScope(', 'export function productParamInScope(',
        'export async function inScopeProductIds(', 'export async function orderScopeFilterFor(',
        'export function orderParamInScope(', 'export function requireUnlocatedScope(']
        .every((sig) => /isAllLocations\(team\)/.test(bodyOf(svc, sig)));
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 5 the index migration mirrors the schema declarations');

const productModel = code('src/modules/catalog/models/product.model.ts');
const orderModel = code('src/modules/orders/order.model.ts');
assert('five planned indexes, each declared BY NAME on its schema with the same keys', () =>
    PLANNED.length === 5 && PLANNED.every((p) => {
        const model = p.collection === 'products' ? productModel : orderModel;
        const at = model.indexOf(`name: '${p.name}'`);
        if (at === -1) return false;
        const decl = model.slice(model.lastIndexOf('.index(', at), at);
        return Object.keys(p.key).every((k) => decl.includes(`'${k}': 1`) || decl.includes(`${k}: 1`));
    }));
assert('the migration is registered in scripts/migrate.ts and package.json', () =>
    /name: 'migrate:team-scope-indexes'/.test(read('scripts/migrate.ts'))
    && /"migrate:team-scope-indexes": "ts-node scripts\/migrate-team-scope-indexes\.ts"/.test(read('package.json')));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

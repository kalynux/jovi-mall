/**
 * test:team-notify — staff notifications, push per app, staff tickets, the owner's calendar
 * (TEAM-ACCOUNTS-PLAN WP-9). DB-free.
 *
 *   § 1  the recipient matcher — topic coverage, extra topics, every location-match kind,
 *        `requiresAllLocations`, inactive / suspended / invited members excluded, the owner
 *        always included (and never copied), owner-only situations
 *   § 2  the language choice
 *   § 3  the opt-in gate and the business's channel
 *   § 4  the push app filter (app OR null), the registration validator
 *   § 5  the inbox filter (owner = null)
 *   § 6  staff tickets — the scope rule and the delegation grant
 *   § 7  the new situation's catalog entry, complete in all five languages
 *   § 8  ⛔ source scans — every dispatch passes a topic; the owner's delivery runs first and
 *        unchanged; inbox queries carry the recipient; no staff path writes the preference
 *        row; every push names its app; the calendar reads resolve the owner; tickets wire the
 *        param guard; the cannot-fulfil event is subscribed
 *
 * ⚠ Imports only pure files (plus the catalog and a Zod validator). The handlers, repositories
 * and services are SCANNED.
 *
 * Run: npm run test:team-notify
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Types } from 'mongoose';

import {
    AudienceMemberRow,
    AudienceQuery,
    customRoleIdsOfRows,
    locationMatchFor,
    memberCopyKey,
    memberReceives,
    memberSecondaryChannel,
    planAudience,
    recipientLanguage,
} from '../../src/modules/notifications/team/team-notification-audience';
import { inboxRecipientFilter } from '../../src/modules/notifications/team/inbox-recipient';
import { PUSH_APPS, deviceMatchesApp, deviceTokenFilter, isPushApp } from '../../src/modules/notifications/domain/push-app';
import { RegisterDeviceTokenSchema } from '../../src/modules/notifications/validators/device-token.validator';
import { findTopic } from '../../src/modules/team/domain/team-notification-topics';
import { staffTicketVisible, scopeLookupsFor, TicketScopeFacts } from '../../src/modules/tickets/domain/ticket-team-scope';
import { isDelegatedFollower, runAsDelegatedFollower } from '../../src/modules/tickets/services/ticket-delegation.context';
import {
    NOTIFICATION_CATALOG,
    VENDOR_IN_WINDOW_ONLY_SITUATIONS,
    assertCatalogComplete,
    renderInApp,
    renderButton,
} from '../../src/modules/notifications/catalog/notification-catalog';
import {
    AGENCY_IN_WINDOW_ONLY_SITUATIONS,
    AGENCY_NOTIFICATION_CATALOG,
    agencyWhatsAppTemplateName,
    assertAgencyCatalogComplete,
    renderAgencyButton,
    renderAgencyInApp,
} from '../../src/modules/notifications/catalog/agency-notification-catalog';
import { SUPPORTED_LANGUAGES } from '../../src/core/constants/languages';

let passed = 0;
let failed = 0;

function assert(name: string, fn: () => boolean): void {
    let ok: boolean;
    try {
        ok = fn();
    } catch (error) {
        ok = false;
        console.log(`    threw: ${(error as Error).message}`);
    }
    if (ok) {
        passed++;
        console.log(`  ✓ ${name}`);
    } else {
        failed++;
        console.log(`  ✗ ${name}`);
    }
}

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');
const code = (rel: string): string => read(`src/${rel}`);

/** The text of a method / function body starting at `signature` (brace-balanced). */
function bodyOf(source: string, signature: string): string {
    const at = source.indexOf(signature);
    if (at === -1) return '';
    // The body's `{` is the first one that ENDS a line after the parameter list — a return type
    // like `Promise<{ data: …; total: number }>` opens a brace too, mid-line.
    const after = source.slice(source.indexOf(')', at));
    const m = after.match(/\{[ \t]*\r?\n/);
    if (!m || m.index === undefined) return '';
    const open = source.indexOf(')', at) + m.index;
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(open, i + 1);
        }
    }
    return source.slice(open);
}

/** Every `this.dispatch({ … })` argument block in a file. */
function dispatchBlocks(source: string): string[] {
    const blocks: string[] = [];
    let at = source.indexOf('this.dispatch({');
    while (at !== -1) {
        const open = source.indexOf('{', at);
        let depth = 0;
        let end = open;
        for (let i = open; i < source.length; i++) {
            if (source[i] === '{') depth++;
            else if (source[i] === '}') {
                depth--;
                if (depth === 0) { end = i; break; }
            }
        }
        blocks.push(source.slice(open, end + 1));
        at = source.indexOf('this.dispatch({', end);
    }
    return blocks;
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

const oid = (): string => new Types.ObjectId().toString();
const OWNER = oid();
const ADDRESS_A = oid();
const ADDRESS_B = oid();
const AGENCY = oid();
const DEPOT_1 = oid();
const DEPOT_2 = oid();

const atA = { kind: 'vendor_address' as const, id: ADDRESS_A };
const atB = { kind: 'vendor_address' as const, id: ADDRESS_B };
const depot1 = { kind: 'agency_depot' as const, id: DEPOT_1, agency_id: AGENCY };
const depot2 = { kind: 'agency_depot' as const, id: DEPOT_2, agency_id: AGENCY };

const ALL = { all: true, locations: [], include_unlocated: true };

function row(
    over: Partial<AudienceMemberRow> & { preset?: string; presets?: string[] } = {},
): AudienceMemberRow {
    const presets = over.presets ?? [over.preset ?? 'order_handler'];
    return {
        _id: over._id ?? oid(),
        user_id: over.user_id === undefined ? oid() : over.user_id,
        status: over.status ?? 'active',
        roles: over.roles ?? presets.map((key) => ({ kind: 'preset', key })),
        extra_topics: over.extra_topics ?? [],
        scope: over.scope ?? { all: false, locations: [atA], include_unlocated: false },
        personal: over.personal ?? { notification_opt_in: false, language: null },
    };
}

const vendorQuery = (topic: string | null, locations: AudienceQuery['locations'], extra: Partial<AudienceQuery> = {}): AudienceQuery => ({
    businessType: 'vendor',
    vendorKind: 'seller',
    topic,
    locations,
    excludeUserIds: [OWNER],
    ...extra,
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 1 the recipient matcher');

assert('a member whose roles cover the topic and whose location is on the order receives it', () =>
    memberReceives(row(), [], vendorQuery('orderCreated', [atA])));

assert('…and a member at ANOTHER location does not', () =>
    !memberReceives(row(), [], vendorQuery('orderCreated', [atB])));

assert('order_parts = ANY part: a mixed order (A + B) reaches the clerk at A', () =>
    memberReceives(row(), [], vendorQuery('orderCreated', [atA, atB])));

assert('a member whose roles do NOT cover the topic does not receive it (catalog editor, new order)', () =>
    !memberReceives(row({ preset: 'catalog_editor' }), [], vendorQuery('orderCreated', [atA])));

assert('a financial topic never reaches a preset holder (Manager, payoutUpdates)', () =>
    !memberReceives(row({ preset: 'manager', scope: ALL }), [], vendorQuery('payoutUpdates', null)));

assert('…but an EXTRA topic the owner gave does (D-3 / D-5)', () =>
    memberReceives(row({ preset: 'support', extra_topics: ['payoutUpdates'], scope: ALL }), [], vendorQuery('payoutUpdates', null)));

assert('an extra topic that is not in the catalog is ignored (a retired topic cannot break a row)', () =>
    !memberReceives(row({ preset: 'support', extra_topics: ['noSuchTopic'], scope: ALL }), [], vendorQuery('noSuchTopic', null)));

assert('a CUSTOM role covers what its permissions cover', () => {
    const roleId = oid();
    const member = row({ roles: [{ kind: 'custom', role_id: roleId }] });
    return memberReceives(member, [{ _id: roleId, permissions: ['orders.read'] }], vendorQuery('orderCreated', [atA]))
        && !memberReceives(member, [], vendorQuery('orderCreated', [atA]));
});

assert('customRoleIdsOfRows collects every custom role once (one find loads them all)', () => {
    const r = oid();
    const ids = customRoleIdsOfRows([row({ roles: [{ kind: 'custom', role_id: r }] }), row({ roles: [{ kind: 'custom', role_id: r }, { kind: 'preset', key: 'support' }] })]);
    return ids.length === 1 && ids[0] === r;
});

assert('orderPartCannotFulfil needs ALL the order\'s locations (requiresAllLocations)', () =>
    !memberReceives(row(), [], vendorQuery('orderPartCannotFulfil', [atA, atB]))
    && memberReceives(row({ scope: { all: false, locations: [atA, atB], include_unlocated: false } }), [], vendorQuery('orderPartCannotFulfil', [atA, atB]))
    && memberReceives(row({ scope: ALL }), [], vendorQuery('orderPartCannotFulfil', [atA, atB])));

assert('…and needs orders.manage — the Accountant (orders.read) gets the new order but not cannot-fulfil', () =>
    memberReceives(row({ preset: 'accountant' }), [], vendorQuery('orderCreated', [atA]))
    && !memberReceives(row({ preset: 'accountant' }), [], vendorQuery('orderPartCannotFulfil', [atA])));

assert('unlocated (bookings) = only members holding "online & services"', () =>
    memberReceives(row({ scope: { all: false, locations: [atA], include_unlocated: true } }), [], vendorQuery('bookingCreated', null))
    && !memberReceives(row(), [], vendorQuery('bookingCreated', null)));

assert('depot = the depot the event is about (vendor agencyStorageUpdates, catalog editor at depot 1)', () => {
    const editor = row({ preset: 'catalog_editor', scope: { all: false, locations: [depot1], include_unlocated: false } });
    return memberReceives(editor, [], vendorQuery('agencyStorageUpdates', [depot1]))
        && !memberReceives(editor, [], vendorQuery('agencyStorageUpdates', [depot2]));
});

assert('none = every member holding the topic, whatever their locations (storageAlert)', () =>
    memberReceives(row({ preset: 'catalog_editor', scope: { all: false, locations: [], include_unlocated: false } }), [], vendorQuery('storageAlert', null)));

assert('locations UNKNOWN (null) on an order topic → only "all locations" members', () =>
    !memberReceives(row(), [], vendorQuery('orderCreated', null))
    && memberReceives(row({ scope: ALL }), [], vendorQuery('orderCreated', null))
    && !memberReceives(row(), [], vendorQuery('orderCreated', [])));

assert('suspended, invited and removed rows receive nothing', () =>
    ['suspended', 'invited', 'removed'].every((status) =>
        !memberReceives(row({ status, scope: ALL }), [], vendorQuery('orderCreated', [atA]))));

assert('a row without a user receives nothing', () =>
    !memberReceives(row({ user_id: null, scope: ALL }), [], vendorQuery('orderCreated', [atA])));

assert('an owner-only situation (topic null) reaches no member', () =>
    !memberReceives(row({ preset: 'manager', scope: ALL }), [], vendorQuery(null, null)));

assert('the OWNER is always in the plan and never receives a member copy (excluded by user id)', () => {
    const ownerRow = row({ user_id: OWNER, preset: 'manager', scope: ALL });
    const plan = planAudience([ownerRow, row()], [], vendorQuery('orderCreated', [atA]));
    return plan.owner === true && plan.members.length === 1 && plan.members[0].userId !== OWNER;
});

assert('the person who caused the event is not copied (excludeUserIds)', () => {
    const decider = row({ scope: ALL });
    return planAudience([decider], [], vendorQuery('orderPartCannotFulfil', [atA], { excludeUserIds: [OWNER, String(decider.user_id)] })).members.length === 0;
});

assert('one copy per person even if a row repeats', () => {
    const u = oid();
    return planAudience([row({ user_id: u, scope: ALL }), row({ user_id: u, scope: ALL })], [], vendorQuery('orderCreated', [atA])).members.length === 1;
});

assert('a provider\'s seller keys are inert — order topics reach no provider member', () =>
    !memberReceives(row({ scope: ALL }), [], vendorQuery('orderCreated', [atA], { vendorKind: 'provider' })));

assert('agency: a Dispatcher gets new deliveries (none), a Warehouse clerk only their depot\'s stock requests', () => {
    const q = (topic: string, locations: AudienceQuery['locations']): AudienceQuery =>
        ({ businessType: 'agency', topic, locations, excludeUserIds: [OWNER] });
    const dispatcher = row({ preset: 'dispatcher', scope: { all: false, locations: [], include_unlocated: false } });
    const clerk = row({ preset: 'warehouse', scope: { all: false, locations: [depot1], include_unlocated: false } });
    return memberReceives(dispatcher, [], q('shipmentAssigned', null))
        && !memberReceives(dispatcher, [], q('stockRequestUpdates', [depot1]))
        && memberReceives(clerk, [], q('stockRequestUpdates', [depot1]))
        && !memberReceives(clerk, [], q('stockRequestUpdates', [depot2]))
        && !memberReceives(clerk, [], q('codDepositUpdates', null));
});

assert('O-19: listingUpdates is covered by listings.manage and follows "online & services"', () => {
    const topic = findTopic('vendor', 'listingUpdates');
    return !!topic && topic.permission === 'listings.manage' && topic.locationMatch === 'unlocated' && !topic.financial;
});

assert('O-19: a PROVIDER\'s member holding listings.manage receives listing news — with the bucket, not without', () => {
    const roleId = oid();
    const custom = [{ _id: roleId, permissions: ['listings.manage'] }];
    const withBucket = row({ roles: [{ kind: 'custom', role_id: roleId }], scope: { all: false, locations: [], include_unlocated: true } });
    const withoutBucket = row({ roles: [{ kind: 'custom', role_id: roleId }], scope: { all: false, locations: [atA], include_unlocated: false } });
    const q = vendorQuery('listingUpdates', null, { vendorKind: 'provider' });
    return memberReceives(withBucket, custom, q) && !memberReceives(withoutBucket, custom, q)
        && memberReceives(row({ preset: 'manager', scope: ALL }), [], q);
});

assert('O-19: a member WITHOUT listings.manage gets no listing news (Support preset)', () =>
    !memberReceives(row({ preset: 'support', scope: ALL }), [], vendorQuery('listingUpdates', null, { vendorKind: 'provider' })));

assert('O-19: listings.manage is a provider key — inert for a seller\'s member', () =>
    !memberReceives(row({ preset: 'manager', scope: ALL }), [], vendorQuery('listingUpdates', null, { vendorKind: 'seller' })));

assert('locationMatchFor: an "all locations" scope matches every kind', () =>
    (['orderCreated', 'bookingCreated', 'agencyStorageUpdates', 'storageAlert', 'orderPartCannotFulfil'] as const)
        .every((key) => locationMatchFor(findTopic('vendor', key)!, ALL, null)));

assert('the member copy key is distinct per member and derived from the owner\'s key', () =>
    memberCopyKey('order.created:1:2', 'm1') === 'order.created:1:2:tm:m1'
    && memberCopyKey('k', 'a') !== memberCopyKey('k', 'b'));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2 the language choice');

assert('the member\'s own language wins', () => recipientLanguage('fr', 'en') === 'fr');
assert('no language of their own → the business\'s', () => recipientLanguage(null, 'pt') === 'pt');
assert('an unknown stored language → the business\'s', () => recipientLanguage('xx' as never, 'es') === 'es');
assert('planAudience carries a member\'s language, and null for an unsupported one', () => {
    const plan = planAudience([
        row({ scope: ALL, personal: { notification_opt_in: false, language: 'ar' } }),
        row({ scope: ALL, personal: { notification_opt_in: false, language: 'xx' } }),
    ], [], vendorQuery('orderCreated', [atA]));
    return plan.members[0].language === 'ar' && plan.members[1].language === null;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 3 the opt-in gate and the business\'s channel');

const has = { telegram: true, whatsapp: true, email: true };
assert('not opted in → no secondary channel, whatever the business chose', () =>
    memberSecondaryChannel(false, { telegramEnabled: true }, has) === null);
assert('opted in → the BUSINESS\'s channel', () =>
    memberSecondaryChannel(true, { emailEnabled: true }, has) === 'email'
    && memberSecondaryChannel(true, { whatsappEnabled: true }, has) === 'whatsapp');
assert('…only if the member has that channel of their own', () =>
    memberSecondaryChannel(true, { telegramEnabled: true }, { telegram: false, whatsapp: true, email: true }) === null);
assert('the business chose none → none', () => memberSecondaryChannel(true, {}, has) === null);
assert('several on → the platform priority telegram > email > whatsapp', () =>
    memberSecondaryChannel(true, { telegramEnabled: true, emailEnabled: true, whatsappEnabled: true }, has) === 'telegram'
    && memberSecondaryChannel(true, { telegramEnabled: true, emailEnabled: true }, { telegram: false, whatsapp: false, email: true }) === 'email');
assert('planAudience carries the opt-in flag (default off)', () => {
    const plan = planAudience([row({ scope: ALL, personal: { notification_opt_in: true, language: null } }), row({ scope: ALL, personal: null })], [], vendorQuery('orderCreated', [atA]));
    return plan.members[0].optIn === true && plan.members[1].optIn === false;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 4 push per app (O-2)');

assert('the four apps', () => PUSH_APPS.join(',') === 'vendor,agency,agent,customer' && isPushApp('agent') && !isPushApp('admin'));
assert('a device of the named app receives it', () => deviceMatchesApp('vendor', 'vendor'));
assert('a device of ANOTHER app does not (an agent-app token, a vendor alert)', () => !deviceMatchesApp('agent', 'vendor'));
assert('a legacy device (null / absent app) still receives everything', () =>
    deviceMatchesApp(null, 'vendor') && deviceMatchesApp(undefined, 'agency'));
assert('no filter → every device (a caller that names no app)', () => deviceMatchesApp('agent', null));
assert('the query filter is `app: { $in: [app, null] }` (null also matches an absent field)', () => {
    const f = deviceTokenFilter(oid(), 'vendor') as { app?: { $in: unknown[] } };
    return !!f.app && f.app.$in.length === 2 && f.app.$in[0] === 'vendor' && f.app.$in[1] === null;
});
assert('no app → no app clause', () => !('app' in deviceTokenFilter(oid())));
assert('registration accepts an optional app, and refuses an unknown one', () =>
    RegisterDeviceTokenSchema.safeParse({ token: 't', platform: 'web', app: 'agency' }).success
    && RegisterDeviceTokenSchema.safeParse({ token: 't', platform: 'web' }).success
    && !RegisterDeviceTokenSchema.safeParse({ token: 't', platform: 'web', app: 'admin' }).success);

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 5 the inbox filter');

assert('the owner\'s inbox is `recipientMemberId: null`', () => inboxRecipientFilter(null).recipientMemberId === null
    && inboxRecipientFilter(undefined).recipientMemberId === null);
assert('a staff inbox is their own member id', () => {
    const m = oid();
    return String(inboxRecipientFilter(m).recipientMemberId) === m;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 6 staff tickets');

const facts = (over: Partial<TicketScopeFacts> = {}): TicketScopeFacts => ({
    allLocations: false,
    includeUnlocated: false,
    orderVisible: new Map(),
    shipmentOrder: new Map(),
    productVisible: new Map(),
    ...over,
});
const ORDER_IN = oid();
const ORDER_OUT = oid();
const SHIP = oid();
const PROD = oid();

assert('all locations → every business ticket', () =>
    staffTicketVisible({ entity_type: 'ORDER', entity_id: ORDER_OUT }, 'vendor', facts({ allLocations: true })));
assert('vendor ORDER ticket: visible only when the order is', () =>
    staffTicketVisible({ entity_type: 'ORDER', entity_id: ORDER_IN }, 'vendor', facts({ orderVisible: new Map([[ORDER_IN, true]]) }))
    && !staffTicketVisible({ entity_type: 'ORDER', entity_id: ORDER_OUT }, 'vendor', facts({ orderVisible: new Map([[ORDER_OUT, false]]) }))
    && !staffTicketVisible({ entity_type: 'ORDER', entity_id: oid() }, 'vendor', facts()));
assert('vendor SHIPMENT ticket follows its order', () =>
    staffTicketVisible({ entity_type: 'SHIPMENT', entity_id: SHIP }, 'vendor', facts({ shipmentOrder: new Map([[SHIP, ORDER_IN]]), orderVisible: new Map([[ORDER_IN, true]]) }))
    && !staffTicketVisible({ entity_type: 'SHIPMENT', entity_id: SHIP }, 'vendor', facts({ shipmentOrder: new Map([[SHIP, ORDER_OUT]]) })));
assert('PRODUCT ticket: visible only when the product is in scope (vendor and agency)', () =>
    staffTicketVisible({ entity_type: 'PRODUCT', entity_id: PROD }, 'vendor', facts({ productVisible: new Map([[PROD, true]]) }))
    && !staffTicketVisible({ entity_type: 'PRODUCT', entity_id: PROD }, 'agency', facts({ productVisible: new Map([[PROD, false]]) })));
assert('BOOKING / LISTING_LEAD tickets follow the "online & services" bucket (vendor)', () =>
    !staffTicketVisible({ entity_type: 'BOOKING', entity_id: oid() }, 'vendor', facts())
    && staffTicketVisible({ entity_type: 'LISTING_LEAD', entity_id: oid() }, 'vendor', facts({ includeUnlocated: true })));
assert('a general ticket is visible; an agency ORDER ticket is never location-limited (Q-3)', () =>
    staffTicketVisible({ entity_type: 'OTHER', entity_id: oid() }, 'vendor', facts())
    && staffTicketVisible({ entity_type: 'ORDER', entity_id: ORDER_OUT }, 'agency', facts()));
assert('scopeLookupsFor asks only what the kind needs', () => {
    const v = scopeLookupsFor([{ entity_type: 'ORDER', entity_id: ORDER_IN }, { entity_type: 'SHIPMENT', entity_id: SHIP }, { entity_type: 'PRODUCT', entity_id: PROD }, { entity_type: 'ORDER', entity_id: 'junk' }], 'vendor');
    const a = scopeLookupsFor([{ entity_type: 'ORDER', entity_id: ORDER_IN }, { entity_type: 'PRODUCT', entity_id: PROD }], 'agency');
    return v.orderIds.length === 1 && v.shipmentIds.length === 1 && v.productIds.length === 1
        && a.orderIds.length === 0 && a.productIds.length === 1;
});
assert('the delegation grant holds for exactly one (user, ticket) pair, inside its scope only', () => {
    const user = oid();
    const ticket = oid();
    const outside = isDelegatedFollower(ticket, user);
    const inside = runAsDelegatedFollower({ userId: user, ticketId: ticket }, () =>
        isDelegatedFollower(ticket, user) && !isDelegatedFollower(oid(), user) && !isDelegatedFollower(ticket, oid()));
    return !outside && inside && !isDelegatedFollower(ticket, user);
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 7 the new situation (order.part_cannot_fulfil)');

assert('the catalog boots (assertCatalogComplete does not throw)', () => { assertCatalogComplete(); return true; });
assert('its copy exists in all five languages and names the order', () =>
    SUPPORTED_LANGUAGES.every((lang) => {
        const base = NOTIFICATION_CATALOG['order.part_cannot_fulfil'].base[lang];
        return !!base && !!base.subject && base.body.includes('{{orderNumber}}') && base.body.includes('{{locationName}}');
    }));
assert('it renders with no placeholder left, in every language', () =>
    SUPPORTED_LANGUAGES.every((lang) => {
        const r = renderInApp('order.part_cannot_fulfil', lang, { orderNumber: 'A-1', locationName: 'Depot', reasonSuffix: ' — “x”', orderId: oid() });
        return !/\{\{/.test(r.title + r.message);
    }));
assert('it links to the order', () => renderButton('order.part_cannot_fulfil', 'en', { orderId: 'abc' }, undefined)?.urlSuffix === 'orders/abc');
assert('no WhatsApp template yet → listed as in-window only (the boot check enforces both ways)', () =>
    VENDOR_IN_WINDOW_ONLY_SITUATIONS.has('order.part_cannot_fulfil') && !NOTIFICATION_CATALOG['order.part_cannot_fulfil'].whatsapp.template);
const vendorModel = code('modules/notifications/models/vendor-notification.model.ts');
assert('it is in the type union AND the hand-kept schema enum', () =>
    (vendorModel.match(/'order\.part_cannot_fulfil'/g) ?? []).length >= 2);
const prefModel = code('modules/notifications/models/vendor-notification-preference.model.ts');
const prefRepo = code('modules/notifications/repositories/vendor-notification-preference.repository.ts');
assert('the owner can mute it: preference key `orderPartCannotFulfil`, default ON, `undefined` = ON', () =>
    /orderPartCannotFulfil: boolean;/.test(prefModel)
    && /orderPartCannotFulfil: \{\s*type: Boolean,\s*default: true/.test(prefModel)
    && /orderPartCannotFulfil \?\? current\.preferences\.orderPartCannotFulfil \?\? true/.test(prefRepo)
    && /orderPartCannotFulfil: z\.boolean\(\)\.optional\(\)/.test(code('modules/vendor/validators/vendor-notification.validator.ts')));
assert('O-19: the owner can mute their own listing news: `listingUpdates`, default ON, `undefined` = ON', () =>
    /listingUpdates: boolean;/.test(prefModel)
    && /listingUpdates: \{\s*type: Boolean,\s*default: true/.test(prefModel)
    && /listingUpdates \?\? current\.preferences\.listingUpdates \?\? true/.test(prefRepo)
    && /listingUpdates: true/.test(prefRepo)
    && /listingUpdates: z\.boolean\(\)\.optional\(\)/.test(code('modules/vendor/validators/vendor-notification.validator.ts')));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 8 source scans');

const vendorHandler = code('modules/notifications/services/vendor-notification-event-handler.service.ts');
const agencyHandler = code('modules/notifications/services/agency-notification-event-handler.service.ts');

for (const [label, source] of [['vendor', vendorHandler], ['agency', agencyHandler]] as const) {
    const blocks = dispatchBlocks(source);
    assert(`${label}: the dispatch scan found the call sites (a silent zero would be a false green)`, () => blocks.length >= 30);
    assert(`${label}: EVERY dispatch(...) passes a topic`, () => blocks.every((b) => /\btopic: (null|'[A-Za-z]+')/.test(b)));
    assert(`${label}: every named topic exists in the ${label} catalog`, () =>
        blocks.every((b) => {
            const m = b.match(/\btopic: '([A-Za-z]+)'/);
            return !m || !!findTopic(label, m[1]);
        }));
    assert(`${label}: an order_parts / depot topic always says where (locations:)`, () =>
        blocks.every((b) => {
            const m = b.match(/\btopic: '([A-Za-z]+)'/);
            const topic = m ? findTopic(label, m[1]) : undefined;
            if (!topic || (topic.locationMatch !== 'order_parts' && topic.locationMatch !== 'depot')) return true;
            return /\blocations: \{/.test(b);
        }));
    assert(`${label}: no preference gate returns early any more — the owner's mute is ownerMuted`, () =>
        !/if \(!?(?:prefs|codPrefs)\.preferences\.\w+(?: === false)?\) (?:return|continue);/.test(source));
    const dispatch = bodyOf(source, 'private async dispatch(');
    assert(`${label}: dispatch delivers to the owner FIRST, then fans out`, () =>
        dispatch.indexOf('deliverToOwner(') > -1 && dispatch.indexOf('deliverToOwner(') < dispatch.indexOf('fanOutToTeam('));
    assert(`${label}: the owner copy carries no recipientMemberId (it is the owner's)`, () =>
        !/recipientMemberId/.test(bodyOf(source, 'private async deliverToOwner(')));
    assert(`${label}: a staff copy carries the member id and its own idempotency key`, () => {
        const body = bodyOf(source, 'private async deliverToMember(');
        return /recipientMemberId: member\.memberId/.test(body) && /memberCopyKey\(params\.idempotencyKey, member\.memberId\)/.test(body);
    });
    assert(`${label}: the fan-out never throws into the owner's path (try/catch)`, () =>
        /catch \(error\)/.test(bodyOf(source, 'private async fanOutToTeam(')));
    assert(`${label}: no staff path writes the preference row`, () => {
        const staffPaths = bodyOf(source, 'private async fanOutToTeam(') + bodyOf(source, 'private async deliverToMember(');
        return !/upsertPreferences|updatePreferences|preferenceRepo\./.test(staffPaths);
    });
    assert(`${label}: the push names the ${label} app`, () => source.includes(`{ app: '${label}' })`));
}

assert('the role-closure request stays owner-only (topic: null) on both stacks', () => {
    const closure = dispatchBlocks(vendorHandler).filter((b) => /account\.closure_requested/.test(b));
    const agencyClosure = dispatchBlocks(agencyHandler).filter((b) => /account\.closure_requested/.test(b));
    return closure.length === 1 && agencyClosure.length === 1
        && [...closure, ...agencyClosure].every((b) => /topic: null/.test(b));
});

assert('O-19: the six listing situations go to topic listingUpdates, the owner\'s copy muted by listingUpdates', () => {
    const listing = dispatchBlocks(vendorHandler).filter((b) => /aggregateType: 'listing'/.test(b));
    const handler = bodyOf(vendorHandler, 'async handleListingEvent(');
    return listing.length === 1
        && /topic: 'listingUpdates'/.test(listing[0])
        && /ownerMuted: prefs\.preferences\.listingUpdates === false/.test(listing[0])
        && /LISTING_SITUATIONS\.has\(situation\)/.test(handler);
});

assert('cannot-fulfil: the event is subscribed, keyed per part, the decider excluded', () => {
    const handler = bodyOf(vendorHandler, 'async handleOrderPartCannotFulfil(');
    return /'order\.part_cannot_fulfil', handler\.handleOrderPartCannotFulfil/.test(code('modules/notifications/vendor-notification-event-consumer.ts'))
        && /topic: 'orderPartCannotFulfil'/.test(handler)
        && /excludeUserIds: \[p\.decidedByUserId\]/.test(handler)
        && /order\.part_cannot_fulfil:\$\{p\.orderId\}:\$\{p\.partId\}/.test(handler);
});

const fanout = code('modules/notifications/team/team-notification-fanout.service.ts');
assert('the fan-out service writes nothing (no preference, no notification, no member row)', () =>
    !/\.(create|updateOne|updateMany|findOneAndUpdate|upsert\w*|save|deleteMany|deleteOne)\(/.test(fanout));
assert('the fan-out reads only ACTIVE rows (listActive)', () => /teamMemberRepository\.listActive\(/.test(fanout));

for (const rel of ['modules/notifications/repositories/vendor-notification.repository.ts', 'modules/notifications/repositories/agency-notification.repository.ts']) {
    const repo = code(rel);
    const methods = rel.includes('vendor')
        ? ['async findByVendor(', 'async markAsRead(', 'async markAllAsRead(', 'async countUnread(']
        : ['async findByAgency(', 'async markAsRead(', 'async markAllAsRead(', 'async countUnread('];
    assert(`${path.basename(rel)}: every inbox query spreads inboxRecipientFilter (owner = null)`, () =>
        methods.every((m) => /\.\.\.inboxRecipientFilter\(recipientMemberId\)/.test(bodyOf(repo, m))));
    assert(`${path.basename(rel)}: the recipient defaults to the owner (= null)`, () =>
        (repo.match(/recipientMemberId: [A-Za-z.| ]+= null/g) ?? []).length >= 4);
}

for (const rel of ['modules/vendor/controller/vendor-notification.controller.ts', 'modules/delivery/controllers/agency-notification.controller.ts']) {
    const ctrl = code(rel);
    assert(`${path.basename(rel)}: list / mark-read / mark-all-read pass the SESSION's member id`, () =>
        (ctrl.match(/teamContextOf\(req\)\.memberId/g) ?? []).length === 3);
}

assert('the preference write route is owner-only on both dashboards (§ 7)', () =>
    /router\.patch\('\/notification-preferences', BOTH, requirePermission\.ownerOnly\(\)/.test(code('modules/vendor/routes.ts'))
    && /router\.patch\('\/notification-preferences', requirePermission\.ownerOnly\(\)/.test(code('modules/delivery/agency.routes.ts')));

assert('EVERY sendToUser call site names its app', () => {
    const files = ['vendor', 'agency', 'agent', 'customer'].map((s) => code(`modules/notifications/services/${s}-notification-event-handler.service.ts`));
    return files.every((src, i) => {
        const app = ['vendor', 'agency', 'agent', 'customer'][i];
        return (src.match(/sendToUser\(/g) ?? []).length === 1 && src.includes(`{ app: '${app}' })`);
    });
});
assert('sendToUser takes the app filter down to the repository', () =>
    /findActiveByUser\(userId, options\.app \?\? null\)/.test(code('modules/notifications/services/fcm-push.service.ts'))
    && /deviceTokenFilter\(userId, app\)/.test(code('modules/notifications/repositories/device-token.repository.ts')));
assert('registration stores the app (null when the client does not say)', () =>
    /app: meta\.app \?\? null/.test(code('modules/notifications/repositories/device-token.repository.ts'))
    && /app: body\.app \?\? null/.test(code('modules/notifications/controllers/device-token.controller.ts')));

const google = code('modules/integrations/calendar/google/google.routes.ts');
assert('calendar: the status READ resolves the business owner, never the signed-in person', () =>
    /const userId = calendarOwnerUserId\(req\);\s*\n\s*const account = await ConnectedCalendarAccount\.findOne\(\{ userId, provider: 'google' \}\)/.test(google)
    && /role_entity as \{ user_id\?/.test(bodyOf(google, 'export function calendarOwnerUserId(')));
assert('calendar: connect / disconnect / test stay owner-only (keyed on the caller, who IS the owner)', () =>
    (google.match(/requirePermission\.ownerOnly\(\)/g) ?? []).length >= 3);
assert('calendar: booking code reads the connection by the BUSINESS (forVendor), never a person', () => {
    const files = ['availability.service.ts', 'booking-calendar-sync.service.ts', 'booking.service.ts', 'group-booking.service.ts', 'inbound-calendar-sync.service.ts']
        .map((f) => code(`modules/booking/services/${f}`));
    return files.every((src) => !/CalendarClientFactory\.forUser\(/.test(src) && !/req\.auth/.test(src))
        && files.some((src) => /CalendarClientFactory\.forVendor\(/.test(src));
});
assert('calendar: the vendor calendar status reads by vendorId (the business)', () =>
    /ConnectedCalendarAccount\.findOne\(\{\s*vendorId,/.test(code('modules/vendor/controller/vendor-calendar.controller.ts')));

for (const rel of ['modules/tickets/routes/vendor-ticket.routes.ts', 'modules/tickets/routes/agency-ticket.routes.ts']) {
    const routes = code(rel);
    assert(`${path.basename(rel)}: the staff guard is bound to both ticket params`, () =>
        /router\.param\('id', staffTicketParam\);/.test(routes) && /router\.param\('ticketId', staffTicketParam\);/.test(routes));
}
const access = code('modules/tickets/services/ticket-team-access.service.ts');
assert('tickets: the guard is a no-op for the owner and answers 404 (never 403) on a miss', () => {
    const guard = bodyOf(access, 'export function staffTicketParam(');
    return /if \(!actor \|\| !actor\.team\.permissions\.has\('tickets\.manage'\)\) return next\(\);/.test(guard)
        && /TICKET_NOT_FOUND, 404/.test(guard) && !/403/.test(guard);
});
assert('tickets: "the business\'s" = the owner follows in the BUSINESS role (never as a customer)', () =>
    /role: actor\.businessType/.test(bodyOf(access, 'export async function businessTicketIds(')));
assert('tickets: isFollower honours the grant, and only the grant opens it', () =>
    /if \(isDelegatedFollower\(ticketId, userId\)\) return true;/.test(code('modules/tickets/repositories/ticket-follower.repository.ts'))
    && /runAsDelegatedFollower\(/.test(access));
const ticketCtrl = code('modules/tickets/controllers/ticket.controller.ts');
assert('tickets: a staff list is the business\'s tickets in scope; the owner list is unchanged', () =>
    /ticketIds: await visibleBusinessTicketIds\(staff\)/.test(bodyOf(ticketCtrl, 'static listTickets'))
    && /: await ticketService\.listTicketsForUser\(userId, role, filters, pagination\);/.test(bodyOf(ticketCtrl, 'static listTickets')));
assert('tickets: a staff member\'s new ticket is checked against their locations and joins the owner as a party', () => {
    const create = bodyOf(ticketCtrl, 'static createTicket');
    return /assertStaffMayReference\(staff, validated\.entityType, entityId\)/.test(create) && /businessParty: staff \?/.test(create);
});

// ── The owner is told an invitation was answered (owner decision 2026-12-23) ─────────────
console.log('\n── team.invitation_accepted / team.invitation_declined (owner-only) ──');
const ANSWERS = ['team.invitation_accepted', 'team.invitation_declined'] as const;
assert('both catalogs boot with the two situations (both completeness checks pass)', () => {
    assertCatalogComplete();
    assertAgencyCatalogComplete();
    return ANSWERS.every((s) => !!NOTIFICATION_CATALOG[s] && !!AGENCY_NOTIFICATION_CATALOG[s]);
});
assert('copy in all five languages, rendering with no placeholder left and naming the person, in both stacks', () =>
    ANSWERS.every((s) => SUPPORTED_LANGUAGES.every((lang) => {
        const ctx = { personName: 'Ama', invitedAddress: 'ama@example.com', memberId: oid() };
        const v = renderInApp(s, lang, ctx);
        const a = renderAgencyInApp(s, lang, ctx);
        const named = s === 'team.invitation_accepted' ? 'Ama' : 'ama@example.com';
        return !/\{\{/.test(v.title + v.message + a.title + a.message) && v.message.includes(named) && a.message.includes(named);
    })));
assert('both link to the team screen (deep-link label `team`)', () =>
    ANSWERS.every((s) => renderButton(s, 'en', {}, undefined)?.urlSuffix === 'team'
        && renderAgencyButton(s, 'en', {}, undefined)?.urlSuffix === 'team'));
assert('no WhatsApp template → in-window only in BOTH stacks (the agency stack gained the rule)', () =>
    ANSWERS.every((s) => VENDOR_IN_WINDOW_ONLY_SITUATIONS.has(s) && !NOTIFICATION_CATALOG[s].whatsapp.template
        && AGENCY_IN_WINDOW_ONLY_SITUATIONS.has(s) && agencyWhatsAppTemplateName(s) === null));
assert('the agency stack skips WhatsApp outside the window for a template-less situation, instead of naming none', () =>
    /const templateName = agencyWhatsAppTemplateName\(situation\);\s*if \(!templateName\) \{/
        .test(code('modules/notifications/services/agency-notification-event-handler.service.ts')));
assert('in the type union AND the hand-kept enum of both models, with the `team` aggregate type', () =>
    ['vendor', 'agency'].every((stack) => {
        const m = code(`modules/notifications/models/${stack}-notification.model.ts`);
        return ANSWERS.every((s) => m.split(`'${s}'`).length - 1 >= 2) && (m.match(/'team'/g) ?? []).length >= 2;
    }));
assert('OWNER-ONLY: both handlers dispatch with topic null and the team aggregate, keyed once per row', () =>
    ['vendor', 'agency'].every((stack) => {
        const h = bodyOf(code(`modules/notifications/services/${stack}-notification-event-handler.service.ts`), 'async handleTeamInvitationAnswered(');
        return /topic: null,/.test(h) && /aggregateType: 'team'/.test(h)
            && h.includes('idempotencyKey: `${situation}:${p.memberId}`')
            && h.includes(`p?.businessType !== '${stack}'`);
    }));
assert('both consumers subscribe to both events', () =>
    ['vendor', 'agency'].every((stack) => {
        const c = code(`modules/notifications/${stack}-notification-event-consumer.ts`);
        return ANSWERS.every((s) => c.includes(`eventBus.subscribe('${s}', handler.handleTeamInvitationAnswered.bind(handler))`));
    }));
const invitations = code('modules/team/services/team-invitation.service.ts');
assert('the invitation service announces all three answers, each AFTER its commit', () => {
    // Sliced between method names: `register`'s multi-line return type ends a line with `{`,
    // which `bodyOf` would take for the body.
    const between = (from: string, to: string): string => invitations.slice(invitations.indexOf(from), invitations.indexOf(to));
    const accept = between('async accept(', 'async register(');
    const register = between('async register(', 'async decline(');
    const decline = between('async decline(', '// ─── Internals');
    return accept.indexOf('this.announceAccepted(accepted, name);') > accept.indexOf('await this.acceptRow(')
        && register.indexOf('this.announceAccepted(accepted, displayName);') > register.indexOf('runInTransactionWithRetry')
        && decline.indexOf("publishInvitationAnswered('team.invitation_declined'") > decline.indexOf('runInTransactionWithRetry')
        && accept.includes('this.announceAccepted') && register.includes('this.announceAccepted') && decline.includes('publishInvitationAnswered');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

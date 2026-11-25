/**
 * test:team — team accounts (TEAM-ACCOUNTS-PLAN). DB-free.
 *
 * The properties pinned here are the ones the owner DECIDED, and a regression in any of them
 * looks like a feature rather than a bug:
 *
 *   - nobody receives money access, or an owner-only power, by being given a preset (D-5);
 *   - an owner-only key can never be granted, whatever a stored role says;
 *   - the catalog is closed, per business type, and every notification topic names a key in it;
 *   - a member's permissions are the UNION of their roles (R5-6), minus anything inert;
 *   - `agency_address_id: null` means the agency's PRIMARY depot — never "no location";
 *   - the index migration builds exactly what the schemas declare, by name.
 *
 * Grows with each work package (route scan, workspace matrix, scope filters, topic matcher).
 *
 * Run: npm run test:team
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Types } from 'mongoose';
import {
    AGENCY_PERMISSIONS,
    VENDOR_PERMISSIONS,
    TEAM_BUSINESS_TYPES,
    TeamBusinessType,
    customRoleViolation,
    findPermission,
    grantablePermissionsFor,
    ownerPermissions,
    permissionsFor,
} from '../../src/modules/team/domain/team-permission.catalog';
import {
    AGENCY_PRESETS,
    VENDOR_PRESETS,
    findPreset,
    presetsFor,
    resolvePermissions,
    roleLabels,
} from '../../src/modules/team/domain/team-presets';
import {
    AGENCY_NOTIFICATION_TOPICS,
    VENDOR_NOTIFICATION_TOPICS,
    coveredTopics,
    findTopic,
    memberTopics,
    ownerTopics,
    topicsFor,
    topicsWithUnknownPermission,
} from '../../src/modules/team/domain/team-notification-topics';
import {
    UNRESOLVED_DEPOT_ID,
    locationKey,
    locationMatches,
    makeDepotResolver,
    orderItemLocation,
    productLocation,
    resolveLocation,
    scopeCoversAll,
    scopeCoversAny,
} from '../../src/modules/team/domain/team-location';
import { ALL_LOCATIONS_SCOPE, TeamScope } from '../../src/modules/team/domain/team-scope.types';
import {
    PERSONAL_TEAM_CONTEXT,
    ownWorkspaceId,
    ownerTeamContext,
    parseWorkspaceId,
    teamWorkspaceId,
} from '../../src/modules/team/domain/team-context.types';
import { SUPPORTED_LANGUAGES } from '../../src/core/constants/languages';
import { ERROR_CODES } from '../../src/core/error-codes';
import { DEFAULT_ERROR_MESSAGES } from '../../src/core/errors';
import { ERROR_CATEGORIES, categoryFor } from '../../src/core/error-category';
import { COLLECTIONS, MODELS } from '../../src/core/database/collections';
import { TEAM_ACTIVITY_TTL_SECONDS } from '../../src/modules/team/models/team-activity.model';
import { teamRoleNameKey } from '../../src/modules/team/models/team-role.model';
import { TEAM_MEMBER_EVENT_TYPES } from '../../src/modules/team/models/team-member-event.model';
import { TeamMemberModel } from '../../src/modules/team/models/team-member.model';
import { PLANNED as PLANNED_TEAM_INDEXES } from '../migrate-team-indexes';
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

function section(title: string): void {
    console.log(`\n── ${title} ──`);
}

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');
const stripComments = (s: string): string =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const code = (rel: string): string => stripComments(read(rel));

const sameSet = (a: Iterable<string>, b: Iterable<string>): boolean => {
    const left = [...a].sort();
    const right = [...b].sort();
    return left.length === right.length && left.every((value, index) => value === right[index]);
};

const TYPES: readonly TeamBusinessType[] = TEAM_BUSINESS_TYPES;

// ─────────────────────────────────────────────────────────────────────────────
section('1. The permission catalog — closed, per business type');

assert('the vendor catalog holds exactly the 23 approved keys (R5-4)', () =>
    sameSet(VENDOR_PERMISSIONS.map((p) => p.key), [
        'orders.read', 'orders.manage', 'catalog.read', 'catalog.manage', 'inventory.manage',
        'bookings.read', 'bookings.manage', 'listings.manage', 'leads.read', 'customers.read',
        'delivery.manage', 'store.edit', 'reviews.reply', 'tickets.manage', 'analytics.read',
        'money.read', 'billing.manage', 'payouts.request',
        'team.manage', 'payouts.setup', 'kyc.manage', 'business.close', 'calendar.connect',
    ]));

assert('the agency catalog holds exactly the 19 approved keys (R5-4)', () =>
    sameSet(AGENCY_PERMISSIONS.map((p) => p.key), [
        'shipments.read', 'shipments.dispatch', 'tracking.view', 'agents.read', 'agents.manage',
        'inventory.manage', 'vendors.manage', 'magazin.edit', 'reviews.reply', 'tickets.manage',
        'analytics.read', 'cod.manage', 'money.read', 'billing.manage', 'payouts.request',
        'team.manage', 'payouts.setup', 'kyc.manage', 'business.close',
    ]));

assert('no key appears twice inside one business type', () =>
    TYPES.every((type) => {
        const keys = permissionsFor(type).map((p) => p.key);
        return new Set(keys).size === keys.length;
    }));

assert('every entry belongs to exactly the business type of the list it is in', () =>
    VENDOR_PERMISSIONS.every((p) => p.businessType === 'vendor')
    && AGENCY_PERMISSIONS.every((p) => p.businessType === 'agency'));

assert('every entry has a label and a description', () =>
    TYPES.every((type) => permissionsFor(type).every((p) => p.label.trim().length > 2 && p.description.trim().length > 10)));

assert('the vendor financial keys are exactly money.read, billing.manage, payouts.request (D-5)', () =>
    sameSet(
        VENDOR_PERMISSIONS.filter((p) => 'financial' in p && p.financial).map((p) => p.key),
        ['money.read', 'billing.manage', 'payouts.request'],
    ));

assert('the agency financial keys are exactly cod.manage, money.read, billing.manage, payouts.request', () =>
    sameSet(
        AGENCY_PERMISSIONS.filter((p) => 'financial' in p && p.financial).map((p) => p.key),
        ['cod.manage', 'money.read', 'billing.manage', 'payouts.request'],
    ));

assert('the vendor owner-only keys are exactly the five the owner approved', () =>
    sameSet(
        VENDOR_PERMISSIONS.filter((p) => 'ownerOnly' in p && p.ownerOnly).map((p) => p.key),
        ['team.manage', 'payouts.setup', 'kyc.manage', 'business.close', 'calendar.connect'],
    ));

assert('the agency owner-only keys are exactly the four the owner approved', () =>
    sameSet(
        AGENCY_PERMISSIONS.filter((p) => 'ownerOnly' in p && p.ownerOnly).map((p) => p.key),
        ['team.manage', 'payouts.setup', 'kyc.manage', 'business.close'],
    ));

assert('no key is both financial and owner-only (they are different rules)', () =>
    TYPES.every((type) => permissionsFor(type).every((p) => !(p.financial && p.ownerOnly))));

assert('`locationScoped` is set exactly when the location rule is "scoped"', () =>
    TYPES.every((type) => permissionsFor(type).every((p) => (p.locationScoped === true) === (p.locationRule === 'scoped'))));

assert('agency deliveries are never location-limited (Q-3): only depot stock is scoped', () =>
    sameSet(AGENCY_PERMISSIONS.filter((p) => 'locationRule' in p).map((p) => p.key), ['inventory.manage']));

assert('every vendor entry names a vendor kind, and no agency entry does', () =>
    VENDOR_PERMISSIONS.every((p) => ['seller', 'provider', 'both'].includes(p.kind))
    && AGENCY_PERMISSIONS.every((p) => !('kind' in p)));

assert('the owner holds every key of the business type (§ 3.6)', () =>
    TYPES.every((type) => sameSet(ownerPermissions(type), permissionsFor(type).map((p) => p.key))));

assert('the grantable list never offers an owner-only key', () =>
    TYPES.every((type) => grantablePermissionsFor(type).every((p) => !p.ownerOnly)));

assert('a provider is not offered seller-only keys, and a seller not provider-only ones', () => {
    const provider = grantablePermissionsFor('vendor', 'provider').map((p) => p.key);
    const seller = grantablePermissionsFor('vendor', 'seller').map((p) => p.key);
    return !provider.includes('orders.manage') && provider.includes('listings.manage')
        && !seller.includes('listings.manage') && seller.includes('orders.manage')
        && provider.includes('tickets.manage') && seller.includes('tickets.manage');
});

// ─────────────────────────────────────────────────────────────────────────────
section('2. Custom-role contents');

assert('a list of ordinary keys is accepted', () =>
    customRoleViolation('vendor', ['orders.read', 'catalog.read']) === null);

assert('a financial key is accepted in a custom role (granted BY NAME, D-5)', () =>
    customRoleViolation('vendor', ['money.read']) === null);

assert('an owner-only key is refused', () => {
    const violation = customRoleViolation('vendor', ['orders.read', 'team.manage']);
    return violation?.reason === 'ownerOnly' && sameSet(violation.keys, ['team.manage']);
});

assert('an unknown key is refused, and reported before the owner-only one', () => {
    const violation = customRoleViolation('agency', ['shipments.read', 'nope.nope', 'team.manage']);
    return violation?.reason === 'unknown' && sameSet(violation.keys, ['nope.nope']);
});

assert('a key of the OTHER business type is unknown here', () =>
    customRoleViolation('agency', ['orders.read'])?.reason === 'unknown'
    && customRoleViolation('vendor', ['shipments.read'])?.reason === 'unknown');

// ─────────────────────────────────────────────────────────────────────────────
section('3. Preset roles');

assert('the vendor presets are manager, order_handler, catalog_editor, accountant, support', () =>
    sameSet(VENDOR_PRESETS.map((p) => p.key), ['manager', 'order_handler', 'catalog_editor', 'accountant', 'support']));

assert('the agency presets are manager, dispatcher, warehouse, accountant, support', () =>
    sameSet(AGENCY_PRESETS.map((p) => p.key), ['manager', 'dispatcher', 'warehouse', 'accountant', 'support']));

assert('NO preset contains a financial key (D-5)', () =>
    TYPES.every((type) => presetsFor(type).every((preset) =>
        preset.permissions.every((key) => findPermission(type, key)?.financial !== true))));

assert('NO preset contains an owner-only key', () =>
    TYPES.every((type) => presetsFor(type).every((preset) =>
        preset.permissions.every((key) => findPermission(type, key)?.ownerOnly !== true))));

assert('every preset key exists in the catalog of its own business type', () =>
    TYPES.every((type) => presetsFor(type).every((preset) =>
        preset.permissions.every((key) => findPermission(type, key) !== undefined))));

assert('manager = every key that is neither financial nor owner-only', () =>
    TYPES.every((type) => sameSet(
        findPreset(type, 'manager')?.permissions ?? [],
        permissionsFor(type).filter((p) => !p.financial && !p.ownerOnly).map((p) => p.key),
    )));

assert('vendor order_handler holds the seven approved keys', () =>
    sameSet(findPreset('vendor', 'order_handler')?.permissions ?? [], [
        'orders.read', 'orders.manage', 'customers.read', 'bookings.read', 'bookings.manage',
        'catalog.read', 'tickets.manage',
    ]));

assert('vendor catalog_editor holds the four approved keys', () =>
    sameSet(findPreset('vendor', 'catalog_editor')?.permissions ?? [],
        ['catalog.read', 'catalog.manage', 'inventory.manage', 'store.edit']));

assert('the Accountant presets contain no money (O-1)', () =>
    sameSet(findPreset('vendor', 'accountant')?.permissions ?? [], ['orders.read', 'analytics.read'])
    && sameSet(findPreset('agency', 'accountant')?.permissions ?? [], ['analytics.read', 'shipments.read']));

assert('vendor support holds the six approved keys', () =>
    sameSet(findPreset('vendor', 'support')?.permissions ?? [], [
        'tickets.manage', 'reviews.reply', 'orders.read', 'bookings.read', 'customers.read', 'leads.read',
    ]));

assert('agency dispatcher / warehouse / support hold the approved keys', () =>
    sameSet(findPreset('agency', 'dispatcher')?.permissions ?? [],
        ['shipments.read', 'shipments.dispatch', 'tracking.view', 'agents.read', 'tickets.manage'])
    && sameSet(findPreset('agency', 'warehouse')?.permissions ?? [], ['inventory.manage', 'shipments.read'])
    && sameSet(findPreset('agency', 'support')?.permissions ?? [],
        ['tickets.manage', 'reviews.reply', 'shipments.read']));

assert('every preset has a label in all five catalog languages', () =>
    TYPES.every((type) => presetsFor(type).every((preset) =>
        SUPPORTED_LANGUAGES.every((lang) => typeof preset.labels[lang] === 'string' && preset.labels[lang].trim().length > 1))));

// ─────────────────────────────────────────────────────────────────────────────
section('4. resolvePermissions — the union, minus what may not be granted');

const customId = new Types.ObjectId();
const otherCustomId = new Types.ObjectId();

assert('one preset resolves to its keys', () =>
    sameSet(resolvePermissions([{ kind: 'preset', key: 'accountant' }], [], 'vendor', 'seller'),
        ['orders.read', 'analytics.read']));

assert('several roles resolve to the UNION (R5-6)', () =>
    sameSet(
        resolvePermissions(
            [{ kind: 'preset', key: 'accountant' }, { kind: 'preset', key: 'catalog_editor' }],
            [], 'vendor', 'seller',
        ),
        ['orders.read', 'analytics.read', 'catalog.read', 'catalog.manage', 'inventory.manage', 'store.edit'],
    ));

assert('a custom role contributes its keys, matched by ObjectId or by string', () =>
    sameSet(
        resolvePermissions(
            [{ kind: 'custom', role_id: customId }, { kind: 'custom', role_id: otherCustomId.toString() }],
            [{ _id: customId, permissions: ['money.read'] }, { id: otherCustomId.toString(), permissions: ['orders.read'] }],
            'vendor', 'seller',
        ),
        ['money.read', 'orders.read'],
    ));

assert('an owner-only key in a stored custom role grants NOTHING', () =>
    sameSet(
        resolvePermissions(
            [{ kind: 'custom', role_id: customId }],
            [{ _id: customId, permissions: ['team.manage', 'payouts.setup', 'orders.read'] }],
            'vendor', 'seller',
        ),
        ['orders.read'],
    ));

assert('an unknown key in a stored custom role is dropped', () =>
    sameSet(
        resolvePermissions(
            [{ kind: 'custom', role_id: customId }],
            [{ _id: customId, permissions: ['retired.key', 'shipments.read'] }],
            'agency',
        ),
        ['shipments.read'],
    ));

assert('a provider holding Manager gets no seller-only key (inert other-kind keys)', () => {
    const granted = resolvePermissions([{ kind: 'preset', key: 'manager' }], [], 'vendor', 'provider');
    return !granted.has('orders.manage') && !granted.has('catalog.manage')
        && granted.has('listings.manage') && granted.has('leads.read') && granted.has('tickets.manage');
});

assert('a seller holding Support gets no provider-only key', () => {
    const granted = resolvePermissions([{ kind: 'preset', key: 'support' }], [], 'vendor', 'seller');
    return !granted.has('leads.read') && granted.has('orders.read');
});

assert('an agency ignores the vendor kind altogether', () =>
    sameSet(resolvePermissions([{ kind: 'preset', key: 'warehouse' }], [], 'agency', 'provider'),
        ['inventory.manage', 'shipments.read']));

assert('an unknown preset and a deleted custom role contribute nothing, without throwing', () =>
    resolvePermissions(
        [{ kind: 'preset', key: 'ghost' }, { kind: 'custom', role_id: new Types.ObjectId() }],
        [], 'vendor', 'seller',
    ).size === 0);

assert('a vendor preset key means nothing for an agency (and the reverse)', () =>
    resolvePermissions([{ kind: 'preset', key: 'order_handler' }], [], 'agency').size === 0
    && resolvePermissions([{ kind: 'preset', key: 'dispatcher' }], [], 'vendor', 'seller').size === 0);

assert('no resolution can ever yield an owner-only key', () =>
    TYPES.every((type) => {
        const everything = permissionsFor(type).map((p) => p.key);
        const granted = resolvePermissions(
            [...presetsFor(type).map((p) => ({ kind: 'preset' as const, key: p.key })), { kind: 'custom' as const, role_id: customId }],
            [{ _id: customId, permissions: everything }],
            type,
        );
        return [...granted].every((key) => findPermission(type, key)?.ownerOnly !== true);
    }));

assert('roleLabels gives the preset label in the asked language and a custom role its name', () =>
    sameSet(
        roleLabels(
            [{ kind: 'preset', key: 'manager' }, { kind: 'custom', role_id: customId }],
            [{ _id: customId, permissions: [], name: 'Night shift' }],
            'vendor', 'fr',
        ),
        ['Gérant', 'Night shift'],
    ));

// ─────────────────────────────────────────────────────────────────────────────
section('5. Notification topics');

assert('every topic names a permission that exists in its business type', () =>
    topicsWithUnknownPermission().length === 0);

assert('no topic key appears twice inside one business type', () =>
    TYPES.every((type) => new Set(topicsFor(type).map((t) => t.key)).size === topicsFor(type).length));

assert('a topic is financial exactly when the permission covering it is', () =>
    TYPES.every((type) => topicsFor(type).every((topic) =>
        (topic.financial === true) === (findPermission(type, topic.permission)?.financial === true))));

/** The keys of the `preferences` block of a notification-preference model, read as text. */
const preferenceKeys = (rel: string): string[] => {
    const source = code(rel);
    const start = source.indexOf('preferences: {');
    const block = source.slice(start, source.indexOf('};', start));
    return [...block.matchAll(/^\s+([a-zA-Z]+): boolean;/gm)].map((m) => m[1]);
};

const vendorPreferenceKeys = preferenceKeys('modules/notifications/models/vendor-notification-preference.model.ts');
const agencyPreferenceKeys = preferenceKeys('modules/notifications/models/agency-notification-preference.model.ts');

assert('the preference-model scan found the groups (a silent zero would be a false green)', () =>
    vendorPreferenceKeys.length >= 15 && agencyPreferenceKeys.length >= 10);

assert('vendor topics = today\'s vendor preference groups + orderPartCannotFulfil', () =>
    sameSet(VENDOR_NOTIFICATION_TOPICS.map((t) => t.key), [...vendorPreferenceKeys, 'orderPartCannotFulfil']));

assert('agency topics = today\'s agency preference groups, nothing more', () =>
    sameSet(AGENCY_NOTIFICATION_TOPICS.map((t) => t.key), agencyPreferenceKeys));

assert('orderPartCannotFulfil is the only NEW topic, and needs all of the order\'s locations', () => {
    const fresh = [...VENDOR_NOTIFICATION_TOPICS, ...AGENCY_NOTIFICATION_TOPICS].filter((t) => t.isNew);
    return fresh.length === 1 && fresh[0].key === 'orderPartCannotFulfil'
        && fresh[0].requiresAllLocations === true && fresh[0].permission === 'orders.manage';
});

assert('order topics follow the order\'s part locations; booking topics the unlocated bucket', () =>
    ['orderCreated', 'orderCancelled', 'paymentReceivedPartial', 'paymentReceivedFull', 'shipmentRejected', 'deliveryFeeProposals']
        .every((key) => findTopic('vendor', key)?.locationMatch === 'order_parts')
    && ['bookingCreated', 'bookingCancelled', 'bookingRescheduled']
        .every((key) => findTopic('vendor', key)?.locationMatch === 'unlocated'));

assert('depot topics: vendor agencyStorageUpdates and agency stockRequestUpdates', () =>
    findTopic('vendor', 'agencyStorageUpdates')?.locationMatch === 'depot'
    && findTopic('agency', 'stockRequestUpdates')?.locationMatch === 'depot');

assert('coveredTopics follows the permissions held', () =>
    sameSet(coveredTopics(new Set(['orders.read']), 'vendor'),
        ['orderCreated', 'orderCancelled', 'paymentReceivedPartial', 'paymentReceivedFull']));

assert('no preset covers a financial topic', () =>
    TYPES.every((type) => presetsFor(type).every((preset) =>
        [...coveredTopics(preset.permissions, type)].every((key) => findTopic(type, key)?.financial !== true))));

assert('the vendor Manager preset covers every non-financial vendor topic', () =>
    sameSet(
        coveredTopics(findPreset('vendor', 'manager')?.permissions ?? [], 'vendor'),
        VENDOR_NOTIFICATION_TOPICS.filter((t) => !t.financial).map((t) => t.key),
    ));

assert('memberTopics = covered ∪ extra, and an extra financial topic IS allowed (D-5)', () =>
    sameSet(memberTopics(['bookings.read'], ['payoutUpdates'], 'vendor'),
        ['bookingCreated', 'bookingCancelled', 'bookingRescheduled', 'payoutUpdates']));

assert('an unknown extra topic is ignored', () =>
    sameSet(memberTopics([], ['nope', 'planUpdates'], 'agency'), ['planUpdates']));

assert('the owner receives every topic', () =>
    TYPES.every((type) => sameSet(ownerTopics(type), topicsFor(type).map((t) => t.key))));

// ─────────────────────────────────────────────────────────────────────────────
section('6. Locations');

const addressA = new Types.ObjectId();
const addressB = new Types.ObjectId();
const agency1 = new Types.ObjectId();
const agency2 = new Types.ObjectId();
const depotPrimary = new Types.ObjectId();
const depotSecond = new Types.ObjectId();
const depotDeleted = new Types.ObjectId();

const resolveDepot = makeDepotResolver(new Map([
    [agency1.toString(), [{ _id: depotPrimary }, { _id: depotSecond }]],
]));

assert('a physical product at a vendor address names that address', () => {
    const raw = productLocation({
        type: 'physical',
        delivery: { agency_id: agency1, pickup_location: { source: 'vendor_address', vendor_address_id: addressA, agency_address_id: null } },
    });
    return raw?.kind === 'vendor_address' && String(raw.id) === addressA.toString();
});

assert('a digital product and a service are unlocated, whatever their delivery block says', () =>
    productLocation({ type: 'digital', delivery: { pickup_location: { source: 'vendor_address', vendor_address_id: addressA } } }) === null
    && productLocation({ type: 'service' }) === null);

assert('a physical product with no pickup location is unlocated', () =>
    productLocation({ type: 'physical', delivery: { agency_id: agency1, pickup_location: null } }) === null
    && productLocation({ type: 'physical' }) === null
    && productLocation(null) === null);

assert('agency storage names the depot and the product\'s own agency', () => {
    const raw = productLocation({
        type: 'physical',
        delivery: { agency_id: agency1, pickup_location: { source: 'agency_storage', vendor_address_id: null, agency_address_id: depotSecond } },
    });
    return raw?.kind === 'agency_depot' && String(raw.id) === depotSecond.toString() && String(raw.agency_id) === agency1.toString();
});

assert('agency storage with no agency on the product falls back to the vendor\'s default agency', () => {
    const raw = productLocation(
        { type: 'physical', delivery: { agency_id: null, pickup_location: { source: 'agency_storage', agency_address_id: null } } },
        agency2,
    );
    return raw?.kind === 'agency_depot' && String(raw.agency_id) === agency2.toString() && raw.id === null;
});

assert('⚠ a NULL agency_address_id is NOT unlocated — it is a depot whose id is still to resolve', () => {
    const raw = productLocation({
        type: 'physical',
        delivery: { agency_id: agency1, pickup_location: { source: 'agency_storage', agency_address_id: null } },
    });
    return raw !== null && raw.kind === 'agency_depot' && raw.id === null;
});

assert('⚠ a null depot id resolves to the agency\'s PRIMARY depot', () => {
    const resolved = resolveLocation({ kind: 'agency_depot', id: null, agency_id: agency1 }, resolveDepot);
    return resolved?.kind === 'agency_depot' && String(resolved.id) === depotPrimary.toString();
});

assert('a depot id the agency has deleted resolves to the primary depot too', () => {
    const resolved = resolveLocation({ kind: 'agency_depot', id: depotDeleted, agency_id: agency1 }, resolveDepot);
    return resolved?.kind === 'agency_depot' && String(resolved.id) === depotPrimary.toString();
});

assert('a named depot resolves to itself', () => {
    const resolved = resolveLocation({ kind: 'agency_depot', id: depotSecond, agency_id: agency1 }, resolveDepot);
    return String(resolved?.id) === depotSecond.toString();
});

assert('an agency with no depot on file resolves to the sentinel — never to "unlocated"', () => {
    const resolved = resolveLocation({ kind: 'agency_depot', id: null, agency_id: agency2 }, resolveDepot);
    return resolved !== null && resolved.kind === 'agency_depot' && resolved.id === UNRESOLVED_DEPOT_ID;
});

assert('unlocated stays unlocated through resolution', () => resolveLocation(null, resolveDepot) === null);

assert('an order item applies the same rule to its checkout snapshot', () => {
    const vendorItem = orderItemLocation({ delivery: { agency_id: agency1, pickup_location: { source: 'vendor_address', vendor_address_id: addressB, agency_address_id: null } } });
    const depotItem = orderItemLocation({ delivery: { agency_id: agency1, pickup_location: { source: 'agency_storage', vendor_address_id: null, agency_address_id: null } } });
    const digitalItem = orderItemLocation({});
    return vendorItem?.kind === 'vendor_address' && String(vendorItem.id) === addressB.toString()
        && depotItem?.kind === 'agency_depot' && depotItem.id === null && String(depotItem.agency_id) === agency1.toString()
        && digitalItem === null && orderItemLocation(null) === null;
});

assert('locationKey distinguishes kind, agency and id, and is stable across ObjectId / string', () =>
    locationKey({ kind: 'vendor_address', id: addressA }) === `va:${addressA.toString()}`
    && locationKey({ kind: 'vendor_address', id: addressA.toString() }) === `va:${addressA.toString()}`
    && locationKey({ kind: 'agency_depot', id: depotPrimary, agency_id: agency1 }) === `ad:${agency1.toString()}:${depotPrimary.toString()}`
    && locationKey(null) === 'unlocated');

const clerkAtA: TeamScope = { all: false, locations: [{ kind: 'vendor_address', id: addressA }], include_unlocated: false };
const primaryDepotClerk: TeamScope = { all: false, locations: [{ kind: 'agency_depot', id: depotPrimary.toString(), agency_id: agency1.toString() }], include_unlocated: false };
const onlineOnly: TeamScope = { all: false, locations: [], include_unlocated: true };

assert('a clerk at address A matches A and not B', () =>
    locationMatches(clerkAtA, { kind: 'vendor_address', id: addressA.toString() })
    && !locationMatches(clerkAtA, { kind: 'vendor_address', id: addressB }));

assert('a location-limited clerk does not see "online & services" unless it is ticked (Q-2)', () =>
    !locationMatches(clerkAtA, null) && locationMatches(onlineOnly, null));

assert('an "online & services" member sees no physical location', () =>
    !locationMatches(onlineOnly, { kind: 'vendor_address', id: addressA }));

assert('⚠ the primary-depot clerk sees a LEGACY product (null depot id) once it is resolved', () =>
    locationMatches(primaryDepotClerk, resolveLocation({ kind: 'agency_depot', id: null, agency_id: agency1 }, resolveDepot))
    && !locationMatches(primaryDepotClerk, resolveLocation({ kind: 'agency_depot', id: depotSecond, agency_id: agency1 }, resolveDepot)));

assert('the same depot id under another agency is a different location', () =>
    !locationMatches(primaryDepotClerk, { kind: 'agency_depot', id: depotPrimary, agency_id: agency2 }));

assert('the unresolved sentinel is covered by all-locations only', () =>
    !locationMatches(primaryDepotClerk, { kind: 'agency_depot', id: UNRESOLVED_DEPOT_ID, agency_id: agency1 })
    && !locationMatches(onlineOnly, { kind: 'agency_depot', id: UNRESOLVED_DEPOT_ID, agency_id: agency1 })
    && locationMatches(ALL_LOCATIONS_SCOPE, { kind: 'agency_depot', id: UNRESOLVED_DEPOT_ID, agency_id: agency1 }));

assert('all-locations matches everything, including unlocated and future locations', () =>
    locationMatches(ALL_LOCATIONS_SCOPE, null)
    && locationMatches(ALL_LOCATIONS_SCOPE, { kind: 'vendor_address', id: new Types.ObjectId() }));

assert('a mixed order is VISIBLE to the clerk of one part and not fully COVERED by them (Q-1b)', () => {
    const parts = [{ kind: 'vendor_address' as const, id: addressA }, { kind: 'vendor_address' as const, id: addressB }];
    return scopeCoversAny(clerkAtA, parts) && !scopeCoversAll(clerkAtA, parts) && scopeCoversAll(ALL_LOCATIONS_SCOPE, parts);
});

// ─────────────────────────────────────────────────────────────────────────────
section('7. Team context and workspace ids');

assert('an owner context holds every permission, every location and every topic', () =>
    TYPES.every((type) => {
        const ctx = ownerTeamContext(type);
        return ctx.isOwner && ctx.memberId === null && ctx.scope.all === true
            && sameSet(ctx.permissions, ownerPermissions(type)) && sameSet(ctx.topics, ownerTopics(type));
    }));

assert('a customer or agent session gets the neutral context', () =>
    ownerTeamContext('customer') === PERSONAL_TEAM_CONTEXT && ownerTeamContext('agent') === PERSONAL_TEAM_CONTEXT
    && ownerTeamContext(undefined) === PERSONAL_TEAM_CONTEXT && PERSONAL_TEAM_CONTEXT.permissions.size === 0);

assert('workspace ids round-trip', () => {
    const memberId = new Types.ObjectId();
    const own = parseWorkspaceId(ownWorkspaceId('vendor'));
    const team = parseWorkspaceId(teamWorkspaceId(memberId));
    return own?.kind === 'own' && own.role === 'vendor'
        && team?.kind === 'team' && team.memberId === memberId.toString();
});

assert('a malformed workspace id parses to null, never throws', () =>
    [undefined, null, 42, '', 'own:admin', 'own:', 'team:', 'team:xyz', 'team:../../etc', 'vendor', {}]
        .every((value) => parseWorkspaceId(value) === null));

// ─────────────────────────────────────────────────────────────────────────────
section('8. Error codes (§ 3.7)');

const TEAM_CODES: Array<[keyof typeof ERROR_CODES, number, string]> = [
    ['AUTH_TEAM_PERMISSION_FORBIDDEN', 403, ERROR_CATEGORIES.AUTHORIZATION],
    ['AUTH_TEAM_SESSION_INVALID', 401, ERROR_CATEGORIES.AUTHENTICATION],
    ['AUTH_TEAM_MEMBER_SUSPENDED', 403, ERROR_CATEGORIES.AUTHENTICATION],
    ['AUTH_TEAM_MEMBER_REMOVED', 403, ERROR_CATEGORIES.AUTHENTICATION],
    ['AUTH_WORKSPACE_TICKET_INVALID', 401, ERROR_CATEGORIES.AUTHENTICATION],
    ['AUTH_WORKSPACE_UNAVAILABLE', 403, ERROR_CATEGORIES.AUTHORIZATION],
    ['AUTH_HANDOFF_CODE_INVALID', 401, ERROR_CATEGORIES.AUTHENTICATION],
    ['TEAM_SEAT_LIMIT_REACHED', 409, ERROR_CATEGORIES.CONFLICT],
    ['TEAM_ALREADY_MEMBER', 409, ERROR_CATEGORIES.CONFLICT],
    ['TEAM_CANNOT_INVITE_SELF', 422, ERROR_CATEGORIES.BUSINESS_RULE],
    ['TEAM_INVITE_NOT_FOUND', 404, ERROR_CATEGORIES.NOT_FOUND],
    ['TEAM_INVITE_ADDRESS_MISMATCH', 403, ERROR_CATEGORIES.AUTHORIZATION],
    ['TEAM_WHATSAPP_INVITE_UNAVAILABLE', 422, ERROR_CATEGORIES.BUSINESS_RULE],
    ['TEAM_ROLE_IN_USE', 409, ERROR_CATEGORIES.CONFLICT],
    ['TEAM_ROLE_NAME_TAKEN', 409, ERROR_CATEGORIES.CONFLICT],
    ['TEAM_MEMBER_NOT_FOUND', 404, ERROR_CATEGORIES.NOT_FOUND],
    ['TEAM_ROLE_NOT_FOUND', 404, ERROR_CATEGORIES.NOT_FOUND],
    ['TEAM_MEMBER_STATUS_CONFLICT', 409, ERROR_CATEGORIES.CONFLICT],
    ['TEAM_PERMISSION_UNKNOWN', 422, ERROR_CATEGORIES.BUSINESS_RULE],
    ['TEAM_PERMISSION_OWNER_ONLY', 422, ERROR_CATEGORIES.BUSINESS_RULE],
    ['TEAM_LOCATION_UNKNOWN', 422, ERROR_CATEGORIES.BUSINESS_RULE],
    ['TEAM_LOCATION_IN_USE', 409, ERROR_CATEGORIES.CONFLICT],
    ['TEAM_MEMBERS_REMAIN', 409, ERROR_CATEGORIES.CONFLICT],
    ['ORDER_PART_ALREADY_DECIDED', 409, ERROR_CATEGORIES.CONFLICT],
    ['ORDER_PART_NOT_FOUND', 404, ERROR_CATEGORIES.NOT_FOUND],
    ['ORDER_CANCEL_NEEDS_ALL_LOCATIONS', 403, ERROR_CATEGORIES.AUTHORIZATION],
];

assert('every team code is registered', () => TEAM_CODES.every(([code]) => ERROR_CODES[code] === code));

assert('every team code has a default message — none can render "An unexpected error occurred"', () =>
    TEAM_CODES.every(([code]) => typeof DEFAULT_ERROR_MESSAGES[ERROR_CODES[code]] === 'string'));

assert('every team code derives the category its status promises (§ 3.7)', () =>
    TEAM_CODES.every(([code, status, category]) => categoryFor(code, status) === category));

assert('suspended / removed read as "this session is over", like a closed role', () =>
    categoryFor('AUTH_TEAM_MEMBER_SUSPENDED', 403) === categoryFor('AUTH_ROLE_CLOSED', 403)
    && categoryFor('AUTH_TEAM_MEMBER_REMOVED', 403) === categoryFor('AUTH_ROLE_CLOSED', 403));

// ─────────────────────────────────────────────────────────────────────────────
section('9. Data model and the index migration');

assert('the four collections are registered under both names', () =>
    MODELS.TEAM_MEMBER === 'TeamMember' && COLLECTIONS.TEAM_MEMBER === 'team_members'
    && MODELS.TEAM_ROLE === 'TeamRole' && COLLECTIONS.TEAM_ROLE === 'team_roles'
    && MODELS.TEAM_MEMBER_EVENT === 'TeamMemberEvent' && COLLECTIONS.TEAM_MEMBER_EVENT === 'team_member_events'
    && MODELS.TEAM_ACTIVITY === 'TeamActivity' && COLLECTIONS.TEAM_ACTIVITY === 'team_activity');

assert('the activity log is kept 365 days (Q-8)', () => TEAM_ACTIVITY_TTL_SECONDS === 365 * 24 * 60 * 60);

assert('the migration\'s TTL equals the model\'s', () =>
    PLANNED_TEAM_INDEXES.find((i) => i.name === 'team_activity_ttl')?.options?.expireAfterSeconds === TEAM_ACTIVITY_TTL_SECONDS);

assert('team_member_events has NO TTL — who had access when is kept indefinitely', () =>
    !/expireAfterSeconds/.test(code('modules/team/models/team-member-event.model.ts'))
    && PLANNED_TEAM_INDEXES.filter((i) => i.collection === COLLECTIONS.TEAM_MEMBER_EVENT).every((i) => !i.options?.expireAfterSeconds));

/** Every `name: '…'` given to a `.index(` call in the four model files. */
const declaredIndexNames = [
    'modules/team/models/team-member.model.ts',
    'modules/team/models/team-role.model.ts',
    'modules/team/models/team-member-event.model.ts',
    'modules/team/models/team-activity.model.ts',
].flatMap((rel) => [...code(rel).matchAll(/\.index\(\s*\{[\s\S]*?\},\s*\{[\s\S]*?name:\s*'([a-z_]+)'[\s\S]*?\},?\s*\);/g)].map((m) => m[1]));

assert('the model scan found the declared indexes (11)', () => declaredIndexNames.length === 11);

assert('the migration builds exactly the indexes the schemas declare, BY NAME', () =>
    sameSet(declaredIndexNames, PLANNED_TEAM_INDEXES.map((i) => i.name)));

assert('the three team_members uniqueness guards are partial and unique', () =>
    (['team_one_seat_per_user', 'team_one_invite_per_address', 'team_invite_token'] as const).every((name) => {
        const planned = PLANNED_TEAM_INDEXES.find((i) => i.name === name);
        return planned?.options?.unique === true && planned.options.partialFilterExpression !== undefined;
    }));

assert('the seat index is keyed on is_member — equality, because a partial filter cannot say $in', () =>
    JSON.stringify(PLANNED_TEAM_INDEXES.find((i) => i.name === 'team_one_seat_per_user')?.options?.partialFilterExpression)
        === JSON.stringify({ is_member: true }));

assert('the schema declares the same partial filters the migration builds', () => {
    const declared = new Map(TeamMemberModel.schema.indexes().map(([, options]) => [options.name, options]));
    return (['team_one_seat_per_user', 'team_one_invite_per_address', 'team_invite_token'] as const).every((name) =>
        JSON.stringify(declared.get(name)?.partialFilterExpression)
            === JSON.stringify(PLANNED_TEAM_INDEXES.find((i) => i.name === name)?.options?.partialFilterExpression)
        && declared.get(name)?.unique === true);
});

assert('`is_member` has no schema default — it must be ABSENT unless the row holds a seat', () => {
    const path = TeamMemberModel.schema.path('is_member') as unknown as { defaultValue?: unknown };
    return path !== undefined && path.defaultValue === undefined;
});

assert('a new team row defaults to invited, no seat, no user, not opted in', () => {
    const doc = new TeamMemberModel({
        business_type: 'vendor',
        business_id: new Types.ObjectId(),
        roles: [{ kind: 'preset', key: 'manager' }],
        scope: { all: true },
        invite: { channel: 'email', address: 'a@b.co', expires_at: new Date(), sent_at: new Date(), invited_by_user_id: new Types.ObjectId() },
    });
    return doc.status === 'invited' && doc.is_member === undefined && doc.user_id === null
        && doc.personal.notification_opt_in === false && doc.joined_at === null
        && doc.scope.include_unlocated === false && doc.validateSync() === undefined;
});

assert('a member must hold between one and five roles', () => {
    const base = {
        business_type: 'agency',
        business_id: new Types.ObjectId(),
        scope: { all: true },
        invite: { channel: 'whatsapp', address: '+237600000000', expires_at: new Date(), sent_at: new Date(), invited_by_user_id: new Types.ObjectId() },
    };
    const none = new TeamMemberModel({ ...base, roles: [] }).validateSync();
    const six = new TeamMemberModel({ ...base, roles: Array.from({ length: 6 }, () => ({ kind: 'preset', key: 'manager' })) }).validateSync();
    const five = new TeamMemberModel({ ...base, roles: Array.from({ length: 5 }, () => ({ kind: 'preset', key: 'manager' })) }).validateSync();
    return none !== undefined && six !== undefined && five === undefined;
});

assert('role names compare case- and spacing-insensitively', () =>
    teamRoleNameKey('  Night   Shift ') === 'night shift' && teamRoleNameKey('NIGHT shift') === 'night shift');

assert('the event types are the seventeen of § 3.5', () =>
    sameSet(TEAM_MEMBER_EVENT_TYPES, [
        'invited', 'invite_resent', 'invite_revoked', 'invite_declined', 'accepted', 'roles_changed',
        'scope_changed', 'topics_changed', 'suspended', 'reinstated', 'removed', 'left',
        'quota_suspended', 'quota_restored', 'role_created', 'role_updated', 'role_deleted',
    ]));

assert('the history writer uses the ARRAY form with the session (a bare doc writes outside the transaction)', () =>
    /TeamMemberEventModel\.create\(\s*\[[\s\S]*?\],\s*\{ session \},?\s*\)/.test(code('modules/team/repositories/team-member-event.repository.ts')));

assert('migrate:team-indexes is in the registry, above the catch-all', () => {
    const names = MIGRATIONS.map((m) => m.name);
    const mine = names.indexOf('migrate:team-indexes');
    return mine !== -1 && mine < names.indexOf('migrate:declared-indexes')
        && names.indexOf('migrate:declared-indexes') === names.length - 1;
});

assert('the module barrel exports no service (it sits under requireAuth)', () =>
    !/services?\//.test(code('modules/team/index.ts')));

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

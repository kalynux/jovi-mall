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
import { readdirSync, readFileSync } from 'fs';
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
// ── WP-5 (staff sessions + workspaces). Pure modules only — no service, no AuthService. ──
import { createHash } from 'crypto';
import { execSync } from 'child_process';
import jwt from 'jsonwebtoken';
import {
    isWellFormedTeamClaim,
    scopeFromRow,
    scopeToJson,
    staffRoleEntityView,
    teamSessionVerdict,
} from '../../src/modules/team/domain/team-session';
import {
    APP_URL_ENV,
    Workspace,
    buildWorkspaceList,
    currentWorkspaceId,
    decideLogin,
    becomesShopper,
    decideNamedWorkspace,
    decideNamedForApp,
    appListsWorkspace,
    appSignsInto,
    workspacesForApp,
    handoffUrl,
    planSwitch,
    appLinks,
} from '../../src/modules/auth/domain/workspace-decision';
import {
    ONE_TIME_CODE_TTL_SECONDS,
    generateOneTimeSecret,
    hashOneTimeSecret,
    isWellFormedOneTimeSecret,
    oneTimeCodeExpiry,
} from '../../src/modules/auth/domain/one-time-secret';
import { AuthOneTimeCodeModel } from '../../src/modules/auth/models/auth-one-time-code.model';
import { issueTokenPair } from '../../src/core/auth/token.issuer';
import { AUTH_SESSION_PATHS, isAuthSessionPathname } from '../../src/api/rate-limit/auth-paths';
import { MAINTENANCE_OFF, evaluateMaintenance } from '../../src/modules/system/domain/maintenance-mode';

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

// 23 approved (R5-4) + orders.refund and customers.manage (owner decisions, 2026-11-27).
assert('the vendor catalog holds exactly the 25 approved keys', () =>
    sameSet(VENDOR_PERMISSIONS.map((p) => p.key), [
        'orders.read', 'orders.manage', 'orders.refund', 'catalog.read', 'catalog.manage', 'inventory.manage',
        'bookings.read', 'bookings.manage', 'listings.manage', 'leads.read', 'customers.read', 'customers.manage',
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

assert('the vendor financial keys are exactly money.read, billing.manage, payouts.request, orders.refund (D-5)', () =>
    sameSet(
        VENDOR_PERMISSIONS.filter((p) => 'financial' in p && p.financial).map((p) => p.key),
        ['money.read', 'billing.manage', 'payouts.request', 'orders.refund'],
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

assert('vendor order_handler holds the eight approved keys (customers.manage added 2026-11-27)', () =>
    sameSet(findPreset('vendor', 'order_handler')?.permissions ?? [], [
        'orders.read', 'orders.manage', 'customers.read', 'customers.manage', 'bookings.read', 'bookings.manage',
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

// orderPartCannotFulfil became a vendor preference key in WP-9 (default ON), so it is now one of
// the groups rather than an addition to them.
assert('vendor topics = the vendor preference groups (orderPartCannotFulfil is one since WP-9)', () =>
    sameSet(VENDOR_NOTIFICATION_TOPICS.map((t) => t.key), vendorPreferenceKeys)
    && vendorPreferenceKeys.includes('orderPartCannotFulfil'));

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

/**
 * Every `name: '…'` given to a `.index(` call in the four team model files, plus WP-5's
 * `auth_one_time_codes` (workspace tickets + handoff codes), whose indexes the same migration builds.
 */
const declaredIndexNames = [
    'modules/team/models/team-member.model.ts',
    'modules/team/models/team-role.model.ts',
    'modules/team/models/team-member-event.model.ts',
    'modules/team/models/team-activity.model.ts',
    'modules/auth/models/auth-one-time-code.model.ts',
].flatMap((rel) => [...code(rel).matchAll(/\.index\(\s*\{[\s\S]*?\},\s*\{[\s\S]*?name:\s*'([a-z_]+)'[\s\S]*?\},?\s*\);/g)].map((m) => m[1]));

assert('the model scan found the declared indexes (11 team + 2 one-time codes)', () => declaredIndexNames.length === 13);

assert('the one-time-code collection is registered under both names (WP-5)', () =>
    MODELS.AUTH_ONE_TIME_CODE === 'AuthOneTimeCode' && COLLECTIONS.AUTH_ONE_TIME_CODE === 'auth_one_time_codes');

assert('one-time codes: the digest is unique and the TTL index expires at `expires_at`', () => {
    const hash = PLANNED_TEAM_INDEXES.find((i) => i.name === 'auth_otc_hash');
    const ttl = PLANNED_TEAM_INDEXES.find((i) => i.name === 'auth_otc_ttl');
    const declared = new Map(AuthOneTimeCodeModel.schema.indexes().map(([key, options]) => [options.name, { key, options }]));
    return hash?.options?.unique === true && JSON.stringify(hash.key) === JSON.stringify({ hash: 1 })
        && ttl?.options?.expireAfterSeconds === 0 && JSON.stringify(ttl.key) === JSON.stringify({ expires_at: 1 })
        && declared.get('auth_otc_hash')?.options.unique === true
        && declared.get('auth_otc_ttl')?.options.expireAfterSeconds === 0;
});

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

// ═════════════════════════════════════════════════════════════════════════════
// WP-5 — staff sessions and workspace sign-in
// ═════════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
section('10. Staff session — the row verdict, the scope, the business as staff see it');

{
    const userId = new Types.ObjectId();
    const other = new Types.ObjectId();
    const row = (status: string, businessType = 'vendor', owner: unknown = userId) =>
        ({ user_id: owner as never, business_type: businessType, status });

    assert('an active row of this user and this role is ok', () => teamSessionVerdict(row('active'), userId, 'vendor') === 'ok');
    assert('no row → invalid (401 AUTH_TEAM_SESSION_INVALID)', () => teamSessionVerdict(null, userId, 'vendor') === 'invalid');
    assert('a row of ANOTHER user → invalid', () => teamSessionVerdict(row('active', 'vendor', other), userId, 'vendor') === 'invalid');
    assert('a row of the other business type than the token role → invalid', () =>
        teamSessionVerdict(row('active', 'agency'), userId, 'vendor') === 'invalid');
    assert('a team claim on a customer or agent token → invalid', () =>
        teamSessionVerdict(row('active', 'vendor'), userId, 'customer') === 'invalid'
        && teamSessionVerdict(row('active', 'vendor'), userId, 'agent') === 'invalid');
    assert('an invited row (no seat) → invalid, a null user_id → invalid', () =>
        teamSessionVerdict(row('invited'), userId, 'vendor') === 'invalid'
        && teamSessionVerdict(row('active', 'vendor', null), userId, 'vendor') === 'invalid');
    assert('suspended → suspended (403), removed → removed (403)', () =>
        teamSessionVerdict(row('suspended'), userId, 'vendor') === 'suspended'
        && teamSessionVerdict(row('removed'), userId, 'vendor') === 'removed');
    assert('ownership is judged BEFORE status: a removed row of someone else is invalid, never "removed"', () =>
        teamSessionVerdict(row('removed', 'vendor', other), userId, 'vendor') === 'invalid'
        && teamSessionVerdict(row('suspended', 'agency'), userId, 'vendor') === 'invalid');
    assert('a tm claim must be a 24-hex id', () =>
        isWellFormedTeamClaim(String(new Types.ObjectId())) && !isWellFormedTeamClaim('x')
        && !isWellFormedTeamClaim(42) && !isWellFormedTeamClaim({ $ne: null }) && !isWellFormedTeamClaim(undefined));

    const addressId = new Types.ObjectId();
    const depotId = new Types.ObjectId();
    const agencyId = new Types.ObjectId();
    assert('scope: `all` → every location; otherwise the stored locations and the unlocated flag', () => {
        const all = scopeFromRow({ all: true, locations: [], include_unlocated: false });
        const some = scopeFromRow({
            all: false,
            locations: [{ kind: 'vendor_address', id: addressId }, { kind: 'agency_depot', id: depotId, agency_id: agencyId }],
            include_unlocated: true,
        });
        return all === ALL_LOCATIONS_SCOPE && some.all === false && some.locations.length === 2 && some.include_unlocated === true;
    });
    assert('scope: a depot with no agency_id is dropped (it cannot be matched), never widened', () =>
        scopeFromRow({ all: false, locations: [{ kind: 'agency_depot', id: depotId, agency_id: null }], include_unlocated: false })
            .locations.length === 0);
    assert('scope JSON carries string ids', () => {
        const json = scopeToJson(scopeFromRow({ all: false, locations: [{ kind: 'agency_depot', id: depotId, agency_id: agencyId }], include_unlocated: false }));
        return json.locations[0].id === String(depotId) && json.locations[0].agencyId === String(agencyId) && json.includeUnlocated === false;
    });

    assert('the business as staff see it carries NO payout destination and NO identity number (D-5)', () => {
        const view = staffRoleEntityView({
            _id: 'v1', display_name: 'Owner', kind: 'seller',
            payout_details: [{ kind: 'mobile_money', number: '+237600000000' }],
            kyc_details: { status: 'verified', legit_verified: true, national_id_number: 'ID-123' },
        }) as Record<string, unknown>;
        return !('payout_details' in view)
            && JSON.stringify(view.kyc_details) === JSON.stringify({ status: 'verified', legit_verified: true })
            && view.display_name === 'Owner' && view.kind === 'seller' && !JSON.stringify(view).includes('ID-123');
    });
}

// ─────────────────────────────────────────────────────────────────────────────
section('11. Token issuing — `tm` travels exactly like `auth_time`');

{
    process.env.JWT_SECRET ||= 'test-team-suite-access-secret-0123456789';
    process.env.JWT_REFRESH_SECRET ||= 'test-team-suite-refresh-secret-0123456789';
    const memberId = String(new Types.ObjectId());
    const owner = issueTokenPair('64b7f0000000000000000001', 'vendor', 1_700_000_000);
    const staff = issueTokenPair('64b7f0000000000000000001', 'vendor', 1_700_000_000, memberId);
    const decode = (t: string) => jwt.decode(t) as Record<string, unknown>;

    assert('an OWNER pair carries no `tm` key at all (byte-shape unchanged)', () =>
        !('tm' in decode(owner.accessToken)) && !('tm' in decode(owner.refreshToken)));
    assert('a STAFF pair carries `tm` on BOTH halves, beside the same auth_time', () =>
        decode(staff.accessToken).tm === memberId && decode(staff.refreshToken).tm === memberId
        && decode(staff.accessToken).auth_time === 1_700_000_000 && decode(staff.refreshToken).type === 'refresh');
    assert('a null tm mints an owner pair', () =>
        !('tm' in decode(issueTokenPair('64b7f0000000000000000001', 'agency', 1, null).accessToken)));

    const issuer = code('core/auth/token.issuer.ts');
    assert('both generate* functions spread the claim', () =>
        (issuer.match(/\.\.\.teamClaim\(tm\)/g) ?? []).length === 2);

    const authService = code('modules/auth/auth.service.ts');
    const span = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
    const rotation = span(authService, 'async rotateRefreshToken(', 'async register(');
    const authMe = span(authService, 'async authMe(', 'async addRole(');
    const addRole = span(authService, 'async addRole(', 'async sendEmailVerification(');
    const login = span(authService, 'async login(input: LoginInput)', 'async authMe(');

    assert('rotateRefreshToken COPIES tm: the staff mint passes the copied auth_time AND tm', () =>
        /this\.issueTokenPair\(user, payload\.role, authTime, tm\)/.test(rotation)
        && /this\.issueTokenPair\(user, payload\.role, authTime\)/.test(rotation));
    assert('…and judges the team row BEFORE it mints (the 30-day eviction point)', () =>
        rotation.indexOf('teamSessionService.resolve(') > -1
        && rotation.indexOf('teamSessionService.resolve(') < rotation.indexOf('this.issueTokenPair('));
    assert('…and a staff refresh of a closed / missing business ends like a closed role', () =>
        /closed_at[\s\S]{0,160}AUTH_ROLE_CLOSED/.test(rotation));
    assert('authMe COPIES tm and auth_time for the session\'s own role', () =>
        /this\.issueTokenPair\(user, input\.role, authTime, input\.tm\)/.test(authMe)
        && authMe.indexOf('teamSessionService.resolve(') < authMe.indexOf('this.issueTokenPair(user, input.role'));
    assert('addRole does NOT pass tm — the new role is the person\'s own', () =>
        /this\.issueTokenPair\(user, role, authTime\)/.test(addRole) && !/\btm\b/.test(addRole));
    assert('login: the ticket, a team sign-in and an O-4 handoff carry a FRESH auth_time (the password was just compared)', () =>
        /issueTicket\(user, nowAuthTime\(\), input\.app\)/.test(login) && /signIn\(user, decision, nowAuthTime\(\)\)/.test(login)
        && /handoffTo\(user, decision, nowAuthTime\(\)\)/.test(login));

    const userController = code('modules/users/user.controller.ts');
    assert('the password-change re-issue keeps tm (fresh auth_time, as for owners)', () =>
        /issueTokenPair\(userId, req\.auth!\.role, nowAuthTime\(\), tm\)/.test(userController)
        && /issueTokenPair\(userId, req\.auth!\.role\)/.test(userController));

    for (const [label, rel] of [['cookie', 'modules/auth/auth.controller.ts'], ['bearer', 'modules/auth/controllers/mobile-auth.controller.ts']] as const) {
        assert(`the ${label} auth-me controller passes the VERIFIED tm, never a body field`, () => {
            const src = code(rel);
            return /tm: teamClaimToCopy\(req,/.test(src) && !/req\.body[^;]*\btm\b/.test(src);
        });
    }
    const response = code('modules/auth/controllers/workspace-response.ts');
    assert('teamClaimToCopy reads req.auth.team and copies only for the session\'s own role', () =>
        /req\.auth\?\.team/.test(response) && /requestedRole === req\.auth\?\.role/.test(response));

    const workspace = code('modules/auth/services/workspace.service.ts');
    assert('the workspace service never stamps auth_time itself (no nowAuthTime anywhere in it)', () =>
        !/nowAuthTime/.test(workspace));
    assert('a team sign-in mints WITH tm; an own one without', () =>
        /issueTokenPair\(userId, role, authTime, tm\)/.test(workspace) && /issueTokenPair\(userId, role, authTime\)/.test(workspace));
    assert('the ticket and the handoff code redeem with THEIR auth_time; the switch with the session\'s', () =>
        (workspace.match(/enterNamed\(user, [^,]+, claims\.authTime[,)]/g) ?? []).length === 2
        && /switchWorkspace\(user, req\.auth!\.role, authTime, workspaceId, app\)/.test(code('modules/auth/controllers/workspace-auth.controller.ts'))
        && /const authTime = req\.auth\?\.auth_time;/.test(code('modules/auth/controllers/workspace-auth.controller.ts')));
    assert('the bot sign-in stays an OWN customer session (no tm)', () =>
        /issueTokenPair\(String\(user\._id\), 'customer'\)/.test(code('modules/messaging-login/services/messaging-login.service.ts')));
}

// ─────────────────────────────────────────────────────────────────────────────
section('12. requireAuth — the staff branch, and the silent refresh untouched');

{
    const middleware = code('api/middlewares/auth.middleware.ts');
    assert('a tm claim is resolved against this user and this token role', () =>
        /if \(payload\.tm !== undefined\)[\s\S]{0,200}teamSessionService\.resolve\(String\(user\._id\), role, payload\.tm\)/.test(middleware));
    assert('the verdict judges user_id, business_type and status (team-session.ts)', () => {
        const verdict = code('modules/team/domain/team-session.ts');
        return /String\(row\.user_id\) !== String\(userId\)/.test(verdict)
            && /row\.business_type !== role/.test(verdict)
            && /case 'suspended':/.test(verdict) && /case 'removed':/.test(verdict);
    });
    assert('the service raises the three § 3.7 codes', () => {
        const service = code('modules/team/services/team-session.service.ts');
        return service.includes('AUTH_TEAM_SESSION_INVALID, 401') && service.includes('AUTH_TEAM_MEMBER_SUSPENDED, 403')
            && service.includes('AUTH_TEAM_MEMBER_REMOVED, 403') && /findById\(businessId\)/.test(service);
    });
    assert('the business is loaded BY ID and the existing entity checks run AFTER it, for staff too', () => {
        const staffAt = middleware.indexOf('teamSessionService.resolve(');
        return staffAt > -1 && staffAt < middleware.indexOf('AUTH_ROLE_PROFILE_NOT_FOUND')
            && staffAt < middleware.indexOf('AUTH_ROLE_CLOSED') && staffAt < middleware.indexOf('AUTH_VENDOR_SUSPENDED');
    });
    assert('the owner path is the old one: no tm → findByUserId per role', () =>
        /\} else if \(role === 'customer'\) entity = await customerRepo\.findByUserId\(user\.id\);/.test(middleware));
    assert('req.auth.team is ALWAYS set (owner context when there is no tm)', () =>
        /let team: TeamContext = ownerTeamContext\(role\);/.test(middleware)
        && /req\.auth = \{ user, role, role_entity: entity, auth_time: resolveAuthTime\(payload\)!, team \};/.test(middleware));
    assert('the log actor is the staff member, never the owner\'s display name', () =>
        /name: team\.isOwner \? logNameOf\(role, entity\) : null/.test(middleware));
    assert('the undeclared-write detector is installed for STAFF only, on finish, for 2xx writes', () =>
        /if \(!team\.isOwner\) installUndeclaredWriteDetector\(req, res, team\);/.test(middleware)
        && /res\.on\('finish'/.test(middleware) && /res\.locals\?\.teamDeclared === true/.test(middleware)
        && /statusCode < 200 \|\| res\.statusCode >= 300/.test(middleware));

    /**
     * The asymmetric silent refresh (`test:mobile-auth` scans its SHAPE). Pinned here BYTE FOR BYTE:
     * WP-5 edited this file and must not have touched the block. The digest is of the raw text from
     * `if (!token) {` to `// Load User`, line endings normalised. If you are changing that block on
     * purpose you are changing a load-bearing security behaviour — read the block's own comments and
     * `test:mobile-auth` first, then re-pin.
     */
    const REFRESH_BLOCK_SHA256 = '1b12cb83efc13d35aa94093dc53c602ec38400c33b928bf53775f578ffdd4da8';
    const refreshBlock = (source: string): string => {
        const s = source.replace(/\r\n/g, '\n');
        return s.slice(s.indexOf('  if (!token) {'), s.indexOf('  // Load User'));
    };
    const current = refreshBlock(read('api/middlewares/auth.middleware.ts'));
    assert('the silent-refresh block is byte-identical to the pinned digest', () =>
        current.length > 1000 && createHash('sha256').update(current).digest('hex') === REFRESH_BLOCK_SHA256);
    assert('…and to the committed HEAD version (skipped only where git is unavailable)', () => {
        let head: string;
        try {
            head = execSync('git show HEAD:src/api/middlewares/auth.middleware.ts', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
        } catch {
            return true;
        }
        return refreshBlock(head) === current;
    });
}

// ─────────────────────────────────────────────────────────────────────────────
section('13. The workspace list');

const memberA = String(new Types.ObjectId());
const memberB = String(new Types.ObjectId());
const vendorBiz = String(new Types.ObjectId());
const agencyBiz = String(new Types.ObjectId());
const ownVendor = { role: 'vendor' as const, exists: true, closed: false, businessId: vendorBiz, businessName: 'My Shop' };
const ownCustomer = { role: 'customer' as const, exists: true, closed: false };
const teamRow = (memberId: string, overrides: Partial<Parameters<typeof buildWorkspaceList>[2][number]> = {}) => ({
    memberId,
    businessType: 'agency' as const,
    businessId: agencyBiz,
    status: 'active',
    businessExists: true,
    businessClosed: false,
    businessSuspended: false,
    businessName: 'Fast Agency',
    roleLabels: ['Dispatcher'],
    ...overrides,
});

{
    const list = buildWorkspaceList(['customer', 'vendor'], [ownCustomer, ownVendor], [teamRow(memberA)]);
    assert('own profiles first (customer, vendor, agency, agent), then team rows', () =>
        list.map((w) => w.id).join(',') === `own:customer,own:vendor,team:${memberA}`);
    assert('each entry names its app; team rows carry business and role labels', () =>
        list[1].app === 'vendor' && list[1].businessName === 'My Shop' && list[1].businessId === vendorBiz
        && list[2].app === 'agency' && list[2].kind === 'team' && list[2].roleLabels?.[0] === 'Dispatcher'
        && list.every((w) => w.available));
    assert('a customer workspace carries no business fields', () =>
        !('businessName' in list[0]) && !('businessId' in list[0]));

    assert('an own role whose profile is missing or CLOSED is not listed', () =>
        buildWorkspaceList(['customer', 'vendor'], [ownCustomer, { ...ownVendor, closed: true }], []).length === 1
        && buildWorkspaceList(['vendor'], [{ ...ownVendor, exists: false }], []).length === 0);
    assert('a role NOT in users.roles is never listed, even with a profile', () =>
        buildWorkspaceList(['customer'], [ownCustomer, ownVendor], []).length === 1);
    assert('a platform-suspended own vendor is listed, unavailable, reason business_suspended', () => {
        const [w] = buildWorkspaceList(['vendor'], [{ ...ownVendor, businessSuspended: true }], []);
        return w.available === false && w.reason === 'business_suspended';
    });
    assert('a SUSPENDED seat is listed unavailable with reason "suspended"', () => {
        const [w] = buildWorkspaceList([], [], [teamRow(memberA, { status: 'suspended' })]);
        return w.available === false && w.reason === 'suspended';
    });
    assert('invited and removed rows, and rows of a closed or missing business, are not listed', () =>
        buildWorkspaceList([], [], [
            teamRow(memberA, { status: 'invited' }),
            teamRow(memberB, { status: 'removed' }),
            teamRow(String(new Types.ObjectId()), { businessClosed: true }),
            teamRow(String(new Types.ObjectId()), { businessExists: false }),
        ]).length === 0);
    assert('a staff seat in a platform-suspended VENDOR is unavailable like its owner', () => {
        const [w] = buildWorkspaceList([], [], [teamRow(memberA, { businessType: 'vendor', businessSuspended: true })]);
        return w.available === false && w.reason === 'business_suspended';
    });
    assert('O-26: a seat whose OWNER is suspended is listed unavailable, reason business_unavailable (vendor AND agency)', () => {
        const [v] = buildWorkspaceList([], [], [teamRow(memberA, { businessType: 'vendor', ownerUnavailable: true })]);
        const [a] = buildWorkspaceList([], [], [teamRow(memberB, { businessType: 'agency', ownerUnavailable: true })]);
        return v.available === false && v.reason === 'business_unavailable'
            && a.available === false && a.reason === 'business_unavailable';
    });
    assert('O-26: the seat\'s own suspension outranks the owner\'s (the member must hear about THEIR seat)', () => {
        const [w] = buildWorkspaceList([], [], [teamRow(memberA, { status: 'suspended', ownerUnavailable: true })]);
        return w.reason === 'suspended';
    });
    assert('the current workspace id: tm → team:<id>, else own:<role>', () =>
        currentWorkspaceId('agency', memberA) === `team:${memberA}` && currentWorkspaceId('vendor', null) === 'own:vendor');
}

// ─────────────────────────────────────────────────────────────────────────────
section('14. The login decision matrix');

{
    const onlyVendor = buildWorkspaceList(['vendor'], [ownVendor], []);
    const vendorAndCustomer = buildWorkspaceList(['customer', 'vendor'], [ownCustomer, ownVendor], []);
    const staffOnly = buildWorkspaceList([], [], [teamRow(memberA)]);
    const staffTwice = buildWorkspaceList([], [], [teamRow(memberA), teamRow(memberB, { businessId: String(new Types.ObjectId()) })]);
    const ownerAndStaff = buildWorkspaceList(['vendor'], [ownVendor], [teamRow(memberA)]);
    const suspendedStaff = buildWorkspaceList([], [], [teamRow(memberA, { status: 'suspended' })]);

    assert('single workspace, no role → that workspace (signs in exactly as today)', () => {
        const d = decideLogin({ workspaces: onlyVendor, heldRoles: ['vendor'] });
        return d.kind === 'own' && d.role === 'vendor';
    });
    assert('several workspaces, no role → choose_workspace with ALL of them (replaces AUTH_ROLE_REQUIRED)', () => {
        const d = decideLogin({ workspaces: vendorAndCustomer, heldRoles: ['customer', 'vendor'] });
        return d.kind === 'choose' && d.workspaces.length === 2;
    });
    assert('a person who is ONLY staff somewhere signs straight in as staff', () => {
        const d = decideLogin({ workspaces: staffOnly, heldRoles: [] });
        return d.kind === 'team' && d.memberId === memberA;
    });
    assert('no workspace at all → refuse no_workspace', () => {
        const d = decideLogin({ workspaces: [], heldRoles: [] });
        return d.kind === 'refuse' && d.refusal === 'no_workspace';
    });
    assert('O-24: no own role + no workspace + nothing else asked → becomes a shopper (no role, or role customer)', () => {
        const none = decideLogin({ workspaces: [], heldRoles: [] });
        const asCustomer = decideLogin({ workspaces: [], heldRoles: [], role: 'customer' });
        return becomesShopper(none, [], {}) && becomesShopper(asCustomer, [], { role: 'customer' })
            && asCustomer.kind === 'refuse' && asCustomer.refusal === 'role_not_found';
    });
    assert('O-24: NOT a shopper when the person holds a role, names a workspace or another role, or still has a seat', () => {
        const none = decideLogin({ workspaces: [], heldRoles: [] });
        const asVendor = decideLogin({ workspaces: [], heldRoles: [], role: 'vendor' });
        const suspendedSeat = decideLogin({ workspaces: buildWorkspaceList([], [], [teamRow(memberA, { status: 'suspended' })]), heldRoles: [] });
        const closedOwn = decideLogin({ workspaces: [], heldRoles: ['customer'] });
        return !becomesShopper(none, [], { workspaceId: `team:${memberA}` })
            && !becomesShopper(asVendor, [], { role: 'vendor' })
            && !becomesShopper(suspendedSeat, [], {})
            && !becomesShopper(closedOwn, ['customer'], {})
            && !becomesShopper({ kind: 'choose', workspaces: [] }, [], {});
    });
    assert('⛔ O-24: login provisions in ONE transaction ($addToSet + the profile), refuses a closed profile, then decides AGAIN', () => {
        const auth = code('modules/auth/auth.service.ts');
        const login = auth.slice(auth.indexOf('async login(input: LoginInput)'), auth.indexOf('private async provisionShopper('));
        const prov = auth.slice(auth.indexOf('private async provisionShopper('), auth.indexOf('async authMe('));
        return /if \(becomesShopper\(decision, heldRoles, input\)\) \{\s*user = await this\.provisionShopper\(user\);\s*decision = decideLogin\(\{\s*workspaces: await workspaceService\.listFor\(user\)/.test(login)
            && login.indexOf('becomesShopper(') > login.indexOf('bcrypt.compare(')
            && login.indexOf('becomesShopper(') < login.indexOf("decision.kind === 'choose'")
            && /if \(existing\?\.closed_at\) throw createAppError\(ERROR_CODES\.ROLE_CLOSED, 409/.test(prov)
            && /runInTransactionWithRetry\(async \(session\) =>/.test(prov)
            && /\$addToSet: \{ roles: 'customer' \}/.test(prov)
            && /CustomerModel\.create\(\s*\[\{[\s\S]*?\}\],\s*\{ session \},?\s*\)/.test(prov)
            && /code !== 11000\) throw error/.test(prov);
    });
    assert('legacy role HELD → the own profile, without consulting the list (byte-identical path)', () => {
        const d = decideLogin({ workspaces: [], heldRoles: ['vendor', 'customer'], role: 'vendor' });
        return d.kind === 'own' && d.role === 'vendor';
    });
    assert('legacy role held wins over a team workspace of the same role', () => {
        const d = decideLogin({ workspaces: ownerAndStaff, heldRoles: ['vendor'], role: 'vendor' });
        return d.kind === 'own';
    });
    assert('legacy role NOT held, one team workspace of it → that team workspace', () => {
        const d = decideLogin({ workspaces: ownerAndStaff, heldRoles: ['vendor'], role: 'agency' });
        return d.kind === 'team' && d.memberId === memberA;
    });
    assert('legacy role NOT held, several team workspaces of it → choose, filtered to that role', () => {
        const d = decideLogin({ workspaces: [...staffTwice, ...onlyVendor], heldRoles: ['vendor'], role: 'agency' });
        return d.kind === 'choose' && d.workspaces.length === 2 && d.workspaces.every((w) => w.role === 'agency');
    });
    assert('legacy role neither held nor worked in → AUTH_ROLE_NOT_FOUND (today\'s answer)', () => {
        const d = decideLogin({ workspaces: onlyVendor, heldRoles: ['vendor'], role: 'agent' });
        return d.kind === 'refuse' && d.refusal === 'role_not_found';
    });
    assert('workspaceId given → exactly that one', () => {
        const d = decideLogin({ workspaces: ownerAndStaff, heldRoles: ['vendor'], workspaceId: `team:${memberA}` });
        return d.kind === 'team' && d.memberId === memberA;
    });
    assert('workspaceId not in the list (someone else\'s member id, malformed) → unavailable', () =>
        [`team:${memberB}`, 'own:agency', 'own:admin', 'team:../x', ''].every((id) => {
            const d = decideLogin({ workspaces: ownerAndStaff, heldRoles: ['vendor'], workspaceId: id });
            return d.kind === 'refuse' && d.refusal === 'unavailable';
        }));
    assert('workspaceId and a role that disagrees → unavailable', () => {
        const d = decideLogin({ workspaces: ownerAndStaff, heldRoles: ['vendor'], workspaceId: `team:${memberA}`, role: 'vendor' });
        return d.kind === 'refuse' && d.refusal === 'unavailable';
    });
    assert('a suspended seat refuses as "suspended" (AUTH_WORKSPACE_UNAVAILABLE) — by id and as the only one', () => {
        const byId = decideLogin({ workspaces: suspendedStaff, heldRoles: [], workspaceId: `team:${memberA}` });
        const only = decideLogin({ workspaces: suspendedStaff, heldRoles: [] });
        return byId.kind === 'refuse' && byId.refusal === 'suspended' && only.kind === 'refuse' && only.refusal === 'suspended';
    });
    assert('a seat in a suspended vendor refuses as business_suspended (AUTH_VENDOR_SUSPENDED, the owner\'s code)', () => {
        const ws = buildWorkspaceList([], [], [teamRow(memberA, { businessType: 'vendor', businessSuspended: true })]);
        const d = decideNamedWorkspace(ws, `team:${memberA}`);
        return d.kind === 'refuse' && d.refusal === 'business_suspended';
    });
    assert('O-26: a seat whose owner is suspended refuses as business_unavailable — by id and as the only one', () => {
        const ws = buildWorkspaceList([], [], [teamRow(memberA, { businessType: 'agency', ownerUnavailable: true })]);
        const byId = decideNamedWorkspace(ws, `team:${memberA}`);
        const only = decideLogin({ workspaces: ws, heldRoles: [] });
        return byId.kind === 'refuse' && byId.refusal === 'business_unavailable'
            && only.kind === 'refuse' && only.refusal === 'business_unavailable';
    });
    assert('O-26: the refusal maps to 403 AUTH_WORKSPACE_UNAVAILABLE { hint: business_unavailable }, the same error resolve throws', () => {
        const ws = code('modules/auth/services/workspace.service.ts');
        const svc = code('modules/team/services/team-session.service.ts');
        return /case 'business_unavailable':\s*throw businessUnavailableError\(\);/.test(ws)
            && /AUTH_WORKSPACE_UNAVAILABLE, 403, [^)]*\{\s*hint: 'business_unavailable'/.test(svc);
    });
    assert('⛔ O-26: resolve refuses a staff session whose business OWNER is not active, after loading the business', () => {
        const svc = code('modules/team/services/team-session.service.ts');
        const body = svc.slice(svc.indexOf('async resolve('));
        const loadAt = body.indexOf('agencyRepo.findById(businessId)');
        const ownerAt = body.indexOf("UserModel.findById(ownerId).select('status')");
        return loadAt > -1 && ownerAt > loadAt
            && /if \(owner && owner\.status !== 'active'\) throw businessUnavailableError\(\);/.test(body);
    });
    assert('O-26: the workspace list reads owners in ONE query and marks ownerUnavailable', () => {
        const ws = code('modules/auth/services/workspace.service.ts');
        return /UserModel\.find\(\{ _id: \{ \$in: ownerIds \}, status: \{ \$ne: 'active' \} \}\)/.test(ws)
            && /ownerUnavailable: !!business\?\.user_id && unavailableOwners\.has\(/.test(ws)
            && /'_id user_id closed_at status display_name preferred_language'/.test(ws);
    });
    assert('⛔ O-26: suspending a user revokes their agencies\' ACTIVE staff maps IN the suspension transaction', () => {
        const svc = code('modules/users/admin-user.service.ts');
        const suspend = svc.slice(svc.indexOf('async suspend('), svc.indexOf('private async revokeAgencyStaffMaps('));
        const revoke = svc.slice(svc.indexOf('private async revokeAgencyStaffMaps('), svc.indexOf('async restore('));
        return /runInTransactionWithRetry\(async \(session\) =>/.test(suspend)
            && /applyStatusChangeIfCurrent\(userId, 'active', 'suspended', \{[\s\S]*?\}, session\)/.test(suspend)
            && /if \(user\) await this\.revokeAgencyStaffMaps\(userId, session\);/.test(suspend)
            && /business_type: 'agency'/.test(revoke) && /status: 'active'/.test(revoke)
            && /reason: 'admin'/.test(revoke) && /emitViewerRevoked\([\s\S]*session,?\s*\)/.test(revoke)
            && /\{ new: true, \.\.\.\(session \? \{ session \} : \{\}\) \}/.test(code('modules/users/user.repository.ts'));
    });
    assert('⛔ the refresh refuses a platform-suspended VENDOR — staff (the loaded business) AND owner, narrow === inactive', () => {
        const auth = code('modules/auth/auth.service.ts');
        const refresh = auth.slice(auth.indexOf('async rotateRefreshToken('), auth.indexOf('// ─── Auth Flows'));
        const staffAt = refresh.indexOf("if (payload.role === 'vendor' && business.status === 'inactive')");
        const ownerAt = refresh.indexOf("const vendor = await this.vendorRepo.findByUserId(String(user._id))");
        const issueAt = refresh.indexOf('this.issueTokenPair(');
        return staffAt > -1 && ownerAt > staffAt && issueAt > ownerAt
            && /if \(vendor\?\.status === 'inactive'\) \{\s*throw createAppError\(ERROR_CODES\.AUTH_VENDOR_SUSPENDED, 403/.test(refresh)
            && (refresh.match(/AUTH_VENDOR_SUSPENDED, 403/g) ?? []).length === 2
            && !/(vendor\?|business)\.status !== 'active'/.test(refresh);
    });
    assert('an own suspended vendor still "enters" — its own AUTH_VENDOR_SUSPENDED check runs at issue time', () => {
        const ws = buildWorkspaceList(['vendor'], [{ ...ownVendor, businessSuspended: true }], []);
        return decideLogin({ workspaces: ws, heldRoles: ['vendor'] }).kind === 'own';
    });
    assert('the login code answers the matrix: no AUTH_ROLE_REQUIRED left in login', () => {
        const auth = code('modules/auth/auth.service.ts');
        const login = auth.slice(auth.indexOf('async login(input: LoginInput)'), auth.indexOf('async authMe('));
        return !login.includes('AUTH_ROLE_REQUIRED') && login.includes('decideLogin(')
            && login.indexOf('bcrypt.compare(input.password') < login.indexOf('decideLogin(');
    });

    const vendorWs = onlyVendor[0];
    const agencyTeam = staffOnly[0];
    const agentOwn: Workspace = { id: 'own:agent', kind: 'own', role: 'agent', app: 'agent', available: true };
    assert('switch: same app → re-issue; another app → handoff with a code; the agent app → a plain link', () =>
        planSwitch('vendor', vendorWs).kind === 'reissue'
        && planSwitch('vendor', agencyTeam).kind === 'handoff_code'
        && planSwitch('vendor', agentOwn).kind === 'handoff_plain');
    assert('handoff URL: <APP_URL>/auth/handoff?code=…, trailing slash tolerated, null without a base', () =>
        handoffUrl('https://agency.example.com/', 'abc') === 'https://agency.example.com/auth/handoff?code=abc'
        && handoffUrl(null, 'abc') === null && handoffUrl('https://agent.example.com', null) === 'https://agent.example.com');
    assert('every app maps to an EXISTING env variable documented in .env.example', () => {
        const example = readFileSync(join(ROOT, '.env.example'), 'utf8');
        const lines = example.split(/\r?\n/);
        return Object.values(APP_URL_ENV).every((name) => lines.some((line) => line.startsWith(`${name}=`)));
    });
}

// ─────────────────────────────────────────────────────────────────────────────
section('15. One-time secrets — the workspace ticket and the handoff code');

{
    const a = generateOneTimeSecret();
    const b = generateOneTimeSecret();
    assert('256-bit, base64url, never repeated', () =>
        isWellFormedOneTimeSecret(a) && a.length === 43 && a !== b && !/[+/=]/.test(a));
    assert('malformed values are rejected before any lookup', () =>
        [undefined, null, 42, '', 'short', `${a}x`, { $gt: '' }].every((v) => !isWellFormedOneTimeSecret(v)));
    assert('stored as SHA-256 hex, never the secret itself', () => {
        const hash = hashOneTimeSecret('workspace_ticket', a);
        return /^[a-f0-9]{64}$/.test(hash) && !hash.includes(a);
    });
    assert('the purpose is in the digest: a ticket can never be presented as a handoff code', () =>
        hashOneTimeSecret('workspace_ticket', a) !== hashOneTimeSecret('handoff_code', a));
    assert('ticket 5 minutes, handoff code 60 seconds', () =>
        ONE_TIME_CODE_TTL_SECONDS.workspace_ticket === 300 && ONE_TIME_CODE_TTL_SECONDS.handoff_code === 60
        && oneTimeCodeExpiry('handoff_code', new Date(0)).getTime() === 60_000);

    const store = code('modules/auth/services/one-time-code.store.ts');
    assert('redeemed by ONE atomic findOneAndDelete on digest + purpose + not expired', () =>
        /findOneAndDelete\(\{\s*hash: hashOneTimeSecret\(purpose, secret\),\s*purpose,\s*expires_at: \{ \$gt: now \},?\s*\}\)/.test(store)
        && !/\.deleteOne\(|\.findOne\(/.test(store));
    assert('no Redis (production Redis has no GETDEL)', () => !/redis/i.test(store));
    const service = code('modules/auth/services/workspace.service.ts');
    assert('a redeemed secret re-checks the account: closed, suspended, password changed, session cap', () => {
        const gate = service.slice(service.indexOf('private async loadForRedemption('));
        return gate.includes('AUTH_ACCOUNT_CLOSED') && gate.includes('AUTH_ACCOUNT_SUSPENDED')
            && gate.includes('isTokenPredatingPasswordChange(') && gate.includes('AUTH_SESSION_CAP_REACHED');
    });
}

// ─────────────────────────────────────────────────────────────────────────────
section('16. Rate-limit buckets and maintenance for the new auth paths');

{
    for (const p of ['/api/auth/switch-workspace', '/api/auth/browser/switch-workspace', '/api/auth/mobile/switch-workspace']) {
        assert(`${p} → session bucket (behind requireAuth, presents no password)`, () => isAuthSessionPathname(p));
    }
    for (const p of [
        '/api/auth/workspace', '/api/auth/browser/workspace', '/api/auth/mobile/workspace',
        '/api/auth/handoff/redeem', '/api/auth/browser/handoff/redeem', '/api/auth/mobile/handoff/redeem',
        '/api/auth/login', '/api/auth/mobile/login',
    ]) {
        assert(`${p} → STRICT credential bucket (redeems a secret)`, () => !isAuthSessionPathname(p));
    }
    assert('every new session entry states its reason', () =>
        AUTH_SESSION_PATHS.filter((e) => e.prefix.includes('switch-workspace')).every((e) => e.reason.length > 40));

    const readonly = { ...MAINTENANCE_OFF, mode: 'readonly' as const };
    const down = { ...MAINTENANCE_OFF, mode: 'down' as const };
    const now = new Date();
    assert('maintenance: workspace / handoff redemption get LOGIN\'s treatment (refused in readonly and down)', () =>
        ['/api/auth/login', '/api/auth/workspace', '/api/auth/mobile/workspace', '/api/auth/handoff/redeem', '/api/auth/browser/handoff/redeem']
            .every((p) => !evaluateMaintenance(readonly, now, 'POST', p).allowed && !evaluateMaintenance(down, now, 'POST', p).allowed));
    assert('…the workspace reads stay readable in a read-only window', () =>
        evaluateMaintenance(readonly, now, 'GET', '/api/me/workspaces').allowed
        && evaluateMaintenance(readonly, now, 'GET', '/api/me/team-context').allowed);

    const routes = (rel: string) => code(rel);
    assert('switch-workspace is behind requireAuth and declared personal in all three namespaces', () =>
        ['modules/auth/auth.routes.ts', 'modules/auth/routes/browser-auth.routes.ts', 'modules/auth/routes/mobile-auth.routes.ts']
            .every((rel) => /'\/switch-workspace',[\s\S]{0,60}requireAuth,\s*requirePermission\.personal\(\)/.test(routes(rel))));
    assert('workspace and handoff/redeem are public (the secret is the credential)', () =>
        ['modules/auth/auth.routes.ts', 'modules/auth/routes/browser-auth.routes.ts', 'modules/auth/routes/mobile-auth.routes.ts']
            .every((rel) => !/'\/workspace',[^)]*requireAuth/.test(routes(rel)) && !/'\/handoff\/redeem',[^)]*requireAuth/.test(routes(rel))));
    assert('the bearer workspace handlers set no cookie: they live outside mobile-auth.controller.ts', () =>
        /buildWorkspaceAuthHandlers\('mobile'\)/.test(routes('modules/auth/routes/mobile-auth.routes.ts'))
        && !/setAuthCookies|res\.cookie\s*\(/.test(code('modules/auth/controllers/mobile-auth.controller.ts')));
    assert('/api/me/workspaces and /api/me/team-context are mounted ABOVE /me and declared personal', () => {
        // Raw text: api/index.ts has `/auth/*`-style paths inside `//` comments, which the
        // block-comment stripper would read as comment openers and swallow real lines with.
        const index = read('api/index.ts');
        const me = routes('modules/auth/routes/me-workspace.routes.ts');
        return index.indexOf("router.use('/me/workspaces'") > -1
            && index.indexOf("router.use('/me/workspaces'") < index.indexOf("router.use('/me', userAccountRoutes)")
            && (me.match(/requireAuth, requirePermission\.personal\(\)/g) ?? []).length === 2;
    });
}

// ─────────────────────────────────────────────────────────────────────────────
section('17. Per-app workspaces (owner decision O-4)');

{
    // A person with: own customer, own vendor, a seat in an agency, and an own agent profile.
    const agentOwn = { role: 'agent' as const, exists: true, closed: false };
    const all = buildWorkspaceList(['customer', 'vendor', 'agent'], [ownCustomer, ownVendor, agentOwn], [teamRow(memberA)]);
    const ids = (ws: readonly Workspace[]) => ws.map((w) => w.id).join(',');
    const held = ['customer', 'vendor', 'agent'];

    assert('the vendor app lists only vendor workspaces, the agency app only agency ones', () =>
        ids(workspacesForApp(all, 'vendor')) === 'own:vendor' && ids(workspacesForApp(all, 'agency')) === `team:${memberA}`);
    assert('the website — and a client that names no app — list ALL of them', () =>
        workspacesForApp(all, 'website').length === all.length && workspacesForApp(all, undefined).length === all.length);
    assert('which app signs into what: vendor→vendor, agency→agency, website→customer only, none→everything', () =>
        appSignsInto('vendor', 'vendor') && !appSignsInto('vendor', 'agency')
        && appSignsInto('agency', 'agency') && !appSignsInto('agency', 'customer')
        && appSignsInto('website', 'customer') && !appSignsInto('website', 'vendor') && !appSignsInto('website', 'agency')
        && (['customer', 'vendor', 'agency', 'agent'] as const).every((a) => appSignsInto(undefined, a))
        && appListsWorkspace('website', 'agent') && !appListsWorkspace('vendor', 'agent'));

    assert('NO app: the WP-5 matrix is unchanged (4 workspaces → choose all)', () => {
        const d = decideLogin({ workspaces: all, heldRoles: held });
        return d.kind === 'choose' && d.workspaces.length === 4;
    });
    assert('app=vendor, exactly one matching → signs in (own vendor), no handoff', () => {
        const d = decideLogin({ workspaces: all, heldRoles: held, app: 'vendor' });
        return d.kind === 'own' && d.role === 'vendor';
    });
    assert('app=agency, exactly one matching seat → signs in as staff', () => {
        const d = decideLogin({ workspaces: all, heldRoles: held, app: 'agency' });
        return d.kind === 'team' && d.memberId === memberA;
    });
    assert('app=agency, several matching → choose_workspace with ONLY the agency ones', () => {
        const two = buildWorkspaceList(['vendor'], [ownVendor], [teamRow(memberA), teamRow(memberB, { businessId: String(new Types.ObjectId()) })]);
        const d = decideLogin({ workspaces: two, heldRoles: ['vendor'], app: 'agency' });
        return d.kind === 'choose' && d.workspaces.length === 2 && d.workspaces.every((w) => w.app === 'agency');
    });
    assert('app=agency, none matching while the person has workspaces elsewhere → other_app', () => {
        const d = decideLogin({ workspaces: buildWorkspaceList(['vendor'], [ownVendor], []), heldRoles: ['vendor'], app: 'agency' });
        return d.kind === 'refuse' && d.refusal === 'other_app';
    });
    assert('app=vendor|agency, the ONLY workspace is the customer one → customer_only, not other_app (2026-12-23)', () =>
        (['vendor', 'agency'] as const).every((app) => {
            const d = decideLogin({ workspaces: buildWorkspaceList(['customer'], [ownCustomer], []), heldRoles: ['customer'], app });
            return d.kind === 'refuse' && d.refusal === 'customer_only';
        }));
    assert('…a customer PLUS a workspace in the other business app stays other_app (it names a real place)', () => {
        const d = decideLogin({ workspaces: buildWorkspaceList(['customer', 'vendor'], [ownCustomer, ownVendor], []), heldRoles: ['customer', 'vendor'], app: 'agency' });
        return d.kind === 'refuse' && d.refusal === 'other_app';
    });
    assert('…and an agent-only person in a business app is other_app (the agent app is a real place)', () => {
        const d = decideLogin({ workspaces: buildWorkspaceList(['agent'], [agentOwn], []), heldRoles: ['agent'], app: 'vendor' });
        return d.kind === 'refuse' && d.refusal === 'other_app';
    });
    assert('…and nothing at all is still no_workspace, whatever the app', () => {
        const d = decideLogin({ workspaces: [], heldRoles: [], app: 'vendor' });
        return d.kind === 'refuse' && d.refusal === 'no_workspace';
    });
    assert('app=website: several → choose ALL; the only one being customer → signs in there', () => {
        const d = decideLogin({ workspaces: all, heldRoles: held, app: 'website' });
        const onlyCustomer = buildWorkspaceList(['customer'], [ownCustomer], []);
        const c = decideLogin({ workspaces: onlyCustomer, heldRoles: ['customer'], app: 'website' });
        return d.kind === 'choose' && d.workspaces.length === 4 && c.kind === 'own' && c.role === 'customer';
    });
    assert('app=website, the only workspace is a vendor one → HANDOFF to the vendor app, never a pair', () => {
        const d = decideLogin({ workspaces: buildWorkspaceList(['vendor'], [ownVendor], []), heldRoles: ['vendor'], app: 'website' });
        return d.kind === 'handoff' && d.app === 'vendor' && d.workspaceId === 'own:vendor';
    });
    assert('app=vendor + workspaceId of an agency seat → handoff to the agency app', () => {
        const d = decideLogin({ workspaces: all, heldRoles: held, app: 'vendor', workspaceId: `team:${memberA}` });
        return d.kind === 'handoff' && d.app === 'agency' && d.workspaceId === `team:${memberA}`;
    });
    assert('app=vendor + own agent → handoff to the AGENT app (served by its plain link, no code)', () => {
        const d = decideNamedForApp(all, 'own:agent', 'vendor');
        return d.kind === 'handoff' && d.app === 'agent';
    });
    assert('a legacy role held, in another app → handoff; in the same app → own sign-in', () => {
        const cross = decideLogin({ workspaces: all, heldRoles: held, app: 'agency', role: 'vendor' });
        const same = decideLogin({ workspaces: all, heldRoles: held, app: 'vendor', role: 'vendor' });
        return cross.kind === 'handoff' && cross.app === 'vendor' && same.kind === 'own';
    });
    assert('legacy role not held, its seats only in another app → other_app (not role_not_found)', () => {
        const d = decideLogin({ workspaces: all, heldRoles: held, app: 'vendor', role: 'agency' });
        return d.kind === 'refuse' && d.refusal === 'other_app';
    });
    assert('a suspended seat in another app is REFUSED here, not handed off to be refused there', () => {
        const ws = buildWorkspaceList([], [], [teamRow(memberA, { status: 'suspended' })]);
        const d = decideNamedForApp(ws, `team:${memberA}`, 'vendor');
        return d.kind === 'refuse' && d.refusal === 'suspended';
    });
    assert('a platform-suspended own vendor is refused before any handoff', () => {
        const ws = buildWorkspaceList(['vendor'], [{ ...ownVendor, businessSuspended: true }], []);
        const d = decideNamedForApp(ws, 'own:vendor', 'website');
        return d.kind === 'refuse' && d.refusal === 'business_suspended';
    });
    assert('a named workspace that is not the person\'s stays unavailable for every app', () =>
        (['vendor', 'agency', 'website', undefined] as const).every((app) => {
            const d = decideNamedForApp(all, `team:${memberB}`, app);
            return d.kind === 'refuse' && d.refusal === 'unavailable';
        }));

    const schemas = code('modules/auth/auth.schemas.ts');
    assert('`app` is an optional closed enum on login, switch-workspace and the list query', () =>
        /const CallingAppSchema = z\.enum\(CALLING_APPS\)\.optional\(\);/.test(schemas)
        && (schemas.match(/app: CallingAppSchema/g) ?? []).length === 3);
    const store = code('modules/auth/services/one-time-code.store.ts');
    const service = code('modules/auth/services/workspace.service.ts');
    assert('the ticket records the calling app, and its redemption decides AS that app', () =>
        /app: claims\.app \?\? null/.test(store)
        && /enterNamed\(user, workspaceId, claims\.authTime, claims\.app \?\? undefined\)/.test(service));
    assert('the handoff code is redeemed by the receiving app — it never hands off again', () =>
        /enterNamed\(user, claims\.workspaceId, claims\.authTime\)/.test(service));
    assert('a handoff answer sets no cookie and mints no pair, in all three login controllers', () =>
        ['modules/auth/auth.controller.ts', 'modules/auth/controllers/browser-auth.controller.ts', 'modules/auth/controllers/mobile-auth.controller.ts']
            .every((rel) => {
                const src = code(rel);
                const at = src.indexOf("result.step === 'handoff'");
                return at > -1 && at < src.indexOf('const { user, role, role_entity, accessToken, refreshToken } = result;');
            }));
    assert('the other_app and customer_only refusals carry `hint` + `apps` (both allowlisted) and nothing else', () =>
        /const apps = appLinks\(decision\.apps \?\? \[\], process\.env\);/.test(service)
        && /AUTH_WORKSPACE_UNAVAILABLE, 403, undefined, \{ hint: 'other_app', apps \}/.test(service)
        && /AUTH_WORKSPACE_UNAVAILABLE, 403, undefined, \{ hint: 'customer_only', apps \}/.test(service)
        && /new Set\(\['required', 'requiredany', 'resource', 'hint', 'apps'\]\)/.test(code('core/error-detail-policy.ts')));
    assert('no other file raises a 401/403 carrying `apps` (the allowlist is per category; its reason holds for the sign-in refusal only)', () => {
        const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
            e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
        const offenders = walk(SRC).filter((f) => !f.endsWith(join('auth', 'services', 'workspace.service.ts')))
            .filter((f) => /createAppError\([^;]*?\b40[13]\b[^;]*?\bapps\b/.test(stripComments(readFileSync(f, 'utf8'))));
        if (offenders.length) console.log('      offenders:', offenders);
        return offenders.length === 0;
    });

    // ── TEAM-ACCOUNTS-PLAN § 2.4 D-3 (owner, 2026-12-24): name the app and give its address ──
    const appsOf = (d: ReturnType<typeof decideLogin>) => (d.kind === 'refuse' ? d.apps : undefined);
    assert('D-3 other_app names the apps the person\'s workspaces are in — business ones first, once each, never the caller', () => {
        const d = decideLogin({ workspaces: buildWorkspaceList(['customer', 'vendor'], [ownCustomer, ownVendor], []), heldRoles: ['customer', 'vendor'], app: 'agency' });
        return d.kind === 'refuse' && d.refusal === 'other_app' && JSON.stringify(appsOf(d)) === JSON.stringify(['vendor', 'customer']);
    });
    assert('D-3 an agent-only person in a business app is pointed at the agent app', () =>
        JSON.stringify(appsOf(decideLogin({ workspaces: buildWorkspaceList(['agent'], [agentOwn], []), heldRoles: ['agent'], app: 'vendor' })))
            === JSON.stringify(['agent']));
    assert('D-3 customer_only names the website (the customer app)', () =>
        (['vendor', 'agency'] as const).every((app) => JSON.stringify(appsOf(decideLogin({
            workspaces: buildWorkspaceList(['customer'], [ownCustomer], []), heldRoles: ['customer'], app,
        }))) === JSON.stringify(['customer'])));
    assert('D-3 two seats in the other business app name it once', () => {
        const two = buildWorkspaceList([], [], [teamRow(memberA), teamRow(memberB, { businessId: String(new Types.ObjectId()) })]);
        return JSON.stringify(appsOf(decideLogin({ workspaces: two, heldRoles: [], app: 'vendor' }))) === JSON.stringify(['agency']);
    });
    assert('D-3 a legacy role whose seats are only in another app names THAT app alone', () =>
        JSON.stringify(appsOf(decideLogin({ workspaces: all, heldRoles: held, app: 'vendor', role: 'agency' }))) === JSON.stringify(['agency']));
    assert('D-3 appLinks: each app\'s configured sign-in address, trailing slash trimmed; unset → url null', () => {
        const env = { VENDOR_APP_URL: 'https://vendor.wi-mall.com/', AGENCY_APP_URL: 'https://agency.wi-mall.com', STOREFRONT_URL: 'https://wi-mall.com' };
        return JSON.stringify(appLinks(['agency', 'agent', 'customer', 'vendor'], env)) === JSON.stringify([
            { app: 'agency', url: 'https://agency.wi-mall.com' },
            { app: 'agent', url: null },
            { app: 'customer', url: 'https://wi-mall.com' },
            { app: 'vendor', url: 'https://vendor.wi-mall.com' },
        ]) && appLinks([], env).length === 0;
    });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

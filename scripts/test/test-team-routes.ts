/**
 * test:team-routes — every route a vendor or agency session can reach declares its team
 * permission (TEAM-ACCOUNTS-PLAN WP-1). DB-free.
 *
 *   § 1  `requirePermission` / `.ownerOnly()` / `.personal()` on fake requests
 *   § 2  ⛔ the source scan: exactly ONE declaration on every in-scope route, and every key
 *        named exists in the catalog of the business type(s) that reach it
 *   § 3  ⛔ `GET /api/tracking/visible-agents` answers a refused team member 200 + empty set
 *
 * The scan is modelled on `test:service-listings`' `requireVendorKind` scan, and keeps the same
 * bare-mount rule: a router mounted at bare `/vendor` or `/agency` must declare PER ROUTE.
 *
 * Run: npm run test:team-routes
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import path from 'path';

import { requirePermission, teamContextOf } from '../../src/api/middlewares/team-permission.middleware';
import { TeamContext, ownerTeamContext } from '../../src/modules/team/domain/team-context.types';
import { ALL_LOCATIONS_SCOPE } from '../../src/modules/team/domain/team-scope.types';
import { TeamBusinessType, findPermission } from '../../src/modules/team/domain/team-permission.catalog';
import { ERROR_CODES } from '../../src/core/error-codes';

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
const SRC = path.join(ROOT, 'src');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');
const rel = (abs: string): string => path.relative(ROOT, abs).split(path.sep).join('/');

/** Same character walk as test:service-listings — a regex stripper eats real code here. */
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

// ─── Fake request plumbing ───────────────────────────────────────────────────

interface Run { called: boolean; error: unknown; refusedHandler: boolean; locals: Record<string, unknown> }

function run(guard: ReturnType<typeof requirePermission>, auth: unknown, body?: unknown): Run {
    const res = { locals: {} as Record<string, unknown>, json: () => res };
    const out: Run = { called: false, error: undefined, refusedHandler: false, locals: res.locals };
    guard({ auth, body } as never, res as never, (err?: unknown) => { out.called = true; out.error = err; });
    return out;
}
const codeOf = (err: unknown): string | undefined => (err as { code?: string } | undefined)?.code;
const statusOf = (err: unknown): number | undefined => (err as { statusCode?: number } | undefined)?.statusCode;
const requiredOf = (err: unknown): unknown => (err as { details?: { required?: unknown } } | undefined)?.details?.required;
const passedClean = (r: Run): boolean => r.called && r.error === undefined;

function staff(permissions: string[]): TeamContext {
    return {
        isOwner: false,
        memberId: '65a000000000000000000001',
        permissions: new Set(permissions),
        scope: ALL_LOCATIONS_SCOPE,
        topics: new Set(),
    };
}

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 1 the middleware on fake requests');

const vendorOwner = { role: 'vendor' };                                   // no team yet (pre-WP-5)
const vendorOwnerExplicit = { role: 'vendor', team: ownerTeamContext('vendor') };
const agencyOwner = { role: 'agency', team: ownerTeamContext('agency') };
const vendorStaff = { role: 'vendor', team: staff(['orders.read', 'catalog.read']) };
const agencyStaff = { role: 'agency', team: staff(['shipments.read']) };

assert('teamContextOf: a missing `team` is the OWNER context of the role (works before WP-5)', () =>
    teamContextOf({ auth: vendorOwner } as never).isOwner
    && teamContextOf({ auth: vendorOwner } as never).permissions.has('payouts.setup'));
assert('teamContextOf: a present `team` is returned as-is', () =>
    teamContextOf({ auth: vendorStaff } as never) === vendorStaff.team);
assert('teamContextOf: no session at all → the neutral personal context, never a throw', () =>
    teamContextOf({} as never).permissions.size === 0);

assert('⛔ owner (no team, today\'s path) passes all three forms', () =>
    passedClean(run(requirePermission('payouts.request'), vendorOwner))
    && passedClean(run(requirePermission.ownerOnly(), vendorOwner))
    && passedClean(run(requirePermission.personal(), vendorOwner)));
assert('owner with an explicit owner context passes all three forms (vendor and agency)', () =>
    [vendorOwnerExplicit, agencyOwner].every((a) =>
        passedClean(run(requirePermission('money.read'), a))
        && passedClean(run(requirePermission.ownerOnly(), a))
        && passedClean(run(requirePermission.personal(), a))));
assert('an OWNER passes even a key of the other business type (owners are never constrained)', () =>
    passedClean(run(requirePermission('tracking.view'), vendorOwner)));

assert('staff WITH the key passes', () => passedClean(run(requirePermission('orders.read'), vendorStaff)));
assert('⛔ staff WITHOUT the key: 403 AUTH_TEAM_PERMISSION_FORBIDDEN, details.required = the key', () => {
    const r = run(requirePermission('orders.manage'), vendorStaff);
    return codeOf(r.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN && statusOf(r.error) === 403
        && requiredOf(r.error) === 'orders.manage';
});
assert('⛔ a key of the OTHER business type is refused for staff even if the set carries the string', () => {
    const corrupted = { role: 'vendor', team: staff(['tracking.view', 'shipments.read']) };
    const r1 = run(requirePermission('tracking.view'), corrupted);
    const r2 = run(requirePermission('shipments.read'), corrupted);
    const r3 = run(requirePermission('orders.read'), { role: 'agency', team: staff(['orders.read']) });
    return codeOf(r1.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN
        && codeOf(r2.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN
        && codeOf(r3.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN;
});
assert('agency staff with the agency key passes', () => passedClean(run(requirePermission('shipments.read'), agencyStaff)));
assert('⛔ ownerOnly refuses every staff session: 403, details.required = owner', () => {
    const all = { role: 'vendor', team: staff(['team.manage', 'payouts.setup', 'orders.read']) };
    const r = run(requirePermission.ownerOnly(), all);
    const a = run(requirePermission.ownerOnly(), agencyStaff);
    return codeOf(r.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN && statusOf(r.error) === 403
        && requiredOf(r.error) === 'owner' && requiredOf(a.error) === 'owner';
});
assert('personal passes any staff session, including one with no permission at all', () =>
    passedClean(run(requirePermission.personal(), { role: 'vendor', team: staff([]) }))
    && passedClean(run(requirePermission.personal(), agencyStaff)));
assert('customer / agent / admin-caller sessions pass every form untouched', () =>
    ['customer', 'agent', 'admin'].every((role) => {
        const a = { role, team: staff([]) }; // even a stray non-owner context does not constrain them
        return passedClean(run(requirePermission('orders.manage'), a))
            && passedClean(run(requirePermission.ownerOnly(), a))
            && passedClean(run(requirePermission.personal(), { role }));
    }));
assert('res.locals.teamDeclared / teamPermission are set in every passing case', () => {
    const a = run(requirePermission('orders.read'), vendorStaff);
    const b = run(requirePermission.ownerOnly(), vendorOwner);
    const c = run(requirePermission.personal(), vendorStaff);
    const d = run(requirePermission('orders.manage'), { role: 'customer' });
    return a.locals.teamDeclared === true && a.locals.teamPermission === 'orders.read'
        && b.locals.teamDeclared === true && b.locals.teamPermission === 'owner_only'
        && c.locals.teamDeclared === true && c.locals.teamPermission === 'personal'
        && d.locals.teamDeclared === true && d.locals.teamPermission === 'orders.manage';
});
assert('…and on a refusal too (WP-10 records refusals with the permission)', () => {
    const r = run(requirePermission('orders.manage'), vendorStaff);
    const o = run(requirePermission.ownerOnly(), vendorStaff);
    return r.locals.teamDeclared === true && r.locals.teamPermission === 'orders.manage'
        && o.locals.teamPermission === 'owner_only';
});

assert('onRefused: a refused staff session gets the handler instead of the 403; next is not called', () => {
    let handled = false;
    const guard = requirePermission('tracking.view', { onRefused: () => { handled = true; } });
    const r = run(guard, agencyStaff);
    return handled && !r.called && r.locals.teamPermission === 'tracking.view';
});
assert('onRefused: an owner, a staff member holding the key, and a customer all reach next()', () => {
    let handled = 0;
    const guard = requirePermission('tracking.view', { onRefused: () => { handled++; } });
    return passedClean(run(guard, agencyOwner))
        && passedClean(run(guard, { role: 'agency', team: staff(['tracking.view']) }))
        && passedClean(run(guard, { role: 'customer' }))
        && passedClean(run(guard, { role: 'agent' }))
        && handled === 0;
});

// anyOf — one declaration, several keys (owner decision O-25, the file library).
const LIB = ['catalog.manage', 'store.edit', 'listings.manage', 'magazin.edit'] as const;
assert('anyOf: staff holding ANY key of their own type passes, stamped with the key that let them in', () => {
    const v = run(requirePermission.anyOf(LIB), { role: 'vendor', team: staff(['store.edit']) });
    const a = run(requirePermission.anyOf(LIB), { role: 'agency', team: staff(['magazin.edit']) });
    return passedClean(v) && v.locals.teamPermission === 'store.edit'
        && passedClean(a) && a.locals.teamPermission === 'magazin.edit';
});
assert('⛔ anyOf: staff with none of them → 403, details.required = their type\'s keys joined by |', () => {
    const v = run(requirePermission.anyOf(LIB), { role: 'vendor', team: staff(['orders.read', 'tickets.manage']) });
    const a = run(requirePermission.anyOf(LIB), { role: 'agency', team: staff(['shipments.read']) });
    return codeOf(v.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN && statusOf(v.error) === 403
        && requiredOf(v.error) === 'catalog.manage|store.edit|listings.manage'
        && requiredOf(a.error) === 'magazin.edit'
        && v.locals.teamPermission === 'catalog.manage' && a.locals.teamPermission === 'magazin.edit';
});
assert('⛔ anyOf: a key of the OTHER type never counts, even if the set carries the string', () => {
    const r = run(requirePermission.anyOf(LIB), { role: 'agency', team: staff(['catalog.manage', 'store.edit']) });
    return codeOf(r.error) === ERROR_CODES.AUTH_TEAM_PERMISSION_FORBIDDEN;
});
assert('anyOf: owners, customers and agents pass untouched', () =>
    passedClean(run(requirePermission.anyOf(LIB), vendorOwner))
    && passedClean(run(requirePermission.anyOf(LIB), agencyOwner))
    && passedClean(run(requirePermission.anyOf(LIB), { role: 'customer' }))
    && passedClean(run(requirePermission.anyOf(LIB), { role: 'agent', team: staff([]) })));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 2 ⛔ every route a vendor or agency session can reach declares exactly one permission');

function routeFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir)) {
            const full = path.join(dir, entry);
            if (statSync(full).isDirectory()) walk(full);
            else if (/(^|\.)routes\.ts$/.test(entry)) out.push(full);
        }
    };
    walk(SRC);
    return out.sort();
}

/**
 * Routers that sit outside this scan, with the reason. `modules/auth/**` is sign-in plumbing
 * owned by WP-5, which declares its own routes and pins them in `test:team`.
 */
const EXCLUDED_PREFIXES: Record<string, string> = {
    'src/modules/auth/': 'sign-in plumbing — WP-5 owns these files and pins its declarations in test:team',
};

/** A file with no `requireAuth` of its own that is mounted under an authenticated router. */
const MOUNTED_UNDER_AUTH: Record<string, string> = {
    'src/modules/channel-connections/channel-connection.routes.ts': 'mounted at /api/me/connections inside user.routes.ts, after its router.use(requireAuth)',
};

/** Authenticated-by-nothing routes inside otherwise-scanned files: reviewed, and pinned. */
const EXPECTED_UNAUTHENTICATED = [
    'src/modules/catalog/routes/product-booking.routes.ts GET /:productId/availability',
    'src/modules/digital-delivery/routes/customer.routes.ts GET /download/:token', // the token is the credential
    'src/modules/integrations/calendar/google/google.routes.ts GET /callback',
    'src/modules/payments/routes/payment.routes.ts GET /options',
    'src/modules/payments/routes/payment.routes.ts GET /session/:token',
    'src/modules/payments/routes/payment.routes.ts POST /:transactionId/authorize',
    'src/modules/payments/routes/payment.routes.ts POST /initiate',
    'src/modules/payments/routes/payment.routes.ts POST /verify',
    'src/modules/tracking-integration/routes/tracking.routes.ts POST /agent-state',
].sort();

/**
 * Keys a ROLE-AGNOSTIC router may name although one business type lacks them. That type's staff
 * fail closed, which is the reviewed intent in each case.
 */
const ONE_SIDED_KEYS: Record<string, string> = {
    'src/modules/tracking-integration/routes/tracking.routes.ts tracking.view': 'a vendor sees no agents today; vendor staff get the empty set',
    'src/modules/integrations/calendar/google/google.routes.ts bookings.read': 'calendar is a seller feature; agency staff fail closed',
};

/** The routers mounted at BARE /vendor or /agency — never a router-level declaration there. */
const BARE_MOUNT_FILES: Record<string, string> = {
    vendorRoutes: 'src/modules/vendor/routes.ts',
    vendorBillingRoutes: 'src/modules/billing/routes/vendor-billing.routes.ts',
    vendorEarningsRoutes: 'src/modules/earnings/routes/vendor-earnings.routes.ts',
    agencyRoutes: 'src/modules/delivery/agency.routes.ts',
    agencyBillingRoutes: 'src/modules/billing/routes/agency-billing.routes.ts',
    agencyEarningsRoutes: 'src/modules/earnings/routes/agency-earnings.routes.ts',
};

/** The router list of the plan's WP-1 section, verified by grep on 2026-11-26. */
const PLAN_ROUTERS = [
    'src/modules/vendor/routes.ts', 'src/modules/store/routes.ts', 'src/modules/booking/routes/vendor-booking.routes.ts',
    'src/modules/catalog/routes/vendor-products.routes.ts', 'src/modules/catalog/routes/vendor-inventory.routes.ts',
    'src/modules/categories/routes/vendor-category.routes.ts', 'src/modules/ai-copy/routes/vendor-ai-copy.routes.ts',
    'src/modules/stock-requests/routes/vendor-stock-request.routes.ts', 'src/modules/billing/routes/vendor-billing.routes.ts',
    'src/modules/earnings/routes/vendor-earnings.routes.ts', 'src/modules/transactions/routes/vendor-transaction.routes.ts',
    'src/modules/reviews/routes/vendor-review.routes.ts', 'src/modules/tickets/routes/vendor-ticket.routes.ts',
    'src/modules/agency-connections/routes/vendor-connection.routes.ts', 'src/modules/listings/routes/vendor-listing.routes.ts',
    'src/modules/listings/routes/vendor-listing-settings.routes.ts', 'src/modules/listings/routes/vendor-lead.routes.ts',
    'src/modules/inventory/storage-invoice.routes.ts', 'src/modules/vendors/routes/vendor-analytics.routes.ts',
    'src/modules/delivery/agency.routes.ts', 'src/modules/magazin/routes.ts', 'src/modules/inventory/routes.ts',
    'src/modules/stock-requests/routes/agency-stock-request.routes.ts', 'src/modules/billing/routes/agency-billing.routes.ts',
    'src/modules/earnings/routes/agency-earnings.routes.ts', 'src/modules/transactions/routes/subscriber-transaction.routes.ts',
    'src/modules/reviews/routes/agency-review.routes.ts', 'src/modules/tickets/routes/agency-ticket.routes.ts',
    'src/modules/agency-connections/routes/agency-connection.routes.ts', 'src/modules/agents/routes/agency-roster.routes.ts',
    'src/modules/identity-verification/routes/kyc.routes.ts',
    // shared routers vendor / agency sessions also reach
    'src/modules/users/user.routes.ts', 'src/modules/channel-connections/channel-connection.routes.ts',
    'src/modules/referrals/routes/me-referral.routes.ts', 'src/modules/payment-methods/routes.ts',
    'src/modules/payments/routes/payment.routes.ts', 'src/modules/geo/routes.ts',
    'src/modules/integrations/calendar/google/google.routes.ts', 'src/modules/tracking-integration/routes/tracking.routes.ts',
    'src/api/routes/file-upload.routes.ts',
    // found by the scan beyond the plan's list
    'src/modules/booking/routes/booking-payment.routes.ts', 'src/modules/catalog/routes/product-booking.routes.ts',
];

/** The text of a call's arguments, from the `(` at `open` to its matching `)`. */
function callArgs(code: string, open: number): string {
    let depth = 0;
    let quote: string | null = null;
    for (let i = open; i < code.length; i++) {
        const c = code[i];
        if (quote) {
            if (c === '\\') { i++; continue; }
            if (c === quote) quote = null;
            continue;
        }
        if (c === '\'' || c === '"' || c === '`') { quote = c; continue; }
        if (c === '(') depth++;
        else if (c === ')') { depth--; if (depth === 0) return code.slice(open + 1, i); }
    }
    return code.slice(open + 1);
}

const ROLE_LIST = /requireRole\(\s*\[([^\]]*)\]\s*\)/;
const rolesOf = (text: string): string[] | null => {
    const m = ROLE_LIST.exec(text);
    if (!m) return null;
    if (/^\s*role\s*$/.test(m[1])) return ['vendor', 'agency', 'agent']; // buildKycRouter(role)
    return [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]);
};
const countDeclarations = (text: string): number =>
    (text.match(/\brequirePermission\s*\(/g) ?? []).length
    + (text.match(/\brequirePermission\.(?:ownerOnly|personal)\s*\(\s*\)/g) ?? []).length
    + (text.match(/\brequirePermission\.anyOf\s*\(/g) ?? []).length;

/**
 * The key groups of `requirePermission.anyOf(...)` in a route's arguments: an inline array, or the
 * name of a `const X = [...]` declared in the same file. An unresolvable argument yields an EMPTY
 * group, which the key check refuses.
 */
function anyOfGroups(args: string, fileCode: string): string[][] {
    return [...args.matchAll(/\brequirePermission\.anyOf\(\s*(\[[^\]]*\]|\w+)/g)].map((m) => {
        let list = m[1];
        if (!list.startsWith('[')) {
            const decl = /const\s+(\w+)\s*(?::[^=]+)?=\s*(\[[^\]]*\])/g;
            list = [...fileCode.matchAll(decl)].find((d) => d[1] === m[1])?.[2] ?? '[]';
        }
        return [...list.matchAll(/'([^']+)'/g)].map((k) => k[1]);
    });
}

interface ScannedRoute { file: string; label: string; declarations: number; keys: string[]; anyOf: string[][]; types: TeamBusinessType[] }

const scanned: ScannedRoute[] = [];
const unauthenticated: string[] = [];
const routerLevel: Array<{ file: string; router: string }> = [];
const filesInScope = new Set<string>();

for (const abs of routeFiles()) {
    const file = rel(abs);
    if (Object.keys(EXCLUDED_PREFIXES).some((p) => file.startsWith(p))) continue;
    const code = stripComments(readFileSync(abs, 'utf8'));
    if (!/\brequireAuth\b/.test(code) && !MOUNTED_UNDER_AUTH[file]) continue;

    const routers = [...code.matchAll(/(?:const|let)\s+(\w+)\s*(?::\s*\w+\s*)?=\s*(?:express\.)?Router\(/g)].map((m) => m[1]);
    // `const vendorAuth = [requireAuth, requireRole(['vendor']), …]` — middleware bundles.
    const bundles = new Map<string, string>();
    for (const m of code.matchAll(/const\s+(\w+)\s*=\s*\[([^\]]*\][^\]]*|[^\]]*)\]/g)) {
        if (/requireAuth|requireRole/.test(m[2])) bundles.set(m[1], m[2]);
    }
    const identifiers = (text: string): Set<string> => new Set(text.match(/\b\w+\b/g) ?? []);
    const expand = (text: string): string => {
        const ids = identifiers(text);
        return text + [...bundles].filter(([name]) => ids.has(name)).map(([, body]) => ` ${body}`).join('');
    };

    // Every `<identifier>.<use|verb>(` call, kept only when the identifier is one of the routers.
    // (A fixed regex filtered by name — the lint rule bans building a RegExp from a variable.)
    const calls = [...code.matchAll(/\b(\w+)\.(use|get|post|put|patch|delete)\(/g)]
        .filter((m) => routers.includes(m[1]))
        .map((m) => ({ router: m[1], verb: m[2], index: m.index, args: callArgs(code, m.index + m[0].length - 1) }));

    for (const r of routers) {
        const uses = calls.filter((c) => c.router === r && c.verb === 'use');
        const useAuthAt = uses.find((c) => /^\s*requireAuth\s*$/.test(c.args))?.index
            ?? (MOUNTED_UNDER_AUTH[file] ? 0 : Infinity);
        const useRole = (() => {
            const c = uses.find((u) => /^\s*requireRole\(/.test(u.args));
            return c ? rolesOf(c.args) : null;
        })();
        const useDecls = uses.filter((c) => countDeclarations(c.args) > 0);
        if (useDecls.length) routerLevel.push({ file, router: r });

        for (const m of calls.filter((c) => c.router === r && c.verb !== 'use')) {
            const verb = m.verb.toUpperCase();
            const args = m.args;
            const routePath = /^\s*['"`]([^'"`]*)['"`]/.exec(args)?.[1] ?? '?';
            const label = `${file} ${verb} ${routePath}`;
            const full = expand(args);
            const inlineRoles = rolesOf(full);
            const roles = inlineRoles ?? useRole;
            const authenticated = m.index > useAuthAt || /\brequireAuth\b/.test(full);
            if (!authenticated) { unauthenticated.push(label); continue; }
            if (roles && !roles.some((x) => x === 'vendor' || x === 'agency')) continue; // customer / agent / admin only
            const types: TeamBusinessType[] = roles
                ? (['vendor', 'agency'] as const).filter((t) => roles.includes(t))
                : ['vendor', 'agency'];
            filesInScope.add(file);
            scanned.push({
                file,
                label,
                declarations: countDeclarations(args) + (useDecls.length ? 1 : 0),
                keys: [...args.matchAll(/\brequirePermission\(\s*'([^']+)'/g)].map((k) => k[1]),
                anyOf: anyOfGroups(args, code),
                types,
            });
        }
    }
}

const undeclared = scanned.filter((s) => s.declarations === 0).map((s) => s.label);
const doubled = scanned.filter((s) => s.declarations > 1).map((s) => s.label);
const badKeys: string[] = [];
for (const s of scanned) {
    for (const key of s.keys) {
        for (const t of s.types) {
            if (findPermission(t, key)) continue;
            if (s.types.length > 1 && ONE_SIDED_KEYS[`${s.file} ${key}`] && s.types.some((o) => findPermission(o, key))) continue;
            badKeys.push(`${s.label} → '${key}' is not a ${t} key`);
        }
    }
    // anyOf: every key belongs to SOME type reaching the route, and each such type has one key.
    for (const group of s.anyOf) {
        if (group.length === 0) badKeys.push(`${s.label} → anyOf names no key the scan could read`);
        for (const key of group) {
            if (!s.types.some((t) => findPermission(t, key))) badKeys.push(`${s.label} → anyOf '${key}' is no reaching type's key`);
        }
        for (const t of s.types) {
            if (group.length && !group.some((key) => findPermission(t, key))) badKeys.push(`${s.label} → anyOf names no ${t} key`);
        }
    }
}
if (undeclared.length) console.error(`      undeclared:\n        ${undeclared.join('\n        ')}`);
if (doubled.length) console.error(`      more than one declaration:\n        ${doubled.join('\n        ')}`);
if (badKeys.length) console.error(`      keys outside the catalog:\n        ${badKeys.join('\n        ')}`);

assert(`the scan saw a non-trivial number of routes (${scanned.length}, sanity ≥ 300) in ≥ 40 routers (${filesInScope.size})`, () =>
    scanned.length >= 300 && filesInScope.size >= 40);
assert('⛔ every in-scope route carries a permission declaration', () => undeclared.length === 0);
assert('⛔ …and exactly one (a route-level AND a router-level declaration is ambiguous)', () => doubled.length === 0);
assert('⛔ every key named exists in the catalog of each business type that reaches the route', () => badKeys.length === 0);
assert('every router of the plan list (plus the two the scan found) is in scope', () => {
    const missing = PLAN_ROUTERS.filter((f) => !filesInScope.has(f));
    if (missing.length) console.error(`      not scanned: ${missing.join(', ')}`);
    return missing.length === 0;
});
assert('the unauthenticated routes in scanned files are exactly the reviewed list', () => {
    const got = [...unauthenticated].sort();
    const ok = JSON.stringify(got) === JSON.stringify(EXPECTED_UNAUTHENTICATED);
    if (!ok) console.error(`      got:\n        ${got.join('\n        ')}`);
    return ok;
});
assert('the one-sided-key allowlist names only (file, key) pairs actually declared', () =>
    Object.keys(ONE_SIDED_KEYS).every((entry) => {
        const [file, key] = entry.split(' ');
        return scanned.some((s) => s.file === file && s.keys.includes(key));
    }));

// Bare mounts: a router-level `use` would leak onto every later /vendor/* or /agency/* mount.
const indexSrc = stripComments(read('src/api/index.ts'));
const bare = [...indexSrc.matchAll(/router\.use\(\s*'\/(vendor|agency)'\s*,\s*(\w+)\s*\)/g)].map((m) => m[2]).sort();
assert('⛔ exactly six routers are mounted at bare /vendor or /agency (a new one must be added here)', () =>
    JSON.stringify(bare) === JSON.stringify(Object.keys(BARE_MOUNT_FILES).sort()));
assert('⛔ no router-level requirePermission in a bare-mounted router', () =>
    Object.values(BARE_MOUNT_FILES).every((f) => !routerLevel.some((r) => r.file === f)));

// Spot checks of the decisions the plan names explicitly.
const src = (f: string): string => stripComments(read(f));
// PATCH /profile is store.edit / magazin.edit, with payout + KYC (and the shared channel / the
// agency's prices) as OWNER-ONLY body fields — owner decision 2026-11-27.
assert('payout setup is owner-only: PATCH /profile keeps payout + KYC owner-only fields; onboarding payout steps are ownerOnly', () => {
    const v = src('src/modules/vendor/routes.ts');
    const a = src('src/modules/delivery/agency.routes.ts');
    return /const PROFILE_OWNER_ONLY = \{ ownerOnlyFields: \['payout_details', 'kyc_details', 'notificationPreferences'\] \};/.test(v)
        && /router\.patch\('\/profile', BOTH, requirePermission\('store\.edit', PROFILE_OWNER_ONLY\)/.test(v)
        && /router\.put\('\/onboarding\/basic-setup', SELLER, requirePermission\.ownerOnly\(\)/.test(v)
        && /const PROFILE_OWNER_ONLY = \{ ownerOnlyFields: \['payout_details', 'kyc_details', 'policies'\] \};/.test(a)
        && /router\.patch\('\/profile', requirePermission\('magazin\.edit', PROFILE_OWNER_ONLY\)/.test(a)
        && /router\.put\('\/onboarding\/payout', requirePermission\.ownerOnly\(\)/.test(a);
});

assert('ownerOnlyFields: staff touching an owner-only field are refused as owner; other fields judged by the key', () => {
    const guard = requirePermission('store.edit', { ownerOnlyFields: ['payout_details'] });
    const editor = { role: 'vendor', team: staff(['store.edit']) };
    const payout = run(guard, editor, { payout_details: [{ kind: 'mobile_money' }] });
    const page = run(guard, editor, { operating_hours: [] });
    const undef = run(guard, editor, { payout_details: undefined, displayName: 'x' });
    const owner = run(guard, vendorOwner, { payout_details: [] });
    const noKey = run(guard, { role: 'vendor', team: staff([]) }, { displayName: 'x' });
    const refusal = (r: Run): { status?: number; required?: string } => {
        const e = r.error as { statusCode?: number; details?: { required?: string } } | undefined;
        return { status: e?.statusCode, required: e?.details?.required };
    };
    return refusal(payout).status === 403 && refusal(payout).required === 'owner'
        && passedClean(page) && passedClean(undef) && passedClean(owner)
        && refusal(noKey).status === 403 && refusal(noKey).required === 'store.edit';
});

assert('refunds are orders.refund; customer tags and renames are customers.manage (owner decisions 2026-11-27)', () => {
    const v = src('src/modules/vendor/routes.ts');
    return /router\.post\('\/orders\/:id\/refund', SELLER, requirePermission\('orders\.refund'\)/.test(v)
        && (v.match(/requirePermission\('customers\.manage'\)/g) ?? []).length === 5;
});
assert('a payout REQUEST is payouts.request; earnings reads are money.read (vendor and agency)', () =>
    ['src/modules/earnings/routes/vendor-earnings.routes.ts', 'src/modules/earnings/routes/agency-earnings.routes.ts'].every((f) => {
        const c = src(f);
        return /router\.post\('\/earnings\/payout',[^)]*requirePermission\('payouts\.request'\)/.test(c)
            && /router\.get\('\/earnings',[^)]*requirePermission\('money\.read'\)/.test(c);
    }));
assert('notification PREFERENCES: the GET is personal, the PATCH owner-only; the inbox is personal', () =>
    [src('src/modules/vendor/routes.ts'), src('src/modules/delivery/agency.routes.ts')].every((c) =>
        /router\.get\('\/notification-preferences',[^)]*requirePermission\.personal\(\)/.test(c)
        && /router\.patch\('\/notification-preferences',[^)]*requirePermission\.ownerOnly\(\)/.test(c)
        && /router\.get\('\/notifications',[^)]*requirePermission\.personal\(\)/.test(c)
        && /router\.post\('\/devices',[^)]*requirePermission\.personal\(\)/.test(c)));
assert('the business page READ is open to every member, its edits are not (owner decision 2026-12-23)', () => {
    const m = src('src/modules/magazin/routes.ts');
    const s = src('src/modules/store/routes.ts');
    return /router\.get\('\/', requirePermission\.personal\(\), MagazinProfileController\.getMagazin\)/.test(m)
        && /router\.patch\('\/', requirePermission\('magazin\.edit'\)/.test(m)
        && /router\.get\('\/', requirePermission\.personal\(\), StoreProfileController\.getStore\)/.test(s)
        && /router\.patch\('\/', requirePermission\('store\.edit'\)/.test(s)
        && /router\.patch\('\/status', requirePermission\('store\.edit'\)/.test(s);
});
assert('role closure confirm / decline are owner-only; account password and contact are personal', () => {
    const c = src('src/modules/users/user.routes.ts');
    return /'\/closure-request\/confirm', requirePermission\.ownerOnly\(\)/.test(c)
        && /'\/closure-request\/decline', requirePermission\.ownerOnly\(\)/.test(c)
        && /'\/password', requirePermission\.personal\(\)/.test(c)
        && /'\/phone\/verify\/request', requirePermission\.personal\(\)/.test(c);
});
assert('KYC: every route of buildKycRouter is owner-only', () => {
    const c = src('src/modules/identity-verification/routes/kyc.routes.ts');
    return (c.match(/requirePermission\.ownerOnly\(\)/g) ?? []).length === 6 && !/requirePermission\(/.test(c);
});
assert('Google Calendar: connect / connect-url / disconnect / test owner-only, status bookings.read', () => {
    const c = src('src/modules/integrations/calendar/google/google.routes.ts');
    return (c.match(/requirePermission\.ownerOnly\(\)/g) ?? []).length === 4
        && /'\/status',\s*requireAuth,\s*CALENDAR_SELLER_ONLY,\s*requirePermission\('bookings\.read'\)/.test(c);
});
assert('WP-7\'s GET /agency/regions is shipments.read', () =>
    /router\.get\('\/regions', requirePermission\('shipments\.read'\), ShipmentController\.listRegionsForAgency\)/
        .test(src('src/modules/delivery/agency.routes.ts')));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ 3 ⛔ GET /api/tracking/visible-agents never 403s a team member');

const trackingRoutes = src('src/modules/tracking-integration/routes/tracking.routes.ts');
const trackingController = src('src/modules/tracking-integration/controllers/tracking.controller.ts');
assert('the route declares tracking.view with onRefused = TrackingController.noVisibleAgents', () =>
    /'\/visible-agents',\s*requirePermission\('tracking\.view',\s*\{\s*onRefused:\s*TrackingController\.noVisibleAgents\s*\}\),\s*TrackingController\.getVisibleAgents/
        .test(trackingRoutes));
assert('noVisibleAgents answers 200 with exactly { success: true, data: { all: false, agents: [] } }', () => {
    const body = /static noVisibleAgents[\s\S]*?\};/.exec(trackingController)?.[0] ?? '';
    return /res\.json\(\{\s*success:\s*true,\s*data:\s*\{\s*all:\s*false,\s*agents:\s*\[\]\s*\}\s*\}\)/.test(body)
        && !/res\.status\(/.test(body);
});
assert('…the same envelope getVisibleAgents uses ({ success: true, data: result })', () =>
    /static getVisibleAgents[\s\S]*?res\.json\(\{\s*success:\s*true,\s*data:\s*result\s*\}\)/.test(trackingController));
assert('driven: a refused agency team member reaches the empty-set handler, never next(error)', () => {
    let body: unknown = null;
    const guard = requirePermission('tracking.view', {
        onRefused: (_req, res) => { res.json({ success: true, data: { all: false, agents: [] } }); },
    });
    const res = { locals: {} as Record<string, unknown>, json: (b: unknown) => { body = b; return res; } };
    let nextCalled = false;
    guard({ auth: agencyStaff } as never, res as never, () => { nextCalled = true; });
    return !nextCalled && JSON.stringify(body) === JSON.stringify({ success: true, data: { all: false, agents: [] } });
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n§ O-25 the file library is for product, listing and store editors');
{
    const files = stripComments(readFileSync(path.join(SRC, 'api/routes/file-upload.routes.ts'), 'utf8'));
    const routeOf = (verb: string, p: string): string => {
        const at = files.indexOf(`router.${verb}('${p}',`);
        return at === -1 ? '' : files.slice(at, files.indexOf(';', at));
    };
    assert('list, read, rename and delete need one of the editor keys (anyOf FILE_LIBRARY_KEYS)', () =>
        [['get', '/'], ['get', '/:id'], ['patch', '/:id'], ['delete', '/:id']].every(([v, p]) =>
            /requirePermission\.anyOf\(FILE_LIBRARY_KEYS\)/.test(routeOf(v, p)))
        && /const FILE_LIBRARY_KEYS = \['catalog\.manage', 'store\.edit', 'listings\.manage', 'magazin\.edit'\]/.test(files));
    assert('upload, video upload and the storage summary stay personal (a ticket photo needs no editor key)', () =>
        [['post', '/upload'], ['post', '/upload/video'], ['get', '/storage']].every(([v, p]) =>
            /requirePermission\.personal\(\)/.test(routeOf(v, p))));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

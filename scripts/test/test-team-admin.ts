/**
 * test:team-admin — the administrator's team verbs (TEAM-ACCOUNTS-PLAN § WP-12). DB-free.
 *
 *   § 1  the admin reinstate rule — an administrator lifts ONLY an administrator's suspension;
 *        the owner's rule is unchanged and still refuses an administrator's
 *   § 2  the reason codes each actor writes (suspend / remove / viewer.revoked), and that every
 *        one of them is a value the model enums accept
 *   § 3  the admin actor stamp — `actorFromRequest` on the internal door → `source: 'admin'` + the
 *        name snapshot; the `*_by` stamp and the history-row actor built from it
 *   § 4  the body — `{ reason }` required, trimmed, bounded, strict
 *   § 5  ⛔ source scans — the three routes sit behind `requireAdminCaller` at the internal mount,
 *        declare nothing else, are one line each; the admin service REUSES the owner's methods
 *        (no second write); the owner's methods branch on the actor only where WP-12 says
 *
 * ⚠ Imports only pure files, the models (for their enums) and the validators. The services are
 * SCANNED, never imported: they reach the billing and closure graphs.
 *
 * Run: npm run test:team-admin
 */
import { readFileSync } from 'fs';
import path from 'path';

import {
    ADMIN_TEAM_REASON_MAX,
    ADMIN_TEAM_REASON_MIN,
    adminActorRef,
    adminReinstateVerdict,
    removalReasonOf,
    revocationReasonOf,
    suspensionReasonOf,
} from '../../src/modules/team/domain/team-admin';
import { ownerReinstateVerdict } from '../../src/modules/team/domain/team-invitation';
import { TEAM_END_REASONS, TEAM_SUSPENSION_REASONS } from '../../src/modules/team/models/team-member.model';
import { TEAM_EVENT_ACTOR_SOURCES } from '../../src/modules/team/models/team-member-event.model';
import { ACTOR_SOURCES, actorFromRequest, actorStamp } from '../../src/core/types/actor-source.types';
import { AdminTeamReasonSchema } from '../../src/modules/team/validators/admin-team.validators';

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
const code = (rel: string): string => stripComments(read(rel));

/** The body of `async <name>(` up to the next method at the same indent. */
function methodBody(source: string, name: string): string {
    const start = source.indexOf(`  async ${name}(`);
    if (start < 0) return '';
    const next = source.indexOf('\n  async ', start + 1);
    const priv = source.indexOf('\n  private ', start + 1);
    const ends = [next, priv].filter((i) => i > start);
    return source.slice(start, ends.length ? Math.min(...ends) : undefined);
}

// ── § 1 ─────────────────────────────────────────────────────────────────────
console.log('\n▶ 1. The admin reinstate rule');

assert('an administrator lifts an administrator\'s suspension', () =>
    adminReinstateVerdict({ status: 'suspended', suspended_reason: 'admin' }).ok === true);
assert('⛔ …but never the OWNER\'s (409 carries status + suspendedReason "owner")', () => {
    const v = adminReinstateVerdict({ status: 'suspended', suspended_reason: 'owner' });
    return !v.ok && v.status === 'suspended' && v.suspendedReason === 'owner';
});
assert('⛔ …and never a PLAN-QUOTA one (that returns with the plan, WP-3)', () => {
    const v = adminReinstateVerdict({ status: 'suspended', suspended_reason: 'plan_quota' });
    return !v.ok && v.suspendedReason === 'plan_quota';
});
assert('an active / removed / invited member is not reinstatable (status carried, no reason)', () =>
    (['active', 'removed', 'invited'] as const).every((status) => {
        const v = adminReinstateVerdict({ status, suspended_reason: null });
        return !v.ok && v.status === status && v.suspendedReason === null;
    }));
assert('a suspended row with no reason (legacy / corrupt) is refused, not guessed', () =>
    adminReinstateVerdict({ status: 'suspended' }).ok === false);
assert('the OWNER\'s rule is unchanged: owner yes, admin no, plan_quota no', () =>
    ownerReinstateVerdict({ status: 'suspended', suspended_reason: 'owner' }).ok
    && !ownerReinstateVerdict({ status: 'suspended', suspended_reason: 'admin' }).ok
    && !ownerReinstateVerdict({ status: 'suspended', suspended_reason: 'plan_quota' }).ok);
assert('the two rules are disjoint — no suspension is liftable by both', () =>
    (TEAM_SUSPENSION_REASONS as readonly string[]).every((reason) =>
        !(adminReinstateVerdict({ status: 'suspended', suspended_reason: reason }).ok
            && ownerReinstateVerdict({ status: 'suspended', suspended_reason: reason }).ok)));

// ── § 2 ─────────────────────────────────────────────────────────────────────
console.log('\n▶ 2. The reason codes each actor writes');

assert('suspend: owner → "owner", admin → "admin"', () =>
    suspensionReasonOf('owner') === 'owner' && suspensionReasonOf('admin') === 'admin');
assert('remove: owner → "removed_by_owner", admin → "admin_removed"', () =>
    removalReasonOf('owner') === 'removed_by_owner' && removalReasonOf('admin') === 'admin_removed');
assert('viewer.revoked: owner keeps its WP-4 reasons ("owner" / "removed"), admin is "admin" on both', () =>
    revocationReasonOf('owner', 'suspend') === 'owner' && revocationReasonOf('owner', 'remove') === 'removed'
    && revocationReasonOf('admin', 'suspend') === 'admin' && revocationReasonOf('admin', 'remove') === 'admin');
assert('every reason written is in the team_members enums (suspended_reason, ended_reason)', () =>
    (TEAM_SUSPENSION_REASONS as readonly string[]).includes(suspensionReasonOf('admin'))
    && (TEAM_END_REASONS as readonly string[]).includes(removalReasonOf('admin'))
    && (TEAM_END_REASONS as readonly string[]).includes(removalReasonOf('owner')));
assert('the emitter\'s reason union accepts "admin" (source)', () =>
    /reason:\s*'plan_quota'\s*\|\s*'owner'\s*\|\s*'admin'/.test(read('src/modules/team/events/viewer-revoked.emitter.ts')));

// ── § 3 ─────────────────────────────────────────────────────────────────────
console.log('\n▶ 3. The admin actor stamp');

const ADMIN_ID = '65f0aa00aa00aa00aa00aa01';
// What `requireAdminCaller` fabricates from X-Actor-Id / X-Actor-Name.
const adminReq = { auth: { user: { id: ADMIN_ID }, role: 'admin', role_entity: { name: 'Ada Admin' } } };
const fromReq = actorFromRequest(adminReq);
assert('actorFromRequest on the internal door → source "admin", the X-Actor-Name snapshot', () =>
    fromReq.userId === ADMIN_ID && fromReq.source === 'admin' && fromReq.name === 'Ada Admin');
const ref = adminActorRef({ userId: fromReq.userId, name: fromReq.name ?? null });
assert('adminActorRef → { userId, source: "admin", name }', () =>
    ref.userId === ADMIN_ID && ref.source === 'admin' && ref.name === 'Ada Admin');
assert('the suspended_by stamp carries source "admin" and the name, from one call', () => {
    const stamp = actorStamp('suspended_by', ref);
    return stamp.suspended_by_user_id === ADMIN_ID && stamp.suspended_by_source === 'admin' && stamp.suspended_by_name === 'Ada Admin';
});
assert('the ended_by stamp likewise', () => {
    const stamp = actorStamp('ended_by', ref);
    return stamp.ended_by_source === 'admin' && stamp.ended_by_name === 'Ada Admin';
});
assert('"admin" is a legal stamp source AND a legal event actor_source', () =>
    (ACTOR_SOURCES as readonly string[]).includes('admin') && (TEAM_EVENT_ACTOR_SOURCES as readonly string[]).includes('admin'));
assert('a missing name stays null (no "Administrator" placeholder invented here)', () =>
    adminActorRef({ userId: ADMIN_ID, name: null }).name === null);

// ── § 4 ─────────────────────────────────────────────────────────────────────
console.log('\n▶ 4. The body');

assert('{ reason } parses and is trimmed', () => {
    const r = AdminTeamReasonSchema.safeParse({ reason: '  Fraud report #12  ' });
    return r.success && r.data.reason === 'Fraud report #12';
});
assert('⛔ reason is required', () => !AdminTeamReasonSchema.safeParse({}).success);
assert(`⛔ fewer than ${ADMIN_TEAM_REASON_MIN} characters after trimming is refused`, () =>
    !AdminTeamReasonSchema.safeParse({ reason: '  ab  ' }).success);
assert(`⛔ more than ${ADMIN_TEAM_REASON_MAX} characters is refused, exactly ${ADMIN_TEAM_REASON_MAX} is accepted`, () =>
    !AdminTeamReasonSchema.safeParse({ reason: 'x'.repeat(ADMIN_TEAM_REASON_MAX + 1) }).success
    && AdminTeamReasonSchema.safeParse({ reason: 'x'.repeat(ADMIN_TEAM_REASON_MAX) }).success);
assert('⛔ strict: an extra field (an actor, a business) is refused', () =>
    !AdminTeamReasonSchema.safeParse({ reason: 'Valid reason', actorId: ADMIN_ID }).success
    && !AdminTeamReasonSchema.safeParse({ reason: 'Valid reason', businessId: ADMIN_ID }).success);
assert('⛔ a non-string reason is refused', () => !AdminTeamReasonSchema.safeParse({ reason: 42 }).success);

// ── § 5 ─────────────────────────────────────────────────────────────────────
console.log('\n▶ 5. Source scans');

const mount = code('src/api/routes/internal-admin.routes.ts');
assert('internal-admin mounts /team-members behind requireAdminCaller, like its siblings', () =>
    mount.includes("router.use('/team-members', buildAdminTeamRouter([requireAdminCaller]));")
    && mount.includes("from '../../modules/team/routes/admin-team.routes'"));
assert('…and nowhere else: no public /api/admin twin (one buildAdminTeamRouter call in src/api)', () =>
    (mount.match(/buildAdminTeamRouter\(/g) ?? []).length === 1
    && !code('src/api/index.ts').includes('buildAdminTeamRouter'));

const routes = code('src/modules/team/routes/admin-team.routes.ts');
const posts = routes.split('\n').filter((line) => /\brouter\.(get|post|put|patch|delete)\(/.test(line));
assert('exactly three routes, POST :id/suspend · :id/reinstate · :id/remove', () =>
    posts.length === 3
    && posts.some((l) => l.includes("router.post('/:id/suspend', TeamAdminController.suspend);"))
    && posts.some((l) => l.includes("router.post('/:id/reinstate', TeamAdminController.reinstate);"))
    && posts.some((l) => l.includes("router.post('/:id/remove', TeamAdminController.remove);")));
assert('⚠ each router.<verb>( declaration is complete on ONE line', () =>
    posts.every((line) => /\);\s*$/.test(line)));
assert('the guards are applied BEFORE the routes (router.use(...guards) then attachRoutes)', () => {
    const fn = routes.slice(routes.indexOf('export function buildAdminTeamRouter'));
    return /router\.use\(\.\.\.guards\);\s*return attachRoutes\(router\);/.test(fn);
});
assert('no session guard and no team declaration on this door (requireAuth / requirePermission absent)', () =>
    !/\brequireAuth\b/.test(routes) && !/\brequirePermission\b/.test(routes));
assert('…so test:team-routes, which scans only files naming requireAuth, correctly leaves it out', () =>
    !/\brequireAuth\b/.test(routes));

const controller = code('src/modules/team/controllers/team-admin.controller.ts');
assert('the controller takes the actor from actorFromRequest and the reason from the strict schema — never the body', () =>
    controller.includes('actorFromRequest(req)')
    && (controller.match(/AdminTeamReasonSchema\.parse\(req\.body\)/g) ?? []).length === 3
    && !/req\.body\.(actor|admin|business)/.test(controller));

const adminService = code('src/modules/team/services/team-admin.service.ts');
assert('the admin service REUSES the owner methods, passing the administrator', () =>
    adminService.includes('teamManagementService.suspend(ctx, memberId, reason, admin)')
    && adminService.includes('teamManagementService.reinstate(ctx, memberId, admin, reason)')
    && adminService.includes('teamManagementService.remove(ctx, memberId, reason, admin)'));
assert('⛔ …and writes nothing itself (no update, no create, no event, no emitter)', () =>
    !/findOneAndUpdate|updateOne|updateMany|\.create\(|\.save\(|teamMemberEventRepository|emitViewerRevoked|publishSeatFreed/.test(adminService));
assert('an unknown member id → 404 TEAM_MEMBER_NOT_FOUND', () =>
    /if \(!row\) throw createAppError\(ERROR_CODES\.TEAM_MEMBER_NOT_FOUND, 404\)/.test(adminService));

const svc = code('src/modules/team/services/team-management.service.ts');
const suspend = methodBody(svc, 'suspend');
const reinstate = methodBody(svc, 'reinstate');
const remove = methodBody(svc, 'remove');
assert('suspend: the reason comes from suspensionReasonOf(actor), the actor from adminActorRef when given', () =>
    suspend.includes("suspensionReasonOf(by)") && suspend.includes('suspended_reason: suspendedReason')
    && suspend.includes('admin ? adminActorRef(admin) : await this.actor(ctx)'));
assert('suspend: still one transaction, CAS on active, event + viewer.revoked inside it', () =>
    suspend.includes('runInTransactionWithRetry') && suspend.includes("status: 'active' }")
    && suspend.includes("this.record(ctx, next._id, 'suspended'") && suspend.includes('emitViewerRevoked('));
assert('reinstate: the admin verdict for an admin, the owner verdict otherwise', () =>
    reinstate.includes('admin ? adminReinstateVerdict(row) : ownerReinstateVerdict(row)'));
assert('reinstate: the CAS filter names the reason being lifted (admin OR owner — never both, never quota)', () =>
    reinstate.includes("suspensionReasonOf(admin ? 'admin' : 'owner')")
    && reinstate.includes("status: 'suspended', suspended_reason: liftedReason"));
assert('reinstate: the seat rule applies to an administrator too (TEAM_SEAT_LIMIT_REACHED)', () =>
    reinstate.includes('canReinstateWithin(') && reinstate.includes('TEAM_SEAT_LIMIT_REACHED'));
assert('remove: ended_reason from removalReasonOf, viewer.revoked + quota.capacity_freed as for the owner', () =>
    remove.includes('removalReasonOf(by)') && remove.includes('ended_reason: endedReason')
    && remove.includes('emitViewerRevoked(') && remove.includes('publishSeatFreed('));
assert('the history-row actor admits source "admin"', () =>
    /actor: \{ userId: string; source: 'platform' \| 'admin'; name: string \| null \}/.test(svc));
assert('the owner controller still calls the three verbs WITHOUT an administrator', () => {
    const owner = code('src/modules/team/controllers/team-owner.controller.ts');
    return owner.includes('teamManagementService.suspend(ownerContext(req), idOf(req), reason ?? null)')
        && owner.includes('teamManagementService.reinstate(ownerContext(req), idOf(req))')
        && owner.includes('teamManagementService.remove(ownerContext(req), idOf(req), reason ?? null)');
});
assert('the contract is documented (internal-service-api.md names the three paths)', () => {
    const doc = read('api-doc/admin/internal-service-api.md');
    return ['/team-members/:id/suspend', '/team-members/:id/reinstate', '/team-members/:id/remove'].every((p) => doc.includes(p));
});

console.log(`\n${failed === 0 ? '✅' : '❌'} ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);

/**
 * Test: plan-quota enforcement — what survives a downgrade, and what comes back on upgrade.
 *
 * Follows the scripts/test convention (plain ts-node, hand-rolled asserts, no framework).
 * DB-free.
 *
 * ── What is worth pinning, and why it splits in two ─────────────────────────
 *
 * The JUDGEMENT is pure. `planCountCutoff` and `planSizeCutoff` decide which products and
 * which files fit inside a plan, and they take plain arrays — no Mongo, no clock. So the
 * whole decision table is exercised directly here, including the cases nobody would think
 * to create by hand in a database: a plan of exactly 0, an item bigger than the entire
 * allowance, and pinned items outnumbering the limit.
 *
 * The WIRING is structural, and several of its invariants are invisible to any behavioural
 * test, so they are SOURCE SCANS — the same tool `test:system` uses for the worker lock and
 * `test:storefront-checkout` uses for the stock lifecycle. Three of them matter most:
 *
 *   - `plan_quota_exceeded` must not appear in any of the four pre-existing reason sets.
 *     If it did, an unrelated restore sweep would republish products the vendor has not
 *     bought room for — and nothing would fail, because the product would simply be live.
 *   - The quota must NOT be an activation blocker. `collectActivationBlockers` is called by
 *     `revalidateActiveStatus`, which SILENTLY DEMOTES a live product to draft rather than
 *     refusing, so a quota blocker there would quietly unpublish a product every time an
 *     over-cap vendor edited anything. The symptom would be indistinguishable from a bug in
 *     the editor.
 *   - `countActiveByVendor` must exclude quota-suspended products. This is the one that
 *     makes the feature converge at all: a `suspended` product is otherwise counted, so if
 *     quota-suspended ones counted too the sweep would suspend the whole catalog and still
 *     report the vendor over cap.
 *
 * Run: npm run test:plan-quota
 */
import fs from 'fs';
import path from 'path';
import {
    QuotaCandidate,
    planCountCutoff,
    planSizeCutoff,
} from '../../src/modules/plan-quota/domain/quota-cutoff';
import { PRODUCT_SUSPENSION_REASONS, PLAN_QUOTA_REASONS } from '../../src/modules/catalog/models/product.model';
import { TeamSeatRow, planTeamSeats } from '../../src/modules/plan-quota/domain/team-seat-quota';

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

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8');

/** The same file with comments removed — every scan below must read CODE, not prose. */
const stripComments = (s: string): string =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const readCode = (rel: string): string => stripComments(read(rel));

const item = (id: string, over: Partial<QuotaCandidate> = {}): QuotaCandidate =>
    ({ id, blocked: false, ...over });
const ids = (xs: string[]) => xs.join(',');

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n▶ 1. The owner's worked example, exactly as specified");

// Products A, B, C created in that order; a plan allowing 2.
const exampleProducts = planCountCutoff([item('A'), item('B'), item('C')], 2);

assert('a plan of 2 keeps the two OLDEST products and suspends the newest', () =>
    ids(exampleProducts.allowed) === 'A,B' && ids(exampleProducts.denied) === 'C');
assert('…and it is the newest that is asked to be suspended', () =>
    ids(exampleProducts.toBlock) === 'C' && exampleProducts.toRelease.length === 0);

// Images 1,2,3 on A; 4,5 on B; 6,7,8 on C. Sizes chosen so 1-4 exactly fill a 40-byte plan.
const images: QuotaCandidate[] = [
    item('1', { size: 10 }), item('2', { size: 10 }), item('3', { size: 10 }),
    item('4', { size: 10 }), item('5', { size: 10 }),
    item('6', { size: 10 }), item('7', { size: 10 }), item('8', { size: 10 }),
];
const exampleFiles = planSizeCutoff(images, 40);

assert('images 1-4 fill the allowance and stay', () =>
    ids(exampleFiles.allowed) === '1,2,3,4');
assert('images 5, 6, 7 and 8 are blocked — including 5, which belongs to a LIVE product', () =>
    ids(exampleFiles.denied) === '5,6,7,8');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 2. The count rule');

assert('null means unlimited — nothing is denied', () => {
    const r = planCountCutoff([item('a'), item('b'), item('c')], null);
    return r.denied.length === 0 && r.allowed.length === 3;
});
assert('…and unlimited RELEASES everything currently held, which is the upgrade path', () => {
    const r = planCountCutoff([item('a', { blocked: true }), item('b', { blocked: true })], null);
    return ids(r.toRelease) === 'a,b' && r.toBlock.length === 0;
});
assert('a limit of 0 denies everything — 0 is a real limit, only null is unlimited', () => {
    const r = planCountCutoff([item('a'), item('b')], 0);
    return r.allowed.length === 0 && ids(r.denied) === 'a,b';
});
assert('an upgrade releases OLDEST-FIRST and stops at the new limit', () => {
    // Was on a plan of 1; upgrading to 3 must return b and c but not d.
    const r = planCountCutoff([
        item('a'),
        item('b', { blocked: true }),
        item('c', { blocked: true }),
        item('d', { blocked: true }),
    ], 3);
    return ids(r.toRelease) === 'b,c' && ids(r.denied) === 'd' && r.toBlock.length === 0;
});
assert('a plan that already fits asks for no change at all', () => {
    const r = planCountCutoff([item('a'), item('b')], 5);
    return r.toBlock.length === 0 && r.toRelease.length === 0;
});
assert('re-running against the resulting state is a no-op — the pass is idempotent', () => {
    const after: QuotaCandidate[] = [item('A'), item('B'), item('C', { blocked: true })];
    const r = planCountCutoff(after, 2);
    return r.toBlock.length === 0 && r.toRelease.length === 0 && ids(r.allowed) === 'A,B';
});

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n▶ 3. Pinned products — suspended for somebody else's reason");

assert('a pinned item keeps its slot and pushes a suspendable one out instead', () => {
    // B is suspended by an administrator. The plan allows 2. B keeps its slot, so the
    // NEWEST suspendable product (C) goes rather than B.
    const r = planCountCutoff([item('A'), item('B', { pinned: true }), item('C')], 2);
    return ids(r.allowed) === 'A,B' && ids(r.toBlock) === 'C';
});
assert('a pinned item is never asked to be blocked, even when it is the newest', () => {
    const r = planCountCutoff([item('A'), item('B'), item('C', { pinned: true })], 2);
    return !r.toBlock.includes('C') && r.allowed.includes('C');
});
assert('…and pinned budget is RESERVED, so the survivor count still equals the limit', () => {
    // Taking pinned slots in sequence would let A and B each claim one and C take a third.
    const r = planCountCutoff([item('A'), item('B'), item('C', { pinned: true })], 2);
    return r.allowed.length === 2;
});
assert('pinned items outnumbering the limit deny everything else, and stay idempotent', () => {
    const first = planCountCutoff([item('A', { pinned: true }), item('B', { pinned: true }), item('C')], 1);
    const after = [item('A', { pinned: true }), item('B', { pinned: true }), item('C', { blocked: true })];
    const second = planCountCutoff(after, 1);
    return ids(first.toBlock) === 'C' && second.toBlock.length === 0 && second.toRelease.length === 0;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 4. The size rule — a PREFIX, not a knapsack');

assert('the first item that does not fit ends the run', () => {
    const r = planSizeCutoff([item('a', { size: 30 }), item('b', { size: 30 })], 50);
    return ids(r.allowed) === 'a' && ids(r.denied) === 'b';
});
assert('…and everything AFTER it is denied even when it would have fitted', () => {
    // The 1-byte 'c' fits in the 20 bytes left, and is denied anyway. Admitting it would
    // make the visible set depend on file SIZES rather than on age, and would let an
    // unrelated deletion silently reshuffle which images a customer sees.
    const r = planSizeCutoff([
        item('a', { size: 30 }),
        item('b', { size: 30 }),
        item('c', { size: 1 }),
    ], 50);
    return ids(r.allowed) === 'a' && ids(r.denied) === 'b,c';
});
assert('an item larger than the whole allowance denies itself and its successors', () => {
    const r = planSizeCutoff([item('a', { size: 999 }), item('b', { size: 1 })], 50);
    return r.allowed.length === 0 && ids(r.denied) === 'a,b';
});
assert('a limit of exactly the total keeps everything (the boundary is inclusive)', () => {
    const r = planSizeCutoff([item('a', { size: 25 }), item('b', { size: 25 })], 50);
    return r.denied.length === 0;
});
assert('freeing room releases oldest-first, up to the cap', () => {
    const r = planSizeCutoff([
        item('a', { size: 10 }),
        item('b', { size: 10, blocked: true }),
        item('c', { size: 10, blocked: true }),
    ], 20);
    return ids(r.toRelease) === 'b' && ids(r.denied) === 'c';
});
assert('a zero-byte file never ends the run on its own', () => {
    const r = planSizeCutoff([item('a', { size: 0 }), item('b', { size: 0 })], 0);
    return r.denied.length === 0;
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 5. Ordering is stable, because the CALLER supplies it');

assert('the cut-off follows input order, so a stable sort is what makes runs repeatable', () => {
    // Same items, reversed: the survivors change. That is the whole reason the repository
    // sorts by `createdAt` ASC with an `_id` tie-break — a bulk upload lands several rows in
    // one millisecond, and an unstable sort would flip which of them is blocked each night.
    const forward = planCountCutoff([item('x'), item('y')], 1);
    const reverse = planCountCutoff([item('y'), item('x')], 1);
    return ids(forward.allowed) === 'x' && ids(reverse.allowed) === 'y';
});

assert('the repository sorts by createdAt AND _id on both axes', () => {
    const products = readCode('modules/catalog/repositories/mongo/product.repository.mongo.ts');
    const files = readCode('modules/catalog/repositories/mongo/file.repository.mongo.ts');
    const tie = /sort\(\{\s*createdAt:\s*1,\s*_id:\s*1\s*\}\)/;
    return tie.test(products) && tie.test(files);
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 6. The fifth reason set is DISJOINT from the other four');

assert('plan_quota_exceeded is a declared suspension reason', () =>
    (PRODUCT_SUSPENSION_REASONS as readonly string[]).includes('plan_quota_exceeded')
    && PLAN_QUOTA_REASONS.length === 1
    && PLAN_QUOTA_REASONS[0] === 'plan_quota_exceeded');

assert('it is NOT in DELIVERY_AGENCY_REASONS — an agency fix cannot buy plan room', () => {
    const src = readCode('modules/catalog/domain/services/ProductDeliveryAgencySuspensionService.ts');
    const at = src.indexOf('DELIVERY_AGENCY_REASONS');
    return at !== -1 && !src.slice(at, at + 400).includes('plan_quota_exceeded');
});

assert('no restore path outside plan-quota clears it', () => {
    // Each of these services restores products scoped to ITS OWN reason. If any of them
    // learned this one, an upgrade the vendor never bought would republish their catalog.
    const offenders = [
        'modules/catalog/domain/services/ProductDeliveryAgencySuspensionService.ts',
        'modules/catalog/domain/services/ProductPlatformSuspensionService.ts',
        'modules/inventory/domain/services/agency-storage-suspension.service.ts',
        'modules/vendors/admin-vendor.service.ts',
    ].filter((rel) => readCode(rel).includes('plan_quota_exceeded'));
    if (offenders.length) console.error(`     offenders: ${offenders.join(', ')}`);
    return offenders.length === 0;
});

assert('the quota restore pins suspension.reason on the way back out', () => {
    const repo = readCode('modules/catalog/repositories/mongo/product.repository.mongo.ts');
    const restore = repo.slice(repo.indexOf('async restoreProductFromQuota'));
    return restore.includes("'suspension.reason': 'plan_quota_exceeded'");
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 7. The invariants nothing behavioural can see');

assert('countActiveByVendor EXCLUDES quota-suspended products — this is what converges', () => {
    const repo = readCode('modules/catalog/repositories/mongo/product.repository.mongo.ts');
    const at = repo.indexOf('private quotaSlotFilter');
    const filter = repo.slice(at, at + 400);
    return at !== -1 && filter.includes("'suspension.reason'") && filter.includes('plan_quota_exceeded');
});

assert('the quota is NOT an activation blocker (revalidateActiveStatus would silently demote)', () => {
    const gate = readCode('modules/catalog/domain/services/ProductStatusValidationService.ts');
    return !gate.includes('plan_quota') && !gate.includes('assertCanAddProduct');
});

assert('the bulk path uses the BATCH assertion, not the per-item threshold test', () => {
    const bulk = readCode('modules/catalog/domain/services/ProductBulkOperationsService.ts');
    return bulk.includes('assertCanAddProducts(');
});

assert('duplicate and un-archive both ask the plan first', () => {
    const ctrl = readCode('modules/catalog/controllers/vendor-product.controller.ts');
    const dup = ctrl.slice(ctrl.indexOf('static duplicateProduct'), ctrl.indexOf('static archiveProduct'));
    const status = ctrl.slice(ctrl.indexOf('static changeStatus'), ctrl.indexOf('static setDefaultVariant'));
    return dup.includes('assertCanAddProduct(')
        && status.includes('assertCanAddProduct(')
        && status.includes("product.status === 'archived'");
});

assert('enforcement never lazily CREATES a plan — a sweep must not mint credit grants', () => {
    const svc = readCode('modules/plan-quota/domain/services/plan-quota-enforcement.service.ts');
    return svc.includes('findActivePlanWithoutCreating') && !svc.includes('.getActivePlan(');
});

assert('the worker sweeps drifted owners AND owners still holding something back', () => {
    const worker = readCode('modules/plan-quota/workers/plan-quota-reconcile.worker.ts');
    return worker.includes('ownersHoldingQuotaState') && worker.includes('hasDrifted');
});

assert('the state row stamps the LIMIT VALUES, not just the plan id', () => {
    // An administrator editing a live plan changes no plan_id anywhere and emits no event,
    // so comparing ids alone would miss the one case that re-tiers a whole cohort at once.
    const worker = readCode('modules/plan-quota/workers/plan-quota-reconcile.worker.ts');
    return worker.includes('enforced_max_products') && worker.includes('enforced_max_storage_bytes');
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 8. Blocking is not deletion');

assert('setQuotaBlocked touches neither deletedAt nor orphanedAt', () => {
    const repo = readCode('modules/catalog/repositories/mongo/file.repository.mongo.ts');
    const fn = repo.slice(repo.indexOf('async setQuotaBlocked'), repo.indexOf('async update('));
    return !fn.includes('deletedAt: new Date()') && !fn.includes('orphanedAt');
});

assert('the metered list is every LIVE file — a blocked one still counts', () => {
    // Blocking changes no size and removes no row, which is what lets an upgrade restore
    // the identical set rather than an approximation of it.
    const repo = readCode('modules/catalog/repositories/mongo/file.repository.mongo.ts');
    const list = repo.slice(repo.indexOf('async listOwnedOldestFirst'), repo.indexOf('async setQuotaBlocked'));
    return list.includes('deletedAt: null') && !list.includes('quotaBlockedAt: null }');
});

assert('digital-product assets are excluded from blocking, as they are from metering', () => {
    const svc = readCode('modules/plan-quota/domain/services/plan-quota-enforcement.service.ts');
    return svc.includes('digitalAssetFileIds') && svc.includes("ownerType !== 'vendor'");
});

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 9. Team seats (TEAM-ACCOUNTS-PLAN WP-3) — the pure planner');

const NOW = new Date('2026-11-20T12:00:00Z');
const day = (n: number): Date => new Date(Date.UTC(2026, 0, 1 + n));
/** A seated member who joined on day `n`; ids sort in joining order (m01 < m02 …). */
const member = (n: number, over: Partial<TeamSeatRow> = {}): TeamSeatRow => ({
    id: `m${String(n).padStart(2, '0')}`,
    status: 'active',
    suspendedReason: null,
    joinedAt: day(n),
    createdAt: day(n),
    inviteExpiresAt: null,
    ...over,
});
/** An invitation created on day `n`, live unless `expired`. */
const invite = (n: number, expired = false): TeamSeatRow => ({
    id: `i${String(n).padStart(2, '0')}`,
    status: 'invited',
    suspendedReason: null,
    joinedAt: null,
    createdAt: day(n),
    inviteExpiresAt: expired ? new Date(NOW.getTime() - 1) : new Date(NOW.getTime() + 86_400_000),
});
const team10 = Array.from({ length: 10 }, (_, i) => member(i + 1));

/** Apply a seat plan to rows the way the service does — the convergence tests need it. */
const applySeats = (rows: TeamSeatRow[], limit: number): TeamSeatRow[] => {
    const p = planTeamSeats(rows, limit, NOW);
    return rows.map((r) => {
        if (p.revokeInvites.includes(r.id)) return { ...r, status: 'removed' };
        if (p.suspend.includes(r.id)) return { ...r, status: 'suspended', suspendedReason: 'plan_quota' };
        if (p.restore.includes(r.id)) return { ...r, status: 'active', suspendedReason: null };
        return r;
    });
};
const noChange = (rows: TeamSeatRow[], limit: number): boolean => {
    const p = planTeamSeats(rows, limit, NOW);
    return p.revokeInvites.length === 0 && p.suspend.length === 0 && p.restore.length === 0;
};

assert('a downgrade 10 → 3 suspends exactly the 7 NEWEST members, newest first', () => {
    const p = planTeamSeats(team10, 3, NOW);
    return ids(p.suspend) === 'm10,m09,m08,m07,m06,m05,m04' && ids(p.seatedAllowed) === 'm01,m02,m03'
        && p.restore.length === 0 && p.revokeInvites.length === 0;
});
assert('…the order is by joined_at, whatever order the rows arrive in', () => {
    const p = planTeamSeats([...team10].reverse(), 3, NOW);
    return ids(p.seatedAllowed) === 'm01,m02,m03' && p.suspend.length === 7;
});
assert('…a joined_at tie is broken by _id, so the cut-off never moves between runs', () => {
    const tied = [member(2, { joinedAt: day(1) }), member(1)];
    return ids(planTeamSeats(tied, 1, NOW).seatedAllowed) === 'm01'
        && ids(planTeamSeats([...tied].reverse(), 1, NOW).seatedAllowed) === 'm01';
});
assert('…and an upgrade 3 → 10 restores all 7, oldest first', () => {
    const p = planTeamSeats(applySeats(team10, 3), 10, NOW);
    return ids(p.restore) === 'm04,m05,m06,m07,m08,m09,m10' && p.suspend.length === 0;
});
assert('a partial upgrade 3 → 5 restores the two OLDEST suspended and no more', () => {
    const p = planTeamSeats(applySeats(team10, 3), 5, NOW);
    return ids(p.restore) === 'm04,m05' && p.suspend.length === 0;
});
assert('live invitations are revoked FIRST, newest first — members keep their seats', () => {
    // 2 members + 3 live invitations on a plan of 3: one invitation fits, two go.
    const p = planTeamSeats([member(1), member(2), invite(10), invite(11), invite(12)], 3, NOW);
    return ids(p.revokeInvites) === 'i12,i11' && ids(p.invitesKept) === 'i10' && p.suspend.length === 0;
});
assert('…and with members alone over the limit, EVERY live invitation goes before the cut', () => {
    const p = planTeamSeats([...team10, invite(20), invite(21)], 3, NOW);
    return ids(p.revokeInvites) === 'i21,i20' && p.suspend.length === 7 && p.invitesKept.length === 0;
});
assert('expired invitations are ignored — never counted, never revoked', () => {
    const p = planTeamSeats([member(1), member(2), member(3), invite(10, true), invite(11, true)], 3, NOW);
    return p.revokeInvites.length === 0 && p.suspend.length === 0 && p.invitesKept.length === 0;
});
assert('owner- and admin-suspended members are PINNED: never touched, but they hold a seat', () => {
    // m02 (owner) and m05 (admin) suspended; plan of 3 → both pinned keep seats, so only m01
    // survives among the suspendable ones, and m03, m04, m06 go — never m02 or m05.
    const rows = [
        member(1),
        member(2, { status: 'suspended', suspendedReason: 'owner' }),
        member(3), member(4),
        member(5, { status: 'suspended', suspendedReason: 'admin' }),
        member(6),
    ];
    const p = planTeamSeats(rows, 3, NOW);
    return ids(p.suspend) === 'm06,m04,m03' && ids(p.seatedAllowed) === 'm01,m02,m05'
        && !p.restore.includes('m02') && !p.restore.includes('m05');
});
assert('…a pinned member is never restored, even on an unlimited-sized upgrade', () => {
    const rows = [member(1, { status: 'suspended', suspendedReason: 'owner' }), member(2, { status: 'suspended', suspendedReason: 'admin' })];
    const p = planTeamSeats(rows, 50, NOW);
    return p.restore.length === 0 && p.suspend.length === 0;
});
assert('…pinned members outnumbering the limit leave no seat for anyone else, and that is stable', () => {
    const rows = [
        member(1, { status: 'suspended', suspendedReason: 'owner' }),
        member(2, { status: 'suspended', suspendedReason: 'admin' }),
        member(3), invite(10),
    ];
    const p = planTeamSeats(rows, 1, NOW);
    return ids(p.suspend) === 'm03' && ids(p.revokeInvites) === 'i10' && noChange(applySeats(rows, 1), 1);
});
assert('a limit of 0 means NO staff: every active member suspended, every live invitation revoked', () => {
    const p = planTeamSeats([member(1), member(2), invite(10)], 0, NOW);
    return p.seatedAllowed.length === 0 && ids(p.suspend) === 'm02,m01' && ids(p.revokeInvites) === 'i10';
});
assert('a negative or NaN limit fails closed (treated as 0)', () =>
    planTeamSeats([member(1)], -5, NOW).suspend.length === 1
    && planTeamSeats([member(1)], Number.NaN, NOW).suspend.length === 1);
assert('removed rows are invisible to the planner', () => {
    const p = planTeamSeats([member(1, { status: 'removed' }), member(2)], 1, NOW);
    return ids(p.seatedAllowed) === 'm02' && p.suspend.length === 0;
});
assert('CONVERGENCE: running the step on its own result changes nothing (downgrade, mixed, upgrade)', () => {
    const mixed = [
        member(1), member(2, { status: 'suspended', suspendedReason: 'owner' }), member(3), member(4),
        invite(10), invite(11), invite(12, true),
    ];
    return noChange(applySeats(team10, 3), 3)
        && noChange(applySeats(mixed, 2), 2)
        && noChange(applySeats(applySeats(team10, 3), 10), 10)
        && noChange(applySeats(team10, 0), 0);
});
assert('a business already inside its plan asks for no change', () =>
    noChange([member(1), member(2), invite(10)], 3));

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n▶ 10. Team seats — the wiring nothing behavioural can see');

const teamRepoCode = readCode('modules/team/repositories/team-member.repository.ts');
const methodBody = (src: string, name: string): string => {
    const at = src.indexOf(`async ${name}(`);
    if (at === -1) return '';
    const next = src.indexOf('\n  async ', at + 1);
    return src.slice(at, next === -1 ? undefined : next);
};

assert('revokeInvitationForQuota is a CAS on status invited AND still live, and unsets is_member', () => {
    const fn = methodBody(teamRepoCode, 'revokeInvitationForQuota');
    return fn.includes("status: 'invited'") && /'invite\.expires_at':\s*\{\s*\$gt:\s*now\s*\}/.test(fn)
        && fn.includes("ended_reason: 'invite_revoked_quota'") && /'invite\.token_hash':\s*null/.test(fn)
        && /\$unset:\s*\{\s*is_member:\s*1\s*\}/.test(fn) && fn.includes('session');
});
assert('suspendForQuota is a CAS on status active, writes plan_quota and keeps is_member true', () => {
    const fn = methodBody(teamRepoCode, 'suspendForQuota');
    return fn.includes("status: 'active'") && fn.includes("suspended_reason: 'plan_quota'")
        && fn.includes('is_member: true') && fn.includes('session');
});
assert('restoreFromQuota CASes on suspended AND plan_quota — an owner/admin suspension is never lifted', () => {
    const fn = methodBody(teamRepoCode, 'restoreFromQuota');
    const filter = fn.slice(fn.indexOf('findOneAndUpdate('), fn.indexOf('$set'));
    return filter.includes("status: 'suspended'") && filter.includes("suspended_reason: 'plan_quota'")
        && fn.includes('suspended_reason: null') && fn.includes("status: 'active'");
});
assert('every quota CAS is scoped to the business, not just the row id', () =>
    ['revokeInvitationForQuota', 'suspendForQuota', 'restoreFromQuota']
        .every((n) => methodBody(teamRepoCode, n).includes('...businessFilter(businessType, businessId)')));

const enforcementCode = readCode('modules/plan-quota/domain/services/plan-quota-enforcement.service.ts');
const seatStep = enforcementCode.slice(enforcementCode.indexOf('private async applyTeamSeatQuota'));

assert('each seat transition writes its team_member_events row through record(…, session) in a transaction', () => {
    const records = seatStep.match(/this\.teamEvents\.record\(/g)?.length ?? 0;
    const txs = seatStep.match(/this\.tx\.runInTransaction(WithRetry)?\(async \(session\)/g)?.length ?? 0;
    const sessions = seatStep.match(/\},\s*session,\s*\);/g)?.length ?? 0;
    return records === 3 && txs === 3 && sessions >= 3
        && seatStep.includes("type: 'quota_suspended'") && seatStep.includes("type: 'quota_restored'")
        && seatStep.includes("type: 'invite_revoked'") && seatStep.includes("reason: 'invite_revoked_quota'");
});
assert('the seat events are written by the SYSTEM actor (userId null, source system)', () =>
    /SYSTEM_ACTOR\s*=\s*\{\s*userId:\s*null,\s*source:\s*'system'\s*\}/.test(enforcementCode)
    && (seatStep.match(/actor: SYSTEM_ACTOR/g)?.length ?? 0) === 3);
assert('the event writer is array-form create in the session (never create(doc, { session }))', () =>
    /TeamMemberEventModel\.create\(\s*\[[\s\S]*?\],\s*\{ session \},?\s*\)/
        .test(readCode('modules/team/repositories/team-member-event.repository.ts')));
assert('agency staff suspended for the quota reach the emitViewerRevoked call site, inside the session', () =>
    /businessType === 'agency'[\s\S]{0,120}emitViewerRevoked\(/.test(seatStep)
    && /emitViewerRevoked\(\s*\{[\s\S]*?\},\s*session,?\s*\)/.test(seatStep));
assert('the seat step runs for vendor AND agency owners, never for agents', () =>
    /ownerType === 'agent' \? null : \(plan\.max_team_members \?\? 0\)/.test(enforcementCode)
    && enforcementCode.includes('this.applyTeamSeatQuota('));
assert('the state row STAMPS the team limit, and the worker drifts on it', () => {
    const worker = readCode('modules/plan-quota/workers/plan-quota-reconcile.worker.ts');
    return enforcementCode.includes('enforced_max_team_members: maxTeamMembers')
        && /state\.enforced_max_team_members \?\? null\) !== expectedMaxTeamMembers/.test(worker)
        && /ownerType === 'agent' \? null : \(plan\.max_team_members \?\? 0\)/.test(worker);
});
assert('the worker also sweeps businesses HOLDING a plan_quota suspension (a freed seat returns)', () =>
    readCode('modules/plan-quota/workers/plan-quota-reconcile.worker.ts').includes('businessesHoldingQuotaSuspensions()'));
assert('max_team_members is 0-defaulted and NOT nullable — 0 means no staff', () => {
    const model = readCode('modules/billing/models/pricing-plan.model.ts');
    const validator = readCode('modules/billing/validators/billing.validators.ts');
    const line = validator.split('\n').find((l) => l.includes('max_team_members:')) ?? '';
    return /max_team_members:\s*\{\s*type:\s*Number,\s*default:\s*0,\s*min:\s*0\s*\}/.test(model)
        && line.includes('.min(0)') && !line.includes('nullable');
});

// ─── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

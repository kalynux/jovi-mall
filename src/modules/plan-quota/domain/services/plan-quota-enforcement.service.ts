import { Types } from 'mongoose';
import { BillingOwnerType } from '../../../billing/billing.types';
import { SubscriberPlanService, subscriberPlanService } from '../../../billing/services/subscriber-plan.service';
import { PricingPlanRepository } from '../../../billing/repositories/pricing-plan.repository';
import { ProductRepositoryMongo } from '../../../catalog/repositories/mongo/product.repository.mongo';
import { FileRepositoryMongo } from '../../../catalog/repositories/mongo/file.repository.mongo';
import { VariantRepositoryMongo } from '../../../catalog/repositories/mongo/variant.repository.mongo';
import { ProductStatusValidationService } from '../../../catalog/domain/services/ProductStatusValidationService';
import { vectorisationService } from '../../../catalog/domain/services/VectorisationService';
import { DigitalAssetModel } from '../../../digital-delivery/models/digital-asset.model';
import { PlanQuotaStateModel } from '../../models/plan-quota-state.model';
import { PLAN_QUOTA_REASONS, ProductStatus } from '../../../catalog/models/product.model';
import { QuotaCandidate, planCountCutoff, planSizeCutoff } from '../quota-cutoff';
import { listingRestoreTarget, toListingQuotaCandidate } from '../listing-quota';
import { ListingQuotaRepository, listingQuotaRepository } from '../../repositories/listing-quota.repository';
import { CreditWalletRepository } from '../../../billing/repositories/credit-wallet.repository';
import { LISTING_REVEAL_FIRST_COST } from '../../../billing/config/credit.config';
import { OwnerVendorKindResolver, resolveOwnerVendorKind } from '../../../billing/services/owner-vendor-kind';
import { TransactionManager, transactionManager } from '../../../../core/database/transaction.manager';
import { TeamMemberRepository, teamMemberRepository } from '../../../team/repositories/team-member.repository';
import {
    TeamMemberEventRepository,
    teamMemberEventRepository,
} from '../../../team/repositories/team-member-event.repository';
import { emitViewerRevoked } from '../../../team/events/viewer-revoked.emitter';
import type { TeamBusinessType } from '../../../team/domain/team-permission.catalog';
import { planTeamSeats } from '../team-seat-quota';

/** The plan-quota sweep is nobody: no person acted on a seat it moves. */
const SYSTEM_ACTOR = { userId: null, source: 'system' } as const;

/** What one reconcile pass did. Reporting only — the truth is on the rows themselves. */
export interface PlanQuotaOutcome {
    ownerType: BillingOwnerType;
    ownerId: string;
    /** `false` when the owner has no active plan, so there was nothing to enforce against. */
    enforced: boolean;
    productsSuspended: number;
    productsRestored: number;
    filesBlocked: number;
    filesReleased: number;
    /** Total slots occupied after the pass. */
    productsAllowed: number;
    /** PROVIDER vendors only (SERVICE-LISTINGS-PLAN O-16); 0 for everybody else. */
    listingsSuspended: number;
    listingsRestored: number;
    listingsAllowed: number;
    /** Total metered bytes still served after the pass. */
    bytesAllowed: number;
    /** TEAM SEATS (vendor + agency, WP-3); 0 for agents and for a business with no team. */
    teamInvitesRevoked: number;
    teamMembersSuspended: number;
    teamMembersRestored: number;
    /** Seats held after the pass: seated members (pinned included) + live invitations kept. */
    teamSeatsAllowed: number;
}

/**
 * PlanQuotaEnforcementService — brings an owner's catalog and media library back inside
 * whatever plan they are on now.
 *
 * ── What this is for ─────────────────────────────────────────────────────────────
 * Plan limits used to bind only at creation time, on two endpoints. A vendor who
 * downgraded from 100 GB and unlimited products to 1 GB and fifteen kept every product
 * live and every byte served, forever, because nothing ever recounted. This is the
 * recount, and it runs on every plan transition.
 *
 * ── The rule ─────────────────────────────────────────────────────────────────────
 * Oldest first. The allowance is filled from the oldest end; whatever no longer fits is
 * **suspended (products) or blocked (files), never deleted**, newest first. An upgrade
 * runs the identical computation against the larger number, so restoration is
 * oldest-first for free rather than by a second algorithm that could disagree.
 *
 * ── Properties that are load-bearing ─────────────────────────────────────────────
 *
 * **It is idempotent and it re-derives from the rows.** The state document records what
 * the last pass was computed for, never what it concluded; every pass reads
 * `Product.suspension.reason` and `File.quotaBlockedAt` afresh. So a half-finished pass,
 * a crash, or two passes racing all converge — the second one simply finds less to do.
 *
 * **It never creates a plan.** `findActivePlanWithoutCreating` rather than
 * `getActivePlan`, for the reason `EntitlementService.getAdminEntitlements` gives at
 * length: the lazy free-tier creation grants a credit allowance, and a background sweep
 * touching every owner must not mint plans and grants for owners who have never turned
 * up. An owner with no active plan is skipped, not defaulted.
 *
 * **It only ever writes its OWN suspension reason.** `plan_quota_exceeded` is the fifth
 * disjoint reason set. Products suspended by an administrator, by an agency, or by the
 * vendor cascade are *pinned* — they keep their slot and are never touched — because
 * room reappearing in a plan says nothing about why somebody else took a listing down.
 *
 * **It is not on any request path.** Suspending a hundred products is not work to hang
 * off a plan-purchase response, and a failure here must never fail the purchase that
 * triggered it — the owner has paid. Callers dispatch it post-commit and the reconcile
 * worker is the backstop.
 */
export class PlanQuotaEnforcementService {
    constructor(
        private readonly plans: SubscriberPlanService = subscriberPlanService,
        private readonly planRepo: PricingPlanRepository = new PricingPlanRepository(),
        private readonly productRepo: ProductRepositoryMongo = new ProductRepositoryMongo(),
        private readonly fileRepo: FileRepositoryMongo = new FileRepositoryMongo(),
        private readonly statusValidation: ProductStatusValidationService = new ProductStatusValidationService(
            new ProductRepositoryMongo(),
            new VariantRepositoryMongo(),
        ),
        private readonly listingRepo: ListingQuotaRepository = listingQuotaRepository,
        private readonly kindOf: OwnerVendorKindResolver = resolveOwnerVendorKind,
        private readonly walletRepo: CreditWalletRepository = new CreditWalletRepository(),
        private readonly teamRepo: TeamMemberRepository = teamMemberRepository,
        private readonly teamEvents: TeamMemberEventRepository = teamMemberEventRepository,
        private readonly tx: TransactionManager = transactionManager,
        private readonly clock: () => Date = () => new Date(),
    ) { }

    /**
     * Recompute and apply the whole quota verdict for one owner.
     *
     * Safe to call at any time, from anywhere, as often as you like.
     */
    async reconcileOwner(ownerType: BillingOwnerType, ownerId: string): Promise<PlanQuotaOutcome> {
        const empty: PlanQuotaOutcome = {
            ownerType,
            ownerId,
            enforced: false,
            productsSuspended: 0,
            productsRestored: 0,
            filesBlocked: 0,
            filesReleased: 0,
            productsAllowed: 0,
            bytesAllowed: 0,
            listingsSuspended: 0,
            listingsRestored: 0,
            listingsAllowed: 0,
            teamInvitesRevoked: 0,
            teamMembersSuspended: 0,
            teamMembersRestored: 0,
            teamSeatsAllowed: 0,
        };

        if (!Types.ObjectId.isValid(ownerId)) return empty;

        const active = await this.plans.findActivePlanWithoutCreating(ownerType, ownerId);
        if (!active) return empty;

        const plan = await this.planRepo.findById(active.plan_id.toString());
        if (!plan) return empty;

        // `max_active_products` is a vendor-only field; agency and agent plans carry none,
        // so their product axis is vacuously unlimited and only storage applies.
        const maxProducts = ownerType === 'vendor' ? plan.max_active_products : null;
        const maxStorageBytes = plan.max_storage_bytes;
        // The listing axis (SERVICE-LISTINGS-PLAN O-16) is a vendor-plan field too. Its VALUE is
        // stamped for every vendor (a seller plan carries null), so the drift check needs no
        // kind; it is ENFORCED for providers only — a seller has no listings, and `null` here
        // would otherwise mean "release everything" on a collection that is not theirs to touch.
        const maxListings = ownerType === 'vendor' ? (plan.max_active_listings ?? null) : null;

        const products = ownerType === 'vendor'
            ? await this.applyProductQuota(ownerId, maxProducts)
            : { suspended: 0, restored: 0, allowed: 0 };

        const listings = ownerType === 'vendor' && (await this.kindOf(ownerType, ownerId)) === 'provider'
            ? await this.applyListingQuota(ownerId, maxListings)
            : { suspended: 0, restored: 0, allowed: 0 };

        const files = maxStorageBytes === null
            ? { blocked: 0, released: await this.releaseAllFiles(ownerType, ownerId), allowedBytes: 0 }
            : await this.applyStorageQuota(ownerType, ownerId, maxStorageBytes);

        // Team seats (TEAM-ACCOUNTS-PLAN WP-3): vendor and agency owners only — an agent has no
        // team, and its stamp stays null so a legacy row never drifts. ⚠ `0` = no staff and the
        // field is never null; a plan missing it reads 0 (the schema default).
        const maxTeamMembers = ownerType === 'agent' ? null : (plan.max_team_members ?? 0);
        const team = maxTeamMembers === null
            ? { invitesRevoked: 0, suspended: 0, restored: 0, allowed: 0 }
            : await this.applyTeamSeatQuota(ownerType as TeamBusinessType, ownerId, maxTeamMembers);

        await PlanQuotaStateModel.updateOne(
            { owner_type: ownerType, owner_id: new Types.ObjectId(ownerId) },
            {
                $set: {
                    enforced_plan_id: plan._id,
                    enforced_max_products: maxProducts,
                    enforced_max_storage_bytes: maxStorageBytes,
                    enforced_max_listings: maxListings,
                    enforced_max_team_members: maxTeamMembers,
                    enforced_at: new Date(),
                    products_suspended: products.suspended,
                    listings_suspended: listings.suspended,
                    team_members_suspended: team.suspended,
                    files_blocked: files.blocked,
                    bytes_blocked: 0,
                },
            },
            { upsert: true },
        ).exec();

        return {
            ownerType,
            ownerId,
            enforced: true,
            productsSuspended: products.suspended,
            productsRestored: products.restored,
            filesBlocked: files.blocked,
            filesReleased: files.released,
            productsAllowed: products.allowed,
            bytesAllowed: files.allowedBytes,
            listingsSuspended: listings.suspended,
            listingsRestored: listings.restored,
            listingsAllowed: listings.allowed,
            teamInvitesRevoked: team.invitesRevoked,
            teamMembersSuspended: team.suspended,
            teamMembersRestored: team.restored,
            teamSeatsAllowed: team.allowed,
        };
    }

    // ── Team seats (vendor + agency — TEAM-ACCOUNTS-PLAN WP-3, D-4/Q-7) ──────────

    /**
     * Bring one business's team inside `limit` seats: revoke live invitations over the limit
     * (newest first), suspend the newest active members past it (`plan_quota`), restore
     * `plan_quota` suspensions oldest-first while there is room. Owner- and admin-suspended
     * members are pinned — they hold a seat and are never touched. The judgement is
     * `planTeamSeats` (pure); this is the plumbing.
     *
     * ⚠ **Each transition is its own transaction**, holding the compare-and-set AND its
     * `team_member_events` row (actor `system`) — and, for agency staff losing access, the
     * `viewer.revoked` call site — so the history can never disagree with the access. One
     * transaction per row rather than one for the whole team for the reason the products sweep
     * gives: a failure on one must not roll back the others, and the sweep re-derives from the
     * rows next time anyway. A CAS miss (the owner changed the row meanwhile) writes nothing.
     *
     * Order: revocations, then suspensions, then restores — so a pass that dies half-way has
     * only ever freed seats, never over-filled them.
     */
    private async applyTeamSeatQuota(
        businessType: TeamBusinessType,
        businessId: string,
        limit: number,
    ): Promise<{ invitesRevoked: number; suspended: number; restored: number; allowed: number }> {
        const rows = await this.teamRepo.listSeatRowsForQuota(businessType, businessId);
        if (rows.length === 0) return { invitesRevoked: 0, suspended: 0, restored: 0, allowed: 0 };

        const now = this.clock();
        const plan = planTeamSeats(rows, limit, now);
        const userIdOf = new Map(rows.map((r) => [r.id, r.userId]));

        let invitesRevoked = 0;
        for (const memberId of plan.revokeInvites) {
            const done = await this.tx.runInTransactionWithRetry(async (session) => {
                const row = await this.teamRepo.revokeInvitationForQuota(businessType, businessId, memberId, now, session);
                if (!row) return false;
                await this.teamEvents.record(
                    {
                        businessType,
                        businessId,
                        memberId,
                        type: 'invite_revoked',
                        actor: SYSTEM_ACTOR,
                        before: { status: 'invited' },
                        after: { status: 'removed', reason: 'invite_revoked_quota' },
                    },
                    session,
                );
                return true;
            });
            if (done) invitesRevoked += 1;
        }

        let suspended = 0;
        for (const memberId of plan.suspend) {
            const done = await this.tx.runInTransactionWithRetry(async (session) => {
                const row = await this.teamRepo.suspendForQuota(businessType, businessId, memberId, now, session);
                if (!row) return false;
                await this.teamEvents.record(
                    {
                        businessType,
                        businessId,
                        memberId,
                        type: 'quota_suspended',
                        actor: SYSTEM_ACTOR,
                        before: { status: 'active' },
                        after: { status: 'suspended', reason: 'plan_quota', limit },
                    },
                    session,
                );
                // D-10: a suspended agency staff member is cut off the live map at once.
                const viewerUserId = row.user_id?.toString() ?? userIdOf.get(memberId) ?? null;
                if (businessType === 'agency' && viewerUserId) {
                    await emitViewerRevoked(
                        { agencyId: businessId, viewerUserId, viewerTeamMemberId: memberId, reason: 'plan_quota' },
                        session,
                    );
                }
                return true;
            });
            if (done) suspended += 1;
        }

        let restored = 0;
        for (const memberId of plan.restore) {
            const done = await this.tx.runInTransactionWithRetry(async (session) => {
                const row = await this.teamRepo.restoreFromQuota(businessType, businessId, memberId, session);
                if (!row) return false;
                await this.teamEvents.record(
                    {
                        businessType,
                        businessId,
                        memberId,
                        type: 'quota_restored',
                        actor: SYSTEM_ACTOR,
                        before: { status: 'suspended', reason: 'plan_quota' },
                        after: { status: 'active', limit },
                    },
                    session,
                );
                return true;
            });
            if (done) restored += 1;
        }

        return {
            invitesRevoked,
            suspended,
            restored,
            allowed: plan.seatedAllowed.length + plan.invitesKept.length,
        };
    }

    // ── Products ────────────────────────────────────────────────────────────────

    private async applyProductQuota(
        vendorId: string,
        limit: number | null,
    ): Promise<{ suspended: number; restored: number; allowed: number }> {
        const slots = await this.productRepo.listQuotaSlotsOldestFirst(vendorId);

        const candidates: QuotaCandidate[] = slots.map((s) => {
            const quotaSuspended = s.suspensionReason === PLAN_QUOTA_REASONS[0];
            return {
                id: s.id,
                blocked: quotaSuspended,
                // Suspended for someone else's reason: consumes a slot, untouchable.
                pinned: s.suspensionReason !== null && !quotaSuspended,
            };
        });

        const plan = planCountCutoff(candidates, limit);

        const suspendedIds = await this.productRepo.suspendProductsForQuota(vendorId, plan.toBlock);
        const restored = await this.restoreProducts(vendorId, plan.toRelease);

        // ⚠ PAUSE, never delete: a quota cut leaves every vectorisation column alone and
        // only tells the index the new status — so an upgrade brings the product back
        // still vectorised. There is no transaction here (each write above commits on its
        // own), so "after the write" is now; this is the one place every trigger — the
        // plan event consumer and the reconcile worker — passes through.
        vectorisationService.notifyStatusChanges(suspendedIds, 'suspended');
        vectorisationService.notifyStatusChanges(restored);

        return { suspended: suspendedIds.length, restored: restored.length, allowed: plan.allowed.length };
    }

    /**
     * Lift the quota suspension on each id, re-running the activation gate for anything
     * that was live when it was suspended.
     *
     * ⚠ **A product that fails the gate is restored to `draft`, not left suspended.**
     * The precedent (`ProductPlatformSuspensionService.restoreEligible`) leaves it
     * suspended, and that is right there — the suspension and the blocker are the same
     * problem. Here they are unrelated: the vendor has bought the room, so continuing to
     * hold the product under a *quota* suspension would be a lie about why it is off
     * sale, and worse, it would keep consuming the slot that the next-oldest product is
     * waiting for. Demoting to `draft` is exactly what `revalidateActiveStatus` does to
     * a live product that stops qualifying, and it frees the slot honestly.
     *
     * Restores run one at a time rather than as one `updateMany` because each needs its
     * own gate evaluation, and a failure on one must not roll back the others.
     */
    private async restoreProducts(
        vendorId: string,
        ids: string[],
    ): Promise<{ productId: string; status: Exclude<ProductStatus, 'suspended'> }[]> {
        const restored: { productId: string; status: Exclude<ProductStatus, 'suspended'> }[] = [];

        for (const id of ids) {
            const product = await this.productRepo.findById(id, vendorId);
            if (!product || product.suspension?.reason !== PLAN_QUOTA_REASONS[0]) continue;

            const previous = (product.suspension.previousStatus ?? 'draft') as Exclude<ProductStatus, 'suspended'>;
            let target: Exclude<ProductStatus, 'suspended'> = previous;

            if (previous === 'active') {
                try {
                    await this.statusValidation.validate(product, 'active');
                } catch {
                    // Still blocked for an unrelated reason — take the room back, but do
                    // not put it on sale. The vendor sees an ordinary draft with the usual
                    // activation checklist rather than an unexplained suspension.
                    target = 'draft';
                }
            }

            if (await this.productRepo.restoreProductFromQuota(id, vendorId, target)) {
                restored.push({ productId: id, status: target });
            }
        }

        return restored;
    }

    // ── Listings (PROVIDER vendors — SERVICE-LISTINGS-PLAN O-16) ─────────────────

    /**
     * The product rule, on listings: oldest first, `planCountCutoff` over the listings holding
     * (or held back from) a slot, suspend past the allowance, restore inside it.
     *
     * Restores run one at a time, oldest first (the cut-off's order), each a compare-and-set on
     * the quota reason. A listing that was `live` comes back `live` — unless the provider's
     * balance is below the first-reveal cost, when it comes back suspended `insufficient_credits`
     * instead (`listingRestoreTarget`), which still frees nothing: that suspension occupies a slot,
     * and the next top-up resumes it. The balance is read once per pass.
     *
     * ⚠ No index notification here, unlike products: a listing's search index is the listings
     * module's (walk-order step 5), and it reads the status it finds. Nothing in this pass
     * deletes or rewrites the listing's content or its `listing_contacts`.
     */
    private async applyListingQuota(
        vendorId: string,
        limit: number | null,
    ): Promise<{ suspended: number; restored: number; allowed: number }> {
        const slots = await this.listingRepo.listSlotsOldestFirst(vendorId);
        const plan = planCountCutoff(slots.map(toListingQuotaCandidate), limit);

        const suspended = await this.listingRepo.suspendForQuota(vendorId, plan.toBlock);

        let restored = 0;
        if (plan.toRelease.length > 0) {
            const wallet = await this.walletRepo.findByOwner('vendor', vendorId);
            const balance = wallet?.balance ?? 0;
            for (const id of plan.toRelease) {
                const previous = await this.listingRepo.findQuotaSuspendedPrevious(vendorId, id);
                if (!previous) continue;
                const target = listingRestoreTarget(previous, balance, LISTING_REVEAL_FIRST_COST);
                if (await this.listingRepo.restoreFromQuota(vendorId, id, target)) restored += 1;
            }
        }

        return { suspended: suspended.length, restored, allowed: plan.allowed.length };
    }

    // ── Storage ─────────────────────────────────────────────────────────────────

    private async applyStorageQuota(
        ownerType: BillingOwnerType,
        ownerId: string,
        limitBytes: number,
    ): Promise<{ blocked: number; released: number; allowedBytes: number }> {
        const files = await this.fileRepo.listOwnedOldestFirst(ownerType, ownerId);
        const excluded = await this.digitalAssetFileIds(ownerType, ownerId);

        const metered = excluded.size === 0 ? files : files.filter(f => !excluded.has(f.id));

        const candidates: QuotaCandidate[] = metered.map(f => ({
            id: f.id,
            size: f.size,
            blocked: f.quotaBlockedAt !== null,
        }));

        const plan = planSizeCutoff(candidates, limitBytes);

        const blocked = await this.fileRepo.setQuotaBlocked(plan.toBlock, true);
        // Unmetered files are released unconditionally: a digital asset must never be
        // blocked by a cap it does not count against, and one could carry a stale flag
        // from before it became an asset.
        const released = await this.fileRepo.setQuotaBlocked(
            [...plan.toRelease, ...files.filter(f => excluded.has(f.id) && f.quotaBlockedAt !== null).map(f => f.id)],
            false,
        );

        const allowedSet = new Set(plan.allowed);
        const allowedBytes = metered.reduce((sum, f) => (allowedSet.has(f.id) ? sum + f.size : sum), 0);

        return { blocked, released, allowedBytes };
    }

    /** Release every block this owner holds — the unlimited-storage path. */
    private async releaseAllFiles(ownerType: BillingOwnerType, ownerId: string): Promise<number> {
        const files = await this.fileRepo.listOwnedOldestFirst(ownerType, ownerId);
        const blockedIds = files.filter(f => f.quotaBlockedAt !== null).map(f => f.id);
        return this.fileRepo.setQuotaBlocked(blockedIds, false);
    }

    /**
     * The vendor's digital-product asset files, which are **outside** the media cap.
     *
     * ⚠ This mirrors `MediaStorageService.getUsageBreakdown`, which subtracts digital
     * asset bytes from a vendor's total (they are billed under their own per-asset cap)
     * and does not for agencies or agents. Blocking must apply to exactly the set that is
     * metered — blocking a file that does not count toward the cap punishes an owner for
     * bytes they are not being charged for, and, since these are goods a customer has
     * already paid for, it would break a download that was already sold.
     *
     * If that subtraction rule ever changes, it changes here in the same edit.
     */
    private async digitalAssetFileIds(ownerType: BillingOwnerType, ownerId: string): Promise<Set<string>> {
        if (ownerType !== 'vendor') return new Set();

        const rows = await DigitalAssetModel.find(
            { vendorId: new Types.ObjectId(ownerId), deletedAt: null },
            { fileId: 1 },
        ).lean();

        return new Set((rows as any[]).map(r => r.fileId?.toString()).filter(Boolean));
    }
}

export const planQuotaEnforcementService = new PlanQuotaEnforcementService();

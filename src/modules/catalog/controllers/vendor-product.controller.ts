import { Request, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../../api/middlewares/async-handler';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { ProductRepositoryMongo } from '../repositories/mongo/product.repository.mongo';
import { VariantRepositoryMongo } from '../repositories/mongo/variant.repository.mongo';
import { FileRepositoryMongo } from '../repositories/mongo/file.repository.mongo';
import { FileReferenceRepositoryMongo } from '../repositories/mongo/file-reference.repository.mongo';
import { getStorageProvider } from '../../../core/storage';
import { enrichProduct } from '../read-models/enrich-product-detail';
import { pickupLocationDetailResolver } from '../read-models/pickup-location-detail.resolver';
import { ProductDraftService } from '../domain/services/ProductDraftService';
import { ProductUpdateService } from '../domain/services/ProductUpdateService';
import { ProductArchiveService } from '../domain/services/ProductArchiveService';
import { ProductPermanentDeleteService } from '../domain/services/ProductPermanentDeleteService';
import { FileDeleteService } from '../domain/services/media/FileDeleteService';
import { transactionManager } from '../../../core/database/transaction.manager';
import { ProductModel } from '../models/product.model';
import { ProductListService } from '../domain/services/ProductListService';
import { ProductDuplicateService } from '../domain/services/ProductDuplicateService';
import { ProductStatusValidationService } from '../domain/services/ProductStatusValidationService';
import { ProductBulkOperationsService } from '../domain/services/ProductBulkOperationsService';
import { SlugService } from '../domain/services/SlugService';
import { FileReferenceService } from '../domain/services/media/FileReferenceService';
import { assertNotSimpleMode } from '../domain/services/simple/mode-guard';
import {
    CreateProductSchema,
    UpdateProductSchema,
    VendorChangeProductStatusSchema,
    ProductQuerySchema,
    BulkArchiveSchema,
    PermanentDeleteProductSchema,
    VendorBulkStatusChangeSchema,
    SetVectorisationSchema,
} from '../validators/product.validator';
import { vectorisationService } from '../domain/services/VectorisationService';
import { categoryRefsFromBody } from '../../categories/services/category-input';
import { entitlementService } from '../../billing/services/entitlement.service';
import { eventBus } from '../../../core/events/event-bus';
import { ProductDeliveryAgencySuspensionService } from '../domain/services/ProductDeliveryAgencySuspensionService';
import { VendorRepository } from '../../vendors/vendor.repository';
import { DeliveryAgencyRepository } from '../../delivery/delivery-agency.repository';
import { VendorOrderService } from '../../orders/vendor-order.service';
import { teamContextOf } from '../../../api/middlewares/team-permission.middleware';
import { assertPickupTargetInScope, isAllLocations } from '../../team/domain/team-scope';
import { draftPickupFor, inScopeProductIds, productScopeFilterFor, resolvePickupTarget } from '../../team/services/team-scope-context.service';
import { mergeDeliveryConfig } from '../domain/services/delivery-config.merge';

const BulkVectoriseSchema = z.object({
    productIds: z.array(z.string().regex(/^[0-9a-fA-F]{24}$/, 'Must be a valid MongoDB ObjectId')).optional(),
});

const SetDefaultVariantSchema = z.object({
    variantId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Must be a valid MongoDB ObjectId'),
});

// Initialize services
const productRepository = new ProductRepositoryMongo();
const variantRepository = new VariantRepositoryMongo();
const fileRepository = new FileRepositoryMongo();
const fileReferenceRepository = new FileReferenceRepositoryMongo();
const storageProvider = getStorageProvider();
const slugService = new SlugService(productRepository);
const fileReferenceService = new FileReferenceService(fileRepository, fileReferenceRepository);
const productDraftService = new ProductDraftService(productRepository, slugService, fileReferenceService);
const productUpdateService = new ProductUpdateService(productRepository, slugService, fileReferenceService);
const productArchiveService = new ProductArchiveService(productRepository);
const productPermanentDeleteService = new ProductPermanentDeleteService(
    transactionManager,
    fileReferenceRepository,
    new FileDeleteService(storageProvider, fileRepository, fileReferenceRepository),
);
const productListService = new ProductListService(productRepository, fileRepository, storageProvider, variantRepository);
const productDuplicateService = new ProductDuplicateService(productRepository, slugService, fileReferenceService, variantRepository);
const productStatusValidationService = new ProductStatusValidationService(productRepository, variantRepository);
const productBulkOperationsService = new ProductBulkOperationsService(
    productRepository,
    productStatusValidationService
);
const productDeliveryAgencySuspensionService = new ProductDeliveryAgencySuspensionService(productRepository);
const vendorRepository = new VendorRepository();
const deliveryAgencyRepository = new DeliveryAgencyRepository();
const vendorOrderService = new VendorOrderService();

/**
 * When a product's own delivery-agency override changes (set, changed, or cleared),
 * restore the product if it's now eligible again (no-op if it wasn't suspended for
 * this reason, or if it's still blocked by something else — e.g. the vendor's
 * default is also broken), and reassign any of its held/pending order items from
 * the old agency to the resolved new target: the new override if active, or the
 * vendor's current active default if the override was cleared.
 */
async function handleProductAgencyOverrideChange(
    productId: string,
    vendorId: string,
    previousAgencyId: string | null,
    newAgencyId: string | null,
): Promise<{ restored: boolean; status?: string; reassignedCount: number }> {
    const { restored, status } = await productDeliveryAgencySuspensionService.restoreProductOwnAgency(productId, vendorId);

    if (!previousAgencyId) return { restored, status, reassignedCount: 0 };

    let targetAgencyId: string | null = null;
    if (newAgencyId) {
        const agency = await deliveryAgencyRepository.findById(newAgencyId);
        if (agency?.status === 'active') targetAgencyId = newAgencyId;
    } else {
        const vendor = await vendorRepository.findById(vendorId);
        const defaultId = vendor?.default_delivery_agency_id?.toString();
        if (defaultId) {
            const defaultAgency = await deliveryAgencyRepository.findById(defaultId);
            if (defaultAgency?.status === 'active') targetAgencyId = defaultId;
        }
    }

    if (!targetAgencyId) return { restored, status, reassignedCount: 0 };

    const { reassignedCount } = await vendorOrderService.reassignItemsForProduct(
        vendorId,
        productId,
        previousAgencyId,
        targetAgencyId,
    );
    return { restored, status, reassignedCount };
}

/**
 * Tell the plan-quota module a catalog slot just came free.
 *
 * An over-cap vendor is told their remedy is to archive something older, at which point
 * the next-oldest suspended product returns. Archiving changes neither their plan nor its
 * limits, so `plan.activated` does not fire and nothing would otherwise recompute — the
 * nightly sweep would eventually pick them up, but the vendor is looking at the screen
 * now.
 *
 * ⚠ **An EVENT rather than a call into `plan-quota`, deliberately.** That module reaches
 * into catalog for products and files; importing it from here would close the cycle. Same
 * shape as billing → agents via `plan.activated`.
 *
 * Fire-and-forget after the response: a failed recompute must not fail the archive the
 * vendor actually asked for, and `PlanQuotaReconcileWorker` is the durable backstop.
 */
/**
 * Tell the AI-search index which of these products are now archived.
 *
 * Bulk archive reports only a COUNT, and some ids may have been refused (vectorisation in
 * flight, wrong status), so it re-reads which ones actually are `archived` rather than
 * telling the index something untrue about the rest. Fire-and-forget; never rejects.
 */
async function notifyArchived(vendorId: string, productIds: string[]): Promise<void> {
    try {
        const archived = await ProductModel.find(
            { _id: { $in: productIds.filter(isObjectIdString) }, vendorId, status: 'archived', deletedAt: null },
            { _id: 1 },
        ).lean();
        vectorisationService.notifyStatusChanges(archived.map((p) => p._id.toString()), 'archived');
    } catch (err) {
        console.error('[VendorProductController] archive → vectoriser notify failed:', err);
    }
}

function isObjectIdString(id: string): boolean {
    return /^[0-9a-fA-F]{24}$/.test(id);
}

/**
 * Location scope on the bulk routes (TEAM-ACCOUNTS-PLAN WP-6): split the requested ids into
 * those inside the member's locations and the rest. The owner's ids are all in scope (no query).
 */
async function splitByScope(req: Request, vendorId: string, productIds: string[]): Promise<{ inScope: string[]; outOfScope: string[] }> {
    const allowed = await inScopeProductIds(vendorId, teamContextOf(req));
    if (allowed === null) return { inScope: productIds, outOfScope: [] };
    const set = new Set(allowed);
    return {
        inScope: productIds.filter((id) => set.has(id)),
        outOfScope: productIds.filter((id) => !set.has(id)),
    };
}

type BulkResult = { success: number; failed: number; total: number; errors?: Array<{ productId: string; reason: string }> };

const emptyBulkResult = (): BulkResult => ({ success: 0, failed: 0, total: 0 });

/** Out-of-scope ids are reported exactly like ids that do not exist — never as "forbidden". */
function withOutOfScope<T extends BulkResult>(result: T, outOfScope: string[]): T {
    if (outOfScope.length === 0) return result;
    const errors = [...(result.errors ?? []), ...outOfScope.map((productId) => ({ productId, reason: 'Product not found' }))];
    return { ...result, failed: result.failed + outOfScope.length, total: result.total + outOfScope.length, errors };
}

function publishCapacityFreed(vendorId: string): void {
    void eventBus.publish('quota.capacity_freed', {
        eventType: 'quota.capacity_freed',
        aggregateId: vendorId,
        occurredAt: new Date(),
        payload: { ownerType: 'vendor', ownerId: vendorId },
    }).catch((err) => console.error('[VendorProductController] capacity_freed publish failed:', err));
}

/**
 * VendorProductController
 *
 * HTTP layer for vendor product management.
 * All routes enforce vendor ownership via req.auth.role_entity._id
 */
export class VendorProductController {
    /**
     * GET /api/vendor/products/:id
     * Get single product
     */
    static getProduct = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        const product = await productRepository.findById(id, vendorId);
        if (!product) throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);
        const detail = await enrichProduct(product, fileRepository, storageProvider, pickupLocationDetailResolver);
        res.json({ success: true, data: detail });
    });

    /**
     * GET /api/vendor/products
     * List products with filters, search, and sorting
     */
    static listProducts = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const query = ProductQuerySchema.parse(req.query);
        // Location scope (TEAM-ACCOUNTS-PLAN WP-6): `{}` for the owner — the query is unchanged.
        const scope = await productScopeFilterFor(req);
        const result = await productListService.execute(
            vendorId,
            { type: query.type, status: query.status, excludeStatuses: query.excludeStatus, searchQuery: query.q, scope },
            { page: query.page, limit: query.limit },
            { sortBy: query.sortBy, sortOrder: query.sortOrder }
        );
        res.json({ success: true, data: result.data, meta: result.meta });
    });

    /**
     * POST /api/vendor/products
     * Create a new product
     */
    static createProduct = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const input = CreateProductSchema.parse(req.body);

        // Enforce the plan's active-product cap before creating.
        const activeCount = await productRepository.countActiveByVendor(vendorId);
        await entitlementService.assertCanAddProduct(vendorId, activeCount);

        // Owner decision O-9 (WP-6): a location-limited member's physical draft starts at their
        // first location, so they keep seeing it. `null` (owner, all, online-only) = no pickup.
        const draftPickup = await draftPickupFor(teamContextOf(req), input.type);

        const product = await productDraftService.execute({
            vendorId,
            type: input.type,
            title: input.title,
            description: input.description,
            descriptionRich: input.descriptionRich,
            // The schema's refine guarantees one of the two is present on a create.
            categories: categoryRefsFromBody(input)!,
            tags: input.tags,
            seoTitle: input.seoTitle,
            seoDescription: input.seoDescription,
            fileIds: input.fileIds,
            ...(draftPickup
                ? { delivery: { ...(draftPickup.agencyId ? { agencyId: draftPickup.agencyId } : {}), pickupLocation: draftPickup.pickupLocation } }
                : {}),
        });
        const detail = await enrichProduct(product, fileRepository, storageProvider, pickupLocationDetailResolver);

        // Return response immediately — vectorisation is async and must not block
        res.status(201).json({ success: true, data: detail, message: 'Product created successfully' });

        // Fire-and-forget: run after response is sent
        void vectorisationService.vectoriseSingle(product.id);
    });

    /**
     * PATCH /api/vendor/products/:id
     * Update product — fileIds is a full array replacement.
     *
     * If the body includes `vectorisationEnabled`, the update routes through
     * vectorisationService.setEnabled after the content update so vendors can
     * toggle opt-in in the same request. Otherwise the existing re-vectorise-
     * if-eligible behaviour runs.
     */
    static updateProduct = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        const input = UpdateProductSchema.parse(req.body);

        const existingProduct = await productRepository.findById(id, vendorId);
        if (!existingProduct) throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);
        const previousAgencyId = existingProduct.delivery?.agencyId ?? null;

        // A location-limited editor may only MOVE a product to one of their own locations
        // (WP-6): `422 TEAM_LOCATION_UNKNOWN` otherwise. The router already 404'd a product
        // outside their scope, so this only guards the destination.
        const team = teamContextOf(req);
        if (input.delivery && !isAllLocations(team)) {
            assertPickupTargetInScope(team, await resolvePickupTarget(vendorId, team, existingProduct as never, input.delivery as never));
        }

        const product = await productUpdateService.execute(id, vendorId, {
            title: input.title,
            description: input.description,
            descriptionRich: input.descriptionRich,
            categories: categoryRefsFromBody(input),
            tags: input.tags,
            seoTitle: input.seoTitle,
            seoDescription: input.seoDescription,
            fileIds: input.fileIds,
            digitalConfig: input.digitalConfig,
            delivery: input.delivery,
        });

        // If the update broke the active-state invariant (description cleared,
        // delivery agency removed, serviceConfig dropped, …) demote to draft.
        const demoted = await productStatusValidationService.revalidateActiveStatus(id, vendorId);

        // If the product's own delivery-agency override changed, restore the
        // product if it's eligible again and reassign its held/pending order
        // items to the resolved new agency. See handleProductAgencyOverrideChange.
        let agencyFixup: { restored: boolean; status?: string; reassignedCount: number } | null = null;
        if (input.delivery?.agencyId !== undefined && input.delivery.agencyId !== previousAgencyId) {
            agencyFixup = await handleProductAgencyOverrideChange(id, vendorId, previousAgencyId, input.delivery.agencyId);
        }

        const finalProduct = (demoted || agencyFixup?.restored)
            ? (await productRepository.findById(id, vendorId)) ?? product
            : product;
        const detail = await enrichProduct(finalProduct, fileRepository, storageProvider, pickupLocationDetailResolver);

        const message = agencyFixup && agencyFixup.reassignedCount > 0
            ? `Product updated successfully. ${agencyFixup.reassignedCount} pending order item(s) reassigned to the new agency.`
            : 'Product updated successfully';

        // Return response immediately — vectorisation is async and must not block
        res.json({ success: true, data: detail, message });

        // ⚠ The delivery-agency suspension only PAUSED this product in the index; tell it
        // the restored status explicitly. The re-vectorise below does not cover it — it is
        // skipped whenever the body carries `vectorisationEnabled`, and only resubmits an
        // eligible (`active`) product.
        if (agencyFixup?.restored && agencyFixup.status) {
            void vectorisationService.notifyStatusChange(id, agencyFixup.status);
        }

        // Vectorisation side-effect, after response.
        if (input.vectorisationEnabled !== undefined) {
            try {
                const result = await vectorisationService.setEnabled(
                    id,
                    vendorId,
                    input.vectorisationEnabled,
                );
                if (result.outcome === 'enabled' && result.payload) {
                    void vectorisationService.executePreparedVectorisation(id, result.payload);
                } else if (result.outcome === 'disabled') {
                    void vectorisationService.deleteVectorisation(id);
                }
            } catch (err: any) {
                console.error(JSON.stringify({
                    timestamp: new Date().toISOString(),
                    service: 'VendorProductController',
                    level: 'error',
                    message: 'updateProduct: post-response vectorisation toggle failed',
                    productId: id,
                    error: err?.message,
                }));
            }
        } else {
            // Content may have changed — re-vectorise if currently eligible.
            void vectorisationService.vectoriseSingle(product.id);
        }
    });

    /**
     * PATCH /api/vendor/products/:id/status
     * Change product status with validation
     */
    static changeStatus = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        const input = VendorChangeProductStatusSchema.parse(req.body);
        const product = await productRepository.findById(id, vendorId);
        if (!product) throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);
        // Transition gate first (e.g. 'suspended' is a system lock a vendor can't
        // leave; activation only from 'draft'), then target-status requirements.
        productStatusValidationService.assertVendorTransition(product, input.status);
        await productStatusValidationService.validate(product, input.status);

        // ⚠ The plan cap, on the one transition that TAKES a slot back.
        //
        // `archived → draft` is the un-archive edge, and archiving is precisely how a
        // vendor frees a slot when they hit their cap — so without this, the remedy for
        // the limit is also the way around it: archive one, create one, un-archive the
        // first, repeat. Every other vendor transition here moves between two statuses
        // that both occupy a slot (`countActiveByVendor` counts drafts), so the count
        // does not move and no check is owed.
        //
        // Deliberately NOT expressed as an activation blocker in
        // `collectActivationBlockers`: that runs from `revalidateActiveStatus`, which
        // SILENTLY DEMOTES a live product to draft rather than refusing — so an
        // over-quota vendor editing any product would quietly unpublish it. Same trap
        // `agency-storage-stock.rule.ts` documents. The quota refuses at the door.
        if (product.status === 'archived') {
            const slots = await productRepository.countActiveByVendor(vendorId);
            await entitlementService.assertCanAddProduct(vendorId, slots);
        }

        const updatedProduct = await productRepository.update(id, vendorId, { status: input.status });

        // Return response immediately
        res.json({ success: true, data: updatedProduct, message: `Product status changed to ${input.status}` });

        // Fire-and-forget: only metadata change — use the lighter status endpoint
        void vectorisationService.notifyStatusChange(id, input.status);
    });

    /**
     * PATCH /api/vendor/products/:id/default-variant
     * Set the default variant for a product (used for display and pricing)
     */
    static setDefaultVariant = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        const input = SetDefaultVariantSchema.parse(req.body);

        const product = await productRepository.findById(id, vendorId);
        if (!product) throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);

        // Meaningless on a single-variant product — its one variant is always the default.
        assertNotSimpleMode(product, 'choosing a default variant');

        const variant = await variantRepository.findById(input.variantId);
        if (!variant || variant.productId !== id || variant.status !== 'active')
            throw createAppError(ERROR_CODES.CATALOG_VARIANT_NOT_FOUND, 404, 'Variant not found, archived, or does not belong to this product');

        await productRepository.update(id, vendorId, { defaultVariantId: input.variantId });
        res.json({ success: true, message: 'Default variant updated successfully' });
    });

    /**
     * POST /api/vendor/products/:id/duplicate
     * Duplicate product with slug collision prevention
     */
    static duplicateProduct = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;

        // The plan cap. A duplicate lands at `status: 'draft'`, and a draft occupies a
        // catalog slot (`countActiveByVendor`), so this creates one exactly as
        // `POST /products` does — it was simply the only create path that never asked.
        // A vendor at 15/15 could duplicate to 16, 17, 18 indefinitely.
        const slots = await productRepository.countActiveByVendor(vendorId);
        await entitlementService.assertCanAddProduct(vendorId, slots);

        let duplicatedProduct = await productDuplicateService.execute(id, vendorId);

        // A duplicate is born with no pickup. For a location-limited member it starts at their
        // first location (owner decision O-9, WP-6), exactly like a new draft — otherwise the
        // copy would vanish from their list the moment it is made.
        const draftPickup = await draftPickupFor(teamContextOf(req), duplicatedProduct.type);
        if (draftPickup) {
            const delivery = mergeDeliveryConfig(undefined, {
                ...(draftPickup.agencyId ? { agencyId: draftPickup.agencyId } : {}),
                pickupLocation: draftPickup.pickupLocation,
            });
            duplicatedProduct = (await productRepository.update(duplicatedProduct.id, vendorId, { delivery } as never)) ?? duplicatedProduct;
        }

        res.status(201).json({ success: true, data: duplicatedProduct, message: 'Product duplicated successfully' });
    });

    /**
     * DELETE /api/vendor/products/:id
     * Archive product (soft delete)
     */
    static archiveProduct = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        await productArchiveService.execute(id, vendorId);
        res.json({ success: true, message: 'Product archived successfully' });

        // A slot just came free — release the next-oldest quota-suspended product.
        publishCapacityFreed(vendorId);

        // ⚠ The AI-search index must hear about it too. This route (and bulk archive below)
        // used to say nothing, while `PATCH /:id/status` → archived did — so the usual way
        // of archiving left the index calling the product active.
        void vectorisationService.notifyStatusChange(id, 'archived');
    });

    /**
     * DELETE /api/vendor/products/:id/permanent
     * Permanently delete an ARCHIVED product that was never sold — immediately.
     *
     * Body `{ confirm: true }`. Refused with 422 `CATALOG_PRODUCT_DELETE_BLOCKED` and every
     * reason in `details.blockers[]` (see `product-permanent-delete.rule.ts`).
     */
    static deleteProductPermanently = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        PermanentDeleteProductSchema.parse(req.body ?? {});

        const result = await productPermanentDeleteService.execute(id, vendorId);
        res.json({
            success: true,
            data: { productId: result.productId, deletedFileCount: result.releasedFileIds.length },
            message: 'Product deleted permanently',
        });

        // Its files are gone, so storage came free — a quota-blocked file may return.
        publishCapacityFreed(vendorId);
    });

    /**
     * POST /api/vendor/products/bulk/archive
     * Bulk archive products
     */
    static bulkArchive = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const input = BulkArchiveSchema.parse(req.body);
        // Location scope (WP-6): ids outside the member's locations are reported as not found.
        const { inScope, outOfScope } = await splitByScope(req, vendorId, input.productIds);
        const result = withOutOfScope(
            inScope.length > 0 ? await productBulkOperationsService.bulkArchive(inScope, vendorId) : emptyBulkResult(),
            outOfScope,
        );
        res.json({ success: true, data: result, message: `Archived ${result.success} of ${result.total} products` });

        if (result.success > 0) {
            publishCapacityFreed(vendorId);
            void notifyArchived(vendorId, inScope);
        }
    });

    /**
     * POST /api/vendor/products/bulk/status
     * Bulk status change
     */
    static bulkStatusChange = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const input = VendorBulkStatusChangeSchema.parse(req.body);
        // Location scope (WP-6): ids outside the member's locations are reported as not found.
        const { inScope, outOfScope } = await splitByScope(req, vendorId, input.productIds);
        const result = withOutOfScope(
            inScope.length === 0
                ? emptyBulkResult()
                : input.status === 'active'
                    ? await productBulkOperationsService.bulkStatusChangeWithValidation(inScope, vendorId, input.status)
                    : await productBulkOperationsService.bulkStatusChange(inScope, vendorId, input.status),
            outOfScope,
        );

        // Return response immediately
        res.json({ success: true, data: result, message: `Updated ${result.success} of ${result.total} products` });

        // Fire-and-forget: notify vectoriser about each product's new status
        for (const productId of inScope) {
            void vectorisationService.notifyStatusChange(productId, input.status);
        }
    });

    /**
     * GET /api/vendor/products/:id/vectorisation/status
     * Read the current vectorisation snapshot for a product.
     */
    static getVectorisationStatus = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;

        const product = await productRepository.findById(id, vendorId);
        if (!product) throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);

        res.json({
            success: true,
            data: {
                productId: product.id,
                vectorisationEnabled: product.vectorisationEnabled,
                vectorisationStatus: product.vectorisationStatus,
                vectorisedDataId: product.vectorisedDataId,
            },
        });
    });

    /**
     * PATCH /api/vendor/products/:id/vectorisation
     * Body: { enabled: boolean }
     *
     * Consolidated toggle — replaces the previous /enable and /disable routes.
     * Idempotent: sending the current state returns 200 with a no-op message.
     * For an enable that produces a payload, responds 202 and fires the upstream
     * vectoriser call after the response. For a disable, responds 202 and fires
     * the upstream delete after the response.
     */
    static setVectorisation = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;
        const { enabled } = SetVectorisationSchema.parse(req.body);

        const { outcome, state, payload } = await vectorisationService.setEnabled(
            id,
            vendorId,
            enabled,
        );

        if (outcome === 'noop') {
            res.json({
                success: true,
                data: { productId: id, ...state },
                message: `Vectorisation is already ${enabled ? 'enabled' : 'disabled'}.`,
            });
            return;
        }

        if (outcome === 'ineligible') {
            res.json({
                success: true,
                data: { productId: id, ...state },
                message:
                    'Product is not eligible for vectorisation. Vectorisation has been disabled — make the product active and ensure it has a title, description, and category, then re-enable.',
            });
            return;
        }

        res.status(202).json({
            success: true,
            data: { productId: id, ...state },
            message: outcome === 'enabled'
                ? 'Vectorisation enabled. The vectoriser is being called in the background.'
                : 'Vectorisation disabled. External cleanup is running in the background.',
        });

        if (outcome === 'enabled' && payload) {
            void vectorisationService.executePreparedVectorisation(id, payload);
        } else if (outcome === 'disabled') {
            void vectorisationService.deleteVectorisation(id);
        }
    });

    /**
     * POST /api/vendor/products/:id/vectorisation/retry
     *
     * Resubmit the full product payload to the vectoriser. Typically used after
     * a 'failed' status. The product must already be opted in.
     *
     * Flow:
     *  1. prepareForVectorisation runs the eligibility check + sets 'pending' +
     *     builds the payload. On ineligibility it disables vectorisation and
     *     returns a null payload.
     *  2. If no payload: return 422 — the retry can't proceed.
     *  3. Otherwise respond 202 with accurate state, then fire-and-forget the
     *     external call.
     */
    static retryVectorisation = asyncHandler(async (req: Request, res: Response) => {
        const vendorId = req.auth!.role_entity._id.toString();
        const { id } = req.params;

        const product = await productRepository.findById(id, vendorId);
        if (!product) throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);

        const { payload, state } = await vectorisationService.prepareForVectorisation(id);

        if (!payload) {
            // prepareForVectorisation has already flipped vectorisationEnabled=false
            // (and reset status) if the product was ineligible — the state object
            // reflects the post-prep DB row.
            throw createAppError(
                ERROR_CODES.CATALOG_PRODUCT_VECTORISATION_NOT_ELIGIBLE,
                422,
                'Product is not eligible for vectorisation. Vectorisation has been disabled — ensure the product is active and has a title, description, and category, then re-enable vectorisation.',
                { state },
            );
        }

        res.status(202).json({
            success: true,
            data: { productId: id, ...state },
            message: 'Retry scheduled. The vectoriser is being called in the background.',
        });

        void vectorisationService.executePreparedVectorisation(id, payload);
    });

    /**
     * POST /api/internal/admin/dev-tools/catalogue/vectorise
     * Admin: Trigger bulk vectorisation for a list of product IDs.
     *
     * ⚠ Routed at `dev-tools/admin-dev-tools.routes.ts:278`. This header named
     * `POST /api/admin/products/bulk-vectorise` until 2026-09-07 — a mount deleted at the
     * Phase 5 cutover, when every public `/api/admin/*` router went.
     *
     * Body: { productIds?: string[] }
     *   - Omit productIds (or pass an empty array) to vectorise ALL eligible products
     *     across all vendors (use with caution on large catalogues).
     *
     * This endpoint AWAITS the SUBMISSION and returns a summary of it.
     *
     * ⚠ It does NOT wait for the products to be indexed, and cannot: the
     * vectoriser answers 202 and reports each product's outcome minutes later on
     * `POST /api/internal/vectoriser/callback`. `accepted` therefore means "taken
     * on, now pending", not "in the index" — which is why the field is no longer
     * called `succeeded`. `failed` is still final: those never started.
     */
    static bulkVectorise = asyncHandler(async (req: Request, res: Response) => {
        const input = BulkVectoriseSchema.parse(req.body);

        let productIds: string[];

        if (input.productIds && input.productIds.length > 0) {
            productIds = input.productIds;
        } else {
            // No IDs provided — find all active, vectorisation-enabled, non-completed products
            const { ProductModel } = await import('../models/product.model');
            const docs = await ProductModel.find({
                status: 'active',
                vectorisationEnabled: true,
                vectorisationStatus: { $in: ['not_started', 'pending', 'failed'] },
                deletedAt: null,
            }).select('_id').lean();
            productIds = docs.map((d: any) => d._id.toString());
        }

        const result = await vectorisationService.vectoriseBulk(productIds);

        res.json({
            success: true,
            data: result,
            message:
                `Vectorisation submitted: ${result.accepted} accepted, ${result.failed} rejected `
                + `out of ${result.total} total. Accepted products are pending — their outcome `
                + `arrives on the vectoriser callback.`,
        });
    });
}

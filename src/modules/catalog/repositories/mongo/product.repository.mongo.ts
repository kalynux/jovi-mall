import { FilterQuery, Types } from 'mongoose';
import { BaseRepository, Page, PaginationOptions, RepositoryOptions } from '../../../../core/repositories/base.repository';
import { IProduct, ProductModel, ProductVariantModel } from '../../models';
import { IProductRepository, AgencyStoredVariant, DeliverableProductFilters } from '../interfaces/product.repository.interface';
import { COLLECTIONS } from '../../../../core/database/collections';
import { Product, ProductMapper } from '../mappers/product.mapper';
import { ProductListProjection } from '../../read-models/product-detail.read-model';
import { ProductStatus, ProductSuspensionReason, ProductType } from '../../models/product.model';
import { buildSearchRegex } from '../../../../core/utils/regex.util';

export class ProductRepositoryMongo extends BaseRepository<IProduct, Product> implements IProductRepository {
  constructor() {
    super(ProductModel, new ProductMapper());
  }

  async create(product: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>, options?: RepositoryOptions): Promise<Product> {
    // Override create to handle the Omit type if necessary, or just cast.
    // BaseRepository.create expects DomainT. 
    // We can just pass the partial object if the mapper handles it or constructs persistence correctly.
    // simpler:
    const persistence = {
      ...product,
      // defaults
    } as any;

    const [doc] = await this.model.create([persistence], options?.session ? { session: options.session } : {});
    return this.mapper.toDomain(doc);
  }

  // @ts-expect-error - Intentionally overriding with vendor-scoped version
  async findById(id: string, vendorId: string, options?: RepositoryOptions): Promise<Product | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    // Use protected findOne from base, not protected findById
    return this.findOne({ _id: id, vendorId: vendorId as any }, options);
  }

  async findByIdUnscoped(id: string, options?: RepositoryOptions): Promise<Product | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    return this.findOne({ _id: id }, options);
  }

  async findBySlug(slug: string, vendorId: string, options?: RepositoryOptions): Promise<Product | null> {
    return this.findOne({ slug, vendorId: vendorId as any }, options);
  }

  async findByVendor(vendorId: string, pagination: PaginationOptions, options?: RepositoryOptions): Promise<Page<Product>> {
    return this.paginate({ vendorId: vendorId as any }, pagination, options);
  }

  async findByStatus(status: string, vendorId: string, pagination: PaginationOptions, options?: RepositoryOptions): Promise<Page<Product>> {
    return this.paginate({ status, vendorId: vendorId as any }, pagination, options);
  }

  async existsBySlug(slug: string, vendorId: string, options?: RepositoryOptions): Promise<boolean> {
    const doc = await this.model.exists({ slug, vendorId, deletedAt: null });
    return !!doc;
  }

  /**
   * Count the catalog slots a vendor currently occupies, for plan-limit enforcement.
   * A slot is any non-archived, non-deleted product — `draft` included, because a
   * draft is a listing the vendor is building and the plan is what says how many they
   * may hold.
   *
   * ⚠ **Products suspended by the plan-quota sweep are EXCLUDED, and that exclusion is
   * what makes the whole feature converge.** A `suspended` product is otherwise counted
   * (it is still the vendor's catalog, temporarily off sale), so if quota-suspended ones
   * counted too, suspending a product would never reduce the number the sweep is trying
   * to reduce — it would suspend the entire catalog and still report the vendor over
   * cap, forever. Quota suspension is precisely the act of *giving up* a slot.
   *
   * The four other suspension reasons keep their slot deliberately: a listing off sale
   * because its delivery agency vanished, or because an administrator took it down, is
   * still occupying room in the plan the vendor is paying for, and freeing that room
   * would let a downgrade quietly go unnoticed.
   *
   * @see modules/plan-quota/domain/services/plan-quota-enforcement.service.ts
   */
  async countActiveByVendor(vendorId: string, options?: RepositoryOptions): Promise<number> {
    return this.model.countDocuments(this.quotaSlotFilter(vendorId)).session(options?.session ?? null);
  }

  /**
   * The one definition of "occupies a catalog slot", shared by the count above and the
   * ordered listing below so the sweep can never disagree with the gate about which
   * products it is choosing between.
   */
  private quotaSlotFilter(vendorId: string): FilterQuery<IProduct> {
    return {
      vendorId,
      deletedAt: null,
      status: { $ne: 'archived' },
      'suspension.reason': { $ne: 'plan_quota_exceeded' },
    } as FilterQuery<IProduct>;
  }

  /**
   * Every product that occupies (or would occupy) a catalog slot, **oldest first** —
   * the ordering the plan-quota sweep suspends and restores along.
   *
   * Includes the quota-suspended ones, unlike `countActiveByVendor`: the sweep needs to
   * see the whole candidate set to decide which of them now fit. It is the *count* that
   * must exclude them, not the listing.
   *
   * ⚠ **`createdAt` ASC then `_id` ASC, and the tie-break is not decoration.** A bulk
   * upload writes several products inside the same millisecond, and Mongo's sort is not
   * stable across calls — without `_id` the cutoff would fall in a different place on
   * consecutive runs and the sweep would suspend and restore the same product forever.
   */
  async listQuotaSlotsOldestFirst(vendorId: string, options?: RepositoryOptions): Promise<
    Array<{ id: string; status: ProductStatus; createdAt: Date; suspensionReason: ProductSuspensionReason | null }>
  > {
    const docs = await this.model
      .find({
        vendorId,
        deletedAt: null,
        status: { $ne: 'archived' },
      })
      .select('status createdAt suspension.reason')
      .sort({ createdAt: 1, _id: 1 })
      .session(options?.session ?? null)
      .lean()
      .exec();

    return (docs as any[]).map((d) => ({
      id: d._id.toString(),
      status: d.status as ProductStatus,
      createdAt: d.createdAt as Date,
      suspensionReason: (d.suspension?.reason ?? null) as ProductSuspensionReason | null,
    }));
  }

  async update(id: string, vendorId: string, updates: Partial<Product>, options?: RepositoryOptions): Promise<Product | null> {
    if (!Types.ObjectId.isValid(id)) return null;

    // Invariant: `suspension` only carries meaning while status === 'suspended'
    // (see product.model.ts). Any status write that leaves 'suspended' — vendor
    // manual reactivation via PATCH /:id/status, bulk activate, system restore —
    // must drop the snapshot, or a stale one lingers on an active/draft product.
    const set: Partial<Product> = { ...updates };
    if (updates.status && updates.status !== 'suspended' && updates.suspension === undefined) {
      set.suspension = null;
    }

    const query = this.model.findOneAndUpdate(
      { _id: id, vendorId, deletedAt: null },
      { $set: set },
      { new: true, session: options?.session }
    );

    const doc = await query.exec();
    return doc ? this.mapper.toDomain(doc) : null;
  }

  // @ts-expect-error - Intentionally overriding with vendor-scoped version  
  async softDelete(id: string, vendorId: string, options?: RepositoryOptions, purgeAt?: Date): Promise<void> {
    if (!Types.ObjectId.isValid(id)) return;

    // Override base softDelete to enforce vendor scope and set purgeAt
    await this.model.updateOne(
      { _id: id, vendorId, deletedAt: null },
      {
        deletedAt: new Date(),
        ...(purgeAt && { purgeAt })
      },
      options?.session ? { session: options.session } : {}
    ).exec();
  }

  // @ts-expect-error - Intentionally overriding with vendor-scoped version
  async restore(id: string, vendorId: string, options?: RepositoryOptions): Promise<void> {
    if (!Types.ObjectId.isValid(id)) return;

    // Override base restore to enforce vendor scope and clear purgeAt
    await this.model.updateOne(
      { _id: id, vendorId, deletedAt: { $ne: null } },
      {
        deletedAt: null,
        purgeAt: null
      },
      options?.session ? { session: options.session } : {}
    ).exec();
  }

  /**
   * Advanced search and filter with sorting support
   */
  async searchAndFilter(
    vendorId: string,
    filters: {
      type?: string;
      status?: string;
      searchQuery?: string;
    },
    pagination: PaginationOptions,
    sort?: {
      sortBy: 'createdAt' | 'updatedAt' | 'title';
      sortOrder: 'asc' | 'desc';
    },
    options?: RepositoryOptions
  ): Promise<Page<Product>> {
    const query: FilterQuery<IProduct> = {
      vendorId: vendorId as any,
      deletedAt: null,
    };

    // Type filter
    if (filters.type) {
      query.type = filters.type as any;
    }

    // Status filter
    if (filters.status) {
      query.status = filters.status as any;
    }

    /**
     * Text search on title and description.
     *
     * ⚠ Fixed 2026-09-09 (DOC-PROGRAM close-out § 6, item 1). Both fields read
     * `{ $regex: filters.searchQuery, $options: 'i' }` — the caller's raw string
     * compiled as a pattern. Two problems, not one: a term containing regex
     * metacharacters silently matches the wrong products, and a crafted one
     * (`(a+)+$` and friends) is a ReDoS against a vendor-authenticated endpoint.
     *
     * ESLint does not catch this. The repository-wide ban is on `new RegExp()`,
     * and a STRING handed to `$regex` is compiled by the driver instead — same
     * pattern, no lint rule in its path. `core/utils/regex.util.ts` says every
     * query string must pass through `escapeRegex` for exactly this reason, and
     * `orders/vendor-order.repository.ts:80-92` is the precedent already fixed.
     */
    if (filters.searchQuery) {
      const term = buildSearchRegex(filters.searchQuery);
      query.$or = [{ title: term }, { description: term }];
    }

    // Build sort object
    const sortObj: any = {};
    if (sort) {
      sortObj[sort.sortBy] = sort.sortOrder === 'asc' ? 1 : -1;
    } else {
      // Default sort: newest first
      sortObj.createdAt = -1;
    }

    // Pass sort via pagination options
    const paginationWithSort: PaginationOptions = {
      ...pagination,
      sort: sortObj,
    };

    return this.paginate(query, paginationWithSort, options);
  }

  /**
   * List-view projection for the vendor products grid/list UI.
   * Projects only the fields the UI needs and runs lean — no domain mapping.
   */
  async searchListView(
    vendorId: string,
    filters: {
      type?: string;
      status?: string;
      excludeStatuses?: string[];
      searchQuery?: string;
      scope?: Record<string, unknown>;
    },
    pagination: PaginationOptions,
    sort?: {
      sortBy: 'createdAt' | 'updatedAt' | 'title';
      sortOrder: 'asc' | 'desc';
    },
    options?: RepositoryOptions
  ): Promise<Page<ProductListProjection>> {
    const query: FilterQuery<IProduct> = {
      vendorId: vendorId as any,
      deletedAt: null,
    };

    if (filters.type) query.type = filters.type as any;
    // `status` and `excludeStatuses` combine (status = X AND status NOT IN [...]). Both go into
    // the ONE query the count and the page share, so `total` / `totalPages` and the page size
    // reflect the exclusion — post-filtering would return short pages with inflated totals.
    const statusCondition: Record<string, unknown> = {};
    if (filters.status) statusCondition.$eq = filters.status;
    if (filters.excludeStatuses?.length) statusCondition.$nin = filters.excludeStatuses;
    if (Object.keys(statusCondition).length > 0) query.status = statusCondition as any;
    // Escaped for the same reason as `searchAndFilter` above — see that comment.
    if (filters.searchQuery) {
      const term = buildSearchRegex(filters.searchQuery);
      query.$or = [{ title: term }, { description: term }];
    }
    // Team location scope (WP-6) — under `$and` so it never clobbers the search `$or`.
    if (filters.scope && Object.keys(filters.scope).length > 0) {
      query.$and = [filters.scope as FilterQuery<IProduct>];
    }

    const sortObj: Record<string, 1 | -1> = sort
      ? { [sort.sortBy]: sort.sortOrder === 'asc' ? 1 : -1 }
      : { createdAt: -1 };

    const { page, limit } = pagination;
    const skip = (page - 1) * limit;

    const countQuery = this.model.countDocuments(query);
    const findQuery = this.model
      .find(query)
      .select('_id title type status mode categoryIds hasVariants vectorisationEnabled vectorisationStatus fileIds defaultVariantId')
      .sort(sortObj)
      .skip(skip)
      .limit(limit)
      .lean();

    if (options?.session) {
      countQuery.session(options.session);
      findQuery.session(options.session);
    }

    const [total, docs] = await Promise.all([countQuery.exec(), findQuery.exec()]);

    const data: ProductListProjection[] = (docs as any[]).map((doc) => ({
      id: doc._id.toString(),
      title: doc.title,
      type: doc.type,
      status: doc.status,
      // Same legacy coercion as ProductMapper.toDomain — this projection is lean
      // and bypasses the mapper entirely.
      mode: doc.mode ?? 'advanced',
      categoryIds: Array.isArray(doc.categoryIds) ? doc.categoryIds.map((id: any) => id.toString()) : [],
      hasVariants: doc.hasVariants ?? false,
      vectorisationEnabled: doc.vectorisationEnabled ?? false,
      vectorisationStatus: doc.vectorisationStatus ?? 'not_started',
      fileIds: Array.isArray(doc.fileIds)
        ? doc.fileIds.map((id: any) => id.toString())
        : [],
      defaultVariantId: doc.defaultVariantId ? doc.defaultVariantId.toString() : null,
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Bulk update product status
   * Returns number of updated products
   */
  async bulkUpdateStatus(
    productIds: string[],
    vendorId: string,
    status: string,
    allowedFromStatuses?: ProductStatus[],
    options?: RepositoryOptions
  ): Promise<number> {
    const validIds = productIds.filter(id => Types.ObjectId.isValid(id));

    if (validIds.length === 0) return 0;

    const result = await this.model.updateMany(
      {
        _id: { $in: validIds.map(id => new Types.ObjectId(id)) },
        vendorId: vendorId as any,
        deletedAt: null,
        // Caller-supplied transition constraint (e.g. vendors can't move a
        // 'suspended' product — that status is a system lock). Ineligible
        // products are skipped, not errored.
        ...(allowedFromStatuses && { status: { $in: allowedFromStatuses } }),
      },
      {
        // Same invariant as update(): leaving 'suspended' drops the suspension snapshot.
        $set: { status, updatedAt: new Date(), ...(status !== 'suspended' && { suspension: null }) },
      },
      options?.session ? { session: options.session } : {}
    ).exec();

    return result.modifiedCount;
  }

  /**
   * Bulk archive products (set status to 'archived')
   * Returns number of archived products
   */
  async bulkArchive(
    productIds: string[],
    vendorId: string,
    options?: RepositoryOptions
  ): Promise<number> {
    const validIds = productIds.filter(id => Types.ObjectId.isValid(id));

    if (validIds.length === 0) return 0;

    const result = await this.model.updateMany(
      {
        _id: { $in: validIds.map(id => new Types.ObjectId(id)) },
        vendorId: vendorId as any,
        deletedAt: null,
        // Mirror of ProductArchiveService's single-product rule: only draft and
        // active products are archivable — 'suspended' is a system lock a vendor
        // can't route around via bulk, and re-archiving archived is pointless.
        status: { $in: ['draft', 'active'] },
      },
      {
        $set: { status: 'archived', updatedAt: new Date() },
      },
      options?.session ? { session: options.session } : {}
    ).exec();

    return result.modifiedCount;
  }

  /**
   * Suspend all of a vendor's currently-ACTIVE physical products, capturing each
   * product's own current status via an aggregation-pipeline update so it can be
   * restored to that exact status later.
   *
   * Only 'active' products are suspended: a draft/archived/pending_review product
   * can never reach 'active' without passing the activation gate
   * (ProductStatusValidationService requires an active default agency + active
   * connection), so suspending it adds nothing — and would needlessly lock the
   * vendor out of editing it while the agency problem lasts.
   *
   * ⚠ A product mid-vectorisation (`vectorisationStatus: 'pending'`) IS suspended.
   * All three suspend primitives used to skip it, on the belief that a completing job
   * writes `status: 'active'` and would undo the suspension. It writes no status at
   * all (see `suspendProductsForQuota`), so the skip only ever left such a product on
   * sale through the whole outage, with nothing to retry it. The one real hazard —
   * the job's index entry describing the product as active — is corrected when its
   * callback lands (`VectorisationService.applyCallbackReport`).
   */
  async suspendVendorPhysicalProducts(
    vendorId: string,
    reason: ProductSuspensionReason,
    options?: RepositoryOptions,
  ): Promise<string[]> {
    const sessionOpt = options?.session ? { session: options.session } : {};
    const filter: FilterQuery<IProduct> = {
      vendorId: vendorId as any,
      type: 'physical',
      status: 'active',
      deletedAt: null,
    };

    const docs = await this.model.find(filter, { _id: 1 }, sessionOpt).lean();
    if (docs.length === 0) return [];

    const ids = docs.map(d => d._id);
    await this.model.updateMany(
      { _id: { $in: ids } },
      [
        {
          $set: {
            suspension: { reason, previousStatus: '$status', suspendedAt: '$$NOW' },
            status: 'suspended',
            updatedAt: '$$NOW',
          },
        },
      ] as any,
      sessionOpt,
    ).exec();

    return ids.map(id => id.toString());
  }

  /**
   * Suspend all of a vendor's currently-ACTIVE products, of EVERY type.
   *
   * The type filter is the only difference from `suspendVendorPhysicalProducts`, and
   * it is the point: that sweep answers a broken delivery agency, which can only
   * affect something that ships, while this one answers the vendor being suspended —
   * where a digital download and a bookable service must stop selling exactly as a
   * parcel does.
   *
   * Only `active` products are swept, for the reason above. A product mid-vectorisation
   * is swept too — see `suspendVendorPhysicalProducts` for why the old `pending`
   * exclusion was wrong.
   */
  async suspendAllVendorProducts(
    vendorId: string,
    reason: ProductSuspensionReason,
    options?: RepositoryOptions,
  ): Promise<string[]> {
    const sessionOpt = options?.session ? { session: options.session } : {};
    const filter: FilterQuery<IProduct> = {
      vendorId: vendorId as any,
      status: 'active',
      deletedAt: null,
    };

    const docs = await this.model.find(filter, { _id: 1 }, sessionOpt).lean();
    if (docs.length === 0) return [];

    const ids = docs.map(d => d._id);
    await this.model.updateMany(
      { _id: { $in: ids } },
      [
        {
          $set: {
            suspension: { reason, previousStatus: '$status', suspendedAt: '$$NOW' },
            status: 'suspended',
            updatedAt: '$$NOW',
          },
        },
      ] as any,
      sessionOpt,
    ).exec();

    return ids.map(id => id.toString());
  }

  /**
   * Suspend a single product (no-op unless currently 'active' — see
   * suspendVendorPhysicalProducts for why non-active statuses are left alone),
   * capturing its current status. Returns whether it was suspended.
   *
   * `types` defaults to `['physical']` so every pre-existing caller keeps its exact
   * meaning; an administrator's `platform_oversight` takedown passes all three.
   */
  async suspendProduct(
    productId: string,
    vendorId: string,
    reason: ProductSuspensionReason,
    options?: RepositoryOptions,
    actor?: { agencyId?: string; note?: string | null },
    types: ProductType[] = ['physical'],
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(productId)) return false;
    const sessionOpt = options?.session ? { session: options.session } : {};

    const suspension: Record<string, unknown> = {
      reason,
      previousStatus: '$status',
      suspendedAt: '$$NOW',
    };
    if (actor) {
      // Absent for an administrator's takedown: there is no agency, and the id is an
      // authorisation predicate rather than provenance. What authorises the way back
      // out of `platform_oversight` is the reason itself — only the admin endpoint
      // lifts it — and who did it is the wi-admin audit row.
      if (actor.agencyId) suspension.suspendedByAgencyId = new Types.ObjectId(actor.agencyId);
      // `$literal` because this is an aggregation-pipeline update, where a plain
      // string beginning with `$` is read as a FIELD PATH. A note like
      // "$40 000 storage unpaid" would otherwise resolve to a missing field and
      // silently store nothing.
      suspension.note = { $literal: actor.note ?? null };
    }

    const result = await this.model.updateOne(
      {
        _id: productId,
        vendorId: vendorId as any,
        type: { $in: types },
        status: 'active',
        deletedAt: null,
        // No `vectorisationStatus: { $ne: 'pending' }` — see suspendVendorPhysicalProducts.
      },
      [
        {
          $set: {
            suspension,
            status: 'suspended',
            updatedAt: '$$NOW',
          },
        },
      ] as any,
      sessionOpt,
    ).exec();

    return result.modifiedCount > 0;
  }

  /**
   * Suspend the named products for `plan_quota_exceeded`, capturing each one's current
   * status so the upgrade can put it back exactly where it was.
   *
   * ── Why this cannot reuse `suspendProduct` ────────────────────────────────────
   * Every other suspend primitive here compare-and-sets on `status: 'active'`, on the
   * sound argument that a draft cannot be on sale so suspending it achieves nothing.
   * The plan quota is the one rule where that argument is false: a **draft occupies a
   * catalog slot** (`countActiveByVendor`), so a vendor whose overflow is all drafts
   * would be permanently over cap with nothing suspendable and no way back except
   * archiving. This one therefore takes any non-archived status.
   *
   * It carries no `vectorisationStatus: { $ne: 'pending' }` exclusion, and since
   * 2026-09-27 neither do the other three. That exclusion existed because a completing
   * vectorisation job was believed to write `status: 'active'` and would silently undo
   * the suspension; `VectorisationService` in fact writes no status at all. The quota
   * is a billing fact rather than a race — an in-flight job must not buy a vendor a
   * free slot — and `require-product-editable.middleware.ts` already keeps the
   * *vendor* out while a job runs.
   *
   * Returns the ids actually moved, which is what the caller stamps on the state row.
   */
  async suspendProductsForQuota(
    vendorId: string,
    productIds: string[],
    options?: RepositoryOptions,
  ): Promise<string[]> {
    const ids = productIds.filter(id => Types.ObjectId.isValid(id)).map(id => new Types.ObjectId(id));
    if (ids.length === 0) return [];
    const sessionOpt = options?.session ? { session: options.session } : {};

    await this.model.updateMany(
      {
        _id: { $in: ids },
        vendorId: vendorId as any,
        deletedAt: null,
        status: { $nin: ['archived', 'suspended'] },
      },
      [
        {
          $set: {
            suspension: {
              reason: 'plan_quota_exceeded',
              previousStatus: '$status',
              suspendedAt: '$$NOW',
            },
            status: 'suspended',
            updatedAt: '$$NOW',
          },
        },
      ] as any,
      sessionOpt,
    ).exec();

    // Re-read rather than trusting modifiedCount: the caller needs the ids, and a
    // concurrent archive between the plan and the write must not be reported as suspended.
    const moved = await this.model
      .find(
        { _id: { $in: ids }, status: 'suspended', 'suspension.reason': 'plan_quota_exceeded' },
        { _id: 1 },
        sessionOpt,
      )
      .lean();
    return (moved as any[]).map(d => d._id.toString());
  }

  /**
   * Lift a `plan_quota_exceeded` suspension, putting the product back at `targetStatus`
   * — which the caller resolves from the stored `suspension.previousStatus`, after
   * re-running the activation gate.
   *
   * ⚠ **The filter pins `suspension.reason`, and that is the disjointness rule in
   * force.** Room reappearing in a plan says nothing about a listing an administrator
   * took down or an agency froze for unpaid storage; without this predicate an upgrade
   * would quietly republish both. Same shape as `DELIVERY_AGENCY_REASONS` scoping.
   *
   * `suspension: null` is passed explicitly even though `update()` would infer it, so
   * this write does not depend on that inference staying true.
   */
  async restoreProductFromQuota(
    productId: string,
    vendorId: string,
    targetStatus: Exclude<ProductStatus, 'suspended'>,
    options?: RepositoryOptions,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(productId)) return false;
    const sessionOpt = options?.session ? { session: options.session } : {};

    const result = await this.model.updateOne(
      {
        _id: productId,
        vendorId: vendorId as any,
        status: 'suspended',
        'suspension.reason': 'plan_quota_exceeded',
        deletedAt: null,
      },
      { $set: { status: targetStatus, suspension: null, updatedAt: new Date() } },
      sessionOpt,
    ).exec();

    return result.modifiedCount > 0;
  }

  /**
   * Find a vendor's physical products currently suspended for any of the given
   * reasons. Restoration is validated by the caller, not blind — see
   * ProductDeliveryAgencySuspensionService.
   */
  async findSuspendedByVendorAndReasons(
    vendorId: string,
    reasons: ProductSuspensionReason[],
    options?: RepositoryOptions,
    types: ProductType[] = ['physical'],
  ): Promise<Product[]> {
    const sessionOpt = options?.session ? { session: options.session } : {};
    const filter: FilterQuery<IProduct> = {
      vendorId: vendorId as any,
      type: { $in: types },
      status: 'suspended',
      'suspension.reason': { $in: reasons },
      deletedAt: null,
    };

    const query = this.model.find(filter);
    if (sessionOpt.session) query.session(sessionOpt.session);
    const docs = await query.exec();
    return docs.map(doc => this.mapper.toDomain(doc));
  }

  /**
   * Find physical products, across ANY vendor, whose OWN delivery.agencyId override
   * points at the given agency.
   */
  async findPhysicalByOwnDeliveryAgency(
    agencyId: string,
    options?: RepositoryOptions,
  ): Promise<Product[]> {
    if (!Types.ObjectId.isValid(agencyId)) return [];
    const filter: FilterQuery<IProduct> = {
      type: 'physical',
      'delivery.agency_id': agencyId as any,
      deletedAt: null,
    };

    const query = this.model.find(filter);
    if (options?.session) query.session(options.session);
    const docs = await query.exec();
    return docs.map(doc => this.mapper.toDomain(doc));
  }

  /**
   * Per-address product counts for the given vendor (see interface doc).
   */
  async countPhysicalByVendorAndPickupAddresses(
    vendorId: string,
    addressIds: string[],
    options?: RepositoryOptions,
  ): Promise<Record<string, number>> {
    if (addressIds.length === 0) return {};

    const aggregation = this.model.aggregate<{ _id: Types.ObjectId; count: number }>([
      {
        $match: {
          vendorId: new Types.ObjectId(vendorId),
          type: 'physical',
          deletedAt: null,
          'delivery.pickup_location.source': 'vendor_address',
          'delivery.pickup_location.vendor_address_id': { $in: addressIds.map(id => new Types.ObjectId(id)) },
        },
      },
      { $group: { _id: '$delivery.pickup_location.vendor_address_id', count: { $sum: 1 } } },
    ]);
    if (options?.session) aggregation.session(options.session);
    const rows = await aggregation.exec();

    const result: Record<string, number> = {};
    for (const row of rows) result[row._id.toString()] = row.count;
    return result;
  }

  /** See IProductRepository.findAgencyStoredVariants. */
  async findAgencyStoredVariants(
    agencyId: string,
    options?: RepositoryOptions,
  ): Promise<AgencyStoredVariant[]> {
    if (!Types.ObjectId.isValid(agencyId)) return [];
    const agencyOid = new Types.ObjectId(agencyId);

    const aggregation = this.model.aggregate<{
      vendorId: Types.ObjectId;
      productId: Types.ObjectId;
      variantId: Types.ObjectId;
      agencyAddressId: Types.ObjectId | null;
    }>([
      // Narrow on the product's own fields first — this is the indexed part.
      //
      // `agency_storage_suspended` products stay in the roster on purpose: that
      // suspension is the AGENCY's own act, and sweeping its rows would delete the
      // row the unsuspend button lives on. Every other suspension reason means the
      // product stopped being warehoused here, so those are excluded and swept.
      {
        $match: {
          type: 'physical',
          deletedAt: null,
          'delivery.pickup_location.source': 'agency_storage',
          $or: [
            { status: 'active' },
            { status: 'suspended', 'suspension.reason': 'agency_storage_suspended' },
          ],
        },
      },
      // The vendor is needed ONLY for the default-agency fallback below.
      {
        $lookup: {
          from: COLLECTIONS.VENDOR,
          localField: 'vendorId',
          foreignField: '_id',
          as: 'vendor',
        },
      },
      { $unwind: { path: '$vendor', preserveNullAndEmptyArrays: false } },
      // "Which agency actually fulfils this?" — the product's own override wins,
      // else the vendor's default. Same order as ProductStatusValidationService's
      // activation gate and order.service.ts's checkout resolution. Expressed
      // here rather than in JS so the whole roster is one round trip; note
      // `{ 'delivery.agency_id': null }` matches an ABSENT field too, which is
      // what a product with no override actually has.
      {
        $match: {
          $or: [
            { 'delivery.agency_id': agencyOid },
            { 'delivery.agency_id': null, 'vendor.default_delivery_agency_id': agencyOid },
          ],
        },
      },
      // Stock lives on the variant, so the roster is per variant, not per product.
      {
        $lookup: {
          from: COLLECTIONS.PRODUCT_VARIANT,
          let: { pid: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$productId', '$$pid'] },
                status: 'active',
                deletedAt: null,
              },
            },
            { $project: { _id: 1 } },
          ],
          as: 'variants',
        },
      },
      { $unwind: { path: '$variants', preserveNullAndEmptyArrays: false } },
      {
        $project: {
          _id: 0,
          vendorId: '$vendorId',
          productId: '$_id',
          variantId: '$variants._id',
          // Passed through RAW — resolving a dangling id is the caller's call.
          agencyAddressId: { $ifNull: ['$delivery.pickup_location.agency_address_id', null] },
        },
      },
    ]);
    if (options?.session) aggregation.session(options.session);
    const rows = await aggregation.exec();

    return rows.map(r => ({
      vendorId: r.vendorId.toString(),
      productId: r.productId.toString(),
      variantId: r.variantId.toString(),
      agencyAddressId: r.agencyAddressId ? r.agencyAddressId.toString() : null,
    }));
  }

  /**
   * Find a single vendor's physical products whose OWN delivery.agencyId override
   * points at the given agency — scoped version of findPhysicalByOwnDeliveryAgency,
   * used by the agency-connections pause/reapprove cascade (see interface doc).
   */
  async findPhysicalByVendorAndOwnDeliveryAgency(
    vendorId: string,
    agencyId: string,
    options?: RepositoryOptions,
  ): Promise<Product[]> {
    if (!Types.ObjectId.isValid(agencyId)) return [];
    const filter: FilterQuery<IProduct> = {
      vendorId: vendorId as any,
      type: 'physical',
      'delivery.agency_id': agencyId as any,
      deletedAt: null,
    };

    const query = this.model.find(filter);
    if (options?.session) query.session(options.session);
    const docs = await query.exec();
    return docs.map(doc => this.mapper.toDomain(doc));
  }

  /**
   * An agency's "products I'm set up to deliver" view (requirement #8) —
   * combined: physical products with an explicit `delivery.agencyId` override to
   * this agency, OR belonging to a vendor whose `default_delivery_agency_id` is
   * this agency AND that don't have their own override (which would take
   * precedence over the vendor default at order time). `vendorIdsUsingAsDefault`
   * is resolved by the caller via VendorRepository.findVendorIdsByDefaultAgency —
   * kept out of this repository to avoid a cross-module repo dependency.
   */
  async findByEffectiveDeliveryAgency(
    agencyId: string,
    vendorIdsUsingAsDefault: string[],
    pagination: PaginationOptions,
    options?: RepositoryOptions,
    filters: DeliverableProductFilters = {},
  ): Promise<Page<Product>> {
    const empty = { data: [], meta: { total: 0, page: pagination.page, limit: pagination.limit, pages: 0 } };
    if (!Types.ObjectId.isValid(agencyId)) return empty;

    const vendorObjIds = vendorIdsUsingAsDefault.filter(id => Types.ObjectId.isValid(id));

    // The two ways a product reaches this agency. `source` picks one of them; it must
    // never be expressed as "delivery.agency_id is null" alone, because a vendor that
    // defaults to us can still override ONE product to another agency, and that
    // product is not ours to deliver.
    const ownOverride: FilterQuery<IProduct> = { 'delivery.agency_id': agencyId as any };
    const vendorDefault: FilterQuery<IProduct> | null = vendorObjIds.length > 0
      ? { vendorId: { $in: vendorObjIds as any[] }, 'delivery.agency_id': null }
      : null;

    const sourceArms = filters.source === 'own_override'
      ? [ownOverride]
      : filters.source === 'vendor_default'
        ? (vendorDefault ? [vendorDefault] : [])
        : [ownOverride, ...(vendorDefault ? [vendorDefault] : [])];
    if (sourceArms.length === 0) return empty;

    const base: FilterQuery<IProduct> = { type: 'physical', $or: sourceArms };
    const and: FilterQuery<IProduct>[] = [base];

    if (filters.status) and.push({ status: filters.status });
    if (filters.categoryId) and.push({ categoryIds: new Types.ObjectId(filters.categoryId) as any });
    if (filters.vendorId) and.push({ vendorId: new Types.ObjectId(filters.vendorId) as any });

    if (filters.search) {
      const { regex, vendorIds, categoryIds } = filters.search;

      // SKU lives on the variant. Resolve it against THIS agency's deliverable products
      // only — an unanchored case-insensitive regex can use no index, so the scan must be
      // bounded by the agency's own catalogue rather than every variant on the platform.
      const candidateIds = await ProductModel.find({ ...base, deletedAt: null }, { _id: 1 }).lean().exec();
      const skuProductIds = candidateIds.length === 0
        ? []
        : await ProductVariantModel.distinct('productId', {
          productId: { $in: candidateIds.map(c => c._id) },
          sku: regex,
          deletedAt: null,
        }).exec();

      and.push({
        $or: [
          { title: regex },
          ...(skuProductIds.length > 0 ? [{ _id: { $in: skuProductIds } }] : []),
          ...(vendorIds.length > 0
            ? [{ vendorId: { $in: vendorIds.map(id => new Types.ObjectId(id)) } }]
            : []),
          ...(categoryIds.length > 0
            ? [{ categoryIds: { $in: categoryIds.map(id => new Types.ObjectId(id)) } }]
            : []),
        ] as FilterQuery<IProduct>[],
      });
    }

    const filter: FilterQuery<IProduct> = and.length === 1 ? base : { $and: and };
    return this.paginate(filter, pagination, options);
  }
}

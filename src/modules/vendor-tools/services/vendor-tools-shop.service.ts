import { publicCatalogRepository } from '../../catalog/repositories/mongo/public-catalog.repository.mongo';
import { publicCatalogService } from '../../catalog/services/public-catalog.service';
import { storefrontUrl } from '../../../core/utils/storefront-link.util';
import { VENDOR_TOOLS_MAX_PRODUCTS } from '../config/vendor-tools.config';
import {
    AssistantProduct,
    AssistantProductDetail,
    DETAILS_MAX_REFS,
    MissingStep,
    toAssistantProduct,
    toAssistantProductDetail,
} from '../domain/vendor-tools.rules';
import { VendorToolsAccountService } from './vendor-tools-account.service';

export type ShopAnswer =
    | {
        status: 'ok';
        store: { name: string; description: string | null; url: string | null };
        products: AssistantProduct[];
        /** How many publishable products the store has; above `products.length` = cut at the cap. */
        total: number;
    }
    | { status: 'not_verified'; need: MissingStep }
    | { status: 'no_account' | 'not_vendor' | 'no_store' };

export type DetailsAnswer =
    | {
        status: 'ok';
        products: AssistantProductDetail[];
        /** Refs asked for that are not (or no longer) on sale in THIS vendor's store. */
        missing: string[];
    }
    | { status: 'not_verified'; need: MissingStep }
    | { status: 'no_account' | 'not_vendor' | 'no_store' };

const PAGE = 100;

/**
 * One vendor's shop, for Vendor Tools' assistant (`shop_from_wimall`): what the AI may quote
 * when a group member asks "how much is…?".
 *
 * ⚠ **Only the STOREFRONT read is used**, and that is the whole safety argument of this door.
 * `publicCatalogRepository` applies the publishable predicate (drafts, suspended products and
 * suspended vendors are simply absent) and quotes the DISPLAY price: on a bargainable variant
 * that is the ask, and `bargain.minPrice` — the vendor's floor — is never projected. The
 * answer goes into an AI prompt that talks to customers; the floor must never reach it.
 */
export class VendorToolsShopService {
    constructor(private readonly accounts = new VendorToolsAccountService()) {}

    async forPhone(phone: string): Promise<ShopAnswer> {
        const account = await this.accounts.resolve(phone);
        if (account.status !== 'found') return account;
        if (account.app !== 'vendor' || !account.vendor) return { status: 'not_vendor' };

        const vendor = account.vendor;
        const store = await publicCatalogRepository.findStoreForVendor(String(vendor._id));
        if (!store) return { status: 'no_store' };

        const language = vendor.preferred_language ?? null;
        const products: AssistantProduct[] = [];
        let total = 0;
        for (let page = 1; products.length < VENDOR_TOOLS_MAX_PRODUCTS; page++) {
            const { rows, total: all } = await publicCatalogRepository.search({
                storeSlug: store.slug,
                sort: 'newest',
                page,
                limit: PAGE,
            });
            total = all;
            for (const row of rows) {
                if (products.length >= VENDOR_TOOLS_MAX_PRODUCTS) break;
                const url = storefrontUrl(`/shop/stores/${store.slug}/products/${row.slug}`, language);
                products.push(toAssistantProduct(row, url));
            }
            if (rows.length < PAGE || page * PAGE >= all) break;
        }

        return {
            status: 'ok',
            store: {
                name: store.name,
                description: store.description,
                url: storefrontUrl(`/shop/stores/${store.slug}`, language),
            },
            products,
            total,
        };
    }

    /**
     * A few products in full (description, options, variants with their sale price, photos),
     * for the assistant to answer a member who asked about them. The AI picked the refs from
     * the list `forPhone` gave.
     *
     * ⚠ **Only products of THIS vendor's store.** A ref is resolved through the storefront's
     * publishable lookup and its vendor compared with the phone's vendor, so a ref from another
     * shop (or a suspended, draft or deleted product) is simply `missing`: one vendor's
     * assistant can never quote another vendor's goods.
     */
    async detailsForPhone(phone: string, refs: string[]): Promise<DetailsAnswer> {
        const account = await this.accounts.resolve(phone);
        if (account.status !== 'found') return account;
        if (account.app !== 'vendor' || !account.vendor) return { status: 'not_vendor' };

        const vendor = account.vendor;
        const vendorId = String(vendor._id);
        const store = await publicCatalogRepository.findStoreForVendor(vendorId);
        if (!store) return { status: 'no_store' };

        const language = vendor.preferred_language ?? null;
        const products: AssistantProductDetail[] = [];
        const missing: string[] = [];
        for (const ref of [...new Set(refs)].slice(0, DETAILS_MAX_REFS)) {
            const hit = await publicCatalogRepository.findPublishableId(ref);
            if (!hit || hit.vendorId !== vendorId) {
                missing.push(ref);
                continue;
            }
            const detail = await publicCatalogService.getProductById(hit.id);
            const url = storefrontUrl(`/shop/stores/${store.slug}/products/${detail.slug}`, language);
            products.push(toAssistantProductDetail(detail, url));
        }
        return { status: 'ok', products, missing };
    }
}

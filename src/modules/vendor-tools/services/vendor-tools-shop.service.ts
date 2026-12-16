import { publicCatalogRepository } from '../../catalog/repositories/mongo/public-catalog.repository.mongo';
import { storefrontUrl } from '../../../core/utils/storefront-link.util';
import { VENDOR_TOOLS_MAX_PRODUCTS } from '../config/vendor-tools.config';
import { AssistantProduct, MissingStep, toAssistantProduct } from '../domain/vendor-tools.rules';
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
}

/**
 * test:repeat-price — the returning-customer price (REPEAT-PURCHASE-PRICE-PLAN D-1, ticket 01).
 *
 * No database. The verdict is a pure function by construction (`domain/repeat-price.rule.ts`);
 * the service is driven against in-memory fakes and a frozen clock; the window reader against
 * fake catalogue repositories; and what cannot be reached without Mongo — the query filter, the
 * index, the ledger row — is asserted by source scan or against the declared schema.
 *
 * §§ 10–13 are ticket 02 (D-2 … D-6): the REAL `CartService` with its collaborators and the cart
 * lookup stubbed (the `test:negotiation` § 13 harness), the checkout recheck on the real
 * `OrderService` methods with a fake port, and the wiring. The transaction itself — that a
 * refusal writes nothing and the re-price survives the abort — is `verify:repeat-price`.
 *
 * Run: npm run test:repeat-price
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import {
    judgeRepeatPrice,
    latestCountingLine,
    lineCounts,
    REPEAT_EXCLUDED_FULFILLMENT_STATUSES,
    REPEAT_EXCLUDED_PAYMENT_STATUSES,
    RepeatCandidateLine,
    RepeatPriceJudgement,
    RepeatPriceVerdict,
    RepeatPriceWindow,
} from '../../src/modules/negotiation/domain/repeat-price.rule';
import {
    REPEAT_LOOKUP_ORDER_LIMIT,
    RepeatPriceDeps,
    RepeatPriceService,
} from '../../src/modules/negotiation/services/repeat-price.service';
import { LiveWindowReader } from '../../src/modules/negotiation/services/live-window.reader';
import { NEGOTIATION_CONFIG } from '../../src/modules/negotiation/config/negotiation.config';
import { RepeatPurchaseQuery } from '../../src/modules/negotiation/repositories/repeat-purchase.repository';
import { OrderModel } from '../../src/modules/orders/order.model';
import { PLANNED as REPEAT_INDEXES } from '../migrate-repeat-price-index';
import { MIGRATIONS } from '../migrate';
// Ticket 02 (cart + checkout). See § 10 onward.
import { Types } from 'mongoose';
import { CartService, cartPriceSourceOf } from '../../src/modules/cart/services/cart.service';
import { CartModel } from '../../src/modules/cart/models/cart.model';
import {
    getRepeatPriceSource,
    IRepeatPriceSource,
    RepeatPriceAnswer,
    resetRepeatPriceSource,
    setRepeatPriceSource,
} from '../../src/modules/cart/domain/ports/repeat-price.port';
import { OrderService } from '../../src/modules/orders/order.service';
import { orderLinePriceSourceOf } from '../../src/modules/orders/domain/order-line-price-source';
import { toCustomerOrderDto } from '../../src/modules/orders/dto/customer-order.dto';
import { AppError, createAppError } from '../../src/core/errors';
import { ERROR_CODES } from '../../src/core/error-codes';

/**
 * Compile-time pin: the negotiation verdict is assignable to the cart port's answer, so the port
 * can be implemented by `RepeatPriceService` with no mapping, and the two cannot drift silently.
 */
const _verdictFitsThePort = (v: RepeatPriceVerdict): RepeatPriceAnswer => v;
void _verdictFitsThePort;

const originalConsole = {
    log: console.log.bind(console),
    error: console.error.bind(console),
};
let passed = 0;
let failed = 0;

async function assert(label: string, fn: () => void | Promise<void>): Promise<void> {
    try {
        await fn();
        passed += 1;
        originalConsole.log(`  ✅ ${label}`);
    } catch (error) {
        failed += 1;
        originalConsole.log(`  ❌ FAIL: ${label}`);
        originalConsole.log(`     ${error instanceof Error ? error.message : String(error)}`);
    }
}

function eq<T>(actual: T, expected: T, what: string): void {
    if (actual !== expected) {
        throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

function stripComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const SRC = join(__dirname, '..', '..', 'src');
const MODULE = join(SRC, 'modules', 'negotiation');
const read = (...parts: string[]): string => readFileSync(join(...parts), 'utf8');

// ─── Fixtures ────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-24T12:52:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

/** The 2026-12-24 shoes: listed (ask) 78 000, vendor minimum 60 000, bought at 70 000. */
const SHOES: RepeatPriceWindow = { floor: 60_000, listed: 78_000 };

let seq = 0;
function line(over: Partial<RepeatCandidateLine> = {}): RepeatCandidateLine {
    seq += 1;
    return {
        unitPrice: 70_000,
        orderId: `68b00000000000000000${String(seq).padStart(4, '0')}`,
        orderNumber: `ORD-2026-${String(seq).padStart(6, '0')}`,
        orderedAt: ago(4 * 60 * 1000),
        fulfillmentStatus: 'pending',
        paymentStatus: 'paid',
        ...over,
    };
}

function judge(over: Partial<RepeatPriceJudgement> = {}): RepeatPriceVerdict {
    return judgeRepeatPrice({
        lines: [],
        window: SHOES,
        now: NOW,
        windowDays: 14,
        lapsedHorizonDays: 30,
        ...over,
    });
}

function kindOf(v: RepeatPriceVerdict): string {
    return v.kind;
}

async function main(): Promise<void> {
    originalConsole.log('\n── 1 · The verdict: repeat ─────────────────────────────────────────────');

    await assert('⭐ the 2026-12-24 case: bought at 70 000 four minutes ago → repeat at 70 000', () => {
        const bought = line({ orderNumber: 'ORD-2026-000039' });
        const v = judge({ lines: [bought] });
        if (v.kind !== 'repeat') throw new Error(`expected repeat, got ${v.kind}`);
        eq(v.unitPrice, 70_000, 'unitPrice');
        eq(v.fromOrderId, bought.orderId, 'fromOrderId');
        eq(v.orderNumber, 'ORD-2026-000039', 'orderNumber');
        eq(v.orderedAt.getTime(), bought.orderedAt.getTime(), 'orderedAt');
    });

    await assert('previous = floor is still a repeat (floor ≤ previous)', () => {
        const v = judge({ lines: [line({ unitPrice: 60_000 })] });
        if (v.kind !== 'repeat') throw new Error(`expected repeat, got ${v.kind}`);
        eq(v.unitPrice, 60_000, 'unitPrice');
    });

    await assert('a placed-but-UNPAID order counts (O-5): AWAITING_PAYMENT and pending', () => {
        eq(kindOf(judge({ lines: [line({ paymentStatus: 'AWAITING_PAYMENT' })] })), 'repeat', 'AWAITING_PAYMENT');
        eq(kindOf(judge({ lines: [line({ paymentStatus: 'pending' })] })), 'repeat', 'pending');
    });

    await assert('a partly-paid / partly-refunded order still counts — only a FULL refund excludes', () => {
        // A partial refund leaves payment_status at paid/partially_paid (refund-ledger.ts).
        eq(kindOf(judge({ lines: [line({ paymentStatus: 'partially_paid' })] })), 'repeat', 'partially_paid');
        eq(kindOf(judge({ lines: [line({ paymentStatus: 'paid', fulfillmentStatus: 'delivered' })] })), 'repeat', 'delivered');
    });

    await assert('an order dated a moment in the FUTURE (clock skew) is inside the window', () => {
        eq(kindOf(judge({ lines: [line({ orderedAt: new Date(NOW.getTime() + 1000) })] })), 'repeat', 'kind');
    });

    originalConsole.log('\n── 2 · The 14-day window and the lapsed horizon (O-4) ─────────────────');

    await assert('⭐ exactly 14 days ago is INSIDE the window — the boundary instant qualifies', () => {
        eq(kindOf(judge({ lines: [line({ orderedAt: ago(14 * DAY) })] })), 'repeat', 'kind');
    });

    await assert('⭐ 14 days + 1 ms ago is lapsed', () => {
        const bought = line({ orderedAt: ago(14 * DAY + 1) });
        const v = judge({ lines: [bought] });
        if (v.kind !== 'lapsed') throw new Error(`expected lapsed, got ${v.kind}`);
        eq(v.previousPrice, 70_000, 'previousPrice');
        eq(v.orderNumber, bought.orderNumber, 'orderNumber');
        eq(v.orderedAt.getTime(), bought.orderedAt.getTime(), 'orderedAt');
    });

    await assert('lapsed inside the horizon: 20 days, and exactly 30 days', () => {
        eq(kindOf(judge({ lines: [line({ orderedAt: ago(20 * DAY) })] })), 'lapsed', '20 days');
        eq(kindOf(judge({ lines: [line({ orderedAt: ago(30 * DAY) })] })), 'lapsed', '30 days exactly');
    });

    await assert('outside the horizon: 30 days + 1 ms is none', () => {
        eq(kindOf(judge({ lines: [line({ orderedAt: ago(30 * DAY + 1) })] })), 'none', 'kind');
    });

    await assert('lapsed is judged on AGE alone — a floor that has since risen does not change it', () => {
        const v = judge({ lines: [line({ unitPrice: 50_000, orderedAt: ago(20 * DAY) })] });
        eq(v.kind, 'lapsed', 'kind');
    });

    await assert('the configured window is honoured, not a hard-coded 14', () => {
        const at10 = line({ orderedAt: ago(10 * DAY) });
        eq(kindOf(judge({ lines: [at10], windowDays: 7 })), 'lapsed', 'window 7');
        eq(kindOf(judge({ lines: [at10], windowDays: 10 })), 'repeat', 'window 10');
        eq(kindOf(judge({ lines: [line({ orderedAt: ago(20 * DAY) })], lapsedHorizonDays: 15 })), 'none', 'horizon 15');
    });

    originalConsole.log('\n── 3 · Which purchase counts (O-5, O-8) ────────────────────────────────');

    await assert('⭐ a CANCELLED order is ignored — alone it reads none', () => {
        eq(kindOf(judge({ lines: [line({ fulfillmentStatus: 'cancelled', paymentStatus: 'failed' })] })), 'none', 'kind');
    });

    await assert('⭐ a REFUNDED order is ignored — alone it reads none', () => {
        eq(kindOf(judge({ lines: [line({ paymentStatus: 'refunded', fulfillmentStatus: 'returned' })] })), 'none', 'kind');
        eq(kindOf(judge({ lines: [line({ paymentStatus: 'refunded', fulfillmentStatus: 'cancelled' })] })), 'none', 'both');
    });

    await assert('a cancelled NEWER order does not hide an older real one', () => {
        const older = line({ unitPrice: 65_000, orderedAt: ago(3 * DAY) });
        const cancelled = line({ unitPrice: 61_000, orderedAt: ago(1 * DAY), fulfillmentStatus: 'cancelled' });
        const v = judge({ lines: [cancelled, older] });
        if (v.kind !== 'repeat') throw new Error(`expected repeat, got ${v.kind}`);
        eq(v.unitPrice, 65_000, 'unitPrice of the real purchase');
        eq(v.fromOrderId, older.orderId, 'fromOrderId');
    });

    await assert('a refunded newer order inside the window and a real one lapsed → lapsed, not repeat', () => {
        const refunded = line({ orderedAt: ago(2 * DAY), paymentStatus: 'refunded' });
        const real = line({ orderedAt: ago(20 * DAY) });
        eq(kindOf(judge({ lines: [refunded, real] })), 'lapsed', 'kind');
    });

    await assert('⭐ two purchases: the MOST RECENT wins (O-8), even at the higher price', () => {
        const cheaperOlder = line({ unitPrice: 62_000, orderedAt: ago(10 * DAY) });
        const dearerNewer = line({ unitPrice: 72_000, orderedAt: ago(1 * DAY) });
        for (const order of [[cheaperOlder, dearerNewer], [dearerNewer, cheaperOlder]]) {
            const v = judge({ lines: order });
            if (v.kind !== 'repeat') throw new Error(`expected repeat, got ${v.kind}`);
            eq(v.unitPrice, 72_000, 'unitPrice — independent of input order');
            eq(v.fromOrderId, dearerNewer.orderId, 'fromOrderId');
        }
    });

    await assert('two lines of one variant on ONE order: the lower price (a tie is customer-favourable)', () => {
        const at = ago(DAY);
        const a = line({ unitPrice: 74_000, orderedAt: at, orderId: 'same', orderNumber: 'ORD-SAME' });
        const b = line({ unitPrice: 66_000, orderedAt: at, orderId: 'same', orderNumber: 'ORD-SAME' });
        eq(latestCountingLine([a, b])?.unitPrice, 66_000, 'a then b');
        eq(latestCountingLine([b, a])?.unitPrice, 66_000, 'b then a');
    });

    await assert('⭐ a RETURNED order is ignored (owner, 2026-12-24) — a refused COD parcel is no purchase', () => {
        eq(kindOf(judge({ lines: [line({ fulfillmentStatus: 'returned', paymentStatus: 'failed' })] })), 'none', 'refused COD');
        eq(lineCounts({ fulfillmentStatus: 'returned', paymentStatus: 'paid' }), false, 'returned-but-paid');
        const older = line({ unitPrice: 66_000, orderedAt: ago(5 * DAY), fulfillmentStatus: 'delivered', paymentStatus: 'paid' });
        const refused = line({ unitPrice: 61_000, orderedAt: ago(1 * DAY), fulfillmentStatus: 'returned', paymentStatus: 'failed' });
        const v = judge({ lines: [refused, older] });
        if (v.kind !== 'repeat') throw new Error(`expected repeat, got ${v.kind}`);
        eq(v.unitPrice, 66_000, 'the delivered order, not the refused one');
    });

    await assert('a FAILED payment on an order that is not cancelled or returned still counts', () => {
        eq(lineCounts({ fulfillmentStatus: 'pending', paymentStatus: 'failed' }), true, 'pending + failed');
    });

    await assert('the exclusion lists are exactly cancelled + returned / refunded', () => {
        eq(JSON.stringify(REPEAT_EXCLUDED_FULFILLMENT_STATUSES), JSON.stringify(['cancelled', 'returned']), 'fulfillment');
        eq(JSON.stringify(REPEAT_EXCLUDED_PAYMENT_STATUSES), JSON.stringify(['refunded']), 'payment');
    });

    await assert('no purchase at all → none', () => {
        eq(kindOf(judge({ lines: [] })), 'none', 'kind');
    });

    originalConsole.log('\n── 4 · Against the prices in force NOW (O-6, O-7) ──────────────────────');

    await assert('⭐ previous < floor → price_went_up, and it names no minimum', () => {
        const bought = line({ unitPrice: 70_000 });
        const v = judge({ lines: [bought], window: { floor: 72_000, listed: 85_000 } });
        if (v.kind !== 'price_went_up') throw new Error(`expected price_went_up, got ${v.kind}`);
        eq(v.previousPrice, 70_000, 'previousPrice');
        eq(v.orderNumber, bought.orderNumber, 'orderNumber');
        eq(v.orderedAt.getTime(), bought.orderedAt.getTime(), 'orderedAt');
        const keys = Object.keys(v).sort().join(',');
        eq(keys, 'kind,orderNumber,orderedAt,previousPrice', 'keys — the floor is never on the verdict');
        if (Object.values(v).includes(72_000)) throw new Error('the floor value leaked onto the verdict');
    });

    await assert('⭐ previous = listed → listed_is_lower (the boundary is ≥)', () => {
        const v = judge({ lines: [line({ unitPrice: 78_000 })] });
        if (v.kind !== 'listed_is_lower') throw new Error(`expected listed_is_lower, got ${v.kind}`);
        eq(v.listedPrice, 78_000, 'listedPrice');
        eq(v.previousPrice, 78_000, 'previousPrice');
    });

    await assert('⭐ the shop cut its price below what they paid → listed_is_lower at the new listed price', () => {
        const bought = line({ unitPrice: 70_000 });
        const v = judge({ lines: [bought], window: { floor: 55_000, listed: 68_000 } });
        if (v.kind !== 'listed_is_lower') throw new Error(`expected listed_is_lower, got ${v.kind}`);
        eq(v.listedPrice, 68_000, 'listedPrice');
        eq(v.previousPrice, 70_000, 'previousPrice');
        eq(v.orderNumber, bought.orderNumber, 'orderNumber');
    });

    await assert('⭐ a NON-bargainable variant whose price rose → price_went_up (floor = listed = price)', () => {
        const v = judge({ lines: [line({ unitPrice: 20_000 })], window: { floor: 22_000, listed: 22_000 } });
        eq(v.kind, 'price_went_up', 'kind');
    });

    await assert('a non-bargainable variant at the same or a lower price → listed_is_lower, never repeat', () => {
        eq(kindOf(judge({ lines: [line({ unitPrice: 20_000 })], window: { floor: 20_000, listed: 20_000 } })), 'listed_is_lower', 'same');
        eq(kindOf(judge({ lines: [line({ unitPrice: 20_000 })], window: { floor: 18_000, listed: 18_000 } })), 'listed_is_lower', 'lower');
    });

    await assert('no window (variant not on sale) → none, even for a purchase four minutes old', () => {
        eq(kindOf(judge({ lines: [line()], window: null })), 'none', 'kind');
    });

    originalConsole.log('\n── 5 · The rule is pure ────────────────────────────────────────────────');

    const ruleSrc = stripComments(read(MODULE, 'domain', 'repeat-price.rule.ts'));

    await assert('⭐ the rule imports NOTHING — no model, no service, no repository', () => {
        if (/^\s*import\s/m.test(ruleSrc) || /\brequire\(/.test(ruleSrc)) {
            throw new Error('repeat-price.rule.ts has an import — the rule must be pure');
        }
    });

    await assert('⭐ the rule reads no clock of its own (no Date.now, no new Date)', () => {
        for (const forbidden of ['Date.now', 'new Date(', 'process.env']) {
            if (ruleSrc.includes(forbidden)) throw new Error(`repeat-price.rule.ts uses ${forbidden}`);
        }
    });

    await assert('the rule never throws — a refusal is a verdict', () => {
        for (const forbidden of ['throw ', 'createAppError']) {
            if (ruleSrc.includes(forbidden)) throw new Error(`repeat-price.rule.ts contains ${forbidden}`);
        }
    });

    originalConsole.log('\n── 6 · The service, against in-memory fakes ────────────────────────────');

    function fakeDeps(over: Partial<RepeatPriceDeps> & { lines?: RepeatCandidateLine[] } = {}) {
        const calls: { query: RepeatPurchaseQuery; linesSession: unknown; windowSession: unknown; variantId: string }[] = [];
        let lastQuery: RepeatPurchaseQuery | null = null;
        let linesSession: unknown;
        const deps: RepeatPriceDeps = {
            async recentLines(query, options) {
                lastQuery = query;
                linesSession = options?.session;
                // An honest fake: it applies the query's bounds like the real filter would.
                return (over.lines ?? [])
                    .filter((l) => l.orderedAt.getTime() >= query.since.getTime())
                    .sort((a, b) => b.orderedAt.getTime() - a.orderedAt.getTime());
            },
            async readWindow(variantId, options) {
                calls.push({ query: lastQuery!, linesSession, windowSession: options?.session, variantId });
                return SHOES;
            },
            now: () => NOW,
            windowDays: 14,
            lapsedHorizonDays: 30,
            ...over,
        };
        return { deps, calls, query: () => lastQuery };
    }

    await assert('⭐ repeatPriceFor composes the read, the window and the rule → repeat', async () => {
        const bought = line({ orderNumber: 'ORD-2026-000039' });
        const { deps } = fakeDeps({ lines: [bought] });
        const v = await new RepeatPriceService(deps).repeatPriceFor('cust-1', 'var-1');
        if (v.kind !== 'repeat') throw new Error(`expected repeat, got ${v.kind}`);
        eq(v.unitPrice, 70_000, 'unitPrice');
        eq(v.orderNumber, 'ORD-2026-000039', 'orderNumber');
    });

    await assert('the lookup is scoped to the customer and variant, bounded by the horizon and the limit', async () => {
        const { deps, query } = fakeDeps({ lines: [] });
        await new RepeatPriceService(deps).repeatPriceFor('cust-1', 'var-1');
        const q = query()!;
        eq(q.customerId, 'cust-1', 'customerId');
        eq(q.variantId, 'var-1', 'variantId');
        eq(q.since.getTime(), NOW.getTime() - 30 * DAY, 'since = now − horizon');
        eq(q.limit, REPEAT_LOOKUP_ORDER_LIMIT, 'limit');
    });

    await assert('a horizon configured BELOW the window still reads back to the window', async () => {
        const { deps, query } = fakeDeps({ lines: [], windowDays: 14, lapsedHorizonDays: 7 });
        await new RepeatPriceService(deps).repeatPriceFor('c', 'v');
        eq(query()!.since.getTime(), NOW.getTime() - 14 * DAY, 'since = now − max(window, horizon)');
    });

    await assert('the service uses ITS clock, not the wall clock', async () => {
        const at = new Date('2027-03-01T00:00:00.000Z');
        const bought = line({ orderedAt: new Date(at.getTime() - 20 * DAY) });
        const { deps } = fakeDeps({ lines: [bought], now: () => at });
        eq((await new RepeatPriceService(deps).repeatPriceFor('c', 'v')).kind, 'lapsed', 'kind');
    });

    await assert('a variant not on sale (window null) → none', async () => {
        const { deps } = fakeDeps({ lines: [line()], readWindow: async () => null });
        eq((await new RepeatPriceService(deps).repeatPriceFor('c', 'v')).kind, 'none', 'kind');
    });

    await assert('the caller\'s session reaches BOTH reads (the checkout recheck, D-5)', async () => {
        const { deps, calls } = fakeDeps({ lines: [line()] });
        const session = { fake: 'session' } as never;
        await new RepeatPriceService(deps).repeatPriceFor('c', 'v', { session });
        eq(calls[0].linesSession, session, 'recentLines session');
        eq(calls[0].windowSession, session, 'readWindow session');
    });

    originalConsole.log('\n── 7 · The window reader\'s pricing read ────────────────────────────────');

    function readerWith(variant: Record<string, unknown> | null, product: Record<string, unknown> | null) {
        const products = { findByIdUnscoped: async () => product };
        const variants = { findById: async () => variant };
        return new LiveWindowReader(products as never, variants as never);
    }
    const activeProduct = { status: 'active', vectorisationEnabled: true, vendorId: 'ven-1' };

    await assert('⭐ a bargainable variant: floor = variant.price, listed = the ask', async () => {
        const r = await readerWith(
            { status: 'active', productId: 'p1', price: 60_000, bargain: { minPrice: 60_000, maxPrice: 78_000 } },
            activeProduct,
        ).readPricing('v1');
        if (!r.ok) throw new Error(`miss ${r.miss}`);
        eq(r.pricing.floor, 60_000, 'floor');
        eq(r.pricing.listed, 78_000, 'listed');
        eq(r.pricing.bargainable, true, 'bargainable');
    });

    await assert('⭐ a fixed-price variant has pricing too: floor = listed = variant.price', async () => {
        const reader = readerWith({ status: 'active', productId: 'p1', price: 22_000, bargain: null }, activeProduct);
        const r = await reader.readPricing('v1');
        if (!r.ok) throw new Error(`miss ${r.miss}`);
        eq(r.pricing.floor, 22_000, 'floor');
        eq(r.pricing.listed, 22_000, 'listed');
        eq(r.pricing.bargainable, false, 'bargainable');
        // …while the negotiation read keeps refusing it, unchanged.
        const w = await reader.read('v1');
        eq(w.ok ? 'ok' : w.miss, 'not_bargainable', 'read() still reports not_bargainable');
    });

    await assert('a window on a product outside the AI index is inert: listed = variant.price', async () => {
        const r = await readerWith(
            { status: 'active', productId: 'p1', price: 60_000, bargain: { minPrice: 60_000, maxPrice: 78_000 } },
            { ...activeProduct, vectorisationEnabled: false },
        ).readPricing('v1');
        if (!r.ok) throw new Error(`miss ${r.miss}`);
        eq(r.pricing.listed, 60_000, 'listed');
    });

    await assert('not on sale reports the same misses as read()', async () => {
        const archived = await readerWith({ status: 'archived', productId: 'p1', price: 1 }, activeProduct).readPricing('v');
        eq(archived.ok ? 'ok' : archived.miss, 'variant_archived', 'archived');
        const gone = await readerWith(null, activeProduct).readPricing('v');
        eq(gone.ok ? 'ok' : gone.miss, 'variant_not_found', 'gone');
        const draft = await readerWith({ status: 'active', productId: 'p1', price: 1 }, { ...activeProduct, status: 'draft' }).readPricing('v');
        eq(draft.ok ? 'ok' : draft.miss, 'product_inactive', 'inactive');
    });

    originalConsole.log('\n── 8 · Wiring, by source scan ──────────────────────────────────────────');

    const repoSrc = stripComments(read(MODULE, 'repositories', 'repeat-purchase.repository.ts'));
    const serviceSrc = stripComments(read(MODULE, 'services', 'repeat-price.service.ts'));

    await assert('⭐ the repository reads the line UNIT price, never a total (O-2)', () => {
        if (!repoSrc.includes('items.price')) throw new Error('the repository does not project items.price');
        for (const forbidden of ['total_amount', 'price_breakdown']) {
            if (repoSrc.includes(forbidden)) throw new Error(`the repository references ${forbidden}`);
        }
    });

    await assert('the repository\'s filter is BUILT from the rule\'s exclusion lists, not restated', () => {
        for (const name of ['REPEAT_EXCLUDED_FULFILLMENT_STATUSES', 'REPEAT_EXCLUDED_PAYMENT_STATUSES']) {
            if (!repoSrc.includes(name)) throw new Error(`the repository does not use ${name}`);
        }
        if (/'cancelled'|'returned'|'refunded'/.test(repoSrc)) throw new Error('the repository hard-codes a status literal');
    });

    await assert('the repository scopes on orders.customer_id (the Customer profile)', () => {
        if (!repoSrc.includes('customer_id:')) throw new Error('no customer_id filter');
        if (!repoSrc.includes("'items.variant_id'")) throw new Error('no items.variant_id filter');
    });

    await assert('production reads prices through the SHARED window reader, not its own derivation', () => {
        if (!serviceSrc.includes('liveWindowReader.readPricing(')) throw new Error('the service bypasses LiveWindowReader');
        for (const forbidden of ['isBargainEffective', 'publicDisplayPrice', 'ProductVariantModel', 'bargain.maxPrice']) {
            if (serviceSrc.includes(forbidden)) throw new Error(`the service re-derives pricing via ${forbidden}`);
        }
    });

    await assert('the reader\'s two reads share one "on sale" test (loadSaleable)', () => {
        const readerSrc = stripComments(read(MODULE, 'services', 'live-window.reader.ts'));
        const uses = readerSrc.split('this.loadSaleable(').length - 1;
        eq(uses, 2, 'loadSaleable call sites');
    });

    await assert('config defaults: 14-day window, 30-day lapsed horizon', () => {
        if (process.env.REPEAT_PRICE_WINDOW_DAYS === undefined) eq(NEGOTIATION_CONFIG.REPEAT_PRICE_WINDOW_DAYS, 14, 'window');
        if (process.env.REPEAT_PRICE_LAPSED_HORIZON_DAYS === undefined) {
            eq(NEGOTIATION_CONFIG.REPEAT_PRICE_LAPSED_HORIZON_DAYS, 30, 'horizon');
        }
    });

    originalConsole.log('\n── 9 · The index and its migration ─────────────────────────────────────');

    await assert('⭐ the migration builds exactly the index order.model.ts declares, by name', () => {
        eq(REPEAT_INDEXES.length, 1, 'planned count');
        const planned = REPEAT_INDEXES[0];
        eq(planned.collection, 'orders', 'collection');
        const declared = OrderModel.schema.indexes().find(([, opts]) => opts?.name === planned.name);
        if (!declared) throw new Error(`order.model.ts declares no index named ${planned.name}`);
        eq(JSON.stringify(declared[0]), JSON.stringify(planned.key), 'key, in order');
        eq(JSON.stringify(planned.key), JSON.stringify({ customer_id: 1, 'items.variant_id': 1, created_at: -1 }), 'key');
    });

    await assert('⭐ the migration is in the ledger, above the catch-all', () => {
        const at = MIGRATIONS.findIndex((m) => m.name === 'migrate:repeat-price-index');
        if (at < 0) throw new Error('migrate:repeat-price-index is not registered in MIGRATIONS');
        eq(MIGRATIONS[at].file, 'scripts/migrate-repeat-price-index.ts', 'file');
        eq(MIGRATIONS[at].dryRun, true, 'dryRun');
        const catchAll = MIGRATIONS.findIndex((m) => m.name === 'migrate:declared-indexes');
        if (!(at < catchAll)) throw new Error('it must run before migrate:declared-indexes');
    });

    // Ticket 02 — the basket and the checkout (D-2 … D-6).
    await cartAndCheckoutSections();

    originalConsole.log(
        `\n${'═'.repeat(76)}\n  ${passed} passed, ${failed} failed\n${'═'.repeat(76)}\n`,
    );
    if (failed > 0) process.exit(1);
}

// ═════════════════════════════════════════════════════════════════════════════
//  Ticket 02 — the basket applies it, every read re-judges it, checkout refuses
// ═════════════════════════════════════════════════════════════════════════════

const T2 = {
    CUSTOMER: '68c0000000000000000000c1',
    PRODUCT: '68c0000000000000000000a1',
    VARIANT: '68c0000000000000000000b1',
    VENDOR: '68c0000000000000000000d1',
    EARLIER_ORDER: '68c0000000000000000000e1',
    NEWER_ORDER: '68c0000000000000000000e2',
    REF: 'nlk_00000000000000000000000000000077',
    LISTED: 78_000,
    PREVIOUS: 70_000,
    FLOOR: 60_000,
};
const ORDERED_AT = new Date('2026-12-24T12:42:00.000Z');

const repeatAnswer = (over: Partial<Extract<RepeatPriceAnswer, { kind: 'repeat' }>> = {}): RepeatPriceAnswer => ({
    kind: 'repeat',
    unitPrice: T2.PREVIOUS,
    fromOrderId: T2.EARLIER_ORDER,
    orderNumber: 'ORD-2026-000039',
    orderedAt: ORDERED_AT,
    ...over,
});

/** A port that answers `answer` and records every call it received. */
function fakeSource(answer: RepeatPriceAnswer | (() => RepeatPriceAnswer)): IRepeatPriceSource & {
    calls: { customerId: string; variantId: string; session: unknown }[];
} {
    const calls: { customerId: string; variantId: string; session: unknown }[] = [];
    return {
        name: 'fake',
        calls,
        async repeatPriceFor(customerId, variantId, options) {
            calls.push({ customerId, variantId, session: options?.session });
            return typeof answer === 'function' ? answer() : answer;
        },
    };
}

function cartLine(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        variantId: T2.VARIANT, sku: 'SHOE-42', variantTitle: '', optionsSnapshot: 'default', productId: T2.PRODUCT,
        title: 'Chaussures', vendorId: T2.VENDOR, productType: 'physical', quantity: 1, price: T2.LISTED,
        currency: 'XAF', negotiated_unit_price: null, floor_price_snapshot: null, negotiation_lock_ref: null,
        repeat_of_order_id: null, repeat_order_number: null, repeat_ordered_at: null,
        ...over,
    };
}

const markedLine = (over: Record<string, unknown> = {}) => cartLine({
    price: T2.PREVIOUS, repeat_of_order_id: T2.EARLIER_ORDER, repeat_order_number: 'ORD-2026-000039',
    repeat_ordered_at: ORDERED_AT, ...over,
});

/**
 * The REAL `CartService`, with only its collaborators and the cart lookup stubbed — the same
 * harness `test:negotiation` § 13 uses. `lockPrice` is the resolver's verdict on a presented lock.
 */
async function withCart(
    existing: Record<string, unknown>[],
    source: IRepeatPriceSource,
    run: (svc: CartService, ctx: { saves: () => number; doc: InstanceType<typeof CartModel>; resolves: () => number }) => Promise<void>,
    opts: { lockPrice?: number; resolverThrows?: boolean } = {},
): Promise<void> {
    const doc = new CartModel({ userId: T2.CUSTOMER, productType: existing.length ? 'physical' : undefined, items: existing });
    let saves = 0;
    let resolves = 0;
    (doc as unknown as { save: () => Promise<unknown> }).save = async () => { saves += 1; return doc; };

    const svc = new CartService();
    const internals = svc as unknown as Record<string, unknown>;
    internals.productRepository = { findByIdUnscoped: async () => ({ id: T2.PRODUCT, type: 'physical', vendorId: T2.VENDOR, title: 'Chaussures' }) };
    internals.variantRepository = { findById: async (id: string) => ({ id, productId: T2.PRODUCT, sku: 'SHOE-42', optionSignature: 'default' }) };
    internals.priceResolverService = {
        execute: async (command: { negotiation?: { lockRef: string } }) => {
            resolves += 1;
            if (opts.resolverThrows && !command.negotiation) throw new Error('variant archived');
            return command.negotiation
                ? { unitPrice: opts.lockPrice ?? 65_000, total: 0, negotiated: { lockRef: command.negotiation.lockRef, floorPrice: T2.FLOOR } }
                : { unitPrice: T2.LISTED, total: T2.LISTED };
        },
    };

    const model = CartModel as unknown as { findOne: unknown };
    const realFindOne = model.findOne;
    model.findOne = async () => doc;
    setRepeatPriceSource(source);
    // The service logs a swallowed port failure and a failed write-back; both are asserted on
    // behaviourally, so their stack traces are kept out of the report.
    const loud = console.error;
    console.error = () => undefined;
    try {
        await run(svc, { saves: () => saves, doc, resolves: () => resolves });
    } finally {
        console.error = loud;
        model.findOne = realFindOne;
        resetRepeatPriceSource();
    }
}

async function cartAndCheckoutSections(): Promise<void> {
    originalConsole.log('\n── 10 · ⭐ The basket applies it on every add (D-3, O-11) ──────────────');

    await assert('⭐ an add on an eligible variant prices at the PREVIOUS price and marks the line', async () => {
        await withCart([], fakeSource(repeatAnswer()), async (svc) => {
            const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
            const item = cart.items[0]!;
            eq(cart.items.length, 1, 'lines');
            eq(item.price, T2.PREVIOUS, 'price');
            eq(item.priceSource, 'repeat', 'priceSource');
            eq(item.repeatOf?.orderNumber, 'ORD-2026-000039', 'repeatOf.orderNumber');
            eq(item.repeatOf?.orderedAt?.toISOString(), ORDERED_AT.toISOString(), 'repeatOf.orderedAt');
            eq('negotiatedUnitPrice' in item, false, 'negotiatedUnitPrice present');
        });
    });

    await assert('the port is asked for THIS customer (the Customer profile id the cart is keyed on) and variant', async () => {
        const source = fakeSource(repeatAnswer());
        await withCart([], source, async (svc) => {
            await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
        });
        eq(source.calls.length, 1, 'calls');
        eq(source.calls[0]!.customerId, T2.CUSTOMER, 'customerId');
        eq(source.calls[0]!.variantId, T2.VARIANT, 'variantId');
    });

    await assert('⛔ the response carries neither the earlier order\'s id nor any floor', async () => {
        await withCart([], fakeSource(repeatAnswer()), async (svc) => {
            const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
            const json = JSON.stringify(cart);
            if (json.includes(T2.EARLIER_ORDER)) throw new Error('the earlier order id reached the customer-facing cart');
            if (json.includes(String(T2.FLOOR))) throw new Error('a floor reached the customer-facing cart');
        });
    });

    await assert('⭐ a second add of the same variant keeps ONE line, increments it, still at the previous price', async () => {
        await withCart([markedLine({ quantity: 1 })], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 2);
            eq(doc.items.length, 1, 'lines');
            eq(doc.items[0]!.quantity, 3, 'quantity');
            eq(doc.items[0]!.price, T2.PREVIOUS, 'price');
            eq(cart.items[0]!.priceSource, 'repeat', 'priceSource');
        });
    });

    await assert('a listed line already in the basket takes the previous price on a re-add (lower only)', async () => {
        await withCart([cartLine({ quantity: 1 })], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
            eq(doc.items[0]!.price, T2.PREVIOUS, 'price');
            eq(doc.items[0]!.repeat_of_order_id?.toString(), T2.EARLIER_ORDER, 'marker');
        });
        // A snapshot already BELOW the previous price is never raised by an increment.
        await withCart([cartLine({ quantity: 1, price: 65_000 })], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
            eq(doc.items[0]!.price, 65_000, 'price kept');
            eq(doc.items[0]!.repeat_of_order_id ?? null, null, 'not marked');
        });
    });

    await assert('⭐ quantity is unrestricted: 25 at the previous price, and a quantity change keeps it', async () => {
        await withCart([], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 25);
            eq(doc.items[0]!.quantity, 25, 'quantity');
            eq(doc.items[0]!.price, T2.PREVIOUS, 'price');
            const after = await svc.setItemQuantity(T2.CUSTOMER, T2.VARIANT, 40);
            eq(after.items[0]!.quantity, 40, 'set quantity');
            eq(after.items[0]!.priceSource, 'repeat', 'still repeat after a quantity change');
            eq(after.items[0]!.price, T2.PREVIOUS, 'still the previous price');
        });
    });

    await assert('⭐ a presented lock BELOW the previous price wins (D-4): negotiated, no repeat marker', async () => {
        await withCart([], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1, 'XAF', T2.REF);
            eq(doc.items[0]!.price, 65_000, 'price');
            eq(doc.items[0]!.negotiation_lock_ref, T2.REF, 'lock ref');
            eq(doc.items[0]!.repeat_of_order_id ?? null, null, 'repeat marker');
            eq(cart.items[0]!.priceSource, 'negotiated', 'priceSource');
            eq('repeatOf' in cart.items[0]!, false, 'repeatOf present');
        }, { lockPrice: 65_000 });
    });

    await assert('a presented lock ABOVE the previous price: the LOWER price, as a repeat line; the lock is not attached', async () => {
        await withCart([], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1, 'XAF', T2.REF);
            eq(doc.items[0]!.price, T2.PREVIOUS, 'price');
            eq(doc.items[0]!.negotiation_lock_ref ?? null, null, 'lock ref (left unspent)');
            eq(doc.items[0]!.negotiated_unit_price ?? null, null, 'negotiated_unit_price');
            eq(cart.items[0]!.priceSource, 'repeat', 'priceSource');
        }, { lockPrice: 74_000 });
    });

    await assert('a lock re-presented on a REPEAT line at a lower price replaces it: one line, negotiated, marker cleared', async () => {
        await withCart([markedLine({ quantity: 2 })], fakeSource(repeatAnswer()), async (svc, { doc }) => {
            await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1, 'XAF', T2.REF);
            eq(doc.items.length, 1, 'lines');
            eq(doc.items[0]!.quantity, 1, 'quantity SET by the lock');
            eq(doc.items[0]!.price, 65_000, 'price');
            eq(doc.items[0]!.repeat_of_order_id ?? null, null, 'marker cleared');
        }, { lockPrice: 65_000 });
    });

    for (const kind of ['price_went_up', 'lapsed', 'none'] as const) {
        await assert(`a ${kind} verdict prices the add at the LISTED price, unmarked`, async () => {
            await withCart([], fakeSource({ kind }), async (svc) => {
                const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
                eq(cart.items[0]!.price, T2.LISTED, 'price');
                eq(cart.items[0]!.priceSource, 'listed', 'priceSource');
                eq('repeatOf' in cart.items[0]!, false, 'repeatOf present');
            });
        });
    }

    await assert('a port that THROWS prices the add at the listed price — the add never fails on it', async () => {
        const throwing: IRepeatPriceSource = { name: 'throws', repeatPriceFor: async () => { throw new Error('mongo down'); } };
        await withCart([], throwing, async (svc) => {
            const cart = await svc.addToCart(T2.CUSTOMER, T2.PRODUCT, T2.VARIANT, 1);
            eq(cart.items[0]!.price, T2.LISTED, 'price');
        });
    });

    await assert('mergeCart (the anonymous basket at sign-in) is a door too: a new line takes the previous price', async () => {
        await withCart([], fakeSource(repeatAnswer()), async (svc) => {
            const { cart } = await svc.mergeCart(T2.CUSTOMER, [{ productId: T2.PRODUCT, variantId: T2.VARIANT, quantity: 2 }]);
            eq(cart.items[0]!.price, T2.PREVIOUS, 'price');
            eq(cart.items[0]!.priceSource, 'repeat', 'priceSource');
        });
    });

    originalConsole.log('\n── 11 · ⭐ Every cart read re-judges the marked lines (D-2) ─────────────');

    await assert('⭐ a marked line that stopped qualifying reads at the LISTED price, unmarked, and is persisted', async () => {
        await withCart([markedLine()], fakeSource({ kind: 'price_went_up' }), async (svc, { doc, saves }) => {
            const cart = await svc.getCart(T2.CUSTOMER);
            eq(cart.items[0]!.price, T2.LISTED, 'price');
            eq(cart.items[0]!.priceSource, 'listed', 'priceSource');
            eq('repeatOf' in cart.items[0]!, false, 'repeatOf present');
            eq(doc.items[0]!.repeat_of_order_id ?? null, null, 'stored marker');
            eq(saves(), 1, 'saves');
        });
    });

    await assert('listed_is_lower on a read takes the verdict\'s listed price without a second resolution', async () => {
        await withCart([markedLine()], fakeSource({ kind: 'listed_is_lower', listedPrice: 66_000 }), async (svc, { resolves }) => {
            const cart = await svc.getCart(T2.CUSTOMER);
            eq(cart.items[0]!.price, 66_000, 'price');
            eq(cart.items[0]!.priceSource, 'listed', 'priceSource');
            eq(resolves(), 0, 'price resolutions');
        });
    });

    await assert('a newer purchase at a different price re-prices the line to it (O-8)', async () => {
        const newer = repeatAnswer({ unitPrice: 68_000, fromOrderId: T2.NEWER_ORDER, orderNumber: 'ORD-2026-000051' });
        await withCart([markedLine()], fakeSource(newer), async (svc, { doc }) => {
            const cart = await svc.getCart(T2.CUSTOMER);
            eq(cart.items[0]!.price, 68_000, 'price');
            eq(cart.items[0]!.repeatOf?.orderNumber, 'ORD-2026-000051', 'repeatOf');
            eq(doc.items[0]!.repeat_of_order_id?.toString(), T2.NEWER_ORDER, 'stored order');
        });
    });

    await assert('still a repeat at the same price: nothing written', async () => {
        await withCart([markedLine()], fakeSource(repeatAnswer()), async (svc, { saves }) => {
            const cart = await svc.getCart(T2.CUSTOMER);
            eq(cart.items[0]!.price, T2.PREVIOUS, 'price');
            eq(saves(), 0, 'saves');
        });
    });

    await assert('⭐ cost: a basket with NO marked line never asks the port and writes nothing', async () => {
        const source = fakeSource(repeatAnswer());
        await withCart([cartLine(), cartLine({ variantId: '68c0000000000000000000b2', negotiated_unit_price: 65_000, price: 65_000 })], source, async (svc, { saves }) => {
            await svc.getCart(T2.CUSTOMER);
            eq(saves(), 0, 'saves');
        });
        eq(source.calls.length, 0, 'port calls');
    });

    await assert('a marked line whose variant left the catalogue is left as it is (checkout refuses it)', async () => {
        await withCart([markedLine()], fakeSource({ kind: 'none' }), async (svc, { saves }) => {
            const cart = await svc.getCart(T2.CUSTOMER);
            eq(cart.items[0]!.price, T2.PREVIOUS, 'price');
            eq(cart.items[0]!.priceSource, 'repeat', 'priceSource');
            eq(saves(), 0, 'saves');
        }, { resolverThrows: true });
    });

    await assert('⛔ reevaluateRepeatPrices: false (checkout) reads the line exactly as stored', async () => {
        const source = fakeSource({ kind: 'price_went_up' });
        await withCart([markedLine()], source, async (svc, { saves }) => {
            const cart = await svc.getCart(T2.CUSTOMER, { reevaluateRepeatPrices: false });
            eq(cart.items[0]!.price, T2.PREVIOUS, 'price');
            eq(cart.items[0]!.priceSource, 'repeat', 'priceSource');
            eq(saves(), 0, 'saves');
        });
        eq(source.calls.length, 0, 'port calls');
    });

    await assert('a read whose write-back FAILS still returns the re-judged price', async () => {
        await withCart([markedLine()], fakeSource({ kind: 'price_went_up' }), async (svc, { doc }) => {
            (doc as unknown as { save: () => Promise<unknown> }).save = async () => { throw new Error('VersionError'); };
            const cart = await svc.getCart(T2.CUSTOMER);
            eq(cart.items[0]!.price, T2.LISTED, 'price');
        });
    });

    await assert('cartPriceSourceOf: negotiated · repeat · listed', () => {
        eq(cartPriceSourceOf({ negotiated_unit_price: 1, repeat_of_order_id: null }), 'negotiated', 'negotiated');
        eq(cartPriceSourceOf({ negotiated_unit_price: null, repeat_of_order_id: new Types.ObjectId() }), 'repeat', 'repeat');
        eq(cartPriceSourceOf({ negotiated_unit_price: null, repeat_of_order_id: null }), 'listed', 'listed');
    });

    originalConsole.log('\n── 12 · ⭐ Checkout re-judges INSIDE the transaction and refuses (D-5) ───');

    // The real methods, on an OrderService built without its constructor (which wires every
    // repository): only the two collaborators these methods touch are supplied.
    const orderSvc = Object.create(OrderService.prototype) as Record<string, unknown>;
    let currentResolves = 0;
    orderSvc.priceResolver = { execute: async () => { currentResolves += 1; return { unitPrice: T2.LISTED, total: T2.LISTED }; } };
    const resolveRepeatLines = (items: unknown[], session: unknown) =>
        (orderSvc.resolveRepeatLines as (c: string, i: unknown[], s: unknown) => Promise<Map<string, { unitPrice: number; fromOrderId: string }>>)
            .call(orderSvc, T2.CUSTOMER, items, session);
    const SESSION = { fake: 'session' };
    const repeatItem = { variantId: T2.VARIANT, productId: T2.PRODUCT, vendorId: T2.VENDOR, quantity: 2, price: T2.PREVIOUS, priceSource: 'repeat' };
    const listedItem = { ...repeatItem, variantId: '68c0000000000000000000b2', price: T2.LISTED, priceSource: 'listed' };

    async function refusal(answer: RepeatPriceAnswer): Promise<AppError> {
        setRepeatPriceSource(fakeSource(answer));
        try {
            await resolveRepeatLines([repeatItem], SESSION);
        } catch (error) {
            if (error instanceof AppError) return error;
            throw error;
        } finally {
            resetRepeatPriceSource();
        }
        throw new Error('the checkout was NOT refused');
    }

    await assert('⭐ still a repeat at the cart\'s price → honoured, with the order id from THIS verdict', async () => {
        const source = fakeSource(repeatAnswer({ fromOrderId: T2.NEWER_ORDER }));
        setRepeatPriceSource(source);
        try {
            const lines = await resolveRepeatLines([repeatItem, listedItem], SESSION);
            eq(lines.get(T2.VARIANT)?.unitPrice, T2.PREVIOUS, 'unitPrice');
            eq(lines.get(T2.VARIANT)?.fromOrderId, T2.NEWER_ORDER, 'fromOrderId');
            eq(lines.has(listedItem.variantId), false, 'listed line in the map');
            eq(source.calls.length, 1, 'only the repeat line is re-checked');
            eq(source.calls[0]!.session, SESSION, 'the order transaction\'s session is passed');
        } finally {
            resetRepeatPriceSource();
        }
    });

    await assert('⭐ the vendor raised the minimum → 409 REPEAT_PRICE_NO_LONGER_AVAILABLE, conflict, both prices', async () => {
        const error = await refusal({ kind: 'price_went_up' });
        eq(error.code, ERROR_CODES.REPEAT_PRICE_NO_LONGER_AVAILABLE, 'code');
        eq(error.statusCode, 409, 'status');
        eq(error.category, 'conflict', 'category');
        const details = error.details as Record<string, unknown>;
        eq(details.variantId, T2.VARIANT, 'details.variantId');
        eq(details.previousPrice, T2.PREVIOUS, 'details.previousPrice');
        eq(details.currentPrice, T2.LISTED, 'details.currentPrice');
    });

    for (const kind of ['lapsed', 'none'] as const) {
        await assert(`a ${kind} verdict (14 days ran out / order cancelled or refunded) is refused the same way`, async () => {
            const error = await refusal({ kind });
            eq(error.code, ERROR_CODES.REPEAT_PRICE_NO_LONGER_AVAILABLE, 'code');
            eq((error.details as Record<string, unknown>).currentPrice, T2.LISTED, 'currentPrice');
        });
    }

    await assert('listed_is_lower → refused with the listed price as current, no extra resolution', async () => {
        const before = currentResolves;
        const error = await refusal({ kind: 'listed_is_lower', listedPrice: 66_000 });
        eq((error.details as Record<string, unknown>).currentPrice, 66_000, 'currentPrice');
        eq(currentResolves, before, 'resolutions');
    });

    await assert('⛔ a repeat at a DIFFERENT price is refused too — checkout never charges a number the customer did not see', async () => {
        const error = await refusal(repeatAnswer({ unitPrice: 68_000 }));
        eq((error.details as Record<string, unknown>).currentPrice, 68_000, 'currentPrice');
    });

    await assert('the registry gives the code a real sentence (never the generic one)', () => {
        const error = createAppError(ERROR_CODES.REPEAT_PRICE_NO_LONGER_AVAILABLE, 409);
        if (!error.message || /unexpected/i.test(error.message)) throw new Error(`message: ${error.message}`);
    });

    await assert('⭐ after a refusal the cart is re-priced OUTSIDE the transaction, then the refusal propagates', async () => {
        let repriced = 0;
        orderSvc.cartService = { repriceRepeatLines: async (id: string) => { eq(id, T2.CUSTOMER, 'customer'); repriced += 1; } };
        const wrap = orderSvc.withRepeatPriceRefusalRepricing as (c: string, run: () => Promise<unknown>) => Promise<unknown>;
        const refused = createAppError(ERROR_CODES.REPEAT_PRICE_NO_LONGER_AVAILABLE, 409);
        let caught: unknown = null;
        try {
            await wrap.call(orderSvc, T2.CUSTOMER, async () => { throw refused; });
        } catch (error) {
            caught = error;
        }
        eq(caught, refused, 'the same error re-thrown');
        eq(repriced, 1, 're-price calls');

        // Any other refusal re-prices nothing.
        try {
            await wrap.call(orderSvc, T2.CUSTOMER, async () => { throw createAppError(ERROR_CODES.CATALOG_INSUFFICIENT_STOCK, 422); });
        } catch { /* expected */ }
        eq(repriced, 1, 're-price calls after another code');
    });

    await assert('⭐ …and the customer\'s NEXT cart read shows the listed price (repriceRepeatLines persists it)', async () => {
        await withCart([markedLine()], fakeSource({ kind: 'price_went_up' }), async (svc, { doc, saves }) => {
            await svc.repriceRepeatLines(T2.CUSTOMER);
            eq(saves(), 1, 'saves');
            eq(doc.items[0]!.price, T2.LISTED, 'stored price');
            eq(doc.items[0]!.repeat_of_order_id ?? null, null, 'stored marker');
        });
    });

    originalConsole.log('\n── 13 · The order line, and the wiring ─────────────────────────────────');

    await assert('orderLinePriceSourceOf: negotiated · repeat · listed', () => {
        eq(orderLinePriceSourceOf({ negotiated_unit_price: 1, repeat_of_order_id: null }), 'negotiated', 'negotiated');
        eq(orderLinePriceSourceOf({ negotiated_unit_price: null, repeat_of_order_id: new Types.ObjectId() }), 'repeat', 'repeat');
        eq(orderLinePriceSourceOf({ negotiated_unit_price: null, repeat_of_order_id: null }), 'listed', 'listed');
    });

    await assert('the order item declares repeat_of_order_id (default null)', () => {
        const path = OrderModel.schema.path('items') as unknown as { schema: { path(p: string): { defaultValue?: unknown } | undefined } };
        const declared = path.schema.path('repeat_of_order_id');
        if (!declared) throw new Error('order items declare no repeat_of_order_id');
    });

    const orderSrc = stripComments(read(SRC, 'modules', 'orders', 'order.service.ts'));
    await assert('⭐ checkout reads the cart AS STORED and re-judges inside the transaction with its session', () => {
        if (!orderSrc.includes('getCart(customerId, { reevaluateRepeatPrices: false })')) {
            throw new Error('createOrdersFromCart re-judges the cart BEFORE the transaction (it would silently re-price)');
        }
        if (!orderSrc.includes('repeatPriceFor(customerId, item.variantId, { session })')) {
            throw new Error('the checkout recheck does not run on the order transaction');
        }
        if (!orderSrc.includes('this.resolveRepeatLines(customerId, items, session)')) throw new Error('buildVendorOrder does not re-judge');
        if (!orderSrc.includes('withRepeatPriceRefusalRepricing(customerId, () => transactionManager.runInTransaction(')) {
            throw new Error('the re-price is not wrapped OUTSIDE the transaction');
        }
    });

    await assert('the order item takes repeat_of_order_id from the in-transaction verdict, negotiated_unit_price only from a lock', () => {
        if (!orderSrc.includes('repeatLines.get(cartItem.variantId)!.fromOrderId')) throw new Error('repeat_of_order_id is not from the verdict');
        if (!orderSrc.includes('negotiated_unit_price: negotiatedLines.get(cartItem.variantId)?.unitPrice ?? null')) {
            throw new Error('negotiated_unit_price is no longer lock-only');
        }
    });

    await assert('the vendor order view projects priceSource and repeatOfOrderId', () => {
        const src = stripComments(read(SRC, 'modules', 'orders', 'vendor-order.service.ts'));
        if (!src.includes('priceSource: orderLinePriceSourceOf(item)')) throw new Error('no priceSource on the vendor line');
        if (!src.includes('repeatOfOrderId:')) throw new Error('no repeatOfOrderId on the vendor line');
    });

    // 2026-12-26: the customer's own order history carries the label too.
    await assert('the CUSTOMER order DTO labels each line through the same helper: repeat · negotiated · listed', () => {
        const earlier = new Types.ObjectId();
        const line = (over: Record<string, unknown>) => ({
            _id: new Types.ObjectId(), product_id: new Types.ObjectId(), variant_id: new Types.ObjectId(),
            sku: 'S', title: 'T', variant_title: 'V', price: 9_000, currency: 'XAF', quantity: 1,
            floor_price_snapshot: 7_000, negotiated_unit_price: null, repeat_of_order_id: null, delivery: null, ...over,
        });
        const order = {
            _id: new Types.ObjectId(), order_number: 'ORD-2', cart_id: null, vendor_id: new Types.ObjectId(),
            order_type: 'digital', payment_method: 'online', payment_status: 'paid', fulfillment_status: 'processing',
            currency: 'XAF',
            items: [line({ repeat_of_order_id: earlier }), line({ negotiated_unit_price: 8_000 }), line({})],
            price_breakdown: { base: 26_000, delivery: 0, tax: 0, discount: 0, total: 26_000 },
            total_amount: 26_000, delivery_address: null, completion: null,
            created_at: new Date('2026-12-20T10:00:00Z'), updated_at: new Date('2026-12-20T10:00:00Z'),
        };
        const dto = toCustomerOrderDto({
            order, storeName: 'Shop', storeSlug: 'shop', storeVerified: false, imagesByKey: new Map(),
        } as unknown as Parameters<typeof toCustomerOrderDto>[0]);
        eq(dto.items.map((i) => i.priceSource).join(','), 'repeat,negotiated,listed', 'priceSource per line');
        // ⛔ Leak check: no floor, no minimum, no id of the earlier order, no internal marker field.
        const body = JSON.stringify(dto.items);
        if (body.includes(earlier.toString())) throw new Error('the earlier order id reached the customer DTO');
        if (/7000|floor|minimum|repeat_of|repeatOf|negotiated_unit/i.test(body)) throw new Error(`a floor or internal marker leaked: ${body}`);
    });

    await assert('⛔ the cart reaches negotiation ONLY through the port (the deal-basket require cycle)', () => {
        const src = stripComments(read(SRC, 'modules', 'cart', 'services', 'cart.service.ts'));
        if (/from '\.\.\/\.\.\/negotiation\//.test(src)) throw new Error('cart.service.ts imports the negotiation module');
        const port = stripComments(read(SRC, 'modules', 'cart', 'domain', 'ports', 'repeat-price.port.ts'));
        if (/from '[^']*negotiation/.test(port)) throw new Error('the port imports the negotiation module');
    });

    await assert('the unregistered default answers none (the listed price) and is named so', async () => {
        resetRepeatPriceSource();
        const source = getRepeatPriceSource();
        eq(source.name, 'unregistered', 'name');
        const quiet = console.error;
        console.error = () => undefined;
        try {
            eq((await source.repeatPriceFor(T2.CUSTOMER, T2.VARIANT)).kind, 'none', 'kind');
        } finally {
            console.error = quiet;
        }
    });

    await assert('⭐ the bootstrap REGISTERS the real source (an unregistered port broke production once)', () => {
        const src = stripComments(read(MODULE, 'negotiation.bootstrap.ts'));
        if (!src.includes('setRepeatPriceSource(repeatPriceSource)')) throw new Error('negotiation.bootstrap.ts does not register it');
        // Behaviourally: run the real bootstrap and read the port back.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { initializeNegotiationDomain } = require('../../src/modules/negotiation/negotiation.bootstrap');
        const quiet = console.log;
        console.log = () => undefined;
        try {
            initializeNegotiationDomain();
        } finally {
            console.log = quiet;
        }
        eq(getRepeatPriceSource().name, 'repeat-price-service', 'registered source');
        resetRepeatPriceSource();
    });

    await assert('⭐ lifecycle.ts CALLS that bootstrap', () => {
        const src = stripComments(read(SRC, 'lifecycle.ts'));
        if (!src.includes('initializeNegotiationDomain()')) throw new Error('lifecycle.ts does not call initializeNegotiationDomain()');
    });
}

main().catch((err) => {
    originalConsole.error(err);
    process.exit(1);
});

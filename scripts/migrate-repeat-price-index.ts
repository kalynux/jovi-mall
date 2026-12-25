/**
 * Migration: build the index behind the repeat-purchase price lookup
 * (REPEAT-PURCHASE-PRICE-PLAN D-1 / D-12 — `negotiation/repositories/repeat-purchase.repository.ts`).
 *
 * An INDEX migration and nothing else. The lookup reads one customer's most recent orders that
 * carry one variant (`{ customer_id, 'items.variant_id' }`, newest first); order items are
 * EMBEDDED in the order document, so the index is multikey over `items`. No data: every field
 * it covers has been on every order since orders existed.
 *
 * ── Why it cannot be left to autoIndex ──────────────────────────────────────
 * `autoIndex` is OFF in production (`lifecycle.ts`). Not correctness (non-unique), but the
 * lookup runs on EVERY cart add once ticket 03 lands (D-3), so without it each add reads the
 * customer's whole order history through `{ customer_id, created_at }` and filters items in
 * memory. ⚠ Run it BEFORE the deploy that ships the cart change (plan D-12, the
 * `deploy-2026-12-23` lesson).
 *
 *   orders.order_customer_item_variant   { customer_id: 1, items.variant_id: 1, created_at: -1 }
 *
 * Mirrors the declaration in `order.model.ts` BY NAME, so the catch-all
 * `migrate:declared-indexes` that runs after this finds it present and builds nothing.
 *
 * Idempotent: `createIndex` on an existing index with the same spec is a no-op.
 *
 * Run:  npx ts-node scripts/migrate-repeat-price-index.ts [--dry-run]
 *       (npm run migrate:repeat-price-index)
 */
import dotenv from 'dotenv';
dotenv.config();
import mongoose, { IndexDirection } from 'mongoose';
import { COLLECTIONS } from '../src/core/database/collections';

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/jovi-mall';
const DRY_RUN = process.argv.includes('--dry-run');

interface PlannedIndex {
  collection: string;
  name: string;
  key: Record<string, IndexDirection>;
  why: string;
}

export const PLANNED: PlannedIndex[] = [
  {
    collection: COLLECTIONS.ORDER,
    name: 'order_customer_item_variant',
    key: { customer_id: 1, 'items.variant_id': 1, created_at: -1 },
    why: "a customer's most recent orders carrying one variant — the repeat-purchase price lookup",
  },
];

async function main(): Promise<void> {
  await mongoose.connect(MONGO_URI);
  console.log(`Connected to ${MONGO_URI}${DRY_RUN ? '  (DRY RUN — nothing will be written)' : ''}`);

  console.log(`\nPlanned indexes: ${PLANNED.length}`);
  for (const planned of PLANNED) {
    console.log(`  ${planned.collection}.${planned.name}  ${JSON.stringify(planned.key)}`);
    console.log(`    ${planned.why}`);
  }

  if (DRY_RUN) {
    console.log('\nDRY RUN — re-run without --dry-run to build them.');
    await mongoose.disconnect();
    return;
  }

  for (const planned of PLANNED) {
    await mongoose.connection
      .collection(planned.collection)
      .createIndex(planned.key as never, { name: planned.name });
    console.log(`  built ${planned.collection}.${planned.name}`);
  }

  console.log('\nDone.');
  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}

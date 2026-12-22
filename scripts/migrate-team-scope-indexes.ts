/**
 * Migration: build the indexes behind a location-limited team member's product and order
 * lists (TEAM-ACCOUNTS-PLAN WP-6 — `team/domain/team-scope.ts` `productFilter` / `orderFilter`).
 *
 * An INDEX migration and nothing else. `orders.location_parts` is written on every order
 * created from 2026-11-27 on; there is deliberately NO backfill (pre-production rule) — an
 * order created before has no parts and is matched on its items' pickup ids instead, which is
 * what the two `items.…` indexes serve.
 *
 * ── Why it cannot be left to autoIndex ──────────────────────────────────────
 * `autoIndex` is OFF in production (`lifecycle.ts`). None of these is correctness (all are
 * non-unique), but without them a clerk's product or order list reads the vendor's whole
 * catalogue / order history on every page.
 *
 *   products.product_vendor_pickup_address      a vendor's products collected from one address
 *   products.product_vendor_pickup_depot        …from one agency depot (incl. the `$nin` of a
 *                                               primary depot, which still bounds by vendorId)
 *   orders.order_vendor_part_location           a vendor's orders with a part at a location
 *                                               (multikey over `location_parts`)
 *   orders.order_vendor_item_pickup_address     pre-parts orders, by an item's pickup address
 *   orders.order_vendor_item_pickup_depot       pre-parts orders, by an item's agency + depot
 *
 * Mirrors the declarations in `product.model.ts` / `order.model.ts` BY NAME, so the catch-all
 * `migrate:declared-indexes` that runs after this finds every one present and builds nothing.
 *
 * Idempotent: `createIndex` on an existing index with the same spec is a no-op.
 *
 * Run:  npx ts-node scripts/migrate-team-scope-indexes.ts [--dry-run]
 *       (npm run migrate:team-scope-indexes)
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
    collection: COLLECTIONS.PRODUCT,
    name: 'product_vendor_pickup_address',
    key: { vendorId: 1, 'delivery.pickup_location.vendor_address_id': 1 },
    why: "a vendor's products collected from one business address (a clerk's catalogue)",
  },
  {
    collection: COLLECTIONS.PRODUCT,
    name: 'product_vendor_pickup_depot',
    key: { vendorId: 1, 'delivery.pickup_location.agency_address_id': 1 },
    why: "a vendor's products warehoused at one agency depot",
  },
  {
    collection: COLLECTIONS.ORDER,
    name: 'order_vendor_part_location',
    key: { vendor_id: 1, 'location_parts.location.kind': 1, 'location_parts.location.id': 1 },
    why: "a vendor's orders with a part at one location — multikey over location_parts",
  },
  {
    collection: COLLECTIONS.ORDER,
    name: 'order_vendor_item_pickup_address',
    key: { vendor_id: 1, 'items.delivery.pickup_location.vendor_address_id': 1 },
    why: 'orders older than parts, by an item collected from one address',
  },
  {
    collection: COLLECTIONS.ORDER,
    name: 'order_vendor_item_pickup_depot',
    key: { vendor_id: 1, 'items.delivery.agency_id': 1, 'items.delivery.pickup_location.agency_address_id': 1 },
    why: 'orders older than parts, by an item collected from one agency depot',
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

/**
 * Migration: build the indexes behind a team member's per-location insights
 * (TEAM-ACCOUNTS-PLAN WP-8 — reviews, customers, analytics per location).
 *
 * An INDEX migration and nothing else. `vendor_location_sales_daily` is a new collection the
 * nightly `analytics-aggregation` pass fills from the earnings allocations — there is no
 * backfill to run (its own coverage markers make the first nightly pass fill its year).
 *
 * ── Why it cannot be left to autoIndex ──────────────────────────────────────
 * `autoIndex` is OFF in production (`lifecycle.ts`).
 *
 *   vendor_location_sales_daily.vendor_location_sales_day_unique   UNIQUE (vendor, location, day)
 *       — CORRECTNESS: the nightly upsert is keyed on it; without it two passes racing (a
 *       manual trigger beside the cron, two instances before the lock) can write two rows for
 *       one location-day and every limited member's sales for that day double.
 *   reviews.review_by_vendor_product   (target_vendor_id, subject_type, status, createdAt)
 *       — the seller's product-review list (`GET /api/vendor/product-reviews`); without it each
 *       page scans every review on the platform.
 *
 * Mirrors the declarations in `vendor-location-sales-daily.model.ts` / `review.model.ts` BY NAME,
 * so the catch-all `migrate:declared-indexes` that runs after this finds both present.
 *
 * Idempotent: `createIndex` on an existing index with the same spec is a no-op.
 *
 * Run:  npx ts-node scripts/migrate-team-insights-indexes.ts [--dry-run]
 *       (npm run migrate:team-insights-indexes)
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
  unique: boolean;
  why: string;
}

export const PLANNED: PlannedIndex[] = [
  {
    collection: COLLECTIONS.VENDOR_LOCATION_SALES_DAILY,
    name: 'vendor_location_sales_day_unique',
    key: { vendor_id: 1, location_key: 1, day: 1 },
    unique: true,
    why: 'one row per (vendor | coverage marker, location, day) — the nightly upsert key and the limited reader\'s range query',
  },
  {
    collection: COLLECTIONS.REVIEW,
    name: 'review_by_vendor_product',
    key: { target_vendor_id: 1, subject_type: 1, status: 1, createdAt: -1 },
    unique: false,
    why: "a seller's published product reviews, newest first",
  },
];

async function main(): Promise<void> {
  await mongoose.connect(MONGO_URI);
  console.log(`Connected to ${MONGO_URI}${DRY_RUN ? '  (DRY RUN — nothing will be written)' : ''}`);

  console.log(`\nPlanned indexes: ${PLANNED.length}`);
  for (const planned of PLANNED) {
    console.log(`  ${planned.collection}.${planned.name}  ${JSON.stringify(planned.key)}${planned.unique ? '  UNIQUE' : ''}`);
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
      .createIndex(planned.key as never, { name: planned.name, ...(planned.unique ? { unique: true } : {}) });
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

/**
 * Migration: build the two `shipments` indexes behind the agency's region filters
 * (TEAM-ACCOUNTS-PLAN WP-7 — `GET /api/agency/shipments?dropoffRegion=&pickupRegion=`).
 *
 * An INDEX migration and nothing else. The fields they cover (`dropoff_region`,
 * `pickup_regions`) are written on every shipment created from 2026-11-16 on; there is
 * deliberately NO backfill (pre-production rule), so a shipment created before simply
 * carries neither and matches no region filter.
 *
 * ── Why it cannot be left to autoIndex ──────────────────────────────────────
 * `autoIndex` is OFF in production (`lifecycle.ts`). Neither index is correctness — both
 * are non-unique — but without them a region filter on one agency's board reads every
 * shipment that agency ever carried and sorts the survivors in memory, on the collection
 * the dispatch board polls.
 *
 *   `agency_id_1_dropoff_region_1_created_at_-1`   one agency's shipments going to a region,
 *                                                  newest first
 *   `agency_id_1_pickup_regions_1_created_at_-1`   the same by pickup region. MULTIKEY:
 *                                                  `pickup_regions` is an array, so a
 *                                                  shipment is found under each of its
 *                                                  pickups' regions ("any pickup matches")
 *
 * There is no index for the `depot` filter, on purpose — see the note beside the
 * declarations in `shipment.model.ts`.
 *
 * Mirrors the declarations in `shipment.model.ts` under Mongoose's DEFAULT names, so the
 * catch-all `migrate:declared-indexes` that runs after this finds both present and builds
 * nothing for them, and the declared-vs-live diff reads "no drift".
 *
 * Idempotent: `createIndex` on an existing index with the same spec is a no-op.
 *
 * Run:  npx ts-node scripts/migrate-shipment-region-indexes.ts [--dry-run]
 *       (npm run migrate:shipment-region-indexes)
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
  options?: Record<string, unknown>;
  why: string;
}

export const PLANNED: PlannedIndex[] = [
  {
    collection: COLLECTIONS.SHIPMENT,
    name: 'agency_id_1_dropoff_region_1_created_at_-1',
    key: { agency_id: 1, dropoff_region: 1, created_at: -1 },
    why: "an agency's shipments by the customer's region, newest first (?dropoffRegion=)",
  },
  {
    collection: COLLECTIONS.SHIPMENT,
    name: 'agency_id_1_pickup_regions_1_created_at_-1',
    key: { agency_id: 1, pickup_regions: 1, created_at: -1 },
    why: "an agency's shipments by pickup region, newest first — multikey, any pickup matches (?pickupRegion=)",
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
      .createIndex(planned.key as never, { name: planned.name, ...(planned.options ?? {}) });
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

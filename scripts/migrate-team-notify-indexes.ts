/**
 * Migration: build the indexes behind each recipient's vendor / agency notification inbox
 * (TEAM-ACCOUNTS-PLAN WP-9 — staff in-app copies carry `recipientMemberId`).
 *
 * An INDEX migration and nothing else. There is deliberately NO backfill (pre-production rule):
 * the owner's rows written before team accounts have no `recipientMemberId` field, and both the
 * query `recipientMemberId: null` and this index treat an absent field as null — so the owner's
 * inbox is served by the same index without touching a row.
 *
 *   vendor_notifications.vendor_notification_recipient_inbox   { vendorId, recipientMemberId, isRead }
 *   agency_notifications.agency_notification_recipient_inbox   { agencyId, recipientMemberId, isRead }
 *
 * Why not left to autoIndex: it is OFF in production (`lifecycle.ts`). Neither index is
 * correctness (both non-unique), but without them a staff member's inbox — and the owner's,
 * once copies exist beside their rows — reads the business's whole notification history.
 *
 * Mirrors the declarations in `vendor-notification.model.ts` / `agency-notification.model.ts`
 * BY NAME, so the catch-all `migrate:declared-indexes` that runs after this builds nothing.
 * Its own file rather than rows in `migrate-team-scope-indexes.ts` because `test:team-scope`
 * pins that file's five rows to the product and order schemas.
 *
 * Idempotent: `createIndex` on an existing index with the same spec is a no-op.
 *
 * Run:  npx ts-node scripts/migrate-team-notify-indexes.ts [--dry-run]
 *       (npm run migrate:team-notify-indexes)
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
    collection: COLLECTIONS.VENDOR_NOTIFICATION,
    name: 'vendor_notification_recipient_inbox',
    key: { vendorId: 1, recipientMemberId: 1, isRead: 1 },
    why: "one recipient's vendor inbox: list, unread count, mark all read",
  },
  {
    collection: COLLECTIONS.AGENCY_NOTIFICATION,
    name: 'agency_notification_recipient_inbox',
    key: { agencyId: 1, recipientMemberId: 1, isRead: 1 },
    why: "one recipient's agency inbox: list, unread count, mark all read",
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

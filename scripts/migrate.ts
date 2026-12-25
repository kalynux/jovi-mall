#!/usr/bin/env ts-node

/**
 * The migration runner — plan step 2.C.2.
 *
 *   npm run migrate:status                                  what has run here, and from which version
 *   npm run migrate:up                                      apply everything unapplied, in order, ledgered
 *   npm run migrate:up -- --only migrate:storefront-indexes  one of them
 *   npm run migrate:up -- --dry-run                          rehearse everything; ledger nothing
 *
 * ── It SHELLS OUT, and that is the design, not a shortcut ─────────────────────
 * Each migration is a standalone program with its own `dotenv.config()`, its own
 * `mongoose.connect` and its own `process.exit`. Importing all of those into one process
 * is a rewrite of every one of them — and they are the part of this that already works.
 * So the runner spawns `npm run <binding>`, times it, and writes what happened to the
 * ledger. The migration under test is byte-identical to the migration that runs.
 *
 * The cost is one npm + ts-node startup per migration, which is seconds on a task that
 * happens at deploy time. The benefit is that this file cannot break a migration.
 *
 * ── ORDER IS DECLARED, not discovered ─────────────────────────────────────────
 * `MIGRATIONS` below is the order. One rule produces it:
 *
 *   Index builds run LAST. EIGHT of them claim UNIQUENESS — `migrate:payment-indexes` (5
 *   unique indexes), `migrate:customer-catalog-indexes` (2), `migrate:review-indexes` (2),
 *   `migrate:inventory-indexes` (2), `migrate:payout-lifecycle-index` (2),
 *   `migrate:booking-number-index` (1), `migrate:plan-quota-indexes` (1) and
 *   `migrate:vendor-email-index` (1) — and a unique
 *   build fails outright against data that still holds duplicates. Letting the data
 *   migrations reach their final shape first turns "E11000, go and investigate" into a build
 *   that simply succeeds.
 *
 *   Re-count rather than trusting this line:  grep -c 'unique: *true' scripts/migrate-*.ts
 *
 *   ⚠ **That instruction has now caught this line twice.** It said FOUR and named four, while
 *   `migrate:booking-number-index` and `migrate:plan-quota-indexes` had claimed uniqueness the
 *   whole time — both are named in the array below with notes about exactly that, so the list
 *   was contradicted twenty lines away. Found 2026-09-16 by running the grep while adding the
 *   payout row. Same failure mode as the P-11 correction documented immediately below: **a
 *   stated count is a second source of truth, and this one has never been right.**
 *
 *   ⚠ `migrate:cod-late-deposit-index` was named here as one of them until 2026-09-06 and
 *   is NOT (DOC-PROGRAM P-11). It creates no index at all — it only DROPS a superseded
 *   unique one, re-scoping late-deposit uniqueness from agent to contract. The rule and its
 *   reasoning were right the whole time; only the example list was wrong, which is the
 *   failure mode a stated count invites.
 *
 * ⚠ There used to be a second rule — `migrate:agent-memberships` FIRST, because the whole
 * agent domain reads contracts. That migration was DELETED 2026-08-23 (Phase 6 Step 17)
 * rather than repaired: it wrote `status: 'approved'`, a literal that stopped being a
 * `ContractStatus` at the agent-contract refactor, so its create would have thrown a
 * Mongoose ValidationError and its idempotence filter could never match its own rows. It
 * was harmless only because it carries pre-refactor `DeliveryAgent.agency_id` rows and
 * owner decision D-5 says none exist. Its ledger row survives in `schema_migrations` as
 * history and is simply not reported — `resolveAll()` maps over MIGRATIONS, not the rows.
 *
 * ── The registry is CLOSED, and `status` proves it ────────────────────────────
 * `assertRegistryCovers()` diffs `MIGRATIONS` against every `migrate:*` / `backfill:*`
 * binding in `package.json` and fails on any difference. A migration added without a row
 * here would otherwise be a migration the ledger silently does not track — which is the
 * exact failure this whole part exists to end.
 *
 * ── Forward-only ──────────────────────────────────────────────────────────────
 * There is no `migrate:down`. Same as geo-tracker's `migrate.go`, and for the same reason:
 * a down migration for a backfill is a fiction (it cannot know which rows it wrote), and
 * every one of them is idempotent, so the correction for a bad migration is another
 * migration.
 */

import dotenv from 'dotenv';
dotenv.config();

import { createHash } from 'crypto';
import { spawn } from 'child_process';
import { readFileSync, existsSync } from 'fs';
import { hostname, userInfo } from 'os';
import path from 'path';
import mongoose from 'mongoose';
import {
    SchemaMigrationModel,
    MigrationStatus,
    resolveMigrationStatus,
    needsApplying,
} from '../src/core/database/schema-migration.model';

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/jovi-mall';
const ENVIRONMENT = process.env.NODE_ENV || 'development';
const REPO_ROOT = path.resolve(__dirname, '..');

export interface Migration {
    /** The npm binding. The ledger's stable identity — renaming one starts a new history. */
    name: string;
    /** Relative to the repo root, so the checksum is of the file the binding actually runs. */
    file: string;
    /** Whether the script accepts `--dry-run`. All of them do, as of plan step 2.C.3. */
    dryRun: boolean;
    /** One line, for `status`. What is broken while this has not run. */
    note: string;
}

/**
 * Every migration, in application order. See the ORDER note in the header.
 *
 * The count used to be written out here ("the seventeen"), and it went stale twice in one
 * day as Phase 6 added rows. `assertRegistryCovers()` is what actually proves this list is
 * complete — a number in a comment proves nothing and is one more thing to forget.
 *
 * ⚠ One of them DROPS A COLLECTION (`migrate:drop-agent-invites`, added 2026-08-19). Every
 * other row here creates, backfills or re-indexes; that one destroys. It reads and prints
 * what it is about to drop first, which is what makes `--dry-run` worth using here.
 */
export const MIGRATIONS: Migration[] = [
    // ── Data: the agent domain ───────────────────────────────────────────────
    {
        name: 'migrate:agent-deposits',
        file: 'scripts/migrate-agent-deposits.ts',
        dryRun: true,
        note: 'legacy deposits are invisible to any query filtering on status/recipient',
    },
    {
        name: 'migrate:contract-terms',
        file: 'scripts/migrate-contract-terms-negotiation.ts',
        dryRun: true,
        note: 'contracts have no terms_proposed_by, so nobody is authorised to approve terms',
    },
    {
        name: 'migrate:agent-vehicle-colors',
        file: 'scripts/migrate-agent-vehicle-colors.ts',
        dryRun: true,
        note: 'vehicle colours stay free text, so a dispatcher filter matches nothing',
    },

    // ── Data: billing, payments, catalog, booking ────────────────────────────
    {
        name: 'migrate:billing-owner-scope',
        file: 'scripts/migrate-billing-owner-scope.ts',
        dryRun: true,
        note: 'the owner-scope engine reads plans by owner_type; vendor_id rows are unreachable',
    },
    {
        name: 'migrate:customer-payment-methods',
        file: 'scripts/migrate-customer-payment-methods.ts',
        dryRun: true,
        note: 'saved cards stay in the embedded array, which is no longer read',
    },
    {
        name: 'migrate:booking-rule-timezones',
        file: 'scripts/migrate-booking-rule-timezones.ts',
        dryRun: true,
        note: "legacy 'UTC' rules do not inherit the vendor's zone — every affected vendor's day shifts",
    },
    {
        name: 'backfill:last-ordered',
        file: 'scripts/backfill-last-ordered-at.ts',
        dryRun: true,
        note: 'the file-cleanup inactivity clock falls back to createdAt for everything',
    },
    {
        name: 'backfill:pickup-locations',
        file: 'scripts/backfill-pickup-locations.ts',
        dryRun: true,
        note: 'physical products predating pickup_location get demoted to draft on their next edit',
    },
    {
        name: 'backfill:shipment-tracking-numbers',
        file: 'scripts/backfill-shipment-tracking-numbers.ts',
        dryRun: true,
        note: "legacy shipments carry null tracking numbers — the platform's public handle for them",
    },
    // Owner decision C-5 (2026-10-04). A data migration that also DROPS two superseded
    // indexes on the field it removes — so it runs here, before the index builds, and
    // `migrate:storefront-indexes` below then builds the multikey replacement.
    {
        name: 'migrate:product-categories',
        file: 'scripts/migrate-product-categories.ts',
        dryRun: true,
        note: 'EVERY EXISTING PRODUCT SHOWS NO CATEGORY — the free-text `category` is no longer read, so until this runs they vanish from category browsing on the storefront, the bot and AI search',
    },
    // Owner decision 2026-10-05 (every review publishes; admins unpublish / republish /
    // delete afterwards). The same shape as the row above: a data migration that also swaps
    // an index (builds the partial one-review-per-author index, then drops the old one), so
    // it runs here, before the index builds. `migrate:review-indexes` below then finds the
    // new name present and builds nothing for it.
    {
        name: 'migrate:reviews-publish-all',
        file: 'scripts/migrate-reviews-publish-all.ts',
        dryRun: true,
        note: 'EVERY WRITTEN REVIEW STAYS INVISIBLE — held `pending` rows never publish, their stars never count, and a deleted review still blocks its author from writing again',
    },
    // LISTING-REVIEWS-SAVES-REFERRALS-PLAN § 3.2 (2026-11-08). An index swap and no data, sitting
    // with the swaps above for the same reason: `migrate:customer-catalog-indexes` below must find
    // the key already present, or a fresh database gets the old non-partial index after this one.
    {
        name: 'migrate:wishlist-listing-kind',
        file: 'scripts/migrate-wishlist-listing-kind.ts',
        dryRun: true,
        note: "A CUSTOMER CAN SAVE ONLY ONE SERVICE LISTING — the old wishlist unique index reads a listing row's missing product_id as null, so the second saved listing collides with the first and the save fails",
    },
    // LISTING-REVIEWS-SAVES-REFERRALS-PLAN § 3.3 (2026-11-08). The same shape: an index swap and no
    // data, above the catch-all, which then finds both new keys present.
    {
        name: 'migrate:referral-billing-rewards',
        file: 'scripts/migrate-referral-billing-rewards.ts',
        dryRun: true,
        note: "A REFERRED PROVIDER EARNS THEIR PARTNER ONE REWARD, EVER — the old unique index reads a provider reward's missing commission as null, so the second plan or credit pack collides with the first and its evaluation is refused every night",
    },
    // 2026-11-08 (vendor-dashboard request): providers never see onboarding Step 1, where a seller sets
    // the country. Data only, and independent of every other row.
    {
        name: 'backfill:provider-country',
        file: 'scripts/backfill-provider-country.ts',
        dryRun: true,
        note: 'EVERY PROVIDER REGISTERED BEFORE 2026-11-08 HAS NO COUNTRY — registration now sets it from the sign-up phone, and these rows stay null until the vendor dashboard happens to set it',
    },
    {
        name: 'backfill:actor-source',
        file: 'scripts/backfill-actor-source.ts',
        dryRun: true,
        note: 'eleven actor stamps are present on new rows and absent on old ones, so wi-admin reads undefined where mongoose would show "platform" (J6)',
    },
    // REFUND-FLOW-PLAN § 6 (2026-10-05). Data only; the `earnings_adjustments` unique index is
    // built by the catch-all `migrate:declared-indexes` at the end.
    {
        name: 'migrate:earnings-clawback-fields',
        file: 'scripts/migrate-earnings-clawback-fields.ts',
        dryRun: true,
        note: 'legacy earnings accounts and allocations carry no clawback_balance / clawed_amount — the code reads them as 0, but wi-admin reads the collections directly and sees undefined',
    },
    // REFUND-FLOW-PLAN R-6 (2026-10-05). A data migration that also swaps an index (builds the
    // delivered_at FIFO index, then drops the collected_at one), so it sits with the data
    // migrations — the same shape as `migrate:reviews-publish-all` — and well before
    // `migrate:declared-indexes`, which then finds the new key present and builds nothing for it.
    // Non-unique, so the index-builds-last rule's reason does not reach it.
    {
        name: 'migrate:cod-collection-delivered-at',
        file: 'scripts/migrate-cod-collection-delivered-at.ts',
        dryRun: true,
        note: 'COD COVERAGE QUEUES BY CLAIM, NOT DELIVERY, FOR OLD ROWS — collected rows without delivered_at sort FIRST in the coverage FIFO (Mongo sorts null lowest), and the FIFO index the schema declares is missing while the superseded collected_at one stays',
    },
    // REFUND-FLOW-PLAN § 10 (2026-10-05). A DATA migration: the two legacy refund queues
    // (`delivery_fee_refunds` manual rows, bookings in `refund_pending`) become refund requests
    // AWAITING APPROVAL, through the live `RefundRequestService.create`. After the two refund
    // data migrations above (it reads `clawed_amount` / `delivered_at` through the services) and
    // before `migrate:refund-requests-indexes`, whose unique build must see the rows it writes.
    {
        name: 'migrate:legacy-refunds-to-requests',
        file: 'scripts/migrate-legacy-refunds-to-requests.ts',
        dryRun: true,
        note: 'REFUNDS OWED BEFORE THE REFUND QUEUE ARE INVISIBLE TO IT — delivery-fee money waiting on the manual screen and paid bookings cancelled into refund_pending stay on tickets the new queue never reads, so nobody approves them and the customer is never paid',
    },
    // The only DESTRUCTIVE row. Last among the data migrations because it depends on none of
    // them and nothing depends on it — the collection is orphaned, so its position is free and
    // the safest free position is "after everything that reads data".
    {
        name: 'migrate:drop-agent-invites',
        file: 'scripts/migrate-drop-agent-invites.ts',
        dryRun: true,
        note: 'the deleted email-invite subsystem leaves a collection of pending invitations nothing will ever answer',
    },
    // Phase 5 Part E. Runs among the data migrations rather than at the end: nothing here
    // depends on it and it depends on nothing, but it SIGNS SOMEBODY OUT, so it belongs where
    // a `--dry-run` of the whole set will show it before the index builds start taking minutes.
    {
        name: 'migrate:retire-admin-role',
        file: 'scripts/migrate-retire-admin-role.ts',
        dryRun: true,
        note: "legacy users rows still carry roles:'admin' — inert in code since the cutover, but the rows a future regression would mint admin tokens from",
    },

    // ── Indexes, last: three of these claim uniqueness ───────────────────────
    {
        name: 'migrate:storefront-indexes',
        file: 'scripts/migrate-storefront-indexes.ts',
        dryRun: true,
        note: 'every public catalog request scans products',
    },
    {
        name: 'migrate:payment-indexes',
        file: 'scripts/migrate-payment-indexes.ts',
        dryRun: true,
        note: 'WEBHOOK DEDUP STOPS WORKING ENTIRELY — every gateway redelivery is reprocessed',
    },
    {
        name: 'migrate:admin-order-indexes',
        file: 'scripts/migrate-admin-order-indexes.ts',
        dryRun: true,
        note: 'two superseded single-field order indexes stay, costing writes and buying nothing',
    },
    {
        name: 'migrate:cod-late-deposit-index',
        file: 'scripts/migrate-cod-late-deposit-index.ts',
        dryRun: true,
        note: 'late-deposit uniqueness stays scoped to the agent, so a second agency cannot record one',
    },
    {
        name: 'migrate:customer-catalog-indexes',
        file: 'scripts/migrate-customer-catalog-indexes.ts',
        dryRun: true,
        note: 'WISHLIST AND RECENTLY-VIEWED DEDUPLICATION IS ENFORCED BY NOTHING — both repositories upsert against a unique index that is not there, so a double tap inserts a second row',
    },
    {
        name: 'migrate:admin-action-log',
        file: 'scripts/migrate-admin-action-log-indexes.ts',
        dryRun: true,
        note: 'admin_action_log has no TTL, so it grows without bound',
    },
    {
        name: 'migrate:review-indexes',
        file: 'scripts/migrate-review-indexes.ts',
        dryRun: true,
        note: 'ONE REVIEW PER AUTHOR IS ENFORCED BY NOTHING — the pre-check is a race, and duplicates inflate ratings and agent trust scores',
    },
    {
        name: 'migrate:booking-number-index',
        file: 'scripts/migrate-booking-number-index.ts',
        dryRun: true,
        note: "THE BOOKING HANDLE'S UNIQUENESS IS ENFORCED BY NOTHING — the generator's counter is the only guard, so a restored database that lost the counter re-issues numbers customers are already holding, silently",
    },
    {
        name: 'migrate:inventory-indexes',
        file: 'scripts/migrate-inventory-indexes.ts',
        dryRun: true,
        note: 'AN ORDER-PATH STOCK PROJECTION CAN APPLY TWICE — the idempotency pre-read is a race, so a retried payment webhook sells the same depot shelf twice; and the monthly storage run can issue two statements for one month',
    },
    {
        name: 'migrate:plan-quota-indexes',
        file: 'scripts/migrate-plan-quota-indexes.ts',
        dryRun: true,
        note: 'the plan-quota sweep collection-scans every owner it visits, and TWO ENFORCEMENT STAMPS PER OWNER become possible — the unique index is what stops two passes each believing they enforced the current plan',
    },
    {
        name: 'migrate:delivery-fee-proposal-indexes',
        file: 'scripts/migrate-delivery-fee-proposal-indexes.ts',
        dryRun: true,
        note: 'TWO PENDING DELIVERY-FEE CHANGES CAN STAND ON ONE SHIPMENT — the partial unique index is the independent guarantee behind the shipment-pointer CAS, and without it a vendor could approve both',
    },
    {
        name: 'migrate:role-closure-indexes',
        file: 'scripts/migrate-role-closure-indexes.ts',
        dryRun: true,
        note: 'A USER CAN HOLD TWO PENDING REQUESTS TO CLOSE THE SAME ROLE — two administrators asking at once both pass the pre-check, and the partial unique index is the only thing that stops it',
    },
    {
        name: 'migrate:payout-lifecycle-index',
        file: 'scripts/migrate-payout-lifecycle-index.ts',
        dryRun: true,
        note: 'AN OWNER CAN OPEN A SECOND PAYOUT WHILE THE FIRST STILL HOLDS THEIR MONEY — the legacy index constrains \'pending\' alone, so a payout left \'processing\' or \'failed\' (a transfer in flight, or one the gateway refused) frees them to request the same balance again and the platform owes it twice; and with no unique transfer reference, two payouts can claim one gateway transfer',
    },
    // Before the catch-all, and that is the point: `migrate:declared-indexes` would build the
    // partial index and never drop `email_1`, which is the half that actually fixes it.
    {
        name: 'migrate:vendor-email-index',
        file: 'scripts/migrate-vendor-email-index.ts',
        dryRun: true,
        note: 'ONLY ONE EMAIL-LESS ACCOUNT CAN EVER BECOME A VENDOR — the legacy unique email_1 counts a missing email as null, so the second agent, agency or customer without an email to add the vendor role (or register as one) is refused with 409 DATABASE_UNIQUE_CONSTRAINT_VIOLATION',
    },
    // REFUND-FLOW-PLAN § 3.1 (2026-10-05). Named, above the catch-all, because one of its
    // indexes is the ONLY race guard between two refunds of one order.
    {
        name: 'migrate:refund-requests-indexes',
        file: 'scripts/migrate-refund-requests-indexes.ts',
        dryRun: true,
        note: 'TWO REFUNDS OF ONE ORDER CAN BOTH SEND MONEY — the partial unique refund_one_open_per_source is the only guard (any pre-check is a race), and the callback, reconciliation and COD-release lookups scan the collection',
    },
    // SERVICE-LISTINGS-PLAN § C-7 (2026-10-19). Named, above the catch-all, because three of
    // its indexes are the ONLY race guards on a money path: one reveal per (lead, field), one
    // lead per (customer, listing, window), one active block per (customer, listing).
    {
        name: 'migrate:service-listings-indexes',
        file: 'scripts/migrate-service-listings-indexes.ts',
        dryRun: true,
        note: 'A CUSTOMER CAN BE CHARGED TWICE FOR ONE CONTACT — the unique (lead_id, field) on listing_reveals is the reveal\'s only idempotency guard under a double tap, and listing search has no text index without it',
    },
    // TEAM-ACCOUNTS-PLAN WP-7 (2026-11-16). Two non-unique indexes and no data — there is no
    // backfill, so nothing above has to run first. Named, above the catch-all, so the pair
    // behind the agency's region filters is visible in `migrate:status` by name.
    {
        name: 'migrate:shipment-region-indexes',
        file: 'scripts/migrate-shipment-region-indexes.ts',
        dryRun: true,
        note: "AN AGENCY'S REGION FILTER READS EVERY SHIPMENT IT EVER CARRIED — `?dropoffRegion=` and `?pickupRegion=` on the shipment list have no index, so each filtered page scans the agency's whole history and sorts it in memory",
    },
    // TEAM-ACCOUNTS-PLAN WP-0 (2026-11-16). Four new collections, no data. Named, above the
    // catch-all, because four of its indexes are uniqueness guards a pre-check cannot replace
    // and one is the activity log's retention.
    {
        name: 'migrate:team-indexes',
        file: 'scripts/migrate-team-indexes.ts',
        dryRun: true,
        note: 'ONE PERSON CAN HOLD TWO SEATS IN ONE BUSINESS — two acceptances of one invitation both pass the pre-check, and the partial unique team_one_seat_per_user is the only thing that stops it; and without team_activity_ttl the activity log is never trimmed to the 12 months the owner chose',
    },
    // TEAM-ACCOUNTS-PLAN WP-6 (2026-11-27). Five non-unique indexes and no data — order parts
    // have no backfill. Named, above the catch-all, so the indexes behind a location-limited
    // member's product and order lists are visible in `migrate:status` by name.
    {
        name: 'migrate:team-scope-indexes',
        file: 'scripts/migrate-team-scope-indexes.ts',
        dryRun: true,
        note: "A CLERK'S PRODUCT AND ORDER LISTS READ THE WHOLE SHOP — the location filters on products and orders have no index, so every page a location-limited member opens scans the vendor's whole catalogue and order history",
    },
    // TEAM-ACCOUNTS-PLAN WP-8 (2026-11-28). One UNIQUE index on the new per-location sales
    // rollup and one non-unique on reviews; no data (the nightly pass fills the rollup). Named,
    // above the catch-all, because the unique one is the nightly upsert's only duplicate guard.
    {
        name: 'migrate:team-insights-indexes',
        file: 'scripts/migrate-team-insights-indexes.ts',
        dryRun: true,
        note: "A LOCATION'S SALES CAN DOUBLE — the nightly per-location rollup upserts on (vendor, location, day) and vendor_location_sales_day_unique is the only thing stopping two racing passes writing two rows; and the seller's product-review list scans every review on the platform without review_by_vendor_product",
    },
    // TEAM-ACCOUNTS-PLAN WP-9 (2026-11-29). Two non-unique indexes and no data — an owner row
    // with no `recipientMemberId` reads as null. Named, above the catch-all, so the indexes
    // behind each recipient's notification inbox are visible in `migrate:status` by name.
    {
        name: 'migrate:team-notify-indexes',
        file: 'scripts/migrate-team-notify-indexes.ts',
        dryRun: true,
        note: "EVERY INBOX READS THE WHOLE BUSINESS'S HISTORY — once staff copies sit beside the owner's rows, the list, the unread count and mark-all-read filter on recipientMemberId with no index",
    },
    // REPEAT-PURCHASE-PRICE-PLAN D-12 (2026-12-24). One non-unique multikey index on orders
    // and no data. Named, above the catch-all, so the index behind the repeat-price lookup —
    // run on every cart add — is visible in `migrate:status` by name, and runs BEFORE the deploy.
    {
        name: 'migrate:repeat-price-index',
        file: 'scripts/migrate-repeat-price-index.ts',
        dryRun: true,
        note: "EVERY CART ADD READS THE CUSTOMER'S WHOLE ORDER HISTORY — the returning-customer price looks up this customer's latest order carrying the variant, and without order_customer_item_variant that is a scan of all their orders with the items filtered in memory",
    },
    // ── The catch-all, and it must stay LAST of all ──────────────────────────
    // Every row above builds a named handful somebody reasoned about. This one builds
    // everything the SCHEMAS declare that the database does not have — ~350 indexes on a
    // fresh production database, about twenty of them unique.
    //
    // Last for two independent reasons, and either alone would be enough:
    //
    //   1. It is an index build, so the ordering rule in this file's header applies: after
    //      every data migration, because a unique build fails outright on data a backfill
    //      has not yet reached its final shape on. It claims MORE uniqueness than the five
    //      above it put together.
    //   2. ⚠ It builds only what the declared-vs-live diff reports MISSING, so the named
    //      indexes the rows above create must already exist when it runs. Where a schema
    //      declares the same KEY one of them built under a chosen NAME, MongoDB refuses a
    //      second index on that key (IndexOptionsConflict, 85). Running this first would
    //      create those keys under Mongoose's default names and leave the named builds above
    //      to collide with them.
    {
        name: 'migrate:declared-indexes',
        file: 'scripts/migrate-declared-indexes.ts',
        dryRun: true,
        note: 'EVERY INDEX THE SCHEMAS DECLARE AND NO MIGRATION BUILDS IS ABSENT IN PRODUCTION — the first deploy measured 350 still missing after the other 22 ran. 83 of the 396 declared are UNIQUE, so one wallet per owner, one COD collection per shipment, SKU uniqueness and one channel identity per account are each enforced by nothing. Invisible in development, where autoIndex builds them all',
    },
];

// ─────────────────────────────────────────────────────────────────────────────
//  Registry integrity
// ─────────────────────────────────────────────────────────────────────────────

/** The two bindings this file is itself wired to; they are the runner, not migrations. */
const RUNNER_BINDINGS = new Set(['migrate:status', 'migrate:up']);

/**
 * Fail if `MIGRATIONS` and `package.json` disagree.
 *
 * Both directions matter. A binding with no row is an untracked migration — the original
 * finding, re-created. A row with no binding is a `--only` target that cannot be invoked
 * and a checksum of a file nobody runs.
 */
export function assertRegistryCovers(): void {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8')) as {
        scripts: Record<string, string>;
    };

    const bindings = Object.keys(pkg.scripts)
        .filter((key) => (key.startsWith('migrate:') || key.startsWith('backfill:')) && !RUNNER_BINDINGS.has(key))
        .sort();
    const registered = MIGRATIONS.map((m) => m.name).sort();

    const untracked = bindings.filter((b) => !registered.includes(b));
    const phantom = registered.filter((r) => !bindings.includes(r));
    const missingFiles = MIGRATIONS.filter((m) => !existsSync(path.join(REPO_ROOT, m.file)));
    const duplicated = registered.filter((name, i) => registered.indexOf(name) !== i);

    const problems: string[] = [];
    if (untracked.length > 0) {
        problems.push(
            `these npm bindings are migrations the ledger does not track: ${untracked.join(', ')}\n` +
            '  Add a row to MIGRATIONS in scripts/migrate.ts, in the position the order rules give it.'
        );
    }
    if (phantom.length > 0) {
        problems.push(`these MIGRATIONS rows have no npm binding: ${phantom.join(', ')}`);
    }
    if (duplicated.length > 0) {
        problems.push(`duplicated MIGRATIONS rows: ${[...new Set(duplicated)].join(', ')}`);
    }
    if (missingFiles.length > 0) {
        problems.push(`these MIGRATIONS rows point at files that do not exist: ${missingFiles.map((m) => m.file).join(', ')}`);
    }

    if (problems.length > 0) {
        throw new Error(`Migration registry is out of step with package.json:\n\n- ${problems.join('\n\n- ')}\n`);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Checksums
// ─────────────────────────────────────────────────────────────────────────────

/**
 * sha256 of the script source, with line endings normalised.
 *
 * The normalisation is not cosmetic: this repository is developed on Windows and deployed
 * on Linux, and a checkout under `core.autocrlf=true` would otherwise produce a different
 * digest for a byte-identical migration — reporting every one of them as `changed`
 * on the first run in a container.
 */
function checksumOf(file: string): string {
    const source = readFileSync(path.join(REPO_ROOT, file), 'utf-8').replace(/\r\n/g, '\n');
    return createHash('sha256').update(source).digest('hex');
}

// ─────────────────────────────────────────────────────────────────────────────
//  Status
// ─────────────────────────────────────────────────────────────────────────────

interface Resolved {
    migration: Migration;
    checksum: string;
    status: MigrationStatus;
    lastAppliedAt: Date | null;
    lastAppliedBy: string | null;
    lastDurationMs: number | null;
    attempts: number;
}

async function resolveAll(): Promise<Resolved[]> {
    const rows = await SchemaMigrationModel.find({ environment: ENVIRONMENT })
        .select('name checksum appliedAt appliedBy durationMs outcome')
        .lean()
        .exec();

    const byName = new Map<string, typeof rows>();
    for (const row of rows) {
        const list = byName.get(row.name) ?? [];
        list.push(row);
        byName.set(row.name, list);
    }

    return MIGRATIONS.map((migration) => {
        const mine = byName.get(migration.name) ?? [];
        const checksum = checksumOf(migration.file);
        const newest = [...mine].sort((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime())[0];
        return {
            migration,
            checksum,
            status: resolveMigrationStatus(mine, checksum),
            lastAppliedAt: newest?.appliedAt ?? null,
            lastAppliedBy: newest?.appliedBy ?? null,
            lastDurationMs: newest?.durationMs ?? null,
            attempts: mine.length,
        };
    });
}

const LABEL: Record<MigrationStatus, string> = {
    applied: '✔ applied',
    not_applied: '· not applied',
    changed: '⚠ applied-but-changed',
    failed: '✖ failed',
};

function printStatus(resolved: Resolved[]): void {
    const width = Math.max(...resolved.map((r) => r.migration.name.length));

    console.log(`\nLedger: ${mongoose.connection.name} · schema_migrations · environment "${ENVIRONMENT}"\n`);

    for (const row of resolved) {
        const when = row.lastAppliedAt
            ? `${row.lastAppliedAt.toISOString()} by ${row.lastAppliedBy} in ${row.lastDurationMs}ms`
            : '';
        console.log(
            `  ${row.migration.name.padEnd(width)}  ${LABEL[row.status].padEnd(22)}  ` +
            `${row.checksum.slice(0, 8)}  ${when}`
        );
        if (row.status === 'changed') {
            console.log(
                `  ${' '.repeat(width)}  ↳ the file has been EDITED since it last ran. ` +
                'The current version has never been applied here.'
            );
        }
        if (row.status !== 'applied') {
            console.log(`  ${' '.repeat(width)}  ↳ while unapplied: ${row.migration.note}`);
        }
    }

    const tally = (status: MigrationStatus): number => resolved.filter((r) => r.status === status).length;
    console.log(
        `\n  ${resolved.length} migration(s): ${tally('applied')} applied, ` +
        `${tally('not_applied')} not applied, ${tally('changed')} applied-but-changed, ${tally('failed')} failed\n`
    );
}

// ─────────────────────────────────────────────────────────────────────────────
//  Apply
// ─────────────────────────────────────────────────────────────────────────────

interface RunResult {
    exitCode: number | null;
    durationMs: number;
    tail: string;
}

/** Keep the last N lines of a child's output, for the ledger's `note` on a failure. */
const TAIL_LINES = 12;

/**
 * Run one migration through its npm binding.
 *
 * Output is TEE'd rather than buffered: an index build on a large collection can run for
 * minutes and an operator watching a silent terminal has no way to tell it apart from a
 * hang. The tail is kept in parallel, so a failure still lands something recognisable in
 * the ledger.
 *
 * `shell: true` because this is developed on Windows, where `npm` is `npm.cmd` and
 * `spawn('npm', …)` without a shell fails with ENOENT.
 */
function runBinding(binding: string, extraArgs: string[]): Promise<RunResult> {
    return new Promise((resolve) => {
        const started = Date.now();
        const args = ['run', binding, ...(extraArgs.length > 0 ? ['--', ...extraArgs] : [])];
        const child = spawn('npm', args, {
            cwd: REPO_ROOT,
            shell: true,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const tail: string[] = [];
        const capture = (chunk: Buffer, sink: NodeJS.WriteStream): void => {
            const text = chunk.toString();
            sink.write(text);
            for (const line of text.split('\n')) {
                tail.push(line);
                if (tail.length > TAIL_LINES) tail.shift();
            }
        };

        child.stdout.on('data', (chunk: Buffer) => capture(chunk, process.stdout));
        child.stderr.on('data', (chunk: Buffer) => capture(chunk, process.stderr));

        const finish = (exitCode: number | null): void => {
            resolve({ exitCode, durationMs: Date.now() - started, tail: tail.join('\n').trim().slice(0, 2000) });
        };

        child.on('error', (error) => {
            process.stderr.write(`\n  spawn failed: ${error.message}\n`);
            finish(null);
        });
        child.on('close', (code) => finish(code));
    });
}

const APPLIED_BY = `${userInfo().username}@${hostname()}`;

async function applyAll(only: string | null, dryRun: boolean): Promise<number> {
    const resolved = await resolveAll();

    let queue = resolved.filter((r) => needsApplying(r.status));
    if (only) {
        const target = resolved.find((r) => r.migration.name === only);
        if (!target) {
            throw new Error(
                `--only ${only}: no such migration. Known names:\n  ${MIGRATIONS.map((m) => m.name).join('\n  ')}`
            );
        }
        // `--only` names one deliberately, so it runs even when the ledger says `applied` —
        // every migration here is idempotent, and refusing would make the flag useless for
        // the case it exists for (re-running one after fixing its data).
        queue = [target];
    }

    if (queue.length === 0) {
        console.log('\n  Nothing to apply — every migration is applied at its current checksum.\n');
        return 0;
    }

    console.log(
        `\n  ${queue.length} migration(s) to ${dryRun ? 'REHEARSE' : 'apply'}, in declared order:\n` +
        queue.map((r) => `    ${r.migration.name}  (${r.status})`).join('\n') +
        '\n'
    );

    if (dryRun) {
        console.log('  DRY RUN — every script runs with --dry-run and NOTHING is written to the ledger.');
        console.log('  A rehearsal is not an application, and recording it as one would be the lie this ledger exists to prevent.\n');
    }

    let failures = 0;

    for (const row of queue) {
        console.log(`\n${'─'.repeat(78)}\n▶ ${row.migration.name}  [${row.status}]\n${'─'.repeat(78)}`);

        if (dryRun && !row.migration.dryRun) {
            console.log('  SKIPPED — this script has no --dry-run. Run it for real or not at all.');
            continue;
        }

        const result = await runBinding(row.migration.name, dryRun ? ['--dry-run'] : []);
        const ok = result.exitCode === 0;

        if (!dryRun) {
            await SchemaMigrationModel.create({
                name: row.migration.name,
                checksum: row.checksum,
                environment: ENVIRONMENT,
                appliedAt: new Date(),
                appliedBy: APPLIED_BY,
                durationMs: result.durationMs,
                outcome: ok ? 'success' : 'failed',
                exitCode: result.exitCode,
                note: ok ? null : result.tail || null,
            });
        }

        console.log(
            `\n  ${ok ? '✔' : '✖'} ${row.migration.name} — exit ${result.exitCode ?? 'none'} in ${result.durationMs}ms` +
            `${dryRun ? ' (rehearsal, not ledgered)' : ' (ledgered)'}`
        );

        if (!ok) {
            failures += 1;
            // Stop. The order is declared because later migrations assume earlier ones ran;
            // carrying on past a failure applies a migration against a shape that is not the
            // one it was written for, which is how a bad deploy becomes a bad database.
            console.error(
                '\n  STOPPING. The remaining migrations are not attempted — the order is declared ' +
                'because later ones assume earlier ones ran.\n' +
                `  Fix the cause, then re-run: npm run migrate:up${only ? ` -- --only ${only}` : ''}\n`
            );
            break;
        }
    }

    return failures;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Entry
// ─────────────────────────────────────────────────────────────────────────────

function usage(): void {
    console.log(`
  npm run migrate:status                                    what has run in this environment
  npm run migrate:up                                        apply everything unapplied, in order
  npm run migrate:up -- --only <name>                       apply exactly one, even if applied
  npm run migrate:up -- --dry-run                           rehearse; write nothing to the ledger

  Names:
${MIGRATIONS.map((m) => `    ${m.name}`).join('\n')}
`);
}

async function main(): Promise<void> {
    const argv = process.argv.slice(2);
    const command = argv.find((a) => !a.startsWith('--')) ?? 'status';

    if (command === 'help' || argv.includes('--help')) {
        usage();
        return;
    }
    if (command !== 'status' && command !== 'up') {
        throw new Error(`Unknown command "${command}". Expected "status" or "up".`);
    }

    const dryRun = argv.includes('--dry-run');
    const onlyIndex = argv.indexOf('--only');
    const only = onlyIndex >= 0 ? argv[onlyIndex + 1] ?? null : null;
    if (onlyIndex >= 0 && !only) {
        throw new Error('--only needs a migration name. Run `npm run migrate:status` for the list.');
    }

    // Before touching the database: the registry and package.json must agree. A status
    // report that silently omits a migration is worse than no report.
    assertRegistryCovers();

    // No `autoIndex: false` here, deliberately, even though `lifecycle.ts` now sets it in
    // production. The ledger's own index is the one thing that cannot be created by a
    // ledgered migration without circularity, and the collection is one row per migration
    // plus one per re-run — the build is instant and this process is the only writer.
    await mongoose.connect(MONGO_URI);

    try {
        if (command === 'status') {
            printStatus(await resolveAll());
            return;
        }

        const failures = await applyAll(only, dryRun);
        printStatus(await resolveAll());
        if (failures > 0) process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}

/**
 * Run only when INVOKED, never when imported.
 *
 * `scripts/test/test-system.ts` imports `MIGRATIONS` and `assertRegistryCovers` so the
 * registry's closure is asserted by the suite rather than only by whoever happens to run
 * `migrate:status` next. Without this guard that import would APPLY EVERY MIGRATION as a
 * side effect of a DB-free unit test.
 */
if (require.main === module) {
    main().catch((error: unknown) => {
        console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
    });
}

/**
 * Migration: build the team-accounts indexes (modules/team, TEAM-ACCOUNTS-PLAN § 3.5).
 *
 * An INDEX migration and nothing else — all four collections are new, and there is no data to
 * move (pre-production: schema changes arrive through model defaults and seeds).
 *
 * ── Why it cannot be left to autoIndex ──────────────────────────────────────
 * `autoIndex` is OFF in production (`lifecycle.ts`). Five of these are CORRECTNESS:
 *
 *   ⚠ `team_one_seat_per_user` — PARTIAL unique on (business, user) where `is_member: true`.
 *   Accepting an invitation pre-checks, and a pre-check is a race: two acceptances at the same
 *   instant (two tabs, or a link opened twice) would both see no seat, and one person would
 *   then hold two seats in one business and be counted twice against the plan limit.
 *
 *   ⚠ `team_one_invite_per_address` — PARTIAL unique on (business, invite.address) where
 *   `status: 'invited'`. Without it a double-clicked "Invite" sends two live links.
 *
 *   ⚠ `team_invite_token` — PARTIAL unique on `invite.token_hash` where `status: 'invited'`.
 *   It is also the lookup every invitation link is resolved through.
 *
 *   ⚠ `team_role_name_per_business` — unique on (business, name_key).
 *
 *   ⚠ `team_activity_ttl` — the 12-month retention the owner chose (Q-8). Without it the
 *   activity log grows forever and "kept 12 months" is a sentence in a policy, not a fact.
 *
 * Mirrors the declarations in the four `modules/team/models/*.model.ts` files BY NAME, so the
 * declared-vs-live diff reads "no drift".
 *
 * Idempotent: `createIndex` on an existing index with the same spec is a no-op.
 *
 * Run:  npx ts-node scripts/migrate-team-indexes.ts [--dry-run]
 *       (npm run migrate:team-indexes)
 */
import dotenv from 'dotenv';
dotenv.config();
import mongoose, { IndexDirection } from 'mongoose';
import { COLLECTIONS } from '../src/core/database/collections';

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/jovi-mall';
const DRY_RUN = process.argv.includes('--dry-run');

/** 365 days — must equal `TEAM_ACTIVITY_TTL_SECONDS` in team-activity.model.ts (`test:team` checks). */
const TEAM_ACTIVITY_TTL_SECONDS = 365 * 24 * 60 * 60;

interface PlannedIndex {
  collection: string;
  name: string;
  key: Record<string, IndexDirection>;
  options?: Record<string, unknown>;
  why: string;
}

export const PLANNED: PlannedIndex[] = [
  // ── team_members ───────────────────────────────────────────────────────────
  {
    collection: COLLECTIONS.TEAM_MEMBER,
    name: 'team_one_seat_per_user',
    key: { business_type: 1, business_id: 1, user_id: 1 },
    options: { unique: true, partialFilterExpression: { is_member: true } },
    why: 'one seat per person per business (active or suspended) — the guarantee behind acceptance',
  },
  {
    collection: COLLECTIONS.TEAM_MEMBER,
    name: 'team_one_invite_per_address',
    key: { business_type: 1, business_id: 1, 'invite.address': 1 },
    options: { unique: true, partialFilterExpression: { status: 'invited' } },
    why: 'one live invitation per address per business',
  },
  {
    collection: COLLECTIONS.TEAM_MEMBER,
    name: 'team_invite_token',
    key: { 'invite.token_hash': 1 },
    options: { unique: true, partialFilterExpression: { status: 'invited' } },
    why: 'the invitation-link lookup; no two invitations share a token',
  },
  {
    collection: COLLECTIONS.TEAM_MEMBER,
    name: 'team_by_user_status',
    key: { user_id: 1, status: 1 },
    why: "a person's workspaces — read at every sign-in",
  },
  {
    collection: COLLECTIONS.TEAM_MEMBER,
    name: 'team_by_business_status_joined',
    key: { business_type: 1, business_id: 1, status: 1, joined_at: 1 },
    why: "a business's roster, and the plan-quota sweep (oldest first)",
  },
  // ── team_roles ─────────────────────────────────────────────────────────────
  {
    collection: COLLECTIONS.TEAM_ROLE,
    name: 'team_role_name_per_business',
    key: { business_type: 1, business_id: 1, name_key: 1 },
    options: { unique: true },
    why: 'one custom role per name per business',
  },
  // ── team_member_events (no TTL — kept indefinitely) ────────────────────────
  {
    collection: COLLECTIONS.TEAM_MEMBER_EVENT,
    name: 'team_event_by_business',
    key: { business_type: 1, business_id: 1, created_at: -1 },
    why: "the owner's audit view, newest first",
  },
  {
    collection: COLLECTIONS.TEAM_MEMBER_EVENT,
    name: 'team_event_by_member',
    key: { member_id: 1, created_at: -1 },
    why: "one member's access history",
  },
  // ── team_activity (12-month TTL) ───────────────────────────────────────────
  {
    collection: COLLECTIONS.TEAM_ACTIVITY,
    name: 'team_activity_ttl',
    key: { created_at: 1 },
    options: { expireAfterSeconds: TEAM_ACTIVITY_TTL_SECONDS },
    why: 'the 12-month retention of the activity log',
  },
  {
    collection: COLLECTIONS.TEAM_ACTIVITY,
    name: 'team_activity_by_business',
    key: { business_type: 1, business_id: 1, created_at: -1 },
    why: "the owner's activity view, newest first",
  },
  {
    collection: COLLECTIONS.TEAM_ACTIVITY,
    name: 'team_activity_by_actor',
    key: { business_type: 1, business_id: 1, actor_user_id: 1, created_at: -1 },
    why: "the owner's activity view filtered to one person",
  },
  // ── auth_one_time_codes (WP-5: workspace tickets + handoff codes) ──────────
  // Declared in `modules/auth/models/auth-one-time-code.model.ts`. Short-lived sign-in secrets.
  {
    collection: COLLECTIONS.AUTH_ONE_TIME_CODE,
    name: 'auth_otc_hash',
    key: { hash: 1 },
    options: { unique: true },
    why: 'the redemption lookup; no two secrets share a digest',
  },
  {
    collection: COLLECTIONS.AUTH_ONE_TIME_CODE,
    name: 'auth_otc_ttl',
    key: { expires_at: 1 },
    options: { expireAfterSeconds: 0 },
    why: 'housekeeping only — redemption filters expires_at itself; this stops the collection growing',
  },
];

async function main(): Promise<void> {
  await mongoose.connect(MONGO_URI);
  console.log(`Connected${DRY_RUN ? '  (DRY RUN — nothing will be written)' : ''}`);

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

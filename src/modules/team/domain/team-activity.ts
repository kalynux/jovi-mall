import type { TeamActivityOutcome } from '../models/team-activity.model';
import { TeamBusinessType, findPermission, isTeamBusinessType } from './team-permission.catalog';
import { LOCATION_KINDS, LocationKind } from './team-scope.types';

/**
 * The activity log's PURE half (TEAM-ACCOUNTS-PLAN § WP-10, § 3.5 `team_activity`, D-7/Q-8).
 *
 * Everything here is DB-free and request-free so `test:team-activity` can drive it on plain
 * values: which requests are recorded, how the route TEMPLATE and the target ids are recovered
 * from what Express leaves on the request, how a status becomes an outcome, and how the owner's
 * view merges two sorted sources into one correctly paginated list.
 *
 * The write path is `api/middlewares/team-permission.middleware.ts` (the `finish` hook) →
 * `services/team-activity.recorder.ts` (the best-effort write). The read path is
 * `services/team-activity.service.ts`.
 *
 * ⛔ **Nothing in the activity path reads a request BODY.** Bodies carry addresses, phone
 * numbers and prices; the template, the path parameters and the outcome say what was done
 * without copying any of it. `test:team-activity` scans every file of the path for it.
 */

// ─────────────────────────────────────────────────────────────────────────────
//  Who and when
// ─────────────────────────────────────────────────────────────────────────────

/** Reads are never recorded. HEAD and OPTIONS are reads too (the set `requireAuth`'s detector uses). */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isRecordedMethod(method: string | null | undefined): boolean {
  if (typeof method !== 'string' || method.length === 0) return false;
  return !READ_METHODS.has(method.toUpperCase());
}

/**
 * Whether a route declaration produces an activity row.
 *
 * `personal()` is SKIPPED: it marks the person's own things (`/me/*`, their inbox and devices,
 * sign-in plumbing), which are about the person and not the business, and which an owner has no
 * business auditing — a staff member changing their own notification language is not something
 * done *in* the shop. An absent declaration is skipped too (nothing declared, nothing to name).
 */
export function isRecordedDeclaration(declaration: unknown): declaration is string {
  return typeof declaration === 'string' && declaration.length > 0 && declaration !== 'personal';
}

/** 2xx → success · 403 → refused · anything else → failed (§ WP-10). */
export function outcomeOf(statusCode: number): TeamActivityOutcome {
  if (statusCode >= 200 && statusCode < 300) return 'success';
  if (statusCode === 403) return 'refused';
  return 'failed';
}

// ─────────────────────────────────────────────────────────────────────────────
//  The route template and its ids
// ─────────────────────────────────────────────────────────────────────────────

const MAX_ROUTE_LENGTH = 300;
const MAX_TARGET_KEYS = 10;
const MAX_TARGET_VALUE_LENGTH = 120;
/** A Mongo field name we are willing to store: no `.`, no leading `$`. */
const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

/** `baseUrl` + a router-relative path, with one slash between and no trailing slash. */
export function joinRouteTemplate(baseUrl: string, routePath: string): string {
  const joined = `${baseUrl ?? ''}/${routePath ?? ''}`.replace(/\/{2,}/g, '/');
  const trimmed = joined.length > 1 ? joined.replace(/\/+$/, '') : joined;
  return trimmed.length === 0 ? '/' : trimmed;
}

const splitPath = (path: string): string[] => path.split('/').filter((s) => s.length > 0);

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The params of `path` under `template`, or `null` when it does not match. Literal segments
 * compare case-insensitively (Express's default); a `:name` segment captures one segment.
 * Templates this cannot read (optional params, wildcards, regex groups) answer `null`, which
 * sends the caller to the generalising fallback rather than to a wrong answer.
 */
export function matchRouteTemplate(template: string, path: string): Record<string, string> | null {
  const t = splitPath(template);
  const p = splitPath(path);
  if (t.length !== p.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < t.length; i++) {
    const seg = t[i];
    if (seg.startsWith(':')) {
      const name = seg.slice(1);
      if (!/^\w+$/.test(name)) return null;
      params[name] = safeDecode(p[i]);
    } else {
      if (/[*?()]/.test(seg)) return null;
      if (seg.toLowerCase() !== p[i].toLowerCase()) return null;
    }
  }
  return params;
}

/** A concrete segment that is an identifier, not a word: an ObjectId, a UUID, a token, a number. */
export function looksLikeId(segment: string): boolean {
  if (/^[a-f0-9]{24}$/i.test(segment)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return true;
  if (/^\d+$/.test(segment)) return true;
  if (!/^[A-Za-z0-9_.~-]+$/.test(segment)) return true; // percent-encoded or otherwise odd: never a route word
  // Tracking numbers, codes, tokens. A word of letters and hyphens is never an id, however long
  // (`/notification-preferences` is a route word).
  return segment.length >= 8 && /\d/.test(segment);
}

/**
 * Turn a path that may hold concrete values into a TEMPLATE: a segment equal to a known param
 * value becomes `:<that param>`, any other identifier-looking segment becomes `:id` (`:id2`, …).
 * Placeholders already present are kept. Needed because Express's `req.baseUrl` is CONCRETE —
 * a router mounted at `/products/:productId/variants` reports the real id there.
 */
export function templatise(path: string, known: Readonly<Record<string, string>> = {}): string {
  const byValue = new Map<string, string>();
  for (const [key, value] of Object.entries(known)) {
    if (typeof value === 'string' && value.length > 0 && !byValue.has(value)) byValue.set(value, key);
  }
  const used = new Set<string>(splitPath(path).filter((s) => s.startsWith(':')).map((s) => s.slice(1)));
  const fresh = (): string => {
    let name = 'id';
    for (let n = 2; used.has(name); n++) name = `id${n}`;
    used.add(name);
    return name;
  };
  const segments = splitPath(path).map((seg) => {
    if (seg.startsWith(':')) return seg;
    const decoded = safeDecode(seg);
    // Words are never replaced, even when a param happens to hold the same word (`:role` =
    // `vendor` must not turn `/api/vendor` into `/api/:role`).
    if (!looksLikeId(decoded)) return seg;
    const key = byValue.get(decoded);
    if (key !== undefined && /^\w+$/.test(key) && !used.has(key)) {
      used.add(key);
      return `:${key}`;
    }
    return `:${fresh()}`;
  });
  return `/${segments.join('/')}`;
}

/** Strings only, bounded, Mongo-safe keys. Ids are not sensitive; this only bounds the row. */
export function sanitiseTargetIds(params: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!params || typeof params !== 'object') return out;
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_TARGET_KEYS) break;
    if (!SAFE_KEY.test(key) || typeof value !== 'string' || value.length === 0) continue;
    out[key] = value.slice(0, MAX_TARGET_VALUE_LENGTH);
  }
  return out;
}

export interface ActivityRouteInput {
  /** `req.baseUrl` when the route was DECLARED (by `finish` Express may have restored it). */
  baseUrl: string;
  /** `req.route.path` when the route was declared — null for a router-level declaration. */
  declaredRoutePath: string | null;
  /** `req.params` when the route was declared. */
  declaredParams: Readonly<Record<string, string>>;
  /** `req.route.path` at `finish` — set when a route matched after a router-level declaration. */
  liveRoutePath: string | null;
  /** `req.originalUrl` without its query string. */
  concretePath: string;
}

/**
 * The route TEMPLATE and the target ids of a recorded request: `req.baseUrl + req.route.path`
 * and `req.params`, recovered robustly.
 *
 * Why not just read them at `finish`: Express RESTORES `req.baseUrl` and `req.params` as an error
 * travels out of a router, and a router-level declaration (the team routers'
 * `router.use(requirePermission.ownerOnly())`) runs before any route has matched — so a refusal
 * there finishes with no `req.route` at all. The order of preference:
 *   1. the route seen at DECLARATION time (per-route declarations — the common case);
 *   2. the route seen at FINISH (a router-level declaration whose route then matched);
 *   3. the concrete path, generalised (a router-level refusal: `/members/<id>/suspend` →
 *      `/members/:id/suspend`).
 * A candidate is used only if the concrete path actually MATCHES it — a stale `req.route` from a
 * router the request fell through is rejected by that check.
 */
export function resolveActivityRoute(input: ActivityRouteInput): { route: string; targetIds: Record<string, string> } {
  const known = sanitiseTargetIds(input.declaredParams);
  const concrete = input.concretePath || '/';
  // Only the (concrete) base is generalised; the route path is already a template from the code.
  const base = templatise(input.baseUrl || '/', known);
  for (const candidate of [input.declaredRoutePath, input.liveRoutePath]) {
    if (typeof candidate !== 'string') continue;
    const template = joinRouteTemplate(base, candidate);
    const params = matchRouteTemplate(template, concrete);
    if (params) return { route: template.slice(0, MAX_ROUTE_LENGTH), targetIds: sanitiseTargetIds(params) };
  }
  const template = templatise(joinRouteTemplate('', concrete), known);
  const params = matchRouteTemplate(template, concrete) ?? {};
  return { route: template.slice(0, MAX_ROUTE_LENGTH), targetIds: sanitiseTargetIds(params) };
}

// ─────────────────────────────────────────────────────────────────────────────
//  The location (optional)
// ─────────────────────────────────────────────────────────────────────────────

export interface ActivityLocation {
  kind: LocationKind;
  id: string;
  agency_id: string | null;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * A location a handler noted on the response (`res.locals.teamActivityLocation`), validated, or
 * null. No query is ever made for it (§ WP-10): it is only recorded when the request already
 * resolved one. Today no handler notes one, so `location` is null on every row.
 */
export function activityLocationOf(value: unknown): ActivityLocation | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { kind?: unknown; id?: unknown; agency_id?: unknown };
  if (!(LOCATION_KINDS as readonly unknown[]).includes(v.kind)) return null;
  const id = v.id == null ? '' : String(v.id);
  if (!OBJECT_ID.test(id)) return null;
  const agencyId = v.agency_id == null ? null : String(v.agency_id);
  if (v.kind === 'agency_depot' && (agencyId === null || !OBJECT_ID.test(agencyId))) return null;
  return { kind: v.kind as LocationKind, id, agency_id: v.kind === 'agency_depot' ? agencyId : null };
}

// ─────────────────────────────────────────────────────────────────────────────
//  The record
// ─────────────────────────────────────────────────────────────────────────────

export interface ActivityFacts {
  method: string;
  statusCode: number;
  declaration: unknown;
  role: unknown;
  businessId: string | null;
  userId: string | null;
  /** Null for the owner. */
  memberId: string | null;
  requestId: string | null;
  route: string;
  targetIds: Record<string, string>;
  location: ActivityLocation | null;
}

/** What is written to `team_activity` — the § 3.5 fields, and nothing from the body. */
export interface TeamActivityRecord {
  business_type: TeamBusinessType;
  business_id: string;
  actor_user_id: string;
  actor_member_id: string | null;
  permission: string;
  method: string;
  route: string;
  target_ids: Record<string, string>;
  location: ActivityLocation | null;
  status_code: number;
  outcome: TeamActivityOutcome;
  request_id: string | null;
}

/** The row for these facts, or null when the request is not one the log records. */
export function buildActivityRecord(facts: ActivityFacts): TeamActivityRecord | null {
  if (!isRecordedMethod(facts.method)) return null;
  if (!isRecordedDeclaration(facts.declaration)) return null;
  if (!isTeamBusinessType(facts.role)) return null;
  if (!facts.businessId || !OBJECT_ID.test(facts.businessId)) return null;
  if (!facts.userId || !OBJECT_ID.test(facts.userId)) return null;
  const memberId = facts.memberId && OBJECT_ID.test(facts.memberId) ? facts.memberId : null;
  return {
    business_type: facts.role,
    business_id: facts.businessId,
    actor_user_id: facts.userId,
    actor_member_id: memberId,
    permission: facts.declaration.slice(0, 60),
    method: facts.method.toUpperCase().slice(0, 10),
    route: facts.route.slice(0, MAX_ROUTE_LENGTH),
    target_ids: sanitiseTargetIds(facts.targetIds),
    location: facts.location,
    status_code: facts.statusCode,
    outcome: outcomeOf(facts.statusCode),
    request_id: typeof facts.requestId === 'string' && facts.requestId.length > 0 ? facts.requestId.slice(0, 100) : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  The owner's view
// ─────────────────────────────────────────────────────────────────────────────

/** The permission a `team_member_events` row is filed under: every team change is `team.manage`. */
export const TEAM_EVENTS_PERMISSION = 'team.manage';

/** Recorded for routes declared `requirePermission.ownerOnly()`. */
export const OWNER_ONLY_DECLARATION = 'owner_only';
export const OWNER_ONLY_LABEL = 'Owner-only action';

/** The catalog label of a recorded permission (the key itself when the catalog no longer has it). */
export function permissionLabelOf(businessType: TeamBusinessType, key: string): string {
  if (key === OWNER_ONLY_DECLARATION) return OWNER_ONLY_LABEL;
  return findPermission(businessType, key)?.label ?? key;
}

/** A `permission` filter the owner may send: a key of this business type, or `owner_only`. */
export function isActivityPermissionFilter(businessType: TeamBusinessType, key: string): boolean {
  return key === OWNER_ONLY_DECLARATION || findPermission(businessType, key) !== undefined;
}

export type ActivitySource = 'activity' | 'event';

export interface MergeItem {
  at: Date;
  /** The row's `_id` as hex. */
  id: string;
  source: ActivitySource;
}

/**
 * Newest first; ties broken by source, then by id descending. Each source is read sorted
 * `{ created_at: -1, _id: -1 }`, which this order agrees with inside one source — the property
 * the merge below depends on.
 */
export function compareNewestFirst(a: MergeItem, b: MergeItem): number {
  const dt = b.at.getTime() - a.at.getTime();
  if (dt !== 0) return dt;
  if (a.source !== b.source) return a.source === 'activity' ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/** The view's limits. A deeper page is refused, not served slowly: narrow the window instead. */
export const ACTIVITY_PAGE_LIMIT_MAX = 100;
export const ACTIVITY_MAX_DEPTH = 5000;

/**
 * How many rows to read from EACH source for page `page` of size `limit`: the first
 * `page × limit`. Any row of the merged page `[offset, offset + limit)` is among the first
 * `offset + limit` rows of its own source, because every row ahead of it in its source is also
 * ahead of it in the merge — so reading that many from each side is always enough, and exact.
 */
export function mergeDepth(page: number, limit: number): number {
  return Math.max(0, page) * Math.max(0, limit);
}

/**
 * Merge two lists that are each already sorted by {@link compareNewestFirst} and return the
 * window `[offset, offset + limit)` of the combined order. A two-pointer walk, no re-sort.
 */
export function mergeNewestFirst<T extends MergeItem>(a: readonly T[], b: readonly T[], offset: number, limit: number): T[] {
  const out: T[] = [];
  let i = 0;
  let j = 0;
  let k = 0;
  const end = offset + limit;
  while (k < end && (i < a.length || j < b.length)) {
    let next: T;
    if (j >= b.length || (i < a.length && compareNewestFirst(a[i], b[j]) <= 0)) next = a[i++];
    else next = b[j++];
    if (k >= offset) out.push(next);
    k++;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
//  The date window
// ─────────────────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;
/** Without `from`, the view shows the last 30 days before `to`. */
export const ACTIVITY_DEFAULT_WINDOW_DAYS = 30;
/** A window may span at most 90 days (the row ages out at 365, Q-8). */
export const ACTIVITY_MAX_WINDOW_DAYS = 90;

/**
 * The window to read: `to` defaults to now, `from` to `to − 30 days`. Refused (a message) when
 * `from` is after `to` or the span is longer than 90 days.
 */
export function resolveActivityWindow(
  from: Date | undefined,
  to: Date | undefined,
  now: Date,
): { from: Date; to: Date } | { error: string } {
  const end = to ?? now;
  const start = from ?? new Date(end.getTime() - ACTIVITY_DEFAULT_WINDOW_DAYS * DAY_MS);
  if (start.getTime() > end.getTime()) return { error: '`from` must be before `to`' };
  if (end.getTime() - start.getTime() > ACTIVITY_MAX_WINDOW_DAYS * DAY_MS) {
    return { error: `The window may span at most ${ACTIVITY_MAX_WINDOW_DAYS} days` };
  }
  return { from: start, to: end };
}

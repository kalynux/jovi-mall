/**
 * test:team-activity — the owner's activity log (TEAM-ACCOUNTS-PLAN WP-10). DB-free.
 *
 *   § 1  who and when — the non-GET filter, `personal()` skipped, non-business sessions skipped
 *   § 2  the outcome mapping (2xx success · 403 refused · else failed)
 *   § 3  the route TEMPLATE and target ids — join, match, templatise, the three-candidate resolver
 *   § 4  the real Express hook, in-process on a loopback port with `TeamActivityModel.create`
 *        stubbed: a staff write recorded once, a read not at all, a per-route refusal and a
 *        router-level refusal each recorded EXACTLY once as `refused`, a request passing two
 *        declarations recorded once, a params-mounted router's concrete base templatised, the
 *        owner recorded with a null member, and a failing store (rejecting AND throwing) that
 *        never fails the request
 *   § 5  the merge and its pagination (pure) — exact windows across both sources, ties, depth
 *   § 6  the date window and the strict query schema
 *   § 7  ⛔ source scans — the write is never awaited and has one call site; no `req.body` /
 *        `.body` anywhere in the activity path; the write failure is caught on both the sync and
 *        the async side; the routes; the package bindings
 *
 * The only network use is a loopback HTTP server (§ 4) — no Mongo, no Redis.
 *
 * Run: npm run test:team-activity
 */
import { execSync } from 'child_process';
import { readFileSync } from 'fs';
import http from 'http';
import path from 'path';
import express, { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';

import { requirePermission, activityRecordOf } from '../../src/api/middlewares/team-permission.middleware';
import {
  ACTIVITY_MAX_DEPTH,
  ACTIVITY_MAX_WINDOW_DAYS,
  MergeItem,
  OWNER_ONLY_LABEL,
  TEAM_EVENTS_PERMISSION,
  activityLocationOf,
  buildActivityRecord,
  compareNewestFirst,
  isActivityPermissionFilter,
  isRecordedDeclaration,
  isRecordedMethod,
  joinRouteTemplate,
  looksLikeId,
  matchRouteTemplate,
  mergeDepth,
  mergeNewestFirst,
  outcomeOf,
  permissionLabelOf,
  resolveActivityRoute,
  resolveActivityWindow,
  templatise,
} from '../../src/modules/team/domain/team-activity';
import { TeamActivityModel } from '../../src/modules/team/models/team-activity.model';
import { teamActivityWriteFailures } from '../../src/modules/team/services/team-activity.recorder';
import { ActivityQuerySchema } from '../../src/modules/team/validators/team-activity.validators';
import { TeamContext, ownerTeamContext } from '../../src/modules/team/domain/team-context.types';
import { ALL_LOCATIONS_SCOPE } from '../../src/modules/team/domain/team-scope.types';

let passed = 0;
let failed = 0;

async function assert(name: string, fn: () => boolean | Promise<boolean>): Promise<void> {
  try {
    if (await fn()) {
      console.log(`  ✅ ${name}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${name}`);
      failed++;
    }
  } catch (err) {
    console.error(`  ❌ THROW: ${name} — ${(err as Error).message}`);
    failed++;
  }
}

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

/** Comments out, strings kept (the stripper test:team-api uses). */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += next ?? ''; i += 2; continue; }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The body of the function declared by `signature` (brace-matched). */
function functionBody(code: string, signature: string): string {
  const at = code.indexOf(signature);
  if (at === -1) return '';
  const open = code.indexOf('{', code.indexOf(')', at));
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') {
      depth--;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  return '';
}

const OID = (): string => new Types.ObjectId().toHexString();

async function main(): Promise<void> {
  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 1 who and when');

  await assert('non-GET methods are recorded; GET, HEAD, OPTIONS are not (any case)', () =>
    ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'patch'].every(isRecordedMethod)
    && !['GET', 'HEAD', 'OPTIONS', 'get', '', undefined, null].some((m) => isRecordedMethod(m as string)));
  await assert('declarations: a key and owner_only are recorded; personal() and nothing are not', () =>
    isRecordedDeclaration('orders.manage') && isRecordedDeclaration('owner_only')
    && !isRecordedDeclaration('personal') && !isRecordedDeclaration(undefined) && !isRecordedDeclaration(''));

  const base = {
    method: 'POST', statusCode: 200, declaration: 'orders.manage', role: 'vendor', businessId: OID(), userId: OID(),
    memberId: OID(), requestId: 'req-1', route: '/api/vendor/orders/:id/confirm', targetIds: { id: 'abc' }, location: null,
  };
  await assert('buildActivityRecord: a staff write → a row with every § 3.5 field and nothing else', () => {
    const row = buildActivityRecord(base);
    return !!row && JSON.stringify(Object.keys(row).sort()) === JSON.stringify([
      'actor_member_id', 'actor_user_id', 'business_id', 'business_type', 'location', 'method', 'outcome',
      'permission', 'request_id', 'route', 'status_code', 'target_ids',
    ]) && row.outcome === 'success' && row.actor_member_id === base.memberId;
  });
  await assert('…a GET, a personal() declaration, a customer / agent / admin session → no row', () =>
    buildActivityRecord({ ...base, method: 'GET' }) === null
    && buildActivityRecord({ ...base, declaration: 'personal' }) === null
    && ['customer', 'agent', 'admin', undefined].every((role) => buildActivityRecord({ ...base, role }) === null));
  await assert('…an owner (memberId null) is recorded, with a null member', () => {
    const row = buildActivityRecord({ ...base, memberId: null });
    return !!row && row.actor_member_id === null;
  });
  await assert('…no business or user id (unauthenticated) → no row', () =>
    buildActivityRecord({ ...base, businessId: null }) === null && buildActivityRecord({ ...base, userId: 'nope' }) === null);

  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 2 the outcome mapping');

  await assert('2xx → success (200, 201, 204, 299)', () => [200, 201, 204, 299].every((s) => outcomeOf(s) === 'success'));
  await assert('403 → refused', () => outcomeOf(403) === 'refused');
  await assert('anything else → failed (400, 401, 404, 409, 422, 500, 302)', () =>
    [400, 401, 404, 409, 422, 500, 302].every((s) => outcomeOf(s) === 'failed'));

  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 3 the route template and target ids');

  const id1 = OID();
  const id2 = OID();
  await assert('joinRouteTemplate: baseUrl + route path, one slash, no trailing slash', () =>
    joinRouteTemplate('/api/vendor', '/orders/:id') === '/api/vendor/orders/:id'
    && joinRouteTemplate('/api/vendor/team', '/') === '/api/vendor/team'
    && joinRouteTemplate('', '/') === '/' && joinRouteTemplate('/api/', '//x/') === '/api/x');
  await assert('matchRouteTemplate captures params, compares literals case-insensitively, refuses a mismatch', () => {
    const m = matchRouteTemplate('/api/vendor/orders/:id/status', `/api/Vendor/orders/${id1}/status`);
    return m?.id === id1 && matchRouteTemplate('/api/vendor/orders/:id', '/api/vendor/orders') === null
      && matchRouteTemplate('/a/:id?', '/a/b') === null && matchRouteTemplate('/a/*', '/a/b') === null;
  });
  await assert('looksLikeId: ObjectIds, UUIDs, numbers, tracking numbers — never route words', () =>
    looksLikeId(id1) && looksLikeId('123') && looksLikeId('ACR-260101-120000-AB12C')
    && looksLikeId('3f2504e0-4f89-11d3-9a0c-0305e82c3301')
    && !['orders', 'notification-preferences', 'basic-setup', 'v2', 'members'].some(looksLikeId));
  await assert('templatise: a known param value becomes :name, other ids :id / :id2, words stay', () =>
    templatise(`/api/vendor/products/${id1}/variants/${id2}`, { productId: id1 }) === '/api/vendor/products/:productId/variants/:id'
    && templatise(`/a/${id1}/b/${id2}`) === '/a/:id/b/:id2'
    && templatise('/api/vendor/roles/vendor', { role: 'vendor' }) === '/api/vendor/roles/vendor');
  await assert('resolver 1: a per-route declaration → baseUrl + route.path, params from the path', () => {
    const r = resolveActivityRoute({
      baseUrl: '/api/vendor', declaredRoutePath: '/orders/:orderId/status', declaredParams: { orderId: id1 },
      liveRoutePath: null, concretePath: `/api/vendor/orders/${id1}/status`,
    });
    return r.route === '/api/vendor/orders/:orderId/status' && r.targetIds.orderId === id1 && Object.keys(r.targetIds).length === 1;
  });
  await assert('resolver 1b: a params-mounted router\'s CONCRETE baseUrl is templatised, never stored concrete', () => {
    const r = resolveActivityRoute({
      baseUrl: `/api/vendor/products/${id1}/variants`, declaredRoutePath: '/:variantId',
      declaredParams: { productId: id1, variantId: id2 }, liveRoutePath: null,
      concretePath: `/api/vendor/products/${id1}/variants/${id2}`,
    });
    return r.route === '/api/vendor/products/:productId/variants/:variantId' && !r.route.includes(id1)
      && r.targetIds.productId === id1 && r.targetIds.variantId === id2;
  });
  await assert('resolver 2: a router-level declaration → the route that matched at finish', () => {
    const r = resolveActivityRoute({
      baseUrl: '/api/vendor/team', declaredRoutePath: null, declaredParams: {},
      liveRoutePath: '/members/:id/suspend', concretePath: `/api/vendor/team/members/${id1}/suspend`,
    });
    return r.route === '/api/vendor/team/members/:id/suspend' && r.targetIds.id === id1;
  });
  await assert('resolver: a STALE route (from a router the request fell through) is rejected by the match', () => {
    const r = resolveActivityRoute({
      baseUrl: '/api/vendor/team', declaredRoutePath: null, declaredParams: {},
      liveRoutePath: '/orders/:orderId', concretePath: '/api/vendor/team/invitations',
    });
    return r.route === '/api/vendor/team/invitations' && Object.keys(r.targetIds).length === 0;
  });
  await assert('resolver 3: a router-level refusal (no route) → the concrete path, generalised', () => {
    const r = resolveActivityRoute({
      baseUrl: '/api/vendor/team', declaredRoutePath: null, declaredParams: {},
      liveRoutePath: null, concretePath: `/api/vendor/team/members/${id1}/suspend`,
    });
    return r.route === '/api/vendor/team/members/:id/suspend' && r.targetIds.id === id1;
  });
  await assert('target ids: strings only, Mongo-safe keys, bounded', () => {
    const row = buildActivityRecord({ ...base, targetIds: { ok: 'x', 'a.b': 'y', $where: 'z', n: 5 as unknown as string } });
    return !!row && JSON.stringify(row.target_ids) === JSON.stringify({ ok: 'x' });
  });
  await assert('location: a valid noted LocationRef is kept; anything else is null', () =>
    activityLocationOf({ kind: 'vendor_address', id: id1 })?.id === id1
    && activityLocationOf({ kind: 'agency_depot', id: id1, agency_id: id2 })?.agency_id === id2
    && activityLocationOf({ kind: 'agency_depot', id: id1 }) === null
    && activityLocationOf({ kind: 'nope', id: id1 }) === null && activityLocationOf(undefined) === null);

  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 4 the real Express hook (loopback, model stubbed)');

  const written: Array<Record<string, any>> = [];
  type CreateMode = 'ok' | 'reject' | 'throw';
  let mode: CreateMode = 'ok';
  const model = TeamActivityModel as unknown as { create: (doc: unknown) => unknown };
  const originalCreate = model.create;
  model.create = (doc: unknown) => {
    if (mode === 'throw') throw new TypeError('activity store exploded synchronously');
    if (mode === 'reject') return Promise.reject(new TypeError('activity store down'));
    written.push(doc as Record<string, any>);
    return Promise.resolve(doc);
  };

  const ids = { owner: OID(), staff: OID(), vendor: OID(), member: OID() };
  const staffContext: TeamContext = {
    isOwner: false, memberId: ids.member, permissions: new Set(['orders.read', 'orders.manage', 'catalog.manage']),
    scope: ALL_LOCATIONS_SCOPE, topics: new Set<string>(),
  };
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as any).requestId = String(req.headers['x-request-id'] ?? 'no-id');
    const who = req.headers['x-who'];
    if (who === 'staff' || who === 'owner') {
      (req as any).auth = {
        role: 'vendor', user: { _id: who === 'staff' ? ids.staff : ids.owner },
        role_entity: { _id: ids.vendor, display_name: 'Owner Name' },
        team: who === 'staff' ? staffContext : ownerTeamContext('vendor'),
      };
    } else if (who === 'customer') {
      (req as any).auth = { role: 'customer', user: { _id: OID() }, role_entity: { _id: OID() }, team: ownerTeamContext('customer') };
    }
    next();
  });

  // A bare-mounted router with PER-ROUTE declarations (the vendor/routes.ts shape).
  const bare = express.Router();
  bare.patch('/orders/:orderId/status', requirePermission('orders.manage'), (_req, res) => { res.json({ ok: true }); });
  bare.post('/orders/:orderId/refund', requirePermission('orders.refund'), (_req, res) => { res.json({ ok: true }); });
  bare.get('/orders/:orderId', requirePermission('orders.read'), (_req, res) => { res.json({ ok: true }); });
  bare.get('/money', requirePermission('money.read'), (_req, res) => { res.json({ ok: true }); });
  bare.post('/me/thing', requirePermission.personal(), (_req, res) => { res.json({ ok: true }); });
  bare.post('/fails/:id', requirePermission('orders.manage'), (_req, _res, next) => next(Object.assign(new TypeError('x'), { statusCode: 409 })));
  // Two declarations on one request: router-level owner_only is NOT used here; a per-route chain of two.
  bare.post('/twice/:id', requirePermission('orders.manage'), requirePermission('catalog.manage'), (_req, res) => { res.json({ ok: true }); });
  app.use('/api/vendor', bare);

  // A router mounted with a param (mergeParams) — the concrete-baseUrl case.
  const variants = express.Router({ mergeParams: true });
  variants.patch('/:variantId', requirePermission('catalog.manage'), (_req, res) => { res.json({ ok: true }); });
  app.use('/api/vendor/products/:productId/variants', variants);

  // The team-router shape: ROUTER-level ownerOnly().
  const team = express.Router();
  team.use(requirePermission.ownerOnly());
  team.post('/members/:id/suspend', (_req, res) => { res.json({ ok: true }); });
  team.post('/invitations', (_req, res) => { res.status(201).json({ ok: true }); });
  app.use('/api/vendor/team', team);

  app.use((err: { statusCode?: number }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.statusCode ?? 500).json({ success: false });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  async function call(method: string, url: string, who: string, body?: unknown): Promise<number> {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-who': who, 'x-request-id': `rid-${written.length}-${method}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    await res.text();
    await settle();
    return res.status;
  }
  const take = () => written.splice(0, written.length);

  try {
    const orderId = OID();
    const s1 = await call('PATCH', `/api/vendor/orders/${orderId}/status`, 'staff', { status: 'processing', address: 'Rue 1', phone: '+237690000000', price: 1000 });
    const w1 = take();
    await assert(`a staff write (200) → ONE row: template, params, member, success, request id (${s1}, ${w1.length})`, () =>
      s1 === 200 && w1.length === 1 && w1[0].route === '/api/vendor/orders/:orderId/status'
      && w1[0].target_ids.orderId === orderId && w1[0].actor_member_id === ids.member && w1[0].actor_user_id === ids.staff
      && w1[0].business_id === ids.vendor && w1[0].permission === 'orders.manage' && w1[0].outcome === 'success'
      && w1[0].method === 'PATCH' && typeof w1[0].request_id === 'string' && w1[0].request_id.startsWith('rid-'));
    await assert('⛔ …and the row carries NOTHING from the body (no address, phone, price, status)', () =>
      !/Rue 1|\+237690000000|1000|processing/.test(JSON.stringify(w1[0] ?? {})));

    const s2 = await call('GET', `/api/vendor/orders/${orderId}`, 'staff');
    await assert(`a read (GET) → no row (${s2})`, () => s2 === 200 && take().length === 0);
    const s2b = await call('GET', '/api/vendor/money', 'staff');
    await assert(`a REFUSED read (GET, 403) → still no row (${s2b})`, () => s2b === 403 && take().length === 0);

    const s3 = await call('POST', `/api/vendor/orders/${orderId}/refund`, 'staff', {});
    const w3 = take();
    await assert(`a per-route REFUSAL (403) → exactly ONE row, outcome refused (${s3}, ${w3.length})`, () =>
      s3 === 403 && w3.length === 1 && w3[0].outcome === 'refused' && w3[0].status_code === 403
      && w3[0].permission === 'orders.refund' && w3[0].route === '/api/vendor/orders/:orderId/refund');

    const memberId = OID();
    const s4 = await call('POST', `/api/vendor/team/members/${memberId}/suspend`, 'staff', {});
    const w4 = take();
    await assert(`a ROUTER-level refusal (ownerOnly, no route matched) → ONE row, template recovered (${s4}, ${w4.length})`, () =>
      s4 === 403 && w4.length === 1 && w4[0].outcome === 'refused' && w4[0].permission === 'owner_only'
      && w4[0].route === '/api/vendor/team/members/:id/suspend' && w4[0].target_ids.id === memberId);

    const s5 = await call('POST', `/api/vendor/team/members/${memberId}/suspend`, 'owner', {});
    const w5 = take();
    await assert(`the OWNER's write through a router-level declaration → ONE row, null member, success (${s5})`, () =>
      s5 === 200 && w5.length === 1 && w5[0].actor_member_id === null && w5[0].actor_user_id === ids.owner
      && w5[0].route === '/api/vendor/team/members/:id/suspend' && w5[0].outcome === 'success');

    const s6 = await call('POST', '/api/vendor/me/thing', 'staff', {});
    await assert(`a personal() write → no row (${s6})`, () => s6 === 200 && take().length === 0);

    const s7 = await call('POST', '/api/vendor/twice/abc', 'staff', {});
    const w7 = take();
    await assert(`a request passing TWO declarations → ONE row, the last declaration's key (${s7}, ${w7.length})`, () =>
      s7 === 200 && w7.length === 1 && w7[0].permission === 'catalog.manage');

    const s8 = await call('POST', `/api/vendor/fails/${orderId}`, 'staff', {});
    const w8 = take();
    await assert(`a handler error (409) → ONE row, outcome failed (${s8})`, () =>
      s8 === 409 && w8.length === 1 && w8[0].outcome === 'failed' && w8[0].status_code === 409);

    const productId = OID();
    const variantId = OID();
    const s9 = await call('PATCH', `/api/vendor/products/${productId}/variants/${variantId}`, 'staff', {});
    const w9 = take();
    await assert(`a params-mounted router → the template, never the concrete ids (${s9})`, () =>
      s9 === 200 && w9.length === 1 && w9[0].route === '/api/vendor/products/:productId/variants/:variantId'
      && w9[0].target_ids.productId === productId && w9[0].target_ids.variantId === variantId);

    const s10 = await call('POST', '/api/vendor/twice/abc', 'customer', {});
    await assert(`a non-business session → no row (${s10})`, () => s10 === 200 && take().length === 0);

    const before = teamActivityWriteFailures();
    mode = 'reject';
    const s11 = await call('PATCH', `/api/vendor/orders/${orderId}/status`, 'staff', {});
    await settle();
    await assert(`⛔ the activity store REJECTS → the request still answers 200, the failure is counted (${s11})`, () =>
      s11 === 200 && teamActivityWriteFailures() === before + 1);
    mode = 'throw';
    const s12 = await call('PATCH', `/api/vendor/orders/${orderId}/status`, 'staff', {});
    await assert(`⛔ the activity store THROWS synchronously → still 200, counted (${s12})`, () =>
      s12 === 200 && teamActivityWriteFailures() === before + 2);
    mode = 'ok';

    await assert('a bare { locals } response (the offline suites\' fake) installs no listener and does not throw', () => {
      const res = { locals: {} as Record<string, unknown> };
      let called = false;
      requirePermission('orders.manage')({ method: 'POST', auth: { role: 'vendor' } } as never, res as never, () => { called = true; });
      return called && res.locals.teamActivityHooked === undefined && res.locals.teamPermission === 'orders.manage';
    });
    await assert('activityRecordOf on a finished fake is pure (same facts → same row)', () => {
      const req = {
        method: 'POST', originalUrl: `/api/vendor/orders/${orderId}/status?x=1`, baseUrl: '', requestId: 'r',
        auth: { role: 'vendor', user: { _id: ids.owner }, role_entity: { _id: ids.vendor }, team: ownerTeamContext('vendor') },
      };
      const res = { statusCode: 201, locals: { teamPermission: 'orders.manage', teamActivityRoute: { baseUrl: '/api/vendor', routePath: '/orders/:orderId/status', params: { orderId } } } };
      const a = activityRecordOf(req as never, res as never);
      const b = activityRecordOf(req as never, res as never);
      return !!a && JSON.stringify(a) === JSON.stringify(b) && a.route === '/api/vendor/orders/:orderId/status' && a.outcome === 'success';
    });
  } finally {
    model.create = originalCreate;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 5 the merge and its pagination');

  const t0 = Date.UTC(2026, 10, 1);
  const item = (source: 'activity' | 'event', minute: number, id: string): MergeItem => ({ source, at: new Date(t0 + minute * 60_000), id });
  // Each source sorted newest first (created_at desc, _id desc), as the queries read them.
  const hex = (n: number) => n.toString(16).padStart(24, '0');
  const A = [9, 7, 7, 4, 2, 1].map((m, i) => item('activity', m, hex(100 - i)));
  const B = [8, 7, 5, 3, 0].map((m, i) => item('event', m, hex(50 - i)));
  const full = [...A, ...B].sort(compareNewestFirst);
  await assert('compareNewestFirst: newest first, then activity before event, then id descending', () =>
    full.map((x) => x.at.getTime()).every((t, i, arr) => i === 0 || arr[i - 1] >= t)
    && full[2].source === 'activity' && full[3].source === 'activity' && full[4].source === 'event'
    && full[2].id > full[3].id);
  await assert('mergeNewestFirst of each source\'s first page×limit rows == the full sort, for EVERY page/limit', () => {
    for (let limit = 1; limit <= 12; limit++) {
      for (let page = 1; page <= 12; page++) {
        const depth = mergeDepth(page, limit);
        const got = mergeNewestFirst(A.slice(0, depth), B.slice(0, depth), (page - 1) * limit, limit);
        const want = full.slice((page - 1) * limit, page * limit);
        if (JSON.stringify(got) !== JSON.stringify(want)) return false;
      }
    }
    return true;
  });
  await assert('…one source empty, both empty, and a page past the end', () =>
    JSON.stringify(mergeNewestFirst(A, [], 2, 2)) === JSON.stringify(A.slice(2, 4))
    && mergeNewestFirst([], [], 0, 10).length === 0 && mergeNewestFirst(A, B, 50, 10).length === 0);
  await assert('mergeDepth = page × limit; the cap is 5000', () => mergeDepth(3, 20) === 60 && ACTIVITY_MAX_DEPTH === 5000);
  await assert('labels: catalog label, owner_only label, team events filed under team.manage', () =>
    permissionLabelOf('vendor', 'orders.manage') === 'Handle orders' && permissionLabelOf('vendor', 'owner_only') === OWNER_ONLY_LABEL
    && TEAM_EVENTS_PERMISSION === 'team.manage' && permissionLabelOf('agency', 'team.manage') === 'Manage the team');
  await assert('permission filter: a key of THIS business type or owner_only; another type\'s key refused', () =>
    isActivityPermissionFilter('vendor', 'orders.manage') && isActivityPermissionFilter('agency', 'owner_only')
    && !isActivityPermissionFilter('vendor', 'tracking.view') && !isActivityPermissionFilter('agency', 'orders.manage'));

  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 6 the date window and the strict query');

  const now = new Date(Date.UTC(2026, 10, 29, 12));
  await assert('default window: to = now, from = 30 days earlier', () => {
    const w = resolveActivityWindow(undefined, undefined, now);
    return 'from' in w && w.to.getTime() === now.getTime() && now.getTime() - w.from.getTime() === 30 * 86_400_000;
  });
  await assert(`a window over ${ACTIVITY_MAX_WINDOW_DAYS} days, or from after to → refused`, () =>
    'error' in resolveActivityWindow(new Date(now.getTime() - 91 * 86_400_000), now, now)
    && 'error' in resolveActivityWindow(now, new Date(now.getTime() - 1), now)
    && 'from' in resolveActivityWindow(new Date(now.getTime() - 90 * 86_400_000), now, now));
  await assert('schema: defaults page 1 / limit 20 and a 30-day window', () => {
    const q = ActivityQuerySchema.parse({});
    return q.page === 1 && q.limit === 20 && q.to.getTime() - q.from.getTime() === 30 * 86_400_000;
  });
  await assert('schema: a date-only `to` is the END of that day; a same-day window is that whole day', () => {
    const q = ActivityQuerySchema.parse({ from: '2026-11-01', to: '2026-11-01' });
    return q.from.toISOString() === '2026-11-01T00:00:00.000Z' && q.to.toISOString() === '2026-11-01T23:59:59.999Z';
  });
  await assert('⛔ schema is STRICT: an unknown key, a bad id, a bad date, limit > 100, a 120-day window → refused', () =>
    [{ memberID: OID() }, { memberId: 'x' }, { from: 'yesterday' }, { from: '2026-11-01T00:00:00' }, { limit: '101' },
      { from: '2026-06-01', to: '2026-10-01' }, { page: '0' }].every((q) => !ActivityQuerySchema.safeParse(q).success));
  await assert('schema accepts memberId, permission, date-times with a zone, page and limit', () =>
    ActivityQuerySchema.safeParse({ memberId: OID(), permission: 'orders.manage', from: '2026-11-01T08:00:00Z', to: '2026-11-20T08:00:00+01:00', page: '2', limit: '50' }).success);

  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n§ 7 ⛔ source scans');

  const middleware = stripComments(read('src/api/middlewares/team-permission.middleware.ts'));
  const hook = functionBody(middleware, 'function installActivityHook(');
  const recordOf = functionBody(middleware, 'export function activityRecordOf(');
  const marked = functionBody(middleware, 'function markDeclared(');
  const recorder = stripComments(read('src/modules/team/services/team-activity.recorder.ts'));
  const domain = stripComments(read('src/modules/team/domain/team-activity.ts'));
  const service = stripComments(read('src/modules/team/services/team-activity.service.ts'));
  const controller = stripComments(read('src/modules/team/controllers/team-activity.controller.ts'));
  const validators = stripComments(read('src/modules/team/validators/team-activity.validators.ts'));

  await assert('every declaration form passes markDeclared, and markDeclared installs the hook', () =>
    /installActivityHook\(req, res\)/.test(marked)
    && (middleware.match(/markDeclared\(req, res, /g) ?? []).length === 3);
  await assert('⛔ the record is NOT awaited: the hook calls recordTeamActivity(record) bare, inside res.on(\'finish\')', () =>
    /res\.on\('finish'/.test(hook) && /if \(record\) recordTeamActivity\(record\);/.test(hook)
    && !/await/.test(hook) && !/async/.test(hook));
  await assert('⛔ …recordTeamActivity returns void and awaits nothing', () => {
    const body = functionBody(recorder, 'export function recordTeamActivity(');
    return /export function recordTeamActivity\(record: TeamActivityRecord\): void/.test(recorder)
      && body.length > 0 && !/\bawait\b/.test(recorder) && !/\breturn pending\b/.test(body);
  });
  await assert('⛔ …and it has exactly ONE call site in src/ (the hook) — the refusal path adds none', () => {
    const hits = execSync('git grep --untracked -n "recordTeamActivity(" -- src', { cwd: ROOT, encoding: 'utf8' })
      .split('\n').filter((l) => l.trim().length > 0 && !/export function recordTeamActivity/.test(l));
    return hits.length === 1 && hits[0].startsWith('src/api/middlewares/team-permission.middleware.ts');
  });
  await assert('⛔ the write failure is CAUGHT: sync try/catch around create, async .then(undefined, …), and the hook\'s own try/catch', () => {
    const body = functionBody(recorder, 'export function recordTeamActivity(');
    return /try \{\s*pending = Promise\.resolve\(TeamActivityModel\.create\(record\)\);\s*\} catch/.test(body)
      && /pending\.then\(undefined, \(error: unknown\) => onWriteFailure\(error, record\)\)/.test(body)
      && /try \{[\s\S]*recordTeamActivity\(record\)[\s\S]*\} catch/.test(hook)
      && /writeFailures\+\+/.test(functionBody(recorder, 'function onWriteFailure('));
  });
  await assert('⛔ no request BODY anywhere in the activity path (hook, record builder, domain, recorder, service, controller, validators)', () =>
    [hook, recordOf, domain, recorder, service, controller, validators].every((code) => code.length > 0 && !/\.body\b/.test(code) && !/\bbody\s*[:=]/.test(code)));
  await assert('the hook filters reads BEFORE installing a listener, and guards the once-flag', () =>
    hook.indexOf('isRecordedMethod(req.method)') < hook.indexOf("res.on('finish'")
    && /if \(res\.locals\[ACTIVITY_HOOKED\] === true\) return;/.test(hook)
    && hook.indexOf('res.locals[ACTIVITY_HOOKED] = true') < hook.indexOf("res.on('finish'"));
  await assert('the model schema has no body-shaped field (the § 3.5 list only)', () => {
    const modelSrc = stripComments(read('src/modules/team/models/team-activity.model.ts'));
    return !/\b(body|payload|address|phone|price|amount)\s*:/.test(modelSrc.slice(modelSrc.indexOf('new Schema')));
  });

  const vendorTeam = stripComments(read('src/modules/team/routes/vendor-team.routes.ts'));
  const agencyTeam = stripComments(read('src/modules/team/routes/agency-team.routes.ts'));
  await assert('GET /activity on BOTH owner routers, one line, no per-route declaration (the router-level ownerOnly() is it)', () =>
    [vendorTeam, agencyTeam].every((code) =>
      /^router\.get\('\/activity', TeamActivityController\.list\);$/m.test(code)
      && code.indexOf('router.use(requirePermission.ownerOnly())') < code.indexOf("router.get('/activity'")));
  await assert('the controller parses the strict schema and the service caps the depth', () =>
    /ActivityQuerySchema\.parse\(req\.query\)/.test(controller) && /depth > ACTIVITY_MAX_DEPTH/.test(service)
    && /\.strict\(\)/.test(validators));
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  await assert('package.json binds test:team-activity and verify:team-activity', () =>
    pkg.scripts['test:team-activity'] === 'ts-node scripts/test/test-team-activity.ts'
    && pkg.scripts['verify:team-activity'] === 'ts-node scripts/test/verify-team-activity.ts');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

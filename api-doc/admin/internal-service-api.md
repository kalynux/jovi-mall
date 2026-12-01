# The internal admin API — `/api/internal/admin/*`

**Verified against source on 2026-09-08** — the "120 routes in sixteen groups" figure and every per-group count in the table, re-measured against the live route census (`DOC-PROGRAM/evidence/jovi-routes.txt`, regenerated 2026-09-08) with the command the page itself prints. All sixteen group counts match, and they sum to 120.

**Not a frontend surface.** This is the service-to-service door the **wi-admin** backend calls. No
user session is involved: wi-admin is a service, holds no `users` row here, and carries the
administrator who asked in headers instead of impersonating them.

> ## ⚠️ Since the Phase 5 cutover this is the ONLY administrative surface on jovi-mall
>
> This page used to say *"if you are building a dashboard, you want `/api/admin/*` — the public
> admin surface, which most of this mirrors"*. **There is no public admin surface any more.**
> Every `/api/admin/*` mount was deleted at the cutover, along with the second authorization
> model it carried: `requireRole(['admin'])` on a platform `users` row that holds no tier, no
> permission set and no audit identity.
>
> **A dashboard does not call this door either.** It calls wi-admin's `/api/v1/*`, which resolves
> the administrator's tier and permissions, writes the audit row, and then calls one of the
> routes below on their behalf. See `admin/api-doc/api/` in the wi-admin repository.
>
> The per-family pages this document links to are still accurate for request and response shapes
> — they were rewritten to the internal prefix rather than deleted, because one factory always
> served both mounts and the payloads never differed.

- Mount: `src/api/routes/internal-admin.routes.ts`
- Guard: `requireAdminCaller` (`src/api/middlewares/admin-caller.middleware.ts`)
- Design record: `admin/docs/ADR-004-DOMAIN-OWNERSHIP.md`

---

## Authentication

| Header | Required | Meaning |
|---|---|---|
| `X-Service-Token` **or** `Authorization: Bearer …` | ✅ | Must equal `INTERNAL_ADMIN_SERVICE_TOKEN`. Constant-time compare |
| `X-Actor-Id` | ✅ | The wi-admin `admin_accounts._id` of the administrator who asked. Must be a valid ObjectId |
| `X-Actor-Name` | ❌ | Snapshot written beside the id. Defaults to `"Administrator"` |
| `X-Actor-Tier` | ❌ | **Accepted for logging and never read for a decision** |
| `X-Request-Id` | ❌ | Adopted verbatim, so wi-admin's audit `correlation_id` joins to jovi-mall's logs |

| `error.code` | Status | When |
|---|---|---|
| `AUTH_ADMIN_CALLER_NOT_CONFIGURED` | 503 | `INTERNAL_ADMIN_SERVICE_TOKEN` is unset. **An unset secret denies** — the whole surface is off |
| `AUTH_ADMIN_CALLER_TOKEN_INVALID` | 401 | Missing or wrong token |
| `AUTH_ADMIN_CALLER_ACTOR_MISSING` | 400 | `X-Actor-Id` absent or not an ObjectId. Refused rather than defaulted — an operation recorded against nobody is worse than a failed one |

> **This token is a full-privilege credential.** The guard checks *authentication*, never
> *permissions*: authorization is resolved in wi-admin before the call is made, deliberately
> single-sided. Its secrecy is the entire control. It is a **separate secret** from geo-tracker's
> `INTERNAL_SERVICE_TOKEN` (`/api/internal/agents/*`), with a different blast radius.

Two structural properties follow from being a service door:

- **Exempt from the maintenance gate**, the whole prefix — it is the door an operator uses to turn
  maintenance *off*, and they need `/system/*` to decide when to exit. See
  [dev-tools.md](./dev-tools.md#the-exemption-list).
- **Exempt from rate limiting**, via the `internal_service` caller class resolved from the shared
  secret. Throttling wi-admin turns an administrator's action into an outage. See
  [../rate-limits.md](../rate-limits.md).
- **Not covered by `adminActionLogMiddleware`.** That middleware is attached to `/admin` only.
  These calls are already audited in wi-admin against a real administrator identity; recording
  them here would double-count every ported operation.

---

## The rule that decides what is here

**Delegate a verdict, read a record** (ADR-009 D-1). wi-admin reads the shared `jovi_mall`
database *directly* for append-only records — the earnings ledger, `delivery_agents`,
`agent_agency_contracts`, `users`. What it cannot do directly is anything whose correctness
depends on code that runs in *this* process: a transaction paired with a post-commit event
emission, a balance derived from four sub-balances, or an answer about this process's own state.
Those are asked for over HTTP.

---

## Route inventory

Most routers were **one factory mounted twice** — once publicly under `/api/admin/*` behind
`requireAuth + requireRole(['admin'])`, once here behind `requireAdminCaller`, with identical
paths after the prefix. **Phase 5 Part E deleted every public mount**, so each factory now has
exactly one instantiation and this is it. The linked page is authoritative for request and
response shapes; each was rewritten to the internal prefix rather than deleted, because the
payloads never differed between the two mounts.

The **"was public"** column is kept because the difference is still legible in old data: an
`admin_action_log` row or a dashboard bug report from before the cutover names the public URL,
and for `/billing` and `/agencies` that URL was shaped differently, not merely prefixed.

**120 routes in sixteen groups**, re-measured from the live router on 2026-09-06 (the previous
figures here were 112 in fifteen, 111 in fifteen before the file-content route, and 88 in
thirteen before `/tickets`, `/files` and `/messaging`).

```bash
# every figure in the table below, re-measured — run from backend/
grep -E '^(GET|POST|PUT|PATCH|DELETE) /api/internal/admin/' DOC-PROGRAM/evidence/jovi-routes.txt \
  | awk '{print $2}' | awk -F/ '{print $5}' | sort | uniq -c        # per group
grep -cE '^(GET|POST|PUT|PATCH|DELETE) /api/internal/admin/' DOC-PROGRAM/evidence/jovi-routes.txt  # → 120
```

> ⚠ **Corrected 2026-09-06** (DOC-PROGRAM F-17 class 6). This table said *112 in fifteen*
> and was wrong in five separate ways: four counts had drifted (`/cod` 13, `/agents` 14,
> `/agencies` 5, `/files` 4) and **`/reviews/*` was missing entirely** — four live routes,
> a page of their own, and no row here. The counts were "counted from the route tables in
> the factory files", which is a measurement nobody can repeat later; the command above is,
> and it is now printed beside the figure.

| Group | Routes | Was public at | Documented in |
|---|---|---|---|
| `/cod/*` | 14 | ~~`/api/admin/cod/*`~~ | [cod.md](./cod.md) |
| `/agents/*` | 15 | ~~`/api/admin/agents/*`~~ | [agents.md](./agents.md) |
| `/agencies/*` | 6 | ~~`/api/admin/delivery-agencies/*`~~ — **different name** | [delivery-agencies.md](./delivery-agencies.md) |
| `/billing/*` | 8 | ~~`/api/admin/{plans,entitlements,vendors,agencies,agents}/…`~~ — **no `/billing` segment** | [billing.md](./billing.md) |
| `/earnings/*` | 4 | ~~`/api/admin/earnings/*`~~ | [earnings.md](./earnings.md) |
| `/payout-requests/*` | 4 | ~~`/api/admin/payout-requests/*`~~ | [payout-requests.md](./payout-requests.md) |
| `/delivery-fee-refunds/*` | 3 | **never** — added 2026-10-04 (ADR-A11 W-E2), after the count above was measured | [delivery-fee-refunds.md](./delivery-fee-refunds.md) |
| `/refunds/*` | 9 | **never** — added 2026-10-05 (REFUND-FLOW-PLAN R7), after the count above was measured | [refunds.md](./refunds.md) |
| `/bookings/*` | 9 | **never** — added 2026-10-27 (ADMIN-BOOKINGS-PLAN), after the count above was measured | [bookings.md](./bookings.md) |
| `/listings/*` · `/listing-reveals/*` | 6 + 1 | **never** — service listings (SERVICE-LISTINGS-PLAN § C-3): approve · reject · suspend · unsuspend (2026-10-22), `POST`/`DELETE /listings/:id/reveal-blocks/:customerId` and `POST /listing-reveals/:revealId/refund` (2026-11-07) | [../vendor/service-listings.md](../vendor/service-listings.md) · wi-admin `api/listings.md` |
| `/orders/*` | 6 | **partial** — only `GET /disputes` and `POST /:id/dispute/resolve` ever were | [orders.md](./orders.md) |
| `/reviews/*` | 4 | **never** — moderation was always service-token only | [reviews.md](./reviews.md) |
| `/tickets/*` | 19 | ~~`/api/admin/tickets/*`~~ — deleted earlier, at **Phase 17**. 18 rows moved; `POST /:ticketId/claim` is net-new | [tickets.md](./tickets.md) |
| `/vendors/*` | 8 | **never** | — see below |
| `/categories/*` | 3 | **never** — added 2026-10-04 with the shared category list | — see below |
| `/users/*` | 6 | **never** | — see below. ⚠ 5 when the total above was measured; `POST /:userId/bot-memory/reset` landed 2026-09-22 |
| `/shipments/*` | 2 | **never** | — see below |
| `/team-members/*` | 3 | **never** — added 2026-11-30 (TEAM-ACCOUNTS-PLAN WP-12), after the count above was measured | — see below |
| `/system/*` | 12 | **never, deliberately** | [system.md](./system.md) |
| `/dev-tools/*` | 7 | **never, deliberately** | [dev-tools.md](./dev-tools.md) |
| `/files/*` | 5 | ~~2 of 4 on `/api/files/*`~~ — ported at **Phase 5 Part B**. `/:id/content` is net-new (BR-011), `/upload` net-new (BR-015) | see below |
| `/messaging/*` | 1 | ~~`/api/webhooks/telegram/send`~~ — ported at **Phase 5 Part C** | see below |

### The groups with no public twin

**`/vendors/*`** — writes only; wi-admin reads `vendors` directly.

```
POST   /vendors/:vendorId/suspend
POST   /vendors/:vendorId/restore
POST   /vendors/:vendorId/kyc/approve
POST   /vendors/:vendorId/kyc/reject
PATCH  /vendors/:vendorId/settings
POST   /vendors/:vendorId/products/:productId/suspend
POST   /vendors/:vendorId/products/:productId/restore
```

Suspending a vendor takes their whole catalogue off sale **inside the transaction that moves their
status**, and the restore re-runs the activation gate on every listing rather than blindly
republishing it. A second writer would reproduce the status change and miss all of that.

**`/categories/*`** — writes only; wi-admin reads `product_categories` directly (2026-10-04).

```
PATCH  /categories/:id          { name }      → { category, previousName }
POST   /categories/:id/merge    { targetId }  → { source, target, productsUpdated }
DELETE /categories/:id                        → { category }
```

- **Rename:** re-derives the duplicate key, refuses `409 CATEGORY_NAME_TAKEN` with
  `{ existingId, existingName }` when another category already has that spelling, and keeps
  the old spelling as an **alias**.
- **Merge:** one transaction. Every product holding `:id` gets `targetId` in its place, with
  order kept and duplicates removed. `:id`'s spellings become the target's aliases, and `:id`
  is soft-deleted with `merged_into`.
- **Delete:** refused with `409 CATEGORY_IN_USE` and `{ productCount }` while any live product
  holds the category.
- **Admin `category` objects** are `{ id, name, slug, aliasKeys, createdSource,
  createdByVendorId, createdAt, updatedAt }`.

A second writer would rename the row and miss the product rewrite and the aliases. The aliases
are what the vendor-side duplicate check reads.

**`/users/*`** — writes only, for the same reason.

```
POST   /users/:userId/suspend
POST   /users/:userId/restore
PATCH  /users/:userId
POST   /users/:userId/password-reset-link      ← below
POST   /users/:userId/login-link               ← below
POST   /users/:userId/bot-memory/reset         ← below
POST   /users/:userId/roles/:role/closure      ← below (ADR-A10)
DELETE /users/:userId/roles/:role/closure      ← below (ADR-A10)
GET    /users/:userId/closure-requests         ← below (ADR-A10) — the one READ here
GET    /users/:userId/cod-restriction          ← below (2026-10-10)
PUT    /users/:userId/cod-restriction          ← below (2026-10-10)
```

A suspension is only real by virtue of the checks in `requireAuth`, `login` and the refresh
rotation — all of which live here.

#### Role closure — `/users/:userId/roles/:role/closure` (ADR-A10)

An administrator **asks** a user to close one role (`customer` · `vendor` · `agency` · `agent`).
The user confirms or declines at `/api/me/closure-request` (see
[`../me/role-closure.md`](../me/role-closure.md)), signed in as that role. **There is no admin
confirm on this surface, and there must never be one.**

| Verb | Body | Answers |
|---|---|---|
| `POST` | `{ reason }` (3–500, `.strict()`; shown to the user) | `201` with the request |
| `DELETE` | none | `200` with the request at `cancelled` |
| `GET /users/:userId/closure-requests` | none | `200`, every request newest first |

The request DTO: `{ id, userId, role, roleEntityId, status, reason, requestedBy {id, name},
requestedAt, expiresAt, warnings[], resolvedAt, resolvedBy, declineNote, outcome }`. `status` is
**effective**: a stored `pending` past `expiresAt` reads `expired`.

| Status | Code | When |
|---|---|---|
| 404 | `USER_NOT_FOUND` | no such user |
| 409 | `USER_STATUS_CONFLICT` | the account is not `active` |
| 422 | `ROLE_CLOSURE_ROLE_NOT_HELD` | the user does not hold that role |
| 409 | `ROLE_CLOSED` | that role is already closed |
| 409 | `ROLE_CLOSURE_ALREADY_PENDING` | one is already waiting (`details.requestId`, `expiresAt`) |
| 422 | `ROLE_CLOSURE_BLOCKED` | live work, money, or staff; `details.blockers` itemised. Staff (team accounts, D-8 / O-21) is the code **`team_members`** with `count` = active + suspended members + live invitations, `vendor` / `agency` only |
| 404 | `ROLE_CLOSURE_REQUEST_NOT_FOUND` | `DELETE` with nothing pending |

The `GET` exists for symmetry with this service's request DTO. wi-admin itself reads
`role_closure_requests` directly, per its read-direct rule.

#### The COD restriction — `/users/:userId/cod-restriction` and `/agencies/:id/cod-restriction`

Added 2026-10-10 (not counted in the totals above). An administrator switches cash on delivery
**off** for one customer or one delivery agency, and back on. With nothing recorded, COD behaves
as it always did. The rule is `src/modules/cod/domain/cod-restriction.ts`; the only writer is
`CodRestrictionService`.

```jsonc
// → restrict (or lift with restricted: false). `.strict()`; reason 3–500, REQUIRED both ways.
PUT /api/internal/admin/users/68d000000000000000000a01/cod-restriction
{ "restricted": true, "reason": "Refused three parcels without a valid reason" }

// ← 200 — the same shape GET returns, and the same shape for an agency (subject: "agency")
{
  "success": true,
  "data": {
    "subject": "customer",
    "subjectId": "68d000000000000000000c07",   // customers._id (delivery_agencies._id for an agency)
    "userId": "68d000000000000000000a01",
    "restricted": true,
    "restriction": {
      "reason": "Refused three parcels without a valid reason",
      "restrictedAt": "2026-10-10T09:00:00.000Z",
      "restrictedByUserId": "adm_…",          // a wi-admin id; resolves in no collection here
      "restrictedBySource": "admin",
      "restrictedByName": "Ada Admin"
    }
  },
  "message": "Cash on delivery restricted for this customer"
}
```

When not restricted, `restricted` is `false` and `restriction` is `null`.

| Status | Code | When |
|---|---|---|
| 404 | `USER_NOT_FOUND` / `DELIVERY_AGENCY_NOT_FOUND` | no such account |
| 404 | `AUTH_PROFILE_NOT_FOUND` | the user has no customer profile (it cannot order at all) |
| 409 | `COD_RESTRICTION_UNCHANGED` | already in the requested state. The write is a compare-and-set; `details: { subject, restricted }` |
| 400 | `VALIDATION_ERROR` | bad body, or an id in the body (the subject is the path) |

**What a restriction does.**

| Subject | Where it bites | Answer |
|---|---|---|
| customer | checkout with `cash_on_delivery`, asked once up front | `422 COD_CUSTOMER_RESTRICTED`, no `details` |
| customer | the cart quote (and the bot's pay-on-delivery review, which reads it) | `cashOnDelivery.reason: "customer_restricted"`, `vendorIds: []` |
| agency | checkout and the quote, for a basket it would carry | the existing `422 COD_AGENCY_NOT_SUPPORTED` / `agency_not_supported` |
| agency | vendor auto-redirect of a COD shipment | the shipment stays `pending` with `cod_limit_hold.kind: "agency_restricted"` |
| agency | vendor manual dispatch, bulk dispatch, change-agency | `422 COD_AGENCY_RESTRICTED`. `force: true` does **not** waive it |

**What it does not do.** Orders already placed and shipments the agency already holds are
untouched. So are the cash chain (collections, deposits, remittances), prepaid orders, the
delivery fee paid in cash on a prepaid order, the agency's `policies.cod` and its cash limit pin.
An **administrator's** own dispatch is not gated (as with the cash limit). Nothing sets a
restriction automatically, and **no notification is sent** to the restricted party.

**Lifting clears the field**, so afterwards this database holds neither the restriction nor its
reason. wi-admin's audit rows (`users.cod.restrict` / `.unrestrict`, `agencies.cod.restrict` /
`.unrestrict`) are the record.

`GET /agencies/:id/cod-limit` (and the agency's own `GET /api/agency/cod/limit`) gained
`codRestricted` and `codRestrictedAt`. Neither carries the reason.

Covered by `npm run test:cod-restrictions` (74, no DB).

#### `POST /users/:userId/bot-memory/reset` — wipe the bot's conversation memory for one customer

For the customer who complains the WhatsApp/Telegram bot is confused. Added 2026-09-22.

```jsonc
// → request — body {} (any other field is ignored; there is nothing to choose)
POST /api/internal/admin/users/68d000000000000000000a01/bot-memory/reset
{}

// ← 200
{
  "success": true,
  "data": {
    "userId": "68d000000000000000000a01",
    "memoryEpoch": 3,                          // the NEW epoch — 1 after the first reset
    "resetAt": "2026-09-22T10:00:00.000Z"      // ISO
  }
}
```

**What it does.** The memory itself lives in the automation layer's Redis, which this service
never touches. What jovi-mall owns is a **memory epoch** on the customer profile
(`customers.bot_memory_epoch`, default `0`; `customers.bot_memory_reset_at`, default `null`).
`/api/internal/bot/identity/sync` hands it to n8n on every inbound message as
`customer.memoryEpoch`, and n8n folds it into its memory key (`0` = the original key, `N` = `:e<N>`
appended). A reset:

- **`$inc`s the epoch by one** — atomic, so two administrators pressing at once get two different
  numbers, never one lost write — and sets `bot_memory_reset_at` to now;
- clears the Yes/No question still waiting for a typed answer in every chat of that account
  (`api-doc/n8n/bot-surface.md` § 14.10), best-effort;
- **writes nothing else** — `updated_at` does not move.

The old memory is unreachable from the customer's next message; its keys lapse on n8n's own TTL.

| Status | Code | When |
|---|---|---|
| 404 | `USER_NOT_FOUND` | no such user — and a malformed id, which answers the same (the check every `/users` route makes) |
| 404 | `AUTH_PROFILE_NOT_FOUND` (`details.role: "customer"`) | the account exists but has no customer profile — it has never talked to the bot as a customer, so there is no memory to forget |

Not idempotent by design: each call is one more reset. wi-admin writes the audit row; this service
records nothing beyond the two fields.

**`/shipments/*`**

```
POST   /shipments/:shipmentId/cancel
POST   /shipments/:shipmentId/reassign       { agentId?, reason, pickupLocation?, force? }
POST   /shipments/:shipmentId/assign-agent   { agentId, reason, force? }        ← 2026-10-02
POST   /shipments/:shipmentId/move-agency    { agencyId, reason, force? }       ← 2026-10-02
```

`force: true` (2026-10-02) is an administrator's override:

- **`reassign` / `assign-agent`** — skips every eligibility rule (availability, tracking, device
  location, capacity, ban, account status) and every contract gate (region, value ceiling, the whole
  COD verdict incl. KYC). The one refusal left is `422 AGENT_MEMBERSHIP_NOT_APPROVED`: the agent
  must hold an **active** contract with the shipment's agency. It is still an **offer** — the agent
  accepts, and the accept re-check honours the same override (capacity may go past the maximum).
  Recorded on the offer as `admin_override { by_user_id, by_name, reason, at }`.
- **`move-agency`** — moves an agent-less shipment (`pending` / `assigned` / `rejected`) to another
  agency by moving each item (the vendor's item-move path, attributed to `admin`). Skips an inactive
  destination (`422 DELIVERY_AGENCY_NOT_ACTIVE`) and the COD limits (`422 COD_AGENCY_LIMIT_EXCEEDED`).
  Never skips: an agent holding it (`409 SHIPMENT_ALREADY_HAS_AGENT`), a status outside those three
  (`422 SHIPMENT_REASSIGNMENT_NOT_ALLOWED`). A shipment that had already been dispatched is
  dispatched to the new agency; a `pending` one stays `pending`. Answers
  `{ shipmentId, previousAgencyId, agencyId, destinationShipmentId, itemsMoved, dispatched, forced }` —
  ⚠ `destinationShipmentId` may differ from `shipmentId` (items join the destination agency's open
  shipment for the order, and an emptied source is deleted). Since 2026-10-04 (ADR-A11 W-E2, D-12)
  every item moves in **one transaction**: the shipment moves whole or not at all.

**`/delivery-fee-refunds/*`** — 2026-10-04 (ADR-A11 W-E2). Delivery money owed back to a customer
that the gateway could not return (COD, mobile money) waits as a `manual_required` row with a HIGH
ticket; an administrator pays it and records it here. Contract:
[delivery-fee-refunds.md](./delivery-fee-refunds.md).

```
GET    /delivery-fee-refunds                     ?status=manual_required|settled|all&orderId=&page=&limit=
GET    /delivery-fee-refunds/:refundId
POST   /delivery-fee-refunds/:refundId/settle    { method, reference?, note? }
```

Delegated because the settle is a compare-and-set paired with post-commit effects — the ticket
resolved, the customer told (`order.delivery_fee.refund_settled`). Who settled comes from the
`X-Actor-*` headers; there is no actor field in the body.

**`/orders/*`** — four of its six are internal-only, and their absence from `/api/admin/orders` is
deliberate: a refund moves money through a payment gateway, and `requireRole(['admin'])` on a
platform `users` row is a credential that predates wi-admin's permission catalog and knows nothing
about `orders.refund` being tier-2-only.

```
GET    /orders/disputes                        ← also public
POST   /orders/:orderId/dispute/resolve        ← also public
POST   /orders/:orderId/cancel                 ← internal only
POST   /orders/:orderId/dispatch               ← internal only
GET    /orders/:orderId/refund-eligibility     ← internal only
POST   /orders/:orderId/refund                 ← internal only
```

### Team members — `/team-members/:id/*` (TEAM-ACCOUNTS-PLAN WP-12)

Added 2026-11-30 (not counted in the totals above). An administrator suspends, reinstates or
removes **one** vendor or agency staff member (`team_members._id`). Writes only: wi-admin reads
`team_members` and `team_roles` directly for the team panels on its vendor, agency and user
screens, and delegates these three, audited fail-closed there under `users.team.manage`.

```
POST   /team-members/:id/suspend               ← internal only
POST   /team-members/:id/reinstate             ← internal only
POST   /team-members/:id/remove                ← internal only
```

**Body, all three:** `{ reason }` — required, trimmed, 3–500 characters, `.strict()`. It is
written to the member's history (`team_member_events.after.note`, all three) and, for remove,
also to `team_members.ended_note` — where the business owner reads it.

**They are the owner's verbs with an administrator actor** (`team/services/team-admin.service.ts`
→ `TeamManagementService.suspend | reinstate | remove`), so the transaction, the history row, the
compare-and-set and the side effects are the owner path's:

| Verb | From | Writes | Side effects |
|---|---|---|---|
| suspend | `active` | `status: suspended`, `suspended_reason: 'admin'`, `suspended_by_{user_id,source: 'admin',name}` | event `suspended` · agency staff: `viewer.revoked` (reason `admin`) in the same transaction |
| reinstate | `suspended` **with `suspended_reason: 'admin'` only** | `status: active`, suspension fields cleared | event `reinstated` (`after.note` = the reason) |
| remove | `active` · `suspended` | `status: removed`, `ended_reason: 'admin_removed'`, `ended_note` = reason, `ended_by_{…,source: 'admin',name}` | event `removed` · agency staff: `viewer.revoked` · `quota.capacity_freed` after commit (a plan-quota member may come back) |

Every event carries `actor_source: 'admin'`, `actor_user_id` = `X-Actor-Id` (a wi-admin id that
resolves to nothing here) and `actor_name` = `X-Actor-Name`.

⚠ **An administrator lifts only an administrator's suspension.** An owner's suspension is the
owner's to lift from their team screen, and a plan-quota one returns when the plan allows it —
the mirror of the owner, who cannot lift an administrator's. Reinstating also has to fit the
plan, exactly as for the owner.

**200** `{ success, data: <member>, message }` — the member as the owner's team screen shows it
(`GET /api/vendor/team/members` row shape: `id, status, displayName, roles[], roleLabels[],
scopeSummary, invite{…}, joinedAt, suspension{at,reason,bySource,byName}|null,
ended{at,reason,note}|null, …`).

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | malformed id, or `reason` missing / too short / too long / extra field |
| 404 | `TEAM_MEMBER_NOT_FOUND` | no such member |
| 409 | `TEAM_MEMBER_STATUS_CONFLICT` | not in a status the verb starts from — `details.status`, and `details.suspendedReason` when suspended (e.g. reinstating an **owner** or **plan-quota** suspension) |
| 409 | `TEAM_SEAT_LIMIT_REACHED` | reinstate while the business is over its plan's staff limit — `details: { limit, used }` |

All 409s are `conflict`, so their details pass wi-admin's boundary unchanged.

### Added in the dashboard-request round

**`/files/*`** — a group of its own, and the only one on this surface carrying two different
kinds of operation.

```
POST   /files/upload       multipart/form-data, field `files` (1..10) → { data: File[], meta }
POST   /files/resolve      body { fileIds: string[] } (1..100) → { files: FileDetail[] }
GET    /files/:id/content                    → the file's BYTES (not an envelope)
GET    /files/orphans      ?olderThan=<ISO>  → { data: File[], meta: { count, olderThan } }
DELETE /files/:id/permanent                  → { success, message }
```

**`POST /upload`** — an administrator's own upload, for the media library (BR-015). It was
**undocumented on this page and everywhere else in this tree until 2026-09-06**; the group was
described as four routes and served five.

Three properties are load-bearing and none of them is guessable from the path:

- **The handler is the public route's, mounted unchanged** — `uploadMultiple` +
  `FileUploadController.uploadFiles`. Virus scanning, MIME sniffing, image transformation,
  provider write, quota and the `files` row are one pipeline with one entry point, not two.
- **It lands PUBLIC, and the blog depends on that.** `folder: 'by-type'` resolves through
  `resolveTypeFolder` onto one of six categories that `storage-trees.ts` classifies **all
  public** — so an article cover comes back with `access: 'public'` and a working `url`. A
  caller cannot ask for a private tree here.
- **The response is the raw `File[]`, not `FileDetail[]`** — `{ success, data: File[], meta }`,
  a `key` and **no `url`**, because it never runs through `resolveFileDetails`. That is the
  shape every vendor, agency, agent and customer upload already receives, and changing it here
  would be a breaking wire change on four other clients. wi-admin builds the `FileDetail`
  itself (BR-015 decision L-3) — see the storage-configuration pair in the workspace
  `CLAUDE.md`, which is why the four `STORAGE_*` names must match on both sides.

The ceiling is 2 GB (`ROLE_UPLOAD_LIMITS.admin`, reached because `requireAdminCaller`
synthesises `role: 'admin'` rather than falling back to the customer figure) and it is a
**backstop, never the binding limit** — wi-admin declares `ADMIN_UPLOAD_MAX_BYTES` (32 MiB) and
refuses past it before streaming. **Nothing is audited on this side**, for the `/:id/content`
reason: this service authenticates a *service*, so `X-Actor-Id` is a header its holder sets.
wi-admin audits it, where the human is known (ADR-020 D-5).

`POST /resolve` exists because wi-admin ships every file reference as an opaque id and states
that it resolves no file URLs — correctly, because a URL is `storage.getPublicUrl(key)` and
duplicating `STORAGE_PROVIDER` across two deployments is the drift the service split exists to
prevent. But its contract then told the dashboard to resolve them *"against jovi-mall"*, and the
dashboard talks to wi-admin alone. This is the door that was missing, on the side that owns the
provider.

⚠️ **It resolves; it must never enumerate.** Explicit id set in, matching files out. Ids that
resolve to nothing are **absent** from the result rather than present-and-null — a record
legitimately outlives a file the cleanup job swept.

**`GET /:id/content` arrived at BR-011, and it is the only route on this whole surface that
answers raw bytes rather than an envelope.** `/resolve` returns a URL, and a file in a private
tree has none — `toFileDetail` gives `digital/` and `shipments/` `url: null,
access: 'authorized'` (ADR-A01 D-2) — so the delivery-proof photograph, the single most useful
image on the platform for settling a dispute, was the one an administrator could be told about
and could not look at. The two byte paths that already existed are scoped to the **agent** and
the **agency** (`GET /api/{agent,agency}/shipments/:id/delivery-proof/file`), and an
administrator holds neither identity here.

It streams through `storage.getDownloadStream`, which is what `storage.factory.ts`'s header
already names as the correct way to serve a private tree. A signed URL was the alternative and
was **not** taken: `STORAGE_PROVIDER` is `local`, which has no `getSignedUrl` at all, so signing
would mean inventing a scheme *and* exposing a new unauthenticated route that serves private
bytes to anyone holding the link for its lifetime — a smaller copy of the `express.static` hole
D-2 was written to close.

- **Any tree**, public included, streamed identically — so the caller needs one code path and
  never has to know which tree a file is in. `digital/` is in scope deliberately.
- **Nothing is audited on this side.** This service authenticates a *service*, not a person, so
  a row here would attribute a disclosure to `X-Actor-Id`, a header the token holder sets.
  wi-admin audits it, fail-closed, where the human is actually known — same reasoning as
  ADR-020 D-5, and the same split the tracking data door uses.
- ⚠ **`409 STORAGE_DOWNLOAD_NOT_SUPPORTED` when the provider cannot serve bytes**, asked via
  the new `IStorageProvider.supportsDownloadStream()` *before* the file is looked up. `local`
  answers true; `firebase` and `cloudinary` throw 501 from `getDownloadStream` and answer false.
  409 rather than 501 because this is a **configuration state**, not an incident — a caller must
  be able to say "this deployment cannot show private files" rather than "something went wrong".

  ⚠ Note what that also means for the two **existing** private-file routes: they call
  `getDownloadStream` unguarded, so on those two providers the digital download and the
  delivery-proof download are **already broken today**. This route reports the condition; it
  did not introduce it.

The other two arrived at **Phase 5 Part B**, moved off the public `/api/files` router where they
had been the only two `requireRole(['admin'])` routes. **The handlers are unchanged** — including
their own `role !== 'admin'` checks, which `requireAdminCaller` satisfies (it fabricates exactly
that shape) rather than contradicts, so they stay as a second lock on the unrecoverable one.

`/orphans` **is** a listing, which is what makes it a different thing from `/resolve`: it
enumerates, because an orphan is found rather than named. `olderThan` defaults to seven days ago
and is refused inside the last 24 hours — a file uploaded a minute ago and attached a minute later
is not an orphan, and that guard rail is what stops the delete candidate list containing it. The
response is the whole `File`, storage `key` included; **wi-admin withholds the key from its own
projection** (Phase 5 D-10), so do not assume the two shapes match.

`DELETE /:id/permanent` removes the row and then deletes the object best-effort — the database is
the source of truth, so a storage failure is logged and the delete stands rather than rolling back
into a half state. ⚠️ **The path segment is `:id`, not `:fileId`**: the handler reads
`req.params.id`. wi-admin's own path is `/files/:fileId/permanent` and carries the
repeat-the-id confirmation (Phase 5 D-9); this side takes the id it is given.

**`GET /vendors/:vendorId/products/:productId`** — the one READ on the vendor router, and the
only read anywhere on this surface that is not a verdict. It is here because projecting a product
needs two things wi-admin may not own: the storage provider, to turn `fileIds` into URLs, and
`storage-fee.calculator.ts`, to quote what the agency charges to shelve it. A record whose
*projection* needs local machinery is delegated — a corollary of ADR-009 D-6, not an exception to
D-1.

**`POST /agents/contracts/:contractId/{suspend,reinstate,deactivate}`** — administrative
intervention on one agent↔agency contract. Each resolves the contract's own `agency_id` and then
runs the ordinary agency-scoped transition, so the authority matrix, the legal `from` states, the
status-request row and the membership-event history are all the same code an agency desk runs.
`deactivate` still needs the counterparty and the §4 cash conditions and answers
`{ request, contract, blockers }` with `contract: null` when they are not met — **there is no
administrative override**, because ending a relationship that still owes an agent money is how
that money stops being anybody's responsibility.

**`POST /users/:userId/{password-reset-link,login-link}`** — send a platform party a way back
into their own account, over `email`, `whatsapp` or `telegram`.

Both mint through machinery that already existed: `PasswordResetService.issueResetLinkFor` (the
same 32-byte token, 30 minutes, single use, and the `password_changed_at` stamp that evicts every
live session) and `MessagingLoginService` (the same ten-minute session the bot `/login` flow
mints, **customer-only** by a literal in that service). A third entrance, not a second mechanism.

⚠️ **The destination is not in the request and the token is not in the response.** The address is
read from the party's own record; a caller who could name one could mail themselves a working
credential for another person's account. Rate-limited per party *and* per administrator.

### Still to come — **nothing. This section is closed.**

> ⚠ **Corrected 2026-09-06** (DOC-PROGRAM P-8). This section said *"**Telegram** is the last one —
> `POST /api/webhooks/telegram/send` has no internal mount, and wi-admin reaches it through the
> public path."* **Both halves are false now.** The internal mount exists —
> `POST /api/internal/admin/messaging/telegram` (`telegram/admin-messaging.routes.ts`) — and the
> public path is **gone**: `telegram.routes.ts:39` registers exactly one route, `/webhook`. So
> wi-admin does not reach it through the public path, because there is no public path to reach.
>
> This mattered more than an ordinary stale line. It described the *old* route as the live one on
> the page that tells wi-admin which internal mounts exist, and the old route's guard was
> `requireRole(['admin'])` on a platform `users` row — the second authorization model the Phase 5
> cutover deleted. Acting on it means writing a call to a path that 404s, against a credential
> that no longer exists.
>
> wi-admin gates the surviving route on `messaging.telegram.send`, and it is **one message to one
> recipient** — not a broadcast, which is why that permission family was renamed
> `broadcast` → `messaging` (Phase 5 D-11).

Tickets gained theirs (`/tickets`, above). The **blog** never will: ownership of `articles` and
`article_authors` MOVED to wi-admin at Phase 5 Part A (ADR-004 D-4), so there is no jovi-mall
editor left to delegate to — this service keeps the public reader and the schema only.

---

## Related

- [system.md](./system.md) — read-only diagnostics, every route a GET, nothing audited
- [dev-tools.md](./dev-tools.md) — the dangerous half
- [../tracking/agent-tracking-policy.md](../tracking/agent-tracking-policy.md) — the *other*
  service door, `/api/internal/agents/*`, for geo-tracker. Different secret, different guard

# jovi-mall API — Frontend Integration Guide

**Verified against source on 2026-09-08** — the uploads section in full (field names `files` /
`videos`, 1–10 files, and the per-role ceilings customer 100 MB · agency 200 MB · vendor 500 MB ·
agent 1 GB · admin 2 GB · video 70 MB, against
`src/api/controllers/file-upload.controller.ts:47-56,112-122` and
`src/api/routes/file-upload.routes.ts:48-101`), and the internal-admin door.
**One count had drifted** and is corrected in that section.

> **Start here.** This is the index and the shared contract for every jovi-mall HTTP endpoint.
> Read this page once, then jump to the per-feature docs linked below. Live GPS tracking lives in a
> **separate service** (geo-tracker) — see [Live Tracking](#live-tracking-geo-tracker).

---

## Services at a glance

| Service | Stack | Base URL (dev) | Realtime | Docs |
|---|---|---|---|---|
| **jovi-mall** (this repo) | Express + TypeScript + MongoDB | `http://localhost:8022/api` | ❌ HTTP only | this folder |
| **geo-tracker** | Go + Redis + Postgres | `http://localhost:8080` | ✅ WebSocket | `../../geo-tracker/api-doc/` |

jovi-mall owns all users, orders, shipments, money, and the **tracking authorization policy**.
geo-tracker owns live positions, the tracking WebSocket, and routing. A frontend that shows a live
map talks to **both**: jovi-mall for data, geo-tracker for the live stream.

---

## The response envelope (read this first)

Every jovi-mall endpoint returns one of exactly two shapes.

### Success

```json
{
  "success": true,
  "data": { "...": "the payload — object, array, or null" },
  "meta": { "total": 120, "page": 1, "limit": 20, "pages": 6 },
  "message": "Optional human-readable note"
}
```

- `data` is present on success (object, array, or `null`) — **with four documented exceptions, all
  on `/api/payments/*`.** See the ⚠ below.
- `meta` appears **only** on paginated/list responses (and may carry extra summary fields).
- `message` is optional.

> ⚠ **Four payment routes predate this envelope and return FLAT bodies with no `data` key.**
> This line read *"`data` is **always present** on success"* until 2026-09-06 (DOC-PROGRAM F-34),
> and a client helper written from it — `return body.data` — reads `undefined` for every one of
> them, **on the checkout path**.
>
> | Route | Shape | Source |
> |---|---|---|
> | `POST /api/payments/initiate` | `{ success, ...result }` — `transactionId`, `status`, `instructions` are **top-level** | `payment.routes.ts:59` |
> | `POST /api/payments/verify` | `{ success, ...result }` | `payment.routes.ts:87` |
> | `POST /api/payments/authorize` | `{ success, ...result }` | `payment.routes.ts:123` |
> | `GET /api/payments/:transactionId` | `{ success, transaction }` — payload under **`transaction`**, not `data` | `payment.routes.ts:206` |
>
> Note `success` on the first two is **derived from the payment status**, not from "the request
> worked": `initiate` sends `success: result.status !== 'FAILED'` and `verify` sends
> `success: result.status === 'SUCCEEDED'`. A 200 with `success: false` is a normal, expected
> answer there and is **not** an error envelope — it carries no `error` object.
>
> The two newest routes on that prefix — `GET /api/payments/session/:token` and
> `POST /api/payments/:transactionId/pay-link` (`:155`, `:178`) — **do** use `data` normally.
> The exception is historical, not a property of the prefix.
>
> **Unwrap defensively:** `success === true && 'data' in body ? body.data : body`.

> **Three list endpoints call the pagination block `pagination`, not `meta`** — `GET
> /api/{role}/tickets` and the two `…/tickets/reference/{orders,products}` lookups. The block's
> own fields (`total`, `page`, `limit`, `pages`) are identical; only the key differs. Read both
> keys on those three, or key off the endpoint. See [vendor/tickets.md](./vendor/tickets.md).

### Error

```json
{
  "success": false,
  "requestId": "req_abc123",
  "error": {
    "code": "AUTH_INVALID_CREDENTIALS",
    "message": "Invalid credentials",
    "statusCode": 401,
    "category": "authentication",
    "details": { "fields": [{ "path": "email", "message": "Required" }] }
  }
}
```

- Branch on `error.code` (stable string), not `error.message` (human copy, may change).
- `error.category` is **always present** — one of nine values (`authentication · authorization ·
  validation · not_found · conflict · business_rule · rate_limit · external_service · internal`),
  and the same nine in all three backend services. Use it as your default branch when you have no
  specific handling for a code. It is *derived* from `(code, statusCode)`, so one code can carry
  different categories at different statuses.
- `details.fields[]` is present for validation (`VALIDATION_ERROR`) failures — map each to its form field.
- On `internal` and `external_service` the `message` is replaced with a generic sentence and
  `details` is **omitted entirely**, in every environment — `requestId` is the only handle.
- `requestId` also appears as the `X-Request-Id` response header; quote it in bug reports.

> **⚠️ Breaking change (2026-07-17):** the whole API now uses this envelope uniformly. A handful of
> endpoints (notably **auth**, messaging link status, vendor inventory history/reservations)
> previously returned bare payloads or a `pagination` object; they now return `{ success, data, meta }`.
> See [FRONTEND-READINESS.md](../FRONTEND-READINESS.md) for the exact list. Provider **webhooks**
> (`/webhooks/*`) are the deliberate exception — they answer Stripe/Meta/Telegram, not your frontend,
> and keep their provider-specific bodies.

Full error catalog: [errors/README.md](./errors/README.md).

---

## Pagination

List endpoints accept these query parameters and return a `meta` block:

| Query param | Type | Default | Notes |
|---|---|---|---|
| `page` | integer ≥ 1 | `1` | 1-indexed |
| `limit` | integer 1–100 | `10` | page size |
| `sort` | string | `-createdAt` | field name; prefix `-` for descending (per-endpoint support varies — see each doc) |

Response `meta`:

```json
{ "total": 120, "page": 1, "limit": 20, "pages": 6 }
```

- `total` = total matching records; `pages` = `ceil(total / limit)`.
- The list itself is in `data` (an array). Some list endpoints add summary fields to `meta`
  (e.g. inventory reservations add `totalReserved`).

---

## Authentication

**One JWT session model, two delivery modes, chosen by the route namespace — never by a
header.** See [auth/README.md](./auth/README.md) for the full flow.

- **Browser clients**: log in via `POST /api/auth/login`; the server sets `access_token` (15 min) and
  `refresh_token` (30 d) **HttpOnly** cookies. Send `credentials: 'include'` on every request.
  Expired access tokens are **silently refreshed** by the server from the refresh cookie — no client action.
- **Native / WebView clients**: log in via `POST /api/auth/mobile/login`, which returns
  `data.tokens` (`accessToken`, `refreshToken`, `accessExpiresIn`, `refreshExpiresIn`) and sets
  **no cookie**. Send `Authorization: Bearer <accessToken>`; renew with
  `POST /api/auth/mobile/refresh`, which returns a **fresh pair** and slides the 30-day window.
  A bearer with an expired token is answered `401 AUTH_TOKEN_EXPIRED` and is **never** silently
  refreshed from an ambient cookie.
- **Service clients** (geo-tracker, wi-admin): a shared service token, not a user session — see
  the internal route docs.
- **When both are present**, the bearer wins. `Authorization` is read before the cookie, so a
  stale cookie in a native HTTP layer's OS jar can never beat a freshly-refreshed bearer.
- **Customers**: a different flow entirely — **no registration form and no password field.** The
  account is created on their first interaction with the WhatsApp / Telegram bot, and they sign in
  with a bot-issued magic link or 8-character code redeemed at `POST /api/auth/magic/{link,code}`.
  A storefront deep-links them to the bot and calls no registration endpoint. Full contract:
  [auth/customer-auth.md](./auth/customer-auth.md).
- **Roles**: every account holds one or more of `customer · vendor · agency · agent`. A JWT is
  scoped to **one active role**; switch with `GET /api/auth/auth-me/:role` (no password), or log in
  again with `role`; add a role via `POST /api/auth/add-role` (`/api/auth/mobile/add-role` for
  bearer clients). **`admin` is not a role you can authenticate as here** — administrators live in
  the separate wi-admin database and reach this service over the internal service surface, which is
  what the Admin column below means.
- **Current identity**: `GET /api/auth/me` (or `GET /api/auth/auth-me/:role`, `…/mobile/auth-me/:role`,
  on app launch to restore + refresh).

### Common auth error codes

| `error.code` | Status | Meaning |
|---|---|---|
| `AUTH_MISSING_TOKEN` | 401 | No token and no refresh cookie |
| `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_EXPIRED` | 401 | Token expired, refresh unavailable/failed |
| `AUTH_PASSWORD_CHANGED` | 401 | The token predates a password change. **Terminal — do not refresh**, the refresh cookie is refused too |
| `AUTH_TOKEN_INVALID` | 401 | Tampered/invalid signature |
| `AUTH_ROLE_NOT_FOUND` | 403 | Authenticated but wrong role for this endpoint |

---

## Permission matrix

Every route tree is guarded by role. `✅` = full access to that area's endpoints for that role;
`—` = no access (403 / not mounted). "Self" means scoped to the caller's own records.

| Area | Anonymous | Customer | Vendor | Agency | Agent | Admin |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Auth (register/login/refresh/logout) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Current user / role switch | — | ✅ | ✅ | ✅ | ✅ | ✅ |
| Product booking availability (`/products/:id/availability`) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Public catalog (`/public/products`, `/public/stores`, `/public/categories`) | ✅⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Published price list (`/public/plans`, `/public/credit-packs`) | ✅⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Published blog (`/public/articles`) | ✅⁵ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Cart & checkout | — | ✅ | — | — | — | — |
| Customer orders / confirm delivery | — | ✅ (self) | — | — | — | — |
| Gateway payments (`/payments`) | initiate/verify only³ | ✅ (self) | —⁴ | — | — | ✅ (all) |
| Vendor store / products / inventory / analytics | — | — | ✅ (self) | — | — | — |
| Billing (plans/credits) | — | — | ✅ (self) | ✅ (self) | ✅ (self) | ✅ |
| Earnings & payout requests | — | — | ✅ (self) | ✅ (self) | via COD¹ | ✅ (platform) |
| Delivery agency management | — | — | — | ✅ (self) | — | ✅ |
| Agent roster / memberships | — | — | — | ✅ (its agents) | ✅ (self) | ✅ |
| Shipment status transitions | — | — | — | ✅ | ✅ (own)² | ✅ |
| COD cash chain | — | — | — | ✅ (collect/remit) | ✅ (collect/deposit) | ✅ (confirm/oversight) |
| Agency ⇄ vendor connections | — | — | ✅ | ✅ | — | — |
| Agency ⇄ agent contracts | — | — | — | ✅ | ✅ | ✅ (transfer) |
| Tickets (support) | — | ✅ | ✅ | ✅ | ✅ | ✅ (all) |
| Notifications & preferences | — | ✅ (self)⁶ | ✅ (self) | ✅ (self) | ✅ (self) | — |
| Saved payment methods (`/me/payment-methods`) | — | ✅ | ✅ | ✅ | ✅ | ✅ |
| Change password (`/me/password`) | — | ✅ | ✅ | ✅ | ✅ | ✅ |
| Close account (`/me/close`) | — | ✅ (customer-only accounts) | — | — | — | — |
| File upload / management (`/files`) | — | ✅ | ✅ | ✅ | ✅ | ✅ (+ hard-delete/orphans) |
| Admin order controls / COD oversight / agent admin | — | — | — | — | — | ✅ |
| Tracking authorization (`/tracking/visible-agents`) | — | ✅ (own orders) | — | ✅ (its agents) | ✅ (self) | ✅ (all) |

¹ Agents are paid via the ordinary payout pipeline; the platform is the payer. See the COD docs.
² Both the agency and the assigned agent drive the same state machine by the **same transition
table**, through two endpoints (`PATCH /api/agency/shipments/:id/status`,
`POST /api/agent/shipments/:id/status`) — including `handing_over`, so a replacement agent records
their own pickup after a reassignment. What differs is ownership scoping, the optional failure
reason only the agent may attach, and the recorded `changedByRole`. Concurrent writes are resolved
by a from-status compare-and-set: the loser gets `409 SHIPMENT_STATUS_CONFLICT`. `delivered` is
reachable from neither endpoint (COD: the delivery code; prepaid: the customer's confirmation or the
3-day sweep). See [agent/shipments.md](./agent/shipments.md) and
[agency/shipments.md](./agency/shipments.md).
³ `POST /payments/initiate` and `POST /payments/verify` take no credentials; **`GET
/payments/:transactionId` requires auth and returns only the caller's own transaction** (breaking
change, 2026-07-29 — it used to be open). See [payments/README.md](./payments/README.md).
⁴ Vendors read a *booking's* payment state via `GET /api/bookings/:id/payment-status` for bookings
they own. Vendor/agency/agent **plan and credit purchases are a different surface** and create no
`PaymentTransaction` — see [billing-plans-across-roles.md](./billing-plans-across-roles.md).
⁵ `/api/public/*` is the **only** unauthenticated route tree besides auth, the single
booking-availability route above and the payment initiate/verify pair. It reads the plan catalog,
the credit packs, the published blog and the published product catalog — read-only, no identity, no
owner-scoped data. See [public/README.md](./public/README.md),
[public/catalog.md](./public/catalog.md) and [public/articles.md](./public/articles.md).

> **Correction (2026-08-14).** This row used to read "Catalog browse / product booking
> availability ✅" for Anonymous, and this footnote used to say "catalog browse" was already
> unauthenticated. Both were wrong: the *only* unauthenticated catalog route was
> `GET /api/products/:productId/availability` (service booking), and no public product read
> existed at all. It does now — the two are listed separately above because they are two
> different surfaces.
⁶ Customers have their own notification stack at `/api/customer/notifications` — inbox,
`unread-count`, mark-one-read, mark-all-read and channel preferences. It is the fourth of the four
stacks; see [customer/notifications.md](./customer/notifications.md).

---

## Uploads

`POST /api/files/upload` (multipart, field `files`, 1–10 files) and `POST /api/files/upload/video`
(field `videos`) are shared by **all authenticated roles**, with per-role size limits
(customer 100 MB · agency 200 MB · vendor 500 MB · agent 1 GB · admin 2 GB · video 70 MB). Manage with
`GET/PATCH/DELETE /api/files/:id`, `GET /api/files`, `GET /api/files/storage`. Uploaded files are
referenced elsewhere by their returned `id` (e.g. product images, branding, KYC) — what a file is
*for* is decided at that point, not at upload, so each upload is stored by its own detected media
type (`images/`, `documents/`, `audio/`, `archives/`, `videos/`, `other/`). Full contract:
[uploads/README.md](./uploads/README.md) (role-neutral) and [vendor/file-management.md](./vendor/file-management.md).

---

## Live tracking (geo-tracker)

The live map/GPS stream is a **separate service**. jovi-mall only answers *"which agents may this
viewer track?"* via `GET /api/tracking/visible-agents`; geo-tracker does the streaming.

- Authorization policy & the visible-agents contract: [tracking/live-tracking.md](./tracking/live-tracking.md),
  [tracking/agent-tracking-policy.md](./tracking/agent-tracking-policy.md).
- WebSocket connection, subscribe/heartbeat frames, payloads, reconnect: **geo-tracker**
  `../../geo-tracker/api-doc/tracking-websocket.md`.
- Session reads, routing, ETA, locations: `../../geo-tracker/api-doc/`.

Same JWT signs both services — forward the viewer's access token to geo-tracker.

---

## Documentation index

### Cross-cutting
- [Auth & sessions](./auth/README.md) · [**Customer auth (bot registration + passwordless sign-in)**](./auth/customer-auth.md) · [Bot `/login` & `/reset-password`](./auth/magic-login.md) · [Onboarding](./auth/onboarding.md)
- [Change password (`/me/password`, all roles)](./me/password.md) · [**Change email or phone (`/me/{email,phone}`, all roles)**](./me/contact-change.md) — pending until proved; the identifier never moves early · [**Close account (`/me/close`, customers)**](./me/account-closure.md) — anonymise-and-retain, *not* a deletion (ADR-A02)
- [**Role closure: answering an administrator's request (`/me/closure-request`, all roles)**](./me/role-closure.md) — one role, confirmed by its owner, irreversible (ADR-A10). Frontend: [cross-role changelog](./FRONTEND-CHANGELOG-role-closure.md) · [vendor](./vendor/FRONTEND-CHANGELOG-role-closure.md) · [agency](./agency/FRONTEND-CHANGELOG-role-closure.md) · [agent](./agent/FRONTEND-CHANGELOG-role-closure.md) · [customer](./customer/FRONTEND-CHANGELOG-role-closure.md)
- [**Public API (no auth)**](./public/README.md) — the published price list: plan catalog + credit packs, for the marketing site
- [**Public catalog (no auth)**](./public/catalog.md) — the storefront's read side: products, categories, stores. **Product URLs are nested under their store**
- [**Public blog (no auth)**](./public/articles.md) — articles, typed blocks, hreflang & slug redirects. The editor is **wi-admin's** (`admin/api-doc/api/content.md`), not this service's
- [**Public app downloads (no auth)**](./public/app-downloads.md) — the **agent APK**, for the landing page’s download button. `/app/agent-android/download` is a **302** to the CDN and is the stable link; `/latest` carries the version, size, `minSdk` and the **signing-certificate fingerprint**
- [**Reviews & ratings — cross-role**](./reviews.md) — one module, **two subjects**: a product review (public, verified purchase) and a **delivery** review (internal, written by the customer *and* the vendor *and* the agency, each feeding a different factor of the agent's trust score). Also the rule for `aggregateRating`: emit it **iff** `rating` is non-null
- [**Billing, plans & credit — cross-dashboard guide**](./billing-plans-across-roles.md) (vendor · agency · agent · admin)
- [Error catalog](./errors/README.md)
- [Geospatial addresses & address search](./geo/README.md)
- [Payments (role-neutral)](./payments/README.md) — `/options` · initiate · verify · read a transaction. The client picks a **provider** (`MTN` / `ORANGE` / `CARD`), the server picks the aggregator: [routing.md](./payments/routing.md) is the contract
- [**Phase D · 0 · 1 — what the readiness phases changed**](./phase-d-0-1/README.md) — one document per audience ([admin](./phase-d-0-1/admin-dashboard.md) · [vendor & agency dashboards](./phase-d-0-1/vendor-agency-dashboard.md) · [customer app](./phase-d-0-1/customer-app.md) · [agency & agent app](./phase-d-0-1/agency-agent-app.md)). Real mobile money, the one-time-code step, callback settlement, refund verdicts, and the ten decisions with their build status
- [**Phase 2 · 3 — deployability and the cross-service seam**](./FRONTEND-CHANGELOG-phase-2-3.md) — the cross-role page, plus one per role folder ([vendor](./vendor/FRONTEND-CHANGELOG-phase-2-3.md) · [agency](./agency/FRONTEND-CHANGELOG-phase-2-3.md) · [agent](./agent/FRONTEND-CHANGELOG-phase-2-3.md) · [customer](./customer/FRONTEND-CHANGELOG-phase-2-3.md) · [landing & shop](./public/FRONTEND-CHANGELOG-phase-2-3.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-phase-2-3.md) · [tracking clients](../../geo-tracker/api-doc/FRONTEND-CHANGELOG-phase-2-3.md)). 🔴 **A dropped tracking subscription used to always say `shipment_completed`** — read your role's page before shipping anything that reads that frame
- [**Phase 4 · 5 — hardening and the admin cutover**](./FRONTEND-CHANGELOG-phase-4-5.md) — the cross-role page, plus one per role folder ([vendor](./vendor/FRONTEND-CHANGELOG-phase-4-5.md) · [agency](./agency/FRONTEND-CHANGELOG-phase-4-5.md) · [agent](./agent/FRONTEND-CHANGELOG-phase-4-5.md) · [customer](./customer/FRONTEND-CHANGELOG-phase-4-5.md) · [landing & shop](./public/FRONTEND-CHANGELOG-phase-4-5.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-phase-4-5.md) · [tracking clients](../../geo-tracker/api-doc/FRONTEND-CHANGELOG-phase-4-5.md)). 🔴 **Two deliberate breaks**: `FileDetail.url` is now `string | null` with a new `access` field, and a session is capped at **90 days absolutely** (`AUTH_SESSION_CAP_REACHED` — route to login, never retry). Plus: every upload is really scanned now, and **there is no public `/api/admin/*` any more**
- [**Order detail — the customer app's four asks, answered**](./customer/FRONTEND-CHANGELOG-order-detail.md) (customer app only, 2026-08-23). A shipment now carries the delivery **`agency`** (logo + published support contacts) and — new policy, [ADR-A06](../docs/ADR-A06-AGENT-IDENTITY-DISCLOSURE.md) — the carrying **`agent`**'s partial name and photo, revoked once the parcel settles. ⚠ Its `visibleFrom` is `"shipped"`, **not** `"out_for_delivery"`, and the two are not the same thing here. Also: a refused payment initiation no longer marks an order `AWAITING_PAYMENT`, and a null address `location` no longer blocks every write to a customer
- [**Email verification — one page for all four apps**](./FRONTEND-CHANGELOG-email-verification.md) (cross-role, 2026-08-24). 🔴 **The registration-verification email used to link at the API**, so clicking it rendered raw JSON and the token was routinely spent by a mail-client prefetch before anyone tapped it. It now points at `{STOREFRONT_URL}/verify-email?token=…&app={role}`, which POSTs to a **new `POST /api/auth/verify-email`** (the `GET` stays for links already in inboxes). Both emailed-token pages gained **`app=`** — a role KEY, never a URL. Nothing breaks
- [**Every review publishes immediately; administrators hide / show / delete afterwards**](./FRONTEND-CHANGELOG-reviews-publish-directly.md) (cross-role, **2026-10-05, not deployed yet**; deploy needs `migrate:reviews-publish-all`), plus the [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-reviews.md) page. Review statuses are now `published` · `unpublished` (`pending` and `rejected` are gone); a deleted review's author may write again. Storefront, vendor and agency dashboards drop their "waiting for approval" state.
- [**Product categories: several per product, one shared list, a duplicate guard**](./FRONTEND-CHANGELOG-product-categories.md) (cross-role, **2026-10-04, not deployed yet**; deploy needs `migrate:product-categories`), plus one per app ([vendor](./vendor/FRONTEND-CHANGELOG-product-categories.md) · [landing & shop](./public/FRONTEND-CHANGELOG-product-categories.md) · [agency](./agency/FRONTEND-CHANGELOG-product-categories.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-product-categories.md)). Every product payload gains `categories: [{id, name, slug}]`, and `category` becomes the deprecated primary name. Vendors pick or type 1–5 categories and get a "Did you mean …?" refusal (`422 CATEGORY_SIMILAR_EXISTS`) on look-alikes. `?category=` takes a slug, id or name. The agent app is unaffected.
- [**Service listings: a second kind of vendor, paid by the lead**](./FRONTEND-CHANGELOG-service-listings.md) (**2026-11-07, not deployed**). Providers publish listings; customers tap to unlock a contact and the provider pays credits. Contract: [vendor/service-listings.md](./vendor/service-listings.md), [customer/service-listings.md](./customer/service-listings.md). Frontend: [vendor](./vendor/FRONTEND-CHANGELOG-service-listings.md) · [storefront and customer](./customer/FRONTEND-CHANGELOG-service-listings.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-service-listings.md).
- [**Listing reviews, saved listings and provider referrals**](./FRONTEND-CHANGELOG-listing-reviews-saves-referrals.md) (**2026-11-08, not deployed**). Customers save a listing beside their products and review it after unlocking a contact; listing cards carry a real `rating`; a partner earns on what a referred service provider pays Wi-Mall (`provider` category, `paymentKind`). Contract: [reviews.md](./reviews.md), [customer/saved-and-viewed.md](./customer/saved-and-viewed.md), [me/referrals.md](./me/referrals.md). Frontend: [storefront, public](./public/FRONTEND-CHANGELOG-listing-reviews.md) · [storefront, signed in](./customer/FRONTEND-CHANGELOG-listing-reviews-saves.md) · [vendor](./vendor/FRONTEND-CHANGELOG-listing-reviews.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-listing-reviews-saves-referrals.md).
- [**Service listings: provider country at sign-up, two phone numbers, listing search**](./vendor/FRONTEND-CHANGELOG-listings-dashboard-asks.md) (**2026-11-08, not deployed**). A provider's `country` is set from the sign-up phone (backfill for earlier providers); a listing's contacts gain `phone2`, unlocked with `phone` as one field (reveal value `{ number, numbers }`); `GET /api/vendor/listings?q` searches title and company name, accent-insensitive. Contract: [vendor/service-listings.md](./vendor/service-listings.md), [customer/service-listings.md](./customer/service-listings.md). Frontend: [vendor](./vendor/FRONTEND-CHANGELOG-listings-dashboard-asks.md) · [storefront](./customer/FRONTEND-CHANGELOG-listing-two-phones.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-listing-two-phones.md).
- [**The referral program**](./FRONTEND-CHANGELOG-referrals.md) (**2026-11-02, not deployed**). Off until an administrator switches it on. Contract: [me/referrals.md](./me/referrals.md), [admin/referrals.md](./admin/referrals.md). Frontend: [landing and shop](./public/FRONTEND-CHANGELOG-referrals.md) · [vendor](./vendor/FRONTEND-CHANGELOG-referrals.md) · [agency](./agency/FRONTEND-CHANGELOG-referrals.md) · [agent](./agent/FRONTEND-CHANGELOG-referrals.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-referrals.md).
- [**Partial payment: part online, the rest in cash at delivery**](./customer/FRONTEND-CHANGELOG-partial-payment.md) (**2026-11-01, not deployed**). Off until a vendor opts in. Frontend: [customer](./customer/FRONTEND-CHANGELOG-partial-payment.md) · [vendor](./vendor/FRONTEND-CHANGELOG-partial-payment.md) · [agency](./agency/FRONTEND-CHANGELOG-partial-payment.md) · [agent](./agent/FRONTEND-CHANGELOG-partial-payment.md).
- [**Wi-Mall Protection: 3 days after delivery; a problem report puts the money on hold**](./FRONTEND-CHANGELOG-wi-mall-protection.md) (cross-role, **2026-10-10, not deployed**). Auto-confirmation 7 → 3 days, `protection` on the customer's order, `holds_earnings` on a ticket, pause reason `customer_problem_reported`.
- [**Earnings: available 3 days after delivery, and paused earnings**](./vendor/FRONTEND-CHANGELOG-earnings-hold-and-pauses.md) (**2026-10-05**, owner decisions). The hold now starts when the courier finishes the order's last parcel and lasts 3 days (was: 7 days after completion). Money can be **paused**: a seller cancelling a PAID order or a paid booking from the status menu (both open a HIGH-priority refund ticket), a card dispute, or an administrator; the paused time never counts. The vendor return window now runs from delivery. No response shape changed for apps. Per app: [vendor](./vendor/FRONTEND-CHANGELOG-earnings-hold-and-pauses.md) · [agency](./agency/FRONTEND-CHANGELOG-earnings-hold.md) · [agent](./agent/FRONTEND-CHANGELOG-earnings-hold.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-earnings-pauses.md).
- [**Refund fees, delivery at fault, damage claims**](./customer/FRONTEND-CHANGELOG-refund-fees.md) (**2026-10-22**, owner decisions). A refund deducts the payment fee (2%, kept by the aggregator when the customer paid) and the transfer fee (2% of the rest); card: payment fee only; COD: transfer fee only; a seller who cancels a paid order pays both. A refund takes an agency's delivery fee back only when the delivery was at fault inside its own window; damage claims charge an agency up to its own per-item limit. Every movement carries a plain-language explanation (`GET /api/{vendor,agency,agent}/earnings/adjustments`). Per app: [customer](./customer/FRONTEND-CHANGELOG-refund-fees.md) · [vendor](./vendor/FRONTEND-CHANGELOG-refund-fees.md) · [agency](./agency/FRONTEND-CHANGELOG-refund-fees.md) · [agent](./agent/FRONTEND-CHANGELOG-refund-fees.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-refund-fees-and-claims.md). Contract: [admin/agency-claims.md](./admin/agency-claims.md).
- [**Agency earnings released by the agency's own terms**](./agency/FRONTEND-CHANGELOG-earnings-release-by-terms.md) (**2026-10-22**, owner decisions). An agency's and its rider's share of a delivery is held 3 days if the agency pays returns, otherwise for its damage-claim deadline capped at 3, and with neither is released the night after the delivery is confirmed; counted from its own parcel. An administrator's order pause no longer stops a free agency; a new **delivery pause** (`kind: shipment`) does. No response shape changed for apps. Per app: [agency](./agency/FRONTEND-CHANGELOG-earnings-release-by-terms.md) · [agent](./agent/FRONTEND-CHANGELOG-earnings-release-by-terms.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-delivery-pause.md).
- [**The Legal Centre: seven documents and a hub, linked from the landing site**](./public/FRONTEND-CHANGELOG-legal-centre.md) (**2026-10-05**, landing & shop only, no API change). Every legal document, its CDN URL (`https://cdn.wi-mall.com/legal/<slug>-<en|fr>.html`) and where the site must link it: footer, role-specific sign-up agreements, checkout, the product returns tab, the refund panel, the cookie notice. Retires the site's own `/cookies` text.
- [**Refunds: payouts for mobile money, a 2% transfer fee, COD waits for the cash**](./payments/README.md#refunds--payouts-for-mobile-money-the-card-api-for-cards-2026-10-05) (**2026-10-05, not deployed yet**; plan `../PRODUCTION-READINESS/REFUND-FLOW-PLAN.md`). Every refund is a refund request: a card is refunded in full through Stripe; mobile money is sent back by transfer to the number that paid, **minus 2%** (5,000 → 4,900); COD waits until the cash reached the platform. NotchPay’s refund API path is removed. Per app: [customer](./customer/FRONTEND-CHANGELOG-refund-flow.md) (orders/bookings gain a `refund` block + 11 notifications) · [admin refund queue](./admin/refunds.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-refund-flow.md). ⚠ The vendor refund response is **breaking** (`status` is the request’s, no longer always `completed`).
- [**Agency: products, stock requests and statements name their vendor/product; product search**](./agency/FRONTEND-CHANGELOG-agency-names-and-search.md) (agency app, **2026-10-04, not deployed yet**, no migration). `GET /api/agency/products` rows gain `vendor` (store name, display name, logo `FileDetail`, verified) and the list takes `search` · `source` · `status` · `categoryId` · `vendorId` · `sortBy` · `sortDir` plus `meta.totalPages`; stock requests gain `product` / `vendor` / `location` / `stockLevelId` and `search`; agency storage statements gain `vendor`; the inventory summary gains `uncountedRows` and `awaitingMyDecisionCount`. All additive — ⚠ except that `/agency/products` now rejects unknown query parameters with `400 VALIDATION_ERROR`. Vendor app: [stock requests gain the same names + `search`](./vendor/FRONTEND-CHANGELOG-stock-request-names.md)
- [**Delivery regions are validated · forced pushes to agents and agencies**](./FRONTEND-CHANGELOG-delivery-region-and-force.md) (cross-role, **2026-10-02, not deployed yet**), plus one per app ([customer](./customer/FRONTEND-CHANGELOG-delivery-region-and-force.md) · [vendor](./vendor/FRONTEND-CHANGELOG-delivery-region-and-force.md) · [agency](./agency/FRONTEND-CHANGELOG-delivery-region-and-force.md) · [agent](./agent/FRONTEND-CHANGELOG-delivery-region-and-force.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-delivery-region-and-force.md)). A drop-off stored as `"Centre Region"` never matched a contract covering `centre`, so nobody could take it. Matching is fixed; customer addresses must now name a real region (new `400 ADDRESS_REGION_INVALID` with a picker list); the agency's `force` also waives the region; administrators at every tier can force-push to an agent or move a shipment to another agency.
- [**Vendors can delete a product permanently — archived and never sold only**](./vendor/FRONTEND-CHANGELOG-product-permanent-delete.md) (vendor dashboard, **2026-10-18, not deployed yet**, additive, no migration). New `DELETE /api/vendor/products/:id/permanent` with body `{ "confirm": true }`; refused with `422 CATALOG_PRODUCT_DELETE_BLOCKED` and every reason in `details.blockers[]`. ⚠ `DELETE /api/vendor/products/:id` still **archives** — do not repoint the existing button. Also: both archive routes now tell AI search.
- **Connections: directories list active accounts only, and "why can't I publish" names the agency problem** (**2026-10-18, not deployed yet**, additive). Per app: [vendor](./vendor/FRONTEND-CHANGELOG-connection-activation.md) · [agency](./agency/FRONTEND-CHANGELOG-connection-activation.md) · [agent](./agent/FRONTEND-CHANGELOG-connection-activation.md). New: `counterpartyStatus` on every `ConnectionDto`, `details.reason` + `scope` on `CATALOG_PRODUCT_NO_DELIVERY_AGENCY`; the vendor/agency/agent directories drop `pending_verification` accounts; the automatic default agency is set only to an `active` agency. **Follow-up, same day:** `counterpartyProfile` (name · logo · KYC) on every `ConnectionDto`, and the vendor / agency / agent profile `PATCH` now activates an account whose name completes the fundamentals: [vendor](./vendor/FRONTEND-CHANGELOG-activation-and-counterparty.md) · [agency](./agency/FRONTEND-CHANGELOG-activation-and-counterparty.md) · [agent](./agent/FRONTEND-CHANGELOG-activation.md).
- **Appointments: where they happen, a link revealed shortly before, and moves that need the other side's agreement** (**2026-10-26, not deployed yet**, no migration; plan `../PRODUCTION-READINESS/APPOINTMENT-LOCATION-AND-ACCESS-PLAN.md`). A service gets `serviceConfig.location` (vendor address · customer address · online) and `serviceConfig.access` (link, instructions, reveal margin); each booking keeps a copy, and the customer sees the link only from the margin before the start, only once confirmed AND paid. 🔴 A vendor's `PATCH …/reschedule` now **proposes** (the customer accepts or declines; a decline waives the cancellation policy); a customer's move on a `manual` service is a request. Per app: [vendor](./vendor/FRONTEND-CHANGELOG-appointment-location-and-moves.md) · [customer shop](./customer/FRONTEND-CHANGELOG-appointment-location-and-moves.md). Bot: `bookings_create` takes `addressId`.
- **COD restrictions: an administrator can switch cash on delivery off for one customer or one delivery agency** (**2026-10-10, not deployed yet**, additive). Per app: [customer shop + bot](./customer/FRONTEND-CHANGELOG-cod-restrictions.md) · [vendor](./vendor/FRONTEND-CHANGELOG-cod-restrictions.md) · [agency](./agency/FRONTEND-CHANGELOG-cod-restrictions.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-cod-restrictions.md). Internal contract: [internal-service-api.md](./admin/internal-service-api.md). New: `cashOnDelivery.reason: "customer_restricted"`, `422 COD_CUSTOMER_RESTRICTED`, `422 COD_AGENCY_RESTRICTED` (⛔ `force` does not waive it), `codLimitHold.kind: "agency_restricted"`, `codRestricted` on the agency's COD limit read.
- **Tickets: the parties of an order now follow every ticket about it** (**2026-10-09, not deployed yet**, additive — no route or field changed). A ticket on an `ORDER` or `SHIPMENT` is followed automatically by the order's vendor and every agency and agent on its shipments, so each app now lists order tickets it did not open. Per app: [vendor](./vendor/FRONTEND-CHANGELOG-ticket-followers.md) · [agency](./agency/FRONTEND-CHANGELOG-ticket-followers.md) · [agent](./agent/FRONTEND-CHANGELOG-ticket-followers.md) · [customer shop](./customer/FRONTEND-CHANGELOG-ticket-followers.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-ticket-people-and-followers.md). Only the creator may close; `waiting_on_<role>` now works for the parties; no notification is sent when a party is added.
- [**COD limits: agent pool 500 000 for all · agency limit 1 000 000 + admin pin · vendor COD terms · force**](./FRONTEND-CHANGELOG-cod-limits.md) (cross-role, **2026-10-02**). ⚠ Supersedes the "pool from the plan" half of the entry below: the plan no longer sets an agent's pool (`source: "default"`), agencies get a cash limit, vendors get `GET/PUT /api/vendor/profile/cod-terms`, and dispatch / assign accept `force: true`. New errors `COD_VENDOR_NOT_ACCEPTED`, `COD_AGENCY_LIMIT_EXCEEDED`.
- [**COD limits · delivery-fee proposals · salaried agents · their notifications — one page per app**](./vendor/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md) (**2026-10-02, not deployed yet**; deploy needs `migrate:delivery-fee-proposal-indexes`; decision record [ADR-A09](../docs/ADR-A09-COD-LIMITS-AND-DELIVERY-FEES.md)). Per app: [vendor](./vendor/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md) · [agency](./agency/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md) · [agent](./agent/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md) · [customer](./customer/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-cod-limits.md). Cross-role detail: [delivery-fee proposals](./FRONTEND-CHANGELOG-delivery-fee-proposals.md) (+ [vendor reference](./vendor/delivery-fee-proposals.md)) · [monthly-salary contracts](./FRONTEND-CHANGELOG-contract-salary.md) · [notifications + 3 new deep links](./FRONTEND-CHANGELOG-cod-fee-notifications.md). ⛔ Vendor approve/reject of a fee proposal **requires `version`**; `→ picked_up` can be refused `409 SHIPMENT_DELIVERY_FEE_PENDING`; `pool.source` and `earning.basis` gain values (`default`, `contract_salary`).
- [**COD pool from the plan · the agent's emergency contact for administrators**](./FRONTEND-CHANGELOG-cod-pool.md) (cross-role, 2026-09-21), plus one per app ([agent](./agent/FRONTEND-CHANGELOG-cod-pool.md) · [agency](./agency/FRONTEND-CHANGELOG-cod-pool.md) · [landing](./public/FRONTEND-CHANGELOG-cod-pool.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-agent-cod-pool-and-emergency-contact.md)). An agent's COD pool is now **automatic**: `0` until their identity is verified, then their plan's new `max_cod_pool` (Free 500 000 · Plus 1 000 000 · Pro 2 000 000). The agent can lower it (`PUT /api/agent/cod/pool`), and an administrator's value became a **pin** that outranks the plan. ⚠ **One breaking body, admin only**: `PUT /api/v1/agents/:agentId/cod-threshold` now requires `reason`. Also: the admin agent detail shows the **emergency contact**
- [**COD cash hand-overs need a proof photo; the reference is optional**](./FRONTEND-CHANGELOG-cod-cash-proof.md) (cross-role, 2026-09-27), plus one per app ([agent](./agent/FRONTEND-CHANGELOG-cod-cash-proof.md) · [agency](./agency/FRONTEND-CHANGELOG-cod-cash-proof.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-cod-cash-proof.md)). 🔴 **Two request bodies become `multipart/form-data`**: `POST /api/agent/cod/deposits` and `POST /api/agency/cod/remittances` now require an image in field `file`, and a client still sending JSON gets `400 COD_PROOF_FILE_REQUIRED`. Deposit and remittance rows gain `proof` (a private `FileDetail`, `url: null`), with new `…/proof/file` byte routes. `COD_DEPOSIT_REFERENCE_REQUIRED` is gone
- [**Net revenue, true earnings and a feed that adds up**](./vendor/FRONTEND-CHANGELOG-analytics-net-revenue.md) (2026-09-27), one page per app ([vendor](./vendor/FRONTEND-CHANGELOG-analytics-net-revenue.md) · [agency](./agency/FRONTEND-CHANGELOG-analytics-and-earnings.md) · [agent](./agent/FRONTEND-CHANGELOG-analytics-and-earnings.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-account-statements.md)). 🔴 **Vendor analytics is a breaking change.** Net revenue is now gross − bargain fee − commission − delivery fee − COD fee, a sale is dated when the money arrived, and `503 NOT_READY` is gone. Agencies and agents get **new** `/analytics` endpoints. A paid delivery's quote shows the real amount (`estimated: false`), and a returned COD shipment shows `0`. The transactions feed gains `direction: "internal"` and payout rows. Administrators can now **email or download account statements**
- [**Pay with a provider, not a gateway**](./FRONTEND-CHANGELOG-payment-providers.md) (cross-role, 🟡 draft, 2026-09-30), plus one per app ([customer](./customer/FRONTEND-CHANGELOG-payment-providers.md) · [vendor](./vendor/FRONTEND-CHANGELOG-payment-providers.md) · [agency](./agency/FRONTEND-CHANGELOG-payment-providers.md) · [agent](./agent/FRONTEND-CHANGELOG-payment-providers.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-payment-providers.md)). Apps call the new **`GET /api/payments/options`** and send **`provider`** (`MTN` / `ORANGE` / `CARD`) on every charge; `gateway` is **accepted and ignored**, and an administrator switches aggregators with no release. Three new refusals: `422 PAYMENT_PROVIDER_PHONE_MISMATCH`, `422 PAYMENT_PROVIDER_UNAVAILABLE` (`details.offered`), `400 PAYMENT_PROVIDER_REQUIRED`. Nothing breaks
- [**Orange Money payment code (`CODE_FIRST`) and mobile-money limits**](./FRONTEND-CHANGELOG-payment-code.md) (cross-role, ✅ built 2026-10-05), plus one per app ([customer](./customer/FRONTEND-CHANGELOG-payment-code.md) · [vendor](./vendor/FRONTEND-CHANGELOG-payment-code.md) · [agency](./agency/FRONTEND-CHANGELOG-payment-code.md) · [agent](./agent/FRONTEND-CHANGELOG-payment-code.md) · [admin dashboard](../../admin/api-doc/FRONTEND-CHANGELOG-payment-code.md)). A seventh aggregator, **NovaSend**: its Orange Money needs a code the customer dials for BEFORE paying, sent as `channel.paymentCode` (`/options` says `flow: "CODE_FIRST"` + `codeUssd`), and it takes 200–500,000 XAF (`limits`). Three new 422s: `PAYMENT_CODE_REQUIRED`, `PAYMENT_CODE_REJECTED`, `PAYMENT_AMOUNT_OUT_OF_RANGE`. Nothing breaks; ship it before NovaSend is switched on
- [**Verification no longer gates work or withdrawals**](./FRONTEND-CHANGELOG-verification-no-longer-gates-work.md) (cross-role, 2026-09-27 — agency app · agent app · vendor dashboard · admin dashboard). An **unverified agent can contract, is listed in the agency directory and takes prepaid work**; KYC gates **COD only** (`422 AGENT_KYC_NOT_VERIFIED` moves from the contract endpoints to COD assign / accept / reassign, `kyc_not_verified` leaves eligibility, a COD limit on an unverified agent is dormant, new admin remedy `verify_agent_kyc`). And the unverified-owner payout cap is **deleted**: `payoutAllowance` is always `null`, `EARNINGS_PAYOUT_UNVERIFIED_CAP_REACHED` is gone. No shape changed; UI copy has to change.
- **Payout methods** — where you get paid *to* (mobile money · bank · **card**), one schema documented per role: [vendor](./vendor/payout-methods.md) · [agency](./agency/payout-methods.md) · [agent](./agent/payout-methods.md). Distinct from *payment* methods, which are what you pay *with*
- [Uploads (role-neutral)](./uploads/README.md)
- [**Health probes & metrics**](./health.md) — `/api/health` (frozen — geo-tracker's readiness depends on it), `/api/health/{live,ready}`, `/metrics`
- [System uptime / status](./system-uptime-status.md) — ⚠ an **unserved** frontend spec; the operator surface is [admin/system.md](./admin/system.md)
- [**Messaging connections**](./connections/README.md) — connecting a WhatsApp or Telegram account, **any role**. One mechanism, one code box; replaces the two separate linking flows
- [WhatsApp bot webhook](./whatsapp/README.md) · [WhatsApp notification templates](./notifications/whatsapp-templates.md)
- [**Proactive messages — the plan**](./notifications/PROACTIVE-MESSAGES-PLAN.md) (2026-09-27, **plan only, nothing built**) — every message the platform sends *first* (order placed, payment failed, out for delivery, COD code, booking reminder…) ending in the obvious next action, as a button that works on WhatsApp and Telegram. ⚠ Its first finding: the in-chat half is **already built and green**, and both documents describing it — including [`whatsapp-templates.md` § 14.4](./notifications/whatsapp-templates.md) — describe a draft that was revised before it shipped. ⛔ Its second: **three templates the send path names do not exist at Meta**, two of them payment failures, so out of window the customer is told nothing
- [Telegram bot webhook & admin send](./telegram/README.md) · [Google Calendar (OAuth)](./integrations/google-calendar.md)
- [**n8n customer agent — design**](./n8n/README.md) (2026-08-24, **design only**) — the WhatsApp/Telegram customer bot: a [60-tool catalogue](./n8n/tools/catalog.json), a [34-command specification](./n8n/COMMAND-SPECIFICATION.md), the [architecture](./n8n/ARCHITECTURE.md) and [twelve backend gaps](./n8n/BACKEND-GAPS.md). ⚠ Its premise: **there is no way for the automation layer to act as a customer today** — `/api/internal/*` covers agents, shipments and admin only, and the four live bot commands mint credentials for a *human to redeem in a browser*. GAP-001 is the curated surface that closes it, and no customer bearer token ever leaves the backend

### Customer
- **▶ [What changes on 2026-10-05: refunds you can follow](./customer/FRONTEND-CHANGELOG-refund-flow.md)** (not deployed yet) — orders and bookings gain a `refund` block (status, **net** amount, the 2% fee line, masked number); show it, never show "failed"; eleven new refund notifications on the existing order/booking deep links
- **▶ [What changes on 2026-10-02: a shop may refuse cash on delivery](./customer/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md)** (not deployed yet) — handle `422 COD_VENDOR_NOT_ACCEPTED` at checkout; ⚠ the web cart quote does **not** predict it (the Mini App's `cashOnDelivery` does)
- **▶ [Auth — registration & sign-in](./auth/customer-auth.md)** — **start here if you are building the storefront.** Customers register in the bot and sign in without a password; there is no registration endpoint and no password field
- **▶ [What changes on 2026-09-30: pay with a provider, not a gateway](./customer/FRONTEND-CHANGELOG-payment-providers.md)** (🟡 draft) — build the payment choices from `GET /api/payments/options` and send `provider` (`MTN` / `ORANGE`) on checkout, order and booking payments; stop sending `gateway`. Handle `422 PAYMENT_PROVIDER_PHONE_MISMATCH` / `PAYMENT_PROVIDER_UNAVAILABLE`
- **▶ [NovaSend: Moon SARL, no Orange code (2026-11-04)](./customer/FRONTEND-CHANGELOG-novasend-moon-sarl.md)** (✅ built) — show `instructions.payeeName` and `ussdCode` on the waiting screen; Orange gets no prompt; replaces the entry below
- **▶ [Orange Money payment code (2026-10-05)](./customer/FRONTEND-CHANGELOG-payment-code.md)** (⚠ superseded, do not build) — a `CODE_FIRST` entry in `/options` → USSD hint + code input, sent as `channel.paymentCode` on all four pay doors; handle `PAYMENT_CODE_REQUIRED` / `PAYMENT_CODE_REJECTED` / `PAYMENT_AMOUNT_OUT_OF_RANGE`
- **▶ [A minimum basket per shop, for delivery](./customer/FRONTEND-CHANGELOG-delivery-minimum.md)** (2026-09-27, storefront + customer app) — checkout can refuse with `422 ORDER_BELOW_DELIVERY_MINIMUM` when one shop's items are too small to carry the delivery fee the vendor pays ([ADR-A07](../docs/ADR-A07-DELIVERY-COST-CAP.md)); the cart quote now predicts it per shop (`perVendor[].deliveryMinimum`, optional `paymentMethod`). Additive — nothing breaks
- **▶ [Remind the vendor about an appointment](./customer/FRONTEND-CHANGELOG-booking-reminder.md)** (2026-11-03, storefront) — one per booking, `POST /api/customer/bookings/:id/reminder`, shown from `reminder.canSend`
- **▶ [Answering a vendor's proposed price](./customer/FRONTEND-CHANGELOG-booking-price-proposal.md)** (2026-11-03, storefront) — accept or decline, the `pricing` block, and paying a difference through `pay-balance`
- **▶ [Order detail — the four asks, answered](./customer/FRONTEND-CHANGELOG-order-detail.md)** (2026-08-23) — the delivery agency's logo and support contacts, the carrying agent's partial identity ([ADR-A06](../docs/ADR-A06-AGENT-IDENTITY-DISCLOSURE.md)), and two bug fixes
- [Profile & addresses](./customer/profile.md) · [Cart](./customer/cart.md) · [Orders](./customer/orders.md) · [**Wishlist & recently viewed**](./customer/saved-and-viewed.md) — server-side, replacing the storefront's `localStorage`; entries degrade rather than vanish when a product goes off sale
- [Bookings](./customer/bookings.md) · [Payment methods](./customer/payment-methods.md) · [Digital products](./customer/digital-products.md) · [Tickets](./customer/tickets.md)
- [**Reviews**](./reviews.md) — `/api/customer/reviews`. A customer reviews a **product** they bought *and* a **delivery** they received; the two have different eligibility rules and only the first is ever published
- [**The bot as a shopping surface**](./n8n/README.md) (**design only**) — what a customer can do from WhatsApp or Telegram, and which of these customer endpoints sits behind each command. Read [COMMAND-SPECIFICATION.md](./n8n/COMMAND-SPECIFICATION.md) before writing bot-facing copy: it carries the rules a chat window makes specific — the delivery code is never sent unasked, `estimatedDelivery` is always null, an agent's phone number is never published, and a product's unavailability is never explained

### Vendor
- **▶ [What changes on 2026-10-02: COD terms, COD-limit holds + "dispatch anyway", delivery-fee proposals](./vendor/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md)** (not deployed yet) — ⛔ approve/reject a fee proposal must send `version`; manual dispatch can answer `422 COD_AGENCY_LIMIT_EXCEEDED` (resend with `force: true`)
- **▶ [What changes on 2026-09-30: pay with a provider, not a gateway](./vendor/FRONTEND-CHANGELOG-payment-providers.md)** (🟡 draft) — plan purchase and top-up send `provider` from `GET /api/payments/options`; the card key comes from `/options`, not `VITE_STRIPE_PUBLISHABLE_KEY` ([card path rewritten](./vendor/stripe-payments.md))
- **▶ [NovaSend: Moon SARL, no Orange code (2026-11-04)](./vendor/FRONTEND-CHANGELOG-novasend-moon-sarl.md)** (✅ built) — show `instructions.payeeName` and `ussdCode` on the waiting screen; replaces the entry below
- **▶ [Orange Money payment code (2026-10-05)](./vendor/FRONTEND-CHANGELOG-payment-code.md)** (⚠ superseded, do not build) — billing sends `channel.paymentCode` for a `CODE_FIRST` provider; three new 422s; `limits` on `/options`
- [Store](./vendor/store.md) · [Profile](./vendor/profile.md) · [Onboarding](./vendor/onboarding.md) · [**Identity verification**](./vendor/identity-verification.md) — the ID scans, the selfie and the location sketches an administrator reviews. ⚠ Nothing is required and nothing is graded here: the checklist is the reviewers' and it is documented in that file
- **▶ [What changes on 2026-11-03: remind the customer about an appointment](./vendor/FRONTEND-CHANGELOG-booking-reminder.md)** — one per booking, `POST /api/vendor/bookings/:id/reminder`, shown from `reminder.canSend`; a customer's reminder arrives as `booking.reminder`
- **▶ [What changes on 2026-11-03: proposing a price on a manual appointment](./vendor/FRONTEND-CHANGELOG-booking-price-proposal.md)** — a proposal before approval, a price with a new time, and 🔴 `fixedPrice` refused at completion on a manual service
- **▶ [What changes on 2026-10-04: product categories, the vendor's half](./vendor/FRONTEND-CHANGELOG-product-categories.md)** — a 1–5 category picker, `categories: [{id}|{name, confirmNew?}]` on every product write, the "Did you mean …?" refusal (`422 CATEGORY_SIMILAR_EXISTS`) ([endpoints](./vendor/categories.md) · [shared shape](./FRONTEND-CHANGELOG-product-categories.md))
- [Products](./vendor/products.md) · [Categories](./vendor/categories.md) · [Simple products](./vendor/simple-products.md) · [Product update](./vendor/product-update.md) · [Upload flow](./vendor/product-upload-flow.md) · [Variants](./vendor/variants.md) · [Options & variants](./vendor/option-variant-management.md) · [Digital products](./vendor/digital-products.md) · [Rich descriptions](./vendor/product-description-rich.md) · [Share to a chat app](./vendor/product-share.md)
- [Inventory](./vendor/inventory.md) · [Orders](./vendor/orders.md) · [Shipping](./vendor/shipping.md) · [Delivery agencies](./vendor/delivery-agencies.md) · [Agency connections](./vendor/agency-connections.md)
- [Bookings](./vendor/bookings.md) · [Booking guide](./booking-implementation-guide.md) · [Calendar](./vendor/calendar.md) · [Availability rules](./vendor/availability-rules.md)
- [Billing](./vendor/billing.md) · [Billing overview](./vendor/billing-overview.md) · [Earnings](./vendor/earnings.md) · [Transactions](./vendor/transactions.md) · [Stripe payments](./vendor/stripe-payments.md) · [Payment methods](./vendor/payment-methods.md) (pay *with*) · [**Payout methods**](./vendor/payout-methods.md) (get paid *to* — mobile money only right now; 🚧 bank + card switched off)
- [Analytics](./vendor/analytics.md) · [Customer management](./vendor/customer-management.md) · [Storage](./vendor/storage.md) · [File management](./vendor/file-management.md) · [Storage statements](./vendor/storage-invoices.md) — what each agency says you owe it for warehousing
- [**Reviews**](./reviews.md) — `/api/vendor/reviews`. **Deliveries only**: rate how your consignment was collected and carried. A product review is the buyer's
- [Notifications](./vendor/notifications.md) · [Notification channels](./vendor/notification-channels.md) · [Tickets](./vendor/tickets.md) — the shared payload reference for every role's ticket surface; the `TicketType` list is [ticket_types.txt](./ticket_types.txt), and the picker gaps still open are in [tickets-reference-frontend-requirements.md](./vendor/tickets-reference-frontend-requirements.md)

### Agency
- **▶ [What changes on 2026-10-02: COD limit, `force` on assign, delivery-fee proposals, salaried agents](./agency/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md)** (not deployed yet) — ⛔ pickup refused while a fee change is pending; two notifications replace older ones; new deep link `cod/limit`
- **▶ [What changes on 2026-09-30: pay with a provider, not a gateway](./agency/FRONTEND-CHANGELOG-payment-providers.md)** (🟡 draft) — billing sends `provider` from `GET /api/payments/options`; the gateway selector goes
- **▶ [NovaSend: Moon SARL, no Orange code (2026-11-04)](./agency/FRONTEND-CHANGELOG-novasend-moon-sarl.md)** (✅ built) — as the vendor page, under `/api/agency`
- **▶ [Orange Money payment code (2026-10-05)](./agency/FRONTEND-CHANGELOG-payment-code.md)** (⚠ superseded, do not build) — as the vendor page, under `/api/agency`
- **▶ [What changed on 2026-09-27: remittances need a photo, and agents' deposits carry one](./agency/FRONTEND-CHANGELOG-cod-cash-proof.md)** — 🔴 `POST /cod/remittances` is now `multipart/form-data`; show the agent's photo before Confirm
- **▶ [What changed on 2026-09-27: unverified agents can work (not carry COD), and payouts are uncapped](./FRONTEND-CHANGELOG-verification-no-longer-gates-work.md)** — unverified agents appear in browse; `AGENT_KYC_NOT_VERIFIED` now comes from COD assignment, not contracts
- [What changed on 2026-09-21: agents' COD pools are automatic](./agency/FRONTEND-CHANGELOG-cod-pool.md). Branch the COD refusal copy on the new `details.poolBinds`
- [Profile](./agency/profile.md) · [Profile schema](./agency/profile-schema.md) · [Onboarding](./agency/onboarding.md) · [**Identity verification**](./agency/identity-verification.md) — the ID scans, the selfie and the depot sketches an administrator reviews. ⚠ The ID number here is the **person's**, not the company registration; nothing is required and nothing is graded
- [Agent roster & contracts](./agency/agent-roster.md) — **canonical for the agent↔agency contract**, including [terms negotiation](./agency/agent-roster.md#terms-negotiation) · [Shipments](./agency/shipments.md)
- [Live tracking](./agency/live-tracking.md) — the map: watchable agents, their active shipments, and each shipment's pickup → drop-off pins (movement itself comes from geo-tracker's socket)
- [Billing (plans & credit)](./agency/billing.md) · [COD cash management](./agency/cod-cash-management.md) · [Earnings](./agency/earnings.md) · [Payment methods](./agency/payment-methods.md) (pay *with*) · [**Payout methods**](./agency/payout-methods.md) (get paid *to* — mobile money only right now; 🚧 bank + card switched off)
- [Vendor connections](./agency/vendor-connections.md) · [Vendors](./agency/vendors.md) · [Products](./agency/products.md)
- [**Inventory**](./agency/inventory.md) — what you warehouse, per depot, and since Step 14 **what is physically on the shelf**: receipts, counts, transfers and a movement ledger · [Stock requests](./agency/stock-requests.md) (changing the vendor's agreed quantity) · [**Storage statements**](./agency/storage-invoices.md) — the monthly record of rent owed. A RECORD: the platform moves none of this money · [Magazin](./agency/magazin.md) (the depots themselves)
- [File management](./agency/file-management.md) · [Storage](./agency/storage.md)
- [**Reviews**](./reviews.md) — `/api/agency/reviews`. **Deliveries only**, and your review moves *the agent's* rating, never your own: your directory score comes from your customers
- [Notifications](./agency/notifications.md) · [Tickets](./agency/tickets.md)

### Agent
- **▶ [What changes on 2026-10-02: pool 500 000 for all, forced offers, fee proposals, salaried contracts](./agent/FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md)** (not deployed yet) — ⛔ `pool.source: "default"`, `earning.basis: "contract_salary"`; new deep links `shipments/{id}` and `cod`
- **▶ [What changes on 2026-09-30: pay with a provider, not a gateway](./agent/FRONTEND-CHANGELOG-payment-providers.md)** (🟡 draft) — billing sends `provider` from `GET /api/payments/options`; the `gateway` enum parse must accept new values
- **▶ [NovaSend: Moon SARL, no Orange code (2026-11-04)](./agent/FRONTEND-CHANGELOG-novasend-moon-sarl.md)** (✅ built) — add optional `payeeName`; show it and `ussdCode` on the waiting screen; replaces the entry below
- **▶ [Orange Money payment code (2026-10-05)](./agent/FRONTEND-CHANGELOG-payment-code.md)** (⚠ superseded, do not build) — `flow` gains `CODE_FIRST` (give the enum a fallback); billing sends `channel.paymentCode`; three new 422s
- **▶ [What changed on 2026-09-27: declaring a cash hand-over needs a photo](./agent/FRONTEND-CHANGELOG-cod-cash-proof.md)** — 🔴 `POST /cod/deposits` is now `multipart/form-data`; the reference is optional for both recipients
- **▶ [What changed on 2026-09-27: verification is needed for COD only, and payouts are uncapped](./FRONTEND-CHANGELOG-verification-no-longer-gates-work.md)** — an unverified agent contracts and takes prepaid deliveries; drop "get verified to receive deliveries"
- **▶ [What changed on 2026-09-21: the COD pool comes from the plan](./agent/FRONTEND-CHANGELOG-cod-pool.md)**: automatic from your plan once verified; a new "carry less" control; plan cards show `max_cod_pool`; the emergency contact is now visible to platform staff
- **▶ [Shipment discovery — frontend integration guide](./agent-shipment-discovery-integration.md)** — search, earnings, addresses and the pickup→drop-off route. **Start here if you are integrating the agent app**; it carries the two breaking changes and the migration checklist.
- [Profile, preferences & dispatch settings](./agent/profile.md) · [Vehicle colour & photo](./agent/vehicle-profile.md) · [Onboarding](./agent/onboarding.md) · [Availability & device](./agent/availability-and-device.md) · [Agency membership](./agent/agency-membership.md) — applying, and [negotiating your terms](./agent/agency-membership.md#terms-negotiation)
- [Shipments](./agent/shipments.md) · [Offers](./agent/offers.md) · [Delivery proof](./agent/delivery-proof.md) · [COD cash](./agent/cod-cash.md) · [Earnings](./agent/earnings.md) · [Billing (plans & credit)](./agent/billing.md) · [Payment methods](./agent/payment-methods.md) (pay *with*) · [**Payout methods**](./agent/payout-methods.md) (get paid *to* — mobile money only right now; 🚧 bank + card switched off)
- [**Identity verification**](./agent/identity-verification.md) — the ID scans, the selfie, the vehicle-with-rider photo and the home sketch. ⚠ **This is the verdict that lets an agent work at all** — dispatch eligibility passes only on `verified`
- [File management](./agent/file-management.md) · [Storage](./agent/storage.md)
- [Notifications](./agent/notifications.md) · [Push notifications (Flutter)](./agent/push-notifications.md) — includes offer quick actions, whose rationale record is [offer-quick-actions.md](./agent/offer-quick-actions.md) · [Tickets](./agent/tickets.md)

### Admin — ⚠️ **not a frontend surface any more**

**There is no public `/api/admin/*` in this service.** Every mount was deleted at the Phase 5
cutover, together with the second authorization model it carried — `requireRole(['admin'])` on a
platform `users` row that holds no tier, no permission set and no audit identity. **If you are
building an admin dashboard, you want the wi-admin backend** (`/api/v1/*`, documented in
`admin/api-doc/api/`), which resolves the administrator's permissions, writes the audit row, and
calls the surface below on their behalf.

The pages here document `/api/internal/admin/*` — **120 routes in sixteen groups**, behind
`requireAdminCaller` (re-counted 2026-09-08 against the live route table and the sixteen
`router.use` mounts in `src/api/routes/internal-admin.routes.ts`; this line read *111 routes in
fifteen groups*, which was the count before `reviews` and `messaging` were added). They are kept because one factory always served both mounts, so they remain
exact for request and response shapes; each was **rewritten to the internal prefix**, not deleted.

- [**The internal admin API**](./admin/internal-service-api.md) — start here: the door, its
  headers, the route inventory, and the delegate-a-verdict/read-a-record rule that decides what
  is on it
- [Orders (disputes, cancel, dispatch, refund)](./admin/orders.md) · [Agents](./admin/agents.md) · [Delivery agencies](./admin/delivery-agencies.md)
- [COD oversight](./admin/cod.md) · [Platform earnings](./admin/earnings.md) · [Payout requests](./admin/payout-requests.md) · [Billing](./admin/billing.md)
- [**The refund queue**](./admin/refunds.md) — net-new (2026-10-05), no public twin: create · approve · reject · retry · settle externally · resolve a stuck transfer · the eligibility preview · proof pictures in the private `refund-proofs/` tree
- [**Service bookings**](./admin/bookings.md) — net-new (2026-10-27), no public twin: cancel for a party (the fault decides the fees) · complete for the vendor · record cash · re-check a stuck payment · withdraw a proposal · resend the reminder · cancel a whole class · the access verdict and the storefront slot list
- [Tickets](./admin/tickets.md) · [Vendors](./admin/vendors.md) · [Shipments](./admin/shipments.md) — the last two never had a public mount
- [**Review moderation**](./admin/reviews.md) — net-new, and the second group here with no public twin. The queue holds **prose only**: a bare star rating publishes on submission, because a number cannot be abusive and the verified-purchase gate has already run
- [**System operations**](./admin/system.md) — dependency health · integration status · queue depth · cache status · background jobs · operational metrics · the error journal. **Read-only, every route a GET**
- [**Developer tools**](./admin/dev-tools.md) — the dangerous half: run a worker · replay/prune the outbox · rebuild search vectors (the old `POST /admin/products/bulk-vectorise`) · **maintenance mode** · **cache flush**
- Not admin surfaces, filed here for historical reasons: [Billing overview](./admin/billing-overview.md) (a cross-role explainer) · [Payment methods](./admin/payment-methods.md) (`/api/me/payment-methods`, every role)

Two pages were **deleted** rather than repointed, because nothing replaced them here:
`profile.md` (`/api/admin/profile` — wi-admin has served `GET`/`PATCH /administrators/me` since
Phase 2) and `catalogue-vectorisation.md` (`POST /api/admin/products/bulk-vectorise` — the same
controller now runs at `/api/internal/admin/dev-tools/catalogue/vectorise`, documented in
[dev-tools.md](./admin/dev-tools.md)).

### Tracking (authorization; streaming is in geo-tracker)
- [Live tracking](./tracking/live-tracking.md) · [Agent tracking policy](./tracking/agent-tracking-policy.md)

---

## Conventions

- **IDs** are MongoDB ObjectIds (24-hex strings).
- **Timestamps** are ISO-8601 UTC strings (`2026-07-17T10:20:30.000Z`).
- **Phone numbers** are **E.164, everywhere** — see [Contact formats](#contact-formats-phone--email).
- **Email addresses** are validated and lowercased — see [Contact formats](#contact-formats-phone--email).
- **Clearing optional fields** (added 2026-07-22): optional string fields in PATCH/POST bodies are
  *clearable* unless a doc says otherwise. Three states: **omit** the key → stored value unchanged;
  send **`null` or `""`** (whitespace-only counts as `""`) → field **cleared**, stored and returned
  as `null`; send a value → it must satisfy the field's constraint (URL, email, length…), and invalid
  non-empty values are rejected with `VALIDATION_ERROR`. Required fields (e.g. store `name`) and
  verified identity fields (vendor `email`/`phone`) are **not** clearable. Numeric/boolean/date
  fields accept `null` where documented but never `""`.
- **Money** is stored in the smallest unit is **not** assumed — amounts are numbers in the account
  currency (default `XAF`); check each endpoint. COD amounts are whole-currency numbers.
- **Soft delete**: most resources are soft-deleted; list endpoints never return deleted records.
- **`Content-Type: application/json`** on every non-multipart POST/PATCH/PUT.

---

## Contact formats (phone & email)

**One rule, every endpoint.** Wherever the API accepts a phone number or an email address — auth,
profiles, store/magazin support contacts, payout destinations, payment channels, agent emergency
contacts, vendor support channels — the same validation applies. There is no endpoint with a looser
rule, and no field where "it's optional" means "it's unchecked".

### Phone numbers — E.164 only

```
+237670000000        ✅
+237 670 00 00 00    ✅  formatting is stripped for you; stored as +237670000000
+1 (212) 555-1234    ✅
+15550101101         ❌  no such number can exist in the US/Canada plan
670000000            ❌  no country code — VALIDATION_ERROR
00237670000000       ❌  00-prefixed dialling is not E.164 — send the +
+0237670000          ❌  a country code cannot start with 0
+237                 ❌  incomplete
```

- A leading **`+` and country calling code are required**. The server will not guess a country: the
  platform serves several, so a national number has no single correct expansion.
- 7–15 digits total (the E.164 ceiling is 15).
- **Spaces, dashes, dots and parentheses are accepted and stripped.** What is stored and echoed back
  is the canonical form, so send the number however your input mask produces it.
- **`+1` numbers are also checked against the US/Canada numbering plan** (2026-12-25): ten digits,
  neither the area code nor the exchange starting with 0 or 1, and not the fictional `555-0100` to
  `555-0199`. Refused when a number is **saved**; sign-in does not apply it.
- Beyond that this validates *format*, not reachability — a well-formed number may still be unassigned.

### Email addresses

```
name@gmail.com            ✅
  Name@Gmail.COM          ✅  trimmed and lowercased; stored as name@gmail.com
name@example.com          ❌  reserved for testing (2026-12-25): example.com/.net/.org, and any
                              domain ending in .test, .example, .invalid or .localhost.
                              Refused when an address is saved; sign-in does not apply it
o'brien+tag@my-shop.io    ✅
name@example              ❌  no TLD
root@localhost            ❌  bare host
"john doe"@example.com     ❌  legal in the RFC, undeliverable in practice
na..me@example.com        ❌
```

- RFC 5322 dot-atom local part, a real dotted domain with an alphabetic TLD, and the RFC 5321 length
  limits (64 for the local part, 254 for the whole address).
- **Addresses are trimmed and lowercased** before storage and comparison, so `Ada@Example.com` and
  `ada@example.com` are the same account. Log in with either.

### Optional stays optional

Optionality did not change anywhere. A field that was optional is still optional, and a *clearable*
field can still be cleared with `null`/`""` (see **Clearing optional fields** above). The rule is
only ever applied to a value that is actually supplied.

### Errors

Failures use the standard envelope with `error.code = "VALIDATION_ERROR"` (HTTP 400) and name the
offending field in `error.details.fields[]`:

```json
{
  "success": false,
  "requestId": "req_abc123",
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "category": "validation",
    "statusCode": 400,
    "details": {
      "fields": [
        {
          "path": "phone",
          "message": "Phone number must be in international E.164 format, including the country code (e.g. +237670000000)",
          "code": "custom"
        }
      ]
    }
  }
}
```

> **⚠️ Breaking change:** endpoints that previously accepted a national number (they only checked
> length — `min(6)`/`min(8)`) now require the country code. `POST /api/auth/login` validates its
> `identifier` the same way, so **an account whose stored `login_phone` predates this rule must have
> that number migrated to E.164 before its owner can log in by phone.** Logging in by email is
> unaffected.

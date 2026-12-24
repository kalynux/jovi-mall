# Frontend changelog: team accounts (2026-12-01)

**Who:** vendor dashboard, agency dashboard, landing / storefront, agent app (one optional field),
wi-admin dashboard. Organised **per app** below. Every endpoint named here exists in the code on
branch `team-accounts`; the detailed contracts are the linked pages — this file says what to build
and where to read, it does not repeat them.

**Plan and decisions:** `../../PRODUCTION-READINESS/TEAM-ACCOUNTS-PLAN.md` (§ 2.3 holds the owner
decisions O-1…O-26 quoted below).

## What changed, in one paragraph

A vendor or agency **owner** can invite **staff** ("team members") into the business. Each member
keeps their own login, holds 1–5 **roles** (presets or the business's own custom roles) that grant
**permissions**, may be limited to some **locations** (business addresses, agency depots, and for
vendors an "Online & services" location), and receives the **notifications** their roles cover.
The owner sees an **activity log**. Because one person can now work in several places, sign-in
became **sign in, then choose a workspace**. Owners who only ever had one workspace see no
difference: their sign-in, their screens and their notifications are unchanged.

## Contract pages

| Subject | Page |
|---|---|
| Sign-in, workspaces, handoff, staff sessions, invitee endpoints, staff's own seats | [`auth/workspaces.md`](./auth/workspaces.md) (and the login table in [`auth/README.md`](./auth/README.md)) |
| The owner's team screen (vendor) — members, seats, roles, invitations, locations, activity | [`vendor/team.md`](./vendor/team.md) |
| The agency differences | [`agency/team.md`](./agency/team.md) |
| Order location parts | [`vendor/orders.md` § Team members limited to locations](./vendor/orders.md) |
| Products for location-limited staff | [`vendor/products.md` § Team members limited to locations](./vendor/products.md) |
| Product reviews list (O-7) | [`vendor/product-reviews.md`](./vendor/product-reviews.md) |
| Analytics `meta.view` | [`vendor/analytics.md`](./vendor/analytics.md) · [`agency/analytics.md`](./agency/analytics.md) |
| Staff inboxes, preference keys, push `app` | [`vendor/notifications.md`](./vendor/notifications.md) · [`agency/notifications.md`](./agency/notifications.md) |
| Staff and tickets | [`vendor/tickets.md`](./vendor/tickets.md) · [`agency/tickets.md`](./agency/tickets.md) |
| Agency region and depot filters | [`agency/shipments.md`](./agency/shipments.md) (filters + `GET /api/agency/regions`) |
| Closure blockers | [`me/role-closure.md`](./me/role-closure.md) · [`me/account-closure.md`](./me/account-closure.md) |
| Live map cut-off (`viewer.revoked`) | [`tracking/live-tracking.md`](./tracking/live-tracking.md) |
| Local test accounts | [`team-accounts-seed.md`](./team-accounts-seed.md) (`npm run seed:team`) |
| The file library for staff (O-25) | [`vendor/storage.md`](./vendor/storage.md#team-members-owner-decision-o-25) · [`agency/storage.md`](./agency/storage.md#team-members-owner-decision-o-25) |

## Added 2026-12-24 — the three items kept for later (TEAM-ACCOUNTS-PLAN § 2.4)

| Change | What the server does | Who builds what |
|---|---|---|
| **D-1 "Cannot fulfil" on a paid order** | Payment confirms every part with `decidedByUserId: null`. Such a part can now still be marked "cannot fulfil" while the order is `processing`; the order stays `processing` and no money moves; the owner and managers get the usual `order.part_cannot_fulfil` alert. A part a **person** confirmed, and every part once anything has shipped, still answers `409 ORDER_PART_ALREADY_DECIDED`. [vendor/orders.md](./vendor/orders.md) | Vendor app: show "Cannot fulfil" when `status === 'pending'`, **or** `status === 'confirmed' && decidedByUserId === null && fulfillmentStatus === 'processing'`. On the alert, offer the owner Refund (that part) / Change agency / Cancel as today |
| **D-3 The wrong-app answer names the app** | `403 AUTH_WORKSPACE_UNAVAILABLE` with `hint: "other_app"` or `"customer_only"` now also carries `details.apps: [{ app, url }]` — the apps where the person has a workspace, each with its plain sign-in address (`url: null` when not configured). Never the app that asked. [auth/workspaces.md](./auth/workspaces.md) | Vendor and agency apps: one button per entry ("Open the agency app", "Shop on the website"), plain text when `url` is null |
| **D-2 Out of credit: a top-up link** | `422 ASSISTANT_ALERT_NO_CREDIT` now carries `details.refillUrl` — the vendor's Vendor Tools page, where they top up — or `null` when Vendor Tools sent none. [n8n/vendor-tools/README.md](./n8n/vendor-tools/README.md) | Vendor app and Wi-Mall app: on this error, show "Top up" opening `refillUrl` when it is set |

## Added 2026-12-23 — answers to the agency dashboard's questions

Three owner decisions, one change each. All three apply to the **vendor** dashboard too.

| Change | What the server does | Who builds what |
|---|---|---|
| **Every member can read the business page** | `GET /api/agency/magazin` and `GET /api/vendor/store` now answer **every** staff member, whatever their roles — name, logo, contacts and (agency) depots. **Editing is unchanged**: `PATCH` still needs `magazin.edit` / `store.edit`, else `403 AUTH_TEAM_PERMISSION_FORBIDDEN`. [agency/magazin.md](./agency/magazin.md) · [vendor/store.md](./vendor/store.md) | Agency app: read the agency's name, logo and depots from `GET /api/agency/magazin`, and stop using the session's deprecated depot list. Vendor app: the same for the shop's name and logo from `GET /api/vendor/store` |
| **The owner is told an invitation was answered** | Two new owner-only notifications in both stacks: `team.invitation_accepted` ("Ama accepted your invitation and joined your team") and `team.invitation_declined` ("The invitation you sent to ama@example.com was declined"). `aggregateType: "team"`, `aggregateId` = the `team_members` row id, `action.path: "team"`. Never copied to staff; no preference mutes them. In-app, push, email, Telegram; WhatsApp only inside the 24-hour window. [agency/notifications.md](./agency/notifications.md) · [vendor/notifications.md](./vendor/notifications.md) | Both apps: add the **new deep-link label `team`** → your Team screen ([notifications/deep-links.md](./notifications/deep-links.md)). The inbox renders them like any other notification |
| **A shopper account gets its own sign-in answer** | In the vendor / agency app, a person whose **only** account is a customer one now gets `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "customer_only"`. That covers a former staff member made a shopper (O-24) and an ordinary shopper. `other_app` now means only: "your workspaces are in another app" (the other business app, or the agent app). [auth/workspaces.md](./auth/workspaces.md) | Both apps: `customer_only` → "This is a shopper account — shop on the website" + a link to the storefront. Keep `other_app` → "Your workspaces are in the other app". Don't say "now": an ordinary shopper gets the same answer |

## Added 2026-12-22 — owner decisions O-24 · O-25 · O-26

Three behaviours the apps must handle; each is also written into the app sections below.

| Decision | What the server does | Who builds what |
|---|---|---|
| **O-24** former staff become shoppers | A person who joined only as staff (no role of their own) and has **no seat left** is given the customer role at sign-in. `app: "website"` (or no `app`) signs them in as a **customer**; the vendor / agency apps get `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "customer_only"` (was `"other_app"` until 2026-12-23 — see below). `409 ROLE_CLOSED` if they had closed a customer profile before. [workspaces.md](./auth/workspaces.md#former-staff-become-shoppers-o-24) | Storefront: nothing new (it is an ordinary customer sign-in). Vendor / agency apps: the `customer_only` message, pointing at the website |
| **O-25** the file library | Staff may still **upload** anywhere their work needs it; **listing, viewing, renaming and deleting** library files needs an editor key — vendor `catalog.manage` \| `store.edit` \| `listings.manage`, agency `magazin.edit`. Else `403 AUTH_TEAM_PERMISSION_FORBIDDEN`, `details.required` = those keys joined by `\|` | Vendor / agency apps: hide the media library for members without those keys (`GET /api/me/team-context` → `permissions`) |
| **Vendor Tools alerts** (merged from production) | The Wi-Vendor assistant alerts (`/api/vendor/assistant/alerts*`) are **owner-only**: a staff session gets `403 AUTH_TEAM_PERMISSION_FORBIDDEN`, `details.required: "owner"`; the push reaches the owner's devices only. [n8n/vendor-tools/README.md § 3](./n8n/vendor-tools/README.md) | Vendor app: hide the alerts screen and badge for staff |
| **Refresh and a suspended vendor** | `POST …/browser/refresh` and `…/mobile/refresh` now answer `403 AUTH_VENDOR_SUSPENDED` when the platform suspended the vendor (owner and staff), instead of minting a pair every request then refuses | Vendor app: on that code from a refresh, show the suspension screen — never retry the refresh |
| **O-26** a suspended owner | While an administrator has the **owner's** personal account suspended, every staff session of that business is refused: `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "business_unavailable"`, message "This business is unavailable right now". The workspace list shows the seat `available: false`, `reason: "business_unavailable"`. Agency staff are cut off the live map at once. Reinstating the owner restores everyone | Vendor / agency apps: show "This business is unavailable" on that hint and in the picker; do not sign the person out of their other workspaces |

---

## Vendor dashboard (web + Capacitor)

### 1. Sign-in (O-4)

- Send **`{ identifier, password, app: "vendor" }`**. Stop sending `role`; it still works
  (legacy), but `app` is what makes the server list only vendor workspaces and hand off the rest.
  Same field on `POST …/switch-workspace` and `GET /api/me/workspaces?app=vendor`.
- Handle the three answers of `POST /api/auth{,/browser,/mobile}/login`:
  - signed in (no `step` field) — exactly as today;
  - **`{ step: "choose_workspace", ticket, ticketExpiresIn, workspaces }`** — no cookie, no
    tokens. Show a picker, then `POST …/workspace { ticket, workspaceId }` (5 minutes, single use;
    the ticket is spent by the attempt, so on any refusal go back to sign-in);
  - **`{ step: "handoff", handoff: { app, url } }`** — the chosen workspace lives in another app.
    Open `url`; `url` is `null` when the server has no address for that app ("open the other app").
- ⚠ **Login no longer answers `400 AUTH_ROLE_REQUIRED`.** A person with several workspaces gets
  `choose_workspace` instead. Remove any client branch that relied on it (`auth-me` without a role
  still answers it).
- `403 AUTH_WORKSPACE_UNAVAILABLE` carries `details.hint`: `other_app` ("your workspaces are in the
  other app"; since 2026-12-24 `details.apps` names each app with its sign-in address), `customer_only` ("this is a shopper account" + a link to the website — a
  **former** staff member with no seat left, O-24, or anyone whose only account is a customer one),
  `no_workspace`, `suspended`, `business_unavailable` ("this business is unavailable right now":
  the owner's account is suspended, O-26). Full table:
  [workspaces.md § Errors](./auth/workspaces.md#errors).
- Capacitor builds use the `/api/auth/mobile/*` twins (`workspace`, `switch-workspace`,
  `handoff/redeem`), which return `data.tokens` and set no cookie, like mobile login.

### 2. The `/auth/handoff?code=…` page (new route in this app)

Another app (agency dashboard, storefront) sends a person here with a 60-second, single-use code.
Read `code`, **replace the URL** so the code leaves history, `POST /api/auth{,/browser,/mobile}/handoff/redeem
{ code }`, and continue into the session. `401 AUTH_HANDOFF_CODE_INVALID` → sign-in page.

### 3. Header workspace switcher

`GET /api/me/workspaces?app=vendor` → `{ current, workspaces[] }` (each with `available` and,
when `false`, `reason: suspended | business_suspended | business_unavailable`). Switching:
`POST …/switch-workspace { workspaceId, app: "vendor" }` — a session for a vendor workspace, or a
`handoff` for anything else. One workspace per browser (Q-5): a same-app switch replaces the
cookies. The switch never resets the 90-day sign-in cap.

### 4. Navigation driven by `GET /api/me/team-context`

`{ workspaceId, isOwner, roleLabels, permissions[], scope, topics[] }`. Hide menu items and buttons
the session lacks (permission keys: `GET /api/vendor/team/permissions` for an owner, the catalog in
`vendor/team.md`). The server still refuses on every route:

| Answer | Do |
|---|---|
| `403 AUTH_TEAM_PERMISSION_FORBIDDEN` (`details.required` = the key, or `"owner"`) | "You don't have access" — do not sign out |
| `403 AUTH_TEAM_MEMBER_SUSPENDED` / `403 AUTH_TEAM_MEMBER_REMOVED` | back to the workspace picker; never retry |
| `401 AUTH_TEAM_SESSION_INVALID` | sign in again |
| `workspaceId` differs from the one this tab started with (another tab switched) | reload into the picker |

A staff session's `role_entity` is the **business**, shown **without** `payout_details` and with
identity verification reduced to `{ status, legit_verified }` — do not assume those fields exist.
`PATCH /api/vendor/profile` from a staff session holding `store.edit` must **not** send
`payout_details`, `kyc_details` or `notificationPreferences` (owner-only fields; refused
`403 AUTH_TEAM_PERMISSION_FORBIDDEN`, `details.required: "owner"`).

### 5. The team screen (owner only) — [`vendor/team.md`](./vendor/team.md)

Base `/api/vendor/team`; every route answers a staff session `403 … details.required: "owner"`.

- **Members** (`GET /members`, status filter) and **seats** (`GET /seats` →
  `{ used, members, pendingInvites, limit }`; pending invitations count, `limit: 0` = the plan
  allows no staff → upgrade prompt). `409 TEAM_SEAT_LIMIT_REACHED` (`details: { limit, used }`).
- **Invite** (`POST /invitations`): channel **email** or **WhatsApp**, address, roles (several
  allowed — presets and custom), locations, extra notification topics.
  - WhatsApp is switched off until Meta approves the template: `422 TEAM_WHATSAPP_INVITE_UNAVAILABLE`,
    nothing created — offer email.
  - Answer `delivery: "sent" | "failed"`; on `failed` offer **Resend** (`POST /invitations/:id/resend`,
    max 5). **Revoke** = `DELETE /invitations/:id`. Expired rows show `invitationLive: false`.
  - ⭐ **Accountant hint (O-1):** the Accountant preset holds no money. When it is chosen, suggest
    adding `money.read` by name (and say what it shows).
- **Roles**: `GET /roles` (presets read-only + custom), custom role editor `POST` / `PATCH` /
  `DELETE /roles/:id` (`409 TEAM_ROLE_IN_USE`, `TEAM_ROLE_NAME_TAKEN`; `422 TEAM_PERMISSION_OWNER_ONLY`).
  Build the permission picker from `GET /permissions` (labels, `financial`, `coveredTopics`).
- **Locations**: `GET /locations` — business addresses, agency depots holding the shop's stock, and
  **"Online & services"** (`kind: "unlocated"`, sent as `includeUnlocated: true`). "All locations" =
  `all: true`.
- **Edit** a member: `PATCH /members/:id { roles?, scope?, extraTopics? }`.
- **Suspend / reinstate / remove**: `POST /members/:id/suspend`, `POST /members/:id/reinstate`,
  `DELETE /members/:id`. Offer Reinstate only when `suspension.reason === "owner"` — a `plan_quota`
  or `admin` suspension answers `409 TEAM_MEMBER_STATUS_CONFLICT` (`details.suspendedReason`).
  Show `channels.whatsapp` / `channels.telegram` as a "not connected" hint on the member row.
- **Activity view**: `GET /activity` with `memberId`, `permission` (or `owner_only`), `from`, `to`
  (≤ 90 days), `page`, `limit` (`page × limit` ≤ 5000). Rows are `kind: "activity"` (a write) or
  `kind: "team_event"`. Unknown query parameters are a `400` — do not send extras.
- Closing addresses: deleting a business address that is in someone's scope answers
  `409 TEAM_LOCATION_IN_USE` (`details.members` = names) — show who to change first.

### 6. The `/team-invitation?token=…` page (new route in this app) — O-11

The link in the invitation email / WhatsApp message. Treat the token like a password-reset link
(never log it, replace the URL after reading it).

1. `GET /api/team-invitations/:token` (no session; `?lang=`) → business name + logo, role labels,
   inviter, masked address, `expiresAt`, **`accountExists`**.
2. `accountExists: true` → "sign in with that address", then
   `POST /api/team-invitations/:token/accept` (needs a session). `403 TEAM_INVITE_ADDRESS_MISMATCH`
   (`details.hint: sign_in_with_invited_email | sign_in_with_invited_phone`) → sign out, sign in
   with the invited address. Then switch into the returned `workspaceId`.
3. `accountExists: false` → "create your password":
   `POST /api/team-invitations/:token/register { password, displayName, terms_accepted: true }`.
   ⭐ **`terms_accepted: true` is required** (O-11) — show the same "I accept the Terms of Service
   and Privacy Policy" checkbox as sign-up; missing → `400 VALIDATION_ERROR`. Answers
   `201 { ticket, ticketExpiresIn, workspaceId }` — redeem with `POST …/workspace`.
4. **Decline**: `POST /api/team-invitations/:token/decline`.
5. Any unknown / expired / revoked / used token → `404 TEAM_INVITE_NOT_FOUND`: "this invitation is
   no longer valid".

### 7. Orders — location parts — [`vendor/orders.md`](./vendor/orders.md)

- Vendor order list rows and detail carry **`locationParts[]`** (`status: pending | confirmed |
  cannot_fulfil`, `inScope`, `location.label`). Orders placed before the change come back with one
  `implicit: true` part that cannot be answered on its own.
- A location-limited member confirms **their own part**:
  `POST /api/vendor/orders/:id/parts/:partId/confirm`, or marks it
  `POST …/parts/:partId/cannot-fulfil { reason }` (1–500 chars). The last confirmed part moves the
  order to processing (`advanced: true`). `409 ORDER_PART_ALREADY_DECIDED` → refresh.
- **Whole-order confirm, cancel and refund need every location** (refund needs `orders.refund`, a
  financial key granted by name — O-5): a member covering only some parts gets
  `403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS`. Disable those buttons when any part has `inScope: false`.
  Dispatch and change of agency need only one part (O-10).
- A paid-online order still moves to processing at payment, and its parts are confirmed
  automatically (O-8), with `decidedByUserId: null`. **Since 2026-12-24 "cannot fulfil" stays
  available on such a part while the order is `processing`** (TEAM-ACCOUNTS-PLAN § 2.4 D-1): show it
  when `status === 'pending'`, or `status === 'confirmed' && decidedByUserId === null &&
  fulfillmentStatus === 'processing'`. A part a person confirmed, and every part once anything has
  shipped, answers `409 ORDER_PART_ALREADY_DECIDED`. Marking a part moves no money — the owner or a
  manager then refunds that part, changes the agency or cancels.
- An order with no part at the member's locations is `404 ORDER_NOT_FOUND` (never 403).

### 8. Products, stock, customers, reviews for location-limited staff

- Product list / detail / edit follow the member's locations; elsewhere is `404`. Moving a product
  outside the scope is `422 TEAM_LOCATION_UNKNOWN`. A limited member's new physical draft starts at
  their first location (O-9). See [`vendor/products.md`](./vendor/products.md).
- **Product reviews (O-7, new screen):** `GET /api/vendor/product-reviews` (`reviews.reply`;
  `page`, `limit`, `productId`, `rating`) — published reviews **of the shop's products**, no author
  identity, **read-only** (no reply — O-15). Not to be confused with `/api/vendor/reviews` (the
  ratings the shop gives deliveries).
- The customer list is limited to customers of in-scope orders for a limited member.

### 9. Analytics — `meta.view` — [`vendor/analytics.md`](./vendor/analytics.md)

Read **`meta.view`** and render accordingly: `full` (owner, or all locations + `money.read`),
`sales` (all locations without `money.read` — net-money fields and `meta.netFormula` are absent),
`location_sales` (any limited member — `sales: { grossSales, refundedAmount, netSales, … }` and
`bookings: { … }`, never money; `netSales` can be negative). Never assume a net-money field exists.

### 10. Notifications — [`vendor/notifications.md`](./vendor/notifications.md)

- **Push registration sends `app: "vendor"`** (`POST /api/vendor/devices`, O-2). Without it the
  token keeps the old "every push for this person" behaviour.
- **Two new owner preference keys** on `GET` / `PATCH /api/vendor/notification-preferences`:
  `preferences.orderPartCannotFulfil` (default on) and `preferences.listingUpdates` (default on,
  providers — O-19). The owner's switches mute only the owner (O-18).
- A staff session's inbox (`GET /api/vendor/notifications`, mark-read, read-all) shows **only that
  member's own copies** — same URLs, no change in the call.
- New situation `order.part_cannot_fulfil` (`action.path` → `orders/{orderId}`).

### 11. Staff settings (a staff session's own screen)

- `GET /api/me/team-memberships` — the person's seats with `personal`.
- `PATCH /api/me/team-settings { notificationOptIn?, language?, timezone? }` — only from a team
  workspace (else `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "team_workspace_required"`).
  `language` / `timezone` accept `null` (= the business's).
- Opt-in sends the **business's** secondary channel to the person's **own** WhatsApp / Telegram /
  email. Show a "WhatsApp not connected" hint from the person's own connections
  (`GET /api/me/connections`).
- **Leave**: `POST /api/me/team-memberships/:id/leave` — call it from another workspace.

### 12. Closure screen — the `team_members` blocker (O-21)

`GET /api/me/closure-request` → `blockers[]` may contain **`{ code: "team_members", count }`**
(active + suspended members + live invitations). Render it like every other blocker ("remove your
team first", link to the team screen); `canConfirm` stays `false`. The confirm refuses with
`422 ROLE_CLOSURE_BLOCKED`. While a closure request is pending, new invitations and resends answer
`409 ROLE_CLOSURE_ALREADY_PENDING`. See [`me/role-closure.md`](./me/role-closure.md). (Account
closure by an owner with staff answers `409 TEAM_MEMBERS_REMAIN` — [`me/account-closure.md`](./me/account-closure.md).)

---

## Agency dashboard (web + Capacitor)

Everything in the vendor section applies, with `app: "agency"`, base `/api/agency/team`, and these
differences ([`agency/team.md`](./agency/team.md)):

1. **Sign-in / switcher / handoff page / team-context**: as vendor §§ 1–4, sending `app: "agency"`.
   Agency `PATCH /api/agency/profile` owner-only fields are `payout_details`, `kyc_details` and
   `policies`.
2. **Team screen**: agency presets (`manager`, `dispatcher`, `warehouse`, `accountant`, `support`);
   `GET /locations` lists **depots only** — no "Online & services", and `includeUnlocated: true` is
   refused. Depot limits apply to **stock only**; deliveries are never location-limited (Q-3).
   Deleting a depot in someone's scope → `409 TEAM_LOCATION_IN_USE`. Accountant hint as vendor (O-1).
3. **`/team-invitation?token=…` page**: as vendor § 6 (the agency link points at the agency app).
4. **Live map**: a member without `tracking.view` gets `200 { all: false, agents: [] }` from
   `GET /api/tracking/visible-agents` — render an empty map, not an error. A suspended / removed
   member or one who loses `tracking.view` is cut off the live map at once (`viewer.revoked`;
   geo-tracker's `permission_revoked` frame carries `authorization_expired`).
5. **Region and depot filters** on `GET /api/agency/shipments`: `dropoffRegion`, `pickupRegion`
   (region **keys**) and `depot` (24-hex id). The key list is **`GET /api/agency/regions`**
   (`shipments.read`); list and detail carry `dropoffRegion`, `pickupRegions`, `pickupDepotIds`.
   Shipments created before the change carry none and match no region filter.
   See [`agency/shipments.md`](./agency/shipments.md).
6. **Analytics**: `meta.view` is `full` or **`activity`** (no `cod`, no `payouts`, `earnings` reduced
   to `deliveriesCredited`) for a session without `money.read`. See [`agency/analytics.md`](./agency/analytics.md).
7. **Push registration sends `app: "agency"`** (`POST /api/agency/devices`).
8. **Closure screen**: the same `team_members` blocker.

---

## Landing / storefront (website)

Only if it hosts sign-in, which it does:

1. Send **`app: "website"`** on login / switch / `GET /api/me/workspaces?app=website`. The website
   lists **all** of the person's workspaces, signs in itself only to the **customer** one, and
   answers `{ step: "handoff", handoff: { app, url } }` for a vendor / agency / agent workspace —
   open `url`.
2. Handle `choose_workspace` with a picker exactly as vendor § 1.
3. Add the **`/auth/handoff?code=…` page**: the vendor and agency dashboards hand a person off to
   the storefront (`STOREFRONT_URL`) when they choose their customer workspace. Same redeem call as
   vendor § 2.
4. Push registration: send `app: "customer"` on `POST /api/customer/devices` (O-2).
5. A **staff-only account** (created through an invitation, `roles: []`) has no customer workspace;
   with `app: "website"` it is handed off to its dashboard. **Once it has no seat left** (removed,
   left, business closed) it signs in here as an ordinary customer (O-24): the server gives it the
   customer role, so the usual customer screens — and account closure — apply.

## Agent app

**No required change.** Agent sign-in is unchanged and an agent workspace is never handed a code
(`handoff.url` is the agent app's plain URL). Recommended: send `app: "agent"` when registering for
push (`POST /api/agent/devices`, O-2 — [`agent/push-notifications.md`](./agent/push-notifications.md)),
so vendor / agency alerts for the same person stop reaching the agent app.

---

## wi-admin dashboard

Contract pages live in the wi-admin repository (`admin/api-doc/api/`).

1. **Team panels** on vendor and agency detail (`GET /api/v1/vendors/:vendorId`,
   `GET /api/v1/agencies/:agencyId`): a `team` block — `seatsUsed`, `pendingInvites`, `seatLimit`
   (`null` = no active plan), `planCode`, `truncated`, `members[]` (status, roles, `scopeSummary`,
   `suspendedReason`, `suspension`, `invite`). `admin/api-doc/api/vendors.md` § The `team` block.
2. **The invited address (O-23)**: an invited row's `invite` is `{ channel, address, expiresAt }` —
   show the email / phone beside the channel and expiry ("my invite never arrived").
3. **User detail**: `GET /api/v1/users/:userId` gains `teamMemberships[]` — the businesses the
   person works in as staff. `admin/api-doc/api/users.md`.
4. **Staff verbs**: `POST /api/v1/team-members/:memberId/{suspend,reinstate,remove}` with
   `{ reason }` (3–500 chars), permission **`users.team.manage`** (tiers 1 + 2; Support does not
   hold it — hide the buttons). Offer **Reinstate** only when `suspendedReason === "admin"`; an owner
   or plan suspension answers `409 TEAM_MEMBER_STATUS_CONFLICT`. Reinstate over the plan limit →
   `409 TEAM_SEAT_LIMIT_REACHED`. `admin/api-doc/api/users.md` § Team members.
5. **Plan editor**: `maxTeamMembers` on create / update (integer ≥ 0, **0 = no staff, never
   `null`**), read back as `limits.maxTeamMembers`. Selling Agency Growth / Scale is switching the
   plan on — no code. `admin/api-doc/api/billing.md`.
6. **Role-closure request screen**: the request can now be refused `422 ROLE_CLOSURE_BLOCKED` with
   the **`team_members`** blocker (`count`) — render it like the other blockers.
7. **Suspending a business owner locks out their staff (O-26).** `POST /api/v1/users/:userId/suspend`
   on a person who owns a vendor or agency also refuses every staff session of that business until
   `restore`; agency staff lose the live map at once. The team panel still shows those members
   `active`. Warn in the suspend confirmation. `admin/api-doc/api/users.md` § `POST /users/:userId/suspend`.

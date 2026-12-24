# Workspaces — sign in, then choose where to work

**Team accounts, WP-5** (`PRODUCTION-READINESS/TEAM-ACCOUNTS-PLAN.md` § 3.6, § WP-5, decisions D-2 and Q-5).

A person can work in more than one place: their own shop, their own agency, a shop or an agency
as **staff** (a "team member"), their own customer account. Each of those is a **workspace**.
After proving their password, a person with several workspaces picks one; a person with one is
signed straight into it, exactly as before.

> The invitee endpoints (`/api/team-invitations/*`) and the staff member's own seats
> (`/api/me/team-memberships`, `/api/me/team-settings`) are at the end of this file
> ([Invitations](#invitations--the-invitees-side-wp-4)). The owner's team screen is
> `api-doc/vendor/team.md` / `api-doc/agency/team.md`.

---

## Contents

- [Per-app lists — what each dashboard sends](#per-app-lists--what-each-dashboard-sends)
- [Workspace ids](#workspace-ids)
- [The workspace object](#the-workspace-object)
- [`POST …/login` — the decision matrix](#post-login--the-decision-matrix)
- [`POST …/workspace` — redeem the ticket](#post-workspace--redeem-the-ticket)
- [`POST …/switch-workspace`](#post-switch-workspace)
- [`POST …/handoff/redeem`](#post-handoffredeem)
- [`GET /api/me/workspaces`](#get-apimeworkspaces)
- [`GET /api/me/team-context`](#get-apimeteam-context)
- [Staff sessions](#staff-sessions)
- [Errors](#errors)
- [Rate limits and maintenance](#rate-limits-and-maintenance)

---

## Per-app lists — what each dashboard sends

Owner decision **O-4**: *the vendor app shows only vendor workspaces, the agency app only agency
workspaces, the website shows all of them; choosing a workspace of another app sends the person to
that app.*

Every client says which app it is with an optional **`app`** field — in the body of `login` and
`switch-workspace`, and as `?app=` on `GET /api/me/workspaces`:

| Client | Send | Lists | Signs in itself to | Everything else |
|---|---|---|---|---|
| Vendor dashboard | `"app": "vendor"` | vendor workspaces only | vendor workspaces | — (not listed; by id → handoff) |
| Agency dashboard | `"app": "agency"` | agency workspaces only | agency workspaces | — (not listed; by id → handoff) |
| Website (landing / storefront) | `"app": "website"` | **all** workspaces | the **customer** workspace only | handed off to its app |
| Older clients | nothing | all workspaces | every workspace (WP-5 behaviour, unchanged) | — |

**Handoff instead of a session.** Whenever the chosen workspace belongs to another app than the
calling one — `login` with `workspaceId`, `POST …/workspace`, `POST …/switch-workspace` — the answer
is:

```json
{ "success": true, "data": { "step": "handoff", "handoff": { "app": "agency", "url": "https://agency…/auth/handoff?code=…" } } }
```

No cookie is set and no tokens are returned. Open `url` in that app; its `/auth/handoff` page posts
the code to `POST …/handoff/redeem`. The code lasts 60 seconds and carries the time of the original
sign-in, so the 90-day cap is not reset. An **agent** workspace gets the agent app's plain URL with
no code (the agent app keeps its own sign-in). `url` is `null` when the server has no address for
that app.

**Counting with `app`.** `login` counts only the workspaces the calling app lists: exactly one →
signed in; several → `choose_workspace` with the filtered list; none, while the person has
workspaces in another app → `403 AUTH_WORKSPACE_UNAVAILABLE` with `details.hint: "other_app"`
— or, **since 2026-12-23**, `details.hint: "customer_only"` when the only thing the person has is
their **customer** account (a shopper account). The ticket remembers the app it was issued to, so
`POST …/workspace` behaves as that app would.

**Both refusals say where to go** *(since 2026-12-24, TEAM-ACCOUNTS-PLAN § 2.4 D-3)*:
`details.apps` lists the apps where the person **does** have a workspace, each with its plain
sign-in address — business apps first, the website (`customer`) last, each once, never the app
that asked:

```json
{ "hint": "other_app", "apps": [{ "app": "vendor", "url": "https://vendor.wi-mall.com" }, { "app": "customer", "url": "https://wi-mall.com" }] }
{ "hint": "customer_only", "apps": [{ "app": "customer", "url": "https://wi-mall.com" }] }
```

`app` is `vendor` · `agency` · `agent` · `customer` (the website). `url` is that app's base address
(`VENDOR_APP_URL`, `AGENCY_APP_URL`, `AGENT_APP_URL`, `STOREFRONT_URL`), **`null`** when this server
has none configured — then name the app without a link. The link carries no code: the person signs
in again there. Show "your workspaces are in the {app} app" with a button per entry for `other_app`,
and "this is a shopper account — shop on the website" for `customer_only`.

`app` is never a permission: whatever a client claims to be, it can only ever reach the caller's own
workspaces.

## Workspace ids

| Id | Meaning |
|---|---|
| `own:customer` · `own:vendor` · `own:agency` · `own:agent` | the person's own profile of that role |
| `team:<memberId>` | a seat in a vendor or agency business (`memberId` is a 24-hex id) |

Treat ids as opaque strings. Never build a `team:` id yourself — use the ones the API returns.

## The workspace object

```json
{
  "id": "team:6650f0c2a1b2c3d4e5f60718",
  "kind": "team",
  "role": "agency",
  "app": "agency",
  "businessId": "6650e9aa…",
  "businessName": "Fast Delivery",
  "logo": { "id": "…", "url": "https://…", "access": "public", "mimeType": "image/png", "size": 1234 },
  "roleLabels": ["Dispatcher"],
  "available": true
}
```

| Field | Notes |
|---|---|
| `kind` | `own` or `team` |
| `role` | the role a session in this workspace carries (`req.auth.role`) |
| `app` | which app the workspace lives in: `customer` (storefront) · `vendor` · `agency` · `agent` |
| `businessId`, `businessName`, `logo` | vendor / agency workspaces only. The name and logo are the **Store** (vendor) or **Magazin** (agency); a provider vendor has no Store, so a staff seat shows the account's display name. `logo` is a `FileDetail` or `null` |
| `roleLabels` | team workspaces only — the labels of the roles the person holds there, in the member's language |
| `available` | `false` when the workspace is listed but cannot be entered now |
| `reason` | present only when `available: false`: `suspended` (the seat is suspended) · `business_suspended` (the platform suspended the vendor) · `business_unavailable` (an administrator suspended the business **owner's** account — the whole team is locked out until the owner is reinstated, O-26). A seat's own suspension wins when both apply |
| `current` | only on `GET /api/me/workspaces`: `true` on the session's own workspace |

**What is listed.** Own workspaces: every role in the account's roles whose profile exists and is
not closed. Team workspaces: every seat that is **active** or **suspended**, in a business that
still exists and is not closed. Invitations and removed seats are never listed.

---

## `POST …/login` — the decision matrix

Same three paths as always — `/api/auth/login`, `/api/auth/browser/login`, `/api/auth/mobile/login`
— with two new optional fields, `workspaceId` and `app` ([per-app lists](#per-app-lists--what-each-dashboard-sends)):

```json
{ "identifier": "+237690000104", "password": "…", "role": "vendor", "workspaceId": "team:…", "app": "vendor" }
```

Without `app` (older clients):

| Body | Answer |
|---|---|
| `workspaceId` | that workspace (it must be one of the person's; if `role` is also sent it must agree) |
| `role` the account **holds** | the own profile of that role — **exactly today's behaviour** |
| `role` not held, one seat of that role | that seat |
| `role` not held, several seats of that role | `choose_workspace`, listing only those seats |
| `role` neither held nor worked in | `403 AUTH_ROLE_NOT_FOUND` (today's answer) |
| neither, **one** workspace | that workspace — a single-workspace person signs in as today |
| neither, **several** workspaces | `choose_workspace` with all of them |
| neither, no workspace at all | `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "no_workspace"` — **except** for a person with no role of their own (see [Former staff become shoppers](#former-staff-become-shoppers-o-24)) |

With `app` the same table applies to the workspaces **that app lists**, and whatever is entered is
handed off when it belongs to another app:

| Body (with `app`) | Answer |
|---|---|
| `workspaceId`, of the calling app | that workspace |
| `workspaceId`, of another app | `{ step: "handoff", handoff }` — no cookie, no tokens |
| `role` held, its app = the calling app | own profile (as today) |
| `role` held, another app | `{ step: "handoff", handoff }` |
| `role` not held, seats of it in the calling app | one → it; several → `choose_workspace` (filtered) |
| `role` not held, seats of it only in another app | `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "other_app"`, `details.apps` = the apps of those seats |
| neither, **one** workspace the app lists | that workspace (`app=website`: signed in only if it is the customer one, else handoff) |
| neither, **several** the app lists | `choose_workspace` with those only (`app=website`: all of them) |
| neither, **none** the app lists, some elsewhere — a business or agent workspace among them | `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "other_app"`, `details.apps` = where they are |
| neither, **none** the app lists, and the **only** workspace is the customer one *(since 2026-12-23)* | `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "customer_only"`, `details.apps: [{ app: "customer", url }]` — a shopper account: point them at the website |
| no workspace at all | `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "no_workspace"` — **except** for a person with no role of their own (below) |

### Former staff become shoppers (O-24)

Someone who joined **only** as staff has no role of their own. When their last seat is gone and
they sign in asking for nothing else (no `workspaceId`, no `role` other than `customer`), the
platform gives them the **customer** role and a customer profile, then applies the tables above
to their new list:

| Calling app | Answer |
|---|---|
| `website`, or no `app` | signed in as a customer (`step: "signed_in"`, `role: "customer"`) |
| `vendor` / `agency` | `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "customer_only"` — point them at the website. ⚠ Until 2026-12-23 this was `other_app`, the same answer a person whose seats are in the OTHER business app gets |

They can shop, and close their account from the website like any customer. A seat that is merely
**suspended** is still listed, so its holder gets the `suspended` answer instead. If they had
closed a customer profile before, the answer is `409 ROLE_CLOSED`.

A suspended seat (or a platform-suspended vendor) is refused right away, never handed off to be
refused in the other app.

Every decision is taken **after** the password check: a wrong password is
`401 AUTH_INVALID_CREDENTIALS` whatever `workspaceId` says.

> ⚠ **Changed: login no longer answers `400 AUTH_ROLE_REQUIRED`.** A person with several roles who
> sent no `role` used to get that error; they now get `choose_workspace`. `auth-me` without a role
> is unchanged.

### Signed in — `200`

The body is **unchanged** from today in each namespace (cookies on `/auth` and `/auth/browser`,
`data.tokens` on `/auth/mobile`). There is no `step` field on this answer. A staff sign-in looks
the same: `role` is the business type, `role_entity` is the business (see
[Staff sessions](#staff-sessions)).

### Several workspaces — `200`, no cookie, no tokens

```json
{
  "success": true,
  "data": {
    "step": "choose_workspace",
    "ticket": "Qm9vbXRvd24tdGlja2V0LWV4YW1wbGUtNDMtY2hhcnM",
    "ticketExpiresIn": 300,
    "workspaces": [ { "id": "own:customer", … }, { "id": "team:…", … } ]
  }
}
```

Show a picker, then redeem the ticket. The ticket lasts **5 minutes** and works **once**.

## `POST …/workspace` — redeem the ticket

`/api/auth/workspace` · `/api/auth/browser/workspace` (JSON only) · `/api/auth/mobile/workspace`. Public — the ticket is the credential.

```json
{ "ticket": "…", "workspaceId": "team:6650f0c2a1b2c3d4e5f60718" }
```

`200` — the session for that workspace, delivered as that namespace's `login` delivers it, plus
`workspaceId`:

| Namespace | Delivery | `data` |
|---|---|---|
| `/auth` | both cookies | `{ user, role, role_entity, vendorKind, workspaceId }` |
| `/auth/browser` | both cookies | `{ user: { id, email, role }, vendorKind, workspaceId }` |
| `/auth/mobile` | **no cookie** | `{ user, role, role_entity, vendorKind, workspaceId, tokens }` |

If the login that issued the ticket named an `app` and the chosen workspace belongs to another app,
the answer is `{ step: "handoff", handoff }` instead (no cookie, no tokens) — see
[per-app lists](#per-app-lists--what-each-dashboard-sends).

The ticket is **spent by the attempt**, whatever the outcome. If the chosen workspace is refused
(for example a suspended seat), sign in again. The session keeps the sign-in's time (`auth_time`):
choosing a workspace does not restart the 90-day session cap.

## `POST …/switch-workspace`

`/api/auth/switch-workspace` · `/api/auth/browser/switch-workspace` · `/api/auth/mobile/switch-workspace`. **Requires a session.**

```json
{ "workspaceId": "team:…", "app": "vendor" }
```

With `app`, "same app" means the **calling** app (the website signs in only to the customer
workspace) and a handoff answers `{ step: "handoff", handoff: { app, url } }`. Without `app`, "same
app" is the current session's role and the handoff answer is `{ handoff: { app, url } }` (no
`step`), as below.

| Target | Answer |
|---|---|
| a workspace in the **same app** as the current session | `200` — a new session for it, delivered like `…/workspace` above |
| a workspace in **another app** (vendor ↔ agency ↔ storefront) | `200 { handoff: { app, url } }` with `url = <APP_URL>/auth/handoff?code=…` |
| an own **agent** workspace | `200 { handoff: { app: "agent", url: <AGENT_APP_URL> } }` — no code; the agent app keeps its own sign-in |
| not one of the person's workspaces | `403 AUTH_WORKSPACE_UNAVAILABLE` |

On a handoff the current session is **left as it is** (no cookie, no tokens change). Open `url`
in the other app. `url` is `null` when that app's address is not configured on the server; show
"open the other app" instead.

The new session — same app or handed off — keeps the **current session's** `auth_time`, so
switching never extends the 90-day cap. One workspace per browser (Q-5): switching in the same
app replaces this browser's cookies.

## `POST …/handoff/redeem`

`/api/auth/handoff/redeem` · `/api/auth/browser/handoff/redeem` · `/api/auth/mobile/handoff/redeem`. Public — the code is the credential.

The page `/auth/handoff?code=…` of the receiving app posts:

```json
{ "code": "…" }
```

`200` — the session for the workspace the code names, delivered as `…/workspace` delivers it. The
code lasts **60 seconds** and works **once**. Do not keep it in browser history longer than needed
(replace the URL after reading it).

## `GET /api/me/workspaces`

Requires a session. Any role, staff or owner. Optional query `?app=vendor|agency|website`: the
vendor and agency apps get only their own workspaces, the website (or no `app`) all of them.

```json
{ "success": true, "data": { "current": "team:…", "workspaces": [ { …, "current": true }, … ] } }
```

Use it for the header switcher. An unknown `app` value is `400 VALIDATION_ERROR`.

## `GET /api/me/team-context`

Requires a session. What **this** session may do inside its business — drive navigation and
buttons from it (the server still refuses on every route).

```json
{
  "success": true,
  "data": {
    "workspaceId": "team:6650f0c2a1b2c3d4e5f60718",
    "isOwner": false,
    "roleLabels": ["Order handler"],
    "permissions": ["bookings.manage", "bookings.read", "catalog.read", "customers.read", "orders.manage", "orders.read", "tickets.manage"],
    "scope": { "all": false, "locations": [ { "kind": "vendor_address", "id": "…" } ], "includeUnlocated": false },
    "topics": ["orderCancelled", "orderCreated", "paymentReceivedFull", "paymentReceivedPartial", "shipmentRejected", "bookingCreated"]
  }
}
```

An owner gets `isOwner: true`, `roleLabels: []`, every permission of the business type,
`scope.all: true` and every topic. A customer or agent session gets `isOwner: true` with empty
`permissions` and `topics`. If `workspaceId` differs from what the app expects (another tab
switched), reload into the picker.

---

## Staff sessions

- `role` is the business type (`vendor` / `agency`), `user` is the **staff member's** own account,
  and `role_entity` is the **business**. A staff member does not gain the `vendor` / `agency` role
  on their own account.
- In auth responses (`login`, `auth/me`, `auth-me`, the workspace endpoints) the business is shown
  **without** its payout destinations and with its identity verification reduced to
  `{ status, legit_verified }`. Those belong to the owner.
- The tokens carry an extra claim, `tm` (the seat id). Clients never need to read it.
- **Refresh and `auth-me` keep the staff session.** `auth-me/<the session's role>` re-issues the
  same staff session; `auth-me/<another role>` switches to the person's **own** profile of that
  role, as it always did. `add-role` always adds a role to the person's own account.
- Changing your password keeps you in the same workspace.
- **Suspension and removal take effect on the next request** — on every route, and on the refresh
  path — with `403 AUTH_TEAM_MEMBER_SUSPENDED` / `403 AUTH_TEAM_MEMBER_REMOVED`. Send the person to
  the picker; do not retry.
- A cookie client whose access cookie has expired is refreshed silently on an ordinary request;
  if the seat was suspended or removed meanwhile, that request answers `401 AUTH_SESSION_EXPIRED`
  (the silent refresh does not say why). Treat it like any expired session.
- A route outside the member's permissions answers `403 AUTH_TEAM_PERMISSION_FORBIDDEN` with
  `details.required` (WP-1).

## Errors

| Code | Status | When |
|---|---|---|
| `AUTH_WORKSPACE_TICKET_INVALID` | 401 | the ticket is unknown, already used, or expired — sign in again |
| `AUTH_HANDOFF_CODE_INVALID` | 401 | the handoff code is unknown, already used, or expired |
| `AUTH_WORKSPACE_UNAVAILABLE` | 403 | the workspace is not one of the person's, or the seat is suspended (`details.hint: "suspended"`), or there is nothing to sign in to (`details.hint: "no_workspace"`), or nothing in the calling app while the person has workspaces in another (`details.hint: "other_app"`, with `details.apps`), or nothing in the calling app and the person's only workspace is their customer one (`details.hint: "customer_only"`, since 2026-12-23; with `details.apps` since 2026-12-24), or the business **owner's** account is suspended (`details.hint: "business_unavailable"`, message "This business is unavailable right now" — on every request, refresh and sign-in of that team until the owner is reinstated) |
| `AUTH_TEAM_SESSION_INVALID` | 401 | the session names a seat that does not exist, is not this person's, or is of another business type — sign in again |
| `AUTH_TEAM_MEMBER_SUSPENDED` | 403 | the seat is suspended |
| `AUTH_TEAM_MEMBER_REMOVED` | 403 | the person was removed from the business |
| `AUTH_VENDOR_SUSPENDED` | 403 | the platform suspended this vendor — staff and owner alike, at sign-in, on every request **and at refresh** (`POST …/browser/refresh`, `…/mobile/refresh`, since 2026-12-22). Show the suspension message; never retry the refresh |
| `AUTH_ROLE_CLOSED` | 403 | the business's role was closed |
| `AUTH_ROLE_NOT_FOUND` | 403 | legacy `role` the person neither holds nor works in |
| `ROLE_CLOSED` | 409 | a former staff member signing in as a shopper had closed their customer profile before (O-24) |
| `AUTH_ACCOUNT_SUSPENDED` / `AUTH_ACCOUNT_CLOSED` | 403 | checked again when a ticket or code is redeemed |
| `AUTH_PASSWORD_CHANGED` | 401 | the password changed after the ticket / code was issued |
| `AUTH_SESSION_CAP_REACHED` | 401 | the 90-day sign-in cap passed — sign in again, never retry |
| `VALIDATION_ERROR` | 400 | a missing or over-long `ticket`, `code` or `workspaceId` |

## Rate limits and maintenance

- `…/workspace` and `…/handoff/redeem` redeem a secret and sit in the **strict credential bucket**
  (20/min/IP), like `login`.
- `…/switch-workspace` sits in the **session bucket** (300/min/IP), like `auth-me`.
- In a maintenance window they are treated like `login`: refused in `readonly` and in `down`.
  `GET /api/me/workspaces` and `GET /api/me/team-context` stay readable in `readonly`.

---

## Invitations — the invitee's side (WP-4)

An owner invites someone by email (or, once approved, WhatsApp). The message links to
`<vendor or agency app>/team-invitation?token=…` (frontend contract, plan § 9.4). That page uses the four endpoints
below. **The token is the credential**: treat it like a password-reset link — never log it, replace the URL after
reading it.

All four sit in the **strict credential rate-limit bucket** (20/min/IP, like password reset —
`rate-limit/auth-paths.ts` `STRICT_CREDENTIAL_MOUNTS`). Unknown, expired, revoked, declined and already-used tokens
all answer the same `404 TEAM_INVITE_NOT_FOUND` — show "this invitation is no longer valid".

### `GET /api/team-invitations/:token` — preview (no session)

Optional `?lang=en|fr|pt|es|ar` for the role labels (default: the business's language).

```json
{
  "success": true,
  "data": {
    "businessType": "vendor",
    "businessName": "Chez Ada",
    "logo": { "id": "…", "url": "https://…" },
    "roleLabels": ["Order handler", "Night shift"],
    "inviterName": "Ada Nkemdirim",
    "channel": "email",
    "maskedAddress": "i••••••@example.com",
    "expiresAt": "2026-12-04T10:00:00.000Z",
    "accountExists": true
  }
}
```

`accountExists` decides the page: **true** → "Sign in with that address, then accept"; **false** → "Create your
password" (register). Offer **Decline** either way.

### `POST /api/team-invitations/:token/accept` — requires a session, any role

No body. The signed-in account must hold **exactly** the invited address (`login_email` for an email invitation,
`login_phone` for WhatsApp — owner decision D-6).

`200 { workspaceId: "team:<memberId>", memberId, businessType, businessId }` — then switch to that workspace
(`POST …/switch-workspace { workspaceId }`) or sign in again; it is now one of the person's workspaces.

| Refusal | When |
|---|---|
| `403 TEAM_INVITE_ADDRESS_MISMATCH`, `details.hint: sign_in_with_invited_email \| sign_in_with_invited_phone` | the account does not hold the invited address — sign out and sign in with that one |
| `409 TEAM_ALREADY_MEMBER` | the person already holds a seat in this business |
| `422 TEAM_CANNOT_INVITE_SELF` | the business's own owner |
| `404 TEAM_INVITE_NOT_FOUND` | see above |

### `POST /api/team-invitations/:token/register` — no session

```json
{ "password": "…", "displayName": "Ada Nkemdirim", "terms_accepted": true }
```

**`terms_accepted: true` is required** (owner decision O-11) — the same field, rule and record as a vendor /
agency / agent sign-up on `POST /auth/register`: show the "I accept the Terms of Service and Privacy Policy"
checkbox. Missing or `false` → `400 VALIDATION_ERROR` with the issue on `terms_accepted` ("You must accept the
Terms of Service and Privacy Policy"), and nothing is created. The acceptance is recorded on the new account
(`terms_acceptances: [{ role: <vendor|agency — the business type>, accepted_at }]`) in the same step that creates it.

Creates a **new account** whose sign-in identifier is the invited address (having the link proves it) and accepts
the invitation, in one step. The account holds **no role of its own** — it is not a customer, vendor or agency
account; the person can add one later. The password follows the same rule as a password change (8+ characters,
upper, lower, digit, symbol).

`201 { ticket, ticketExpiresIn, workspaceId }` — **no cookie, no tokens**. Redeem the ticket exactly like a
`choose_workspace` login: `POST /api/auth/{,browser,mobile}/workspace { ticket, workspaceId }` (5 minutes, once).
Afterwards the person signs in normally with the invited address and their password.

| Refusal | When |
|---|---|
| `409 AUTH_EMAIL_TAKEN` / `409 AUTH_PHONE_TAKEN` | an account already uses that address — sign in and accept instead |
| `400 VALIDATION_ERROR` | a weak password, a missing name, `terms_accepted` missing or not `true` |
| `404 TEAM_INVITE_NOT_FOUND` | see above |

### `POST /api/team-invitations/:token/decline` — no session

No body. `200 { declined: true }`. The link stops working.

---

## The staff member's own seats (WP-4)

All `requireAuth` + `requirePermission.personal()` — any session of the person.

### `GET /api/me/team-memberships`

Every **active or suspended** seat of the person:

```json
[{
  "id": "6650f0c2…", "workspaceId": "team:6650f0c2…", "businessType": "agency", "businessId": "…",
  "businessName": "Fast Delivery", "logo": null, "status": "active", "roleLabels": ["Dispatcher"], "joinedAt": "…",
  "personal": { "notificationOptIn": false, "language": null, "timezone": null }
}]
```

### `PATCH /api/me/team-settings` — from a team workspace only

The settings of the seat the **current session** acts in:

```json
{ "notificationOptIn": true, "language": "fr", "timezone": "Africa/Douala" }
```

All optional (at least one); `language` and `timezone` accept `null` (= the business's). `notificationOptIn` also
sends the business's chosen secondary channel to the person's own WhatsApp / Telegram / email (Q-6). From a session
that is not a team workspace: `403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "team_workspace_required"`.

### `POST /api/me/team-memberships/:id/leave`

No body. Ends the person's own seat (`removed`, reason `left`). `200 { left: true }`. Call it from another
workspace — the seat's own session is refused from its next request (`403 AUTH_TEAM_MEMBER_REMOVED`). Not the
person's seat → `404 TEAM_MEMBER_NOT_FOUND`; already removed → `409 TEAM_MEMBER_STATUS_CONFLICT`.

### Personal routes from a staff session

`/api/me/password`, `/api/me/email`, `/api/me/phone*` and `/api/me/phone/verify*` act on the **person's own
account** in a staff session, never on the business. Applying to the referral program from a staff session files
the person under their own role; a person with no role of their own is refused
(`403 AUTH_WORKSPACE_UNAVAILABLE`, `details.hint: "own_workspace_required"`) — apply from their own workspace.

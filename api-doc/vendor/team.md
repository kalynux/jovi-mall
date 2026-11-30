# Team — staff, roles and invitations (vendor)

**Team accounts, WP-4** (`PRODUCTION-READINESS/TEAM-ACCOUNTS-PLAN.md` § WP-4, § 3). The agency twin is
[`../agency/team.md`](../agency/team.md); the invitee's side and staff sign-in are in
[`../auth/workspaces.md`](../auth/workspaces.md).

A vendor **owner** invites people to work in the shop. Each team member keeps their own login, holds one to five
**roles** (presets or the shop's own custom roles), is limited to some **locations**, and receives the notification
**topics** their roles cover plus any the owner adds. Sellers and providers both have teams.

All routes: `requireAuth → requireRole(['vendor']) → requireVendorKind('both') → requirePermission.ownerOnly()`.
**Only the owner** reaches them — a staff session (any role, even Manager) gets
`403 AUTH_TEAM_PERMISSION_FORBIDDEN` with `details.required: "owner"`. Base path: **`/api/vendor/team`**.

---

## Endpoints

| Method & path | Body / query | Answer |
|---|---|---|
| `GET /members` | `?status=invited\|active\|suspended\|removed&page=1&limit=20&lang=` | paginated [member objects](#the-member-object) (newest first) |
| `GET /seats` | | `{ used, members, pendingInvites, limit }` |
| `GET /locations` | | [location entries](#locations) |
| `GET /permissions` | | `{ permissions: [...], topics: [...] }` — [the grantable catalog](#permissions-and-topics) |
| `GET /roles` | | `{ presets: [...], custom: [...] }` |
| `POST /roles` | `{ name, description?, permissions[] }` | `201` custom role |
| `PATCH /roles/:id` | `{ name?, description?, permissions? }` | custom role |
| `DELETE /roles/:id` | | `{ deleted: true }` — refused while someone holds it |
| `POST /invitations` | `{ channel, address, roles[], scope, extraTopics? }` | `201 { member, delivery }` |
| `POST /invitations/:id/resend` | | `{ member, delivery }` — a new link; max 5 |
| `DELETE /invitations/:id` | | member (status `removed`) |
| `PATCH /members/:id` | `{ roles?, scope?, extraTopics? }` | member |
| `POST /members/:id/suspend` | `{ reason? }` | member (status `suspended`) |
| `POST /members/:id/reinstate` | `{}` | member (status `active`) |
| `DELETE /members/:id` | `{ reason? }` | member (status `removed`) |

`:id` is the member's id (`member.id`) — invitations and members are the same rows.

---

## Seats

A seat is held by every member who is **active or suspended** and by every **invitation that has not expired**
(owner decision D-4/Q-7 — pending invitations count). The owner holds none. `limit` is the plan's staff limit
(`0` = no staff). `used >= limit` refuses a new invitation with `409 TEAM_SEAT_LIMIT_REACHED`,
`details: { limit, used }`. Removing someone, revoking or a declined invitation frees the seat at once.

Plan limits today: sellers **3 / 10 / 50**, providers **1 / 3 / 10** (see `billing.md`).

## Invitations

```json
POST /api/vendor/team/invitations
{
  "channel": "email",
  "address": "ada@example.com",
  "roles": [ { "kind": "preset", "key": "order_handler" }, { "kind": "custom", "roleId": "6650…" } ],
  "scope": { "all": false, "locations": [ { "kind": "vendor_address", "id": "6650…" } ], "includeUnlocated": true },
  "extraTopics": ["payoutUpdates"]
}
```

- `channel`: `email` or `whatsapp`. The address is normalised (lower-cased email; WhatsApp in E.164, `+2376…`).
  **Only the account holding exactly that address can accept** (D-6).
- **WhatsApp invitations are switched off** until Meta approves the template. While off: `422
  TEAM_WHATSAPP_INVITE_UNAVAILABLE`, and nothing is created. Offer email.
- The link is `<vendor app>/team-invitation?token=…`, valid **7 days**, usable **once**. The token is never shown
  to the owner.
- `delivery: "sent" | "failed"` — the invitation exists either way. On `failed`, offer **Resend**.
- **Resend** sends a fresh link (the old one stops working) and restarts the 7 days; at most 5 times
  (`409 TEAM_INVITE_RESEND_LIMIT_REACHED` — revoke and invite again). Resending an expired invitation takes a seat
  again, so it can meet the seat limit.
- An expired invitation shows `status: "invited"` with `invitationLive: false`. Inviting that address again works
  (the old one is retired).
- Refused while the shop has a **pending closure request** (`409 ROLE_CLOSURE_ALREADY_PENDING`).

## The member object

```json
{
  "id": "6650f0c2a1b2c3d4e5f60718",
  "status": "active",
  "invitationLive": null,
  "displayName": "Ada Nkemdirim",
  "avatar": null,
  "roles": [ { "kind": "preset", "key": "order_handler", "label": "Order handler" }, { "kind": "custom", "roleId": "…", "label": "Night shift" } ],
  "roleLabels": ["Order handler", "Night shift"],
  "scope": { "all": false, "locations": [ { "kind": "vendor_address", "id": "…" } ], "includeUnlocated": true },
  "scopeSummary": { "all": false, "locations": 1, "includeUnlocated": true },
  "extraTopics": ["payoutUpdates"],
  "channels": { "whatsapp": true, "telegram": false },
  "invite": { "channel": "email", "address": "ada@example.com", "expiresAt": "…", "sentAt": "…", "resendCount": 0 },
  "joinedAt": "…",
  "suspension": null,
  "ended": null,
  "createdAt": "…"
}
```

`invitationLive` is set on invitations only. `suspension` (`{ at, reason, bySource, byName }`) is set while
suspended — `reason` is `owner`, `plan_quota` (the plan's limit dropped) or `admin`. `ended` (`{ at, reason, note }`)
is set once removed — `reason` is `removed_by_owner`, `left`, `invite_revoked`, `invite_declined`,
`invite_revoked_quota`, … `channels` says whether the person connected WhatsApp / Telegram (for the
"WhatsApp not connected" hint). Labels are in `?lang=` or the shop's language.

## Roles

- `GET /roles` → `presets` (read-only: `{ kind: "preset", key, labels: { en, fr, pt, es, ar }, description,
  permissions }`) and `custom` (`{ kind: "custom", id, name, description, permissions, membersCount }`).
- A custom role lists permission keys from `GET /permissions`. Names are unique per shop, ignoring case and spacing
  (`409 TEAM_ROLE_NAME_TAKEN`). A key that does not exist → `422 TEAM_PERMISSION_UNKNOWN`; an owner-only key →
  `422 TEAM_PERMISSION_OWNER_ONLY` (`details.keys`).
- A role held by someone (invited, active or suspended) cannot be deleted: `409 TEAM_ROLE_IN_USE`,
  `details.members`.
- **Accountant** contains no money: when it is chosen, suggest adding `money.read` by name (O-1).

## Permissions and topics

`GET /permissions` lists every permission the owner **can give**, for this shop's kind (a provider is not offered
seller-only keys): `{ key, label, description, financial, locationScoped, locationRule, kind, coveredTopics }`.
Owner-only keys (team, payout setup, identity verification, closing the shop, calendar connection) are never listed.
`financial` keys (`money.read`, `billing.manage`, `payouts.request`, `orders.refund`) are never in a preset — give them
by name. `topics` lists every notification topic `{ key, permission, financial, locationMatch }`; a member always
receives the topics their permissions cover, and `extraTopics` adds more.

## Locations

`GET /locations`:

```json
[
  { "kind": "vendor_address", "id": "…", "label": "Akwa shop", "city": "Douala", "region": "Littoral" },
  { "kind": "agency_depot", "id": "…", "agency_id": "…", "label": "Bonaberi depot", "city": "Douala", "region": "Littoral" },
  { "kind": "unlocated", "id": "unlocated", "label": "Online & services", "city": null, "region": null }
]
```

The shop's own addresses, the agency depots holding its stock, and **Online & services** (digital products,
bookings, listings — Q-2). In a `scope`, tick depots as `{ kind: "agency_depot", id, agencyId }` and Online &
services as `includeUnlocated: true`; `all: true` means every location, now and later. A location not in this list
→ `422 TEAM_LOCATION_UNKNOWN`, `details.locations`.

## Suspend, reinstate, remove

- **Suspend** (`active` → `suspended`): the person's next request is refused (`403 AUTH_TEAM_MEMBER_SUSPENDED`).
  They keep their seat.
- **Reinstate** lifts **your own** suspension only. A suspension by the plan (`plan_quota`) or by Wi-Mall
  (`admin`) answers `409 TEAM_MEMBER_STATUS_CONFLICT` with `details: { status: "suspended", suspendedReason }` —
  a plan suspension returns by itself when the plan allows it. Reinstating while the team is over the plan's limit
  → `409 TEAM_SEAT_LIMIT_REACHED`.
- **Remove** (`active` / `suspended` → `removed`, final): the next request is refused
  (`403 AUTH_TEAM_MEMBER_REMOVED`). Inviting the person again creates a new row.
- Any verb on a member whose status already changed: `409 TEAM_MEMBER_STATUS_CONFLICT`, `details.status`. Refresh.

## Errors

| Code | Status | When |
|---|---|---|
| `AUTH_TEAM_PERMISSION_FORBIDDEN` | 403 | a staff session (`details.required: "owner"`) |
| `TEAM_SEAT_LIMIT_REACHED` | 409 | no seat left (`details: { limit, used }`) |
| `TEAM_ALREADY_MEMBER` | 409 | that person is already a member, or already has a live invitation |
| `TEAM_CANNOT_INVITE_SELF` | 422 | the address is the owner's own |
| `TEAM_WHATSAPP_INVITE_UNAVAILABLE` | 422 | WhatsApp invitations are not available yet |
| `TEAM_INVITE_RESEND_LIMIT_REACHED` | 409 | 5 resends already |
| `TEAM_PERMISSION_UNKNOWN` / `TEAM_PERMISSION_OWNER_ONLY` | 422 | role contents, an unknown preset / custom role / topic (`details.keys`) |
| `TEAM_LOCATION_UNKNOWN` | 422 | `details.locations` |
| `TEAM_ROLE_NAME_TAKEN` / `TEAM_ROLE_IN_USE` | 409 | |
| `TEAM_MEMBER_NOT_FOUND` / `TEAM_ROLE_NOT_FOUND` | 404 | |
| `TEAM_MEMBER_STATUS_CONFLICT` | 409 | `details.status` (+ `suspendedReason`) |
| `ROLE_CLOSURE_ALREADY_PENDING` | 409 | invitations closed while the shop's closure request is pending |
| `VALIDATION_ERROR` | 400 | shape: 1–5 distinct roles, an empty scope, a bad address, … |

---

## Activity log (who did what)

**Team accounts, WP-10** (owner decision D-7/Q-8). `GET /api/vendor/team/activity` — owner only, like every route
on this page (a staff session gets `403 AUTH_TEAM_PERMISSION_FORBIDDEN`, `details.required: "owner"`).

One list, newest first, of two kinds of row:

- **`activity`** — every **write** (POST / PUT / PATCH / DELETE) made in the shop by **anyone signed in to it**:
  team members **and the owner**, whether it succeeded, was refused or failed. Reads (GET) are never recorded.
  Actions on the person's own things (their profile, their inbox, their own team settings) are not recorded either —
  they are about the person, not the shop. Kept **12 months**.
- **`team_event`** — the history of the team itself: invited, invitation resent / revoked / declined, accepted,
  roles / locations / topics changed, suspended, reinstated, removed, left, plan suspensions, custom roles created /
  changed / deleted. Kept **indefinitely**.

**What is recorded is the action, never its content.** A row names the route (as a template:
`/api/vendor/orders/:id/status`), the ids in it, the method, the outcome and the permission — never the request
body, so no address, phone number or price is ever copied into the log. A row appears within a second or two of the
action; recording is best-effort and never slows down or fails the action itself.

### Query

| Param | | |
|---|---|---|
| `memberId` | optional | one member's id: their actions, and the team events **about** them |
| `permission` | optional | a permission key of this shop's catalog (`GET /permissions`), or `owner_only`. Team events are filed under `team.manage`: filtering on any other key leaves them out |
| `from`, `to` | optional | ISO date (`2026-11-01`) or date-time with a zone (`2026-11-01T08:00:00Z`). A date-only `to` is the **end** of that day (UTC). Defaults: `to` = now, `from` = 30 days before `to`. At most **90 days** |
| `page`, `limit` | optional | `page` ≥ 1 (default 1), `limit` 1–100 (default 20). `page × limit` may not exceed **5000** — narrow the window to go further back |

Unknown parameters are refused (`400 VALIDATION_ERROR`), so a misspelt filter never silently returns everything.

### Answer

`{ success, data: Row[], meta: { total, page, limit, pages, from, to } }` — `total` counts both kinds in the window.

```json
{
  "id": "6750…",
  "kind": "activity",
  "at": "2026-11-28T09:14:03.120Z",
  "actor": { "kind": "member", "userId": "…", "memberId": "…", "name": "Clerk Carla" },
  "permission": { "key": "orders.manage", "label": "Handle orders" },
  "activity": {
    "method": "PATCH",
    "route": "/api/vendor/orders/:id/status",
    "targetIds": { "id": "6741…" },
    "location": null,
    "statusCode": 403,
    "outcome": "refused",
    "requestId": "…"
  },
  "event": null
}
```

```json
{
  "id": "6750…",
  "kind": "team_event",
  "at": "2026-11-28T09:20:00.000Z",
  "actor": { "kind": "owner", "userId": "…", "memberId": null, "name": "Olive Owner" },
  "permission": { "key": "team.manage", "label": "Manage the team" },
  "activity": null,
  "event": { "type": "suspended", "memberId": "…", "memberName": "Other Oscar", "before": { "status": "active" }, "after": { "status": "suspended" } }
}
```

- `actor.kind`: `owner` · `member` · `admin` (Wi-Mall staff; `name` is the name recorded at the time) · `system`
  (the plan's automatic suspensions, a closure; `name: null`).
- `outcome`: `success` (2xx) · `refused` (403 — missing permission, or an owner-only action) · `failed` (any other
  status).
- `permission.key` `owner_only` (label "Owner-only action") marks the owner-only routes — this team screen, payout
  setup, identity verification, closure.
- `location` is the place the action concerned when the platform already knew it; it is `null` today.
- `event.before` / `event.after` hold only the changed fields.

Errors: `400 VALIDATION_ERROR` (unknown parameter, bad id or date, a window over 90 days or reversed, a permission
key this shop does not have, `page × limit` over 5000).

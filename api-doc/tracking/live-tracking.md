# Live Tracking

**Verified against source on 2026-09-08** — both routes under `/api/tracking`, the five per-role
visibility rules, the five trackable statuses, the response shape, the three `permission_revoked`
reasons and the outbox→dispatcher mechanism (2 s drain, batch 50, 10 attempts), against
`jovi-mall/src/modules/tracking-integration/` (`routes/tracking.routes.ts`,
`controllers/tracking.controller.ts`, `services/visible-agents.service.ts`,
`config/tracking-integration.config.ts`, `workers/tracking-dispatch.worker.ts`) and, for the
frame contract, `geo-tracker/internal/modules/tracking/domain/entity.go`. No factual errors were
found; one gap filled — `POST /api/tracking/agent-state` shares this mount and was unlisted.

Live agent tracking is served by a **separate service** — `geo-tracker`
("Project B", Go) — not by this backend. This backend remains the source of
truth: it owns the authorization policy and tells geo-tracker when a shipment
finishes.

Frontends do **not** implement tracking against this API. They open a
WebSocket to geo-tracker using the **same access token** they use here. See
geo-tracker's own `api-doc/` for the socket protocol.

> **Agencies:** the map's *data* load — which agents you may watch, and each of
> their active shipments with pickup and drop-off pins — is
> [`GET /api/agency/tracking/board`](../agency/live-tracking.md). That is the
> frontend-facing endpoint; everything on this page is the service-to-service
> seam geo-tracker calls.

## Who can see what

| Role | Sees |
|---|---|
| **admin** | every agent, always |
| **agent** | only himself |
| **agency** | agents on its currently approved + active shipments (`assigned`, `handing_over`, `picked_up`, `in_transit`, `agent_delivered`) |
| **customer** | agents on their active orders (fulfillment not yet terminal) |
| **vendor** | nothing — rejected when opening a tracking socket |

### Access ends when the shipment finishes

- **Digital (prepaid) orders** — the shipment reaches `delivered` (customer
  confirms). Payment happened at checkout, so delivery confirmation is the finish.
- **Cash on delivery** — the agent records the cash (`delivered` via the
  delivery code).

At that moment this backend emits an event to geo-tracker, which immediately
drops the agency's and customer's tracking and pushes them a
`permission_revoked` frame. An agency that still has **another** active
shipment with the same agent keeps its access (an agent may serve several
agencies at once).

### `permission_revoked` does not always mean the delivery ended

A dropped subscription has three possible causes, and geo-tracker distinguishes
them in the frame's `reason`. It is a **closed set of three values**, mirrored
here from geo-tracker's `api-doc/tracking-websocket.md` because this is the page
a dashboard or app author reads first:

| `reason` | What actually happened | What the client should do |
|---|---|---|
| `shipment_completed` | This backend was asked and answered: the viewer is no longer entitled to that agent. | Stop watching. **The only value from which you may report a delivery outcome.** |
| `authorization_expired` | This backend **rejected the access token** the socket was opened with (401/403). Nothing is known about the shipment. | Get a fresh access token, reconnect, re-subscribe. Show nothing about the delivery. |
| `authorization_unavailable` | This backend **could not be asked** — unreachable, 5xx, or the check timed out. Nothing is known about the shipment or the entitlement. | Retry with backoff. Report no outcome. |

**Treat any unrecognised value as `authorization_expired`**: re-authorize, and
tell the user nothing. That is what makes a future fourth value safe to add.

> Until 2026-08-19 all three were sent as `shipment_completed`, so a client acting
> on that string told a user their delivery was complete because an access token
> had aged out. `shipment_completed` keeps its exact value and meaning; the other
> two are new.

#### ⚠ Reconnect on a cadence shorter than the access-token TTL

geo-tracker validates the access token **at the WebSocket handshake and never
again on a timer** — but when a revocation check fires it re-asks this backend
*using that same handshake token*. Past the 15-minute access TTL the token is
expired, the check fails, and the subscription is dropped as
`authorization_expired`.

There is no refresh path over the socket. A browser client renews its access
token inside an ordinary API call (the refresh cookie); a native or WebView
client renews via
[`POST /api/auth/mobile/refresh`](../auth/FRONTEND-CHANGELOG-mobile-auth.md). Either
way the socket must then be **reconnected** with the new token — geo-tracker
forwards a bearer token and never sees the refresh cookie.

---

## GET /api/tracking/visible-agents

**Auth**: `Authorization: Bearer <jwt>` — any authenticated role.

Returns the agents the **caller** may currently track. This exists for
geo-tracker, which calls it *as the caller* (forwarding their token) and caches
the result. Frontends have no reason to call it directly.

### Response

**Success (200)**
```json
{
  "success": true,
  "data": {
    "all": false,
    "agents": ["507f1f77bcf86cd799439101", "507f1f77bcf86cd799439102"]
  }
}
```

| Field | Description |
|---|---|
| `all` | `true` only for `admin` — the wildcard "sees everyone". `agents` is then empty and irrelevant. |
| `agents` | Delivery-agent ids (`DeliveryAgent._id`) the caller may track. Empty for vendors, and for anyone with no active shipments/orders. |

---

## POST /api/tracking/agent-state

The other half of this seam, and the **inbound** direction: geo-tracker POSTs an
agent's tracking-state change here. **Not for frontends** — it is guarded by
`requireServiceToken` (`INTERNAL_SERVICE_TOKEN`), not by a user session, and it is
declared *before* this router's `requireAuth` for exactly that reason.

It always answers `200`, reporting the outcome in the body as `applied`,
`ignored_stale` or `unknown_agent`. Full contract:
[`geo-tracker/api-doc/tracking-notifications.md`](../../../geo-tracker/api-doc/tracking-notifications.md).

Named here because these are the **only two routes** under `/api/tracking`, and a
reader who found just one would reasonably conclude the mount had only one.

---

## Configuration

| Env var | Purpose |
|---|---|
| `GEO_TRACKER_BASE_URL` | geo-tracker's URL. **Empty disables the integration** — outbox rows are still written, the dispatcher no-ops. |
| `GEO_TRACKER_WEBHOOK_SECRET` | Shared secret; must equal geo-tracker's `WEBHOOK_HMAC_SECRET`. |
| `JWT_SECRET` | geo-tracker must be configured with the **identical** value — it verifies these same HS256 access tokens. |

## How the event push works

1. A shipment status changes (`ShipmentService`) or COD cash is recorded
   (`CashCollectionService`), **inside a Mongo transaction**.
2. **Inside that same transaction**, `TrackingOutboxEmitter` writes a row to the
   **`tracking_outbox`** collection, passing the transaction's `ClientSession`. The row commits
   with the state change or not at all, so a crash cannot lose a pending revocation.

   > ⚠ **Corrected 2026-09-06** (DOC-PROGRAM F-42). This step used to say *"`tracking-integration`'s
   > subscriber writes a row"* — that subscriber (`TrackingEventSubscriber`) was **deleted** at plan
   > step 3.A.1 and the event bus is no longer on this path at all. The durability claim was true of
   > a mechanism the sentence did not name: the bus cannot carry a Mongo session, and
   > `EventBus.publish` swallows handler errors, so a failed enqueue through it was silent. A domain
   > event *is* still published for in-process consumers (customer notifications, assignment) — it
   > simply no longer reaches the outbox.
3. `TrackingDispatchWorker` drains the outbox every ~2s and POSTs each event to
   geo-tracker's `/webhooks/node`, HMAC-SHA256 signed, retrying with a bounded
   attempt count before parking the row as `failed`.
4. geo-tracker dedups on `eventId` and re-checks every watcher of that agent.

Emitting on *every* status transition is safe: geo-tracker only drops watchers
who fail a fresh authorization check, so non-terminal transitions simply keep
caches fresh.

### The outbox event types

| `type` | Written when | Body (camelCase, as dispatched) |
|---|---|---|
| `shipment.status_changed` | a shipment transition, an agent release (reassignment / agent cancel), an offer accepted | `eventId`, `type`, `shipmentId`, `agentId`, `agencyId`, `customerId`, `shipmentTrackable`, `shipmentTerminal` (only when it ended), `agentHasActiveShipment`, `occurredAt` |
| `cod.collection.recorded` | COD cash collected | same shape as above |
| `agent.tracking_allow_changed` | an administrator (or a role closure) changed `tracking.allowed` | same shape, all three verdicts `null`, plus `trackingAllowed` |
| `agent.action` | an agent shipment action (Phase 6) — sent to `/webhooks/agent-actions` instead | `eventId`, `agentId`, `shipmentId`, `action`, `outcome`, `actorRole`, `reason`, `occurredAt` |
| **`viewer.revoked`** | an **agency staff** session lost tracking access (team accounts, D-10) | **exactly** `eventId`, `type`, `viewerUserId`, `viewerTeamMemberId`, `occurredAt` |

#### `viewer.revoked` — a staff member cut off the live map (team accounts)

A team member of an **agency** stops being able to watch riders the moment any of
these commits, and the outbox row is written **inside the same transaction**:

- the owner **suspends** or **removes** them;
- the plan-quota sweep **suspends** them after a downgrade;
- they **leave** the team;
- a member PATCH or a custom-role PATCH takes away their last path to `tracking.view`;
- their **account closes** (their seat ends with reason `account_closed`);
- (WP-12) an administrator suspends or removes them.

```json
{
  "eventId": "c41d0b8e-…",
  "type": "viewer.revoked",
  "viewerUserId": "6650a1…",
  "viewerTeamMemberId": "6650b2…",
  "occurredAt": "2026-11-29T09:00:00.000Z"
}
```

`viewerUserId` is the person's `users._id`; `viewerTeamMemberId` is the
`team_members._id` — the `tm` claim their staff session carries. geo-tracker
drops every watcher of **that pair** with reason `authorization_expired` and
clears its permission cache for it; the same person's sockets opened as an
owner, a customer or another business's staff are untouched. Contract:
[`geo-tracker/api-doc/webhooks.md` § viewer.revoked](../../../geo-tracker/api-doc/webhooks.md).

- **Agency rows only.** Vendors have no live map, so a vendor staff change writes
  nothing. The emitter reads the `team_members` row back in the transaction and
  writes only when it is an agency row of that agency held by that person.
- `agencyId` and the internal `reason` are stored on the outbox row for operators
  and are **not** sent.
- ⚠ **Deploy order:** geo-tracker's consumer (WP-11a) must be live first. An older
  geo-tracker accepts an unknown `type` with `204`, marks it processed, and the
  revocation is lost for good.

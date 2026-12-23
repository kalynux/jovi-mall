# Agency Notifications

**Verified against source on 2026-09-08** — all 6 notification/device routes and the agency notification catalogue, against `jovi-mall/src/modules/delivery/agency.routes.ts` and `src/modules/notifications/catalog/agency-notification-catalog.ts`.

Full multi-channel parity with vendor notifications — in-app, push, and one preference-gated
secondary channel (email/Telegram/WhatsApp), catalog-driven and localized. Architecture mirrors
[Vendor Notifications](../vendor/notifications.md) exactly; this doc follows the same structure —
read that doc's [Push notifications (FCM)](../vendor/notifications.md#push-notifications-fcm)
section for the full client-side integration guide (Firebase config, service worker,
foreground/background handling), which applies unchanged against `/api/agency/devices`.

## Base Path

```
/api/agency
```

## Authentication

**Authorization**: Agency access required. Bearer token with `agency` role.

---

## Notification Settings (build the settings UI from this)

An agency's notification settings are made up of three parts, same as vendor:

1. **Event subscriptions** (`preferences.*`) — per-event on/off. Read/written via the
   **notification-preferences** endpoints below.
2. **Delivery channel** (`*Enabled` + `*Verified`) — which secondary channel receives messages.
   Read/written via the **notification-preferences** endpoints below.
3. **Language** (`preferred_language`) — the language every notification is rendered in. Lives on
   the **agency profile** (see [Notification language](#notification-language)).

### How delivery is decided

- **In-app is always on** and cannot be disabled. Every notification is stored and returned by
  `GET /notifications` regardless of channel settings.
- **At most ONE secondary channel** is active at a time (email **or** telegram **or** whatsapp).
  Enabling one **auto-disables** the others.
- A secondary channel only delivers if it is **both enabled AND verified**. The platform picks the
  first available secondary channel in priority order **telegram → email → whatsapp**.
- An event only notifies if its toggle in `preferences` is `true`.
- The message is rendered in the agency's `preferred_language`.

---

## ⭐ Team accounts — staff inboxes (2026-11-29, TEAM-ACCOUNTS-PLAN WP-9)

An agency can have **staff** (see [team.md](./team.md)). Nothing changes for the **owner**. Every
notification still goes to the owner, and is then **copied** to each **active** staff member who
holds its **topic** (covered by their roles, or given by the owner by name — see
`GET /api/me/team-context` → `topics`):

| Topic | Covered by | Which members |
|---|---|---|
| `shipmentAssigned` (new delivery, offer accepted, nobody accepted, the agent's pickup / delivered / failed / returned) | `shipments.read` | every member with the topic — deliveries are never location-limited (Q-3) |
| `deliveryFeeProposals` (fee proposals and answers, combined-delivery requests) | `shipments.dispatch` | every member with the topic |
| `connectionUpdated` | `vendors.manage` | every member with the topic |
| `contractUpdated` (agent contracts, terms, status requests) | `agents.manage` | every member with the topic |
| `stockRequestUpdates` | `inventory.manage` | members whose depots hold a shelf of the product (a depot-limited warehouse clerk hears only their depots) |
| `codDepositUpdates`, `codLimitUpdates` (incl. "COD limit forced / blocked", a vendor's COD terms, an admin pin) | `cod.manage` | every member with the topic — **financial, never in a preset** |
| `storageAlert` (media quota) | `magazin.edit` | every member with the topic |
| `payoutUpdates`, `planUpdates` (incl. the shipment soft cap) | `payouts.request` / `billing.manage` | every member with the topic — **financial, never in a preset** |

**Owner-only, never copied:** the role-closure request (`account.closure_requested`), team events (incl. 🆕 `team.invitation_accepted` / `team.invitation_declined`, 2026-12-23),
identity-verification results, account/security messages.

**The owner's toggles mute the owner's copy only** — staff whose roles cover the topic still get
theirs (D-3).

**A staff member's inbox is their own.** `GET /notifications`, `PATCH /notifications/:id/read` and
`POST /notifications/read-all` read and mark **only the caller's own copies** for a staff session
— never the owner's, never a colleague's (another recipient's row → `404
DELIVERY_AGENCY_NOTIFICATION_NOT_FOUND`). Copies are in the member's language.

**Push**: register staff devices with `POST /api/agency/devices` and **`app: "agency"`**.
**Secondary channel**: only for a member who opted in (`PATCH /api/me/team-settings`
`notificationOptIn`), on the agency's chosen channel, at the member's **own** Telegram / WhatsApp /
login email. `PATCH /notification-preferences` stays **owner-only**; staff may read it.

---

## Endpoints

- [`GET /api/agency/notification-preferences`](#get-preferences)
- [`PATCH /api/agency/notification-preferences`](#update-preferences)
- [`GET /api/agency/notifications`](#list)
- [`PATCH /api/agency/notifications/:id/read`](#mark-read)
- [`POST /api/agency/notifications/read-all`](#mark-all-read)
- [`POST /api/agency/devices`](#register-device)
- [`DELETE /api/agency/devices`](#unregister-device)

---

<a name="get-preferences"></a>
### GET /api/agency/notification-preferences

**Description**: Retrieve the agency's notification settings: channel enablement, live
verification status, and per-event subscriptions.

**Success Response** — `200 OK`:
```json
{
  "success": true,
  "data": {
    "inAppEnabled": true,
    "emailEnabled": false,
    "telegramEnabled": true,
    "whatsappEnabled": false,
    "emailVerified": true,
    "telegramVerified": true,
    "whatsappVerified": false,
    "preferences": {
      "connectionUpdated": true,
      "contractUpdated": true,
      "shipmentAssigned": true,
      "payoutUpdates": true,
      "codDepositUpdates": true,
      "planUpdates": true,
      "storageAlert": true
    }
  }
}
```

The `*Verified` flags are **computed live** from the agency's account (email verification,
Telegram link, WhatsApp link) — not stored toggles, ignored on write.

`codDepositUpdates` covers two COD cash-chain situations: an agent **declaring a hand-over** you must
confirm or reject (`cod.deposit.declared`), and an agent **paying the platform directly**, which drops
your liability without you acting (`cod.deposit.direct_to_platform`). Note the declaration one has a
consequence you cannot opt out of: leave a declaration unanswered past the confirm deadline (2 days)
and a `deposit_not_confirmed` discrepancy freezes your rolling-reserve releases. Turning the
notification off does not stop the clock — so surface that in the settings UI.

---

<a name="update-preferences"></a>
### PATCH /api/agency/notification-preferences

**Description**: Update notification settings. All fields optional; send only what changes.

**Request Body** (all optional):
```json
{
  "emailEnabled": false,
  "telegramEnabled": true,
  "whatsappEnabled": false,
  "preferences": {
    "connectionUpdated": true,
    "contractUpdated": true,
    "shipmentAssigned": true,
    "payoutUpdates": true,
    "codDepositUpdates": true
  }
}
```

**Behaviour**:
- Setting one of `emailEnabled` / `telegramEnabled` / `whatsappEnabled` to `true` **auto-disables
  the other two**. To turn off all secondary channels, send the relevant flag(s) as `false`.
- Enabling a channel that is **not verified** is rejected with
  `400 DELIVERY_AGENCY_NOTIFICATION_CHANNEL_NOT_VERIFIED`.
- `preferences` fields not included are left unchanged.

**Success Response** — `200 OK`: same shape as `GET`, plus `"message": "Preferences updated successfully"`.

**Error Responses**:
- `400` – `VALIDATION_ERROR` – Invalid request body
- `400` – `DELIVERY_AGENCY_NOTIFICATION_CHANNEL_NOT_VERIFIED` – Tried to enable a channel that
  isn't verified. `details.channel` is `email` \| `telegram` \| `whatsapp`.

---

<a name="list"></a>
### GET /api/agency/notifications

**Description**: List notifications (newest first), paginated.

**Query Parameters**:
- `page` (integer, optional, default `1`)
- `limit` (integer, optional, default `20`, max `50`)

**Success Response** — `200 OK`:
```json
{
  "success": true,
  "data": [
    {
      "id": "66f0a3...",
      "type": "connection.request_received",
      "title": "New connection request",
      "message": "Acme Vendor wants to connect with you as their delivery partner.",
      "aggregateType": "connection",
      "aggregateId": "66f0a1...",
      "action": {
        "label": "View connection",
        "path": "vendor-connections/66f0a1...",
        "url": "https://agency.example.com/vendor-connections/66f0a1..."
      },
      "isRead": false,
      "deliveredVia": ["in-app", "push"],
      "createdAt": "2026-07-14T10:00:00.000Z"
    }
  ],
  "unreadCount": 1,
  "meta": { "total": 1, "page": 1, "limit": 20, "pages": 1 }
}
```

`action` is localized in the agency's language, same rules as vendor notifications — see
[Vendor Notifications — the action object](../vendor/notifications.md#get-apivendornotifications).
It is `null` only when no deep-link base URL (`AGENCY_APP_URL`) is configured server-side.

**Error Responses**: `400` – `VALIDATION_ERROR` – Invalid query parameters.

---

<a name="mark-read"></a>
### PATCH /api/agency/notifications/:id/read

**Description**: Mark a single notification as read. Idempotent.

**Success Response** — `200 OK`: the updated notification (including `action`, `deliveredVia`) +
`"message": "Notification marked as read"`.

**Error Responses**:
- `404` – `DELIVERY_AGENCY_NOTIFICATION_NOT_FOUND`
- `400` – `VALIDATION_ERROR` – Invalid notification ID format.

---

<a name="mark-all-read"></a>
### POST /api/agency/notifications/read-all

**Description**: Mark all of the agency's notifications as read.

**Success Response** — `200 OK`:
```json
{ "success": true, "data": { "count": 3 }, "message": "Marked 3 notification(s) as read" }
```

---

<a name="register-device"></a>
### POST /api/agency/devices

**Description**: Register (or refresh) the current device's FCM token so it receives push. Same
endpoint shape as the vendor one — see
[Vendor Notifications — Push notifications (FCM)](../vendor/notifications.md#push-notifications-fcm)
for the full client-side integration guide; everything there applies unchanged, just against
`/api/agency/devices` with an agency Bearer token.

**Request Body**:
```json
{ "token": "fcm-registration-token", "platform": "web", "userAgent": "optional", "app": "agency" }
```

`app` (**optional — send `"agency"`**, added 2026-11-29, owner decision O-2): `vendor` \| `agency` \|
`agent` \| `customer`. Agency alerts go only to devices registered as `agency`, plus legacy tokens
registered without `app` (which keep receiving everything). Any other value → `400`.

**Success Response** — `200 OK`:
```json
{ "success": true, "data": { "id": "string", "platform": "web", "app": "agency", "lastUsedAt": "2026-07-14T10:00:00.000Z" }, "message": "Device registered for push notifications" }
```

---

<a name="unregister-device"></a>
### DELETE /api/agency/devices

**Description**: Unregister a push token (call on logout).

**Request Body**: `{ "token": "fcm-registration-token" }`

**Success Response** — `200 OK`: `{ "success": true, "message": "Device unregistered from push notifications" }`

---

## Notification language

Notifications are sent in the agency's preferred language — lives on the agency profile, not the
notification-preferences payload.

- **Field**: `preferredLanguage` (read) / `preferred_language` (write)
- **Allowed values**: `en`, `fr`, `pt`, `es`, `ar` (default `en`)
- **Read**: `GET /api/agency/profile` → `data.preferredLanguage`
- **Write**: `PATCH /api/agency/profile` → `{ "preferred_language": "fr" }`

---

## Reference

### Events

| Preference key | Notification `type` | `aggregateType` | Fires when |
|---|---|---|---|
| *(none — always on)* 🆕 | `team.invitation_accepted`, `team.invitation_declined` | `team` | **Team accounts (2026-12-23).** The person you invited **accepted** (they are now a member) or **declined** your invitation. **Owner only** — never copied to staff — and no preference silences it. `aggregateId` is the `team_members` row id; `action.path` is `team`. The text names the member (or the invited address when no name is known, and always on a decline). WhatsApp only inside the 24-hour window (no Meta template); in-app, push, email and Telegram always. |
| `connectionUpdated` | `connection.request_received`, `connection.approved`, `connection.rejected`, `connection.reapproval_needed` | `connection` | A **vendor** connection request/approval/rejection/reapproval-needed happens — the agency-side mirror of the vendor's `connectionUpdated`. See [Vendor connections](./vendor-connections.md). |
| `contractUpdated` | `agent_contract.request_received`, `agent_contract.approved`, `agent_contract.rejected`, `agent_contract.status_request_raised`, `agent_contract.status_request_resolved`, `agent_contract.terms_countered`, `agent_contract.terms_proposed`, `agent_contract.terms_resolved` | `contract` | An **agent** applied to deliver for you, answered a request you raised, proposed a change to a contract they already hold (**most often asking to leave**), or **countered/proposed different terms**. A separate switch from `connectionUpdated` on purpose: recruiting couriers and taking on vendors are different jobs, often different people. `aggregateId` is the contract id; `action.path` deep-links to `agents/{contractId}`. See [Agent roster](./agent-roster.md). |
| `shipmentAssigned` | `shipment.assigned`, `shipment.offer.accepted`, `shipment.assignment.unfilled`, `shipment.agent.picked_up`, `shipment.agent.delivered`, `shipment.agent.failed`, `shipment.agent.returned` | `shipment` | The **whole shipment lifecycle**, despite the key's narrow name. See the breakdown below. `aggregateId` is always the `Shipment` id; `action.path` deep-links to `shipments/{shipmentId}`. See [Shipments](./shipments.md). |
| `payoutUpdates` | `payout.requested`, `payout.paid`, `payout.rejected` | `payout` | Your own payout request is created, paid, or rejected. `aggregateId` is the `PayoutRequest` id; `action.path` deep-links to `tickets/{ticketId}`. See [Earnings — Requesting a payout](./earnings.md#requesting-a-payout). |
| `codDepositUpdates` | `cod.deposit.declared`, `cod.deposit.direct_to_platform` | `deposit` | An agent declares a hand-over you must confirm/reject, or pays the platform directly. `action.path` deep-links to `cod/deposits/{depositId}`. See [COD cash management](./cod-cash-management.md). |
| `planUpdates` | `plan.expiring`, `plan.expired`, `shipment.cap.exceeded` | `plan` | **Billing.** Your subscription plan is nearing expiry / has expired (handed over to a queued plan or downgraded to free), or you crossed your plan's unterminated-shipment **soft** cap. `aggregateId` is the agency id; `action.path` deep-links to `plans`. See [Agency Billing](./billing.md). The shipment-cap alert is monitoring-only — deliveries are never blocked. |
| `storageAlert` | `storage.alert` | `storage` | **Media storage** crossed 80 / 90 / 100% of your plan cap (highest crossed band only, at most once per month per band). `aggregateId` is the agency id; `action.path` deep-links to `settings/storage`. See [Storage](./storage.md). Agent delivery proofs count toward this. |
| `stockRequestUpdates` | `storage.stock_request.received`, `storage.stock_request.approved`, `storage.stock_request.rejected` | `stock_request` | A **stock adjustment** on a SKU you warehouse: the vendor proposed a quantity (yours to answer), or answered one you proposed. `aggregateId` is the `StockAdjustmentRequest` id; `action.path` deep-links to `stock-requests/{requestId}`. See [Stock requests](./stock-requests.md). Nothing fires for `withdrawn`. |

> [!IMPORTANT]
> **`storageAlert` and `stockRequestUpdates` are unrelated despite sharing a word.** The
> first is your **media-file quota** (product images, delivery proofs). The second is
> **product warehousing** — physical goods on your shelves. Their `aggregateType`s differ
> (`storage` vs `stock_request`) and so do their deep-links, so label the two toggles
> distinctly or an agency will switch off the wrong one.
>
> Switching `stockRequestUpdates` off silences the push, **not the obligation**: a
> vendor's request still sits in your inbox awaiting an answer, the same way opting out
> of `codDepositUpdates` does not stop the deposit clock.

Note the direction: these fire when the **vendor** is the actor on a connection the agency cares
about (vendor sent a request, approved/rejected/reapproved one). The symmetric vendor-side events
(fired when the **agency** is the actor) are documented in
[Vendor Notifications — Events](../vendor/notifications.md#events).

#### The `shipmentAssigned` situations in detail

| `type` | Fires when |
|---|---|
| `shipment.assigned` | A vendor dispatches an order to you (manual dispatch or auto-redirect on payment) — the shipment moves `pending` → `assigned` and appears on `GET /api/agency/shipments`. |
| `shipment.offer.accepted` | An agent accepted an assignment offer; the shipment is now theirs. |
| `shipment.assignment.unfilled` | Nobody accepted (declined / timed out / the auto pool was exhausted) — assign manually. |
| `shipment.agent.picked_up` | Your **agent** recorded the pickup themselves, from the agent app. |
| `shipment.agent.delivered` | Your agent marked the delivery complete (`agent_delivered`) — awaiting the customer's confirmation, or (COD) their delivery code. |
| `shipment.agent.failed` | Your agent's delivery attempt failed. Carries their reason/note when they gave one. The parcel is **still with them**: they can retry or return it. |
| `shipment.agent.returned` | Your agent returned the parcel. Terminal. Carries their reason/note when they gave one. |

The four `shipment.agent.*` situations fire only for **agent-driven** transitions
([`POST /api/agent/shipments/:id/status`](../agent/shipments.md#status)) — your own dashboard
actions are not pushed back at you. `in_transit` is deliberately **not** notified: it is a routine
progress ping, and the shipment list already shows it. The agent's reason, when present, is their
own words and is appended to the message after a dash rather than translated; the structured record
is the shipment's `deliveryFailures` (see the [shipment detail](./shipments.md#detail)).

A shipment can legitimately fail more than once (`failed` → `in_transit` → `failed`), and each
failure notifies — the idempotency key carries the event time, so the second is not deduped away.

### Delivery channels

Same rules as vendor — see
[Vendor Notifications — Delivery channels](../vendor/notifications.md#delivery-channels).
`push` is an always-on companion to `in-app`, not the secondary channel.

### Verifying a channel

The `*Verified` flags reflect account state (email verification, Telegram link, WhatsApp link) —
same linking flows as vendor. See
[Linking Notification Channels](../vendor/notification-channels.md) (role-agnostic; use the agency
Bearer token and `/api/agency/...` paths where the vendor doc says `/api/vendor/...`).

### Other behaviour

- Notification IDs are 24-char hex (MongoDB ObjectId); invalid formats return `VALIDATION_ERROR`.
- Marking as read sets `isRead: true` and `readAt`; repeating it is idempotent.
- `unreadCount` reflects only unread notifications; list `limit` max is `50`.
- Notifications are immutable except for `isRead`. They cannot be deleted.

### Error envelope

`category` is one of the nine values listed in [`errors/README.md`](../errors/README.md) and is
**always present**; `details` is omitted entirely when absent.

```json
{
  "success": false,
  "requestId": "3f8a1c74-9b2e-4d10-8c55-6a0f2b7e19dd",
  "error": {
    "code": "DELIVERY_AGENCY_NOTIFICATION_NOT_FOUND",
    "message": "Notification not found",
    "statusCode": 404,
    "category": "not_found"
  }
}
```

---

## ⭐ 2026-10-02 — COD limits and delivery-fee proposals

Two new preference keys, both default `true` (a row written before them reads as ON):
`preferences.codLimitUpdates` and `preferences.deliveryFeeProposals`, accepted by
`PATCH /api/agency/notification-preferences`. One new `aggregateType`: **`cod_limit`**
(`aggregateId` = your agency id). One new deep-link label: **`cod/limit`**.

| Preference | `type` | `aggregateType` | When | `action.path` |
|---|---|---|---|---|
| `deliveryFeeProposals` | `delivery_fee_proposal.approved` | `shipment` | The vendor approved a fee proposal on one of your shipments (yours or your agent's). Pickup is unblocked. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.rejected` | `shipment` | The vendor rejected it; the fee stays as before. Deliver at that fee, propose again, or decline the shipment. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.agent_proposed` | `shipment` | **Your agent** proposed a fee (only possible while `agentsCanProposeDeliveryFee` is on). You may edit or withdraw it. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.agent_edited` | `shipment` | Your agent changed their pending figure. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.payer_proposed` | `shipment` | 🆕 2026-10-14 — the **vendor or the customer** (whoever pays the delivery) proposed a fee. Accept or decline; pickup waits for your answer. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.payer_edited` | `shipment` | 🆕 They changed the figure — answer the new `version`. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.payer_withdrawn` | `shipment` | 🆕 They took it back; the fee is unchanged and pickup is unblocked. | `shipments/{shipmentId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.payer_paid` | `shipment` | 🆕 The customer paid the higher fee you accepted; it applies and pickup is unblocked. | `shipments/{shipmentId}` |
| `codLimitUpdates` | `shipment.cod_limit.forced` | `shipment` | A vendor sent you a COD shipment **past a limit** with `force: true` — your own COD limit, or the vendor's `maxCashPerAgency`. On a dispatch this **replaces** `shipment.assigned` for that shipment (one notification, not two). | `shipments/{shipmentId}` |
| `codLimitUpdates` | `shipment.assignment.cod_limit_blocked` | `shipment` | Auto-assign found nobody because **every** remaining candidate was over their COD **amount** limit (`COD_AGENT_EXPOSURE_EXCEEDED`, the one refusal you may force past). **Replaces** `shipment.assignment.unfilled` for that cause, and is sent **once per shipment**. | `shipments/{shipmentId}` — assign with `force: true` |
| `codLimitUpdates` | `connection.cod_terms_changed` | `connection` | A vendor you have an **active** connection with changed its COD terms (`codEnabled` / `maxCashPerAgency`). Not sent when a PUT re-sends identical terms. | `vendor-connections/{connectionId}` |
| `codLimitUpdates` | `cod.limit.pinned` / `cod.limit.released` | `cod_limit` | An administrator pinned your agency's COD limit to an amount, or released it back to the platform default. The administrator's reason is never sent. | ⭐ `cod/limit` |

Not notified, deliberately: being over your limit, or a vendor's shipment held back for your
limit (that shipment is still `pending` and not on your list). Your gauge is
`GET /api/agency/cod/limit`.

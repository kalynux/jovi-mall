# Vendor Notifications

**Verified against source on 2026-09-08** — R7 re-checked the seven routes against the live dump, the read-only `planUpdates` claim — genuinely absent from `UpdateNotificationPreferencesSchema` (`modules/vendor/validators/vendor-notification.validator.ts:38-58`), so it is silently stripped — and the secondary-channel priority. ✅ **The `telegram → email → whatsapp` order on this page is CORRECT** and the backend's own service docstring (`notifications/services/vendor-notification.service.ts:156`, "email > telegram > whatsapp") was wrong: the repository that applies it tests telegram first (`repositories/vendor-notification-preference.repository.ts:90-111`). No doc defects found. **The docstring was fixed at source 2026-09-09** (DOC-PROGRAM close-out § 6, item 4) — a comment change only, no behaviour and nothing on this page.

**Verified against source on 2026-09-06** — every claim on this page was checked against
`jovi-mall/src/`, including the whole inherited defect list that `vendor-dash` carried for it
(DOC-PROGRAM § 24–27). All six of its rows were already closed by earlier passes; the citations
were re-checked against the source lines rather than trusted.

## Base Path

```
/api/vendor
```

## Authentication

**Authorization**: Vendor access required. All requests must include a valid Bearer token with the vendor role:

```
Authorization: Bearer <access_token>
```

---

## Notification Settings (build the settings UI from this)

A vendor's notification settings — the values the backend reads when deciding **whether**, **where**, and **in what language** to notify a vendor — are made up of three parts:

1. **Event subscriptions** (`preferences.*`) — per-event on/off. Read/written via the **notification-preferences** endpoints below.
2. **Delivery channel** (`*Enabled` + `*Verified`) — which secondary channel receives messages. Read/written via the **notification-preferences** endpoints below.
3. **Language** (`preferred_language`) — the language every notification is rendered in. Lives on the **vendor profile** (see [Notification language](#notification-language)).

### How delivery is decided (so the UI matches backend behaviour)

- **In-app is always on** and cannot be disabled. Every notification is stored and returned by `GET /notifications` regardless of channel settings.
- **At most ONE secondary channel** is active at a time (email **or** telegram **or** whatsapp). Enabling one **auto-disables** the others.
- A secondary channel only delivers if it is **both enabled AND verified**. The platform picks the first available secondary channel in priority order **telegram → email → whatsapp**.
- An event only notifies if its toggle in `preferences` is `true`.
- The message is rendered in the vendor's `preferred_language`.

> UI implication: present the three channels as a **single choice** (radio group: In-app only / Telegram / Email / WhatsApp), and **disable a channel option until it is verified** (`*Verified: true`). Attempting to enable an unverified channel is rejected by the API (see below).

---

## ⭐ Team accounts — staff inboxes (2026-11-29, TEAM-ACCOUNTS-PLAN WP-9)

A shop can have **staff** (see [team.md](./team.md)). Notifications now reach them too. Nothing
changes for the **owner**: same inbox, same channels, same preferences.

**Who receives what.** Every notification still goes to the owner. It is then **copied** to each
**active** staff member who holds its **topic** (topics = the preference groups below, covered by
the member's roles, plus any the owner gave them by name — `GET /api/me/team-context` → `topics`)
**and** whose locations match the event:

| Topic | Covered by | Which members, by location |
|---|---|---|
| `orderCreated` (also the partial-payment "new order"), `orderCancelled`, `paymentReceivedPartial`, `paymentReceivedFull` | `orders.read` | a member covering **at least one** of the order's locations |
| `shipmentRejected` | `orders.manage` | at least one of the order's locations |
| **`orderPartCannotFulfil`** (new) | `orders.manage` | a member covering **all** of the order's locations (never the member who marked the part) |
| `bookingCreated` (also the customer's booking reminder), `bookingCancelled`, `bookingRescheduled` (the four appointment moves and the price-proposal answers) | `bookings.read` | members holding "online & services" |
| **`listingUpdates`** (new, owner decision O-19) — a **provider**'s six `listing.*` situations: approved, rejected, paused, live again, video gone, new listing review | `listings.manage` (provider only) | members holding "online & services" |
| `connectionUpdated`, `codLimitUpdates` | `delivery.manage` | every member with the topic |
| `deliveryFeeProposals` | `delivery.manage` | at least one of the order's locations |
| `agencyStorageUpdates` | `inventory.manage` | members covering the depot the product is stored at |
| `storageAlert` (media quota) | `catalog.manage` | every member with the topic |
| `payoutUpdates`, `planUpdates` | `payouts.request` / `billing.manage` (**never in a preset** — only when the owner grants the key or the topic by name) | every member with the topic |

**Owner-only, never copied:** the role-closure request (`account.closure_requested`), team events (incl. 🆕 `team.invitation_accepted` / `team.invitation_declined`, 2026-12-23),
identity-verification results, and any account/security message. (Service-listing news was
owner-only until O-19 on 2026-11-29; it is now the `listingUpdates` topic above.)

**The owner's toggles are the owner's.** Turning a `preferences.*` switch off stops the **owner's**
copy only. Staff whose roles cover that topic still receive theirs (owner decision D-3: staff
always get what their roles are for). If the location of an event cannot be determined (e.g. the
order no longer exists), only members ticked **"all locations"** are copied.

**A staff member's inbox is their own.** The three inbox endpoints below are the same URLs for a
staff session, and they read **only that member's copies** — a staff member can never list, count
or mark the owner's notifications or a colleague's (marking another recipient's row answers
`404 VENDOR_NOTIFICATION_NOT_FOUND`). "Mark all read" marks only the caller's own rows. Copies are
written in the member's own language (`personal.language`, else the shop's).

**Push.** A staff member's devices get the push exactly like the owner's — register them with
`POST /api/vendor/devices` and **`app: "vendor"`** (see below).

**Secondary channel (opt-in, Q-6).** A member who switched on `notificationOptIn`
(`PATCH /api/me/team-settings`) also gets **the shop's** chosen channel (the owner's
`telegramEnabled` / `emailEnabled` / `whatsappEnabled` here) — at the member's **own** Telegram or
WhatsApp connection, or their own login email, and only if they have that channel. Staff can
**read** `GET /notification-preferences` but **cannot change it** —
`PATCH /notification-preferences` is owner-only (`403 AUTH_TEAM_PERMISSION_FORBIDDEN`).

---

## Endpoints

### GET /api/vendor/notification-preferences

**Description**: Retrieve the vendor's notification settings: channel enablement, live verification status, and per-event subscriptions.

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
      "orderCreated": true,
      "orderCancelled": true,
      "bookingCreated": true,
      "bookingCancelled": true,
      "paymentReceivedPartial": true,
      "paymentReceivedFull": true,
      "storageAlert": true,
      "connectionUpdated": true,
      "payoutUpdates": true,
      "shipmentRejected": true,
      "planUpdates": true,
      "agencyStorageUpdates": true,
      "orderPartCannotFulfil": true,
      "listingUpdates": true
    }
  }
}
```

> **`preferences.orderPartCannotFulfil`** (2026-11-29, team accounts): "a location of a mixed order
> cannot fulfil its part" (`order.part_cannot_fulfil`). Default **on**; writable through the PATCH
> below. Rows written before this key existed omit it — treat a missing key as **on**. Like every
> toggle, it mutes the **owner's** copy only.
>
> **`preferences.listingUpdates`** (2026-11-29, owner decision O-19): a **provider**'s service-listing
> news — the six `listing.*` situations (approved, rejected, paused, live again, video unavailable,
> new listing review). These were **always on** before; they now have a switch, default **on**, a
> missing key reads as **on**. It mutes the owner's copy only — staff holding `listings.manage`
> still receive theirs. Show the toggle to providers only.

**Field reference**:

| Field | Type | Writable | Meaning |
|---|---|---|---|
| `inAppEnabled` | boolean | No (always `true`) | In-app notifications; cannot be turned off |
| `emailEnabled` | boolean | Yes | Email is the active secondary channel |
| `telegramEnabled` | boolean | Yes | Telegram is the active secondary channel |
| `whatsappEnabled` | boolean | Yes | WhatsApp is the active secondary channel |
| `emailVerified` | boolean | **No (read-only, live)** | Vendor's email is verified |
| `telegramVerified` | boolean | **No (read-only, live)** | Vendor has an active Telegram link |
| `whatsappVerified` | boolean | **No (read-only, live)** | Vendor has a verified WhatsApp number |
| `preferences.*` | boolean | Yes | Per-event subscription (see [Events](#events)) |

The `*Verified` flags are **computed live** from the vendor's account (email verification, Telegram link, WhatsApp link) — they are not stored toggles and are ignored on write. Use them to enable/disable channel options in the UI.

---

### PATCH /api/vendor/notification-preferences

**Description**: Update notification settings. All fields optional; send only what changes.

**Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`

**Request Body** (all optional):
```json
{
  "emailEnabled": false,
  "telegramEnabled": true,
  "whatsappEnabled": false,
  "preferences": {
    "orderCreated": true,
    "orderCancelled": true,
    "bookingCreated": false,
    "bookingCancelled": false,
    "paymentReceivedPartial": true,
    "paymentReceivedFull": true,
    "storageAlert": true,
    "connectionUpdated": true,
    "payoutUpdates": true,
    "shipmentRejected": true,
    "agencyStorageUpdates": true
  }
}
```

**Behaviour**:
- Setting one of `emailEnabled` / `telegramEnabled` / `whatsappEnabled` to `true` **auto-disables the other two** (single secondary channel).
- ⚠ **Turning a secondary channel OFF requires sending ALL THREE flags as `false` in one request.** `upsertPreferences` branches on `=== true` for each channel in turn and has exactly one `false` branch, which requires `telegramEnabled === false && emailEnabled === false && whatsappEnabled === false` (`vendor-notification-preference.repository.ts:94-123`). Anything else — `{ "emailEnabled": false }` on its own, or two of the three — falls through every branch and the channel block is **left completely unchanged**, with a `200` and the unchanged preferences echoed back. This page said "send the relevant flag(s) as `false`", which is the one phrasing that does not work.
- Enabling a channel that is **not verified** is **rejected** with `400 VENDOR_NOTIFICATION_CHANNEL_NOT_VERIFIED` — the vendor must verify/link that channel first.
- `preferences` fields not included are left unchanged.
- ⚠ **`planUpdates` is READ-ONLY over HTTP.** It exists on the stored preferences and is returned by `GET`, but it is **not in `UpdateNotificationPreferencesSchema`** (`vendor-notification.validator.ts:44-56`), and that inner object is not `.strict()` — so sending it is silently stripped, the request succeeds, and the value does not change. Billing notifications cannot be muted from this endpoint. The example above therefore does not include it.

**Success Response** — `200 OK`: same shape as `GET`, plus `"message": "Preferences updated successfully"`.

**Error Responses**:
- `400` – `VALIDATION_ERROR` – Invalid request body
- `400` – `VENDOR_NOTIFICATION_CHANNEL_NOT_VERIFIED` – Tried to enable a channel that isn't verified. `details.channel` is `email` \| `telegram` \| `whatsapp`.

---

### GET /api/vendor/notifications

**Description**: List notifications (newest first), with optional filtering and pagination.

**Query Parameters**:
- `isRead` (string, optional) — `true` or `false`. ⚠ **Omitting it is NOT "no filter" — it means `false`.** The schema is `z.string().optional().transform(v => v === 'true')` (`vendor-notification.validator.ts:9-13`), so an absent value becomes the boolean `false` and is passed straight to the query: **the default call returns UNREAD notifications only.** Any value other than the exact string `true` (including `TRUE` and `1`) also reads as `false`. There is no way to ask for *all* notifications regardless of read state.
- `page` (integer, optional, default `1`)
- `limit` (integer, optional, default `20`, max `50`)

**Success Response** — `200 OK`:
```json
{
  "success": true,
  "data": [
    {
      "id": "string",
      "type": "order.created",
      "title": "New order received",
      "message": "You received a new order #ORD-12345 for XAF 25,000.",
      "aggregateType": "order",
      "aggregateId": "665f0c2a…",
      "action": {
        "label": "View order",
        "path": "orders/665f0c2a…",
        "url": "https://dashboard.example.com/orders/665f0c2a…"
      },
      "isRead": false,
      "deliveredVia": ["in-app", "push", "telegram"],
      "createdAt": "2026-06-26T23:54:00.000Z"
    }
  ],
  "unreadCount": 5,
  "meta": { "total": 50, "page": 1, "limit": 20, "pages": 3 }
}
```

**The `action` object (notification click target).** Use it to make each notification clickable — e.g. clicking a "new order" notification opens that order's detail page. It is **localized** in the vendor's language and is the same action surfaced as a button on the secondary channels.

| Field | Type | Meaning |
|---|---|---|
| `action.label` | string | Localized button text, e.g. `"View order"` |
| `action.path` | string | **Relative** deep-link for your SPA router, e.g. `"orders/665f0c2a…"`. Prefer this for in-app navigation. |
| `action.url` | string \| absent | **Absolute** deep-link. Present only when the backend has `VENDOR_APP_URL` configured. |

`action` is `null` only for the rare case a notification type has no associated screen. `aggregateType` + `aggregateId` are also returned if you prefer to build routes yourself (see [Aggregate references](#aggregate-references-deeplinks)) — but `action.path` already encodes the correct destination for each type.

**Error Responses**: `400` – `VALIDATION_ERROR` – Invalid query parameters.

---

### PATCH /api/vendor/notifications/:id/read

**Description**: Mark a single notification as read. Idempotent.

**Path Parameters**: `id` (24-char hex ObjectId, required)

**Success Response** — `200 OK`:
```json
{
  "success": true,
  "data": {
    "id": "string",
    "type": "order.created",
    "title": "New order received",
    "message": "You received a new order #ORD-12345 for XAF 25,000.",
    "aggregateType": "order",
    "aggregateId": "string",
    "action": { "label": "View order", "path": "orders/665f0c2a…", "url": "https://dashboard.example.com/orders/665f0c2a…" },
    "deliveredVia": ["in-app", "telegram"],
    "isRead": true,
    "readAt": "2026-06-26T23:55:00.000Z",
    "createdAt": "2026-06-26T23:54:00.000Z"
  },
  "message": "Notification marked as read"
}
```

**Error Responses**:
- `404` – `VENDOR_NOTIFICATION_NOT_FOUND` – Not found or not owned by the vendor
- `400` – `VALIDATION_ERROR` – Invalid notification ID format

---

### POST /api/vendor/notifications/read-all

**Description**: Mark all of the vendor's notifications as read (bulk).

**Success Response** — `200 OK`:
```json
{
  "success": true,
  "data": { "count": 12 },
  "message": "Marked 12 notification(s) as read"
}
```

---

### POST /api/vendor/devices

**Description**: Register (or refresh) the current browser/device's FCM token so it receives push notifications. Call this after the user grants notification permission and you obtain an FCM token. Calling it again with the same token is safe (idempotent upsert) — do so whenever the token is refreshed.

**Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`

**Request Body**:
```json
{
  "token": "fcm-registration-token-from-getToken()",
  "platform": "web",
  "userAgent": "Mozilla/5.0 ... (optional)",
  "app": "vendor"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `token` | string | Yes | The FCM registration token from the Firebase Web SDK `getToken()` |
| `platform` | string | Yes | One of `web` \| `android` \| `ios`. Use `web` for the dashboard. |
| `userAgent` | string | No | Optional free-text, for your own device-management UX |
| `app` | string | No — **send it** | **Added 2026-11-29 (team accounts, owner decision O-2).** Which Wi-Mall app is registering: `vendor` \| `agency` \| `agent` \| `customer`. The vendor dashboard sends **`"vendor"`**. Vendor alerts then go only to devices registered as `vendor` — never to the agent app or the shop the same person is signed into on that phone. A token registered **without** `app` keeps the old behaviour (it receives every push meant for this person), so older builds keep working; re-registering without `app` resets a token to that legacy behaviour. Any other value → `400 VALIDATION_ERROR`. |

**Success Response** — `200 OK`:
```json
{
  "success": true,
  "data": { "id": "string", "platform": "web", "app": "vendor", "lastUsedAt": "2026-06-27T10:00:00.000Z" },
  "message": "Device registered for push notifications"
}
```

**Error Responses**: `400` – `VALIDATION_ERROR` – Invalid body (missing token / bad platform).

---

### DELETE /api/vendor/devices

**Description**: Unregister an FCM token so the device stops receiving push. **Call this on logout** (and before clearing the FCM token client-side). Idempotent — unknown tokens return success.

**Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`

**Request Body**:
```json
{ "token": "fcm-registration-token" }
```

**Success Response** — `200 OK`:
```json
{ "success": true, "message": "Device unregistered from push notifications" }
```

> Self-healing: the backend automatically removes tokens that FCM reports as expired/invalid during a send, so stale tokens are pruned even if the client never calls DELETE. You should still call DELETE on logout to stop pushing to a device the user signed out of.

---

## Notification language

Notifications are sent in the vendor's preferred language. This is **not** part of the notification-preferences payload — it lives on the vendor profile.

- **Field**: `preferredLanguage` (read) / `preferred_language` (write)
- **Allowed values**: `en`, `fr`, `pt`, `es`, `ar` (default `en`)
- **Read**: `GET /api/vendor/profile` → `data.preferredLanguage`
- **Write**: `PATCH /api/vendor/profile` → `{ "preferred_language": "fr" }`
- Invalid values are rejected with `400 VALIDATION_ERROR`.

The settings UI should include a language selector wired to the vendor profile endpoint.

---

## Push notifications (FCM)

Real-time notifications are delivered to the vendor dashboard via **Firebase Cloud Messaging (FCM) web push**. The moment a notification-worthy event occurs (new order, payment, etc.), the backend pushes it to every device the vendor has registered — no polling required. Push works even when the dashboard tab is in the background or closed (via a service worker).

### Mental model (read this first)

- **In-app is the source of truth.** Every notification is persisted and returned by `GET /notifications` **regardless of push outcome**.
- **Push is a best-effort companion**, not a replacement. A push can fail to arrive (permission denied, device offline, no token yet, transient FCM error). Those notifications are **not lost** — they are still in `GET /notifications`.
- Therefore the frontend needs **two paths**, and both are required:
  1. **On load / on reconnect** → call `GET /notifications` to render history + unread badge (this is your fallback for any push that didn't arrive).
  2. **While the app is open / in the background** → receive live pushes via FCM and prepend them to the list / bump the unread badge.

### What the dashboard frontend dev must implement

This is a **client-side Firebase Web SDK** integration. The backend only needs the FCM **token** (registered via `POST /api/vendor/devices`). Steps:

**1. Get the FCM Web project config.** Ask the backend/dev-ops team for the **messaging** Firebase project's web config and the **VAPID public key** (Web Push certificate). Note this is a *separate* Firebase project from file storage — use the credentials given for messaging.

```js
// firebase config (from the messaging Firebase project → Project settings → General → Web app)
const firebaseConfig = {
  apiKey: "…",
  authDomain: "<project>.firebaseapp.com",
  projectId: "<messaging-project-id>",
  messagingSenderId: "…",
  appId: "…",
};
const VAPID_KEY = "<Web Push certificate key pair — public key>";
```

**2. Add a service worker** at the site root: `public/firebase-messaging-sw.js`. It must be served from the origin root (`/firebase-messaging-sw.js`) so FCM can use it for background messages.

```js
// firebase-messaging-sw.js
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

firebase.initializeApp({ /* same firebaseConfig as above */ });
const messaging = firebase.messaging();

// Background messages (tab not focused / closed). Renders the OS notification.
messaging.onBackgroundMessage(({ notification, data }) => {
  self.registration.showNotification(notification.title, {
    body: notification.body,
    data, // contains type, aggregateType, aggregateId, url
  });
});

// Deep-link when the user clicks the OS notification.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(clients.openWindow(url));
});
```

**3. Request permission + register the token** (after the vendor logs in):

```js
import { initializeApp } from 'firebase/app';
import { getMessaging, getToken, onMessage } from 'firebase/messaging';

const app = initializeApp(firebaseConfig);
const messaging = getMessaging(app);

async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return;

  const token = await getToken(messaging, { vapidKey: VAPID_KEY });
  if (!token) return;

  // Send the token to the backend so this device starts receiving push.
  await fetch('/api/vendor/devices', {
    method: 'POST',
    credentials: 'include', // cookie auth; or send Authorization: Bearer
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, platform: 'web', userAgent: navigator.userAgent }),
  });
}
```

**4. Handle foreground messages** (tab focused — `onBackgroundMessage` does *not* fire here, so render your own in-app toast and update the list/badge):

```js
onMessage(messaging, ({ notification, data }) => {
  // e.g. show a toast and prepend to the in-app notification list
  showToast(notification.title, notification.body);
  prependNotification({
    type: data.type,
    aggregateType: data.aggregateType,
    aggregateId: data.aggregateId,
    title: notification.title,
    message: notification.body,
  });
  incrementUnreadBadge();
});
```

**5. On logout**, unregister so the signed-out device stops receiving push:

```js
import { getToken, deleteToken } from 'firebase/messaging';
const token = await getToken(messaging, { vapidKey: VAPID_KEY });
await fetch('/api/vendor/devices', {
  method: 'DELETE',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token }),
});
await deleteToken(messaging);
```

### Push message payload

Every push carries a `notification` block (for display) and a `data` block (for routing/deep-linking). All `data` values are **strings**.

| Block | Field | Example | Use |
|---|---|---|---|
| `notification` | `title` | `"New order received"` | Toast/OS title (already localized in the vendor's language) |
| `notification` | `body` | `"You received a new order #ORD-12345 for XAF 25,000."` | Toast/OS body |
| `data` | `type` | `"order.created"` | The notification `type` (see [Events](#events)) |
| `data` | `aggregateType` | `"order"` | Entity kind for deep-linking |
| `data` | `aggregateId` | `"665f…"` | Entity id for deep-linking |
| `data` | `path` | `"orders/665f…"` | **Relative** deep-link for the SPA router — same value as `action.path` |
| `data` | `url` | `"https://dashboard…/orders/665f…"` | Absolute deep-link (present when `VENDOR_APP_URL` is configured server-side) |

> The push `data.path`/`data.url` mirror the in-app notification's `action`, so clicking an OS notification and clicking the in-app item navigate to the same place. In the service worker's `notificationclick` handler, prefer `data.url` (you need an absolute URL there); inside the app (foreground `onMessage` / in-app list) prefer `data.path` / `action.path` for client-side routing.

The push title/body are the **same** localized copy as the corresponding in-app notification, so foreground toasts and the in-app list stay consistent.

### Reconciliation pattern (so missed pushes always show)

```
on app load / tab regains focus / socket-or-network reconnect:
  GET /api/vendor/notifications?page=1&limit=20   → render list + unreadCount

while app open:
  onMessage (foreground)        → toast + prepend + bump badge
  onBackgroundMessage (SW)      → OS notification; on click, deep-link via data.url

on click of an in-app item:     PATCH /notifications/:id/read
```

Because `GET /notifications` returns everything regardless of push success, a vendor who had no device registered, denied permission, or was offline still sees all their notifications on next load. **Do not** rely on push alone for correctness — always hydrate from `GET /notifications`.

### Notes & gotchas

- **No backend change is required to "serve missed pushes"** — `GET /notifications` already does this. Push is purely additive.
- `getToken()` requires the service worker to be registered and `Notification.requestPermission()` to be granted; on insecure origins (non-HTTPS, except `localhost`) it will fail.
- Re-`POST /api/vendor/devices` whenever the SDK rotates the token (listen for token refresh) — the backend upserts, so duplicates are not created.
- If the vendor uses multiple browsers/devices, each registers its own token and all receive push.
- **Send `app: "vendor"` when registering** (2026-11-29, O-2). The backend now pushes a vendor alert
  only to devices registered for the vendor app (plus legacy tokens registered without `app`). A
  person who also runs the agent app or the shop on the same phone no longer gets shop alerts
  there, and vice versa.
- **Staff** register their devices the same way, in their own staff session; they receive pushes
  for their own copies only (see [Team accounts — staff inboxes](#-team-accounts--staff-inboxes-2026-11-29-team-accounts-plan-wp-9)).

---

## Reference

### Events

The subscribable events (`preferences.*` key → notification `type`):

| Preference key | Notification `type` | `aggregateType` | Fires when |
|---|---|---|---|
| *(none — always on)* 🆕 | `team.invitation_accepted`, `team.invitation_declined` | `team` | **Team accounts (2026-12-23).** The person you invited **accepted** (they are now a member) or **declined** your invitation. **Owner only** — never copied to staff — and no preference silences it. `aggregateId` is the `team_members` row id; `action.path` is `team`. The text names the member (or the invited address when no name is known, and always on a decline). WhatsApp only inside the 24-hour window (no Meta template); in-app, push, email and Telegram always. |
| `orderCreated` | `order.created` | `order` | A new order is received |
| `orderCancelled` | `order.cancelled` | `order` | An order is cancelled |
| `orderPartCannotFulfil` 🆕 | `order.part_cannot_fulfil` | `order` | **Team accounts (2026-11-29).** One location of a mixed order marked its part "cannot fulfil" (`POST /api/vendor/orders/:id/parts/:partId/cannot-fulfil`). The order does not move: move those items or cancel. The copy names the location (address / depot label) and the location's own reason after a dash. `action.path` → `orders/{orderId}`. Also reaches staff with `orders.manage` covering **all** the order's locations. **No WhatsApp template yet** — on WhatsApp it is sent only inside the 24-hour window; in-app, push, email and Telegram always carry it. |
| `bookingCreated` | `booking.created` | `booking` | A new service booking is received |
| `bookingCancelled` | `booking.cancelled` | `booking` | A service booking is cancelled |
| `bookingRescheduled` 🆕 | `booking.rescheduled` | `booking` | The CUSTOMER moved a booking to another open time (calendar / capacity services). Both times quoted. |
| `bookingRescheduled` 🆕 | `booking.reschedule_requested` | `booking` | The customer asks to move a booking of a service you approve by hand. Accept or decline it. |
| `bookingRescheduled` 🆕 | `booking.reschedule_accepted` | `booking` | The customer accepted the new time you proposed; the booking moved. |
| `bookingRescheduled` 🆕 | `booking.reschedule_declined` | `booking` | The customer declined your new time; the original stands and they may cancel with a full refund. |
| *(always on)* 🆕 | `booking.reminder` | `booking` | The customer used their one reminder on this appointment. No preference silences it: it is capped at one per booking. |
| *(always on)* 🆕 | `booking.price_accepted` | `booking` | The customer accepted your proposed price. The booking is confirmed at it. |
| *(always on)* 🆕 | `booking.price_declined` | `booking` | The customer declined your proposed price. The current price stands. |
| `paymentReceivedPartial` | `payment.received.partial` | `payment` | A partial payment is received |
| `paymentReceivedFull` | `payment.received.full` | `payment` | A full payment is received |
| `storageAlert` | `storage.alert` | `storage` | Media storage crosses a threshold (80% / 90% / 100%). `aggregateId` is the vendor id. See [Storage](./storage.md). |
| `connectionUpdated` | `connection.request_received`, `connection.approved`, `connection.rejected`, `connection.reapproval_needed` | `connection` | An agency connection request/approval/rejection/reapproval-needed happens where the **agency** was the actor. See [Agency connections](./agency-connections.md). The symmetric agency-side events (fired when the **vendor** is the actor) are documented in [Agency Notifications — Events](../agency/notifications.md#events). |
| `payoutUpdates` | `payout.requested`, `payout.paid`, `payout.rejected` | `payout` | Your own payout request is created, paid, or rejected. `aggregateId` is the `PayoutRequest` id; `action.path` deep-links to `tickets/{ticketId}` — the request is tracked as a ticket, see [Earnings — Requesting a payout](./earnings.md#requesting-a-payout). |
| `shipmentRejected` | `shipment.rejected` | `order` | A delivery agency declined a shipment; its items move to `pending_agency_reassignment` and you must route them to another agency. `aggregateId` is the order id; `action.path` deep-links to `orders/{orderId}`. The specific reason + note are shown on the order's per-item delivery detail (see [Orders](./orders.md)), not in the notification text. |
| `planUpdates` | `plan.expiring`, `plan.expired` | `plan` | **Billing.** Your subscription plan is nearing expiry, or has expired (handed over to a queued plan, or downgraded to the free `starter` tier). `aggregateId` is the vendor id; `action.path` deep-links to `plans`. See [Billing](./billing.md). |
| `agencyStorageUpdates` | `storage.stock_request.received`, `storage.stock_request.approved`, `storage.stock_request.rejected` | `stock_request` | A **stock adjustment** on a SKU an agency warehouses for you: the agency proposed a quantity (yours to answer), or answered one you proposed. `aggregateId` is the `StockAdjustmentRequest` id; `action.path` deep-links to `stock-requests/{requestId}`. See [Stock requests](./stock-requests.md). Nothing fires for `withdrawn`. |
| `listingUpdates` 🆕 | `listing.approved`, `listing.rejected`, `listing.suspended`, `listing.resumed`, `listing.video_unavailable`, `listing.review_published` | `listing` | **Providers.** A service listing was approved, rejected, paused (out of credits, taken offline, over the plan), back live, lost its YouTube video, or got a published review. `aggregateId` is the listing id. Ungated until 2026-11-29; now muteable by the owner (O-19), and copied to staff holding `listings.manage` with "online & services". |
| `agencyStorageUpdates` | `storage.depot_changed`, `storage.product_suspended`, `storage.product_unsuspended` | `product` | Things your **storage agency did alone** to a product it warehouses: moved it to a different depot, or suspended / unsuspended it. There is nothing for you to approve — its warehouse layout and its rent are its own business — but a suspension takes the product **off the storefront**, and the agency's note is the only explanation you get. `aggregateId` is the product id; `action.path` deep-links to `products/{productId}`. See [Agency → Inventory](../agency/inventory.md). |

> [!IMPORTANT]
> **`storageAlert` and `agencyStorageUpdates` are unrelated despite sharing a word.** The
> first is your **media-file quota** (product images). The second is **product
> warehousing** — physical goods sitting in an agency's building. Label the two toggles
> distinctly.
>
> `storage.product_suspended` is the one to surface prominently: the product has stopped
> selling, and nothing else on the platform will tell you why.

### Delivery channels

| Channel value (`deliveredVia`) | Configurable | Requires verification |
|---|---|---|
| `in-app` | No (always present) | No |
| `push` | No (auto, when devices are registered) | No |
| `telegram` | Yes | Yes (active Telegram link) |
| `email` | Yes | Yes (verified email) |
| `whatsapp` | Yes | Yes (verified WhatsApp number) |

Priority when choosing the **secondary** channel: **telegram → email → whatsapp**. Only one secondary channel is ever used per notification, and it must be enabled **and** verified. On every channel the message includes a localized action button (e.g. "View order") deep-linking into the dashboard.

`push` is **not** a secondary channel and does **not** compete with the single-secondary-channel rule. It is an always-on **companion** to `in-app`: whenever the vendor has one or more registered devices (see [Push notifications (FCM)](#push-notifications-fcm)), every in-app notification is also pushed to those devices. `deliveredVia` includes `"push"` only when at least one device was targeted.

### Verifying a channel

The `*Verified` flags reflect account state, set by the relevant linking/verification flow (email verification, Telegram account linking, WhatsApp number linking). The notification-preferences endpoints do **not** verify channels — direct the vendor to the corresponding flow, then re-read preferences to see the updated `*Verified` value.

**Full linking flows and endpoints:** see [Linking Notification Channels](./notification-channels.md).

### Aggregate references (deeplinks)

Each notification carries `aggregateType` + `aggregateId` for frontend deeplinks: `order` / `booking` / `payment` → the respective entity; `storage` → the storage/usage screen with `aggregateId` = vendor id.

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
    "code": "VENDOR_NOTIFICATION_NOT_FOUND",
    "message": "Notification not found",
    "statusCode": 404,
    "category": "not_found"
  }
}
```

---

## ⭐ 2026-10-02 — COD limits and delivery-fee proposals

Two new preference keys, both default `true` (a row written before them reads as ON):
`preferences.codLimitUpdates` and `preferences.deliveryFeeProposals`. Both are accepted by
`PATCH /api/vendor/notification-preferences` and returned by the GET.

| Preference | `type` | `aggregateType` | When | `action.path` |
|---|---|---|---|---|
| `codLimitUpdates` | `shipment.cod_limit_held` | `order` | Auto-redirect did **not** dispatch one of the order's cash-on-delivery shipments because the agency is over its COD limit or over your own `maxCashPerAgency`. The message names the agency, the shipment's COD amount and which limit. For your **own** terms it quotes your cap and how much of your cash that agency already holds; for the **agency's** limit it quotes no figure (that total includes other vendors' cash). | `orders/{orderId}` — "Dispatch anyway" (`force: true`) and change-agency live there |
| `deliveryFeeProposals` | `delivery_fee_proposal.received` | `order` | The agency (or its agent) proposed a different delivery fee for one of the order's shipments. Pickup waits for your answer. Named after the **agency** even when its agent raised it. | `orders/{orderId}` (approve / reject) |
| `deliveryFeeProposals` | `delivery_fee_proposal.edited` | `order` | The pending figure changed (the agency or its agent edited it). Answer the new version. | `orders/{orderId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.withdrawn` | `order` | The proposal was withdrawn — by its author, or automatically because the shipment moved on. Nothing to answer. | `orders/{orderId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.agency_approved` | `order` | 🆕 2026-10-14 — the agency accepted the fee **you** proposed; it now applies. | `orders/{orderId}` |
| `deliveryFeeProposals` | `delivery_fee_proposal.agency_rejected` | `order` | 🆕 The agency declined the fee you proposed (with its optional note); the fee stays. | `orders/{orderId}` |

The vendor is **not** notified of its own approve / reject (it took the action).

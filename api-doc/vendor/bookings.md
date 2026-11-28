# Vendor Booking Management API

**Source changed 2026-09-09 (DOC-PROGRAM close-out § 6, item 2)** — the calendar view's day key
now groups in the **vendor's timezone** rather than the server's, and the response carries
`meta.timezone`. The two ⚠ boxes this page kept about that defect are gone; the fix is described in
[Calendar View](#calendar-view). Nothing else on this page changed.

**Verified against source on 2026-09-08** — R7 re-checked the nine routes (`modules/booking/routes/vendor-booking.routes.ts:23-86`), the payment enum (`models/booking.model.ts:159`), the transition map (`services/booking.service.ts:684-689`) and the refunding vs non-refunding cancel paths (`:377-386` vs `:709-746`). **One defect fixed:** the § summary at the end still described the calendar-view key as `YYYY-MM-DD` **(UTC)** — the exact claim the ⚠ box earlier on this page corrects. It is the server local day (`format(booking.startAt, ...)`, `:1017`).

**Verified against source on 2026-09-06** — every claim on this page was checked against
`jovi-mall/src/`, including the whole inherited defect list that `vendor-dash` carried for it
(DOC-PROGRAM § 24–26). Corrections are marked inline with ⚠ and a source citation.

Complete API reference for managing bookings in the multi-vendor ecommerce platform.

> **Booking system docs:** [Implementation guide](../booking-implementation-guide.md) · [Service product setup](./products.md#service-products) · [Availability rules](./availability-rules.md) · [Google Calendar](./calendar.md) · [Customer booking flow](../customer/bookings.md) · **Vendor booking management** (this doc)

> [!IMPORTANT]
> **Authentication Required**
> All endpoints require:
> - Bearer token in `Authorization` header
> - Vendor role
> - Vendor can only access their own bookings

---

## Table of Contents

- [List Bookings](#list-bookings)
- [Get Booking](#get-booking)
- [Calendar View](#calendar-view)
- [Update Booking Status](#update-booking-status)
- [Complete Booking (settle final price)](#complete-booking-settle-final-price)
- [Mark Cash Booking as Paid](#mark-cash-booking-as-paid)
- [Hold Any Time (shop rule)](#hold-any-time-shop-rule) 🆕
- [Reschedule Booking](#reschedule-booking) 🔴 proposes since 2026-10-26
- [Answer or withdraw a proposed time](#answer-or-withdraw-a-proposed-time) 🆕
- [Edit a booking's access details](#edit-a-bookings-access-details) 🆕
- [Propose a price](#propose-a-price) 🆕
- [Send a reminder](#send-a-reminder) 🆕
- [Cancel Booking](#cancel-booking)
- [Booking Status State Machine](#booking-status-state-machine)
- [Error Codes](#error-codes)

---

## List Bookings

```http
GET /api/vendor/bookings
```

List all bookings for the authenticated vendor with filtering and pagination.

**Query Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `status` | string | No | Filter by booking status: `pending`, `confirmed`, `completed`, `no-show`, `cancelled` |
| `paymentStatus` | string | No | Filter by payment state: `unpaid`, `pending`, `paid`, `disputed`, `failed`, `refund_pending`, `refunded` |
| `productId` | string | No | Filter by product (service) ID |
| `startDate` | ISO datetime | No | Bookings starting at or after this date |
| `endDate` | ISO datetime | No | Bookings starting at or before this date |
| `page` | number | No | Page number (default: `1`) |
| `limit` | number | No | Items per page (default: `20`, max: `100`) |

> [!NOTE]
> All filters use AND logic. `startDate`/`endDate` filter on the booking's `startAt` field.

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439011",
      "bookingNumber": "BKG-2026-000123",
      "productId": { "id": "507f1f77bcf86cd799439012", "title": "1-Hour Consultation", "type": "service" },
      "userId": { "_id": "507f1f77bcf86cd799439013", "login_email": "customer@example.com" },
      "vendorId": "507f1f77bcf86cd799439014",
      "startAt": "2026-02-05T10:00:00.000Z",
      "endAt": "2026-02-05T11:00:00.000Z",
      "status": "confirmed",
      "paymentStatus": "paid",
      "paymentMethod": "cash",
      "paidAt": "2026-02-05T09:30:00.000Z",
      "priceSnapshot": 50000,
      "currency": "XAF",
      "requiresPayment": true,
      "externalCalendarEventId": "abcd1234xyz"
    }
  ],
  "meta": { "total": 45, "page": 1, "limit": 20, "totalPages": 3 }
}
```

> [!WARNING]
> **The three identifiers in that block genuinely differ, and this is not a typo to tidy up.**
> The booking and the populated product answer to **`id`**; the populated user answers to
> **`_id`**. jovi-mall has no global mongoose `toJSON` plugin, so the key is decided per model by
> whether it is built on `BaseSchemaOptions` (`src/core/base.schema.ts`), which deletes `_id` and
> exposes the `id` virtual. `Booking` and `Product` are; `User` is not. Populating does not change
> this — each child is serialised by its own schema.

> [!NOTE]
> **`bookingNumber`** is the booking's human-readable handle — `BKG-2026-000123`, deliberately
> the same shape as an order's `ORD-2026-000123`, since a vendor reads both on one screen. It is
> generated at creation, is never editable, and there is no endpoint that sets it. It is what the
> vendor's "new booking" notification names, what the calendar event's description carries, and
> what a customer will quote on the phone — so show it wherever a booking is identified.
>
> **It is `null` on bookings created before the field existed**, and those are deliberately not
> backfilled (there is no production data; see `PRODUCTION-READINESS/PHASE-6-UNBUILT-SCOPE-PLAN.md`
> D-5). Render a fallback rather than an empty `#`.
>
> ⚠ **It is not a count.** The sequence is drawn before the booking row is written, so a booking
> that then fails burns its number — `BKG-2026-000042` does **not** mean "the 42nd booking of
> 2026". Do not derive a total from it. Use `id`, never `bookingNumber`, in a request path.

> [!NOTE]
> **`priceSnapshot`** is captured when the booking is created, computed by the backend from the service product's single default variant: `variant.price` is the base price per `serviceConfig.durationMinutes`, prorated by the booked slot duration, plus any peak-hours surcharge. On completion it can be recomputed from the actual elapsed duration — see [Complete Booking](#complete-booking-settle-final-price).

> [!IMPORTANT]
> **Every booking amount is whole XAF** (confirmed 2026-10-26): `priceSnapshot`,
> `settlement.finalPrice`, `settlement.balanceDue`, `settlement.balancePaid`,
> `settlement.creditDue`, and the `fixedPrice` you send to
> [Complete Booking](#complete-booking-settle-final-price). `5000` means **5 000 XAF**. XAF has
> no minor unit, so never divide or multiply by 100. The example above (`50000`) is 50 000 XAF.
> No notification, email, bot message, analytics figure or earnings row converts a booking
> amount either.

---

## Get Booking

```http
GET /api/vendor/bookings/:id
```

Retrieve a single booking by ID. Same shape as a list row (`id`, never `_id`; `productId` as
`{ id, title, type }`), plus:

- `userId` is `{ _id, login_email, login_phone }`. `login_phone` is on the **detail read only**
  (the list carries `{ _id, login_email }`). Show it as a tap-to-call number; it may be `null`.
- `metadata` — free-form, as booked. **`metadata.notes`** is the customer's note (trimmed, at
  most 500 characters, absent when they wrote none). Show it as "Customer note". It also
  appears in your Google Calendar event.
- `bookingNumber` (may be `null` on old bookings), `priceSnapshot`, `currency`, `status`,
  `paymentStatus`, `paymentMethod`, `paidAt`, `requiresPayment`, `settlement`,
  `cancelledReason`.
- 🆕 2026-10-26: `location`, `access`, `rescheduleProposal`. See
  [Edit a booking's access details](#edit-a-bookings-access-details) and
  [Reschedule Booking](#reschedule-booking).

These field names are what the vendor dashboard reads. They are a contract.

**Error Responses:**

- `404 BOOKING_NOT_FOUND`: Booking not found or doesn't belong to vendor

---

## Calendar View

```http
GET /api/vendor/bookings/calendar
```

Returns bookings grouped by date for calendar display. Single query, no N+1.

**Query Parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `startDate` | ISO datetime | **Yes** | Start of range (inclusive). Filters on the booking's `startAt`. |
| `endDate` | ISO datetime | **Yes** | End of range (inclusive, max 90 days from startDate). Filters on the booking's `startAt`. |

> [!NOTE]
> A booking is included when its **`startAt`** falls within `[startDate, endDate]`, regardless of when it ends. Results are grouped under the `YYYY-MM-DD` of each booking's `startAt`.
>
> **The day key is the vendor's own wall-clock day**, and the zone it was computed in comes back
> as **`meta.timezone`**. So `meta.timezone` is the one thing you need to re-derive a key from
> `startAt` and agree with the server: format the instant in that zone, not in UTC and not in the
> browser's zone.
>
> The zone is `Vendor.timezone` — the same one availability rules are authored in — falling back to
> `BOOKING_CONFIG.defaultTimezone` (`Africa/Douala`) only if the vendor lookup fails.
>
> ✅ **Fixed at source 2026-09-09, and `meta.timezone` is new with the fix.** Until then the key
> was `format(booking.startAt, 'yyyy-MM-dd')` — date-fns' `format`, which renders in the **process**
> timezone — under a source comment that said UTC. It was neither. A booking at `23:30Z` landed
> under the next day on a server running UTC+1, the grouping moved if the host's zone changed, and
> a client re-deriving the day in UTC disagreed with the key it had been given. This page carried
> that warning in two places from 2026-09-06; both are now this note.

**Response:**

```json
{
  "success": true,
  "data": [
    {
      "date": "2026-02-05",
      "bookings": [
        {
          "bookingId": "507f1f77bcf86cd799439011",
          "startAt": "2026-02-05T10:00:00.000Z",
          "endAt": "2026-02-05T11:00:00.000Z",
          "status": "confirmed",
          "paymentStatus": "paid",
          "productId": "507f1f77bcf86cd799439012",
          "productTitle": "1-Hour Consultation",
          "customerEmail": "customer@example.com",
          "externalCalendarEventId": "abcd1234xyz"
        }
      ]
    }
  ],
  "meta": { "timezone": "Africa/Douala" }
}
```

> `data` keeps its array shape — `meta` was added beside it rather than wrapping the array, so
> existing clients that read `data` are unaffected.

**Error Responses:**

- `400 VALIDATION_ERROR`: `startDate` or `endDate` missing/invalid, or range exceeds 90 days

---

## Update Booking Status

```http
PATCH /api/vendor/bookings/:id/status
```

Update booking status with automatic calendar synchronization.

**Request Body:**

```json
{ "status": "confirmed" }
```

**Valid Status Values:** `pending`, `confirmed`, `completed`, `no-show`, `cancelled`

> [!NOTE]
> **Automatic Calendar Sync**
>
> - **`pending` → `confirmed`**: Creates a Google Calendar event
> - **`confirmed` → `cancelled`**: Deletes the calendar event
> - **`confirmed` → `no-show`**: No calendar action (terminal state)
>
> Calendar sync errors are logged but never block the status update.

> ⚠ **`cancelled` on a PAID booking refunds nothing (2026-10-05).** It now **pauses the vendor's
> earnings** for the booking and opens a **high-priority refund ticket** for the platform team. To
> cancel a paid booking and refund the customer automatically, use
> `POST /api/vendor/bookings/:id/cancel` instead. See
> [FRONTEND-CHANGELOG-earnings-hold-and-pauses.md](./FRONTEND-CHANGELOG-earnings-hold-and-pauses.md).

**Error Responses:**

- `400 VALIDATION_ERROR`: Invalid `status` value
- `400 BOOKING_INVALID_STATUS_TRANSITION`: Transition not allowed by state machine
- `404 BOOKING_NOT_FOUND`: Booking not found

---

## Complete Booking (settle final price)

```http
POST /api/vendor/bookings/:id/complete
```

Mark a service appointment **completed** and settle its final price. The price is recomputed from the **actual elapsed duration** (the service variant's base price per `serviceConfig.durationMinutes`, prorated, plus any peak-hours surcharge), or taken as a flat `fixedPrice`. Transitions the booking `confirmed → completed` (the state machine still applies).

**Request Body** *(all optional; at most one pricing mode):*

| Field | Type | Notes |
|-------|------|-------|
| `actualEndAt` | string (ISO) | The time the service actually ended. Price is recomputed for `[startAt, actualEndAt]`. |
| `additionalMinutes` | number | Extra minutes beyond the booked end. Price is recomputed for the extended interval. |
| `fixedPrice` | number | A flat final price, regardless of duration. Cannot be combined with `actualEndAt`/`additionalMinutes`. |

Omitting all three settles at the originally booked duration.

**Response:**

```json
{
  "success": true,
  "data": {
    "booking": { "...": "...", "status": "completed" },
    "priceSnapshot": 5000,
    "finalPrice": 12500,
    "additionalAmountDue": 7500,
    "additionalAmountCharged": false,
    "additionalAmountNote": "Recorded only — not charged. Collect this from the customer directly.",
    "breakdown": { "basePrice": 12500, "peakHoursSurcharge": 0 }
  },
  "message": "Booking completed"
}
```

- `priceSnapshot` — the originally booked estimate.
- `finalPrice` — the recomputed (or flat) price; also recorded under `booking.metadata.completion`.
- `additionalAmountDue` — `max(0, finalPrice − amountPaid)`, where `amountPaid` is
  `priceSnapshot` when the booking is `paid` and **`0` otherwise**
  (`CompletionPricingService.ts:111-112`). **Compared against what was PAID, not what was
  quoted** — an unpaid booking owes the whole final price, not just the overrun.
- `additionalAmountCharged` — always `false`: the balance is requested, never charged automatically.
- `additionalAmountNote` — the sentence to show when a balance is outstanding, `null` otherwise.
- `breakdown` — present only when the price was recalculated.

> ⚠ **This list carried `additionalAmountDue` TWICE, with two different formulas, two lines
> apart** — `max(0, finalPrice − priceSnapshot)` and `max(0, finalPrice − amountPaid)` — until
> 2026-09-06. The second is right; the first is the pre-correction version that was left behind
> when the entry beneath it was fixed. Comparing against `priceSnapshot` **bills an unpaid
> customer only the overrun**, which is the bug `CompletionPricingService.ts:106-108` exists to
> explain: *"Comparing against `priceSnapshot` (as this used to) bills an unpaid customer…"*.
>
> ⚠ **`amountPaid` and `creditDue` were also listed here and are NOT on this response.** The
> controller returns exactly `booking`, `priceSnapshot`, `finalPrice`, `additionalAmountDue`,
> `additionalAmountCharged`, `additionalAmountNote` and `breakdown`
> (`vendor-booking.controller.ts:246-262`). Both values are computed internally and **persisted
> on `booking.settlement`** — read them from there (see the paragraph below), not from this
> payload.

The settled figures are persisted on `booking.settlement` (`finalPrice`, `balanceDue`, `balancePaid`, `creditDue`, `pricingMode`, `settledAt`), so an outstanding balance is queryable rather than buried in `metadata`.

**What happens next.** When `additionalAmountDue > 0` the customer receives a `booking.balance.due` notification explaining why more is owed, with a link to pay it. The platform does **not** charge them automatically — they agreed to the quoted price, not to whatever is settled afterwards. Settle it one of two ways:

- The customer pays online: `POST /api/customer/bookings/:id/pay-balance`.
- You take it in cash and record it: `POST /api/vendor/bookings/:id/settle-balance` (below).

> `creditDue` (settling *below* what the customer paid) is surfaced but **not refunded automatically** — that is usually a goodwill discount you intend to hand back yourself. Use the refund flow if you want the platform to return it.

---

## Settle Balance in Cash

```http
POST /api/vendor/bookings/:id/settle-balance
```

Record that the outstanding completion balance was collected in cash, on the day. A service business usually takes an overrun at the counter rather than chasing an online payment; without this the balance sits open forever on a booking you consider finished.

**Request Body** (optional):

```json
{ "amount": 3000 }
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `amount` | number | No | Partial settlement. Omit to settle the whole outstanding balance. Over-declaring is clamped to what is owed. |

**Response:**

```json
{
  "success": true,
  "data": {
    "bookingId": "507f1f77bcf86cd799439011",
    "balanceDue": 7500,
    "balancePaid": 7500,
    "outstanding": 0,
    "balancePaymentMethod": "cash"
  },
  "message": "Balance settled in cash"
}
```

The extra is split into platform commission + your net exactly as the original payment is, and matures immediately (the appointment is already complete).

**Error Responses:**

- `404 BOOKING_NOT_FOUND`
- `409 BOOKING_NOT_COMPLETED`: the booking has not been settled yet
- `400 BOOKING_NO_BALANCE_DUE`
- `409 BOOKING_BALANCE_ALREADY_SETTLED`

> Distinct from `PATCH /:id/payment-status`, which settles the **original** price of an unpaid cash booking. This one settles the **completion balance** on a booking that was already paid.

**Error Responses:**

- `400 VALIDATION_ERROR`: Invalid body, or `actualEndAt` not after the booking start
- `400 BOOKING_INVALID_STATUS_TRANSITION`: Booking is not `confirmed` (only confirmed bookings complete)
- `404 BOOKING_NOT_FOUND`: Booking not found

---

## Mark Cash Booking as Paid

```http
PATCH /api/vendor/bookings/:id/payment-status
```

Manually mark a cash booking as paid. Updates calendar color automatically.

**Rules:**
- Booking `paymentMethod` must be `cash` or unset
- `paymentStatus` must not already be `paid`
- `requiresPayment` must be `true`

**Request Body:** *(none required)*

**Response:**

```json
{
  "success": true,
  "data": {
    "bookingId": "507f1f77bcf86cd799439011",
    "paymentStatus": "paid",
    "paymentMethod": "cash",
    "paidAt": "2026-02-05T09:30:00.000Z"
  },
  "message": "Booking marked as paid"
}
```

**Error Responses:**

- `400 BOOKING_PAYMENT_NOT_REQUIRED`: Booking's `requiresPayment` is `false`
- `400 BOOKING_INVALID_PAYMENT_METHOD`: Booking has a non-cash payment method
- `409 BOOKING_ALREADY_PAID`: Booking is already marked as paid
- `404 BOOKING_NOT_FOUND`: Booking not found

---

## Hold Any Time (shop rule)

```http
POST /api/vendor/bookings/:id/slot-hold
```

> 🆕 **NEW, 2026-09-20. Nothing on this page changed with it.** This is an additional route; the
> reschedule below, its request, its response and its refusals are all exactly as they were. If
> you are syncing a copy of this file, take this section and the two 🆕 lines in **Reschedule
> Booking** — nothing else here is a change.

**What it is for, in plain words.** A shop may agree a time with a customer that is outside its
published opening hours — a regular who can only come at 7pm, or a day the shop has rearranged —
as long as the appointment keeps the length it was booked for. Moving an appointment needs the
new time to be *held* first, and the ordinary hold route only offers times inside opening hours.
So this route is the shop's own hold: it takes the time under the shop's rule instead, and the
reschedule then accepts it.

**Who may call it.** A signed-in **vendor**, for **their own** booking. Anyone else is refused:
no token is `401 AUTH_MISSING_TOKEN`, any other role (a customer, an agent) is
`403 AUTH_ROLE_NOT_FOUND`, and another shop's booking id is `404 BOOKING_NOT_FOUND` — the same
answer as a booking that does not exist, so nobody can discover other shops' bookings by probing.

**Eligibility:** only `pending` or `confirmed` bookings, exactly as the reschedule requires.

**Path parameter**

| Name | Type | Description |
|---|---|---|
| `id` | string (ObjectId) | The booking you are about to move. The hold is for *this* appointment — its length is the rule. |

**Request Body**

| Field | Type | Required | Description |
|---|---|---|---|
| `slotId` | string | one of the two | The time you want to hold, as `slot_{startMs}_{endMs}_{hash}` — epoch **milliseconds**. For a time inside opening hours, pass back exactly what `GET /availability` returned. For a time outside them there is nothing to pass back, so build the id from the two instants and any trailing segment (the server reads only the two numbers). |
| `slotIds` | string[] | one of the two | 🆕 2026-10-27. **A run of consecutive slots**, for an appointment that spans several (the customer booked 2 × 1 h, say). Each slot must start where the previous one ends, at most `BOOKING_MAX_SLOTS_PER_BOOKING` (default 8). Each slot is held under its own id. Send `slotId` **or** `slotIds`, never both. |

```json
{ "slotId": "slot_1771426800000_1771430400000_shop" }
```

```json
{ "slotIds": ["slot_1771426800000_1771430400000_a1b2c3d4", "slot_1771430400000_1771434000000_e5f6a7b8"] }
```

> ⚠ **The field is `slotId` here and `newSlotId` on the reschedule.** The hold names the time you
> are taking; the reschedule names the time you are moving to. Sending the wrong name returns
> `400 VALIDATION_ERROR` naming the field.

**Success Response** — `200 OK`

```json
{
  "success": true,
  "data": {
    "held": true,
    "slotId": "slot_1771426800000_1771430400000_shop",
    "slotIds": ["slot_1771426800000_1771430400000_shop"],
    "startAt": "2026-02-18T18:00:00.000Z",
    "endAt": "2026-02-18T19:00:00.000Z",
    "expiresAt": "2026-02-18T14:15:00.000Z"
  },
  "message": "Slot held"
}
```

`expiresAt` is **15 minutes** after the hold was taken. `startAt` / `endAt` are the instants the
server read out of the slot id — render those, rather than re-parsing the id yourself. For a run,
`startAt` / `endAt` cover the whole run, `slotIds` echoes the ids held, and `slotId` is the id of
the whole interval (🆕 2026-10-27; for one slot, `slotIds` is that one id).

**Refusals** — each one, with the sentence to show

| Status | `code` | `details.reason` | What happened | Sentence to show |
|---|---|---|---|---|
| 400 | `VALIDATION_ERROR` | — | `slotId` / `slotIds` missing or empty, or both sent | "Choose a time first." |
| 400 | `BOOKING_INVALID_SLOT_ID` | — | The slot id is not `slot_{ms}_{ms}_…` | "That time could not be read. Pick it again." |
| 400 | `BOOKING_INVALID_SLOT_ID` | `inverted` | The end is before the start | "That time ends before it starts." |
| 400 | `BOOKING_INVALID_SLOT_ID` | `not_contiguous` | 🆕 The slots of `slotIds` leave a gap, overlap or are out of order | "Pick times that follow each other." |
| 400 | `BOOKING_INVALID_SLOT_ID` | `slot_count` | 🆕 More slots than `BOOKING_MAX_SLOTS_PER_BOOKING` | "That is too many times for one appointment." |
| 422 | `BOOKING_MULTI_SLOT_NOT_SUPPORTED` | — | 🆕 `slotIds` with several slots on a class / group service | "A class is moved one session at a time." |
| 400 | `BOOKING_INVALID_SLOT_ID` | `length_changed` | Not the appointment's length | "Keep the same length as the original appointment — 1 hour." |
| 400 | `BOOKING_INVALID_SLOT_ID` | `not_future` | The time has already passed | "Choose a time in the future." |
| 409 | `BOOKING_SLOT_UNAVAILABLE` | — | Another appointment already occupies it | "That time is no longer free. Please choose another." |
| 409 | `BOOKING_SLOT_LOCKED` | — | Somebody else is holding it (for a run: any one slot of it — `details.slotId` names which; nothing of the run stays held) | "Someone is booking that time. Try again in a few minutes." |
| 409 | `BOOKING_NOT_RESCHEDULABLE` | — | The booking is cancelled, completed or a no-show | "This appointment can no longer be moved." |
| 404 | `BOOKING_NOT_FOUND` | — | Not your booking, or no such booking | "That appointment was not found." |
| 403 | `AUTH_ROLE_NOT_FOUND` | — | Signed in, but not as a shop | "Sign in as your shop to change appointments." |
| 401 | `AUTH_MISSING_TOKEN` | — | Not signed in | "Sign in to continue." |

The `message` in the envelope is the server's own English; `details.reason` is what the screen
should branch on, because it is stable and the 400s share one code.

**Three rules, and one that is deliberately absent.** The length must match the appointment being
moved; the start must be in the future; the time must not already be sold (single-appointment
services only). Published opening hours are **not** consulted — that is the entire point of this
route. For a **class or group** service, seats are *not* counted here: capacity is checked when
the move actually happens, so a hold is never a promise of a seat.

**The two calls, in order**

```
1. POST /api/vendor/bookings/:id/slot-hold      { "slotId": "slot_…" }      → 200, expiresAt
2. PATCH /api/vendor/bookings/:id/reschedule    { "newSlotId": "slot_…" }   → 200, the booking

   — or, for an appointment spanning several slots (🆕 2026-10-27):
1. POST /api/vendor/bookings/:id/slot-hold      { "slotIds": ["slot_…", "slot_…"] }
2. PATCH /api/vendor/bookings/:id/reschedule    { "newSlotIds": ["slot_…", "slot_…"] }
```

Use the same slot id (or the same list, in the same order) in both. Call the second within the 15
minutes; it re-applies the same rules, so a hold never lets through a move that would be refused.

> [!IMPORTANT]
> **If the hold succeeds and the move then fails**, the time is still held by you, for the rest of
> the 15 minutes. Three ways out, and the first is usually right:
>
> 1. **Fix and retry the move** — the hold is still yours, so `PATCH …/reschedule` again with the
>    same `slotId`. Nothing needs re-holding.
> 2. **Give the time back**, if the shop changed its mind:
>    `POST /api/products/:productId/slots/:slotId/unlock` — the same route a customer's screen
>    uses, and it releases only a hold you took. The `productId` is the booking's product
>    (`booking.productId`).
> 3. **Do nothing.** The hold expires by itself 15 minutes after it was taken, and the time is
>    free again. Nothing is booked and no customer is told anything: a hold is invisible to them.
>
> There is deliberately no "release" route of its own here — one way to give a time back is
> enough, and it already exists.

---

## Reschedule Booking

```http
PATCH /api/vendor/bookings/:id/reschedule
```

> [!IMPORTANT]
> 🔴 **Since 2026-10-26 this PROPOSES a new time; it no longer moves the booking** (owner
> decision D-9). The customer accepts or declines. Until they answer, the booking keeps its time
> (`startAt`/`endAt` unchanged) and the response's `rescheduleProposal` reads
> `{ status: "open", proposedBy: "vendor", startAt, endAt, previousStartAt, expiresAt, … }`.
> The proposed time is held, so nobody else can book it. With no answer by `expiresAt` (the
> original start, or the proposed start if earlier) the original time stands. Show
> "Waiting for the customer" while the proposal is `open`, and withdraw it with
> [`DELETE …/reschedule-proposal`](#answer-or-withdraw-a-proposed-time).
>
> If the customer **declines**, they may cancel with a **full refund whatever your cancellation
> policy says**, with the refund fees charged to the shop. You are notified either way
> (`booking.reschedule_accepted` / `booking.reschedule_declined`).
>
> A second proposal while one is open → `409 BOOKING_PROPOSAL_PENDING`.

Proposes a new time slot for the booking. The Google Calendar event moves only when the customer accepts.

> [!IMPORTANT]
> **Slot Lock Required**
>
> Hold the new slot first, signed in as the shop, then call this endpoint within the hold's 15
> minutes. The hold belongs to whoever is signed in; nobody sends an owner id, on either call.
> Two routes take a hold, and which one you use depends on the time:
>
> - **inside** the shop's published hours — `POST /api/products/:productId/slots/:slotId/lock`,
>   the same route a customer uses. Unchanged.
> - **outside** them — 🆕 [`POST /api/vendor/bookings/:id/slot-hold`](#hold-any-time-shop-rule)
>   above. Before 2026-09-20 there was no such route, so an out-of-hours move could not be held
>   and therefore could not be made at all.
>
> 🆕 **One rule is new on this endpoint too: a shop can no longer move an appointment into the
> past** (`400 BOOKING_INVALID_SLOT_ID`, `details.reason: "not_future"`). It was previously
> accepted, which silently rewrote history for a customer who had already been.
>
> ⚠ **Fixed 2026-09-19. Nothing changes for the caller.** The request, the response and the
> two-call sequence are exactly as before, so a client built from this page has nothing to
> update. What changed is server-side: this line used to say "the `vendorId` is used as the
> `lockOwnerId`", and the server did exactly that, while the lock route records the hold under
> the signed-in *user*, which is a different id. The two never matched, so **this endpoint refused
> every call from 2026-02-23 to 2026-09-19**: `403 BOOKING_UNAUTHORIZED` on a single-seat
> service, `409 BOOKING_SLOT_NOT_LOCKED` on a class. The hold is now checked under the signed-in
> user, and the booking is still found by the shop's vendor id, so one shop cannot move
> another's booking even while holding the slot (`404 BOOKING_NOT_FOUND`).

**Eligibility:** Only `pending` or `confirmed` bookings can be rescheduled.

**Request Body:** `newSlotId` **or** `newSlotIds`, never both.

```json
{ "newSlotId": "slot_1739365200000_1739372400000_a1b2c3d4" }
```

> [!IMPORTANT]
> 🆕 **2026-10-27 — appointments that span several slots can be moved.** A customer may book
> several consecutive slots as one appointment (2 × 1 h = a 2-hour booking). No single slot from
> `GET /availability` has that length, so until this date every move of such a booking failed
> `400 BOOKING_INVALID_SLOT_ID` / `length_changed`. Now send the run:
>
> ```json
> { "newSlotIds": ["slot_1739365200000_1739368800000_a1b2c3d4", "slot_1739368800000_1739372400000_e5f6a7b8"] }
> ```
>
> - **How many slots:** `(booking.endAt − booking.startAt) ÷ (slot.end − slot.start)` of any slot
>   `GET /availability` returns (each is one `durationMinutes` long). One
>   → keep sending `newSlotId`. More than one → pick that many **consecutive** slots and send
>   `newSlotIds`, in time order.
> - **Hold each one first**, signed in as the shop: inside opening hours, the storefront lock
>   route once per slot; anywhere, `POST …/slot-hold` with the same `slotIds` (one call).
> - The run must have **no gap** (`400 … not_contiguous`) and the **same total length** as the
>   appointment (`400 … length_changed`). A class / group service is always one slot
>   (`422 BOOKING_MULTI_SLOT_NOT_SUPPORTED`).
> - It is still a **proposal** the customer accepts or declines; `rescheduleProposal.startAt` /
>   `endAt` cover the whole run.

> ⚠ **The example here read `slot-2026-02-10T14:00:00Z-60` until 2026-09-06 — that shape does
> not exist.** A slot id is `slot_{startMs}_{endMs}_{hash}`, built at
> `slot-generator.service.ts:48` as `` `slot_${start.getTime()}_${end.getTime()}_${hash}` ``.
> It is **opaque**: pass back exactly what `GET /availability` returned and never construct or
> mutate one. [customer/bookings.md](../customer/bookings.md#get-available-slots) had this right the
> whole time, so where the two pages disagreed, that one was correct.
>
> ⚠ Note the *source's own docstring* one line above the code says `slot_{startISO}_{endISO}`,
> which is also wrong — `getTime()` yields epoch milliseconds, not ISO. Do not take the
> comment as the contract; the template literal is.

**Error Responses:**

- `400 VALIDATION_ERROR`: neither `newSlotId` nor `newSlotIds`, or both
- `400 BOOKING_INVALID_SLOT_ID` (`details.reason`): `length_changed` (not the appointment's length), `not_contiguous` (🆕 a run with a gap), `slot_count` (🆕 too many slots), `not_future`, `inverted`
- `422 BOOKING_MULTI_SLOT_NOT_SUPPORTED`: 🆕 a run of several slots on a class / group service
- `404 BOOKING_NOT_FOUND`: Booking not found
- `409 BOOKING_NOT_RESCHEDULABLE`: Booking status doesn't allow rescheduling (must be `pending` or `confirmed`)
- `409 BOOKING_SLOT_NOT_LOCKED`: New slot is not locked, or the lock has expired
- `403 BOOKING_UNAUTHORIZED`: New slot is locked by a different owner
- `409 BOOKING_ALREADY_CANCELLED`: Booking is already cancelled
- ~~`500 BOOKING_CALENDAR_SYNC_FAILED`: Calendar event update failed~~ — **never sent.** Calendar mirroring is best-effort on every path; the throw was removed when it became so (`booking.service.ts:515`), and no site anywhere raises this code. A reschedule whose Google event fails to update returns `200` and logs.
- `409 BOOKING_PROPOSAL_PENDING`: a proposed time is already waiting for an answer on this booking
- `409 BOOKING_SLOT_UNAVAILABLE` / `409 BOOKING_SLOT_FULL`: the time is taken (another booking, or another open proposal, holds it)

---

## Propose a price

🆕 2026-11-03, `manual` services only. See [the changelog](./FRONTEND-CHANGELOG-booking-price-proposal.md).

```http
POST   /api/vendor/bookings/:id/price-proposal    { "price": 7000 }
DELETE /api/vendor/bookings/:id/price-proposal
```

On a `pending` booking only, and always above what the customer booked at (`pricing.originalPrice`). The customer accepts or declines, and accepting confirms the booking at that price. While a proposal is open, confirming is refused (`409 BOOKING_PRICE_PROPOSAL_OPEN`). After a decline the vendor may propose again, confirm at the current price, or cancel. The list and the detail carry a `pricing` block.

`PATCH /:id/reschedule` and `POST /:id/reschedule-proposal/accept` accept an optional `price` too, never below `pricing.originalPrice`. The customer then answers the time and the price together. If the price falls below what they paid, the difference is refunded automatically with the fees on the vendor.

At completion, `fixedPrice` is refused on a manual service (`422 BOOKING_PRICE_LOCKED`). Extra time still adds its own cost on top of the agreed price.

---

## Answer or withdraw a proposed time

🆕 2026-10-26 (owner decisions D-8, D-9).

```http
POST   /api/vendor/bookings/:id/reschedule-proposal/accept
POST   /api/vendor/bookings/:id/reschedule-proposal/decline
DELETE /api/vendor/bookings/:id/reschedule-proposal
```

- **accept / decline** answer a **customer's** request for a new time. A customer's request only
  exists on a service in `manual` mode, which you approve by hand. On `calendar` and `capacity`
  services a customer's move applies at once and you are notified (`booking.rescheduled`).
  Accept moves the booking (calendar mirrored); decline keeps the original time.
- **DELETE** withdraws **your own** proposal while it is still `open`.

Every response is the booking. `rescheduleProposal.status` becomes `accepted` · `declined` ·
`withdrawn` (`lapsed` once an open one passes `expiresAt` unanswered).

| Error | When |
|---|---|
| `404 BOOKING_PROPOSAL_NOT_FOUND` | nothing open on this booking, or it lapsed (`details.status`) |
| `403 BOOKING_PROPOSAL_NOT_YOURS` | answering your own proposal, or withdrawing the customer's |
| `409 BOOKING_SLOT_UNAVAILABLE` / `BOOKING_SLOT_FULL` | on accept, if the time stopped being free |

---

## Edit a booking's access details

🆕 2026-10-26 (owner decision D-5).

```http
PATCH /api/vendor/bookings/:id/access
```

```json
{ "meetingUrl": "https://meet.google.com/abc-defg-hij", "instructions": "Ring the second bell", "revealMinutesBefore": 30 }
```

Changes **this booking only**: useful when your meeting tool makes a different link for every
session. The service's defaults (`serviceConfig.access`, see [variants.md](./variants.md)) are not
touched. Every field is optional, but at least one is required. `null` or `""` clears a text field.
`meetingUrl` must be `https://`, max 500 characters. `instructions` is plain text, max 2 000.
`revealMinutesBefore` is 0–1440.

The customer sees the link and instructions **only from `revealMinutesBefore` minutes before the
start until one hour after the end, and only when the booking is confirmed AND paid** (online, or
cash you marked as paid). Before that, they are **not sent** to the customer's app at all. Your
own reads (`GET /api/vendor/bookings/:id`) always carry `access` and `location` in full.

`409 BOOKING_ACCESS_NOT_EDITABLE` on a cancelled, completed or no-show booking.

---

## Send a reminder

🆕 2026-11-03. The shop's **one** reminder to the customer for this appointment. The customer has one of their own for the shop, and the two are independent.

```http
POST /api/vendor/bookings/:id/reminder
```

No body: the platform writes the message. Answers `{ data: { reminder: { canSend, sentAt, receivedAt } } }`.

`GET /api/vendor/bookings` and `GET /api/vendor/bookings/:id` carry the same `reminder` block, so show the button from `canSend`. `sentAt` is when the shop sent theirs, `receivedAt` when the customer sent theirs. A customer's reminder reaches the shop as the notification type `booking.reminder`.

It is separate from the automatic reminder customers get ~24 hours before, which neither spends it nor is limited by it. A later time does not give another one.

| Refusal | When |
|---|---|
| `409 BOOKING_REMINDER_ALREADY_SENT` | Already used. `details.sentAt` says when |
| `409 BOOKING_REMINDER_NOT_APPLICABLE` | Not `confirmed`, already started, or no customer account to notify |

See [the changelog](./FRONTEND-CHANGELOG-booking-reminder.md).

---

## Cancel Booking

```http
POST /api/vendor/bookings/:id/cancel
```

Cancel a booking with an optional reason. Deletes the calendar event and emits a cancellation event.

> **Cancelling a PAID booking refunds the customer.** Where the gateway supports it the money is returned automatically and `paymentStatus` becomes `refunded`. Otherwise — cash, and My-CoolPay, whose API has no refund endpoint — `paymentStatus` becomes `refund_pending` and a HIGH-importance support ticket is raised for manual payout. Your escrowed earnings for the booking are reversed in **both** cases: you are not paid for a service that was cancelled.
>
> A refund problem never blocks the cancellation — the appointment is released regardless.

**Request Body:**

```json
{ "reason": "Vendor unavailable due to illness" }
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `reason` | string (max 500) | No | Cancellation reason for audit trail |

**Response:**

```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439011",
    "status": "cancelled",
    "cancelledAt": "2026-02-05T09:00:00.000Z",
    "cancelledReason": "Vendor unavailable due to illness"
  },
  "message": "Booking cancelled"
}
```

**Error Responses:**

- `404 BOOKING_NOT_FOUND`: Booking not found
- `409 BOOKING_ALREADY_CANCELLED`: Booking is already cancelled
- `409 BOOKING_TERMINAL_STATE`: Booking is `completed` or `no-show` and cannot be cancelled

---

## Booking Status State Machine

```mermaid
stateDiagram-v2
    [*] --> pending: New Booking
    pending --> confirmed: Vendor Accepts
    pending --> cancelled: Vendor Cancels
    confirmed --> completed: Service Delivered
    confirmed --> no-show: Customer No-Show
    confirmed --> cancelled: Vendor Cancels
    completed --> [*]: Terminal State
    no-show --> [*]: Terminal State
    cancelled --> [*]: Terminal State
```

**Allowed Transitions:**

| From State | To States |
|------------|-----------|
| `pending` | `confirmed`, `cancelled` |
| `confirmed` | `completed`, `cancelled`, `no-show` |
| `completed` | *(none — terminal)* |
| `no-show` | *(none — terminal)* |
| `cancelled` | *(none — terminal)* |

---

## Error Codes

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `VALIDATION_ERROR` | 400 | Request body/query validation failed (`details.fields` lists offending fields) |
| `BOOKING_NOT_FOUND` | 404 | Booking not found or doesn't belong to vendor |
| `BOOKING_INVALID_STATUS_TRANSITION` | 400 | Status transition not allowed by the state machine |
| `BOOKING_NOT_RESCHEDULABLE` | 409 | Booking is not `pending`/`confirmed`, so it cannot be rescheduled |
| `BOOKING_PRICE_BELOW_FLOOR` | 422 | Under what the customer booked at. `details.minimum` is the floor |
| `BOOKING_PRICE_NOT_PROPOSABLE` | 409 | `details.reason`: `not_manual` · `free` · `not_pending` · `started` · `proposal_open` · `payment_state` |
| `BOOKING_PRICE_PROPOSAL_NOT_FOUND` | 404 | No proposed price is open |
| `BOOKING_PRICE_PROPOSAL_OPEN` | 409 | Withdraw the proposed price before confirming |
| `BOOKING_PRICE_LOCKED` | 422 | A typed price at completion on a manual service |
| `BOOKING_REMINDER_ALREADY_SENT` | 409 | The shop already sent its one reminder for this booking |
| `BOOKING_REMINDER_NOT_APPLICABLE` | 409 | Not confirmed, already started, or no customer account to notify |
| `BOOKING_SLOT_FULL` | 409 | Capacity-mode slot is full (`maxBookings` reached) — surfaced on the customer book endpoint |
| `BOOKING_PAYMENT_NOT_REQUIRED` | 400 | `requiresPayment` is `false`, so it cannot be marked paid |
| `BOOKING_INVALID_PAYMENT_METHOD` | 400 | Booking has a non-cash payment method |
| `BOOKING_ALREADY_PAID` | 409 | Booking is already marked as paid |
| `BOOKING_ALREADY_CANCELLED` | 409 | Booking is already cancelled |
| `BOOKING_TERMINAL_STATE` | 409 | Booking is `completed`/`no-show` and cannot be cancelled |
| `BOOKING_SLOT_NOT_LOCKED` | 409 | New slot is not locked, or the lock expired (reschedule) |
| `BOOKING_UNAUTHORIZED` | 403 | New slot is locked by a different owner (reschedule) |
| `BOOKING_INVALID_SLOT_ID` | 400 | The slot id could not be read, or breaks the shop rule — `details.reason` is `inverted`, `length_changed` or `not_future` (hold and reschedule) |
| `BOOKING_SLOT_UNAVAILABLE` | 409 | Another appointment already occupies that time (hold and reschedule) |
| `BOOKING_SLOT_LOCKED` | 409 | Somebody else is holding that time right now (hold) |
| `AUTH_ROLE_NOT_FOUND` | 403 | Signed in, but not as a shop — `details.required` lists the roles allowed |
| `AUTH_MISSING_TOKEN` | 401 | Not signed in |
| ~~`BOOKING_CALENDAR_SYNC_FAILED`~~ | ~~500~~ | **UNREACHABLE** — registered, given a default message, and raised by nothing. Calendar sync never fails a request |
| `INTERNAL_SERVER_ERROR` | 500 | Unexpected server error |

**Error Response Format:**

```json
{
  "success": false,
  "requestId": "3f8a1c74-9b2e-4d10-8c55-6a0f2b7e19dd",
  "error": {
    "code": "BOOKING_INVALID_SLOT_ID",
    "message": "A rescheduled appointment must keep its original length.",
    "statusCode": 400,
    "category": "validation",
    "details": { "slotId": "slot_1771426800000_1771434000000_shop", "reason": "length_changed" }
  }
}
```

> 🔴 **Corrected 2026-09-20.** The example here showed `VALIDATION_ERROR` with
> `"statusCode": 500` and `"category": "internal"` — three fields that cannot occur together, and
> a misleading one to build a screen from. `category` is **derived from the status**: 400
> `validation`, 403 `authorization`, 404 `not_found`, 409 `conflict`, 5xx `internal`. On a 5xx the
> `message` is replaced with a generic one and `details` is dropped entirely, in every
> environment — so never rely on either for a 500. `details` survives on the 4xx codes this page
> lists.

---

## Payment disputes (card bookings)

Online card bookings (Stripe) can be disputed by the customer. The backend reacts
automatically; the dashboard just needs to render the new `paymentStatus`:

- **Dispute opened** → `paymentStatus` becomes **`disputed`** (payment is undecided).
  Show it distinctly (the calendar event is also recoloured to orange `[DISPUTED]`).
- **Dispute won** → `paymentStatus` returns to `paid`.
- **Dispute lost** (or full refund) → `paymentStatus` becomes `refunded`, the booking
  `status` becomes `cancelled` (with `cancelledReason`), and vendor earnings are reversed.

No vendor action is required or possible on a disputed booking — resolution is driven by
Stripe. Just add `disputed` to your payment-status badges/filters and treat a
`disputed → refunded`/`cancelled` booking as closed.

---

## Implementation Notes

1. **Vendor Ownership**: All operations enforce ownership via `vendorId` from auth token
2. **Soft Delete**: Bookings respect `deletedAt` (soft delete pattern)
3. **Calendar Sync**: Non-blocking — failures are logged but never break API responses
4. **State Machine**: Enforced at service layer; invalid transitions return structured errors
5. **Cash Payments**: `paidAt` is persisted when a cash booking is manually marked as paid
6. **Calendar View**: Returns bookings grouped by `YYYY-MM-DD` in **the vendor's own timezone**, max 90-day range. The zone comes back as `meta.timezone` — use it if you re-derive a day from `startAt`, or just group by the `date` key you were given. ⚠ **This line said "(UTC)" until 2026-09-08 and "server's local day" until 2026-09-09**; it was the server's local day, and that is now fixed at source rather than documented
7. **Reschedule**: Requires the vendor to hold a slot lock via the existing slot-locking mechanism
8. **Capacity bookings**: For service products with `serviceConfig.bookingMode: "capacity"`, multiple customers book the same slot (up to `maxBookings`). All seats for a slot share **one** Google Calendar event titled `[x/N] <Product>`, updated as seats fill. Each seat is a separate booking row, visible here and in the calendar view; cancelling one frees a seat. Per-seat payment/status is tracked per booking as usual.

   **The shared event is maintained rather than moved or deleted, and both halves of that were wrong until 2026-09-06.**

   - **Rescheduling one seat** re-renders TWO events — the class it left, one seat lighter, and
     the class it joined. It does not move the shared event, which would have dragged every
     other attendee to the mover's new time. (Before this date a capacity booking could not be
     rescheduled at all: it always failed with `409 BOOKING_SLOT_NOT_LOCKED` — KI-1.)
   - **Cancelling one seat** re-renders the event at the new count and deletes it only when the
     LAST seat goes. It previously called `deleteEvent` outright, so one attendee dropping out
     removed the whole class from your calendar. All three cancellation paths (customer cancel,
     your cancel, and a `confirmed → cancelled` status change) are fixed.
   - A move into a **full** class is refused with `409 BOOKING_SLOT_FULL`; a class with seats
     free accepts it, even with other attendees already in it.

   Calendar sync stays best-effort throughout — a Google outage never rejects or loses a move.

---

## Team members limited to locations (2026-11-27, TEAM-ACCOUNTS-PLAN WP-6)

Bookings belong to the **"online & services"** location. A team member the owner limited to
locations WITHOUT "online & services" gets an empty `GET /api/vendor/bookings` page, an empty
calendar, and `404 BOOKING_NOT_FOUND` on any booking. The same rule covers provider listings
(`/api/vendor/listings`: empty list, `404 LISTING_NOT_FOUND`) and leads (`/api/vendor/leads`:
empty list, `404 LISTING_LEAD_NOT_FOUND`). Listing settings are a shop setting and are not
limited. The owner is unaffected.

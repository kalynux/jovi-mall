# Vendor Customer Management API

**Verified against source on 2026-09-08** — R7 re-checked the eight routes (`modules/vendor/routes.ts:340-358`) against the live route dump, and the data-model note — the list is backed by the first-class `vendor_customers` collection (`core/database/collections.ts:336`) and flags live on the vendor settings document (`service/vendor-customer.service.ts:30`). No defects found.

**Verified against source on 2026-09-06** — every claim on this page was checked against
`jovi-mall/src/`, including the whole inherited defect list that `vendor-dash` carried for it
(DOC-PROGRAM § 24–28). Corrections are marked inline with ⚠ and a source citation.

API reference for the vendor dashboard **Customer Management** tab.

It covers four areas:

1. **Customer flags** — vendor-defined, customizable color-coded tags/groups.
2. **Customers** — the list of customers who have ordered from the vendor, with stats, name override, and flag assignment.
3. **Customer orders** — viewing a single customer's orders (reuses the existing orders endpoint).
4. **Refunds** — checking refund eligibility and actioning a refund on an order.

> **Data model note:** the customer list is backed by a first-class `vendor_customers`
> relation (the source of truth), not derived ad-hoc from orders. A relation row is
> created automatically the first time a customer orders, and order stats
> (`orderCount`, `totalSpent`, `lastOrderAt`) are denormalized onto it for sorting.
> The detail endpoint recomputes those stats live from the orders collection. Customer
> flags are stored under the vendor's settings document (`vendor_settings.customer_flags`).

---

## Conventions

- **Base path:** all routes are mounted under `/api/vendor`.
- **Auth:** every route requires a vendor session. Send the access token:
  `Authorization: Bearer <token>`
  The server derives the vendor from the token; you never pass a `vendorId`.
- **Roles:** the caller must have the `vendor` role (enforced by middleware).
- **Content type:** request bodies are JSON (`Content-Type: application/json`).
- **IDs:** all `:id` path params and id fields are 24-char hex MongoDB ObjectIds.
- **Money:** `totalSpent`, `amount`, `maxRefundable`, etc. are numbers in the order's
  currency (e.g. `XAF`). No implicit minor-units — values are whole currency units.
- **Dates:** ISO 8601 strings in responses.

### Success envelope

```jsonc
{
  "success": true,
  "data": { /* or [ ... ] */ },
  "meta": { /* present on paginated list endpoints */ },
  "message": "Optional human-readable message"
}
```

### Error envelope

**One shape, on every endpoint on this page.** `category` is one of the nine values listed in
[`errors/README.md`](../errors/README.md) and is **always present**; `details` is omitted
entirely when absent.

```jsonc
{
  "success": false,
  "requestId": "abc123",
  "error": {
    "code": "VENDOR_CUSTOMER_NOT_FOUND",
    "message": "...",
    "statusCode": 404,
    "category": "not_found",
    "details": { }
  }
}
```

Always branch on `error.code` (stable machine-readable string), not on `message`.

> [!IMPORTANT]
> **`refund-eligibility` does not report ineligibility as an error.** This page previously
> described a second, shorter envelope for the refund and eligibility endpoints. There is no such
> shape. `GET /api/vendor/orders/:id/refund-eligibility` answers **`200` with `success: true`**
> and puts the verdict in the body — `data.eligible: false` plus a `data.reasonCode` such as
> `REFUND_WINDOW_EXPIRED`, `REFUND_POLICY_DISABLED` or `REFUND_ORDER_NOT_PAID`
> (`vendor-refund.service.ts:205-207`: *"Never throws. Ineligibility is a `reasonCode`, not an
> exception."*). A client looking for `error.code` on that route never finds one. The refund
> **mutation** (`POST …/refund`) throws normally and uses the single envelope above.

Validation failures (Zod) return HTTP `400` with code `VALIDATION_ERROR` and
`details.fields[]` describing the offending fields — `path` is the dot-joined location, `code`
is the Zod issue kind.

---

## 1. Customer Flags

Vendor-defined tags used to segment customers (e.g. "VIP", "Frequent Returner",
"New"). Each flag has a name, a hex color, and an optional description. Flags are
fully owned by the vendor and can be created/edited/deleted at any time.

Flags are stored as embedded entries on the vendor's settings document
(`vendor_settings.customer_flags`); the API shape below is unchanged. A flag `id`
is the embedded entry's ObjectId and is what you reference in `flagIds` when
assigning flags to a customer.

### Flag object

```jsonc
{
  "id": "665f0c1a2b3c4d5e6f701234",
  "name": "VIP",
  "color": "#FF8800",
  "description": "Top spenders",   // or null
  "createdAt": "2026-06-07T10:00:00.000Z",
  "updatedAt": "2026-06-07T10:00:00.000Z"
}
```

### GET `/api/vendor/customer-flags`

List all of the vendor's flags (oldest first).

**Response 200**
```jsonc
{ "success": true, "data": [ /* Flag objects */ ] }
```

### POST `/api/vendor/customer-flags`

Create a flag.

**Body**
| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | 1–60 chars. Must be unique among the vendor's active flags. |
| `color` | string | yes | Hex color, `#RGB` or `#RRGGBB`. |
| `description` | string \| null | no | ≤ 200 chars. *Clearable*: `null` or `""` clears (stored as `null`). |

**Response 201**
```jsonc
{ "success": true, "data": { /* Flag */ }, "message": "Flag created successfully" }
```

> Creating a second flag with a name that matches an existing active flag returns
> `409 VENDOR_CUSTOMER_FLAG_DUPLICATE`. The match is case-insensitive and trims
> surrounding whitespace.

### PATCH `/api/vendor/customer-flags/:id`

Update one or more fields of a flag. At least one field must be provided.

**Body** (all optional): `name`, `color`, `description` (same rules as create).

**Response 200** → `{ "success": true, "data": { /* Flag */ }, "message": "Flag updated successfully" }`
**Errors:** `404 VENDOR_CUSTOMER_FLAG_NOT_FOUND`; `409 VENDOR_CUSTOMER_FLAG_DUPLICATE` if `name` collides with another active flag.

### DELETE `/api/vendor/customer-flags/:id`

Soft-deletes the flag **and detaches it from every customer** that had it assigned.

**Response 200** → `{ "success": true, "message": "Flag deleted successfully" }`
**Errors:** `404 VENDOR_CUSTOMER_FLAG_NOT_FOUND`.

---

## 2. Customers

The customer list is backed by a first-class **`vendor_customers`** relation — the
source of truth for who a vendor's customers are. A relation row is created
automatically the first time a customer places an order with this vendor, so a
customer appears here from their first order onward. On top of that, the vendor can
override the displayed name (locally only) and assign flags.

> **Stats semantics**
> - `orderCount` = **all** orders with this vendor (any status).
> - `totalSpent` = sum of order totals for orders with `payment_status = "paid"` only.
>
> The **list** endpoint returns these stats from values denormalized onto the relation
> (so it can sort/paginate efficiently), maintained as orders are placed, paid, and
> fully refunded. The **detail** endpoint recomputes them live from the orders
> collection. The two can differ briefly under heavy churn; the detail figure is the
> live source of truth. Relations are not backfilled, so a customer whose only orders
> predate this feature appears once they place a new order.

> **Team members (team accounts, 2026-11-28).** Reads need `customers.read`; renaming a customer
> and setting their flags need `customers.manage`. A member limited to **some locations** sees
> only the customers who ordered an item **sold from one of their locations**, and the figures are
> computed from those items only:
> - `orderCount` = orders with at least one such item (any status);
> - `totalSpent` = price × quantity of those items, on **paid** orders only (no delivery fee);
> - `lastOrderAt` = the latest such order.
>
> Any other customer answers **`404 VENDOR_CUSTOMER_NOT_FOUND`** — on the detail and on the
> `name` / `flags` writes alike. The owner and members with **all locations** keep the figures
> described above. Flag **definitions** (`/customer-flags`) are the shop's and are not filtered.

### Customer list item

```jsonc
{
  "customerId": "665a...e1",
  "displayName": "Jane (VIP)",     // override if set, else realName
  "realName": "Jane Doe",          // the customer's actual profile name (read-only)
  "hasNameOverride": true,
  "email": "jane@example.com",      // or null
  "avatar": {                        // resolved file object (same shape as product media), or null
    "id": "665f0c1a2b3c4d5e6f705678",
    "key": "images/2026/07/jane-avatar.png",
    "url": "https://.../a.png",
    "access": "public",
    "mimeType": "image/png",
    "size": 15360,
    "originalName": "avatar.png"
  },
  "orderCount": 12,
  "totalSpent": 145000,
  "lastOrderAt": "2026-06-01T09:30:00.000Z",  // or null
  "flags": [ { /* Flag object */ } ]
}
```

> ⚠ **A customer who CLOSED their account still appears in this list, and there is no flag or
> status field to detect it by.** Closure anonymises-and-retains (`docs/ADR-A02`): the row keeps
> its `_id` — so the orders stay attributed and your totals do not move — and loses every
> identifier. `anonymiseCustomer` (`account-closure.repository.ts:144-167`) sets `name` to the
> literal **`"Closed account"`**, `$unset`s `email` and `phone`, and nulls the avatar, so the
> item reads:
>
> ```jsonc
> {
>   "customerId": "665a...e1",
>   "realName": "Closed account",   // the literal ANONYMISED_CUSTOMER_NAME
>   "displayName": "Closed account", // your override was CLEARED — see below
>   "hasNameOverride": false,
>   "email": null,
>   "avatar": null,
>   "orderCount": 12,               // your business record is retained
>   "totalSpent": 145000,
>   "flags": [ /* retained */ ]
> }
> ```
>
> ⚠ **Your `display_name_override` IS cleared, and the rest of your annotations are not.**
> `vendor_customers` is the one row closure writes partially
> (`account-closure.repository.ts:233-239`): the override is nulled because it is a **name** —
> the source calls it *"the most visible place the person survives, since it is what the
> vendor's customer list literally prints"* — while `order_count`, `total_spent`,
> `last_order_at` and `flag_ids` stay, as the vendor's own record of a trading relationship
> (ADR-A02 D-1, the same reason the orders stay).
>
> **Detect closure on `realName === "Closed account"`** — that literal
> (`ANONYMISED_CUSTOMER_NAME`) is the only signal on the wire. There is no `status` field, no
> flag, and no `closedAt`. A vendor re-typing an override on such a row is not prevented, so a
> UI is the only place that can decline to offer it.
>
> This page documented none of the above until 2026-09-06.

### GET `/api/vendor/customers`

Paginated list of the vendor's customers.

**Query params**
| Param | Type | Default | Notes |
|---|---|---|---|
| `search` | string | — | Case-insensitive match on customer name OR email. |
| `flagId` | ObjectId | — | Only customers carrying this flag. |
| `page` | int ≥ 1 | 1 | |
| `limit` | int 1–100 | 20 | |
| `sortBy` | enum | `lastOrderAt` | `lastOrderAt` \| `totalSpent` \| `orderCount`. |
| `sortOrder` | enum | `desc` | `asc` \| `desc`. |

**Response 200**
```jsonc
{
  "success": true,
  "data": [ /* customer list items */ ],
  "meta": { "total": 87, "page": 1, "limit": 20, "pages": 5 }
}
```

### GET `/api/vendor/customers/:id`

Single customer detail (`:id` = customerId). Same fields as the list item, plus
`phone` and `shippingAddress`.

```jsonc
{
  "success": true,
  "data": {
    "customerId": "665a...e1",
    "displayName": "Jane (VIP)",
    "realName": "Jane Doe",
    "hasNameOverride": true,
    "email": "jane@example.com",
    "phone": "+237...",            // or null
    "avatar": null,
    "orderCount": 12,
    "totalSpent": 145000,
    "lastOrderAt": "2026-06-01T09:30:00.000Z",
    "flags": [ /* Flag objects */ ],
    "shippingAddress": {           // default address, or null
      "street": "12 Rue ...",
      "city": "Douala",
      "state": null,
      "country": "CM"
    }
  }
}
```

**Errors:** `404 VENDOR_CUSTOMER_NOT_FOUND` if no relation exists for this customer
(i.e. they have never ordered from this vendor) or the id is invalid.

### PATCH `/api/vendor/customers/:id/name`

Set or clear the **vendor-local** display name. This never modifies the customer's
real profile — only what this vendor sees.

**Body**
| Field | Type | Required | Notes |
|---|---|---|---|
| `displayName` | string \| null | yes | ≤ 120 chars. Send `null` or `""` to clear the override (falls back to `realName`). |

**Response 200** → the full updated customer detail object (as in GET detail), with `message`.
**Errors:** `404 VENDOR_CUSTOMER_NOT_FOUND`.

### PUT `/api/vendor/customers/:id/flags`

Replace the customer's full set of assigned flags (idempotent — send the complete
desired list each time).

**Body**
| Field | Type | Required | Notes |
|---|---|---|---|
| `flagIds` | string[] | yes | Up to 50 flag ObjectIds. Send `[]` to clear all. Every id must be one of the vendor's own flags. |

**Response 200** → the full updated customer detail object, with `message`.
**Errors:** `400 VENDOR_CUSTOMER_FLAG_NOT_FOUND` if any id is unknown/not owned;
`404 VENDOR_CUSTOMER_NOT_FOUND` if no relation exists for this customer (they
haven't ordered from this vendor).

> To add/remove a single flag, fetch the customer (or keep local state), modify the
> array, and PUT the whole array back.

---

## 3. A customer's orders ("View Orders")

There is **no new endpoint** for this — reuse the existing vendor orders list with
the new `customerId` filter.

### GET `/api/vendor/orders?customerId=:customerId`

**Relevant query params** (all optional, combine freely):
| Param | Type | Notes |
|---|---|---|
| `customerId` | ObjectId | Scope to one customer. |
| `status` | enum | `pending` \| `processing` \| `shipped` \| `delivered` \| `fulfilled` \| `cancelled`. |
| `paymentStatus` | enum | `pending` \| `AWAITING_PAYMENT` \| `paid` \| `failed` \| `refunded`. |
| `orderType` | enum | `physical` \| `digital`. |
| `dateFrom`, `dateTo` | ISO 8601 | Created-at range. |
| `q` | string | Order number search. |
| `page`, `limit` | int | `limit` max 100, default 20. |
| `sortBy` | enum | `created_at` \| `updated_at` \| `total_amount`. |
| `sortOrder` | enum | `asc` \| `desc`. |

Returns the standard paginated orders payload (`data` + `meta`). Order detail is
the existing `GET /api/vendor/orders/:id`.

---

## 4. Refunds

A vendor can refund a paid order if the vendor's return policy and the order's
state allow it. Always check eligibility first to drive the UI (show/hide the
refund button, prefill the amount).

> ⚠ **BREAKING since 2026-10-05 (refund flow).** `POST …/refund` no longer refunds through the
> payment gateway in the call. It opens a **refund request** and answers with it: a card refund
> still completes in the call, a mobile-money refund is a **transfer to the number that paid**
> (its outcome arrives later), and a COD refund — or one with no paying number on record —
> **waits for an administrator**. `status` is no longer always `"completed"`. What changed and
> what to do: [FRONTEND-CHANGELOG-refund-flow.md](./FRONTEND-CHANGELOG-refund-flow.md).

> **Error shape:** both endpoints use the single standard envelope
> `{ success:false, requestId, error:{ code, message, statusCode, category, details? } }`.

### GET `/api/vendor/orders/:id/refund-eligibility`

Read-only. Never errors on ineligibility — it returns `eligible: false` plus a
`reasonCode` you can surface to the vendor.

**Response 200**
```jsonc
{
  "success": true,
  "data": {
    "eligible": true,
    "maxRefundable": 145000,   // most you may refund right now (policy + balance + delivery rule), a whole amount
    "remaining": 145000,       // un-refunded money on the order (online payments, or COD cash collected)
    "currency": "XAF",         // or null if nothing was paid
    "refundProcessingDays": 7, // policy: expected settle window (null if no policy)
    "returnShippingPayer": "customer", // policy: who pays return shipping (null if no policy)
    "paymentChannel": "mobile_money",  // NEW: "card" | "mobile_money" | "cod" | null
    "autoSend": true,                  // NEW: true → the refund is sent at once; false → an administrator approves it
    "openRefundRequest": null,         // NEW: { id, status } when a refund is already in progress
    "reasonCode": "REFUND_WINDOW_EXPIRED"  // present only when eligible === false
  }
}
```

> `refundProcessingDays` and `returnShippingPayer` are echoed from the vendor's return
> policy for display only. `returnShippingPayer` is one of `vendor` | `customer` |
> `customer_reimbursed_if_defect`, or `null` when no policy is set.
>
> **After delivery, `maxRefundable` follows your return-shipping setting** (owner rule C-1):
> `vendor` → the customer's delivery money can come back too (charged to you); `customer` → it
> cannot; `customer_reimbursed_if_defect` → only when you tick `itemDefective` on the refund.
> Before delivery (a cancellation) everything the customer paid can come back.

**`reasonCode` values (when `eligible: false`)**
| Code | Meaning |
|---|---|
| `REFUND_POLICY_DISABLED` | Vendor has no return policy, returns are disabled, or `refund_type = none`. |
| `REFUND_ORDER_NOT_PAID` | Order `payment_status` is not `paid` (for COD: no cash collected yet). |
| `REFUND_PAYMENT_NOT_FOUND` | No successful payment is linked to the order. |
| `REFUND_ALREADY_FULLY_REFUNDED` | Everything paid has already been refunded. |
| `REFUND_WINDOW_EXPIRED` | Past **delivery** + `return_window_days` (the window starts when the parcel is delivered, not when the order was placed). |
| `REFUND_NOT_ELIGIBLE` | Policy resolves the allowed amount to 0 (e.g. partial policy with 0%). |
| `REFUND_ALREADY_OPEN` | NEW — a refund of this order is already in progress (`openRefundRequest` says which). |

**Errors:** `404 ORDER_NOT_FOUND` if the order isn't found or isn't this vendor's.

### POST `/api/vendor/orders/:id/refund`

Open a refund request for the order.

**Body**
| Field | Type | Required | Notes |
|---|---|---|---|
| `amount` | **whole** number > 0 | no | Defaults to `maxRefundable`. If provided, must be ≤ `maxRefundable`. A decimal is now a `400`. |
| `reason` | string | no | ≤ 500 chars. Stored on the refund request. |
| `itemDefective` | boolean | no | NEW. Only read under `returnShippingPayer: customer_reimbursed_if_defect`: `true` lets the customer's delivery money come back as well. |

**What happens to the money**
| Payment | Result | `status` |
|---|---|---|
| Card (Stripe) | Refunded to the card in the call, no fee | `completed` |
| Mobile money, paying number on record | A transfer to that number, **minus the 2% refund fee** (5000 → the customer receives 4900) | `sending` (then `completed` when the gateway confirms), or `failed` |
| Cash on delivery | An administrator approves it and types the customer's number; it is sent once the agency's cash reached the platform | `awaiting_approval` |
| No paying number on record, or payouts switched off on this deployment | An administrator decides | `awaiting_approval` (or `approved` with `transferFailureReason`) |

**Response 200**
```jsonc
{
  "success": true,
  "data": {
    "refundRequestId": "671...aa",
    "refundId": "671...aa",          // DEPRECATED alias of refundRequestId (was a refund_transactions id)
    "status": "sending",             // completed | sending | awaiting_approval | approved | failed
    "amount": 5000,                  // GROSS — what the order loses (kept under its old name)
    "grossAmount": 5000,
    "feeAmount": 100,                // 0 for a card refund
    "netAmount": 4900,               // what the customer receives
    "currency": "XAF",
    "paymentChannel": "mobile_money",// card | mobile_money | cod
    "channel": "payout",             // card_refund | payout | external | null (not decided yet)
    "destinationMasked": "+•••••••••001", // the number it goes to, masked; null for a card
    "transferFailureReason": null,   // e.g. "payout_unavailable", "insufficient_gateway_balance"
    "totalRefunded": 0,              // Σ COMPLETED refunds on the order (this one counts once it completes)
    "fullyRefunded": false,          // true only once COMPLETED and the order is square
    "refundProcessingDays": 7,
    "returnShippingPayer": "customer"
  },
  "message": "Refund is being sent to the customer"
}
```

**Errors**
| HTTP | Code | When |
|---|---|---|
| 404 | `ORDER_NOT_FOUND` | Order not found / not this vendor's. |
| 422 | `REFUND_POLICY_DISABLED` / `REFUND_WINDOW_EXPIRED` / `REFUND_NOT_ELIGIBLE` | Eligibility failed. |
| 409 | `REFUND_ORDER_NOT_PAID` / `REFUND_ALREADY_FULLY_REFUNDED` | Bad order/payment state. |
| 409 | `REFUND_ALREADY_OPEN` | A refund of this order is already in progress (`details.refundRequestId`, `details.status`). |
| 404 | `REFUND_PAYMENT_NOT_FOUND` | No successful payment to refund. |
| 400 | `REFUND_AMOUNT_EXCEEDS_MAX` | `amount` exceeds the allowed maximum. |
| 400 | `VALIDATION_ERROR` | `amount` not a whole number, unknown field types. |

`REFUND_GATEWAY_NOT_SUPPORTED` and `REFUND_GATEWAY_FAILED` are **no longer returned** by this
endpoint: a mobile-money refund is a transfer, and a send problem is recorded on the request
(`status`, `transferFailureReason`) rather than thrown.

**Recommended UI flow**
1. On order detail, call `GET …/refund-eligibility`.
2. If `eligible`, enable the refund control and prefill the amount with
   `maxRefundable` (allow the vendor to lower it, not raise it). Use `autoSend` to say
   "the customer will receive it now" vs. "the platform team will approve it".
3. `POST …/refund` with `{ amount?, reason?, itemDefective? }`.
4. Render by `status`: `completed` → refunded; `sending` → on its way (refresh later);
   `awaiting_approval` → waiting for the platform team. Show `netAmount` as what the customer
   receives and `feeAmount` as the refund fee.
5. Re-fetch eligibility: while the request is open it answers `REFUND_ALREADY_OPEN`.

---

## Quick endpoint index

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/vendor/customer-flags` | List flags |
| POST | `/api/vendor/customer-flags` | Create flag |
| PATCH | `/api/vendor/customer-flags/:id` | Update flag |
| DELETE | `/api/vendor/customer-flags/:id` | Delete flag (detaches from customers) |
| GET | `/api/vendor/customers` | List customers (search/flag/sort/paginate) |
| GET | `/api/vendor/customers/:id` | Customer detail + stats |
| PATCH | `/api/vendor/customers/:id/name` | Set/clear local name override |
| PUT | `/api/vendor/customers/:id/flags` | Replace assigned flags |
| GET | `/api/vendor/orders?customerId=:id` | A customer's orders |
| GET | `/api/vendor/orders/:id` | Order detail (existing) |
| GET | `/api/vendor/orders/:id/refund-eligibility` | Check refundability |
| POST | `/api/vendor/orders/:id/refund` | Open a refund request (⚠ breaking 2026-10-05) |

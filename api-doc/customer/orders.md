# Customer Orders

**Verified against source on 2026-09-08** — the checkout request/response shapes, the full
checkout error set, the 9-value fulfilment enum and the payment hand-off, against
`src/modules/orders/` (routes, controller, `order.service.ts`, `order.model.ts`),
`src/modules/cod/services/cod-eligibility.service.ts` and
`src/modules/payments/validators/payment.validators.ts`.

Customer-facing order actions.

**Base path:** `/api/customer/orders`
**Auth:** `Authorization: Bearer <jwt_token>` — role `customer`. A customer may only act on their own orders.

> **Multi-vendor checkout model.** A single cart may hold items from **several vendors** (all of
> the same product type). At checkout the cart is split into **one order per vendor** — each order
> belongs to exactly one vendor and runs its own delivery/fulfilment/earnings cycle. All orders
> from the same checkout share a **`cartId`** (the checkout-group id), so the customer sees them as
> **one logical order** while each vendor sees only their own. The customer **pays once** for the
> whole group via [`POST /api/payments/initiate`](#payment) with that `cartId`.

> **Fulfillment status values.** `pending → processing → partially_shipped → shipped →
> partially_delivered → delivered` (plus terminal `fulfilled` for digital orders, `cancelled`,
> `returned`). Everything from `partially_shipped` onward is **system-derived** from the order's
> underlying shipments (one per delivery agency) — it is never set directly by the vendor.
> `partially_shipped`/`partially_delivered` only ever appear on orders split across more than one
> delivery agency.

---

## POST /api/customer/orders/checkout

Turn the customer's current cart into orders — **one order per vendor**. Re-validates cart rules
(non-empty, single product type, no service products, single currency). All created orders share a
`cartId` and start in `payment_status='AWAITING_PAYMENT'`. The cart is cleared on success. Order
creation is **atomic**: if any order fails to create, none are persisted and the cart is left intact.

> **Paying part online, part in cash (2026-11-01):** send `paymentMethod: "cash_on_delivery"` with
> `partialPayment: true`, then pay the online part with `POST /api/payments/initiate { cartId, amount }`.
> The order waits for that payment. See
> [FRONTEND-CHANGELOG-partial-payment.md](./FRONTEND-CHANGELOG-partial-payment.md).

### Request Body

```json
{ "paymentMethod": "cash_on_delivery", "deliveryAddressId": "664addr..." }
```

- `paymentMethod` *(string, optional, default `"online"`)* — `"online"` (prepaid via gateway) or
  `"cash_on_delivery"`. Applies to the **whole checkout group**. See
  [Cash on delivery](#cod) below for eligibility and lifecycle.
- `deliveryFeePayment` *(string, optional, default `"with_order"`)* — **new 2026-10-04 (W-F, ADR-A11
  § Cash for delivery).** `"cash_to_rider"` pays the ITEMS online and hands each customer-paid
  delivery fee to the rider in cash, against a delivery code (a `codCollections[]` entry with
  `kind: "delivery_fee"`). Only with `paymentMethod: "online"`, and only where the cart quote's
  `deliveryFeeCash.available` is true (every carrying agency of every customer-paid shop accepts it);
  a shop that pays its own delivery is unaffected. Each created order then has
  `deliveryFeePayment: "cash_to_rider"`, `total` = what is charged online (its items) and
  `deliveryCashToRider` = its delivery fee(s). See
  [FRONTEND-CHANGELOG-customer-paid-delivery.md](./FRONTEND-CHANGELOG-customer-paid-delivery.md) § 6.
- `deliveryAddressId` *(string, optional)* — id of one of the customer's saved addresses to deliver to.
- `deliveryAddress` *(GeoAddress, optional)* — a selected address-search result to deliver to, sent
  inline (see [Geospatial addresses](../geo/README.md)). Provide **either** `deliveryAddressId` **or**
  `deliveryAddress`, not both. When neither is given, the customer's **default saved address** is used.

The resolved address is **geocoded and frozen** onto every physical order as `delivery_address`, so a
later edit to the customer's saved addresses never rewrites past orders. Digital carts ignore it.

### Response

**Success (201 Created)**
```json
{
  "success": true,
  "data": {
    "cartId": "664a1f77bcf86cd799439900",
    "paymentMethod": "online",
    "orders": [
      {
        "id": "507f1f77bcf86cd799439011",
        "orderNumber": "ORD-2026-000123",
        "vendorId": "507f1f77bcf86cd799439aaa",
        "orderType": "physical",
        "total": 15000,
        "currency": "XAF",
        "paymentMethod": "online",
        "paymentStatus": "AWAITING_PAYMENT",
        "fulfillmentStatus": "pending",
        "itemCount": 2
      },
      {
        "id": "507f1f77bcf86cd799439012",
        "orderNumber": "ORD-2026-000124",
        "vendorId": "507f1f77bcf86cd799439bbb",
        "orderType": "physical",
        "total": 5000,
        "currency": "XAF",
        "paymentMethod": "online",
        "paymentStatus": "AWAITING_PAYMENT",
        "fulfillmentStatus": "pending",
        "itemCount": 1
      }
    ]
  },
  "message": "Orders created. Complete payment for the cart to proceed."
}
```

Next step (**online** checkout only): call `POST /api/payments/initiate` with
`{ "cartId": "<cartId>", "provider": "MTN", "channel": {...} }` to pay for the whole group in one
transaction. Build the provider choice from `GET /api/payments/options`; see
[Paying for a checkout group](#payment). A **cash_on_delivery** checkout requires no payment call — see
[Cash on delivery](#cod).

### Errors

| HTTP | Code | When |
|---|---|---|
| 400 | `ORDER_CART_EMPTY` | Cart is empty. |
| 400 | `ORDER_CART_INVALID` | Missing product type / cart id, service product present, missing variant/SKU, or mixed currency. |
| 404 | `ORDER_PRODUCT_NOT_FOUND` | A cart item's product no longer exists. |
| 404 | `ORDER_VENDOR_NOT_FOUND` | A vendor referenced by the cart no longer exists. |
| 404 | `CUSTOMER_ADDRESS_NOT_FOUND` | `deliveryAddressId` is not one of this customer’s saved addresses. `details.addressId` echoes it. |
| 400 | `VALIDATION_ERROR` | Malformed body — including sending **both** `deliveryAddressId` and `deliveryAddress`, which is refused rather than resolved. |
| 422 | `ORDER_NO_DELIVERY_AGENCY` | A physical product has no resolvable delivery agency. |
| 422 | `COD_NOT_AVAILABLE_FOR_DIGITAL` | `paymentMethod: "cash_on_delivery"` on a digital cart. |
| 422 | `DELIVERY_FEE_CASH_NOT_AVAILABLE` | **New 2026-10-04.** `deliveryFeePayment: "cash_to_rider"` that cannot be honoured. `details.reason`: `cash_on_delivery` (not with COD) · `not_customer_paid` / `no_delivery_fee` (no shop in the checkout charges delivery) · `agency_declines_cash` (with `vendorId`, `agencyIds`: a carrying agency does not accept the fee in cash). Nothing was created — offer "pay delivery with the order". |
| 422 | `COD_CUSTOMER_RESTRICTED` | **New 2026-10-10.** Cash on delivery is switched off for this customer's account by an administrator. No `details`. Checked first, before any shop or agency rule; nothing was created. Offer online payment and point at support — no change to the basket helps. The cart quote predicts it (`cashOnDelivery.reason: "customer_restricted"`). See [FRONTEND-CHANGELOG-cod-restrictions.md](./FRONTEND-CHANGELOG-cod-restrictions.md). |
| 422 | `COD_VENDOR_NOT_ACCEPTED` | **New 2026-10-02.** A shop on the order switched cash on delivery off in its COD terms. `details: { vendorId }`. Checked **before** the agency rules. Offer online payment for that shop's items — see [FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md](./FRONTEND-CHANGELOG-cod-limits-and-delivery-fees.md). ⚠ Nothing on the web storefront predicts it before checkout. |
| 422 | `COD_AGENCY_NOT_SUPPORTED` | A delivery agency on the order doesn't handle COD. `details: { agencyId, agencyName }`. |
| 422 | `COD_ORDER_AMOUNT_EXCEEDS_LIMIT` | One vendor-order's total exceeds an agency's COD cap. `details: { agencyId, agencyName, maxOrderAmount, orderTotal }`. |
| 422 | `ORDER_DELIVERY_ADDRESS_REQUIRED` | **New.** A physical checkout resolved no geocoded drop-off. `details.reason` is `no_delivery_address` or `selected_address_not_geocoded`. |
| 422 | `CATALOG_INSUFFICIENT_STOCK` | **New.** A line cannot be satisfied. `details: { variantId, sku, requested, available }`. |
| 422 | `ORDER_BELOW_DELIVERY_MINIMUM` | **New 2026-09-27** ([ADR-A07](../../docs/ADR-A07-DELIVERY-COST-CAP.md)). One shop's items are too small for the shop to sell at all (since [ADR-A11](../../docs/ADR-A11-CUSTOMER-PAID-DELIVERY.md): even with the customer paying delivery, the shop would earn nothing — a free-delivery shop that merely cannot afford the fee falls back to customer-paid delivery instead of refusing). Online is checked per shop, cash on delivery per delivery agency. `details: { vendorId, scope, agencyId, subtotal, minimumSubtotal, shortfall, maxDeliveryPercent, reason, currency }` — tell the customer to add `shortfall` more **from that shop**. `minimumSubtotal: null` means no basket size passes (for COD, suggest paying online). Predict it with the cart quote's `perVendor[].deliveryMinimum`. Nothing is created and no stock is held. |
| 404/409/422 | `NEGOTIATION_LOCK_*` | **New.** A line carrying a price agreed in chat could not spend its lock. Five codes — see [Negotiated lines at checkout](#negotiated-lines-at-checkout). |
| 409 | `REPEAT_PRICE_NO_LONGER_AVAILABLE` | **New 2026-12-24.** A line priced at the customer's previous price (`priceSource: "repeat"`) no longer qualifies — the shop raised its minimum, the earlier order was cancelled or refunded, or the 14 days ran out. Nothing is created. `details: { variantId, previousPrice, currentPrice }`. The cart line is already re-priced: re-read the cart, show the new total, let the customer check out again. See [Returning-customer price](cart.md#returning-customer-price). |

⚠ **`details.agencyName` on the two COD refusals can be `null`.** The business name lives on
the agency’s Magazin and is resolved separately; an agency without one yields `null` while
`agencyId` is always present. Fall back to a generic phrasing rather than interpolating it.

> **⚠️ Two new ways a physical checkout can fail, and both were previously silent successes.**
>
> **No usable address.** The address resolver fell through inline → named → default → `null`
> and nothing rejected the null, so an order was created with `delivery_address: null` and no
> drop-off; the failure surfaced much later as a shipment nobody could route. The subtle half
> is worse: it reads `chosen.geo ?? null`, and `geo` is only populated by the address picker —
> so **an address the customer explicitly selected still yielded null if they typed it by hand**
> rather than picking it from `GET /api/geo/search`. Use
> [`POST /api/customer/cart/quote`](./cart.md#post-apicustomercartquote) with the
> `deliveryAddressId` to catch this before the pay button.
>
> **Not enough stock.** Checkout now holds every line for 30 minutes. Nothing in the order
> path used to touch `variant.stock` at all, so overselling was unconstrained.

### Negotiated lines at checkout

A cart line may carry a price the customer agreed **in chat**
([Cart → Negotiated prices](./cart.md#negotiated-prices)). Checkout is where that agreement is
**spent**: the lock is consumed inside the order-creation transaction, so a checkout that rolls
back leaves it spendable and the customer may simply try again.

Three consequences for a client:

- **A lock that passed at add-to-cart can still be refused here.** Adding only *peeked* at it;
  this consumes it, and the vendor's window is re-read as it stands now. Handle all five
  `NEGOTIATION_LOCK_*` codes on **both** calls.
- ⚠ **A refusal fails the WHOLE checkout, not the line.** The alternative — dropping the
  negotiated price and charging list — would charge the customer more than they agreed to, so
  the order is refused instead. Send them back to chat to re-negotiate, or remove the line.
- **The charged price comes from the consume verdict, not from the cart's snapshot.** They are
  normally the same number; `price_breakdown` always describes what was actually charged.

⚠ **No negotiated field appears anywhere in an order response.** `negotiated_unit_price` and
`floor_price_snapshot` are persisted on the order item and are excluded from the customer DTO by
explicit field mapping (`orders/dto/customer-order.dto.ts`) — the floor is the vendor's secret.
Do not expect the cart's `negotiatedUnitPrice` to survive into the order; read `price`.

---

## GET /api/customer/orders

The customer's order history, **grouped by checkout group (`cartId`)**. Each group is one logical
order that may contain several per-vendor orders. Paginated by group.

### Query params

- `page` *(int, default 1)*
- `limit` *(int, default 20, max 100)*
- `status` *(enum, optional)* — `pending` · `processing` · `partially_shipped` · `shipped` ·
  `partially_delivered` · `delivered` · `fulfilled` · `cancelled` · `returned`
- `paymentStatus` *(enum, optional)* — `pending` · `AWAITING_PAYMENT` · `partially_paid` ·
  `paid` · `disputed` · `failed` · `refunded`
- `from` / `to` *(ISO date, optional)* — created-at range
- `q` *(string ≤ 200, optional)* — substring over the order number and the line titles

> Filters are applied to the **orders**, then grouped — so a group appears with only the
> orders that matched, and `meta.total` counts what you can actually see. An unknown enum
> value is a `400 VALIDATION_ERROR` naming the field, not a silent empty page.

### Response

**Success (200 OK)**
```json
{
  "success": true,
  "data": [
    {
      "cartId": "664a1f77bcf86cd799439900",
      "createdAt": "2026-07-02T10:00:00.000Z",
      "currency": "XAF",
      "totalAmount": 20000,
      "orderCount": 2,
      "paymentStatus": "awaiting_payment",
      "orders": [
        {
          "id": "507f1f77bcf86cd799439011",
          "orderNumber": "ORD-2026-000123",
          "vendorId": "507f1f77bcf86cd799439aaa",
          "orderType": "physical",
          "total": 15000,
          "currency": "XAF",
          "paymentMethod": "online",
          "paymentStatus": "AWAITING_PAYMENT",
          "fulfillmentStatus": "pending",
          "partialPayment": null,
          "itemCount": 2,
          "createdAt": "2026-07-02T10:00:00.000Z"
        }
      ]
    }
  ],
  "meta": { "total": 1, "page": 1, "limit": 20, "pages": 1 }
}
```

The group-level `paymentStatus` is an aggregate of its orders: `paid` (all paid), `awaiting_payment`
(none paid), `partially_paid` (some paid — including COD orders partway through their per-shipment
cash collection), `refunded` / `failed` (all of them), `disputed` (any of them), `unknown` (an empty
group), or `mixed`. Each order also carries its own `paymentMethod`
(`"online"` | `"cash_on_delivery"`) and `partialPayment`: `{ "paidAt": ... }` on an order paid part
online, part in cash (`paidAt: null` means the online part is still owed), `null` on every other order.

> **Changed 2026-08-14.** `refunded`, `failed`, `disputed` and `unknown` are new. Previously
> a fully refunded group reported `mixed` — a word that told the customer nothing while they
> were looking for their refund — and an **empty** group reported `paid`, because
> `[].every(...)` is `true` in JavaScript. That was the most reassuring possible answer to
> "what happened to my money", derived from no data at all.

---

## GET /api/customer/orders/groups/:cartId

One checkout group in detail — all its per-vendor orders with line items. Scoped to the
authenticated customer.

### Response

**Success (200 OK)**
```json
{
  "success": true,
  "data": {
    "cartId": "664a1f77bcf86cd799439900",
    "createdAt": "2026-07-02T10:00:00.000Z",
    "currency": "XAF",
    "totalAmount": 20000,
    "orderCount": 2,
    "paymentStatus": "awaiting_payment",
    "orders": [
      {
        "id": "507f1f77bcf86cd799439011",
        "orderNumber": "ORD-2026-000123",
        "vendorId": "507f1f77bcf86cd799439aaa",
        "orderType": "physical",
        "total": 16500,
        "currency": "XAF",
        "priceBreakdown": { "base": 15000, "delivery": 1500, "tax": 0, "discount": 0, "total": 16500 },
        "deliveryPayer": "customer",
        "deliveryPayerReason": "threshold_not_met",
        "deliveryFees": [
          { "shipmentId": "507f1f77bcf86cd799439100", "amount": 1500 }
        ],
        "paymentMethod": "cash_on_delivery",
        "paymentStatus": "AWAITING_PAYMENT",
        "fulfillmentStatus": "pending",
        "completion": { "confirmedAt": null, "confirmedBy": null, "auto": false },
        "codCollections": [
          {
            "shipmentId": "507f1f77bcf86cd799439100",
            "expectedAmount": 16500,
            "itemsAmount": 15000,
            "deliveryFeeAmount": 1500,
            "currency": "XAF",
            "status": "pending",
            "collectedAt": null,
            "deliveryCode": "847392"
          }
        ],
        "items": [
          {
            "id": "507f1f77bcf86cd799439055",
            "productId": "507f1f77bcf86cd799439066",
            "variantId": "507f1f77bcf86cd799439077",
            "sku": "TSHIRT-RED-L",
            "title": "T-Shirt",
            "variantTitle": "Size: Large, Color: Red",
            "quantity": 2,
            "price": 7500,
            "currency": "XAF",
            "priceSource": "listed"
          }
        ]
      }
    ]
  }
}
```

> `items[].freeDelivery` was **removed** on 2026-10-03 (ADR-A11): free delivery is a shop setting decided per vendor order, not a per-item product flag.
>
> **Delivery on an order (2026-10-04, [ADR-A11](../../docs/ADR-A11-CUSTOMER-PAID-DELIVERY.md)).**
> `priceBreakdown.delivery` is what the customer paid for delivery on THIS order (0 when the shop
> delivered free), and `total = base + delivery`. `deliveryPayer` is `vendor` (free delivery) or
> `customer` (`null` on a digital order); `deliveryPayerReason` says why (`shop_always` ·
> `shop_threshold_met` · `shop_never` · `threshold_not_met` · `cap_fallback`). `deliveryFees[]` is
> one entry per parcel — `amount` is what the customer paid for that parcel's delivery, and
> `customerFeeRefundable` (present only when non-zero) is delivery money owed back to them (a
> returned parcel's unspent fee, or a fee lowered after payment). On a COD order each
> `codCollections[]` entry now splits `expectedAmount` into `itemsAmount` + `deliveryFeeAmount`
> (the delivery fee is paid to the agent in cash with the goods).
>
> **`codCollections`** — present only on `cash_on_delivery` orders. One entry per shipment, created
> when that shipment is picked up: `expectedAmount` is the exact cash to pay the agent at handoff;
> `deliveryCode` is the customer's secret 6-digit code (present **only while `status` is
> `"pending"`**) — show it prominently, with the instruction to give it to the agent only after
> receiving the package and paying. `status` becomes `"collected"` after handoff, or `"cancelled"`
> if the shipment was returned. See [Cash on delivery](#cod).

### Errors

| HTTP | Code | When |
|---|---|---|
| 404 | `ORDER_NOT_FOUND` | No orders for this `cartId` under the authenticated customer. |

---

## GET /api/customer/orders/:id

**One per-vendor order.** Same body as one element of the group's `orders[]` above — the two
are built from the same projection, so they cannot disagree about what an order is.

This exists because the group read is the only per-order read there was: a customer holding a
single `orderId` (from a push deep link, an email, or the `orderId` every notification
carries) had no endpoint to open it with. They had to already know the `cartId`, which
nothing had told them.

`404 ORDER_NOT_FOUND` when the order does not exist **or** belongs to someone else — the two
are indistinguishable on purpose.

### What every order object now carries

The projection was widened; all of this already existed on the model and simply was not sent.

| Field | Notes |
|---|---|
| `cartId` | The checkout group. **Pay an unpaid order with `POST /api/payments/initiate { cartId }`** — this is what makes one resumable |
| `store` | `{ slug, name, verified }` — the seller's business identity. "Order from `507f1f77bcf86cd799439aaa`" is not a receipt. `verified` is the vendor's KYC verdict (`kyc_details.legit_verified === true`, always a boolean) for a badge — never the KYC documents |
| `priceBreakdown` | `{ base, delivery, tax, discount, total }`. `base` = items, `delivery` = what the customer paid for delivery (ADR-A11; 0 = free), `total = base + delivery`. `tax`/`discount` are pinned zeros — see [cart quote](./cart.md#post-apicustomercartquote) |
| `deliveryPayer` / `deliveryPayerReason` | Who paid delivery (`vendor` = free for the customer · `customer`) and why. `null` on digital orders. 🆕 2026-10-04 |
| `deliveryFees[]` | `{ shipmentId, amount, customerFeeRefundable? }` per parcel — the customer-facing delivery fee, and delivery money owed back when non-zero. `[]` on digital orders. 🆕 2026-10-04 |
| `deliveryAddress` | Where it is going. `null` on digital orders |
| `refund` | 🆕 2026-10-05 · The order's refund — the **latest** refund request, or `null` when none was ever requested. **Always present.** Shape and statuses: [The `refund` block](#the-refund-block) below |
| `items[].image` | Live-resolved thumbnail (`FileDetail \| null`). Order history with no pictures is unreadable on a phone |
| `items[].delivery` | `{ status, shipmentId }` — per-line delivery state, and the id the shipment endpoints need |
| `items[].priceSource` | 🆕 2026-12-26 · Where the line’s price came from: `"repeat"` — the customer’s own previous price (show **“Same price as last time”** / **« Même prix que la dernière fois »**), `"negotiated"` — a price they haggled, `"listed"` — everything else. **Always present.** A label only: it carries no shop minimum and no reference to the earlier order. Same values as the cart’s `priceSource` ([Returning-customer price](cart.md#returning-customer-price)) |
| `updatedAt` | "Last updated" on the order card |
| `completion` | `{ confirmedAt, confirmedBy, auto }` — the escrow-release gate. **The only way to tell an already-confirmed order from a confirmable one** — see below |

> **Images are resolved live, not snapshotted.** Title, SKU and price are snapshotted because
> they are terms of the sale and must not drift; an image is an aid to recognising the object,
> so the *current* picture is the more useful one — and every existing order gets one with no
> backfill.

> 🔴 **`completion` is not `fulfillmentStatus`, and gating a confirm button on the latter is a
> bug.** Confirming an order stamps `completion.confirmed_at` and leaves fulfilment exactly where
> it was — `fulfilled` stays `fulfilled`, `delivered` stays `delivered`. So a client that
> re-reads the order after a successful confirm gets a body identical to the one before it, and a
> "Confirm delivery" action gated on `fulfillmentStatus === 'fulfilled'` is offered forever, into
> a guaranteed `409 EARNINGS_ALREADY_COMPLETED`. **Offer the action only while
> `completion.confirmedAt === null`.**
>
> `confirmedBy` is not "who clicked". A COD order completes as `'customer'` when the *agent*
> enters the customer's delivery code, because the code is the customer's act; `'system'` is the
> auto-confirm sweep. `auto` is what separates a real confirmation from an elapsed window — use
> it, not `confirmedBy`, to decide between "you confirmed this" and "confirmed automatically".

### The `refund` block

🆕 2026-10-05 (refund flow — [../payments/README.md § Refunds](../payments/README.md#refunds--payouts-for-mobile-money-the-card-api-for-cards-2026-10-05)).
Present on every order object (group read, single read, and the bot's order reads), `null` when no
refund was ever requested:

```jsonc
"refund": {
  "status": "sending",              // requested | waiting_for_cash | sending | in_progress | completed | declined
  "grossAmount": 5000,              // what the refund is worth
  "feeAmount": 198,                 // EVERYTHING deducted: payment fee + transfer fee (2026-10-22); 0 when the seller pays
  "feePercent": 2,                  // the TRANSFER fee percent; 0 for a card refund
  "paymentFee": 100,                // 🆕 kept by the payment provider when you paid (2%); 0 for cash on delivery
  "paymentFeePercent": 2,
  "transferFee": 98,                // 🆕 to send the money back (2% of what is left); 0 for a card refund
  "feesPaidBy": "customer",         // 🆕 "seller" when the seller cancelled after payment: you receive everything
  "lines": [                        // 🆕 ready to show, line by line — switch on `code` for another language
    { "code": "refund_amount", "label": "Refund", "amount": 5000, "percent": null },
    { "code": "payment_fee", "label": "Payment provider fee, kept when you paid", "amount": -100, "percent": 2 },
    { "code": "transfer_fee", "label": "Transfer fee to send the money back", "amount": -98, "percent": 2 },
    { "code": "you_receive", "label": "You receive", "amount": 4802, "percent": null }
  ],
  "netAmount": 4802,                // ⭐ what the customer RECEIVES — show this as the refund amount
  "currency": "XAF",
  "channel": "payout",              // card_refund | payout | external | null (not decided yet)
  "destinationMasked": "+•••••••••512",   // the number it goes to, masked; null for a card refund
  "waitingForCash": false,          // COD: approved, waiting for the courier's cash to reach us
  "completedAt": null               // ISO instant once completed
}
```

| `status` | Means | Say |
|---|---|---|
| `requested` | A refund was requested and is being reviewed (or approved but not sent yet) | "Refund requested — we will tell you when it is sent" |
| `waiting_for_cash` | **COD only.** Approved; the cash you paid has not reached us from the delivery company yet. It sends by itself when it does | "Refund approved — waiting for the courier to hand over the cash" |
| `sending` | The transfer to `destinationMasked` is in flight | "Refund on its way to +•••512" |
| `in_progress` | The transfer did not go through and the team is retrying or paying it by hand. ⚠ **Never show "failed"** — the customer is still owed the money | "Refund in progress" |
| `completed` | The money arrived (or was paid outside the platform — `channel: external`) | "Refunded" |
| `declined` | The request was turned down after review. The administrator's reason is **not** exposed | "Refund declined — contact support if you think this is a mistake" |

**The fee lines (2026-10-22).** Show `lines`: they add up on screen (refund + fees = you receive)
and explain why the customer receives less. Two fees, each only where it happened:

| Paid by | Payment fee | Transfer fee | 10,000 refunded → you receive |
|---|---|---|---|
| mobile money | 2% kept by the payment provider when you paid | 2% to send it back | 9,604 |
| card | 2% | — (back on the card) | 9,800 |
| cash on delivery | — | 2% | 9,800 |
| any — the **seller** cancelled after you paid | paid by the seller | paid by the seller | 10,000 |

`fees_paid_by_seller` is a line with amount 0: say "Fees are paid by the seller". A refund created
before 2026-10-22 has only a transfer fee (`paymentFee: 0`).

`refund` is independent of `deliveryFeeRefund` (the delivery-fee ledger, `{ owed, returned }`),
which keeps its meaning; and of `paymentStatus`, which becomes `refunded` only when the whole order
has been refunded. An order can show `paymentStatus: "paid"` with a completed partial `refund`.

---

## GET /api/customer/orders/:orderId/shipments

**Where the customer's parcels are.**

There was no customer-facing shipment endpoint of any kind, which left a dead end rather than
a gap: both `…/shipments/:shipmentId/confirm-delivery` and `…/resend-delivery-code` need a
`shipmentId`, and no customer response returned one except inside `codCollections` — which is
`undefined` for every online-paid order. **A prepaid customer could never confirm a delivery.**

```jsonc
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439100",
      "status": "shipped",
      "trackingNumber": "FDO-260730-142309-K7Q2M",
      "agencyName": "WiExpress",
      "agency": {
        "id": "507f1f77bcf86cd799439200",
        "name": "WiExpress",
        "logo": {
          "id": "507f1f77bcf86cd799439201",
          "key": "agency-logos/wiexpress.png",
          "url": "https://…/agency-logos/wiexpress.png",
          "access": "public",
          "mimeType": "image/png",
          "size": 24118,
          "originalName": "logo.png"
        },
        "supportPhone": "+237670000000",
        "supportEmail": "support@wiexpress.cm",
        "supportWhatsapp": "+237670000000",
        "verified": true
      },
      "agent": {
        "displayName": "Jean T.",
        "photo": null,
        "visibleFrom": "shipped",
        "verified": true
      },
      "itemIds": ["507f1f77bcf86cd799439055"],
      "statusHistory": [
        { "status": "shipped", "at": "2026-07-30T10:00:00.000Z" },
        { "status": "out_for_delivery", "at": "2026-07-30T14:00:00.000Z" }
      ],
      "estimatedDelivery": null,
      "failedAttempts": 0
    }
  ]
}
```

### The status vocabulary is five words, not eleven

`ShipmentStatus` has eleven members and most describe the platform's dispatch machinery
rather than the parcel's journey. What you get is the **same four the customer notification
catalog already commits to**, plus one for "not moving yet" — so a customer who received
"your order is on its way" sees the same word when they open the app.

| Customer status | Internal statuses behind it |
|---|---|
| `preparing` | `pending`, `assigned`, `pending_agency_reassignment`, `rejected` |
| `shipped` | `picked_up`, `in_transit`, `handing_over` |
| `out_for_delivery` | `agent_delivered` |
| `delivered` | `delivered` |
| `delivery_failed` | `failed`, `returned` |

`statusHistory` uses the same five words and **de-duplicates consecutive entries**, folding
them to the moment the state was entered — `picked_up → in_transit` is one "shipped" line,
not two. A failed-then-retried journey keeps both the failure and the eventual success.

### Who is delivering it — `agency`

The delivery company's identity and its **published support contacts**, so a customer with a
question about their own parcel can reach the business handling it. Present on every shipment
whose agency has a Magazin on file; `null` (like `agencyName`) when it does not.

| Field | Notes |
|---|---|
| `id` | The agency id |
| `name` | The same string as `agencyName`, which is kept where it is and is not going away |
| `logo` | `FileDetail \| null` — **not a URL string**, exactly like every other referenced file on this API. Render `agency.logo?.url ?? null`, and draw initials from `name` when it is null. Most agencies have no logo |
| `supportPhone` · `supportEmail` · `supportWhatsapp` | The agency's own published business lines. Any of them may be `null` |
| `verified` | The agency's KYC verdict — `kyc_details.legit_verified === true` on the agency account. Always a boolean; `false` means unreviewed **or** refused. For a badge; never the KYC documents |

This is the platform's shared `AgencyIdentity` block — byte-identical to the one the agent and
agency surfaces serve. There is one answer to "who is this agency", not a customer-only copy.

### Who is carrying it — `agent`

The person on the parcel, **while they are on the parcel**. Design record:
[`docs/ADR-A06-AGENT-IDENTITY-DISCLOSURE.md`](../../docs/ADR-A06-AGENT-IDENTITY-DISCLOSURE.md).

| Field | Notes |
|---|---|
| `displayName` | Partial by design — `"Jean T."`, first name plus surname initial. Never the full legal name |
| `photo` | `FileDetail \| null`, same convention as `agency.logo`. Commonly `null` |
| `visibleFrom` | Always `"shipped"` — the customer status from which this block appears. Echoed so a client can explain the wait without hardcoding the policy |
| `verified` | The agent's KYC verdict — `kyc.status === 'verified'`, the same test the platform gates COD cash on (since 2026-09-27 it no longer gates contracts or prepaid dispatch, so an unverified agent may deliver a prepaid order). Always a boolean. A platform verdict, not a personal detail: no document, ID number or reviewer is ever sent |

**`agent` is `null` far more often than it is set, and each `null` means something different
to a screen:**

| Customer status | `agent` | Why |
|---|---|---|
| `preparing` | `null` | Usually no agent is bound yet — an offer is still out. Naming someone the customer will never meet is worse than naming nobody |
| `shipped` | **set** | The parcel is in their hands and moving |
| `out_for_delivery` | **set** | Handover reported but unconfirmed — the one moment a customer disputing "I never received it" most needs to say who turned up |
| `delivery_failed` (from `failed`) | **set** | Not terminal. The same agent still holds the parcel and is coming back |
| `delivery_failed` (from `returned`) | `null` | End of the road |
| `delivered` | `null` | **Revoked on settlement.** The disclosure is scoped to a live delivery, not stamped into order history |

⚠ **`visibleFrom` is `"shipped"`, and the request that prompted this asked for
`"out_for_delivery"`.** Those are the same English phrase and different things here: this
API's `out_for_delivery` maps from the internal `agent_delivered`, i.e. the agent has
*already* reported the handover. Opening the window there would show a customer who came to
their door after they came. See ADR-A06 D-2.

### Never published

**No phone number for the agent, ever** — a customer with a question contacts the *agency*
(`agency.supportPhone`), a business line its owner chose to publish, never an individual
worker's handset. Nor the agent's full legal name, nor any of their record beyond the two
fields above.

Nor the free-text internal `note` on a failed delivery: `delivery_failures[].note` is written
by an agent for their agency ("gate locked, dog") and `reason` is an internal enum; the
notification copy already rephrases both deliberately. Only `failedAttempts` — the count — is
surfaced.

`estimatedDelivery` is always `null` today and is present rather than omitted: nothing in the
platform estimates a delivery date. The key is stable so the row does not change shape the
day estimates arrive.

### Errors

| HTTP | Code | When |
|---|---|---|
| 404 | `ORDER_NOT_FOUND` | Order does not exist, or is not this customer's. |

---

<a name="payment"></a>
## Paying for a checkout group

**First, ask what the customer can pay with:** `GET /api/payments/options` (no auth). Render one
choice per entry of `data.providers` (today `MTN` and `ORANGE`), and ask for the fields each entry
lists (`["phoneNumber"]` for mobile money). An **empty** list means online payment is switched
off: say so and offer cash on delivery where the checkout allows it. Full rules:
[../payments/README.md § GET /payments/options](../payments/README.md#get-paymentsoptions--what-the-customer-can-pay-with).

`POST /api/payments/initiate` accepts **either** `cartId` (pay the whole checkout group in one
transaction — preferred for cart checkout) **or** `orderId` (single-order payment).

```json
{
  "cartId": "664a1f77bcf86cd799439900",
  "provider": "MTN",
  "channel": { "phoneNumber": "+237670000000", "customerEmail": "a@b.com" }
}
```

Send **`provider`**, never `gateway`. `gateway` (`NOTCHPAY`…) is still accepted from old builds and
**ignored**: the server picks the aggregator. `channel.phoneOperator` is no longer needed, because
the provider is the operator.

**Before anything is written**, the charge can be refused with `422 PAYMENT_PROVIDER_UNAVAILABLE`
(`details.offered` is the fresh provider list: re-render the choices) or `422
PAYMENT_PROVIDER_PHONE_MISMATCH` (`details.detected` names the number's real network, e.g. an MTN
number sent as `ORANGE`). Nothing was charged in either case, so the customer corrects and pays
again.

The customer is charged the **sum** of the group's order totals once. On payment success the
settlement **fans out** to every order in the group: each independently becomes `paid`, splits its
earnings against its own vendor's commission, and proceeds with fulfilment.

**Group-payment errors:** `404 PAYMENT_CART_NOT_FOUND` (no orders for the cartId), `409
PAYMENT_ORDER_ALREADY_PAID` (all orders already paid), `409 PAYMENT_CART_NO_PAYABLE_ORDERS` (nothing
left to pay), `400 PAYMENT_CART_MIXED_CURRENCY`, `422 PAYMENT_ORDER_IS_COD` (the checkout is
cash-on-delivery — no online payment exists for it).

**Sending neither `cartId` nor `orderId` is `400 VALIDATION_ERROR`**, not a payment code — it is a
schema failure, caught by a Zod `.refine` before the handler runs, so it arrives in the ordinary
field shape:

```json
{
  "success": false,
  "requestId": "req_9f3c1a",
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "statusCode": 400,
    "category": "validation",
    "details": { "fields": [ { "path": "cartId", "message": "Either cartId or orderId is required" } ] }
  }
}
```

> 🔴 **Corrected 2026-09-06** (DOC-PROGRAM F-17 class 7). This list said
> ~~`400 PAYMENT_REFERENCE_REQUIRED`~~. That code is in the registry and is raised **nowhere in
> `src/`** — the condition is caught by `InitiatePaymentSchema`'s refine
> (`payments/validators/payment.validators.ts:58`), which reports `path: ['cartId']`. A client
> branching on the payment code never matched, and — the part that actually cost something —
> would not have known to surface the message against the **`cartId` field** the way it does for
> every other validation failure.

### Watching the payment land

`initiate` returns a `transactionId` and usually `status: "PENDING"`. **Branch on `instructions`
first**: `requiresOtp: true` means collect the SMS code and send it to
`POST /api/payments/:transactionId/authorize` before anything reaches the handset. That can happen
for a provider whose `/options` entry said `flow: "PUSH"`, if an administrator switched
aggregators in between. See
[the instructions object](../payments/README.md#the-instructions-object--branch-on-it-do-not-assume).

Then two ways to follow it:

| Call | Auth | Use |
|---|---|---|
| `GET /api/payments/:transactionId` | **required** | Read the transaction's current state |
| `POST /api/payments/verify` | none | Force a re-check with the aggregator that holds the payment, now |

> **⚠️ Breaking change (2026-07-29):** `GET /api/payments/:transactionId` now **requires
> authentication** and returns only the **authenticated customer's own** transaction — it previously
> accepted no credentials, so any payment was readable by id. Send the session cookie
> (`credentials: 'include'`) or a Bearer token when polling. Someone else's transaction, or a
> malformed id, returns `404 PAYMENT_TRANSACTION_NOT_FOUND`.

Webhooks settle the payment regardless of whether the client polls — polling only makes the answer
arrive sooner. Full contract: [../payments/README.md](../payments/README.md).

---

<a name="cod"></a>
## Cash on delivery (COD)

Choosing `paymentMethod: "cash_on_delivery"` at checkout means the customer pays **each delivery
agent in cash at handoff** — one payment per shipment. No call to `/api/payments/initiate` is ever
made for a COD checkout.

**Eligibility** (validated at checkout): physical carts only, **every shop on the order accepts
cash on delivery** (since 2026-10-02 a shop may switch it off — `422 COD_VENDOR_NOT_ACCEPTED`),
and every delivery agency involved must support COD (some also cap the per-order amount).

**Lifecycle of a COD order:**

1. Order created (`paymentStatus: "AWAITING_PAYMENT"`). The vendor prepares and dispatches it —
   COD orders fulfil **before** payment, and are exempt from the unpaid auto-cancel sweep.
2. When a shipment is picked up by the delivery agency, a `codCollections[]` entry appears on the
   [group detail](#get-apicustomerordersgroupscartid) with the exact `expectedAmount` (the goods
   **plus** that parcel's delivery fee when the customer pays delivery — `itemsAmount` +
   `deliveryFeeAmount`, ADR-A11) and the
   customer's secret 6-digit `deliveryCode` (also sent via WhatsApp when possible).
3. At the door: the customer receives the package, **pays the agent in cash**, then gives them the
   code. The verified code atomically records the payment and marks the shipment **delivered** —
   there is no separate confirm-delivery step for COD shipments, and
   [`POST …/confirm-delivery`](#confirm-shipment) rejects them.
4. **If the code never arrives:** the agent marks arrival (`agent_delivered`) and, after 3 days at
   that status, the system records the cash as collected anyway and the shipment becomes
   `delivered`. This exists because a customer can pay and still not produce the code (phone not to
   hand, or unwilling), while an agent who was *not* paid is required to mark the shipment failed →
   returned instead — so a shipment left at `agent_delivered` for the whole window is treated as paid.
   (The window is `EARNINGS_SHIPMENT_AUTO_CONFIRM_DAYS`, 3 days by default; it was 7 until 2026-10-09.) The
   collection is flagged internally as having no code behind it.
5. `paymentStatus` progresses `AWAITING_PAYMENT` → `partially_paid` (some shipments collected) →
   `paid` (all collected). If a shipment fails and is returned, no cash is due for it; an order
   where **nothing** was ever collected and all shipments came back ends `failed`.

> **UI guidance:** display the delivery code with a clear warning — *"only give this code to the
> delivery agent after you have received your package and paid."* The code is the customer's
> proof-of-payment lever; releasing it early is equivalent to signing a receipt.

### POST /api/customer/orders/:orderId/shipments/:shipmentId/resend-delivery-code

Regenerate this shipment's delivery code (e.g. lost, or locked after the agent entered too many
wrong codes) and resend it via WhatsApp. The new code is also returned — it is the customer's own
secret. Rate-limited to one (re)generation per 60 seconds.

**Success (200 OK)**
```json
{
  "success": true,
  "data": {
    "shipmentId": "507f1f77bcf86cd799439100",
    "deliveryCode": "391847",
    "expectedAmount": 15000,
    "currency": "XAF"
  },
  "message": "A new delivery code was generated. Give it to the agent only after you have received and paid for your package."
}
```

**Errors:** `404 ORDER_NOT_FOUND` / `404 SHIPMENT_NOT_FOUND` (not this customer's), `404
COD_COLLECTION_NOT_FOUND` (no pending collection — not a COD shipment, not picked up yet, or
already collected), `429 COD_CODE_RESEND_TOO_SOON` (`details.retryInSeconds`).

---

## PATCH /api/customer/orders/:id/confirm-delivery

Confirm receipt/satisfaction. Confirmable once fulfilment is `delivered` (physical) or
`fulfilled` (digital) and the order has not already been completed. Completing the order
no longer starts the escrow hold: since 2026-10-05 that runs from delivery (3 days by default,
`EARNINGS_HOLD_DAYS`). A parcel the customer does not confirm is confirmed for them 3 days after the
agent marked it delivered (`EARNINGS_SHIPMENT_AUTO_CONFIRM_DAYS`; 7 until 2026-10-09).

**`protection` (2026-10-10).** Every order read carries
`protection: { days, startsAt, endsAt, status, onHold, problemReported }`: the window in which
Wi-Mall can still settle a problem out of the order's money. It opens at delivery, lasts `days`,
and a problem the customer reports inside it puts the money on hold (`endsAt` is then `null`).
Render the deadline from it and never hardcode the number of days. See
[FRONTEND-CHANGELOG-wi-mall-protection.md](../FRONTEND-CHANGELOG-wi-mall-protection.md).

> **Already completed?** Read `completion.confirmedAt` on the order — it is non-null exactly
> when this endpoint would answer `409 EARNINGS_ALREADY_COMPLETED`. Fulfilment does not move on
> confirmation, so it cannot answer this question; see
> [what every order object carries](#what-every-order-object-now-carries).

> **Physical orders:** `fulfillment_status` only reaches `delivered` once every shipment of the
> order has been individually confirmed via
> [`POST /api/customer/orders/:orderId/shipments/:shipmentId/confirm-delivery`](#confirm-shipment)
> below — at that point completion has already fired automatically. This endpoint is the primary
> path for **digital** orders (`fulfilled`); for physical orders it mainly exists as an idempotent
> fallback (returns `409 EARNINGS_ALREADY_COMPLETED` if the last shipment confirmation already
> completed the order).

### Response

**Success (200 OK)**
```json
{
  "success": true,
  "data": {
    "order_id": "507f1f77bcf86cd799439011",
    "completed_at": "2026-06-28T12:00:00.000Z"
  }
}
```

---

<a name="confirm-shipment"></a>
## POST /api/customer/orders/:orderId/shipments/:shipmentId/confirm-delivery

Confirm **one shipment's** delivery. A physical order can be split across several delivery
agencies (one shipment per agency) — each shipment needs its own customer confirmation once the
agency/agent reports it delivered (`shipment.status = 'agent_delivered'`), since packages from
different agencies can arrive on different days.

Once every shipment on the order has been confirmed this way, the order's own
`fulfillment_status` becomes `delivered` **and its `completion` (escrow-release gate) fires
automatically** — no separate call to `PATCH /:id/confirm-delivery` is needed.

### Response

**Success (200 OK)**
```json
{
  "success": true,
  "data": {
    "id": "664a1f77bcf86cd799439aaa",
    "orderId": "507f1f77bcf86cd799439011",
    "agencyId": "507f1f77bcf86cd799439bbb",
    "agentId": "507f1f77bcf86cd799439ccc",
    "status": "delivered",
    "trackingNumber": "FDO-260730-142309-K7Q2M",
    "orderFulfillmentStatus": "partially_delivered"
  }
}
```

`orderFulfillmentStatus` reflects the order-wide state right after this confirmation —
`partially_delivered` while other shipments are still outstanding, `delivered` once this was the
last one.

### Errors

| HTTP | Code | When |
|---|---|---|
| 404 | `ORDER_NOT_FOUND` | Order not found. |
| 403 | `SHIPMENT_ACCESS_DENIED` | Order belongs to another customer. |
| 404 | `SHIPMENT_NOT_FOUND` | Shipment not found, or doesn't belong to this order. |
| 409 | `SHIPMENT_ALREADY_CONFIRMED` | Shipment already confirmed as delivered. |
| 422 | `SHIPMENT_CONFIRMATION_NOT_ALLOWED` | Shipment hasn't reached `agent_delivered` yet, **or the order is cash-on-delivery** (`details.paymentMethod`) — see below. |

> **Not for COD.** A cash-on-delivery order is confirmed by giving the agent your delivery code, not
> by calling this endpoint — the code is what records the payment and marks the shipment delivered in
> the same step. Calling it on a COD order returns `422 SHIPMENT_CONFIRMATION_NOT_ALLOWED`. Don't show
> a confirm-delivery action for COD shipments; show the delivery code instead.

---

## POST /api/customer/orders/:id/cancel

Customer-initiated cancellation, gated by the vendor's **cancellation policy**.

**Constraints:**
- Only **pre-shipment** orders (`fulfillment_status` is `pending` or `processing`).
- Only **unpaid** orders (`payment_status` is `pending` or `AWAITING_PAYMENT`). For a **paid**
  order, this endpoint returns `422 ORDER_CANCEL_REQUIRES_REFUND` — use the vendor refund flow
  instead (this endpoint performs no refund).
- **COD orders**: additionally, no shipment may have left the agency yet (all still
  `pending`/`assigned`). Once a package is `picked_up` or beyond, the handoff / failed-delivery
  flow owns the outcome — the customer can still refuse at the door (no cash changes hands and
  the shipment is returned).
- The vendor's `cancellation_policy` must permit it (`cancellable` flag + `cancellation_deadline`).
  Orders have no firm delivery date, so delivery-date-based deadlines fall back to
  creation-based handling.

On success the order is set to `fulfillment_status='cancelled'`, `payment_status='failed'`, a
timeline event is appended, and an `order.cancelled` event is emitted (drives vendor notifications).

### Request Body

```json
{ "reason": "Changed my mind" }
```

- `reason` *(string, optional, ≤ 500 chars)*.

### Response

**Success (200 OK)**
```json
{
  "success": true,
  "data": {
    "order_id": "507f1f77bcf86cd799439011",
    "fulfillment_status": "cancelled"
  },
  "message": "Order cancelled"
}
```

### Errors

| HTTP | Code | When |
|---|---|---|
| 404 | `ORDER_NOT_FOUND` | Order not found / not this customer's. |
| 403 | `EARNINGS_FORBIDDEN` | Order belongs to another customer. |
| 409 | `ORDER_ALREADY_CANCELLED` | Order is already cancelled. |
| 422 | `ORDER_NOT_CANCELLABLE` | Past `pending`/`processing`, or payment state not unpaid. |
| 422 | `ORDER_CANCEL_REQUIRES_REFUND` | Order is paid — use the refund flow. |
| 422 | `CANCELLATION_NOT_ALLOWED` | Vendor cancellation policy disallows it (see `details`). |

> **Auto-cancellation.** Independently of this endpoint, a daily background sweep cancels
> orders left unpaid past the vendor's configured window
> (`auto_cancel_unpaid_days`, default 3). See
> [vendor/profile.md](../vendor/profile.md#put-apivendorprofileauto-cancel-unpaid-days).
> **Cash-on-delivery orders are exempt** — they are unpaid until handoff by design.

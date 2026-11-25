# Agency Shipments

**Verified against source on 2026-09-08** — every route, the status enum and transition map, the three status subsets, the COD `delivered` refusal, the reject reason set and note rule, the tracking-number format and the `FileDetail` shape, against `jovi-mall/src/modules/shipments/`, `src/modules/cod/`, `src/modules/delivery/agency.routes.ts` and `src/modules/tracking-integration/`.

## Base Path

```
/api/agency
```

## Authentication

**Authorization**: Agency access required. Bearer token with `agency` role.

## Endpoints

- [`GET /api/agency/shipments`](#list) — shipments assigned to this agency (filters: status, search, **drop-off region, pickup region, depot**)
- [`GET /api/agency/regions`](#regions) — the regions of this agency's country, for the two region filters
- [`GET /api/agency/shipments/:id`](#detail) — full shipment detail
- [`PATCH /api/agency/shipments/:id/status`](#status) — advance a shipment (picked up, in transit, delivered by agent, failed/retry)
- [`POST /api/agency/shipments/:id/reject`](#reject) — decline an assigned shipment
- [`GET|POST /api/agency/shipments/:id/delivery-fee-proposals`](#delivery-fee-proposals) — propose a different delivery fee for this shipment (vendor approves) · `POST …/:proposalId/withdraw`
- [`PATCH /api/agency/shipments/:id/assign-agent`](#assign-agent) — **offer** the shipment to one of this agency's agents (agent-acceptance workflow)
- `GET /api/agency/shipments/:id/delivery-proof/file` — the proof photograph's **bytes**, scoped exactly like `GET /:id` (not yours, or no proof: **404**, never 403)

> ⚠ **The agency has ONE delivery-proof route, not the agent's four.** The bytes are readable;
> the *metadata* is not a separate endpoint on this side — it arrives as `deliveryProof` on
> [`GET /api/agency/shipments/:id`](#detail). Attaching and removing a proof are the agent's
> (`agent.routes.ts`), and there is no agency equivalent by design: the agency did not take the
> photograph. See [agent/delivery-proof.md](../agent/delivery-proof.md) for the full shape.
>
> Added here **2026-09-06** (DOC-PROGRAM F-17 class 6): the route was served and appeared on
> neither this page nor [assignment.md](assignment.md), only in a changelog.

> **The tracking number is generated, not recorded.** `PATCH /api/agency/shipments/:id/tracking-number`
> **no longer exists** — see [Tracking number](#tracking-number) below. Every shipment is stamped with
> one the moment it is created, and it is read-only on every endpoint.

> **Assignment is now an offer, not a push.** `assign-agent` creates an offer the agent must accept
> (accept / reject / ignore-timeout), and the shipment gains an `agent_id` only on acceptance. The
> full assignment surface — manual offer, auto-assignment, candidate preview, offer cancellation, and
> the auto-assignment toggle — is documented in [assignment.md](assignment.md); the agent's side is
> [agent/offers.md](../agent/offers.md).

Ownership is enforced at the query level on every endpoint below — an agency can only see/act on
shipments whose `agency_id` matches its own. A shipment outside the agency's scope is reported as
`404 SHIPMENT_NOT_FOUND` (existence of other agencies' shipments is never leaked).

> **Visibility gate.** A shipment is created (status `pending`) the moment the customer checks
> out — **before payment, before any vendor review.** Every endpoint here (list, detail, and every
> action) treats a `pending` shipment as if it doesn't exist yet. It only becomes visible once the
> vendor explicitly dispatches the paid order via
> [`POST /api/vendor/orders/:id/dispatch`](../vendor/orders.md#dispatch) (or the vendor has
> `auto_redirect_orders_to_agency` enabled, which does the same thing automatically on payment).
> This is the vendor's review/approval step before an order reaches the agency's dashboard.

---

## Shipment status lifecycle

```
pending → assigned → picked_up → in_transit → agent_delivered → delivered
                  ↘ rejected                ↘ failed → in_transit (retry)
                                                      ↘ returned
          ↘ pending_agency_reassignment (admin agency-deactivation cascade only)

  (agent → agent reassignment, POST .../reassign — see agency/assignment.md)
    assigned                                   → assigned      (pre-pickup: back to queue)
    picked_up / in_transit / failed / returned → handing_over → picked_up (new agent picks up)
                                                               ↘ returned  (handover abandoned)
```

> **Two actors drive this state machine, by the same rules.** The agency does, via `PATCH
> .../status` below; the assigned **agent** does too, via
> [`POST /api/agent/shipments/:id/status`](../agent/shipments.md#status). The transition table is
> **identical** for both — including `handing_over`, so a replacement agent records their own pickup
> after a reassignment. What differs is ownership (your `agency_id` vs their `agent_id`), the
> optional failure reason only the agent may attach, and
> `status_history[].changedByRole`, which records which of you it was.
>
> Either may act at any moment, so both endpoints write through a from-status compare-and-set: the
> loser of a race gets `409 SHIPMENT_STATUS_CONFLICT` and must reload before retrying.

| Status | Set by | Meaning |
|---|---|---|
| `pending` | System | Shipment created at checkout; not yet handed to the agency. **Invisible to the agency.** |
| `assigned` | **Vendor** (dispatch) or System (auto-redirect) | Order paid and dispatched; the agency now owns this shipment — first status the agency can see. |
| `handing_over` | System (`POST .../reassign`, post-pickup) | A picked-up parcel was reassigned off its agent and is being handed over to a replacement. Trackable (the replacement is tracked once they accept), non-terminal — resolves when the new agent sets `picked_up` (or `returned` if the handover is abandoned). **The replacement agent can record that pickup themselves**, from the agent app, just like a first-assigned shipment. See [agency/assignment.md](./assignment.md#reassign). |
| `picked_up` | **Agency** or **agent** | Physically picked up / pulled from storage. |
| `in_transit` | **Agency** or **agent** | Out for delivery. |
| `agent_delivered` | **Agency** or **agent** | Agent reports delivered — **awaiting customer confirmation**. |
| `delivered` | **System** (customer confirms, or the 7-day sweep) | Terminal, and neither an agency nor an agent can set it directly. **Prepaid:** the customer confirms via [`POST …/confirm-delivery`](../customer/orders.md#confirm-shipment), or the sweep does it for them after 7 days at `agent_delivered`. **COD:** the agent submits the customer's delivery code, or — after 7 days at `agent_delivered` — the sweep records the cash as collected without one. COD never reaches `delivered` without a cash collection behind it. |
| `failed` | **Agency** or **agent** | A delivery attempt failed (e.g. customer unreachable). Non-terminal — the parcel is still with the agent. When the **agent** reports it they may attach a reason + note, appended to the shipment's `deliveryFailures` log; the agency endpoint records none. |
| `returned` | **Agency** or **agent** | Terminal. Goods returned after a failed attempt. Same optional agent-supplied reason as `failed`. |
| `rejected` | **Agency** (`POST .../reject`) | Terminal for this shipment. Agency declined the assignment; its items move to `pending_agency_reassignment` for the vendor to reroute. |
| `pending_agency_reassignment` | System | Awaiting a new agency (rejection, or admin deactivated this agency). |

Every status change is appended to `status_history` (`{ status, changedAt, changedByRole }`),
which feeds the merged multi-agency timeline returned on the [shipment detail](#detail) endpoint
and on the vendor's `GET /api/vendor/orders/:id` (`deliveryTimeline`).

<a name="status-subsets"></a>
### ⚠ There are THREE status subsets, and they disagree

The eleven statuses above are grouped **three different ways** for three different purposes, and
no two groupings agree. A dashboard that derives one from another will be wrong — silently, and
in a way that looks like a backend fault.

| Status | **Trackable**<br>(live map) | **Active**<br>(agent capacity) | **Unterminated**<br>(agency plan cap) |
|---|:---:|:---:|:---:|
| `pending` | — | — | ✅ |
| `assigned` | ✅ | ✅ | ✅ |
| `handing_over` | ✅ | ✅ | ✅ |
| `picked_up` | ✅ | ✅ | ✅ |
| `in_transit` | ✅ | ✅ | ✅ |
| `agent_delivered` | ✅ | ✅ | ✅ |
| **`failed`** | **—** | **✅** | **—** |
| `pending_agency_reassignment` | — | — | ✅ |
| `delivered` | — | — | — |
| `returned` | — | — | — |
| `rejected` | — | — | — |
| | **5 statuses** | **6 statuses** | **7 statuses** |

| Subset | Source | What it decides |
|---|---|---|
| `TRACKABLE_SHIPMENT_STATUSES` | `src/modules/tracking-integration/services/visible-agents.service.ts:25-31` | whether this agency may watch the agent, and whether geo-tracker opens a tracking session |
| `ACTIVE_SHIPMENT_STATUSES` | `src/modules/agents/config/agent.config.ts:164-171` | whether the shipment occupies one of the agent's capacity slots |
| `UNTERMINATED_SHIPMENT_STATUSES` | `src/modules/shipments/shipment.model.ts:33-41` | whether it counts against the agency's plan cap (the soft-cap sweep) |

**1. `failed` is *active* but not *trackable*.** The parcel is still in the agent's van, so it
still consumes a capacity slot — but the shipment is not tracked. **This is the trap:** a
dashboard that builds its live map from its own "active shipments" set will render a marker for a
`failed` shipment, subscribe for that agent, and then show a map that never streams. Build the map
from [`GET /api/agency/tracking/board`](./live-tracking.md) (which selects on
`TRACKABLE_SHIPMENT_STATUSES`) and never from a locally-derived active set.

**2. `failed` is *active* but not *unterminated*.** It does not count against the agency plan cap
even while it occupies an agent's slot. So "shipments against my cap" and "shipments my agents are
carrying" are genuinely different numbers, and neither is wrong.

**3. `pending` and `pending_agency_reassignment` are *unterminated* only.** Neither is trackable
(no agent) nor active (no agent). `pending` is additionally **invisible to the agency** — it has
not been dispatched yet.

**One more rule that is not a status subset.** `trackableShipmentsForAgency` adds
**`agent_id: { $ne: null }`** on top of the trackable statuses (`visible-agents.service.ts:46-52`),
and the source is explicit that this is part of the rule rather than an optimisation: *a shipment
offered but not yet accepted is trackable in status only — there is no agent bound to it, so there
is nobody to track.* So a shipment sitting on an unaccepted offer is `assigned` (a trackable
status) and still absent from the board. It appears the moment the agent accepts.

Each status change also recomputes the parent order's `fulfillment_status` — see
[vendor/orders.md#fulfillment-lifecycle](../vendor/orders.md#fulfillment-lifecycle).

<a name="cod"></a>
### Cash-on-delivery (COD) shipments — different rules

For shipments belonging to a `cash_on_delivery` order (`paymentMethod` on both the
[list](#list) and the [detail](#detail); see [cod-cash-management.md](./cod-cash-management.md) for
the whole cash chain), three rules change:

1. **Visible before payment.** COD orders are unpaid until handoff by design, so the vendor
   dispatches them (or auto-redirect fires) at checkout — the shipment reaches your dashboard
   without any payment.
2. **An agent must have accepted before `picked_up`.** Under the agent-acceptance workflow this now
   holds for **every** shipment (not just COD): `picked_up` on a shipment no agent has accepted fails
   with `SHIPMENT_AGENT_NOT_ASSIGNED`. For COD the agent is also the cash-accountable party, and the
   COD cash-exposure/trust gate is enforced when the offer is made and re-checked on acceptance
   (see [assignment.md](assignment.md)). The customer's delivery code is issued **at acceptance**
   (not at pickup) — they hold it before the agent reaches the door.
3. **`agent_delivered` is ACCEPTED and expected; only `delivered` is refused.** `agent_delivered`
   means *"I am at the door"*, not *"this is delivered"* — for a COD shipment it is a deliberate
   **dead end**, and reaching it is what raises the customer's delivery-code prompt
   (`shipment.service.ts:1421`). From there only the code moves it on: the agent submits it via
   `POST /api/agent/shipments/:id/cod/collect`, which atomically records the cash and marks the
   shipment `delivered`. (A 3-day sweep past the dispute window is the only other exit, and it is
   keyed on a COD shipment *sitting at* `agent_delivered`.) There is no customer app confirmation
   step for COD.

   > ⚠ **This rule read *"`agent_delivered` is rejected"* until 2026-09-06 and was inverted**
   > (DOC-PROGRAM F-43). A dashboard that hid or disabled the `agent_delivered` action for COD
   > shipments — the obvious reading — removed a legitimate agency action **and** removed the very
   > transition that causes the customer's code prompt to be raised, stalling the delivery.
   > `agent_delivered` is in `COLLECTIBLE_SHIPMENT_STATUSES`
   > (`cash-collection.service.ts:58`) alongside `picked_up` and `in_transit`.
   >
   > ⚠ **The refusal of `delivered` is real but its bespoke message is UNREACHABLE**
   > (DOC-PROGRAM F-44, a backend defect left unfixed). `shipment.service.ts:1221` throws
   > *"COD shipments are delivered by the agent submitting the customer delivery code"*, but two
   > layers refuse `delivered` first: it is absent from the Zod `z.enum` on both status endpoints
   > and from every `TRIGGERABLE_TRANSITIONS` value. A client sending `{"status":"delivered"}`
   > therefore gets a **generic** validation error that does not mention the delivery code. The
   > instruction has to come from this page, which is why it is spelled out above.

Both the [list](#list) and the [detail](#detail) carry a `cod` block for these shipments:
`{ expectedAmount, itemsAmount, deliveryFeeAmount, currency, status: "pending" | "collected" | "cancelled" | null, collectedAt }`
(never contains the customer's code). It is `null` on a prepaid shipment.

**`itemsAmount` / `deliveryFeeAmount` (🆕 2026-10-04, [ADR-A11](../../docs/ADR-A11-CUSTOMER-PAID-DELIVERY.md))** split the
cash: `expectedAmount = itemsAmount + deliveryFeeAmount`. `deliveryFeeAmount` is the delivery fee the
**customer** pays the agent in cash with the goods when the shop's delivery terms make the customer pay
(`0` when the shop pays). Your COD handling fee is computed on `itemsAmount` only — never on the delivery
fee — and the delivery fee itself is yours exactly as before (it is the fee the split already divides).

**`status` is `null` before an agent accepts**, and `expectedAmount` is then a **projection** rather
than a snapshot. The cash-collection record is only created at acceptance, so a shipment still out on
offer has no row to report — but that is exactly when you are choosing who to send, and how much cash
a delivery involves is part of that decision. The projected figure is Σ (item price × quantity), the
same arithmetic the collection will snapshot; treat a `null` status as "no agent has taken this yet".

---

<a name="list"></a>
### GET /api/agency/shipments

**Description**: Shipments assigned to this agency, newest first.

**Query Parameters**:
- `status` (string, optional) — filter by shipment status (see lifecycle table above).
  ⚠ **`pending` is NOT accepted here** and returns a `400` validation error — the filter enum is
  the other ten statuses only (`shipment.validator.ts:23`), deliberately, because a `pending`
  shipment is invisible to the agency. Build the filter control from those ten, not from the
  eleven-row lifecycle table.
- `q` (string, optional, **min 2 chars**, max 100) — free-text search over the customer's name and
  phone, the product titles on the shipment, the order number and the tracking number. Identical to
  the agent list's search — see [agent/shipments.md](../agent/shipments.md#list) for the full table.
- `dropoffRegion` (string, optional) — only shipments going **to** this region. A region **key**
  from [`GET /api/agency/regions`](#regions) (`centre`, `far_north`).
- `pickupRegion` (string, optional) — only shipments collected **from** this region. Same keys.
  A shipment with several pickups matches when **any** of them is in the region.
- `depot` (string, optional) — only shipments with at least one item collected from this depot of
  yours. A depot `id` from [`GET /api/agency/magazin`](magazin.md) (`headquarters_addresses[].id`).
- `page` (integer, optional, default 1)
- `limit` (integer, optional, default 20, max 100)

Every filter is optional and they combine (**AND**) with each other and with `status` / `q`. See
[Region and depot filters](#region-filters) below for the rules — in particular that shipments
created **before 2026-11-16 match none of the three**.

Each row also carries `pickup` (where the parcel is collected, with coordinates) and
`deliveryAddress` (the drop-off geocoded at checkout), plus the three money fields below. The
agent-facing `earning` field is **not** included here — it is that agent's contracted cut, not
agency-scoped data; `agencyEarning.agentCut` is the agency's view of the same number.

**Success Response** (`200 OK`):
```json
{
  "success": true,
  "data": [
    {
      "id": "507f1f77bcf86cd799439100",
      "orderId": "507f1f77bcf86cd799439010",
      "agencyId": "507f1f77bcf86cd799439099",
      "agentId": null,
      "status": "assigned",
      "trackingNumber": "FDO-260705-090000-K7Q2M",
      "createdAt": "2026-07-05T09:00:00.000Z",
      "updatedAt": "2026-07-05T09:00:00.000Z",
      "orderNumber": "ORD-2026-000123",
      "paymentMethod": "cash_on_delivery",
      "dropoffRegion": "littoral",
      "pickupRegions": ["littoral"],
      "pickupDepotIds": [],
      "cod": {
        "expectedAmount": 12500,
        "itemsAmount": 11000,
        "deliveryFeeAmount": 1500,
        "currency": "XAF",
        "status": null,
        "collectedAt": null
      },
      "agencyEarning": null,
      "agencyEarningUnavailable": "no_agent",
      "vendor": { "id": "507f1f77bcf86cd799439aaa", "businessName": "Acme Store", "phone": "+237670000001", "verified": true },
      "customer": { "id": "507f1f77bcf86cd799439ccc", "name": "Jane Doe", "phone": "+237670000002" },
      "itemCount": 2,
      "itemImages": [
        { "id": "...", "key": "products/abc.jpg", "url": "https://…/products/abc.jpg", "access": "public", "mimeType": "image/jpeg", "size": 84213, "originalName": "tshirt.jpg" }
      ],
      "pickup": {
        "address": {
          "label": "Acme Warehouse",
          "formattedAddress": "12 Rue Njo-Njo, Bonapriso, Douala, Littoral, Cameroon",
          "addressLine1": "12 Rue Njo-Njo",
          "addressLine2": null,
          "city": "Douala",
          "state": "Littoral",
          "country": "Cameroon",
          "coordinates": { "lat": 4.0421, "lng": 9.7085 }
        },
        "mode": "pickup_based",
        "count": 1
      },
      "deliveryAddress": {
        "label": "Home",
        "formattedAddress": "Carrefour Ndokotti, Douala, Littoral, Cameroon",
        "addressLine1": "Carrefour Ndokotti",
        "addressLine2": null,
        "city": "Douala",
        "state": "Littoral",
        "country": "Cameroon",
        "coordinates": { "lat": 4.0611, "lng": 9.7359 }
      }
    }
  ],
  "meta": { "total": 1, "page": 1, "limit": 20, "pages": 1 }
}
```

**`pickup`** and **`deliveryAddress`** are the shipment's two ends, both in the canonical address
shape. `pickup.mode` is `pickup_based` (collected from the vendor's business address),
`storage_based` (from this agency's own HQ), `mixed` (a shipment whose items come from both), or
`null` when nothing resolved; `pickup.count > 1` means `address` is only the first collection point
and the [detail](#detail) carries the rest. `coordinates` is `null` on legacy addresses that were
never geocoded — clients must handle it. For the map-shaped read of these same two ends across every
active shipment at once, see [live-tracking.md](./live-tracking.md).

<a name="money"></a>
**`paymentMethod`** is `"online"` or `"cash_on_delivery"` — whether the agent has to take money at
the door. **`cod`** is the cash to collect (see [COD shipments](#cod) above), `null` when prepaid.

**`agencyEarning`** is what this delivery is expected to pay **you**, with the agent's cut already
taken out. Present on the list and the [detail](#detail); itemised because each part moves
independently:

| Field | Meaning |
|---|---|
| `amount` | what you keep: `earnedFee − agentCut + codHandlingFee` |
| `deliveryFee` | the gross fee, before anything is carved out |
| `earnedFee` | what this run earns out of it — the same figure unless the shipment already **returned**, when it is your `rto_fee` instead |
| `agentCut` | the bound agent's share under their contract's `fee_split`. Legitimately `0` |
| `codHandlingFee` | your COD handling fee, kept whole and never shared. `0` on a prepaid shipment |
| `currency` | the contract's currency, else the order's |
| `estimated` | always `true` |
| `basis` | `contract_percentage`, `contract_flat` or `contract_salary` (2026-10-02 — the agent is salaried by you off-platform, so `agentCut` is `0` and you keep the whole `earnedFee`) |

⚠️ **An estimate, not a promise.** The contract's `fee_split` is read live again when the money is
actually split, so renegotiating it between now and the delivery changes what is paid. A prepaid
shipment's `deliveryFee` is firm (it was snapshotted when the order was paid); a COD shipment's is
recomputed from your live `policies.pricing` at collection.

When it cannot be quoted, `agencyEarning` is `null` and **`agencyEarningUnavailable`** says why:

| Reason | Meaning |
|---|---|
| `no_agent` | no agent has accepted yet, so there is no `fee_split` to subtract. Quoting the gross fee here would show a number that drops the moment somebody accepts |
| `no_agency_policy` | your `policies.pricing` is not configured, so there is no delivery fee to divide |

Note that a **missing contract is not** a reason: `agentCut` is then `0` and you keep the whole fee,
which is a real answer and exactly what the split will do.

**`itemImages`** is a thumbnail preview of what is in the parcel: **one picture per item**,
deduplicated and capped at **3** — `itemCount` remains the true number of items. Each entry is the
standard file shape `{ id, key, url, access, mimeType, size, originalName }`; always an array, `[]` when
nothing on the shipment has a picture. The picture is the **variant's** own image where the variant
has one, otherwise the product's first image, and it is read **live** rather than snapshotted onto
the order — a vendor who replaces their photo changes what you see. The full per-item gallery is on
the [detail](#detail).

<a name="region-filters"></a>
#### Region and depot filters (2026-11-16)

Three fields on every row (and on the [detail](#detail)) say where the delivery goes and where it is
collected, and the three query filters match on exactly these values:

| Field | Filter | Meaning |
|---|---|---|
| `dropoffRegion` (string \| null) | `?dropoffRegion=` | the customer's region, as a region **key**. `null` when the drop-off has no recognisable region |
| `pickupRegions` (string[]) | `?pickupRegion=` | the region key of every pickup of this shipment, without duplicates. `[]` when none is known |
| `pickupDepotIds` (string[]) | `?depot=` | the ids of **your depots** this shipment is collected from. `[]` when every item is collected at the vendor's own address |

Rules a filter bar should know:

- **Keys, not names.** A region filter takes the `key` from [`GET /api/agency/regions`](#regions)
  (`far_north`), never the display name (`Far North`, `Extrême-Nord`). A value that is not shaped
  like a key (spaces, accents, upper case is folded) is a `400`; a well-formed key that names no
  region of your country simply returns an empty list.
- **Any pickup matches.** One shipment can be collected at two places — two vendor addresses, or a
  vendor address and one of your depots. It is listed under **each** of its pickup regions and each
  of its depots.
- **The primary depot is a real id.** A product stored with you without a chosen depot is collected
  from your **primary** depot (the first one on your Magazin). Its id is what `pickupDepotIds`
  carries, so filtering by the primary depot finds those shipments too — there is no "no depot"
  value to ask for.
- **`pickupDepotIds` is fixed when the shipment is created.** It is a filter value, not the pickup
  address: `pickup` above is still resolved live. If you reorder your depots later, shipments
  already created keep the depot they were created with.
- **When items move, the fields follow.** A vendor (or an administrator) moving items to or from one
  of your shipments re-derives all three for what the shipment now carries.
- ⚠ **Shipments created before 2026-11-16 carry none of the three** — `dropoffRegion: null`,
  `pickupRegions: []`, `pickupDepotIds: []` — and there is **no backfill**, so they match **no**
  region or depot filter. With no filter set they are listed exactly as before. Do not present an
  empty filtered list as "no deliveries in this region" for a date range that reaches back past
  that day.
- A `400` on `depot` means the value is not a 24-character id. A depot id that is not one of yours
  returns an empty list, not an error.

<a name="regions"></a>
### GET /api/agency/regions

**Description**: The regions of the country your agency is registered in — the values the
`dropoffRegion` and `pickupRegion` filters take. Takes no parameters.

**Success Response** (`200 OK`):
```json
{
  "success": true,
  "data": {
    "country": "CM",
    "regions": [
      { "key": "adamaoua", "label": "Adamaoua", "name": { "en": "Adamaoua", "fr": "Adamaoua" } },
      { "key": "centre", "label": "Centre", "name": { "en": "Centre", "fr": "Centre" } },
      { "key": "far_north", "label": "Far North", "name": { "en": "Far North", "fr": "Extrême-Nord" } },
      { "key": "littoral", "label": "Littoral", "name": { "en": "Littoral", "fr": "Littoral" } }
    ]
  }
}
```

(Cameroon has ten; four are shown.)

| Field | Meaning |
|---|---|
| `country` | your registered country (ISO-2), or `null` while it is not set yet |
| `regions[].key` | **what to send** as `dropoffRegion` / `pickupRegion`, and what `dropoffRegion` / `pickupRegions` hold |
| `regions[].label` | the English name — the spelling addresses are stored with |
| `regions[].name` | the name per language (`en`, `fr`); show the one matching your interface |

`regions` is `[]` — never an error — when your country is not set yet (onboarding not finished) or
has no region list. The same keys are the ones your `coverage_areas` use ([magazin.md](magazin.md)).

---

<a name="detail"></a>
### GET /api/agency/shipments/:id

**Description**: Full detail for one of the agency's own shipments — items (each with its own
pickup location, #3), vendor (#4), customer + delivery address (#5), assigned agent, status
history, and the parent order's merged multi-agency timeline.

`paymentMethod`, `cod`, `agencyEarning` and `agencyEarningUnavailable` mean exactly what they do on
the [list](#money). One field is detail-only: **`orderValue`** is the value of the **whole order**,
which is not the same as `cod.expectedAmount` — an order can split into several shipments across
several agencies, and `cod.expectedAmount` is only this shipment's share of the cash. Do not conflate
them.

`dropoffRegion`, `pickupRegions` and `pickupDepotIds` (2026-11-16) are on the detail too, with the
meaning given under [Region and depot filters](#region-filters) — omitted from the example below
for brevity.

The `vendor` block is present on **every** shipment, including one whose items were already sitting
in your own magazin (`pickup.mode: "storage_based"`) — `businessName` is the vendor's store name, and
who supplied the goods does not depend on where you collect them.

`vendor.verified` (detail **and** list) is the vendor's KYC verdict (`kyc_details.legit_verified`),
and `agent.verified` (detail) the agent's (`kyc.status === "verified"`). Both drive the verified badge
beside the name; neither is ever absent.

**Success Response** (`200 OK`):
```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439100",
    "orderId": "507f1f77bcf86cd799439010",
    "orderNumber": "ORD-2026-000123",
    "agencyId": "507f1f77bcf86cd799439099",
    "agentId": "507f1f77bcf86cd799439077",
    "status": "picked_up",
    "trackingNumber": "FDO-260705-090000-K7Q2M",
    "paymentMethod": "cash_on_delivery",
    "cod": {
      "expectedAmount": 12500,
      "itemsAmount": 11000,
      "deliveryFeeAmount": 1500,
      "currency": "XAF",
      "status": "pending",
      "collectedAt": null
    },
    "orderValue": { "total": 12500, "currency": "XAF" },
    "agencyEarning": {
      "amount": 1300,
      "currency": "XAF",
      "estimated": true,
      "deliveryFee": 1500,
      "earnedFee": 1500,
      "agentCut": 450,
      "codHandlingFee": 250,
      "basis": "contract_percentage"
    },
    "agencyEarningUnavailable": null,
    "items": [
      {
        "orderItemId": "507f1f77bcf86cd799439055",
        "productId": "507f1f77bcf86cd799439066",
        "quantity": 2,
        "title": "T-Shirt",
        "sku": "TSHIRT-RED-L",
        "variantTitle": "Size: Large, Color: Red",
        "images": [
          { "id": "...", "key": "products/abc.jpg", "url": "https://…/products/abc.jpg", "access": "public", "mimeType": "image/jpeg", "size": 84213, "originalName": "tshirt.jpg" },
          { "id": "...", "key": "products/def.jpg", "url": "https://…/products/def.jpg", "access": "public", "mimeType": "image/jpeg", "size": 91002, "originalName": "tshirt-back.jpg" }
        ],
        "pickupLocation": {
          "mode": "pickup_based",
          "alreadyInYourStorage": false,
          "address": { "label": "Main Shop", "addressLine1": "12 Rue du Marché", "addressLine2": null, "city": "Douala", "state": "Littoral" }
        }
      },
      {
        "orderItemId": "507f1f77bcf86cd799439056",
        "productId": "507f1f77bcf86cd799439067",
        "quantity": 1,
        "title": "Bulk Rice 25kg",
        "sku": "RICE-25KG",
        "variantTitle": null,
        "images": [],
        "pickupLocation": {
          "mode": "storage_based",
          "alreadyInYourStorage": true,
          "address": { "label": "HQ Warehouse", "city": "Douala" }
        }
      }
    ],
    "agency": {
      "id": "507f1f77bcf86cd799439099",
      "name": "Douala Express Logistics",
      "logo": { "id": "...", "key": "images/2026/07/logo.png", "url": "https://…/logo.png", "access": "public", "mimeType": "image/png", "size": 8213, "originalName": "logo.png" },
      "supportPhone": "+237670000009",
      "supportEmail": "support@douala-express.cm",
      "supportWhatsapp": null,
      "verified": true
    },
    "vendor": { "id": "507f1f77bcf86cd799439aaa", "businessName": "Acme Store", "phone": "+237670000001", "email": "acme@example.com", "verified": true },
    "customer": {
      "id": "507f1f77bcf86cd799439ccc",
      "name": "Jane Doe",
      "phone": "+237670000002",
      "email": "jane@example.com",
      "deliveryAddress": {
        "label": "Home",
        "addressLine1": "12 Rue de la Paix",
        "addressLine2": null,
        "city": "Douala",
        "state": "Littoral",
        "country": "CM"
      }
    },
    "agent": { "id": "507f1f77bcf86cd799439077", "name": "Paul Biya Jr.", "phone": "+237670000003", "avatar": null, "verified": true },
    "handover": null,
    "statusHistory": [
      { "status": "assigned", "changedAt": "2026-07-05T09:00:00.000Z", "changedByUserId": null, "changedByRole": "system" },
      { "status": "picked_up", "changedAt": "2026-07-05T14:00:00.000Z", "changedByUserId": "507f...", "changedByRole": "agency" }
    ],
    "rejection": null,
    "customerConfirmation": null,
    "orderTimeline": [
      { "shipmentId": "507f1f77bcf86cd799439100", "agencyId": "507f1f77bcf86cd799439099", "agencyName": "FastShip Agency", "status": "assigned", "changedAt": "2026-07-05T09:00:00.000Z", "changedByRole": "system" },
      { "shipmentId": "507f1f77bcf86cd799439100", "agencyId": "507f1f77bcf86cd799439099", "agencyName": "FastShip Agency", "status": "picked_up", "changedAt": "2026-07-05T14:00:00.000Z", "changedByRole": "agency" }
    ]
  }
}
```

**`agency`** is the shipment's own agency — your business name, logo and support contacts, from your
magazin. It is here because the agency and agent detail views are one payload, and the agent (who
serves several agencies) needs it; on your own view it simply echoes you.

**`items[].images`** is **every** picture of that item, thumbnail first — enough to identify a parcel
by sight rather than by reading labels. `images[0]` is exactly the picture the list shows in
`itemImages` for the same item, so one thumbnail component serves both. Always an array, `[]` when
the item has no picture. Same selection and freshness rules as `itemImages` above (variant image
first, product image as fallback, resolved live).

`handover` is non-null only for a **reassigned** shipment — the collection point the replacement agent
uses, and where it came from:

```json
"handover": {
  "pickup": {
    "source": "previous_agent_location",   // original_pickup | agency_business | manual
    "label": "Handover with Jean (last known location)",
    "address": { "line1": "Rue Joffre", "line2": null, "city": "Douala", "state": "Littoral", "country": null },
    "location": { "type": "Point", "coordinates": [9.7043, 4.0483] },
    "note": null,
    "is_fallback": false
  },
  "fromAgentId": "507f...", "fromStatus": "in_transit", "reassignedAt": "2026-07-06T08:00:00.000Z"
}
```

How the pickup is chosen (and how the agency overrides it) is documented under
[agency/assignment.md → reassign](./assignment.md#reassign).

> **`items[].pickupLocation`** — each product is individually configured by its vendor (subject to
> this agency's own policy — see [Delivery Agencies](../vendor/delivery-agencies.md) and
> [Vendor Products](../vendor/products.md#update-product)), so a single shipment can mix items with
> different pickup locations even though they're all the same vendor. `mode: "storage_based"` /
> `alreadyInYourStorage: true` means the item already sits in the agency's own warehouse — nothing
> to go collect (`address` is the agency's own HQ, resolved live, not vendor-specific). `mode:
> "pickup_based"` / `alreadyInYourStorage: false` means the agency must collect from the specific
> vendor business address the vendor chose for that product — `address` is a **snapshot** taken
> when the order was placed, so it stays accurate even if the vendor edits/removes that address
> later. `pickupLocation` is `null` only for shipments whose order predates this feature.
>
> **`orderTimeline`** — every shipment of the parent order (not just this one), so a multi-agency
> order shows the full cross-agency flow, not just this agency's slice.

**Error Responses**:
- `404` – `SHIPMENT_NOT_FOUND` – Shipment does not exist or is not handled by this agency.

---

<a name="status"></a>
### PATCH /api/agency/shipments/:id/status

**Description**: Advance a shipment through the agency-triggerable states. Mirrors the new status
onto every order item riding this shipment and recomputes the order's `fulfillment_status`, all in
one transaction.

**Request Body**:
```json
{ "status": "picked_up" }
```
- `status` (string, required) — one of `picked_up`, `in_transit`, `agent_delivered`, `failed`,
  `returned`. Must be a valid transition from the shipment's current status (see lifecycle table
  above) — e.g. `picked_up` is only valid from `assigned`, `agent_delivered` only from
  `in_transit`. `agent_delivered` may also move to `failed`: a claim of arrival is not proof of
  one, and the customer may be out, refuse the parcel, or (COD) refuse to pay.

`agent_delivered` means **"the agent is at the door"**, not "this is delivered". What turns it into
`delivered` depends on how the order was paid, and neither is a status change:

| Paid | `agent_delivered` → `delivered` when | Auto-confirm? |
|---|---|---|
| Online | the **customer** confirms that shipment ([customer orders](../customer/orders.md)) | Yes — after a **3-day** dispute window (`EARNINGS_SHIPMENT_AUTO_CONFIRM_DAYS`; 7 until 2026-10-09) |
| COD | the **agent submits the customer's delivery code** ([`collect`](../agent/cod-cash.md#collect)) | Yes — after **3 days** the cash is recorded as collected *without* a code |

> **COD:** `delivered` is rejected as a status change — a recorded cash collection is the only way
> there, so `delivered` and "cash collected" are always the same event. The normal route is the agent
> submitting the customer's code: the response to `agent_delivered` carries `requiresDeliveryCode:
> true`, the agent app's cue to ask for it.
>
> If the shipment sits at `agent_delivered` for **3 days** with no code, the auto-confirm sweep records
> the cash as **collected without a code** (`verification.method: "auto_no_code"`), marks the shipment
> `delivered`, and makes the **agent** liable for that cash — leaving a shipment at `agent_delivered`
> for the whole window is treated as an implicit assertion that the cash was taken. So an agent who was
> **not** paid must move the shipment `failed` → `returned` **within the window**, or they will be
> booked as holding cash they never collected. This auto-collect never releases anyone's earnings
> prematurely: COD earnings carry `requires_cash_settlement` and cannot release until the platform
> physically holds the remitted cash (see [cod-cash-management.md](./cod-cash-management.md)).
>
> `picked_up` additionally requires an assigned agent (`SHIPMENT_AGENT_NOT_ASSIGNED`). A `returned` COD
> shipment voids its pending cash collection.

**Success Response** (`200 OK`):
```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439100",
    "orderId": "507f1f77bcf86cd799439010",
    "agencyId": "507f1f77bcf86cd799439099",
    "agentId": "507f1f77bcf86cd799439077",
    "status": "agent_delivered",
    "trackingNumber": "FDO-260705-090000-K7Q2M",
    "requiresDeliveryCode": true,
    "nextAction": "Ask the customer for their delivery code and submit it to record the cash and complete the delivery.",
    "createdAt": "2026-07-05T09:00:00.000Z",
    "updatedAt": "2026-07-05T14:00:00.000Z"
  },
  "message": "Shipment status updated"
}
```

`requiresDeliveryCode` is `true` only for a COD shipment that just reached `agent_delivered`;
`nextAction` accompanies it. Both are absent/false otherwise. `recordedFailure` is always `null`
here — reasons are recorded only when the **agent** reports the outcome
([agent/shipments.md](../agent/shipments.md#status)).

**Error Responses**:
- `404` – `SHIPMENT_NOT_FOUND` – Shipment does not exist or is not handled by this agency.
- `400` – `SHIPMENT_INVALID_STATUS_TRANSITION` – Not a valid transition from the current status. `details` includes `{ from, to, allowed }`.
- `409` – `SHIPMENT_STATUS_CONFLICT` – The shipment moved between your read and your write — the assigned **agent** (or another dashboard session) transitioned it first. `details` includes `{ expectedStatus, to }`. **Reload the shipment and decide again** rather than blind-retrying the same body: the correct next status may have changed. Same handling as `SHIPMENT_CANCEL_CONFLICT` / `SHIPMENT_REASSIGNMENT_CONFLICT`.
- `422` – `SHIPMENT_AGENT_NOT_ASSIGNED` – `picked_up` requested but no agent has accepted the shipment yet.
- `409` – `SHIPMENT_DELIVERY_FEE_PENDING` – **New 2026-10-02.** `picked_up` requested while a [delivery-fee proposal](#delivery-fee-proposals) awaits the vendor. `details.proposalId`. Wait for the vendor, or withdraw it.

---

<a name="reject"></a>
### POST /api/agency/shipments/:id/reject

**Description**: Decline an assigned shipment before picking it up. Its items move to
`pending_agency_reassignment` so the vendor can route them to another agency via the existing
`PATCH /api/vendor/orders/:id/delivery-agency` endpoint — no separate reassignment flow needed.

Only allowed while the shipment is still `assigned` (not yet picked up).

**Request Body**:
```json
{ "reason": "other", "note": "Bike courier off sick today; no cover until Monday." }
```
- `reason` (string, required) — one of `out_of_coverage_area`, `capacity_exceeded`,
  `invalid_address`, `vendor_item_not_ready`, `platform_intervention`, `other`. Fixed set,
  not free text. `platform_intervention` is the **administrator's** reason (a platform
  cancellation through the internal admin API); an agency has no reason to send it, and a
  rejection carrying it that an agency did send still records `changed_by_role: 'agency'`.
- `note` (string, optional; **required when `reason` is `other`**) — free-text explanation,
  max **200** characters. The four concrete reasons are self-describing, so a note is optional
  for them; `other` is not, so it must be accompanied by a note. Persisted on the shipment's
  `rejection` and shown to the vendor on their order view.

The vendor whose order this is receives a `shipment.rejected` notification (in-app + push, with a
deep-link to the order) and sees the `reason` + `note` on the order's per-item delivery detail, so
they know why it was declined before rerouting.

**Success Response** (`200 OK`):
```json
{
  "success": true,
  "data": {
    "id": "507f1f77bcf86cd799439100",
    "orderId": "507f1f77bcf86cd799439010",
    "agencyId": "507f1f77bcf86cd799439099",
    "agentId": null,
    "status": "rejected",
    "trackingNumber": "FDO-260705-090000-K7Q2M",
    "createdAt": "2026-07-05T09:00:00.000Z",
    "updatedAt": "2026-07-05T09:30:00.000Z"
  },
  "message": "Shipment rejected"
}
```

**Error Responses**:
- `404` – `SHIPMENT_NOT_FOUND` – Shipment does not exist or is not handled by this agency.
- `422` – `SHIPMENT_REJECTION_NOT_ALLOWED` – Shipment has already been picked up (or otherwise isn't `assigned`). `details.status` shows the current status.
- `409` – `SHIPMENT_STATUS_CONFLICT` – **New.** The shipment moved between the read that
  validated this rejection and the write: an agent picked it up, or a second rejection
  landed first. Reload and retry. Previously this path wrote blindly, so both racing
  rejections appeared to succeed and each fired its own post-commit block (offer
  cancellation, capacity release, vendor notification) for a status nobody was in.
- `400` – validation error – `reason` missing/invalid, `note` longer than 200 chars, or `note` missing when `reason` is `other`.

**Declining after a rejected fee proposal (2026-10-02).** This endpoint is also the agency's
answer when the vendor **rejects** a [delivery-fee proposal](#delivery-fee-proposals): decline,
and the vendor routes the items to another agency. It works **even if an agent has already
accepted the offer** (the shipment is still `assigned` until pickup). In that case the existing
mechanics release the agent — pending offers cancelled, their capacity slot returned, and a
`rejected` tracking event that makes geo-tracker release (not terminate) their session — and,
new, a COD shipment's still-pending **delivery code is cancelled** (the items get a fresh
shipment and code at the next agency), and any **pending fee proposal is withdrawn** (by
`system`, `withdrawalReason: "shipment_declined"`). After pickup a decline is not possible
(`422 SHIPMENT_REJECTION_NOT_ALLOWED`) — that is what the fee proposal's pickup block is for.
⚠ **Nor on a `handing_over` shipment**, although that status IS inside the fee-proposal window: this
endpoint accepts `assigned` only (`ShipmentService.reject`), so after a rejected proposal on a
hand-over the choices are one more proposal or the original fee.

---

<a name="delivery-fee-proposals"></a>
### Delivery-fee proposals (2026-10-02)

> **Customer-paid shipments (ADR-A11, 2026-10-04).** On a shipment whose delivery the CUSTOMER
> pays (`deliveryPayer: 'customer'`) the same endpoints work, but the **customer** answers:
> a **lower** fee applies the moment you propose it (the proposal comes back `approved`,
> `approver: 'none'`; online the customer is refunded, COD the cash to collect drops); a **higher**
> fee waits for the customer (`approver: 'customer'`). COD: their approval raises the cash to
> collect at once. Online: their approval asks them to pay the difference, and the fee applies —
> and pickup unblocks — when that payment succeeds. The vendor-net ceiling does not apply (the
> vendor's net does not move) and neither does `max_fee_per_shipment` (D-9). You may edit a
> pending increase until the customer approves it (an edit that would LOWER it →
> `422 DELIVERY_FEE_PROPOSAL_DIRECTION_CHANGED`: withdraw and propose the lower fee instead), and
> withdraw it unless their top-up payment is live (`409 DELIVERY_FEE_TOPUP_IN_PROGRESS`). A
> rejection reaches you as before, naming the customer. Proposals with `origin: 'change_agency'`
> are raised by the platform when a vendor moves a parcel to you; you have no verb on them and are
> paid your price whatever the customer answers.

<a name="combined-delivery-requests"></a>
### Combined delivery-price requests (ADR-A11 D-8)

A customer may ask you for ONE price on ≥ 2 of their parcels from one checkout that you carry
(customer-paid, not picked up). You are notified (`combined_delivery_request.received`).

- `GET /api/agency/combined-delivery-requests?status=open|answered|declined|cancelled&page=&limit=` →
  `{ data: [{ id, cartId, agencyId, currency, status, note, shipments: [{ shipmentId, orderId, feeAtRequest }], answer, declineNote, createdAt, closedAt }], meta: { total, page, limit, totalPages } }`
- `POST /api/agency/combined-delivery-requests/:requestId/respond` — either
  `{ "fees": [{ "shipmentId": "…", "proposedFee": 1200 }], "note": "…" }` (each fee **lower** than the
  parcel's current fee; each becomes an applied decrease, `origin: 'combined_request'`) or
  `{ "decline": true, "note": "…" }`. Answers `{ request, failed: [{ shipmentId, code }] }` — a parcel
  picked up meanwhile is reported in `failed`, never silently skipped.
  Errors: `422 COMBINED_DELIVERY_RESPONSE_INVALID` (`details.reason`), `409 COMBINED_DELIVERY_REQUEST_NOT_OPEN`,
  `404 COMBINED_DELIVERY_REQUEST_NOT_FOUND`.

The delivery fee a shipment carries is computed from your `policies.pricing` by the weight/region
formula ([ADR-A11](../../docs/ADR-A11-CUSTOMER-PAID-DELIVERY.md), live since 2026-10-04):
`base_rate_first_kg + additional_per_kg × (kg − 1)` (+ `out_of_region_surcharge`) for a
vendor-collected item and/or `local_delivery_fee` (or `out_of_region_delivery_fee`) `+
pick_pack_fee_per_order` for a warehoused one, capped at your `max_fee_per_shipment` when set. kg =
the shipment's weight rounded up (minimum 1; an item with no weight counts 1 kg per unit). The fee is
posted (snapshotted) at checkout. The **vendor** pays the fee out of their net; the customer
never sees it. When one particular parcel needs a different price (bulky, far, awkward), you
propose one for **that shipment**, and the vendor approves or rejects it.

**Rules**
- **Window**: only before pickup — shipment `status` `assigned` or `handing_over`. Anything else →
  `422 DELIVERY_FEE_PROPOSAL_WINDOW_CLOSED` (`details.status`, `details.allowed`).
- **Pickup is blocked while one is pending**: `PATCH …/status` → `picked_up` (yours or your
  agent's) answers `409 SHIPMENT_DELIVERY_FEE_PENDING` (`details.proposalId`) until the vendor
  answers or you withdraw. Shipment payloads carry `deliveryFeeProposalPending` +
  `pendingDeliveryFeeProposalId` so you can grey out the button.
- **One pending per shipment** (`409 DELIVERY_FEE_PROPOSAL_ALREADY_PENDING`, `details.proposalId`),
  and **at most two non-withdrawn proposals per shipment** — the first, and **one more after a
  rejection** (`422 DELIVERY_FEE_PROPOSAL_LIMIT_REACHED`, `details.used/max`). Withdrawn ones do not count.
- **Fee**: integer ≥ 0 in minor units, different from the current fee
  (`422 DELIVERY_FEE_PROPOSAL_NO_CHANGE`, `details.currentFee`). Up **or** down — every change
  needs the vendor.
- **Ceiling**: the platform's 30% delivery-cost cap does **not** apply to a negotiated fee. The
  only limit: it must leave the vendor earning **more than 0** on the unit the earnings split
  uses (the whole order for an online-paid order, this shipment for cash on delivery), after
  commission, the bargain fee and — COD — your COD handling fee. Otherwise
  `422 DELIVERY_FEE_PROPOSAL_VENDOR_NET_NOT_POSITIVE` (no numbers in `details`, by design).
  Checked when you propose and again when the vendor approves.
- **Your agents** may propose too, only on shipments they hold the accepted offer for, and only
  while you have `agentsCanProposeDeliveryFee: true` in
  [assignment settings](./assignment.md#settings). You may withdraw their proposals.

#### GET /api/agency/shipments/:id/delivery-fee-proposals
Every proposal on the shipment, newest first (also on the detail as `deliveryFeeProposals`).

#### POST /api/agency/shipments/:id/delivery-fee-proposals
```json
{ "proposedFee": 2500, "reason": "Two 25 kg sacks — needs a van, not a bike" }
```
`reason` is required (3–500 chars). `201` with the proposal:
```json
{
  "success": true,
  "message": "Delivery-fee proposal sent to the vendor",
  "data": {
    "id": "66fd…01",
    "shipmentId": "66fc…aa",
    "orderId": "66fb…10",
    "agencyId": "66f0…99",
    "proposedBy": { "role": "agency", "userId": "66e1…01", "agentId": null },
    "currency": "XAF",
    "feeBefore": 1500,
    "proposedFee": 2500,
    "reason": "Two 25 kg sacks — needs a van, not a bike",
    "status": "pending",
    "respondedBy": null,
    "rejectionNote": null,
    "withdrawalReason": null,
    "availableActions": ["withdraw"],
    "createdAt": "2026-10-02T09:00:00.000Z",
    "updatedAt": "2026-10-02T09:00:00.000Z"
  }
}
```
`status` is `pending | approved | rejected | withdrawn`. `respondedBy.role` is `vendor`,
`agency`, `agent` or `system` (an automatic withdrawal: `withdrawalReason`
`shipment_declined` or `agent_detached`). `availableActions` is the authority table the API
enforces — render buttons from it.

#### PATCH /api/agency/shipments/:id/delivery-fee-proposals/:proposalId — edit (2026-10-02)
Change a **pending** proposal's fee and/or reason — yours **or your agent's** (an agent's
proposal goes straight to the vendor; you see it here and may edit or withdraw it). Body
`{ "proposedFee"?: int ≥ 0, "reason"?: string 3–500, "version"?: int }`, at least one of fee /
reason. It stays the **same single request** — no new proposal, no extra count toward the
two-per-shipment cap — and stays `pending`. Same window and vendor-net ceiling as creation.
`version` is bumped on every edit; send the one you loaded to make a concurrent change answer
`409 DELIVERY_FEE_PROPOSAL_VERSION_MISMATCH` (`details.currentVersion`) instead of overwriting it.
**Editing your agent's proposal makes it agency-owned** (`agencyEdited: true`): the agent can no
longer edit or withdraw it, and it survives the agent being reassigned away. The vendor must
answer the current `version`, so an edit always reaches them before an approval can.
Errors: `NOT_PENDING` 409 · `VERSION_MISMATCH` 409 · `NO_CHANGE` 422 (nothing changed, or the fee
equals the shipment's current fee) · `WINDOW_CLOSED` 422 · `VENDOR_NET_NOT_POSITIVE` 422 · `NOT_FOUND` 404.

Proposal payloads now also carry `version`, `edits[]` (`{ editedBy: { role, userId, agentId },
feeBefore, feeAfter, reasonBefore, reasonAfter, version, at }`, oldest first), `lastEditedBy`
and `agencyEdited`; `availableActions` includes `edit`.

#### POST /api/agency/shipments/:id/delivery-fee-proposals/:proposalId/withdraw
Withdraw a pending proposal (yours or your agent's). `409 DELIVERY_FEE_PROPOSAL_NOT_PENDING` if it
was already answered.

#### Answering a fee the PAYER proposed (2026-10-14)

[ADR-A12](../../docs/ADR-A12-PAYER-FEE-PROPOSALS.md). Whoever pays a parcel's delivery — the
**vendor** (vendor-paid) or the **customer** (customer-paid) — may now propose a different fee for
it, higher or lower. **You** answer; while you have not, **the parcel cannot be picked up**
(`409 SHIPMENT_DELIVERY_FEE_PENDING` — the same block as your own pending proposal).

Such a proposal reads like the others on the shipment (`deliveryFeeProposals`, the list route
above) with `proposedBy.role: 'vendor' | 'customer'`, `approver: 'agency'`, `origin: 'payer'`
and `availableActions: ["approve","reject"]`. You cannot edit or withdraw it — it is theirs.

| Method | Path | What |
|---|---|---|
| GET | `/api/agency/delivery-fee-proposals?status=pending&page=1&limit=20` | your inbox of payer proposals across shipments (every status by default) — `{ data, meta: { total, page, limit, totalPages } }` |
| POST | `/api/agency/shipments/:id/delivery-fee-proposals/:proposalId/approve` | accept. Body **`{ "version": int }`** — the version you displayed |
| POST | `/api/agency/shipments/:id/delivery-fee-proposals/:proposalId/reject` | decline; the fee stays. Body `{ "version": int, "note"?: string ≤ 500 }` — the note reaches the payer |

What accepting does:
- **vendor-paid** → the fee applies at once (`deliveryFeeOverride`), pickup unblocks.
- **customer-paid, lower** → applies at once (the customer is refunded / pays less cash).
- **customer-paid, higher, cash on delivery** → applies at once (more cash to collect).
- **customer-paid, higher, paid online** → the proposal stays `pending` with `payerAcceptance` set and
  `topup.status: 'awaiting_payment'`: the customer must pay the difference first. When they do, it
  applies and you are told (`delivery_fee_proposal.payer_paid`); pickup stays blocked until then.
  While waiting, `availableActions` is `["reject"]` — decline if you will not wait any longer.

Your agents can answer too, **only while `agentsCanProposeDeliveryFee` is on** (the same switch that
lets them propose). A stale `version` → `409 DELIVERY_FEE_PROPOSAL_VERSION_MISMATCH`; already
answered → `409 DELIVERY_FEE_PROPOSAL_NOT_PENDING`; a vendor-paid figure that would leave the
vendor earning nothing → `422 DELIVERY_FEE_PROPOSAL_VENDOR_NET_NOT_POSITIVE`.

The payer's two proposals per parcel are counted apart from your two.

Notifications (preference `deliveryFeeProposals`): `delivery_fee_proposal.payer_proposed`,
`payer_edited` (they changed the figure — re-read; answer the new `version`), `payer_withdrawn`
(pickup unblocked), `payer_paid` (the customer paid the higher fee you accepted).

**After an answer** (to a proposal of YOURS)
- **approved** → the shipment's fee is the proposed one: `deliveryFeeOverride: { amount,
  proposalId, approvedAt }` appears on the shipment, and `agencyEarning` / the agent's `earning`
  are computed from it. Pickup is unblocked.
- **rejected** → the original fee stands; pickup is unblocked. You may send **one** more
  proposal, or [decline the shipment](#reject) so the vendor picks another agency.

**Shipment payload additions** (list rows, detail, status/reject responses):
`deliveryFeeProposalPending` (boolean), `pendingDeliveryFeeProposalId` (string|null),
`deliveryFeeOverride` (`{ amount, proposalId, approvedAt }` | null); the detail adds
`deliveryFeeProposals` (array, newest first).

**`feeComponents`** 🆕 (detail only, ADR-A11, 2026-10-04) — how your posted fee was built at
checkout, so the screen can show it line by line; `null` on shipments priced before the formula:

```jsonc
"feeComponents": {
  "pickupBase": 1000,        // pricing.pickup_based.base_rate_first_kg (0 if no pickup-based item)
  "weightExtra": 400,        // additional_per_kg × (kg − 1)
  "regionSurcharge": 500,    // out_of_region_surcharge, when outOfRegion
  "storage": 0,              // storage-based part (local or out-of-region fee + pick & pack)
  "capApplied": false,       // true = your max_fee_per_shipment cut the total
  "kg": 3, "weightGrams": 2400,
  "outOfRegion": true,
  "flatFallback": false      // true = you had no pricing policy; the platform flat fee was used
}
```
The fee actually paid is the approved proposal if any (`deliveryFeeOverride`), else this posted price.

| Error | Status | When |
|---|---|---|
| `DELIVERY_FEE_PROPOSAL_WINDOW_CLOSED` | 422 | not `assigned` / `handing_over` |
| `DELIVERY_FEE_PROPOSAL_ALREADY_PENDING` | 409 | one is already pending (`details.proposalId`) |
| `DELIVERY_FEE_PROPOSAL_LIMIT_REACHED` | 422 | two non-withdrawn proposals already |
| `DELIVERY_FEE_PROPOSAL_NO_CHANGE` | 422 | same as the current fee |
| `DELIVERY_FEE_PROPOSAL_VENDOR_NET_NOT_POSITIVE` | 422 | vendor would earn ≤ 0 |
| `DELIVERY_FEE_PROPOSAL_NOT_FOUND` | 404 | unknown proposal / not on this shipment |
| `DELIVERY_FEE_PROPOSAL_NOT_PENDING` | 409 | already answered or withdrawn |
| `SHIPMENT_DELIVERY_FEE_PENDING` | 409 | pickup attempted while one is pending |
| `DELIVERY_FEE_PROPOSAL_VERSION_MISMATCH` | 409 | edit sent a stale `version` (`details.currentVersion`) |
| `DELIVERY_FEE_PROPOSAL_NOT_YOURS` | 403 | edit/withdraw not permitted for you |
| `SHIPMENT_NOT_FOUND` | 404 | not your shipment |
| `VALIDATION_ERROR` | 400 | fee not an integer ≥ 0, missing/short `reason`, unknown key |

---

<a name="assign-agent"></a>
### PATCH /api/agency/shipments/:id/assign-agent

**Description**: Offer this shipment to one of the agency's agents. **No longer a direct
assignment** — it creates an offer the agent must accept before the shipment is theirs (see the
[agent-acceptance workflow](assignment.md)). The shipment gains an `agent_id` only on acceptance.

**Request Body**: `{ "agentId": "507f1f77bcf86cd799439077" }`

**Success Response** (`200 OK`): returns the created offer + the shipment's assignment state. See
[assignment.md → manual pick](assignment.md#offer) for the full response and error set. In short:
the response's `data.offer.status` is `pending` (or the agent's `autoAccepted` flag is `true` when
they have auto-accept on), and `data.shipment.assignmentState` is `offered` (or `accepted`).

> **COD:** for cash-on-delivery shipments the offer is additionally gated on the agent's cash risk
> profile up front, and re-checked at acceptance — the agent will physically hold this shipment's cash.

**Key errors**: `SHIPMENT_NOT_OFFERABLE` (422), `SHIPMENT_ALREADY_HAS_AGENT` (409),
`SHIPMENT_ALREADY_HAS_PENDING_OFFER` (409), `AGENT_NOT_ELIGIBLE_FOR_ASSIGNMENT` (422),
`AGENT_KYC_NOT_VERIFIED` / `COD_AGENT_EXPOSURE_EXCEEDED` / `COD_AGENT_TRUST_TOO_LOW` (422, COD only).
Full list in [assignment.md](assignment.md#offer).

> ⚠ **Since 2026-09-27 only a KYC-verified agent may carry a COD shipment** — the one place
> verification still gates agent work. An unverified agent takes prepaid shipments normally; a COD
> one is refused `422 AGENT_KYC_NOT_VERIFIED` (`details: { kycStatus, hint }`) on offer, accept and
> reassign, before any cash arithmetic.

---

<a name="tracking-number"></a>
### Tracking number (read-only — no endpoint)

**There is no endpoint to set a tracking number.** `PATCH /api/agency/shipments/:id/tracking-number`
was removed: the number is now generated by the platform when the shipment is created, so it is never
absent and never editable. It is returned as `trackingNumber` on every shipment payload above (list,
detail, status transitions).

**Format** — `ACR-YYMMDD-HHMMSS-XXXXX`, e.g. `FDO-260730-142309-K7Q2M`:

| Segment | Meaning |
|---|---|
| `FDO` | the **owning agency's acronym**, derived from your magazin's business name |
| `260730` | the UTC **date** the shipment was created (`YYMMDD`) |
| `142309` | the UTC **time**, to the second (`HHMMSS`) |
| `K7Q2M` | 5 random characters guaranteeing uniqueness (no `I`, `L`, `O` or `U`, so nothing is misread off a label) |

Notes worth knowing:

- The acronym is **snapshotted at creation**. Renaming your magazin changes the prefix on *future*
  shipments only — existing tracking numbers never change, because a customer is already holding them.
- The number is **unique platform-wide** and is what
  [`GET /api/agency/shipments?q=`](#list) matches on, alongside customer name/phone, product titles
  and order number.
- It is surfaced on the vendor order detail (`items[].delivery.trackingNumber` and
  `deliveries[].trackingNumber`) and on the ticket reference lookups (`/reference/orders`).
- Shipments created before generation existed may still carry a hand-typed carrier number, or `null`
  until the platform backfill has run.

---

## Notifications

You receive an agency notification (in-app, always; plus your configured secondary channel) when
a vendor dispatches an order to you: `shipment.assigned` (`aggregateType: "shipment"`, `aggregateId`
= the `Shipment` id). Fires on both manual dispatch and payment-triggered auto-redirect — the
shipment's `status` has already moved `pending` → `assigned` by the time it's delivered, so it will
show up in `GET /api/agency/shipments` immediately.

Toggle via the `shipmentAssigned` flag on [notification preferences](./notifications.md) (default:
on).

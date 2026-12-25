# Delivery Agency Onboarding API Documentation

**Verified against source on 2026-09-08** — the 4 step routes plus `POST /profile/policy-documents` and `GET /onboarding/status`, all four step schemas field-for-field, the optional `version` guard (read in the controller, steps only), and the validation-error envelope, against `jovi-mall/src/modules/delivery/`.

This documentation provides frontend developers with the complete specifications needed to build the delivery agency onboarding flow.

The flow uses dedicated `PUT` endpoints for each step with strict step-order enforcement. A step that has already been completed can be re-submitted to update its data — the backend will save the new data while keeping the current `onboarding_step` unchanged.

---

## Overview

The onboarding is a **4-step process** entered after the user adds the "agency" role to their account:

| # | Step | Endpoint | Required? |
|---|------|----------|-----------|
| Init | Agency Initialization | `POST /api/agency` | Yes |
| 1 | Logistics Setup | `PUT /api/agency/onboarding/logistics` | Yes |
| 2 | Payout Setup | `PUT /api/agency/onboarding/payout` | Yes |
| 3 | Branding | `PUT /api/agency/onboarding/branding` | No (skippable) |
| 4 | Policy Setup | `PUT /api/agency/onboarding/policies` | Yes |

`onboarding_step` values returned in the profile:

| Value | Meaning |
|-------|---------|
| `1` | Awaiting Logistics Setup |
| `2` | Awaiting Payout Setup |
| `3` | Awaiting Branding |
| `4` | Awaiting Policy Setup |
| `0` | **Onboarding Complete** → redirect to dashboard |

---

## Before step 1: the WhatsApp number

The status response also carries `phoneVerification: { required, verified }`. When `required` is
`true`, every step answers `422 ONBOARDING_PHONE_UNVERIFIED` until the number is confirmed with
[`/api/me/phone/verify/*`](../me/phone-verification.md). It is always `false` until the server
turns `ONBOARDING_PHONE_REQUIRED` on. Screen and app work:
[FRONTEND-CHANGELOG-onboarding-whatsapp.md](FRONTEND-CHANGELOG-onboarding-whatsapp.md).

## 1. Check Onboarding Status

Call this on every login to determine which onboarding screen to show.

- **Endpoint**: `GET /api/agency/onboarding/status`
- **Auth**: Yes (Agency role)

### Response

```json
{
  "success": true,
  "data": {
    "currentStep": 1,
    "currentStepLabel": "Logistics Setup",
    "isComplete": false,
    "progressPercent": 0,
    "completedFields": [],
    "missingFields": [
      "coverage_areas",
      "headquarters_addresses (min 1)"
    ],
    "steps": [
      { "step": 1, "label": "Logistics Setup",      "status": "current",   "required": true  },
      { "step": 2, "label": "Payout Setup",          "status": "pending",   "required": true  },
      { "step": 3, "label": "Branding (Optional)",   "status": "pending",   "required": false },
      { "step": 4, "label": "Policy Setup",          "status": "pending",   "required": true  }
    ],
    "warnings": [
      "KYC verification is pending. Your agency may have limited functionality until verified by admin."
    ]
  }
}
```

**Frontend routing logic:**

```
currentStep === 0  →  /dashboard          (onboarding complete)
currentStep === 1  →  /onboarding/logistics
currentStep === 2  →  /onboarding/payout
currentStep === 3  →  /onboarding/branding
currentStep === 4  →  /onboarding/policies
```

**`steps[].status` meanings:**

| Value | Meaning |
|-------|---------|
| `"completed"` | Step was already submitted successfully. |
| `"current"` | This is the step the user should complete next. |
| `"pending"` | Step is locked until prior required steps are done. |

---

## 2. Initialization

Called immediately after the user adds the "agency" role. Sets the agency's business name and unlocks Step 1.

> [!NOTE]
> The `agency_name` you send here is the **business name**, which is stored on the agency's [Magazin](./magazin.md) (its Store-equivalent), not on the profile. Edit it later via `PATCH /api/agency/magazin`. Step 3 (Branding) likewise stores the business `logo` on the Magazin.

- **Endpoint**: `POST /api/agency`
- **Auth**: Yes (Agency role)

### Request Body

```json
{
  "agency_name": "FastTrack Logistics"
}
```

| Field | Type | Required? | Validation |
|-------|------|-----------|------------|
| `agency_name` | `string` | Yes | Min 1, Max 200 chars |

### Success Response (`201 Created`)

```json
{
  "success": true,
  "data": {
    "id": "6641abc123def456",
    "agencyName": "FastTrack Logistics",
    "onboardingStep": 1,
    "createdAt": "2024-05-18T10:00:00Z",
    "updatedAt": "2024-05-18T10:00:00Z"
  }
}
```

---

## 3. Submit Onboarding Steps

### Optimistic Concurrency (Optional)

Any `PUT` step endpoint accepts an optional `version` integer field. If supplied, the backend checks that it matches the profile's current `version` before writing. If it doesn't match (another session submitted changes simultaneously), the request fails with `DELIVERY_ONBOARDING_CONCURRENT_MODIFICATION (409)`.

**Best practice:** Always pass `version` from the last profile response you received. On success, the response includes the incremented `version` — store it for the next write.

### Re-edit Behaviour

Once a step is marked complete you may re-submit its endpoint to update the data (e.g., the agency changes their bank account). The backend saves the new values but does **not** reset `onboarding_step`. This means:

- Submitting Step 1 again when you're on Step 3 → data saved, `onboarding_step` stays `3`.
- Submitting Step 4 at any point after Step 2 → data saved, `onboarding_step` unchanged (unless this is the final step, in which case it advances to `0`).

---

### Step 1: Logistics Setup (Required)

- **Endpoint**: `PUT /api/agency/onboarding/logistics`
- **Auth**: Yes (Agency role)
- **Prerequisite**: Agency initialized (`POST /api/agency` called)

Captures the agency's operating country, the geographic regions served, and at least one physical headquarters address.

> [!NOTE]
> **`country` is stored on the profile; `coverage_areas` + `headquarters_addresses` are stored on the [Magazin](./magazin.md)** (the agency's business surface), validated against that country:
> - `coverage_areas` must be **region keys of the country** (from `locations.json`, e.g. `"littoral"`) — otherwise `400 AGENCY_COVERAGE_AREA_INVALID`.
> - Each `headquarters_addresses` entry must carry a geocoded **`geo`** (a selected `/api/geo/search` result) resolving inside the country — the same flow as a vendor `business_addresses` entry. The bare `location` point, plus `region` and `city`, are all **derived from `geo`** on write (you no longer need to send any of them). Post-onboarding, edit these via `PATCH /api/agency/magazin`.

#### Request Body

```json
{
  "country": "CM",
  "coverage_areas": ["littoral", "centre", "ouest"],
  "headquarters_addresses": [
    {
      "label": "Douala HQ",
      "address_description": "Akwa, Rue Sylvani, immeuble ABC",
      "support_contact": {
        "phone": "+237612345678",
        "email": "douala@fasttrack.cm"
      },
      "geo": { "formatted_address": "Akwa, Douala, Cameroon", "coordinates": { "type": "Point", "coordinates": [9.7043, 4.0511] }, "provider": "nominatim", "components": { "city": "Douala", "region": "Littoral", "country_code": "CM" } }
    },
    {
      "label": "Yaoundé branch",
      "address_description": "Bastos, Avenue Kennedy",
      "support_contact": {
        "phone": "+237699876543",
        "email": null
      },
      "geo": { "formatted_address": "Bastos, Yaoundé, Cameroon", "coordinates": { "type": "Point", "coordinates": [11.5174, 3.8480] }, "provider": "nominatim", "components": { "city": "Yaoundé", "region": "Centre", "country_code": "CM" } }
    }
  ],
  "version": 0
}
```

> **`geo` is what you send; the rest of the placement is derived.** Pick the location from
> `GET /api/geo/search` and submit the selected result verbatim. The server derives `location`
> (the GeoJSON point auto-assignment measures from), `region` and `city` from it — there is no
> need to send those, and a `region`/`city` you do send is used only where the geocode has none.

#### Field Reference

| Field | Type | Required? | Validation | Notes |
|-------|------|-----------|------------|-------|
| `country` | `string` | **Yes** | Exactly 2 chars, ISO-2 (auto-uppercased) | The country the agency operates in (e.g. `"CM"`). **Locks at onboarding completion** — correctable on step re-edits while onboarding is in progress, immutable afterwards (`403 PROFILE_COUNTRY_IMMUTABLE` on the profile PATCH). All headquarters addresses must geocode inside it. |
| `coverage_areas` | `string[]` | Yes | Min 1 item. Each string is a region key from `locations.json`. | Keys must be lowercase (e.g. `"littoral"`, `"centre"`). |
| `headquarters_addresses` | `object[]` | Yes | Min 1 entry. | **Index 0 is always the primary headquarters.** Additional entries are branch offices. |
| `headquarters_addresses[].label` | `string` | **Yes** | Min 1, Max 50 chars | The agency's own name for this location (`"Main depot"`, `"Bonabéri branch"`). The one thing the map result can't supply. Reads back `null` on entries saved before labels existed — fall back to `"Primary Headquarters"` / `"Branch N"` for display. |
| `headquarters_addresses[].region` | `string \| null` | No | Max 100 chars | **Derived from `geo.components.region`** — don't send it. A value you do send is used only when the geocode resolves no region. Reads back `null` when neither source has one. |
| `headquarters_addresses[].city` | `string \| null` | No | Max 100 chars | **Derived from `geo.components.city`** — don't send it. Same fallback rule as `region`; Nominatim omits the city for many rural/landmark results, and `null` is the honest answer there. |
| `headquarters_addresses[].address_description` | `string` | Yes | Min 1, Max 200 chars | Full street address / landmark. |
| `headquarters_addresses[].support_contact.phone` | `string` | Yes | **E.164** — leading `+` and country code required (e.g. `+237670000000`). [Contact formats](../README.md#contact-formats-phone--email) | Phone number for this location. |
| `headquarters_addresses[].support_contact.email` | `string \| null` | No | Valid email, lowercased. [Contact formats](../README.md#contact-formats-phone--email) | Contact email for this location. |
| `headquarters_addresses[].location` | `object` | No | GeoJSON Point `{ type: "Point", coordinates: [lng, lat] }`; lng ∈ [-180,180], lat ∈ [-90,90] | Legacy bare coordinate, **derived from `geo.coordinates`** on write. Accepted only as a fallback for entries with no `geo`. |
| `headquarters_addresses[].geo` | `object \| null` | **Yes on new/edited entries** | A selected address-search result (`GeoAddress`) — see [Geospatial addresses](../geo/README.md) | The canonical geospatial address (formatted address + coordinates + admin components). **Required on every new or edited entry, and must resolve inside the agency's `country`** — else `400 ADDRESS_GEO_REQUIRED` / `400 ADDRESS_COUNTRY_MISMATCH` / `400 ADDRESS_REGION_INVALID` (2026-10-02: its region must name one of the country's regions — see [magazin.md](./magazin.md)). "Unchanged" means same `address_description` and same geocoded place, so legacy `location`-only entries keep working until next touched — and renaming an entry's `label` alone is never treated as a move. |
| `version` | `number (integer)` | No | Must match profile `version` if provided | Optimistic concurrency guard. |

---

### Step 2: Payout Setup (Required)

- **Endpoint**: `PUT /api/agency/onboarding/payout`
- **Auth**: Yes (Agency role)
- **Prerequisite**: Step 1 completed

Captures the agency's payout methods. The **first entry in the array is always the preferred/default** method.

#### Request Body — Mobile Money only

```json
{
  "payout_details": [
    {
      "method": "mobile_money",
      "mobile_money": {
        "provider": "MTN Mobile Money",
        "phone_number": "+237670000000",
        "account_name": "FastTrack Logistics Sarl"
      },
      "bank": null
    }
  ]
}
```

#### Request Body — a preferred number + a fallback

```json
{
  "payout_details": [
    {
      "method": "mobile_money",
      "mobile_money": {
        "provider": "MTN Mobile Money",
        "phone_number": "+237670000000",
        "account_name": "FastTrack Logistics Sarl"
      },
      "bank": null
    },
    {
      "method": "mobile_money",
      "mobile_money": {
        "provider": "Orange Money",
        "phone_number": "+237690000000",
        "account_name": "FastTrack Logistics Sarl"
      },
      "bank": null
    }
  ]
}
```

> 🚧 A `bank` or `card` fallback is what this example *will* look like once those kinds are switched
> back on — today they are refused. See
> [Payout methods](./payout-methods.md#availability).

#### Field Reference

| Field | Type | Required? | Validation | Notes |
|-------|------|-----------|------------|-------|
| `payout_details` | `object[]` | Yes | **Min 1 entry, Max 3 entries.** Duplicates of the same `method` are allowed. | Ordered array — index 0 is the preferred method. Full reference, including masking and what happens at payout time: **[Payout methods](./payout-methods.md)**. |
| `payout_details[].method` | `string` | Yes | **Today: `"mobile_money"` only** — `"bank"` and `"card"` are 🚧 [switched off](./payout-methods.md#availability) | Determines which sub-object is required. |
| `payout_details[].mobile_money` | `object \| null` | Conditional | Required if `method === "mobile_money"`, otherwise `null`. | See sub-fields below. |
| `payout_details[].bank` | `object \| null` | Conditional | Required if `method === "bank"`, otherwise `null`. | 🚧 Switched off. See sub-fields below. |
| `payout_details[].card` | `object \| null` | Conditional | Required if `method === "card"`, otherwise `null`. | 🚧 Switched off. See sub-fields below. |

**`mobile_money` sub-fields:**

| Field | Type | Required? | Validation |
|-------|------|-----------|------------|
| `provider` | `string` | Yes | Min 1 char. E.g. `"MTN Mobile Money"`, `"Orange Money"` |
| `phone_number` | `string` | Yes | **E.164** — leading `+` and country code required (e.g. `+237670000000`). [Contact formats](../README.md#contact-formats-phone--email) |
| `account_name` | `string` | Yes | Min 1 char |

**`bank` sub-fields** — 🚧 **switched off, not configurable right now**
([why](./payout-methods.md#availability)):

| Field | Type | Required? | Validation |
|-------|------|-----------|------------|
| `bank_name` | `string` | Yes | Min 1 char |
| `account_number` | `string` | Yes | Min 1 char |
| `account_name` | `string` | Yes | Min 1 char |
| `country` | `string` | Yes | Min 1 char. ISO country code recommended (e.g. `"CM"`) |

**`card` sub-fields** (Visa / Mastercard / …) — 🚧 **switched off, not configurable right now**
([why](./payout-methods.md#availability)):

> **The API never accepts a card number or CVV** — send them and the request is **rejected**, not
> silently ignored. Full rationale and the refused field names:
> [Payout methods → card](./payout-methods.md#card).

| Field | Type | Required? | Validation |
|-------|------|-----------|------------|
| `brand` | `string` | Yes | Enum: `visa` · `mastercard` · `amex` · `discover` · `unionpay` · `jcb` · `diners` · `verve` · `other`. Case-insensitive |
| `last4` | `string` | Yes | Exactly 4 digits |
| `card_holder_name` | `string` | Yes | Min 1 char |
| `expiry_month` | `number` | Yes | Integer 1–12 |
| `expiry_year` | `number` | Yes | 4-digit year. The card must not already be expired |
| `country` | `string` | Yes | Issuing country. ISO-2 recommended |
| `issuing_bank` | `string \| null` | No | Max 100 chars |
| `gateway_provider` / `gateway_token` | `string \| null` | No | The gateway's handle for this card, if your client tokenized it |

```jsonc
// 🚧 Refused today with 400 on payout_details.0.method — this is the shape for
// when `card` is switched back on.
{
  "payout_details": [
    {
      "method": "card",
      "mobile_money": null,
      "bank": null,
      "card": {
        "brand": "mastercard",
        "last4": "1881",
        "card_holder_name": "FASTTRACK LOGISTICS",
        "expiry_month": 11,
        "expiry_year": 2028,
        "country": "CM"
      }
    }
  ]
}
```

> **Security note:** The API response masks sensitive payout data. `phone_number` is returned as `phone_number_masked` (e.g. `••••0000`) and `account_number` as `account_number_masked`. The raw values are never returned. A `card` block is returned unredacted because nothing sensitive is stored for it — only `last4`, never the number.

---

### Step 3: Branding Setup (Optional / Skippable)

- **Endpoint**: `PUT /api/agency/onboarding/branding`
- **Auth**: Yes (Agency role)
- **Prerequisite**: Step 2 completed

Captures the agency logo and operating timezone. This step is optional — the user can skip it and the flow will advance to Step 4.

#### Request Body — Providing Data

```json
{
  "logo_file_id": "507f1f77bcf86cd799439030",
  "timezone": "Africa/Douala",
  "version": 1
}
```

#### Request Body — Skipping

Send `skip: true` to bypass this step without providing branding data. The flow will advance to Step 4.

```json
{
  "skip": true
}
```

#### Field Reference

| Field | Type | Required? | Validation | Notes |
|-------|------|-----------|------------|-------|
| `skip` | `boolean` | No | — | Set `true` to skip this step entirely and advance to Policy Setup. |
| `logo_file_id` | `string \| null` | No | Valid MongoDB ObjectId of a file uploaded via `POST /api/files/upload` | Ignored if `skip: true`. *Clearable*: `null` or `""` clears. The profile response returns the derived `logoUrl`. Registers a `file_references` row so the file is not garbage-collected while set. |
| `timezone` | `string` | No | IANA timezone string | Defaults to `"Africa/Douala"` if not provided. Ignored if `skip: true`. |
| `version` | `number (integer)` | No | Must match profile `version` if provided | Ignored if `skip: true`. |

---

### Step 4: Policy Setup (Required)

- **Endpoint**: `PUT /api/agency/onboarding/policies`
- **Auth**: Yes (Agency role)
- **Prerequisite**: Step 2 completed (Step 3 may be skipped)

This is the final required step. It captures the policy pillars that govern how the agency operates with vendors and customers: **pricing**, **returns**, **damage handling**, and **cash-on-delivery participation**.

#### Request Body

```json
{
  "policies": {
    "pricing": {
      "storage_based": {
        "enabled": true,
        "monthly_storage_fee_per_sku": 500,
        "pick_pack_fee_per_order": 200,
        "local_delivery_fee": 1000,
        "out_of_region_delivery_fee": 2500
      },
      "pickup_based": {
        "enabled": false,
        "base_rate_first_kg": 1500,
        "additional_per_kg": 300,
        "out_of_region_surcharge": 1000
      },
      "additional_fees": {
        "cod_handling_fee": {
          "type": "percentage",
          "value": 2
        },
        "failed_delivery_fee": 500,
        "rto_fee": 700,
        "peak_season_surcharge": 500
      },
      "max_fee_per_shipment": 6000,
      "accepts_cash_delivery_fee": false,
      "notes": "Bulk orders above 50kg get 10% discount on base rate."
    },
    "returns": {
      "payer": "vendor",
      "handling_fee": 500,
      "return_window_days": 7,
      "notes": "Only unopened items accepted. Customer must provide unboxing video for refund."
    },
    "damage": {
      "claim_deadline_days": 7,
      "max_refund_per_item": 50000,
      "notes": "Damage claims without original packaging will be rejected."
    },
    "cod": {
      "enabled": true,
      "max_order_amount": 500000
    },
    "documents": [
      "https://cdn.example.com/agency-docs/terms-addendum.pdf"
    ]
  },
  "version": 2
}
```

> **Note on `enabled` flags:** At least one of `storage_based.enabled` or `pickup_based.enabled` must be `true`. Submitting both as `false` will return a `400 VALIDATION_ERROR`. You must still supply all fee fields regardless of `enabled` state — the backend stores them so the agency can toggle the model on later without re-entering values.

#### Field Reference — `policies.pricing`

The `pricing` object covers two fulfilment models (`storage_based` and `pickup_based`) plus shared `additional_fees`. Each model has an `enabled` flag so agencies that only operate one model can disable the other.

**`pricing.storage_based`** — fees when the agency warehouses vendor stock and ships from its own facility:

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `enabled` | `boolean` | Yes | At least one model must be `true` | Whether this pricing model is active. Set `false` if the agency does not offer warehouse storage. |
| `monthly_storage_fee_per_sku` | `number` | Yes | ≥ 0 | Monthly fee per unique SKU stored in the warehouse. |
| `pick_pack_fee_per_order` | `number` | Yes | ≥ 0 | Fee charged each time an order is picked from the shelf and packed for dispatch. |
| `local_delivery_fee` | `number` | Yes | ≥ 0 | Flat delivery fee for shipments within the same region as the warehouse. |
| `out_of_region_delivery_fee` | `number` | Yes | ≥ 0 | Flat delivery fee for shipments to a different region. |

**`pricing.pickup_based`** — fees when the agency collects goods from the vendor's location and delivers to the customer:

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `enabled` | `boolean` | Yes | At least one model must be `true` | Whether this pricing model is active. Set `false` if the agency does not offer pickup from vendor. |
| `base_rate_first_kg` | `number` | Yes | ≥ 0 | All-in fee for pickup and delivery covering the first 1 kg. |
| `additional_per_kg` | `number` | Yes | ≥ 0 | Extra charge per kg beyond the first 1 kg. |
| `out_of_region_surcharge` | `number` | Yes | ≥ 0 | Extra charge when the delivery destination is outside the vendor's region. Applied on top of the base rate. |

**`pricing.additional_fees`** — applied on top of either active model:

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `cod_handling_fee` | `object` | Yes | See below | Fee charged to the vendor for Cash-on-Delivery orders. |
| `cod_handling_fee.type` | `string` | Yes | Enum: `"percentage"` or `"fixed"` | `"percentage"`: `value` is a % of order total (e.g. `2` = 2%). `"fixed"`: `value` is a flat amount. |
| `cod_handling_fee.value` | `number` | Yes | ≥ 0 | The numeric magnitude of the COD fee. |
| `failed_delivery_fee` | `number` | Yes | ≥ 0 | Fee charged per failed delivery attempt. |
| `rto_fee` | `number` | Yes | ≥ 0 | Return-to-Origin fee when a package cannot be delivered and must go back to the vendor. |
| `peak_season_surcharge` | `number` | No | ≥ 0, default `0` | Extra charge during high-demand periods (e.g. holidays). Omit or send `0` if not applicable. |

**`pricing.max_fee_per_shipment` / `pricing.accepts_cash_delivery_fee`** (🆕 2026-10-03, ADR-A11):

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `max_fee_per_shipment` | `integer | null` | No | ≥ 1, or `null`; default `null` | Ceiling on ONE shipment's delivery fee (minor units). Applied last; `null` = no ceiling. `0` is refused (it would make every delivery free). |
| `accepts_cash_delivery_fee` | `boolean` | No | default `false` | Whether a customer may pay your delivery fee in cash to the rider on an otherwise online-paid order. Stored and echoed now; checkout starts honouring it in a later release. |

⚠ `PUT` replaces the whole `policies` object, so omitting either field resets it to its default — send the current values back when editing other fields.

**How one shipment's fee is computed** (one shipment = one shop × one agency; weights in grams, an item with no weight counts as `DELIVERY_DEFAULT_ITEM_WEIGHT_GRAMS`, default 1 000 g per unit):

```
kg          = max(1, ceil(total weight in grams / 1000))
pickupPart  = base_rate_first_kg + additional_per_kg × (kg − 1) + (out of region ? out_of_region_surcharge : 0)
storagePart = (out of region ? out_of_region_delivery_fee : local_delivery_fee) + pick_pack_fee_per_order
fee         = (any vendor-collected item ? pickupPart : 0) + (any warehoused item ? storagePart : 0)
fee         = min(fee, max_fee_per_shipment)     // when set
```

"Out of region" means the delivery address's region differs from the pickup's region; when either is unknown the shipment is treated as in-region. `peak_season_surcharge` and `monthly_storage_fee_per_sku` are not part of the per-shipment fee. An approved per-shipment fee proposal replaces the formula for that shipment. ⚠ Until the checkout change ships, live fees are still computed at 1 kg in-region (base rate / local storage fees) — **the ceiling already applies**.

**`pricing.notes`**:

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `notes` | `string` | No | Max 700 chars | Free-text for any pricing terms not covered above (e.g. bulk discounts, minimum order thresholds). |

---

#### Field Reference — `policies.returns`

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `payer` | `string` | Yes | Enum: `"vendor"`, `"agency"`, `"customer"` | Who bears the cost of return shipping. |
| `handling_fee` | `number` | Yes | ≥ 0 | Fee the agency charges to process, inspect, and restock (or dispose of) a returned item. |
| `return_window_days` | `number` | Yes | ≥ 0 | Days from delivery within which a return may be initiated. `0` means returns are not accepted. |
| `notes` | `string` | No | Max 700 chars | Additional conditions or required proof (e.g. item must be unopened, unboxing video required). |

---

#### Field Reference — `policies.damage`

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `claim_deadline_days` | `number` | Yes | ≥ 0 | Days from delivery within which a damage claim must be filed. Claims after this window are rejected. |
| `max_refund_per_item` | `number` | Yes | ≥ 0 | Maximum compensation amount the agency will pay per damaged item. |
| `notes` | `string` | No | Max 700 chars | Additional conditions or rejection criteria (e.g. packaging requirements). |

> **Admin-only fields:** `inspector` and `investigation_fee` are **not accepted from the frontend**. They are preset by the platform admin and will appear in the profile response (defaulting to `"agency"` and `1000` respectively). Do not send these fields — they will be silently ignored.

---

#### Field Reference — `policies.cod`

Cash-on-delivery participation (opt-in). The per-collection fee lives in
`pricing.additional_fees.cod_handling_fee`; this block only gates eligibility. See
[cod-cash-management.md](./cod-cash-management.md) for the operational workflow (agent
requirements, cash deposits, remittances).

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `enabled` | `boolean` | Yes (block optional) | — | Whether this agency handles COD orders. Omitting the whole `cod` block defaults to `{ "enabled": false, "max_order_amount": null }`. |
| `max_order_amount` | `number \| null` | No | ≥ 0, default `null` | Cap on a single COD order's total (minor units). Checkout rejects COD orders above it. `null` = no cap. |

---

#### Field Reference — `policies.documents`

| Field | Type | Required? | Validation | Description |
|-------|------|-----------|------------|-------------|
| `documents` | `string[]` | No | Max 2 URLs, each a valid URL | Supporting document(s) (e.g. a signed PDF addendum) covering additional terms that don't fit the structured fields above. Upload the file(s) via `POST /api/agency/profile/policy-documents` first, then submit the resulting URL(s) here. |

> **Full-replace semantics:** Like the rest of `policies`, `documents` is replaced wholesale on every submit. Re-send the existing URLs alongside any new ones if you want to keep them — omitting the field (or sending `[]`) clears it.

#### Uploading policy documents

- **Endpoint**: `POST /api/agency/profile/policy-documents`
- **Auth**: Yes (Agency role)
- **Content-Type**: `multipart/form-data`, field name `documents` (1-2 files)

This is a **standalone upload route, unrelated to the product/ticket media pipeline** (`POST /api/files/upload`). Files are **PDF only**, max **5MB each**, max **2 per request**. It does not touch `policies` itself — it only stores the file(s) and returns their public URLs, which you then include in the `documents` array on a `PUT /api/agency/onboarding/policies` or `PATCH /api/agency/profile` call.

**Request** (multipart form): `documents` = 1 or 2 PDF files.

**Success Response (`201 Created`)**:

```json
{
  "success": true,
  "data": {
    "urls": [
      "https://cdn.example.com/agency-policy-documents/terms-addendum.pdf"
    ]
  },
  "message": "Uploaded 1 document(s)"
}
```

**Error Responses**:

| Status | Code | Cause |
|--------|------|-------|
| `400` | `DELIVERY_POLICY_DOCUMENT_MISSING` | No file sent under the `documents` field. |
| `400` | `DELIVERY_POLICY_DOCUMENT_TYPE_INVALID` | A file's MIME type is not `application/pdf`. |
| `400` | `VALIDATION_ERROR` | More than 2 files sent, or an unexpected field name. |
| `413` | `CATALOG_FILE_TOO_LARGE` | A file exceeds 5MB. |

---

## 4. Successful Step Response

All `PUT` step submissions return the full updated profile and a `completionStatus` block. Use `completionStatus.onboardingStep` to advance the frontend to the next screen.

```json
{
  "success": true,
  "message": "Policy setup completed",
  "data": {
    "profile": {
      "id": "6641abc123def456",
      "agencyName": "FastTrack Logistics",
      "email": null,
      "emailVerified": false,
      "phone": null,
      "phoneVerified": false,
      "logo": null,
      "coverageAreas": ["littoral", "centre"],
      "headquartersAddresses": [
        {
          "_id": "6641abc123def457",
          "label": "Douala HQ",
          "region": "Littoral",
          "city": "Douala",
          "address_description": "Akwa, Rue Sylvani",
          "support_contact": {
            "phone": "+237612345678",
            "email": "douala@fasttrack.cm"
          }
        }
      ],
      "payoutDetails": [
        {
          "method": "mobile_money",
          "is_preferred": true,
          "mobile_money": {
            "provider": "MTN Mobile Money",
            "phone_number_masked": "••••0000",
            "account_name": "FastTrack Logistics Sarl"
          },
          "bank": null
        }
      ],
      "kycVerified": false,
      "policies": {
        "pricing": {
          "storage_based": {
            "enabled": true,
            "monthly_storage_fee_per_sku": 500,
            "pick_pack_fee_per_order": 200,
            "local_delivery_fee": 1000,
            "out_of_region_delivery_fee": 2500
          },
          "pickup_based": {
            "enabled": false,
            "base_rate_first_kg": 1500,
            "additional_per_kg": 300,
            "out_of_region_surcharge": 1000
          },
          "additional_fees": {
            "cod_handling_fee": { "type": "percentage", "value": 2 },
            "failed_delivery_fee": 500,
            "rto_fee": 700,
            "peak_season_surcharge": 500
          },
          "notes": "Bulk orders above 50kg get 10% discount on base rate."
        },
        "returns": {
          "payer": "vendor",
          "handling_fee": 500,
          "return_window_days": 7,
          "notes": null
        },
        "damage": {
          "claim_deadline_days": 7,
          "max_refund_per_item": 50000,
          "inspector": "agency",
          "investigation_fee": 1000,
          "notes": null
        },
        "documents": [
          "https://cdn.example.com/agency-docs/terms-addendum.pdf"
        ]
      },
      "wa": null,
      "timezone": "Africa/Douala",
      "status": "pending_verification",
      "onboardingStep": 0,
      "version": 4,
      "createdAt": "2024-05-18T10:00:00Z",
      "updatedAt": "2024-05-18T10:15:00Z"
    },
    "completionStatus": {
      "onboardingStep": 0,
      "isComplete": true,
      "missingFields": [],
      "stepLabel": "Onboarding Complete"
    }
  }
}
```

---

## 5. Error Handling

### Validation Errors (`400 VALIDATION_ERROR`)

Returned when the request body fails Zod schema validation. `details.fields[]` pinpoints each
invalid field: `path` is the dot-joined location, `message` is the rule that failed, and `code` is
the Zod issue kind (`error-handler.middleware.ts:101-117`).

```json
{
  "success": false,
  "requestId": "3f8a1c74-9b2e-4d10-8c55-6a0f2b7e19dd",
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "statusCode": 400,
    "category": "validation",
    "details": {
      "fields": [
        {
          "path": "policies.damage.inspector",
          "message": "Invalid enum value. Expected 'agency' | 'vendor' | 'admin'",
          "code": "invalid_enum_value"
        },
        {
          "path": "policies.pricing.additional_fees.cod_handling_fee.type",
          "message": "Invalid enum value. Expected 'percentage' | 'fixed'",
          "code": "invalid_enum_value"
        }
      ]
    }
  }
}
```

### Logic & State Errors

| HTTP | Code | When it occurs | Suggested frontend action |
|------|------|----------------|---------------------------|
| `400` | `DELIVERY_ONBOARDING_STEP_INCOMPLETE` | A prerequisite step has not been completed (e.g. submitting Step 3 before Step 1). | Redirect to the earliest incomplete step. |
| `400` | `DELIVERY_ONBOARDING_STEP_INVALID` | The payload was sent to the wrong step endpoint. | Check routing logic. |
| `409` | `DELIVERY_ONBOARDING_ALREADY_COMPLETED` | The agency is fully onboarded; onboarding endpoints are locked. Use the general profile update endpoint instead. | Redirect to dashboard. |
| `409` | `DELIVERY_ONBOARDING_CONCURRENT_MODIFICATION` | The `version` you sent does not match the server's current value — another session saved changes in the meantime. | Show a prompt: *"Your profile was modified elsewhere. Please refresh and try again."* Then re-fetch the profile, store the new `version`, and let the user re-submit. |
| `404` | `DELIVERY_AGENCY_NOT_FOUND` | No agency profile exists for the authenticated user. | Trigger the initialization flow (`POST /api/agency`). |

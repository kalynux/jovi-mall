# Vendor Tools ↔ Wi-Mall: AI Group Assistance

Vendor Tools is the WhatsApp assistant service. Its AI Group Assistance watches a vendor's
WhatsApp groups and sometimes needs the vendor to act: approve a draft answer, remove a
member, accept a join request, refill credit. Those alerts appear in a Wi-Mall app, and the
vendor answers them there.

Code: `src/modules/vendor-tools/`. Tests: `npm run test:vendor-tools`.

## 1. Who receives an alert

Vendor Tools knows the vendor by their WhatsApp number. Wi-Mall finds the account with that
number, in this order:

1. A WhatsApp `channel_connections` row with these digits. The person has messaged Wi-Mall's
   bot from this number, so they hold it.
2. Otherwise, `users.login_phone` = `+digits`.

The alert then goes to (owner's rule, 2026-12-16):

| The account is… | App | Push app |
|---|---|---|
| a Wi-Mall vendor whose vendor account is **active** | **Wi-Vendor** | `vendor` |
| otherwise a customer who has **written to the Wi-Mall bot** from this number | **Wi-Mall** | `customer` |
| a vendor that is not active yet | none: `not_verified`, `need: "activate_vendor"` | |
| a customer who never wrote to the bot | none: `not_verified`, `need: "write_to_bot"` | |
| not found, suspended or closed | none: `no_account` | |

A number that was only typed in at sign-up never receives an alert, because an alert carries
someone's group messages. Activating a vendor account requires a verified phone, and writing
to the bot proves the person holds the number.

## 2. Vendor Tools → Wi-Mall (`/api/internal/vendor-tools`)

Every call is a `POST` with JSON. Authenticate with `x-service-token: <VENDOR_TOOLS_SERVICE_TOKEN>`
or `Authorization: Bearer <…>`.

- If the secret is unset on the Wi-Mall side: `503 VENDOR_TOOLS_NOT_CONFIGURED`.
- If the token is wrong: `401 VENDOR_TOOLS_TOKEN_INVALID`.

Every call is a POST, even the read, because its key is a phone number and a query string
ends up in access logs.

### 2.1 `POST /alerts`: deliver one alert

Send each row of `assist_alerts_take()` as it is. Wi-Mall ignores the extra fields
(`vendor_id`, `language`, `app`, `at`).

```json
{
  "id": 42,
  "phone": "237699000111",
  "kind": "draft",
  "urgency": "urgent",
  "title": "Réponse à valider",
  "body": "Marie demande le prix du sac noir.",
  "buttons": [{ "id": "send", "label": "Envoyer" }, { "id": "edit", "label": "Modifier" },
              { "id": "drop", "label": "Ne pas envoyer" }],
  "draft": "Le sac noir coûte 15 000 FCFA.",
  "group": "Clients VIP",
  "shop": "Chez Awa"
}
```

| Field | Rule |
|---|---|
| `kind` | `attention`, `draft`, `remove`, `join`, `unpaid` or `low_credit` |
| `urgency` | `urgent` gets a high-priority push; `normal` gets a normal one |
| `title` / `body` | Already in the vendor's language. Wi-Mall does not translate them. Up to 200 / 1500 characters. |
| `buttons` | At most 4. `id` uses only `[a-z_]`. A button with a `link` (https) is opened by the app and never sent back; use it for "Refill". |
| `draft` | Optional. The app opens "Edit" pre-filled with it. |

The answer is always `200 { success: true, data }`, where `data` is one of:

- `{ "status": "delivered", "app": "vendor" | "customer", "alert": "<mongo id>", "pushed": 2, "repeat": false }`
- `{ "status": "no_account" }`
- `{ "status": "not_verified", "need": "activate_vendor" | "write_to_bot" }`

Notes:

- **Idempotent on `id`.** A retry returns the first delivery with `"repeat": true`, and nothing
  is pushed again.
- **`pushed: 0` still counts as delivered.** The alert is in the app's list; the phone just has
  no registered device, or push is off.
- **What Vendor Tools should do.** For `delivered`, call `assist_alert_sent(id, true, app, null)`.
  Otherwise call `assist_alert_sent(id, false, null, <status or need>)`; Vendor Tools then writes
  to the vendor's own chat and names the step: install the app, activate the Wi-Vendor
  account, or write to the Wi-Mall bot.

### 2.2 `POST /alerts/close`: these alerts are over

Use it when an alert is answered elsewhere or expires, so that a stale button can't be tapped.

```json
{ "ids": [42, 43], "reason": "done" }
```

`reason` is `done` (the default) or `expired`. Only open alerts change. The answer is
`{ "closed": <count> }`.

### 2.3 `POST /products`: the vendor's store

```json
{ "phone": "237699000111" }
```

The answer is `{ "status": "ok", "store": {...}, "products": [...], "total": 57 }` or
`{ "status": "no_account" | "not_vendor" | "no_store" }`, or `{ "status": "not_verified", "need" }`.
The products need an **active** Wi-Mall vendor account.

```json
{
  "store": { "name": "Chez Awa", "description": "…", "url": "https://…/shop/stores/chez-awa" },
  "products": [
    { "ref": "665f…", "name": "Sac noir", "price": 15000, "price_min": 15000, "price_max": 15000,
      "details": "", "in_stock": true, "negotiable": false,
      "url": "https://…/shop/stores/chez-awa/products/sac-noir" }
  ]
}
```

- **Only what the storefront shows.** Drafts, suspended products and suspended shops are
  left out.
- **`price` is the shelf price.** On a bargainable product that is the asking price. The
  vendor's floor (`bargain.minPrice`) is never sent, because this list goes into an AI prompt
  that answers customers.
- **`details`** holds the price range (`12 000 – 18 000 FCFA`) when the options differ in
  price, and is empty otherwise.
- **At most 300 products, newest first.** `total` says how many the store has. Pass the
  answer to `shop_from_wimall(vendor, data)` as it is. Vendor Tools keeps this list only as
  the assistant's index of names (refreshed hourly) and does not copy it into the vendor's
  product list. Details come from §2.4 when a member asks.

### 2.4 `POST /products/details`: a few products in full

```json
{ "phone": "237699000111", "refs": ["665f1c…", "665f1d…"] }
```

`refs` holds 1 to 5 product ids from `/products`. The assistant's AI picks them when a member asks
about a product. The answer is `{ "status": "ok", "products": [...], "missing": [...] }`, or the
same `no_account` / `not_vendor` / `no_store` / `not_verified` answers as §2.3.

```json
{
  "ref": "665f1c…", "name": "Sac noir", "url": "https://…/products/sac-noir", "type": "physical",
  "category": "Sacs", "description": "Cuir véritable. 2 poches.",
  "price_min": 12000, "price_max": 15000, "in_stock": true, "negotiable": false, "free_delivery": true,
  "options": [{ "name": "Couleur", "values": ["Noir", "Rouge"] }],
  "variants": [{ "name": "Rouge / M", "price": 12000, "was": 15000, "in_stock": false, "negotiable": false, "unit": null }],
  "photos": [{ "url": "https://…/p/1.jpg", "mime": "image/jpeg" }]
}
```

- **Only the phone's own store.** Each ref goes through the storefront's publishable lookup, and
  its vendor must be the phone's vendor. Anything else is listed in `missing`: another shop's
  product, a draft, a suspended or deleted product. One vendor's assistant can never quote
  another vendor's goods.
- **Same price rule as §2.3.** `price` is the display price, `was` is the crossed-out price
  when the variant is on sale, and the floor is never sent. A service variant gives its
  "from" price, with `unit` (for example `per 60 min`).
- **`description`** is plain text with tags removed, at most 1000 characters.
- **`photos`** holds public https JPEG and PNG files only, at most 3, main photo first.
  WebP and private files are left out because WhatsApp would not show them as a photo.

## 3. The app (Wi-Vendor and the Wi-Mall customer app)

The routes are identical on both apps. Only the prefix changes: `/api/vendor/assistant` on
Wi-Vendor, `/api/customer/assistant` on Wi-Mall.

- **Wi-Vendor: owner only.** A team-member (staff) session gets `403 AUTH_TEAM_PERMISSION_FORBIDDEN`,
  `details.required: "owner"`, on all three routes — the alerts carry the owner's group messages.
  Hide the alerts screen and its badge when `GET /api/me/team-context` says `isOwner: false`.
  The push goes to the owner's devices only, so staff never receive one.
- **The session decides what you see.** The account comes from the session and the app from
  the route, so a caller only ever sees their own alerts in their own app.

| Route | What it does |
|---|---|
| `GET …/alerts?status=open\|all&limit=20` | Returns `{ alerts: [...], openCount }`, newest first. Use `openCount` for the badge. |
| `GET …/alerts/:id` | Returns one alert and marks it read. |
| `POST …/alerts/:id/answer` `{ button, text? }` | Answers with the tapped button. `text` is required for `edit` (1 to 700 characters). |

The push carries `data.type = "assistant.alert"`, `aggregateType = "assistant_alert"`,
`aggregateId = <alert id>` and `path = "assistant/alerts/<id>"`. Open the alert screen when
it is tapped.

What the answer route can return:

| Result | Meaning | What the app does |
|---|---|---|
| 200 | Taken. Returns the alert with `status: "answered"`. | Show it as done. |
| 409 `ASSISTANT_ALERT_CLOSED` | Already answered, or over (`details.reason`: `already`, `expired`, `alert_unknown`). | Refresh. The alert is now closed. |
| 422 `ASSISTANT_ALERT_BAD_TEXT` | The "Edit" text is empty or too long. | Let the vendor fix it. |
| 422 `ASSISTANT_ALERT_NO_CREDIT` | Not enough credit for the AI to answer. `details.refillUrl` is where the vendor tops up (their Vendor Tools page), or `null` when Vendor Tools sent none (since 2026-12-24, TEAM-ACCOUNTS-PLAN § 2.4 D-2). | Show "Top up" opening `refillUrl` when it is set. The alert stays open. |
| 422 `ASSISTANT_ALERT_BAD_BUTTON` | Not a button of this alert, or a link button. | Should not happen from the UI. |
| 502 `VENDOR_TOOLS_ANSWER_FAILED` | Vendor Tools did not take it. The alert stays open. | Offer to retry. |
| 503 `VENDOR_TOOLS_ANSWER_NOT_CONFIGURED` | Answering is off on this server. | Show an error. |

Alerts are **deleted 48 hours after they arrive** (TTL index on `purgeAt`, also returned as
`expiresAt`), answered or not. This matches Vendor Tools' own 48-hour rule for group messages.

## 4. Wi-Mall → Vendor Tools (the answer webhook)

When a button is tapped, Wi-Mall sends:

```
POST <VENDOR_TOOLS_ANSWER_URL>
x-wimall-secret: <VENDOR_TOOLS_ANSWER_SECRET>
{ "alert_id": 42, "phone": "237699000111", "button": "edit", "text": "Oui, 15 000 FCFA" }
```

The webhook must:

1. Check the secret, using a constant-time compare.
2. Call `assist_alert_answer(alert_id, phone, button, text)`.
3. Reply `200` with its result: `{ ok: true, … }` or `{ ok: false, code }`. On `no_credit` it adds
   `refill_url`: the vendor's Vendor Tools page (`https://…`, at most 500 characters).

How Wi-Mall reads the reply:

| Reply | What Wi-Mall does |
|---|---|
| `ok: true` | Marks the alert answered. |
| `code` is `already`, `expired` or `alert_unknown` | Closes the alert and tells the app (409). |
| `code` is `bad_text`, `bad_button` or `no_credit` | Puts the alert back to open and tells the app (422). On `no_credit`, `refill_url` is relayed as `details.refillUrl` when it is an https URL of at most 500 characters, else `null` (an older webhook sends none). |
| Anything else: non-2xx, timeout after 10 s, or no JSON | Puts the alert back to open and tells the app to retry (502). |

The webhook then continues on its own. On `next: 'think'` it runs the AI; on `next: 'act'` it
sends the actions. Wi-Mall does not wait for either.

## 5. Configuration

| Variable | Side | Effect when unset |
|---|---|---|
| `VENDOR_TOOLS_SERVICE_TOKEN` | Wi-Mall, and the same value as a Vendor Tools n8n credential | `/api/internal/vendor-tools` is closed (503) |
| `VENDOR_TOOLS_ANSWER_URL` | Wi-Mall | Answering is off (503); alerts still arrive |
| `VENDOR_TOOLS_ANSWER_SECRET` | Wi-Mall, and the same value checked by the webhook | Answering is off (503) |

In production, a secret under 16 characters or a placeholder value stops the boot, and so
does an `http://` answer URL. Use two different secrets, one per direction.

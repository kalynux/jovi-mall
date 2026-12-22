# Vendor Product Reviews API

**New 2026-11-28** (team accounts, owner decision O-7). Implemented in
`modules/reviews/controllers/vendor-product-review.controller.ts` and
`repositories/review.repository.ts` (`listPublishedForVendorProducts`). Pinned by
`npm run test:team-insights` (§ 7) and `npm run verify:team-scope` (§ 8).

The reviews **customers wrote about your products**. Not to be confused with
`/api/vendor/reviews`, which is the ratings **you give** deliveries.

**Endpoint:** `GET /api/vendor/product-reviews`. **Auth:** vendor role, **seller** kind only (a
provider's listing reviews are `GET /api/vendor/listings/:id/reviews`). **Team permission:**
`reviews.reply` (the owner always has it; the Support and Manager presets include it).

## Query

| Parameter | Rule |
|---|---|
| `page` | ≥ 1, default 1. |
| `limit` | 1–50, default 20. |
| `productId` | Optional. Only this product's reviews. |
| `rating` | Optional, 1–5. Only reviews with exactly this many stars. |

Any other parameter is a `400`.

## Response (200)

```json
{
  "success": true,
  "data": [
    {
      "id": "…",
      "rating": 5,
      "title": "Great kettle",
      "body": "Boils in two minutes.",
      "publishedAt": "2026-11-20T09:14:00.000Z",
      "productId": "…",
      "productTitle": "Electric kettle 1.7 L"
    }
  ],
  "meta": { "total": 12, "page": 1, "limit": 20, "totalPages": 1 }
}
```

- **Published reviews only**, newest first. A review an administrator took down is not listed,
  exactly as on the storefront.
- **No author identity** — the same row the storefront shows, plus which product it is about.
  You learn what was said, never who said it.
- `productTitle` is `null` when the product has since been deleted.

## Team members limited to some locations

They see the reviews of the products **currently** at their locations (a product's pickup
address or agency depot). Products with no pickup address are the "online & services" location.
A `productId` outside their locations answers an **empty page** (`total: 0`), the same as a
product nobody reviewed.

## Replying

**Not available.** Reviews have no reply today; this endpoint is read-only.

## Errors

`400` for an invalid query, `403 AUTH_TEAM_PERMISSION_FORBIDDEN` for a team member without
`reviews.reply`.

# Team — staff, roles and invitations (agency)

**Team accounts, WP-4** (`PRODUCTION-READINESS/TEAM-ACCOUNTS-PLAN.md` § WP-4). Base path **`/api/agency/team`**.

This is the **same API as the vendor's** — same routes, bodies, answers and errors — documented once in
[`../vendor/team.md`](../vendor/team.md). Read that page; only the differences are listed here. The invitee's side
and staff sign-in are in [`../auth/workspaces.md`](../auth/workspaces.md).

All routes: `requireAuth → requireRole(['agency']) → requirePermission.ownerOnly()`. Only the agency **owner**
reaches them; a staff session gets `403 AUTH_TEAM_PERMISSION_FORBIDDEN` (`details.required: "owner"`).

## What differs from the vendor

| | Agency |
|---|---|
| Presets | `manager`, `dispatcher`, `warehouse`, `accountant`, `support` (see `GET /roles`) |
| Permissions | the agency catalog (`shipments.*`, `tracking.view`, `agents.*`, `inventory.manage`, `vendors.manage`, `magazin.edit`, `cod.manage`, …) — always read it from `GET /permissions` |
| `GET /locations` | the Magazin **depots** only: `{ kind: "agency_depot", id, agency_id, label, city, region }`. There is **no** "Online & services" entry, and `includeUnlocated: true` is refused (`422 TEAM_LOCATION_UNKNOWN`) |
| What locations limit | **depot stock only** — deliveries are never limited by location (Q-3) |
| Plan limits | Agency Free / Growth / Scale: **3 / 10 / 50** |
| Invitation link | `<agency app>/team-invitation?token=…` |
| WhatsApp template | `team_invitation_agency` (switched off until approved) |

## The live map

A member who loses access to the live map — **suspended**, **removed**, **leaving**, or no longer holding
`tracking.view` after a role change (their roles, or a custom role they hold being edited) — is cut off the live
map immediately (owner decision D-10): the platform refuses their next request, and the same transaction writes a
`viewer.revoked` event that tells geo-tracker to drop that staff session's watchers (WP-11b, live since 2026-11-30 —
[`../tracking/live-tracking.md`](../tracking/live-tracking.md#viewerrevoked--a-staff-member-cut-off-the-live-map-team-accounts)).
A member without `tracking.view` gets `200 { all: false, agents: [] }` from `GET /api/tracking/visible-agents` — an
empty map, never an error.

## Activity log

`GET /api/agency/team/activity` — the same view as the vendor's, documented in
[`../vendor/team.md` § Activity log](../vendor/team.md#activity-log-who-did-what): every write made in the agency by
anyone signed in to it (staff and owner), merged with the team's history, newest first; owner only. Differences:
routes read `/api/agency/…`, and `permission` takes a key of the **agency** catalog (`shipments.dispatch`,
`cod.manage`, …) or `owner_only` — a vendor key is refused (`400`).

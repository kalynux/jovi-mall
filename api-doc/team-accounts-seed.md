# Team accounts: the development seed (`seed:team`)

A ready-made world for building the team screens, the workspace picker, location scope and the
invitation page against. Local databases only.

```bash
npm run seed:plans            # first: the seat limits come from the seeded plans
npm run seed:team             # wipe the team seed, then build it again (idempotent)
npm run seed:team -- --clean  # wipe only
```

It needs MongoDB as a **replica set** (team writes are transactions). It refuses
`NODE_ENV=production` and any `MONGO_URI` that is not `localhost` / `127.0.0.1`, and it refuses
to start if `seed:plans` has not run. Invitation e-mails go to the console mail provider (nothing
is sent); WhatsApp invitations are off.

Every row is written through the same services the API uses (plan assignment, custom roles,
`invite`, and `register` through the invitation), so seats, `team_member_events`, `is_member`,
`roles: []` and the Terms acceptance are exactly what the API would have produced.

## What it creates

| Business | Kind | Plan (seats) | Locations | Staff | Pending invitation |
|---|---|---|---|---|---|
| **Marché Akwa** | seller vendor | `growth` (10) — 4 used | A "Boutique Akwa", B "Boutique Bonabéri", depot 1 of Sawa Express (it stores one product), "Online & services" | Manager (all) · Order handler (address A only) · Accountant + custom role "Money access" = `money.read` (all) | Support |
| **Studio Sawa** | provider vendor | `provider_plus` (3) — 2 used | "Online & services" | custom role "Listings" = `listings.manage` ("online & services" only) | Support |
| **Sawa Express** | agency | Agency Free (3) — 3 used | depot 1 "Dépôt Ndokotti", depot 2 "Dépôt Bonamoussadi" | Dispatcher (all) · Warehouse clerk (depot 1 only) | Support |

Marché Akwa has three products: one at A, one at B, one stored at depot 1. The clerk at A sees
only the first.

## How to sign in

The password for **every** account is `TeamSeed123!`.
`POST /api/auth/login` (cookies) or `POST /api/auth/mobile/login` (tokens), body
`{ identifier, password }`; add `app: 'vendor' | 'agency' | 'website'` to try the per-app lists (O-4).

| Identifier | Who | Lands in |
|---|---|---|
| `teamseed-seller-owner@jovitest.cm` (or `+237690007101`) | Owner of Marché Akwa | `own:vendor`, vendor app |
| `teamseed-provider-owner@jovitest.cm` (or `+237690007102`) | Owner of Studio Sawa | `own:vendor`, vendor app |
| `teamseed-agency-owner@jovitest.cm` (or `+237690007103`) | Owner of Sawa Express | `own:agency`, agency app |
| `teamseed-seller-manager@jovitest.cm` | Grace Mbarga, Manager | Marché Akwa seat, vendor app |
| `teamseed-seller-clerk@jovitest.cm` | Paul Etoa, Order handler, address A | Marché Akwa seat, vendor app |
| `teamseed-seller-accountant@jovitest.cm` | Clarisse Nkolo, Accountant + `money.read` | Marché Akwa seat, vendor app |
| `teamseed-provider-listings@jovitest.cm` | Yannick Fouda, Listings | Studio Sawa seat, vendor app |
| `teamseed-agency-dispatcher@jovitest.cm` | Serge Ndongo, Dispatcher | Sawa Express seat, agency app |
| `teamseed-agency-warehouse@jovitest.cm` | Aline Ekane, Warehouse clerk, depot 1 | Sawa Express seat, agency app |

Staff accounts hold `roles: []` and one seat each, so sign-in goes straight into the seat (no
picker); the token carries `tm`. The seat ids (`team:<memberId>`) change on every run; the seed
prints them.

To see the **picker**, invite one of these people into a second business from an owner session
(for example the Sawa Express owner invites `teamseed-seller-clerk@jovitest.cm`), accept it
signed in as them, and sign in again.

## The pending invitations

The seed prints one link per business:

- the page: `<VENDOR_APP_URL | AGENCY_APP_URL>/team-invitation?token=…`;
- the preview: `GET /api/team-invitations/<token>`.

The tokens are derived from fixed strings, so the links are the same on every run. No account
holds the invited addresses (`teamseed-{seller,provider,agency}-invitee@jovitest.cm`), so the
page offers to create one: `POST /api/team-invitations/<token>/register`
`{ password, displayName, terms_accepted: true }`. That spends the link; run the seed again to get it
back. Sawa Express is then at 3 of 3 seats, so its owner's next invitation answers
`409 TEAM_SEAT_LIMIT_REACHED`.

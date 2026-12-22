# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> ## ⚠️ Agent-contract refactor — one item left, and it is a decision
>
> The COD **shared-pool** model, the contract lifecycle, negotiated terms, agent
> earnings on **both** payment methods, and every admin/agent controller are built,
> reachable and live. The old independent per-agency cap
> (`cod.max_exposure_override`) is gone from the model, and **nothing below still
> describes the pre-refactor model**.
>
> 1. ⛔ **The trust composite is BUILT but runs in SHADOW, and that is deliberate.**
>    `AgentTrustService` and `AgentTrustRecomputeWorker` compute the five-factor score
>    nightly and write `trust_signals.composite_score` **only**;
>    `CodTrustService.applyEvent` is still the sole writer of `cod.trust_score`, the
>    number `CodExposureService` turns into an agent's cash limit. See
>    [§ Agent trust score](#agent-trust-score-live-vs-shadow) for where the decision
>    is recorded. **This is the only item still open, and ONE of its two blockers is
>    now gone**: O-7 was answered 2026-08-23 with a persistent administrator override
>    (`verify:agent-contract`'s last block is what proves a recompute cannot erase
>    it). What remains is **data, not a decision** — `audit:trust-shadow` still
>    reports **0 delivery reviews on 10 agents**, so all 50 rating weight resolves to
>    the seed and the composite is structurally incapable of lowering anybody. Nobody
>    can write code that fixes that; it needs real deliveries to be rated.
> 2. ✅ **The collection rename and the `cod.outstanding_balance` backfill are
>    CLOSED as not applicable pre-production** (owner decision D-5, 2026-08-21) —
>    not forgotten. The code has been post-rename since before the decision;
>    `agent_agency_memberships` appears nowhere in `src/`. The reasoning is in the
>    handoff doc's § "Not built at all".
> 3. ✅ **Both verification items are BUILT — 2026-08-23.** The 7 scenarios including
>    the concurrent-allocation race are `npm run verify:agent-contract` (**81**), and
>    the 8-step E2E is `npm run verify:agent-e2e` (**55**). Both need Mongo as a
>    replica set. `npm run test:agent-domain` (211) is still DB-free by construction
>    and still covers neither — that is what these two are for.
>
>    ⚠ **They found two live defects on their first run**, both on the order path and
>    both silent: the stock commit was a no-op (an `$inc` smuggled through a `$set`
>    builder behind an `as any`, so **no sale ever decremented stock**), and
>    `markProductsOrdered` threw a BSONError on every paid order because
>    `OrderRepository.findById` populates `items.product_id`. Both are fixed. That is
>    the argument for these two suites in one sentence.
>
> **Read [AGENT-CONTRACT-REFACTOR.md](./AGENT-CONTRACT-REFACTOR.md) before touching
> `src/modules/agents/`, `src/modules/cod/`, or
> `src/modules/shipments/shipment.service.ts`.** It lists what is built, what is not,
> the decisions already settled with the product owner, and the order to finish in.
> **Delete this banner when item 1 closes** — not before, and do not delete it in
> exchange for a sentence somewhere else.

## Commands

```bash
npm run dev          # Start dev server with hot reload (ts-node-dev) — :8022 by default
npm run build        # tsc → dist/, THEN copy-build-assets.ts. Both halves are required
npm run start        # Run compiled server (production)
npm run lint         # ESLint with zero warnings allowed
```

⚠ **`npm run build` is `tsc` plus an asset copy, and the second half is not decoration.**
`tsc` emits `.js` and — via `resolveJsonModule` — imported `.json`, and **nothing else**. So
anything read off disk at runtime through a `__dirname`-relative path lives in `src/` and never
reaches `dist/`, which makes the two run paths silently disagree: `npm run dev` resolves it,
`npm start` and every container image do not.

That was not hypothetical. `mail.service.ts` reads `__dirname/templates/<name>.hbs` and the six
Handlebars templates were **never** in `dist/` — welcome, verify-email, reset-password and the
three notification digests all threw `MAIL_TEMPLATE_NOT_FOUND` in any deployment running the
compiled output. It survived because development never runs the build and CI type-checks without
ever building; containerising the service is what surfaced it.

`scripts/copy-build-assets.ts` copies them from an **explicit manifest** (a glob was rejected —
`src/` also holds READMEs and a test PDF, none of which belong in a runtime image), and
`test:system` scans `src/` for asset extensions and fails if one is neither in the manifest nor
in its ignore list. Adding a `.hbs`/`.sql`/`.yaml` under `src/` means adding it there.

### Containers

`Dockerfile` has three targets — `builder` · `toolbox` · `runtime` — on `node:22-bookworm-slim`.
Node 22 is pinned in **three** places that must agree (`engines`, the Dockerfile `FROM`, CI's
`NODE_VERSION`); `firebase-admin@14` requires `>=22`, so it is a runtime constraint and not only
policy. Read the Dockerfile's header before editing it — every rule in it has a reason written out.

**`toolbox` is the only image that can run a migration**, and it exists because the runtime one
structurally cannot: `scripts/` is never compiled and `ts-node` is a devDependency, so
`npm ci --omit=dev` produces an image with no way to run any of the twenty. Migrations go
`docker compose run --rm jovi-mall-toolbox npm run migrate:up`.

⚠ **`node_modules` and `storage/` are in `.dockerignore`, and both are correctness.** `bcrypt`
and `sharp` resolve platform binaries at install time, so a `node_modules/` built on this Windows
machine carries `@img/sharp-win32-x64` and produces a container that installs cleanly then throws
at the first hash or resize — `npm ci` runs inside the image for exactly that reason. `storage/`
is 112 MB of real uploads that belong in a named volume (D-6), never an image layer.

Data/ops scripts (all `ts-node scripts/…`, and `src/scripts/**` is ESLint-ignored):

**Run migrations through the runner, not the individual bindings.** `npm run migrate:status` and
`npm run migrate:up` are the front door; the individual bindings still work and are what the
runner spawns, but only the runner writes the ledger. See "The migration ledger" below.

```bash
npm run migrate:status                   # each of the 20: applied / not applied / applied-but-changed
npm run migrate:up                       # apply everything unapplied, in the declared order, ledgered
npm run migrate:up -- --dry-run          # rehearse all 20; write nothing, ledger nothing
npm run migrate:up -- --only migrate:storefront-indexes
npm run aggregate:analytics              # Populate vendor analytics data
npm run backfill:last-ordered            # Backfill last-ordered-at (idempotent, --dry-run)
npm run backfill:pickup-locations        # Backfill pickup locations (idempotent, --dry-run)
npm run backfill:shipment-tracking-numbers  # Stamp legacy shipments (idempotent, --dry-run)
npm run migrate:customer-payment-methods # → user_payment_methods (idempotent, --dry-run)
                                         # ⚠ migrate:agent-memberships is GONE (2026-08-23) — it
                                         # wrote the retired status literal `approved`, so its
                                         # create would have thrown; deleted rather than repaired
                                         # because D-5 leaves it no rows to carry
npm run migrate:agent-deposits           # backfill deposit status/recipient (idempotent, --dry-run)
npm run migrate:contract-terms           # terms_proposed_by/terms_version (idempotent, --dry-run)
npm run migrate:cod-late-deposit-index   # DROP the agent-scoped late_deposit index (--dry-run)
npm run migrate:agent-vehicle-colors     # normalize vehicle_info.color to the palette; reports
                                         # every off-vocabulary value (idempotent, --dry-run)
npm run migrate:drop-agent-invites       # ⚠ the ONLY DESTRUCTIVE one: DROPS agent_invites, the
                                         # orphan of the deleted email-invite subsystem. Reads and
                                         # prints (count, indexes, by-status, newest) before it
                                         # drops; a no-op once gone (idempotent, --dry-run)
npm run migrate:booking-rule-timezones   # clear the legacy 'UTC' default off availability rules so
                                         # they inherit the vendor's zone; reports every rule whose
                                         # effective hours would move (idempotent, --dry-run)
npm run migrate:booking-number-index     # the PARTIAL unique index on bookings.bookingNumber.
                                         # Partial because legacy bookings carry null and a plain
                                         # unique index refuses to build against more than one of
                                         # them. It is the only thing enforcing that a booking
                                         # handle is unique besides the generator's counter — and
                                         # a database restored without that counter re-issues
                                         # numbers customers are already holding, silently
                                         # (idempotent, --dry-run)
npm run migrate:inventory-indexes        # the agency stock-movement + storage-invoice indexes.
                                         # Two of them are correctness: one stops a retried payment
                                         # webhook selling a depot shelf twice, the other stops the
                                         # monthly storage run issuing two statements for one month
                                         # (idempotent, --dry-run)
npm run migrate:storefront-indexes       # build the public-catalog indexes, incl. the ONE $text
                                         # index in this codebase. autoIndex builds them too, but
                                         # silently — a failed build leaves every storefront request
                                         # scanning the collection (idempotent, --dry-run)
npm run migrate:payment-indexes          # build the Phase 1 payment indexes: the UNIQUE
                                         # (gateway, eventId) webhook dedup + its 45-day TTL, and
                                         # the sparse-unique merchant_ref on payment_transactions,
                                         # plan_purchases and credit_topups. Same autoIndex-fails-
                                         # silently argument as above, except here the silent
                                         # failure disables replay protection entirely
                                         # (idempotent, --dry-run)
npm run audit:stuck-payments             # READ-ONLY: how much money sits in payments that never
                                         # closed — the backlog from before the reconciliation
                                         # worker. Fixes nothing, deliberately [-- --days=90 --json]
npm run seed:tickets [-- --clean]        # also: seed:plans, seed:cod [-- --clean]
npm run seed:blog                        # the house byline ONLY — no articles, deliberately
npm run seed:cod-shipments [-- --clean]  # 7 COD shipments across the lifecycle, on the
                                         # EXISTING agency b0…05 + agent b0…06, with real
                                         # geocoded Douala pickup/drop-off addresses
npm run seed:team [-- --clean]           # team accounts: a seller (2 addresses + a depot), a
                                         # provider and an agency, 6 staff + 3 pending invitations,
                                         # all through the team services. Needs seed:plans; local
                                         # Mongo only. Sign-in table: api-doc/team-accounts-seed.md
npm run simulate:notifications
```

No test *framework* is configured. Tests are plain ts-node scripts under `scripts/test/` with
hand-rolled asserts — follow that convention rather than introducing a runner:

```bash
npm run test:agent-domain                      # agent domain (211 assertions, no DB needed)
npm run verify:agent-contract                  # the seven invariants the refactor locked, against
                                               # real Mongo (66) — NEEDS a REPLICA SET. Its subject
                                               # is everything test:agent-domain structurally cannot
                                               # see: every guard here is enforced by a QUERY FILTER
                                               # rather than an `if`, and a DB-free stub cannot fail
                                               # a filter. The concurrent-allocation race (10
                                               # simultaneous reservations against a cap of 3 admit
                                               # exactly 3), the §1 worked example with its numbers
                                               # (three agencies wanting 1M each out of one 1M pool),
                                               # a threshold below the cash already held, the cash
                                               # chain's two exact invariants (balance == Σ ledger;
                                               # Σ slices == pot) incl. that a REFUSED debit leaves
                                               # no ledger row, the settlement-vs-deactivation RACE
                                               # (request raised clear, cash collected, approval
                                               # refused), pausing not freeing the pool, and
                                               # ban-as-override-not-cascade
npm run verify:agent-e2e                       # one COD delivery end to end (55) — NEEDS a REPLICA
                                               # SET. Contract formation → checkout → offer/accept →
                                               # transit → the delivery code → the hand-over →
                                               # capacity + the terminal tracking verdict → clean
                                               # termination, through the REAL services. It builds
                                               # its own world under `e2eac…` and deletes it, so it
                                               # touches no real agency or agent. Its value is the
                                               # CHAIN: it pins that for a COD delivery the terminal
                                               # verdict rides `cod.collection.recorded` and NOT
                                               # `shipment.status_changed` — a geo-tracker author
                                               # closing sessions only on the latter would leave
                                               # every COD session open forever, with no symptom on
                                               # this side at all. It found two live silent defects
                                               # on its first run (the stock-commit no-op and the
                                               # markProductsOrdered BSONError)
npm run test:agent-trust                       # the trust composite and its nightly worker (35, no
                                               # DB) — incl. the SOURCE SCAN that keeps the shadow a
                                               # shadow: the worker must not write cod.trust_score
npm run test:agent-shipment-status             # the shared transition map, the map↔schema drift
                                               # guard, and the agency notification catalog's
                                               # five-language completeness (32, no DB needed)
npm run test:earnings-quote                    # the delivery-fee arithmetic (29, no DB needed)
npm run test:pickup-depot                      # the agency-depot pickup location (44, no DB needed)
npm run test:agency-inventory                  # the agency stored-SKU roster AND its counted
                                               # stock (99, no DB) — the movement deltas, the
                                               # asymmetric non-negative rule, an idempotent replayed
                                               # sale, drift-vs-ledger, and SOURCE SCANS for the two
                                               # invariants nothing behavioural can see: only the two
                                               # repositories write the counters, and nothing in the
                                               # storage-invoice path moves money
npm run test:vehicle-profile                   # vehicle colour + photo merge (31, no DB needed)
npm run test:payout-methods                    # the shared payout schema + switch (53, no DB needed)
npm run test:booking-availability               # booking windows/timezones/seats (54, no DB needed)
npm run test:booking-notification              # the booking number + the notifications that name
                                               # it (40, no DB). Its first section is the reason it
                                               # exists and generalises past bookings: for every
                                               # `booking.*` event, every field either notification
                                               # handler READS must be one the producer PUBLISHES,
                                               # by source scan. `DomainEvent.payload` is `any`, so
                                               # a handler destructuring `bookingNumber, serviceName,
                                               # startTime` off an event carrying `productTitle,
                                               # vendorName, startAt` type-checks perfectly and
                                               # agrees with the producer on NOTHING — which is what
                                               # shipped, and what sent every vendor "New booking #
                                               # for scheduled on Invalid Date." in five languages
                                               # while failing the WhatsApp send outright (Meta
                                               # rejects an empty template parameter). No linter,
                                               # type-checker or runtime error can see it: the empty
                                               # string IS the designed rendering of a missing value
                                               # (`message-renderer.ts`), so the defect looks like
                                               # copy. It also distinguishes a REQUIRED unpublished
                                               # read (a failure) from an OPTIONAL one (dead weight,
                                               # reported) — the customer handler's `?`-declared
                                               # fields with fallbacks are exactly why its half of
                                               # the same event was never broken
npm run test:customer-notifications             # customer catalog + balance settlement (53, no DB) — plus
                                               # GAP-012: the ticket situations, the pure status→situation
                                               # policy, and the assertion that every customer_* template has
                                               # APPROVAL COPY in whatsapp-templates.md. All 18 were registered
                                               # in code and documented nowhere, which is the same as not
                                               # existing: an unapproved template fails on send
npm run test:blog                              # article blocks, slug keys, DTO projection (91, no DB
                                               # needed). Includes the CROSS-REPO fixture list that
                                               # wi-admin's test:content mirrors byte-for-byte — the
                                               # block union lives in both repos with no shared
                                               # package, and that list is what keeps them in step
npm run test:rich-description                  # structured descriptions (149, no DB) — the WhatsApp and
                                               # Telegram formatters asserted against the vendor
                                               # dashboard's OWN fixtures byte-for-byte (two repos, no
                                               # shared package), the href scheme allowlist, the
                                               # null-clears semantics against a fake repository, and
                                               # source scans proving the field reaches all four write
                                               # endpoints while staying OUT of the $text index, the
                                               # vectoriser payload and every public DTO
npm run test:product-categories                # the shared category list (91, no DB) — the duplicate
                                               # guard in BOTH failure directions (variants merge
                                               # silently; "Cap" never becomes "Cup"), the write path
                                               # against a fake incl. the unique-index race, the
                                               # "did you mean" refusal writing NOTHING, the filter
                                               # never resolving a typo, and source scans that every
                                               # product write resolves through resolveForWrite
npm run test:public-catalog                    # the storefront's visibility rules and projections
                                               # (100, no DB). Its core is a set of LEAK assertions:
                                               # DTOs are built from documents carrying vendorId,
                                               # suspension notes, pickup address ids and
                                               # vectorisation state, and the serialised output is
                                               # asserted to contain none of it. /api/public/* has no
                                               # auth guard, so those projections ARE the access
                                               # control.
npm run test:reviews                           # reviews & ratings (79, no DB) — the target matrix
                                               # (which aggregates one review moves, and why an
                                               # agency's review never moves its OWN score), the
                                               # everything-publishes rule and the three admin
                                               # verbs, LEAK assertions that a public
                                               # review carries no author identity, and SOURCE SCANS
                                               # for the invariants no behavioural test can see:
                                               # exactly one writer of `review_aggregates`, the trust
                                               # collector as its only reader, a compare-and-set on
                                               # the moderation verdict, and no public route to a
                                               # delivery review
npm run test:customer-order-detail             # the customer's view of a parcel (46, no DB) — the
                                               # ADR-A06 agent-disclosure window as a TOTAL table over
                                               # all eleven shipment statuses, the partial-name
                                               # reducer, and SOURCE SCANS for the two rules nothing
                                               # behavioural can see: an agent outside the window is
                                               # never LOOKED UP (so there is nothing to leak), and
                                               # the stored full name never reaches the DTO. Its
                                               # second half pins the 2dsphere null-`location` rule
                                               # across all THREE models that carry it — the defect
                                               # that made "add a second saved address" impossible
npm run test:storefront-checkout               # stock semantics + the cart write contract (50, no DB).
                                               # Largely a SOURCE SCAN, because the invariant that
                                               # matters is structural: reserve writes no stock,
                                               # commit writes it once, release writes none. A
                                               # regression is invisible to every other test — orders
                                               # still work and stock just quietly drains.
npm run test:bargain-price                     # bargainable pricing (145, no DB) — the Zod fragment on
                                               # all four schemas, the pure rule's whole decision table,
                                               # the `bargainable` derivation, the repository's update
                                               # operators, and a SOURCE SCAN proving the rule is called
                                               # BEFORE the stock gate and the file reconcile, and that
                                               # cart/orders/earnings/cod/shipments never mention it
npm run test:connections                       # the unified messaging-connection domain (100, no DB) —
                                               # the 6-char code's alphabet and unbiased sampling, the
                                               # normalizer's FIXED-POINT property (a generated code can
                                               # never contain a glyph it rewrites, so it cannot collapse
                                               # two live codes), a LEAK assertion that no DTO ever emits
                                               # an external_id, and three SOURCE SCANS: the redeem route
                                               # is under /api/me and NOT the rate-limit-exempt
                                               # /api/webhooks, the store claims with SET NX and spends
                                               # with an atomic Lua script, and no `wa` sub-document /
                                               # telegram_links / wa_verify reference survives anywhere.
                                               # Its scans strip COMMENTS first — the tombstones that
                                               # explain what was deleted are the most useful thing in
                                               # that diff, and a scan that forces their removal has made
                                               # the codebase worse
npm run test:mail-chain                        # the mail provider failover chain (110, no DB, no
                                               # network) — the whole classification table, both
                                               # HTTP adapters against a fake `fetch`, and the
                                               # latch. It exists because the subject is what a
                                               # provider does when it says "your allowance is
                                               # spent", and that cannot be produced on demand
                                               # against a live account without burning a day's
                                               # quota — which, on a free tier of 300, means
                                               # destroying the platform's ability to send mail
                                               # for a day in order to test that it can. Its
                                               # highest-value cases are the ones a naive
                                               # mapping gets BACKWARDS: Brevo's
                                               # `not_enough_credits` at **400** as well as 402
                                               # (a status-only rule reads it as a malformed
                                               # request, does not latch, and re-asks an
                                               # exhausted provider all day), Resend's **three**
                                               # different conditions sharing one 429, and its
                                               # 403 unverified-sender-domain being a rejected
                                               # MESSAGE rather than a bad credential — calling
                                               # it auth sends an operator to rotate a key that
                                               # was never wrong. Plus the rule that outranks
                                               # everything (a latch may never DROP a message,
                                               # so a fully-latched chain still tries) and
                                               # SOURCE SCANS for the three structural
                                               # invariants: MailService reaches the provider
                                               # through the singleton and builds none of its
                                               # own, the chain names no provider at all, and no
                                               # adapter throws a bare Error
npm run verify:mail-providers                  # the same chain against the REAL provider APIs —
                                               # NEEDS keys. Read-only by default: credentials,
                                               # Brevo's remaining allowance, Resend's domain
                                               # verification state. `-- --send=you@example.com`
                                               # additionally sends one real message per provider
                                               # and one through the chain. Sending is OPT-IN with
                                               # no default recipient, because ADR-014 D-2's rule
                                               # applies — on a 300/day free tier a suite that
                                               # sent on every run would spend 1% of the
                                               # platform's daily capacity to report that it
                                               # works. It SKIPS GREEN and says so per provider
                                               # with no credential. Its § 5 is the claim
                                               # test:mail-chain structurally cannot make: a
                                               # deliberately-invalid key produces a REAL 401 and
                                               # the next member is proven to carry the message —
                                               # chosen over forcing a quota refusal because it
                                               # costs no allowance and because `auth` is the
                                               # verdict that must not latch, so it leaves no
                                               # state behind. First live run found the Gmail
                                               # App Password revoked (`535-5.7.8`), which no
                                               # offline suite could see
npm run test:email-verification                # the two emailed-token links (30, no DB) — that
                                               # registration verification points at the STOREFRONT
                                               # page rather than at this API, that POST and the
                                               # LEGACY GET both answer /auth/verify-email, and that
                                               # `app=` is stamped from the session-holding half of
                                               # each flow. Mostly a SOURCE SCAN, because the thing
                                               # guaranteed is a URL read by a browser somewhere
                                               # else: a link nobody clicks reports success either
                                               # way, which is how the raw-JSON envelope survived
npm run test:password-epoch                    # password-change revocation: the iat-vs-epoch
                                               # predicate, the whole-second boundary that keeps the
                                               # caller's own replacement token valid, and a source
                                               # scan proving BOTH credential paths call it (25, no DB)
npm run test:uploads                           # the virus scanner and the private storage trees
                                               # (73, no DB — the clamd group talks to a FAKE daemon
                                               # on a loopback socket). Its spine is SOURCE SCANS,
                                               # because both findings it guards are wiring rather
                                               # than logic and a regression is invisible elsewhere:
                                               # no file may construct a scanner directly (the
                                               # factory is the only door), no upload config may
                                               # hardcode a `provider:` (four of five did, so three
                                               # live paths took a test double), no express.static
                                               # may reach a private tree, and no file may build a
                                               # FileDetail by hand (three did, so the "single choke
                                               # point" for the public/authorized URL split was not
                                               # one). Plus the clamd wire protocol against real
                                               # bytes — NUL-terminated AND newline-terminated
                                               # replies, an ERROR reply, the multi-chunk framing
                                               # reassembled and compared, and the timeout. That
                                               # group exists because a live EICAR check found a bug
                                               # every source scan had passed
npm run test:mobile-auth                       # bearer auth for cookie-less clients (103, no DB) —
                                               # the /auth/mobile/* namespace, the token envelope,
                                               # the two /api/auth rate-limit buckets, and the
                                               # Capacitor origin rule. Three of its groups are
                                               # SOURCE SCANS, because the invariants are structural
                                               # and a regression is invisible elsewhere: the mobile
                                               # controller must set no cookie, the credential bucket
                                               # must stay the DEFAULT under /api/auth, and — the
                                               # load-bearing one — requireAuth's silent refresh must
                                               # stay ASYMMETRIC. It fires on a cookie or on no
                                               # credential at all (the ordinary browser path past 15
                                               # minutes, and the Flutter agent app's fallback) and
                                               # never on an expired bearer. Tidying those two
                                               # branches into symmetry signs out every browser.
npm run test:messaging-login                   # bot sign-in + reset (158, no DB) — the 8-char code,
                                               # the opaque link token, and the whole store driven
                                               # against a FAKE REDIS, so mutual-kill and expiry are
                                               # real assertions rather than source scans. Its two
                                               # highest-value cases: the Telegram contact guard with
                                               # a forwarded-contact fixture asserted REFUSED, and a
                                               # BARE-DIGITS wa_phone_id resolving an account stored
                                               # as +237… — the silent failure that reports "no
                                               # account" to everybody while every other test passes.
                                               # Plus LEAK assertions (no credential in a result
                                               # field, a key name or a log line) and SOURCE SCANS
                                               # (routes under /api/auth, identity from the context,
                                               # link from STOREFRONT_URL). Also covers
                                               # /reset-password: that it serves vendor, agency and
                                               # agent where /login refuses them, and that it mints
                                               # through the EXISTING PasswordResetService rather
                                               # than a second token store
npm run verify:messaging-login                 # the same feature against real infrastructure (37) —
                                               # NEEDS Redis + Mongo. Boots the app in-process and
                                               # redeems over real HTTP, so the cookies are proven
                                               # rather than asserted. This is what caught KEEPTTL
                                               # being unavailable on Redis 3.0, exactly as
                                               # verify:connections caught GETDEL. Its reset half
                                               # proves a bot-minted token really changes a VENDOR's
                                               # password, that the old one stops working, and that
                                               # a Telegram contact-share completes the RESET rather
                                               # than signing the person in
npm run test:bot-surface                       # the curated bot surface (257, no DB) — the door the
                                               # automation layer acts through. Its FIRST group is the
                                               # contract copy: the route table asserted row-for-row
                                               # against `api-doc/n8n/tools/catalog.json`, which the
                                               # automation layer is GENERATED from, on method, path,
                                               # `mutating` and `requires_customer_role`. There is no
                                               # shared package, so that assertion IS the contract —
                                               # the same position test:blog's fixture list holds for
                                               # wi-admin's block union. Plus both Redis stores driven
                                               # against a FAKE REDIS with real SET NX semantics (a
                                               # replay is byte-identical, a REUSED key is refused
                                               # rather than answered, a FAILURE releases the key), the
                                               # identity refusal table incl. which refusals keep
                                               # `details` past the Phase-16 boundary and which do not,
                                               # and SOURCE SCANS for the three structural invariants:
                                               # no session is ever minted, no controller reads
                                               # req.auth, and no handler takes an identity out of a
                                               # body or a path
npm run verify:bot-surface                     # the same surface against real infrastructure (121) —
                                               # NEEDS Mongo + Redis. Boots the app in-process and
                                               # calls over real HTTP, which is the only way to prove
                                               # five things: that BOTH credentials are wired in the
                                               # right order on the real mount (a source scan sees the
                                               # `router.use` lines, not the mount), that EXPRESS
                                               # dispatches the table (a `/orders/list` arriving at
                                               # orders_get_order is invisible to every DB-free
                                               # assertion, and this service has been bitten by route
                                               # order twice), that a BARE-DIGITS wa_phone_id really
                                               # resolves an account stored as +237…, that a DELETE
                                               # really carries its body, and that saving an address
                                               # from a candidate handle writes NO `location` key — so
                                               # a SECOND address can still be added
npm run test:errors                            # Phase 16: the taxonomy, the exposure policy, the
                                               # envelope, the body-parser branch and the rate-limit
                                               # policy (74, no DB). Includes a CENSUS of all ~1517
                                               # createAppError sites — it fails if a NEW code is
                                               # raised at two statuses that disagree on category.
                                               # 25 pre-existing conflicts are baselined in the file
                                               # with the reasoning, and the baseline cannot go stale.
                                               # § 8 is a SECOND ratchet: a code thrown with no
                                               # message of its own AND no registry entry renders
                                               # "An unexpected error occurred" on a 422 whose
                                               # details carry the real numbers. 52 codes were doing
                                               # that, incl. every COD one and SHIPMENT_NOT_FOUND;
                                               # 20 remain, baselined. ⚠ Its regex matches BOTH the
                                               # 3-arg `…, undefined` and the 2-arg form — matching
                                               # only the first reported clean while AGENT_NOT_FOUND
                                               # was generic at 38 sites
npm run test:env                               # the environment contract (36, no DB) — a source CENSUS
                                               # that re-derives every variable src/ reads, INCLUDING the
                                               # ~120 that reach process.env through a config helper and
                                               # are invisible to a `process.env.X` grep, then asserts
                                               # .env.example documents each one. Fails in BOTH directions:
                                               # an undocumented variable is a silently misconfigured
                                               # deploy, a documented-but-unread one is the trap that had
                                               # every storage credential under a name nothing read.
npm run test:system                            # worker schedules, maintenance exemptions, cache-flush
                                               # policy, metric cardinality, plus Phase 15's scrubber,
                                               # ring buffer, console bridge, exposed-config whitelist,
                                               # index-drift diff, prune policy and the safe-execution
                                               # source scan — plus the frozen /api/health contract,
                                               # the build-assets manifest, and the migration ledger's
                                               # four status states + closed registry (225, no DB needed)
npm run verify:shutdown                        # the graceful drain against a real boot (13) — NEEDS
                                               # Mongo. Boots a full instance on its OWN port (8922,
                                               # SHUTDOWN_VERIFY_PORT) so it runs while `npm run dev`
                                               # is up, holds a request open ACROSS the drain and
                                               # asserts it completed rather than being truncated —
                                               # the one thing test:system's source scan cannot see.
                                               # It calls drain() directly because Windows cannot
                                               # deliver a SIGTERM to a child process at all
npm run verify:logs                            # the logging sink against real Mongo (18) — proves the
                                               # collection is genuinely CAPPED, $collStats is permitted
                                               # here, and the warn+ level floor is enforced. NEEDS Mongo
npm run verify:connections                     # messaging connections against real infrastructure (23) —
                                               # NEEDS Redis + Mongo. Proves the two UNIQUE indexes
                                               # actually BUILD (autoIndex fails silently, and without
                                               # them "one account per messaging identity" is enforced by
                                               # nothing), that two concurrent redemptions of one code
                                               # yield exactly one winner, and that a second /connect
                                               # revokes the first code. This is what caught GETDEL being
                                               # unavailable on Redis 3.0. Writes then deletes its own
                                               # `verify-conn-*` fixtures, pass or fail
npm run verify:live-parity                     # agent↔agency smoke test — NEEDS Mongo
npm run verify:blog                            # public reader + index builds + route order — NEEDS Mongo
npm run verify:storefront                      # the storefront against real Mongo (36) — proves the
                                               # indexes actually BUILD (incl. the $text one, and that
                                               # there is exactly one), that every public aggregation
                                               # RUNS, that a pending_verification vendor is published
                                               # while a suspended one is not, and that the route
                                               # tables resolve. Since GAP-003 it also proves the SKU
                                               # lookup resolves a code typed in the WRONG CASE against
                                               # the real unique index — a claim no fake can make — and
                                               # that a draft product's SKU 404s exactly as its URL
                                               # does. Writes then deletes its own
                                               # `verify-storefront-*` fixtures, pass or fail. NEEDS Mongo
npm run verify:reviews                         # the review pipeline against real Mongo (28) — NEEDS
                                               # Mongo. Its first group is the point: it plants a
                                               # DUPLICATE and asserts the E11000, because
                                               # `review_one_live_per_author_per_subject` is the only
                                               # thing making "one review per author" true (the service
                                               # pre-check is a race) and autoIndex fails silently —
                                               # and that a DELETED review's author may write again.
                                               # Also proves an UNPUBLISHED review's star really leaves
                                               # the average, and that collectSignals reads the
                                               # aggregate back — the cross-module hop the whole
                                               # module exists for. Fresh ObjectIds, so it touches no
                                               # real agent; writes then deletes its fixtures
npx ts-node scripts/test/test-profile-mappers.ts
```

`verify:storefront` is the third of these, and the `$text` index is why it matters most: MongoDB
permits exactly one per collection, `autoIndex` builds it silently, and a failure leaves every
public search scanning `products`. It also pins the empirical trade — `"Kettl"` does **not** match
"Kettle" — so nobody re-discovers it in production.

`verify:blog` is the blog's counterpart to `verify:live-parity`, for the same three reasons — it is
the only place the unique multikey index on `slug_keys` is proven to build, the `$elemMatch`
translation queries are proven to run, and `/articles/index` is proven to be declared before
`/articles/:slug`. Unlike `verify:live-parity` it **writes**, then deletes its own `verify-blog-*`
documents, pass or fail.

Since Phase 5 Part A it also proves the index **binds** — that a duplicate `slug_keys` entry is
actually rejected, not merely indexed. That stopped being a formality when wi-admin became the
writer: the index is declared in this repository and enforced against writes from another, so "no
two articles answer one URL" is now a claim spanning two services, and an index that builds but
does not bind is indistinguishable from one that works until it matters.

`verify:live-parity` is the other script here that requires a database, and it exists because the
DB-free suites structurally cannot cover four things: that the schema **indexes actually build**
against real data (a failed 2dsphere fails *silently* at boot, and in production `autoIndex` is
off so it is not attempted at all), that the
directory **aggregation pipeline runs** (Mongo validates pipelines at execution time, not compile
time), that the contract lists page and return terminal rows, and that the **Express route table**
resolves literals before `:id` params. It is read-only. Run it after any change to the agent
directory query, the contract list methods, or either router's route order.

Pure derivations are deliberately extracted onto services (`deriveWorkingState`, `buildPolicy`,
`effectiveLimit`) so they can be tested without Mongo. Note that unit tests here cannot catch
circular imports or duplicate Mongoose model registration — boot the server to check those.

## Architecture Overview

**jovi-mall-backend** is an Express/TypeScript modular monolith following DDD-influenced layered architecture.

### Layers (top → bottom)
1. **API layer** (`src/api/`) — middleware, route mounting, global error handler
2. **Module layer** (`src/modules/`) — feature modules with controllers, services, repositories, models, validators, routes
3. **Core layer** (`src/core/`) — base repository, error system, storage abstraction, shared types
4. **Infra layer** (`src/infra/`) — Redis factory, DB connection helpers

### Module structure (consistent across all modules)
Each module under `src/modules/<name>/` follows this layout:
- `controllers/` — HTTP handlers using `asyncHandler` wrapper
- `routes/` — Express router definitions, attaches guards and controllers
- `domain/services/` — single-responsibility business logic classes
- `repositories/interfaces/` — repository contracts (`IProductRepository`, etc.)
- `repositories/mongo/` — Mongoose implementations extending `BaseRepository`
- `repositories/mappers/` — domain ↔ persistence object mapping
- `models/` — Mongoose schema definitions
- `validators/` — Zod schemas for request validation
- `dto/` — Data transfer objects

### Dependency injection
No IoC container. Repositories and services are instantiated manually at the top of each controller file, then closed over in static handler methods. Dependencies flow via constructor injection.

```typescript
// Pattern used in every controller file
const productRepository = new ProductRepositoryMongo();
const productDraftService = new ProductDraftService(productRepository, slugService);

export class VendorProductController {
  static createProduct = asyncHandler(async (req, res) => { ... });
}
```

### Error handling (Phase 16 — `../admin/docs/ADR-016-ERROR-SYSTEM.md`)
**Never** use `throw new Error()` or `res.status().json({ error: ... })`. ESLint enforces this — and the `res.json` selector now matches `error` **anywhere** in the object literal, not only as its first property, which is exactly how eight hand-rolled error responses had accumulated.
- Use `createAppError(code, statusCode, message?, details?)` from `src/core/errors.ts`
- Pass errors to `next(error)` — the global handler normalises AppError, ZodError, body-parser rejections, Mongoose and Multer errors into one shape
- Error codes are domain-prefixed literals in `src/core/error-codes.ts` (**623** of them, **~1517** call sites, zero ad-hoc strings). ⚠ Both numbers were **541 / 1362** here until 2026-09-06 and had been quoted onward into `geo-tracker`'s `apperror/codes.go` header and into a frontend doc that generated its client-side code registry from the stale figure — a count nobody re-measures is a claim that decays silently. **They then moved again the same day** (621 → 623, 1514 → 1517) from feature work in another module, which is why this line ends the way it does. Re-measure rather than trusting it: `grep -cE "^\s+[A-Z0-9_]+:\s*'" src/core/error-codes.ts`.

**Every error carries a `category`** — one of nine (`src/core/error-category.ts`), **derived** from `(code, statusCode)` in the `AppError` constructor rather than in the factory, because four subclasses and six `ticket.service.ts` sites call `super()` directly. Never annotate one by hand: the same code is raised at different statuses at different sites, so an annotation would be wrong at one of them. **`400` is a schema failure and `422` is a business rule** — that split already exists at 136 and 139 call sites and the derivation depends on it.

**Filtering happens at the BOUNDARY, keyed on category — never at the throw site.** For `internal` and `external_service` the handler substitutes the code's registry message and **drops `details` entirely**, in *every* environment. That is what closed the `{ cause: error.message }` leak in `payment-orchestrator.service.ts` without editing it, and it is why a service may still put diagnostic context in `details` on a 5xx — it is journaled, not sent.

**The client envelope gained one field, `category`, and nothing else.** `isOperational` is now derived (`statusCode < 500`); it was hardcoded `true`, so the masking its own docstring promised had never once happened.

**Errors are journaled under one `httpError` key** on the log line, read back through `GET /api/internal/admin/system/errors`. That endpoint returns the FULL record — the developer/admin/support ladder is applied in **wi-admin**, the only service that knows an administrator's tier. `X-Actor-Tier` reaches this service and must stay advisory: the token authenticating that call grants everything, so enforcing on the header would be theatre.

⚠ `core/logging/log-record.ts` assigns every persisted field **by name**. A new field must be added there, in the sink, AND in `log-query.service.ts`'s `toRecord` — miss one and the data is written and silently dropped on read. That is why the whole error record nests under a single key.

### Rate limiting (`src/api/rate-limit/`)
Three layers. **Layer A** (`globalRateLimiter`, mounted in `app.ts`) is IP-scoped and runs before auth, so it protects the login endpoint. **Layer B** (`identityRateLimiter`) is attached at the **tail of `requireAuth`** — one edit, and every authenticated route inherits the per-role ceiling; a router added next year gets it without its author knowing. **Layer C** is per-endpoint and deliberately unbuilt.

**Never classify a caller from an unverified JWT.** Selecting a *more generous* bucket from an attacker-chosen claim hands a forger the biggest one — that is the entire reason for the two-layer split rather than one clever limiter.

Ceilings are backstops, not budgets (agent/admin 1200, vendor/agency 900, customer 600, anonymous 600/IP; **credential endpoints 20/IP**, the one strict number and the one security control). Redis DB 11.

**`/api/auth` is TWO buckets now, split by purpose and chosen by `authBucketDispatcher`.** The 20 is aimed at password spraying, and it was being spent by traffic that presents no password — `/auth/me` on every dashboard poll, `/auth/auth-me` on every app launch, `/auth/browser/refresh` on every renewal (the Flutter agent app calls that one every time). Behind a NAT the failure mode was the bad one: a refused refresh signs a user out, and their retry at the login form is refused too, by their neighbours. Session maintenance moved to `auth_session` (300/IP, `RATE_LIMIT_AUTH_SESSION_PER_MIN`); everything else stays at 20. Three properties: the list in `rate-limit/auth-paths.ts` is an **allowlist**, so a route added later inherits the strict bucket; it is a **dispatcher**, not two mounts, so a request is counted once and its `RateLimit` headers describe the counter that actually bound it; and it classifies on **`req.baseUrl + req.path`**, because inside a `use`-mounted layer Express has already stripped the prefix and a bare `req.path` would match nothing — silently, in the safe direction. **The store fails OPEN** — `rate-limit-redis` rejects when Redis is down and express-rate-limit turns that into a 500 on *every* request, so `FailOpenStore` is not garnish: without it, wiring Redis in adds a single point of failure in front of every route. `/api/health*`, `/metrics` and `/api/webhooks/*` are exempt, with a written reason each.

`app.set('trust proxy')` and `express.json({ limit })` are load-bearing companions — the first because `req.ip` is the limiter's key, the second because `REQUEST_BODY_TOO_LARGE` is unreachable without a named ceiling.

### Auth & request context
`requireAuth` middleware (`src/api/middlewares/auth.middleware.ts`) populates `req.auth = { user, role, role_entity }`, plus — since team accounts — `req.auth.team` on every session, and a staff session (token claim `tm`) has the **business** as `role_entity` while `user` is the staff member. See [§ Team accounts](#team-accounts-srcmodulesteam--2026-12-01).

**There is a second door onto `req.auth`, and it builds one from nothing.** `requireAdminCaller` (`src/api/middlewares/admin-caller.middleware.ts`) guards `/api/internal/admin/*`, the surface the **wi-admin** backend calls. Administrators live in a separate database and hold no `users` row and no `admins` row here, so that middleware *synthesises* the whole `req.auth` shape from request headers with **no database query** — `X-Actor-Id` becomes both `user.id` and `role_entity._id`, and the role is the constant `'admin'`.

The consequence is deliberate and worth knowing before you touch an actor field: **a `*_by_user_id` written through that door holds an id that resolves to nothing in this database.** It is safe only because no `.populate()` anywhere dereferences an actor (`*_by*`) field — 13 populate sites, none of them. Adding one would silently return null. What makes it legible instead of mysterious is the pair of companion fields from `core/types/actor-source.types.ts`: `*_source: 'platform' | 'admin'` says which identity space the id belongs to, and `*_name` snapshots who it was, because a cross-database join cannot exist. Use `actorStampFields()` in the schema and `actorStamp()` on the write — writing the three together is what stops a source disagreeing with the id beside it. Applied so far to `agency_remittances.resolved_by` and `agent_deposits.recorded_by`.

`INTERNAL_ADMIN_SERVICE_TOKEN` authenticates that caller and is deliberately **not** `INTERNAL_SERVICE_TOKEN` (geo-tracker's) — different blast radii, so one secret would make either compromise the other's. Both fail closed when unset. Note the token is a *full-privilege* credential: authorization is resolved in wi-admin before the call and this service re-checks nothing, exactly as it trusts geo-tracker.

**⛔ THE CUTOVER HAPPENED. Admin routers are mounted ONCE, internal only** (Phase 5 Part E, 2026-08-20). Every public `/api/admin/*` mount is deleted — eleven of them — and with them jovi-mall's **second authorization model**: `requireRole(['admin'])` on a platform `users` row that holds no tier, no permission set and no audit identity, and so bypassed wi-admin's tier matrix, escalation rules, dual-control queue and audit trail entirely. **`/api/internal/admin/*` is now the only administrative door into this service**: 111 routes in fifteen groups, behind `requireAdminCaller`. Ownership per domain is recorded in `../admin/docs/ADR-004-DOMAIN-OWNERSHIP.md`; the cutover itself is `../admin/docs/ADR-017-PHASE-17-CLOSEOUT.md` D-2.

**The factory shape survives, and is still the shape to follow.** `buildAdminCodRouter(guards)` takes its guard chain as a parameter because a single Router instance cannot be mounted twice — its `router.use` guards would re-run. That is why the deletion was *subtractive*: the same factories that served both mounts now serve one, and only the `'public'` instantiation and its default export went. Each of the seven carries a header saying so, and saying **not to re-add one** — `requireRole(['admin'])` still exists (it guards vendor, agency, agent and customer routes), so writing a public admin mount would compile, work, and silently reopen the model this phase closed.

**Two traps that outlived the public mounts.** The agency router's routes are **path-relative** (`/:id/deactivate`, not `/delivery-agencies/:id/deactivate`) because the prefix used to absorb that segment — that is what let one factory serve `/api/admin/delivery-agencies` and `/api/internal/admin/agencies`, and it is still how the surviving mount is shaped. The billing router is the same story with a bigger gap: its public URLs had **no `/billing` segment at all** (`/api/admin/plans`), so the same operation appears under two different URLs depending on when an `admin_action_log` row was written. wi-admin reads `delivery_agents` and `agent_agency_contracts` directly and calls only the writes plus the three *verdict* reads (`tracking-policy`, `cod-allocation`, `eligibility`) — `../admin/docs/ADR-009-DELIVERY-NETWORK.md` D-1.

**`buildAdminUserRouter` and `buildAdminVendorRouter` were internal-only from the start, and that is now the ordinary case rather than the exception.** Neither domain ever had a public admin surface — the argument at the time was that a public mount would create surface whose only future is the cutover deletion list, which is exactly what happened to the eleven that had one. Users carries writes only (`PATCH /:userId` for the login identifiers, `POST /:userId/{suspend,restore}`); vendors carries seven (suspend/restore, KYC approve/reject, per-product suspend/restore, a narrow settings PATCH). Contract in `api-doc/admin/vendors.md`; design record `../admin/docs/ADR-008-VENDOR-MANAGEMENT.md`. The one public vendor-admin endpoint that did exist — `POST /api/admin/vendors/:vendorId/plan`, in the billing module — went with the rest and is now `POST /api/internal/admin/billing/vendors/:vendorId/plan`.

**The `admin` role VALUE survives here, and deleting it would break about twenty sites.** `requireAdminCaller` *synthesises* `req.auth.role = 'admin'` for every wi-admin call, and the upload policy, file ownership stamping, `FileAttachService`, `FileReferenceService`, `actorSourceOf`, the rate-limit caller class and `AuditLogger.log` all branch on it. `'admin'` also stays in `UserRole` on the Mongoose user model, because that enum describes what a legacy row *may hold*; `AUTHENTICATABLE_ROLES` is what may be signed in *as*, and the two are deliberately different. What was retired is a **platform user session's** ability to carry the role and reach a route with it — see the auth note below.

**`Vendor.status` is now enforced, and this is the second time that sentence has been written here.** It used to be read by exactly one query (`findAvailableForAgencies`, hiding `inactive` vendors from the agency directory) and written by nothing — `updateStatus` had zero callers, and the three guards in `auth/guards/index.ts` that would have read it (`requireActiveUser`, `requireRoleEntityActive`, `requireLegitBusiness`) **had zero call sites and were deleted with that file** (2026-08-19, plan step 4.A.3 — a guard nobody calls protects nothing, and one of the three would have denied every vendor if anyone had attached it). `requireAuth` and `login` now refuse a vendor whose role entity is `inactive` with `403 AUTH_VENDOR_SUSPENDED`.

The check is deliberately `=== 'inactive'`, **never `!== 'active'`**: `pending_verification` is the schema default at registration, so the negated form would lock out every vendor who never verified their email. Refusing only `inactive` is provably a no-op against existing data. Don't "tidy" it — `wi-admin`'s `test:vendors` asserts the narrow form is what is in the file, and `verify:vendors` plants a `pending_verification` vendor to prove it stays untouched.

Suspension is written **only** through `/api/internal/admin/vendors` as a compare-and-set, carries `suspended_at` / `suspended_reason` / `suspended_from_status` / a `suspended_by` actor stamp, and **cascades**: it takes every `active` product of that vendor off sale in the same transaction (`ProductPlatformSuspensionService`, reason `vendor_suspended`), and the restore re-runs the activation gate on each rather than republishing blindly. `Vendor.status` and `User.status` remain separate axes and do **not** cascade into one another in either direction — one account can hold `vendor` and `customer`, and closing the shop must not sign the person out of their own shopping.

**`markEmailVerified` is now conditional, and that matters.** It used to `$set: { status: 'active' }` unconditionally — harmless while nothing wrote any other value, but the moment an administrator can suspend a vendor it means a suspended vendor lifts their own suspension by re-clicking an old verification link. It is a `$cond` pipeline update that only ever promotes out of `pending_verification`. `delivery-agency.repository.ts:135` has the same shape and therefore the same latent bug; flagged, not fixed.

**The deprecated top-level `Vendor.legit_verified` is gone**, and it was worse than dead: its schema path was commented out, so Mongoose strict mode silently stripped it from `setLegitVerified`'s `$set` — half that method never did anything — while `requireLegitBusiness` read it and would therefore have denied *every* vendor the day anybody attached it. The single source of truth is `kyc_details`, which now carries a three-valued `status` (`pending|verified|rejected`) beside the boolean, plus `verified_at`, `rejection_reason` and a reviewer stamp. `legit_verified` stays as the boolean projection because `agency-vendor-browse.dto.ts` renders `kycVerified` from it; the two are written in one `$set` and never apart.
Vendor-scoped queries extract `req.auth!.role_entity._id.toString()` as `vendorId` and pass it to repositories, which enforce scoping at the query level.

**Token resolution: the BEARER first, then the `access_token` cookie — and `extractToken` reports which.** The order was reversed when the mobile namespace landed. No browser sets `Authorization` (none of the four dashboards does; the only place one is built points at geo-tracker), so preferring it is provably a no-op for cookie clients, and it closes a bug that is near-undiagnosable from the client side: a WebView routed through a native HTTP layer inherits the OS cookie jar, and a stale cookie beating a freshly-refreshed bearer produces 401s that look impossible.

**The silent refresh is asymmetric, and the asymmetry is load-bearing.** `requireAuth` still refreshes from the refresh cookie when the caller presented **no credential at all** — that branch is the ordinary browser path once the 15-minute access cookie expires and is deleted, *and* the Flutter agent app's second refresh path, which sends `GET /auth/auth-me/agent` with a hand-built `Cookie: refresh_token=…` and no `Authorization`. It now refuses to refresh a caller who presented an **expired bearer**, answering `401 AUTH_TOKEN_EXPIRED`: refreshing from an ambient cookie there would authenticate the request as whoever that cookie belongs to while the client went on sending its own token. Tidying the two branches into symmetry signs out every browser session older than fifteen minutes; `test:mobile-auth` scans for it.

**Bearer clients now have a way to obtain and renew a token: `/api/auth/mobile/*`.** A third namespace beside `/auth/browser/*`, same session model and same `AuthService` — only delivery differs. `login` · `register` · `refresh` · `auth-me/:role` · `add-role` return the pair as `data.tokens` (with `accessExpiresIn` / `refreshExpiresIn` in seconds) and **set no cookie**; `mobile-auth.controller.ts` contains no `setAuthCookies` and no `res.cookie`, asserted by a source scan. **The namespace is the switch — there is deliberately no `X-Client-Type` header.** A route separation makes "browser behaviour is unchanged" true by construction rather than by a check, costs no preflight on a non-safelisted header, and — the part that reaches across the boundary — avoids editing geo-tracker's closed CORS header list, so this stayed a one-sided change.

`AuthService.rotateRefreshToken` now returns a **pair**; the cookie callers (`requireAuth`'s silent refresh, `POST /auth/browser/refresh`) simply do not read the refresh half, so cookie behaviour is byte-identical. Deliberately not an options flag — the flag restores the two code paths this collapses, for one discarded `jwt.sign`. The 30-day window still **slides** — every re-issue mints both halves at full lifetime — but the *sign-in* is now capped at 90 days, so a stolen refresh token an attacker keeps refreshing no longer lasts forever. See "The absolute session cap" below.

**The absolute session cap (`core/auth/session-cap.ts`, ADR-A03).** One claim, no store: **`auth_time`** records when the account holder last *proved* a credential, and it is **copied byte-identical** through every re-issue. Past `AUTH_ABSOLUTE_SESSION_CAP` (90 days) both credential paths answer `401 AUTH_SESSION_CAP_REACHED`. Four things are load-bearing:

- **Fresh at exactly four sites, and they are the credential proofs:** `login` (bcrypt compared), `register` (the password is set), the messaging-login session (a single-use bot credential was spent), and the password-change re-issue in `user.controller.ts` — that last one deliberately, because a password change is the platform's only existing revocation and re-stamping keeps it a *complete* remedy.
- ⚠ **Copied at three, and `auth-me` is the one that matters.** `rotateRefreshToken` obviously; but `authMe` and `addRole` **also mint a full fresh pair from a valid access token**, and every client calls `auth-me` on launch. Stamping fresh at either — which is what plan step 4.A.5.2 asked for — would reset the clock every few days for the life of the account and make the cap unreachable while looking implemented. `req.auth.auth_time` carries the verified value to them; both take it as a **required** parameter so it cannot be omitted.
- **Enforced on both paths, exactly like the password epoch.** `rotateRefreshToken` is the eviction (the refresh credential lives 30 days); `requireAuth` closes the 15-minute access tail **and** the two re-issue routes behind it — a client polling `auth-me` inside the access lifetime never reaches the rotation at all.
- **A token with no `auth_time` is dated from its own `iat`** (D-9). No grandfathering, no mass sign-out: every live refresh token was minted within 30 days, so a legacy session is capped from at most 30 days ago and heals on its first re-issue. Nobody was signed out on deploy day. A payload carrying **neither** claim fails closed.

⚠ **Passing `issueTokenPair(user, role)` at a copy site is the bug this whole design exists to prevent, and it would look exactly like working code.** No behavioural test can catch a re-stamp in under 90 days, so `test:mobile-auth` asserts all seven sites by **source scan**. Client contract — including "route to login, **never retry**" — is `api-doc/auth/README.md`.

Cookie `maxAge` and JWT `expiresIn` now come from **one** pair of constants (`ACCESS_TOKEN_TTL_S` / `REFRESH_TOKEN_TTL_S` in `core/auth/token.issuer.ts`, which `cookie.config.ts` imports). They used to be two independent `parseInt`s of the same variables, agreeing only because the defaults matched — harmless while nothing published a lifetime, and a client refreshing at the wrong moment once `tokenEnvelope` started to.

**`AUTHENTICATABLE_ROLES` is now enforced on ALL FIVE token-minting paths, and the fifth is the cutover's security half.** `['customer','vendor','agency','agent']` (`auth/auth.schemas.ts`) is one list behind four Zod schemas plus a runtime guard, `isAuthenticatableRole`, for the paths where a role arrives from a stored `users.roles` array rather than a parsed body. `register` and `addRole` refuse `'admin'` at parse; `login` and `authMe` refuse it at parse *and* through `roles.filter(isAuthenticatableRole)`. **`rotateRefreshToken` was the fifth and it was open**: it copies the role straight out of the presented token and never re-reads `user.roles`, so a refresh token minted before the cutover kept producing `role: 'admin'` access tokens for the remainder of its 30-day life — and such a token satisfied every `requireRole(['admin'])` site this service used to serve. It now throws `AUTH_ROLE_NOT_FOUND` (403, the same code `login` and `authMe` answer for the same condition — deliberately *not* `AUTH_SESSION_EXPIRED`, which a client would retry forever). **No behavioural test can see this**, because there is no supported way to mint an `admin` refresh token any more, so `test:mobile-auth` pins it by SOURCE SCAN — three assertions: the guard exists, it reads `payload.role`, and it runs *before* `issueTokenPair`. The rows it protects against were removed in the same change by `migrate:retire-admin-role`, which pulls `'admin'` off every `users` row and suspends any row that carried nothing else: the guard stops new admin tokens being minted, the migration removes what a future regression would mint them from.

**`User.status` is now enforced, and on three paths rather than one.** It used to be written by nothing and read by nothing — `requireActiveUser` had zero call sites, `login` never looked at it, `rotateRefreshToken` never looked at it, and `UserRepository.updateStatus` had no callers. A suspended account was a label. `login`, `rotateRefreshToken` **and `requireAuth`** now refuse a non-`active` account with `403 AUTH_ACCOUNT_SUSPENDED`. The third is the load-bearing one: access tokens are stateless and 15 minutes long while the refresh cookie is 30 days, so a check at login alone would let a suspended person keep working and then silently refresh back in. `requireAuth` already loads the user row, so it costs a comparison and no query. **Consequence:** any `users` row already sitting at `suspended` loses access the moment this deploys, and there is no way for the person to get back in without an administrator — which is the correct meaning of the column, but check the count before rolling out.

Suspension is written **only** through `/api/internal/admin/users` (wi-admin's `users.suspend`), as a compare-and-set on the current status, and it carries `suspended_at` / `suspended_reason` / a `suspended_by` actor stamp. It deliberately does **not** cascade into the role entities: `Vendor.status`, `DeliveryAgent.status` and the rest are a separate axis with their own meanings, and collapsing the two makes reinstatement guess which was true before. The account lock is complete on its own — a suspended user cannot authenticate at all, whatever their role entities say. Design record: `../admin/docs/ADR-007-USER-MANAGEMENT.md`.

**A password change is now a revocation, and `iat` is what carries it.** Tokens here are stateless JWTs with no server-side store, so `changePassword` had nothing to delete and did nothing — a `console.log` where the session invalidation should be. Changing a password, the standard remedy after a compromise, evicted nobody: the attacker's refresh cookie stayed valid for its remaining 30 days and went on minting access tokens while the victim believed they had locked the door.

The revocation list is one field. `UserRepository.updatePassword` stamps `User.password_changed_at` **in the same `$set` as the hash** — never apart, since a hash landing without its stamp is the whole defect — and `core/auth/password-epoch.ts` refuses any token whose `iat` predates it. Four things about it are load-bearing:

- **Both credential paths check, not just one.** `rotateRefreshToken` is the eviction (the cookie lives 30 days); `requireAuth` is what closes the 15-minute tail, and it costs a comparison because the user row is already loaded. Gate only the refresh and whoever the change was aimed at keeps working for a quarter of an hour.
- **The comparison is in whole SECONDS, with `<`.** `iat` is `floor(now/1000)` while the stamp is a millisecond instant, and the change and the caller's replacement pair happen in the same request — a millisecond comparison rejects the brand-new token about half the time. Don't "tighten" it.
- **The caller is re-issued a pair** (`UserController.updatePassword` → `setAuthCookies`), so the person who changed their own password stays signed in and nobody else does. Cookies only, as everywhere else here.
- **`null` means "never changed"** and accepts everything, which is why no backfill was needed.

`401 AUTH_PASSWORD_CHANGED` on both paths — 401 rather than the suspensions' 403 because re-authenticating *is* the remedy, and a browser's silent refresh meets the same verdict on the refresh path and stops rather than loops. Covered DB-free by `npm run test:password-epoch` (25), which includes a source scan of both call sites: a predicate nobody calls protects nothing, and that is the state this feature was in.

**`JWT_SECRET` fails closed here too, and this note used to say otherwise.** `getJwtSecret()` (`config/secrets.config.ts`) throws `CONFIG_MISSING_JWT_SECRET` when unset and additionally refuses a value under 16 characters or a known placeholder in production, with `assertSigningSecrets()` running at boot — so a deploy without it does not start. The old `|| 'secret'` fallback is gone; the claim survived here long enough to be quoted back at us in a frontend spec, which is the argument for [verify-docs-against-code]. ⚠ This sentence used to end "…**exactly as geo-tracker's does not**", and that half was false for months: geo-tracker read `getEnv("JWT_SECRET", "secret")` and booted happily without the variable. It was made true on 2026-08-19 (Phase 3 step 3.E.2) rather than merely deleted — but note what the correction was: an unverified claim about a repository this file's author was not editing. Assert nothing here about the other service without opening its source.

**`POST /auth/login` checks the password.** For a period `bcrypt.compare`'s verdict was computed and discarded — any password authenticated any account, for every role. Restored, with **no environment escape hatch**: a bypass whose failure direction is "open on a typo" is what `config/env.ts`'s own header argues against, and a seed that relied on the hole needs a real password rather than a flag. `test:mobile-auth` asserts both the check and the absence of any variable that could disable it.

**Every emailed token link now points at a PAGE, and registration verification was the last one that did not.** Its link was `${API_PUBLIC_URL}/api/auth/verify-email?token=…`, so no frontend was ever involved: a person who clicked it got a raw JSON envelope, and — the part that actually breaks the flow — it was a **`GET` that mutates**, spent by whatever prefetched the mail (link scanners, corporate relays, the mail client's own preview) before they tapped it. That is the exact failure `PasswordResetService.buildResetLink` and `buildEmailChangeLink` each argue against at length; this one simply never got the same treatment. It is now `{STOREFRONT_URL}/verify-email?token=…&app={role}`, and the page POSTs to a **new `POST /api/auth/verify-email`**. ⚠ **The `GET` stays** — `EMAIL_VERIFY_EXPIRE` is 24 hours, so links minted the minute before a deploy must keep working for a day after it; deleting it is the tempting tidy-up and it silently breaks a day of registrations.

**One page serves all four apps, and `app=` is the only thing that makes that possible.** Both confirm endpoints are genuinely **role-free** — neither reads `req.auth`, each resolves the account from the token, and the email-change one syncs the confirmed address onto *every* role profile the account holds — so a per-dashboard copy of the page would have nothing to do differently, and each copy would be one more place to get the POST-not-GET rule wrong. The one thing a role-free confirm cannot answer is **where to send the person afterwards**, so the requesting role travels in the link, stamped by the half of the flow that has a session (`actor.role` on the email change, the `role` parameter on verification). ⚠ **It is a role KEY, never a URL**: the page maps it through a compile-time table and ignores anything else. Do not "improve" it into a `?return=` parameter — these pages are reachable with no session, so a caller-supplied destination is an open redirect on the origin the sign-in pages live on. It is **optional** on the email-change link, because links already sitting in inboxes carry none. Covered DB-free by `npm run test:email-verification` (30).

### Configuration (`src/config/env.ts` + the module configs)

Values live in ~15 module-level `*.config.ts` objects; **`config/env.ts` validates the
environment those defaults are applied to** and is asserted at boot beside
`assertSigningSecrets()`. That split is deliberate and is where this service diverges from
wi-admin, whose `config/env.ts` *supplies* every value — moving all 254 variables into one
schema would rewrite every module config plus ~40 inline sites to land where the defaults
already are.

What the validator buys is the property the module configs structurally cannot have. They all
share the `intEnv(name, fallback)` shape, which **silently substitutes the fallback for a value
it cannot parse** — so `COD_DEPOSIT_DEADLINE_DAYS=two` booted clean and ran on 2. A per-variable
default cannot detect that; only a pass over the whole environment can. It reports **every**
problem at once, and the error/warning split tracks blast radius, not tidiness: an `error`
refuses the boot, a `warning` is for what this process genuinely cannot decide (is there a proxy
in front of it?). A validator that fails a start over dead leftover config is one somebody
switches off, after which it protects nothing.

⚠ `agent.config.ts` throws at import if the trust weights don't sum to 100, and it is imported
transitively by `app.ts` — so that check fires *before* `startServer()` reaches the validator.

**`.env.example` documents all 254 variables**, grouped by subsystem, with provenance and effect
for each. `npm run test:env` is what stops it drifting: an audit found 84 of 149 undocumented,
and the real number was worse because that audit's own grep could not see the ~120 variables
read through a config helper. The template's storage block additionally named variables
**nothing read** (`CLOUDINARY_*` vs the actual `STORAGE_CLOUDINARY_*`), so an operator
configured object storage and every upload went to a container disk wiped on restart —
`RENAMED_VARS` in the validator now names each one.

### The migration ledger (`src/core/database/schema-migration.model.ts` + `scripts/migrate.ts`)

Sixteen idempotent migration programs exist with good headers, npm bindings and — until plan step
2.C — **no record of what had been applied where**. `schema_migrations` is that record, with geo-tracker's semantics
(`internal/platform/postgres/migrate.go`): **forward-only, no down migrations, one version table**.

- **`checksum` is what makes it useful**, and it is the one field the Go version does not need —
  its migrations are embedded SQL that never changes after it ships, while these are
  TypeScript programs somebody may still edit. Without it the ledger answers "this migration ran";
  with it, "*this version of* this migration ran", and an edit since the last run reports as
  **`applied-but-changed`** instead of hiding inside `applied`. It is normalised for line endings
  — developed on Windows, deployed on Linux, and a CRLF checkout would otherwise report all of them
  as changed on their first run in a container.
- **The collection is APPEND-ONLY and has no unique key.** A failed attempt is worth more than a
  successful one during an incident, so a run never overwrites its predecessor; status is "the
  newest row for this name in this environment". A uniqueness claim would force either an upsert
  (destroying the history) or a failure on the second run of an idempotent script, which is the
  normal case.
- **The runner SHELLS OUT to the existing npm bindings.** Each of them has its own
  `dotenv.config()`, its own `mongoose.connect` and its own `process.exit`; importing them into one
  process is a rewrite of every one, and they are the part that already works. The migration
  under test is byte-identical to the one that runs, and this file cannot break a migration.
- **Order is DECLARED, in `MIGRATIONS`.** One rule survives: every index build runs last (three
  claim uniqueness, and a unique build fails outright against data a later migration has not yet
  cleaned up). A failure **stops** the run. ⚠ There used to be a second — `migrate:agent-memberships`
  first — and it went with that migration when it was **deleted** (2026-08-23, Phase 6 Step 17). No
  surviving data migration reads another's output, so nothing replaced it.
- **The registry is CLOSED.** `assertRegistryCovers()` diffs `MIGRATIONS` against every
  `migrate:*`/`backfill:*` binding in `package.json` and refuses to run on any difference — a
  migration added without a row would otherwise be one the ledger silently does not track, which
  is the exact failure this exists to end. `test:system` asserts it too.
- ⚠ **Exactly one of them destroys** (`migrate:drop-agent-invites`, 2026-08-19). It reads and
  prints what it is about to drop first, and forward-only is unrecoverable rather than merely
  inconvenient for it — see `../docs/RUNBOOK.md` § 2.
- **`--dry-run` ledgers nothing.** A rehearsal is not an application.
- ⚠ **`scripts/migrate.ts` guards its own `main()` behind `require.main === module`**, because
  `test:system` imports it for the registry. Without that, a DB-free unit test would apply every
  migration. `admin/scripts/ensure-indexes.ts` carries the same guard for the same reason.

**wi-admin has a ledger, not a runner** (`admin_schema_migrations`): it has one migration-shaped
script, `ensure:indexes`, which records its own row and is read back by `npm run migrate:status`.
The moment it has two, ORDER becomes a fact somebody must declare and the honest move is to port
`scripts/migrate.ts` rather than grow that file.

### Startup composition and shutdown (`src/lifecycle.ts`)

⚠ **Boot lives in `src/lifecycle.ts`, not `server.ts`.** `server.ts` is now a three-line
entrypoint whose only jobs are to evaluate `dotenv/config` above the module graph and to register
the signal handlers before the boot begins.

Background workers/consumers register at boot, all after the Mongo connection, in `startBackgroundWork()`. **Do not read the list below as the roster** — `startBackgroundWork()` is, and `WORKER_INVENTORY` is what every surface reports from; this is orientation. Analytics aggregation scheduler · billing (plan-expiry + its notification consumer, agent plan→capacity consumer, agency shipment-cap monitor) · the four notification consumer stacks (vendor / agency / **agent** / customer) · file-cleanup · earnings-release · unpaid-order-cancel · bookings (unpaid-booking-cancel, booking-reminder, inbound-calendar-sync) · COD deposit-deadline · payment reconciliation · the tracking **dispatch worker** and the tracking-allow **reconcile** backstop · the shipment-assignment auto-assign subscriber + offer-expiry sweep · agent capacity-reconcile · agent **trust recompute** (⚠ shadow — see § Agent trust score) · agency inventory-reconcile · agency storage-invoice.

There is no tracking event subscriber any more — plan step 3.A.1 moved the outbox write into the producing transaction and deleted it. A feature that needs periodic sweeps registers in `startBackgroundWork()`; sub-minute cadences use `setInterval`, daily ones use `node-cron`.

Two things run **before the listener opens**: `initializeMetrics()` (the private Prometheus registry, plus the Redis error sink) and `primeMaintenanceState()`. The second is load-bearing — an instance starting during a maintenance window must come up already closed, or a rolling deploy serves one full cache window of writes against a platform that is supposed to be shut.

**`autoIndex` is OFF in production** (`mongoose.connect(MONGO_URI, { autoIndex: NODE_ENV !== 'production' })`), matching wi-admin, which has had that line since Phase 4 with a comment naming this service as the counter-example. An index build triggered by a boot is an unannounced load spike timed to a deploy, and a failed one fails *silently* — the promise rejects into a listener nobody attached and the process comes up healthy. Index creation is an explicit, ledgered migration step now: `npm run migrate:up`.

Turning it off trades a silent-SLOW failure for a silent-MISSING one, so it is paired with **`reportIndexDrift()`**, which runs `inspectDatabase(null)` once **after the listener opens** and logs anything declared-but-absent at `warn`. Three properties: it is **not awaited** (the sweep walks the whole collection registry under a wall-clock budget and none of it is a precondition for serving a request), it **never builds** anything (that is what `autoIndex` was turned off to stop), and it **never fails readiness** — a fresh database has every index legitimately missing until the first migration runs, so gating readiness on drift deadlocks a cold start at the worst possible moment. Development keeps `autoIndex` on: a developer who has just written a schema should not have to run a migration to use it.

**Register the singleton, never `new` a worker inline.** The boot used to do `new InboundCalendarSyncWorker().start()`, which left the running worker unreachable by anything else: the operations surface could not report on it even in principle, and `stop()` could never reach the instance that was actually scheduled. Every worker now exports a singleton and `startBackgroundWork()` starts that.

**`drain()` is the ordered shutdown, and it is EXPORTED for a reason.** Windows cannot deliver a
real `SIGTERM` to a child process — Node maps `child.kill('SIGTERM')` onto `TerminateProcess`, an
uncatchable hard kill — so a shutdown reachable only through a signal handler would be untestable
on the development machine and first exercised in production. `npm run verify:shutdown` calls it
directly (13 assertions, NEEDS Mongo), including the one no source scan can make: that a request
in flight when the drain starts **completes** rather than being truncated.

The order is load-bearing, and `test:system` asserts it from source:

1. **`stopAllWorkers()` first, before Mongo closes.** A tick in flight when the connection goes
   away throws inside a timer callback — the one place with no handler above it — so an unhandled
   rejection there takes the process down MID-DRAIN.
2. **`server.close()` + `closeIdleConnections()`.** Without the second, `close()` waits on every
   idle keep-alive socket and the drain reliably hits its deadline.
3. **Wait for in-flight sweeps** (`awaitWorkerLocksReleased`) — a bounded WAIT, deliberately not a
   lock release. `withWorkerLock` holds its token in a closure, and a release-by-key would let a
   caller that is not the holder free a lock whose sweep is still writing. The Redis `PX` is the
   backstop, and the drain logs which keys it left held.
4. **Flush the log sink**, which writes to Mongo, so it must precede the disconnect.
5. **Mongo, then Redis.**

`stopAllWorkers()` **iterates `WORKER_INVENTORY`** rather than naming eighteen singletons —
`ObservableWorker` declares `stop()`, so a worker that loses one is a compile error, and
`test:system` couples the inventory's size to the count of `*.worker.ts` files so an
uninventoried worker fails rather than silently outliving the process. That is the same defect
`AssignmentSweepWorker` already had once.

⚠ **`lifecycle.ts` is the ONLY place in `src/` that may handle a signal**, and `test:system`
scans for it. Two partial handlers used to exist — the log sink's `SIGTERM` flush and the calendar
worker's self-stop — and once a real drain exists those are not a partial version of it but a
**race** against it: both fire concurrently, and the first lands a Mongo write on the connection
the drain is closing. `beforeExit` is exempt (it cannot fire on a signal or on `process.exit()`).

`SHUTDOWN_TIMEOUT_MS` (default 10 000) is the hard deadline, and it must be raised together with
Docker's `stop_grace_period` or the orchestrator's SIGKILL lands first.

### System operations (`src/modules/system/`)
The operator surface, split across two mounts by what it does rather than by convention:

- **`/api/internal/admin/system/*` — every route a GET, nothing audited.** `dependencies` (Mongo readyState + `serverStatus`, Redis per logical DB), `integrations`, `queues`, `cache`, `workers`, `metrics` (JSON), `maintenance`.
- **`/api/internal/admin/dev-tools/*` — everything that changes something**, including the two Phase-14 additions: `PUT /maintenance` and `POST /cache/flush`.

Four rules run through it, and each exists because the obvious implementation is wrong:

- **A probe observes; it does not provision.** Redis connects lazily here and never at boot, so every read goes through `peekRedisClient` (already-open client or null) — a DB this process has not needed reports `idle`, not `down`. `/api/health/ready` therefore treats Redis as **non-required**: requiring it would create a connection on DB 0 (which nothing uses) on every probe interval, and would fail the whole instance for a partial capability loss. The cache *flush* is the one deliberate exception and uses `getRedisClient`; the asymmetry is documented on both accessors.
- **`configured` and `reachable` are different columns**, and most integrations may not be probed at all — a Stripe health check is an authenticated call on a live merchant account, a WhatsApp one is a message to a real person. `domain/integration-catalog.ts` holds the per-provider policy; unprobeable providers report what **real traffic** last learned, via `recordIntegrationCall()`.
- **Metric labels are bounded by a closed allowlist, not by normalisation.** prom-client enforces no cardinality cap, so `domain/route-group.ts`'s allowlist *is* the cap; `event_type` is bounded by *subscription* instead. Never label by user, role, vendor or order id.
- **Maintenance state lives in Mongo and every unknown fails OPEN.** Redis would converge faster but a restart would silently drop the window. An unrecognised mode or a corrupt document reads as `off`, because the failure mode of failing closed is a platform that is down and whose own operator door may be part of what is down.

**`GET /api/health` is FROZEN** — exact path, exact body, unconditional 200. geo-tracker's `NodeAPIChecker` is a **readiness** checker pointed at it and treats any status ≥ 300 as an error, so putting readiness semantics on that path means a jovi-mall Redis wobble pulls geo-tracker out of rotation and kills every live tracking session. `/api/health/{live,ready}` sit beside it. Contracts: `api-doc/health.md`, `api-doc/admin/system.md`, `api-doc/admin/dev-tools.md`; design record `../admin/docs/ADR-014-SYSTEM-OPERATIONS.md`. Covered DB-free by `npm run test:system` (70 assertions).

**Phase 15 added the developer-tools half** — four more GETs on `/system` (`config`, `logs`,
`cache/keys`, `database`) and one more verb on `/dev-tools` (`outbox/prune`, the only new
dangerous one). Design record: `../admin/docs/ADR-015-DEVELOPER-TOOLS.md`. Four rules of its own:

- **`GET /system/config` is a whitelist, never a dump** (`domain/exposed-config.ts`).
  `assertExposedConfigSafe()` runs at boot beside `assertSigningSecrets()` and kills the process
  if the list names anything credential-shaped. No `*_URL`/`*_URI` is exposed at all — the
  derived `wiring` block answers "is it pointed anywhere" without being able to carry a password.
  `SMTP_USER` is absent by a *human* decision the regex cannot make, which is the point.
- **Values never leave the cache.** `/system/cache/keys` returns names, types and TTLs; there is
  deliberately no single-key value read, because that is a disclosure oracle for download tokens,
  verification codes and WhatsApp idempotency keys. Every Redis command goes through the closed
  allowlist in `domain/redis-command-policy.ts` — *the allowlist is the cap*, the same argument
  `route-group.ts` makes about metric labels.
- **`/system/database` reports index drift and never repairs it.** `missing` is the actionable
  bucket, and it stayed actionable when `autoIndex` went off in production (plan step 2.C.4): a
  failed build used to fail *silently* at boot, and now an unbuilt index is silently *absent*
  instead — same blind spot, different cause, which is why `lifecycle.ts` also logs the drift at
  boot. Building or dropping an index is a migration, not a button.

  ⚠ A `$text` index is DECLARED as `{title:'text',…}` and REPORTED as the sentinel
  `{_fts:'text',_ftsx:1}` with the real fields in an alphabetised `weights` document, so comparing
  the two verbatim produced a permanent false `missing` **and** a false `extra` on `products` —
  the one collection here carrying one. `index-diff.ts` canonicalises both sides now. Sorting the
  key is correct **there and nowhere else**: a text index has no prefix semantics, while for a
  compound index key order *is* the identity.
- **`outbox/prune` accepts `status: 'sent'` and nothing else.** Pruning `failed` destroys what
  `outbox/replay` acts on; pruning `pending` destroys undelivered events. `confirm` repeats the
  *age*, because the age is what decides the blast radius.

### Logging (`src/core/logging/`) — Phase 15

This service had **no logging library** until Phase 15: 1268 `console.*` calls, stdout only, no
levels, no redaction, nothing queryable. It now has **pino**, with two sinks — a bounded in-memory
ring buffer and a **capped** `system_logs` collection persisting warn+ — behind
`GET /api/internal/admin/system/logs`.

- **`initLogging()` runs first in `startServer()`**, before the secret assertions, so a refused
  boot is itself captured. `enableLogPersistence()` runs after `mongoose.connect`. Lines between
  the two land in the ring only, and the endpoint reports the sink state so that boundary is
  visible rather than mysterious.
- **`console.*` is bridged** through the logger — that is what gives the 311 existing
  `console.error('…', err)` sites structured, searchable stacks without editing one. Only the
  five level-shaped methods are swapped; `console.table`/`dir`/`trace` stay native.
  `LOG_CONSOLE_BRIDGE=false` is the kill switch. **A test harness must print through
  `originalConsole`**, or the bridge swallows its own results.
- **Redaction is two layers and only one is a boundary.** `REDACTED_PATHS` is derived from
  `core/audit/redact.ts` (so it cannot drift), filtering out that set's two bracketed *path
  fragments* — they are not valid pino paths and pino throws at construction. `scrub.ts` is a
  heuristic net over rendered strings and says so in its own header; it deliberately does not
  match bare long hex, because ObjectIds and upload fingerprints are logged legitimately.
- **The collection is capped, not TTL'd**, and has **no Mongoose model** — `autoIndex` would
  create it uncapped first, and a capped collection cannot be converted afterwards.
  `LOG_MONGO_CAP_BYTES` is a one-way door.
- **`requestId` reaches every line via an `AsyncLocalStorage` mixin**, not a child logger — a
  child would have to be threaded through ~500 signatures and could never reach a bridged
  `console.*` call. `requireAdminCaller` stamps the administrator too, so wi-admin's audit
  `correlation_id` and a jovi-mall log line share one value.

**Workers report three booleans, never one.** `scheduled` / `executing` / `manualClaim`, because three different things in this codebase were all called `running` and `GET /dev-tools/workers` reported the least useful of them — a scheduled sweep churning for ten minutes showed `running: false`. Schedules are **derived** from the value each worker schedules with (`core/jobs/worker-schedule.ts`); the old hand-typed strings were wrong for **eight of ten** workers. Two workers were missing entirely: `AssignmentSweepWorker` is now registered (it is the only thing advancing auto-assignment sessions, so a stalled sweep was invisible from every angle), and `InboundCalendarSyncWorker` appears in `WORKER_INVENTORY` but stays out of the triggerable `WORKER_REGISTRY` — "run it once" has no single meaning for it.

**Overlap is now PREVENTED, by one mechanism, for every one of them** — **18** today: 17 `*.worker.ts` files plus the aggregation scheduler (`core/jobs/worker-lock.ts` — audit finding F-19; design record `../admin/docs/ADR-014-SYSTEM-OPERATIONS.md` D-8-A). The old note here said "the seven cron workers"; it was **nine** — `analytics-aggregation` and both `inbound-calendar-sync` loops had the same unguarded shape and were simply not cron. ⚠ **Do not trust the number in this sentence over the one in the code**: it read "fourteen", then "fifteen", while three more workers landed under it (the trust recompute at Phase 6 Step 3, then the inventory reconcile and the storage invoice at Step 14). That is the same miscount, and it is why the source scan in `test:system`, not a hand-kept list, is what enforces the rule: every `*.worker.ts` plus the scheduler must call `withWorkerLock(`, and `WORKER_SOURCES.length === WORKER_INVENTORY.length` couples the count to the filesystem.

Five properties are load-bearing:

- **Two layers, and only one can fail.** An in-process `Set` is unconditional and closes the single-instance case; a Redis key on `WORKER_LOCK_DB` (`SET NX PX`, renewed while the sweep runs, released by a token compare-and-delete) closes the multi-instance one.
- **The Redis layer FAILS OPEN.** Failing closed would silently stop every sweep during a Redis outage, including the two that move money (`EarningsReleaseWorker`, `CodDepositDeadlineWorker`) — same argument as `FailOpenStore` in the rate limiter. `WORKER_LOCK_REDIS=false` disables that layer alone.
- **Every Redis call is bounded at 2s, and that is what makes "fails open" true.** A dead host does *not* reject promptly — node-redis retries the initial connect, so `getRedisClient` hangs for minutes and the `catch` never runs. Unbounded, the fix parks every sweep on connect: strictly worse than the overlap. A timeout means *don't know* → run; never *held* → skip.
- **The guard sits INSIDE the sweep, unlike the maintenance guard at the tick site.** Maintenance is a policy an operator may override (ADR-014 D-4); overlap is a correctness constraint, and an operator's intent does not make two concurrent writes to one earnings row safe. So a manual trigger beats a maintenance window and returns `200 { ran: false }` against a running sweep.
- **A refused pass is visible.** It counts as `worker_runs_total{outcome="skipped"}` and deliberately does **not** advance `worker_last_success_timestamp_seconds`, so a worker wedged behind an orphaned lock still trips the staleness alert. `executing` keeps its old meaning and is **not** derived from the lock — "idle here but refused because another instance holds it" must stay reportable.

⚠ Two entry-point signatures changed with it, and the `null` is the point: the counting sweeps return `number | null` and `analyticsAggregationWorker.runOnce()` returns `… | null`, where `null` means *refused*. A `0` means "nothing was due", which is a different statement.

### Notifications (`src/modules/notifications/`)
**Four** parallel multi-channel stacks — vendor, agency, agent, and **customer** — each its own model + preference + repository + catalog + event-handler + consumer, all following the same rules (mandatory in-app record, always-on FCM push, at most one preference-gated secondary channel of email/telegram/whatsapp, catalog-driven copy localized in en/fr/pt/es/ar with a startup completeness assert). They are deliberately **not** DRY'd into one generic stack: the copy is written per-audience and the situations barely overlap. When adding a situation, add its `base` copy in **all five languages** or the consumer throws at boot.

**Derive the Mongoose enum from the type union — never hand-maintain both.** Each stack exports a `*_NOTIFICATION_TYPES` array that the schema `enum` spreads. This is not tidiness: the agent stack kept two copies and they drifted, leaving all eight `agent_contract.*` situations in the union and absent from the enum, so every contract notification threw a `ValidationError` and the agent was simply never told. The same applied to its `aggregateType: 'contract'`. Covered by `npm run test:customer-notifications`, which asserts catalog↔enum agreement for **both** stacks.

**`shipment.status_changed` carries descriptive fields, and that is NOT a geo-tracker change.** `trackingNumber`, `failureReason` and `failureNote` were added for the customer stack's "on its way / attempt failed" copy. Since plan step 3.A.1 the reason is stronger than it was: this event **no longer reaches the outbox at all**, so nothing added to its payload can reach geo-tracker even in principle — the row is built from named fields by `TrackingOutboxEmitter`, in the transaction. They are taken from the shipment the CAS returned, not re-read: `delivery_failures` is append-only and `failed → in_transit → failed` is an allowed cycle, so a later read would describe the wrong attempt. **Two** subscribers share this event now (assignment, customer notifications) — the tracking one is gone; neither branches on the new fields.

**`renderTemplate` tidies whitespace after substitution.** Several situations end in an optional sentence (`{{codLine}}`, `{{reasonLine}}`), and an empty one otherwise leaves a trailing or doubled space that reaches push and email un-trimmed — only the in-app copy passes a `trim: true` Mongoose path. Runs of *spaces/tabs* are collapsed, never newlines: no catalog template contains one today, but a multi-paragraph email body added later must not be flattened.

**The customer stack is the newest, and two of its rules are its own.** (1) Times are formatted in the **customer's** timezone (`Customer.timezone`) before reaching a template — a reminder printing a UTC instant is worse than no reminder. (2) **Some situations cannot be muted.** Money (payments, refunds, balance due) and cancellations carry no key in `SITUATION_PREFERENCE`, so no preference silences them; a customer is the *counterparty* to someone else's action there, not the owner of a dashboard. Only progress reporting is gated (`bookingUpdates`, `bookingReminders`, `orderUpdates`; `marketing` is reserved and defaults **off**). Several events are consumed by two stacks at once (`booking.created`, `order.created`) — one event, two audiences, two entirely different messages, exactly as `cod.deposit.recorded` already works across agent and agency. Deep links use `STOREFRONT_URL`. The agent stack is the newest and narrowest — it exists because the COD cash chain moves an agent's money on an agency's say-so, and the agent needed a durable record of it (`cod.deposit.recorded` with no prior declaration is the agent's only signal that an agency under-recorded a hand-over). Some events are shared: `cod.deposit.recorded` is consumed by both the agent handler (all cases) and the agency handler (direct-to-platform only), each no-oping on payloads that are not theirs — the same pattern the `connection.*` events use across vendor and agency.

### Vendor Tools: assistant alerts (`src/modules/vendor-tools/`)

Vendor Tools (the WhatsApp assistant service) delivers its AI Group Assistance alerts into **Wi-Vendor** (when the account is a Wi-Mall vendor) or the **Wi-Mall** customer app (otherwise), and reads a vendor's storefront products. Contract: `api-doc/n8n/vendor-tools/README.md`. Test: `test:vendor-tools`.

- **Not a fifth notification stack, on purpose.** The alert text comes from Vendor Tools, already in the vendor's language, and carries answer buttons. So the alerts live in their own `assistant_alerts` collection, with the push sent through `FcmPushService` (it always names its app). There is no catalogue entry.
- **The door has its own secret, fail-closed:** `VENDOR_TOOLS_SERVICE_TOKEN` on `/api/internal/vendor-tools`. A second secret is used for the way back: `VENDOR_TOOLS_ANSWER_URL` + `VENDOR_TOOLS_ANSWER_SECRET`, the n8n webhook a tapped button is sent to.
- ⚠ **Linked by phone, with the owner's rule (2026-12-16).** Wi-Vendor needs an **active** vendor account. The customer app needs a customer who has **written to the Wi-Mall bot** from that number, which leaves a WhatsApp `channel_connections` row. Anything else answers `not_verified` with `need: activate_vendor | write_to_bot`, because alerts carry a vendor's group messages.
- ⚠ **Products come from `publicCatalogRepository` only.** This gives the shelf price and never `bargain.minPrice`, because Vendor Tools puts the list into an AI prompt that answers customers. `test:vendor-tools` § 9 scans for this.
- **Alerts are deleted after 48 hours** (TTL on `purgeAt`), matching Vendor Tools' own rule for group messages. Wi-Vendor routes are owner-only.

### Domain events (`src/core/events/event-bus.ts`)
In-memory, **per-process**, no persistence and no retry — a `Map<eventType, handler[]>` where `publish` awaits handlers in sequence and swallows their errors. Anything that must survive a crash or cross a process boundary needs its own durable buffer on top (this is exactly why the geo-tracker integration has an outbox).

Emission convention is **post-commit and fire-and-forget** (`void eventBus.publish(...).catch(log)`), so an event is never inside the transaction that caused it.

⚠ **That convention is exactly why the bus may not carry anything across a service boundary**, and since plan step 3.A.1 nothing does. The tracking outbox used to be reached through it and is now written inside the transaction (see `tracking-integration` below) — a census of all 73 publish sites confirms **no subscriber reaches the outbox**. Two properties make the bus structurally unfit for it: it cannot carry a Mongo `ClientSession`, and `publish` swallows handler errors, so a failed write is silent. **Before adding a subscriber that writes durable state, ask whether the state must survive a crash; if it must, the write belongs in the producer's transaction, not here.**

### Agent vs agency actions (important)
Shipment status transitions are **driven by either the agency or the agent** — two doors onto one state machine. `PATCH /api/agency/shipments/:id/status` → `ShipmentService.updateStatus(agencyId, …)` and `POST /api/agent/shipments/:id/status` → `ShipmentService.updateStatusByAgent(agentId, …)`. Both are thin ownership-scoping wrappers over a shared private `_transitionStatus`; the actor is a discriminated union, and only three things differ:

| | agency | agent |
|---|---|---|
| ownership scope | `findByIdAndAgency` | `findByIdAndAgent` (404, never 403) |
| transition map | `TRIGGERABLE_TRANSITIONS` | **the same map** |
| `status_history.changed_by_role` + audit `actorRole` | `'agency'` | `'agent'` |
| optional failure `reason`/`note` | no | yes, on `failed`/`returned` |

**There is ONE transition map, shared.** The agency and the agent have the same rights over the lifecycle — the agent is the person physically doing it, and the agency endpoint is the desk mirroring that. In particular `handing_over → picked_up|returned` is agent-reachable: **a reassigned shipment is not a second-class one**, and the replacement agent records their own pickup out of `handing_over` exactly as the original agent does out of `assigned` (acceptance binds `agent_id` while the status is still `handing_over` — see `bindAgentIfUnassigned` and `OFFERABLE_STATUSES`). If the two ever genuinely need to diverge, split the map and select on `actor.role` in `_transitionStatus` — don't let a role-specific exception creep into the shared one.

**Both paths write through a from-guarded compare-and-set** (`ShipmentRepository.applyStatusChangeIfCurrent`, filter `{ _id, status: fromStatus }` + the actor's ownership predicate) under `runInTransactionWithRetry`, and a miss is `409 SHIPMENT_STATUS_CONFLICT`. This is load-bearing now that two actors share the document: without it both can read `in_transit`, one write `agent_delivered` and the other `failed`, and the loser's post-commit block (earnings split, capacity release, COD return handling) still fires for a status nobody is in. Every side effect reads the document the CAS returned, never a fresh `findById` — verdicts must describe the status the event was emitted *for*.

The agent may attach an optional `reason` (`ShipmentFailureReason` — a **distinct** enum from `AgentCancellationReason`, see the model) + `note` on `failed`/`returned`; it is appended to the shipment's **append-only `delivery_failures`** array in the same atomic write as the transition. Append-only because `failed → in_transit → failed → returned` is an allowed cycle and each attempt's reason is the record. The agency endpoint stays reason-less by design.

The agent's other self-service write paths *on shipments*: **accept/reject an assignment offer** (`POST /api/agent/offers/:id/{accept,reject}` — the agent-acceptance workflow, see below), `POST /api/agent/shipments/:id/cancel` (release + re-offer mid-delivery), and `POST /api/agent/shipments/:id/cod/collect` (delivery-code submission — the only *API* by which a COD shipment reaches `delivered`).

**The tracking number is generated, not written.** `PATCH /api/{agency,agent}/shipments/:id/tracking-number` is **gone** on both roles: `ShipmentRepository.create` stamps every shipment with `ACR-YYMMDD-HHMMSS-XXXXX` (agency acronym from its Magazin name · UTC creation date · UTC time · 5 Crockford-base32 characters) via `shipments/utils/tracking-number.generator.ts`, and nothing else ever writes the field. Generating it in `create` rather than at the two call sites is the point — a third call site cannot forget. The acronym is **snapshotted**, never re-derived: an agency rename must not rewrite the reference a customer is already holding. Uniqueness is a partial unique index on `tracking_number` (partial so legacy `null`s don't block the build) with a pre-check in the generator; legacy rows are filled by `npm run backfill:shipment-tracking-numbers`. Pure parts are covered by `npm run test:tracking-number` (26 assertions, DB-free).

Agent-driven `picked_up`/`agent_delivered`/`failed`/`returned` also emit `shipment.agent_status_changed`, which the agency notification stack renders (`in_transit` is excluded as a routine progress ping). **geo-tracker needed no change**: `actor_role` is a free TEXT column there and already receives `'agent'` from the COD collect path.

### Agent-acceptance workflow (`src/modules/shipment-assignment/`)
Assignment is **offer-based, not a direct push**. `PATCH /api/agency/shipments/:id/assign-agent` (and `POST …/auto-assign`, gated by the agency's `assignment_settings.auto_assign_enabled`) create a `ShipmentAssignmentOffer` the agent must **accept** before the shipment is theirs. The shipment stays `assigned` (to the agency) with `agent_id = null` until acceptance — the moment `agent_id` is written, the shipment becomes trackable and (COD) the delivery code issues. **No new shipment status was added**, deliberately: that enum is the geo-tracker contract. State is mirrored on a `shipment.assignment` sub-doc (`unassigned | offered | accepted`), which is *not* the status. Auto-assignment is a **broadcast over a ranking session**, not a one-at-a-time relay: `autoAssign` ranks eligible agents nearest-first (Geo Provider road-network matrix, haversine fallback; location + trust gates on top of eligibility) and snapshots the pool onto a `ShipmentAssignmentSession`. The sweep (`AssignmentSweepWorker`, 30s) offers the next-nearest each `SHIPMENT_OFFER_TIMEOUT_SECONDS` (120s) window **while earlier offers still stand** — so several agents can hold a pending offer at once and the first to accept wins (a shipment-level bind CAS); a reject advances immediately, an ignore keeps an acceptable offer (**auto offers never expire** — only manual ones do, via `expireDueOffers`). After `MAX_ROUNDS` (2) passes — round 2 re-nudges ignored offers — the agency is told `shipment.assignment.unfilled`. An agent cancelling mid-delivery resumes the broadcast from its cursor; the session is disposed only on `delivered`/`returned`/`rejected`. Capacity admission control (`AgentCapacityService.tryReserve`/`release`) — previously inert — is now live: reserved on accept, released on `delivered`/`returned`/`rejected`, reconciled nightly. Full design in [SHIPMENT-ASSIGNMENT.md](./SHIPMENT-ASSIGNMENT.md); API in `api-doc/agent/offers.md` + `api-doc/agency/assignment.md`.

**Auto-assignment** (the system-driven branch) is documented separately in [AUTO-ASSIGNMENT.md](./AUTO-ASSIGNMENT.md). It ranks up to 20 eligible agents nearest-first via geo-tracker's routing matrix (`GeoRoutingClient`, haversine fallback — geo-tracker stays off the critical path), stores the ranking as a temporary `ShipmentAssignmentSession` (cursor + round + state; deleted when the shipment finishes), and broadcasts down it one candidate per 2-min window across **two rounds**. Several agents can hold an acceptable offer at once — "first valid approval wins" is enforced by a shipment-level CAS (`ShipmentRepository.bindAgentIfUnassigned`) under `runInTransactionWithRetry`, **not** by an offer-uniqueness index (that index was removed). An agent may **cancel mid-delivery** (`POST /api/agent/shipments/:id/cancel`, reason enum + ≤200-char note) — `ShipmentService.releaseForAgentCancel` releases them and the broadcast **resumes from its cursor**. The `AssignmentSweepWorker` drives session advancement + manual-offer expiry, multi-instance-safe via guarded compare-and-set.

**Agent → agent reassignment** (`POST /api/agency/shipments/:id/reassign`, `ShipmentAssignmentService.reassign` → `ShipmentService.reassignAgent`) changes the agent handling a shipment — the critical case where the bound agent picked up but cannot deliver. It **releases** the old agent (session closed, not terminated — a `shipment.agent_released` event; capacity returned) then re-offers to a replacement who must accept before their tracking opens, so two agents are never tracked for one shipment. Detach is a guarded compare-and-set (`claimForReassignment`, the race guard → `SHIPMENT_REASSIGNMENT_CONFLICT`). Pre-pickup it resets to `assigned` (auto or manual); **post-pickup (`picked_up`/`in_transit`/`failed`/`returned`) it enters `handing_over`** — a new, trackable, non-terminal status that lasts until the replacement picks the parcel up — and is **manual-only** (`agentId` required). `reason` is mandatory. `handing_over` is a jovi-mall-only status addition (added to `TRACKABLE_SHIPMENT_STATUSES`, `ACTIVE_SHIPMENT_STATUSES`, fulfillment `SHIPPED_OR_BEYOND`); geo-tracker consumes the trackable *verdict*, not the status, so it needs no enum change.

**Secure handover:** clearing `agent_id` on detach revokes the old agent's access to customer PII, live tracking and shipment actions (all `findByIdAndAgent`-scoped → 404); they keep only their accepted-offer activity history and get a `shipment.reassigned_away` notification. **Dynamic pickup location** (`HandoverPickupService`): where the replacement collects is derived from the status at reassignment — `previous_agent_location` (picked_up/in_transit, from `last_known_tracking_state.last_position`), `original_pickup` (returned), `agency_business` (failed) — always overridable by the agency (`pickupLocation` in the body, `source: 'manual'`). It is stored on `shipment.handover.pickup` and mirrored onto the replacement's offer (`pickup_location`). A settled order is never re-opened (completed-order guard). Full design in [SHIPMENT-ASSIGNMENT.md](./SHIPMENT-ASSIGNMENT.md).

### The COD cash chain (`src/modules/cod/`)

Cash normally travels **Customer → Agent → Agency → Platform**, mirrored by two *independent*
liability balances: `collect()` credits the agent AND the agency, and each is discharged separately
(agent by an `AgentDeposit`, agency by a confirmed `AgencyRemittance`). The agency owes the platform
whether or not its agent has paid up — that independence is what caps the platform's exposure, and
must not be "simplified" into one balance.

**Every leg is two-sided, and each in its own way.** Customer→agent is proven by the delivery code (a
secret the payer holds). Agency→platform is declare + admin-confirm. Agent→agency was the odd one out until step 3f — the agency simply typed a number, which
made its account of a handover unfalsifiable and left the agent wearing a `late_deposit` trust
penalty for cash the agency had not recorded. It is now declare (agent) → confirm/reject (agency),
with the agency's one-step `record()` kept for the desk. **A declaration moves no money** — that is
what stops an agent freeing their own headroom by lying.

**Every DECLARATION carries a required proof image; the reference is optional everywhere**
(2026-09-27). Both declaring endpoints are `multipart/form-data` (`file` + text fields).
`CodCashProofService` uploads into the private `cod-proofs/` tree only AFTER the balance rules
pass, then writes the record and its `file_references` row in one transaction (an unreferenced
File is swept), soft-deleting the upload if that fails. Quotas are OFF for this config: a full
media cap must never refuse a cash hand-back. A one-step `record()` carries no proof — the
receiver has the cash in hand.

`AgentDeposit.recipient: 'platform'` lets an agent bypass the agency entirely: it settles both legs
in one row (agent, contract, *and* the agency's liability + FIFO collection settlement). It is
bounded by the agency's live liability — if the agency already remitted that cash, the platform is
square and the agent genuinely owes the agency, so paying the platform again would only create a
refund obligation.

**COD delivery is closed to every other path, and that is deliberate.** For COD, `delivered` ⟺ cash collected — `recomputeCodPaymentStatus` derives the order's payment status from that equivalence, and `splitCodCollection` only ever runs off a collection, so a COD shipment that reaches `delivered` without one leaves an order that is delivered, completed, and that **nobody is ever paid for** (not even the vendor), with a payment status that is a lie. Consequently: the customer's `confirm-delivery` endpoint **rejects COD** (their code is their confirmation), and the shipment auto-confirm sweep does **not** confirm COD — it routes through `CashCollectionService.autoCollectWithoutCode`, which records the cash and delivers in one transaction. Any new route to `delivered` must go through a collection too.

### The referral program (`modules/referrals/`) — 2026-11-02

An approved partner earns a percentage of the vendor commission Wi-Mall earns on accounts they referred. Plan and
the owner's decisions: `../PRODUCTION-READINESS/REFERRAL-PROGRAM-PLAN.md`. Off until tier 1 switches it on. Five
things are load-bearing:

- ⛔ **Nothing here runs inside the release or refund transactions.** Three stages of `EarningsReleaseWorker`
  (`referralRewardService.runNightlyStages`) work from marks on the `platform` row: `referral_evaluated_at` and
  `referral_resync`. Each row gets its own transaction, in which the rewards and the mark are written together.
- ⛔ **A reward is never an `earnings_allocations` row.** See `referral-reward.model.ts`.
- **Only `platform` rows of `order`, `cod_collection` and `booking` pay.** So the bargain fee and a damage-claim fee never do.
- **The wallet is an `earnings_accounts` row of owner type `referral_partner`,** keyed by the partner's id. Debt netting,
  the ledger and the payout pipeline are reused. A new owner type has to reach the enums on the account, ledger and
  adjustment models, `PAYOUT_OWNER_TYPES`, and wi-admin's write-off map. Allocations deliberately don't accept it.
- **A partner's DTOs carry no order, booking, vendor or commission**, and `test:referrals` fails on those keys.

Pinned by `npm run test:referrals` (offline) and `npm run verify:referrals` (the whole chain through the real sweep;
needs a local replica set and refuses any other `MONGO_URI`, and works in its own database, which it drops).

### Partial payment (`orders/domain/partial-payment.ts`) — 2026-11-01

A customer pays part online and the rest in cash at the door. **There is no third payment method:** a
partial order is `payment_method: 'cash_on_delivery'` with `order.prepayment`, so every COD mechanism keeps
working, and `total_amount` stays the whole order. Plan and the twelve owner decisions:
`../PRODUCTION-READINESS/PARTIAL-PAYMENT-PLAN.md`. Five things are load-bearing:

- ⛔ **`purpose: 'order_prepayment'` branches first in `handlePaymentSuccess`.** Past it,
  `OrderService.handlePaymentSuccess` would mark a 30%-paid order `paid` and split it as prepaid, and nothing
  downstream would look wrong.
- ⛔ **`AWAITING_PAYMENT` on COD means "dispatchable" except here.** `prepaymentIsDue` gates dispatch, the
  stock commit and auto-dispatch at checkout, and the unpaid-cancel sweep includes these orders.
- **Nothing is allocated when the online part is paid.** `splitCodCollection` runs at the handoff on the
  parcel's FULL goods, with `requires_cash_settlement`, so every share waits for that parcel's cash. On the
  collection, `items_amount` and `delivery_fee_amount` stay full, and only `expected_amount` is net of
  `prepaid_amount`. The COD handling fee's base is `codHandlingFeeBaseOf`.
- **A returned parcel is not `failed`** while the platform holds the money. `PartialReturnService` opens a
  refund that waits for an administrator (one per order at a time; the nightly `RefundCashRecheckWorker` opens
  the next). The money moves in `PartialReturnSettlementService` when that refund COMPLETES, so a changed fault
  can never leave an agency paid for a refund that went the other way.
- **A refund returns one channel at a time:** the online part first, then the cash once covered, so the "only
  the fee that happened" rule still holds per request (`loadOrder`).

Pinned by `npm run test:partial-payment` (offline) and `npm run verify:partial-payment` (the whole chain; needs
a local replica set and refuses any other `MONGO_URI`, because it writes real money rows).

### COD restrictions (`cod/domain/cod-restriction.ts`) — 2026-10-10

An administrator can switch cash on delivery OFF for one **customer** or one delivery **agency**,
and back on (owner decision; it is the lever Returns policy § 3.4 promises). The record is one
sub-document, `customers.cod_restriction` / `delivery_agencies.cod_restriction`
(`core/types/cod-restriction.types.ts`); **`null` and absent both mean unrestricted**, so there is
no migration and every existing account behaves as before. Five things are load-bearing:

- **`CodRestrictionService` is the only writer**, through one conditional update (the state check
  is in the filter). Asking for the state the account is already in is `409
  COD_RESTRICTION_UNCHANGED`. Lifting **clears the field**: wi-admin's audit rows are the record.
- **Customer:** `CodEligibilityService.assertCustomerAllowed` is asked once per basket, by checkout
  (`createOrdersFromCart`, up front) and by the cart quote. `422 COD_CUSTOMER_RESTRICTED`, no
  `details`; the quote reads `customer_restricted` FIRST, with no shop named.
- **Agency at checkout** answers the existing `COD_AGENCY_NOT_SUPPORTED` on purpose. A distinct
  code would tell every shopper the platform sanctioned that business.
- **Agency at hand-off** rides the COD-limit gate as a third breach kind, `agency_restricted`
  (`evaluateCodLimits`, tested before either cap). ⚠ **`force` never waives it**
  (`isForceableCodBreach`): manual dispatch and change-agency answer `422 COD_AGENCY_RESTRICTED`,
  auto-redirect holds. An administrator's own dispatch is not gated, as with the limit.
- **It rewrites nothing else.** Held parcels, the cash chain, prepaid work, the cash-to-rider
  delivery fee, `policies.cod` and the limit pin are untouched. The restricted party is never shown
  the reason (`codRestrictionPublicViewOf`), and **no notification is sent** (open owner decision).

Admin routes: `GET`/`PUT /api/internal/admin/{users/:userId,agencies/:id}/cod-restriction`.
Pinned by `npm run test:cod-restrictions` (74, no DB). Changelogs:
`api-doc/{customer,vendor,agency}/FRONTEND-CHANGELOG-cod-restrictions.md`.

### The earnings split (`src/modules/earnings/`)

One order's gross is divided across **two moments**, and that is the whole design. At **payment**
(`splitOrder`) only the platform commission and the vendor's net are allocated. The vendor's net is
already reduced by the delivery fee **when the shop pays delivery**, but that fee is deliberately **not** given to anyone yet: at
payment success the shipments exist at `pending` with `agent_id: null`, and the agent who will earn
a share of that fee has not been dispatched. At **delivery** (`splitShipmentDelivery`, hooked
post-commit on `agent_delivered`/`returned` in `ShipmentService.updateStatus`) the fee is divided
between the agency and the agent who actually ran it.

```
gross = commission + vendorNet + Σ per shipment(agency + agent + vendor refund)
```

COD is the same shape with a different trigger: `splitCodCollection` pays all four parties off the
verified cash handoff, because that is when both the cash and the agent are known. **A prepaid
order never reaches `splitCodCollection` and a COD order never reaches `splitOrder`.**

⚠ **Since ADR-A11 (2026-10-03/04, `docs/ADR-A11-CUSTOMER-PAID-DELIVERY.md`) the vendor does NOT
always absorb delivery, and "the customer pays items only" is no longer true.** Free delivery is a
SHOP setting (`vendor_settings.delivery_terms`: `always` default · `never` · `above` X). On a
customer-paid vendor order `price_breakdown.delivery` = Σ fees, `total_amount = items + delivery`, the
COD `expected_amount = items_amount + delivery_fee_amount`, and the vendor's net carries **no** fee;
commission and the COD handling fee stay on the items only. Every split deducts only the
**vendor-borne** part (`deliveryFeeShares(fee, customer_delivery_fee).vendorBorne`, `orders/domain/
delivery-payer.ts`) — which is also what `NET_FORMULA`'s `deliveryFee` term means now. The fee is the
weight/region formula (`earnings/domain/delivery-pricing.ts`), snapshotted AT CHECKOUT for every
physical shipment; `customer_delivery_fee` is what the customer paid, kept apart from the agency's
`delivery_fee_snapshot`. A RETURN's unspent fee goes back to whoever paid it (customer-paid ⇒
`shipment.customer_fee_refundable`, no vendor row).

Four rules that are load-bearing:

- **The agent's cut comes OUT of the agency's fee, never on top** (`fee_split` on their contract,
  clamped to the fee). The vendor pays the same either way. The agency *owes* it; the **platform
  pays** it, through the agent's own `EarningsAccount` — nobody is paid off-platform.
- **`delivery_fee_snapshot` on the Shipment is the contract between the two moments.** The fee
  derives from the agency's *mutable* `policies.pricing`; splitting at delivery would otherwise
  divide a different number than the payer was charged. Checkout writes it (since ADR-A11;
  `splitOrder` keeps it, override-first), the delivery split divides exactly it.
- **`EarningsCompletionService.sourcesOfOrder` must list EVERY source type an order produced** —
  `order`, `cod_collection` *and* `shipment`. The hold is started per source, and
  `findMaturedHeld` skips a null `hold_release_at`, so a source it forgets is money held forever.
  This has already been caught once (COD) and is the first thing to check when adding a source type.
  It is also what makes the hold uniform: **every actor on an order matures on the same date**.
- ⚠ **Since 2026-10-05 the hold starts at DELIVERY, not at completion** (owner decision). That date
  is `Order.delivered_at`: the courier finishing the order's LAST parcel (prepaid: `agent_delivered`;
  COD: the code entered → `delivered`; `returned` counts), or payment for a digital order. Only
  `EarningsCompletionService.syncOrderHold` writes it, called after every shipment transition (chained
  AFTER the fire-and-forget delivery split, so the rows it just wrote start too), after each COD
  collection's split, and on a digital order's payment. A parcel going `agent_delivered → failed`
  un-delivers the order and clears the hold on still-held rows. `HOLD_DAYS` defaults to **3**.
  Completion no longer delays money; `onOrderCompleted` survives only as the backstop for an
  unstarted row. Splits that land late inherit `deliveredAtOf(order)`, never the completion date.
  The customer's return window starts from the same date. Pure rules: `earnings/domain/earnings-hold.ts`.
- ⚠ **Money can be PAUSED, and paused money is never released** (`EarningsPauseService`). The record
  is `Order.earnings_pause` / `Booking.earningsPause`; each held allocation carries a `paused_at` COPY
  so `findMaturedHeld`'s QUERY skips it (a batch that fetched and skipped paused rows would clog the
  sweep), `markReleased`'s claim requires `paused_at: null` too, and the worker re-checks the SOURCE
  for rows created after the pause. Raised by: a seller cancelling a PAID order and a paid booking
  cancelled from the status menu (both via `raiseRefundOwed`, which also opens a HIGH-priority refund
  ticket — neither path refunds), and a card dispute (self-resuming when won or lost). Resuming moves
  each row's release date by the paused time inside its hold (`resumedHoldReleaseAt`): a pause never
  shortens or restarts a hold. Admin surface: `/api/internal/admin/earnings/pauses`; wi-admin
  `money.earnings.pause`. Pinned by `npm run test:earnings-hold`.
- **A `returned` shipment still splits**, at the agency's `additional_fees.rto_fee` (clamped),
  with the unspent remainder credited back to whoever paid the fee (the vendor, or — customer-paid —
  owed to the customer on `customer_fee_refundable`). `failed` does not: it is not terminal
  (`failed → in_transit | returned`), so `failed_delivery_fee` needs its own charge path.

Both splits are post-commit and best-effort, so both have a recovery stage in
`EarningsReleaseWorker` (`recoverMissedCodSplits`, `recoverMissedDeliverySplits`).

**Payout destinations are ONE schema for all three owners** (`src/core/types/payout.types.ts`):
vendor, agency and agent each store an ordered `IPayoutMethod[]` (1–3, index 0 preferred), and
`PayoutRequest` snapshots index 0 at request time. Adding a *kind* means the discriminated union,
the Mongoose sub-schema, `maskPayoutMethods`, the vendor and agency DTOs' own copies of the masker,
and `describePayoutMethod` — five places, none of which the compiler will point you at except the
DTOs. The three kinds are `mobile_money`, `bank` and `card`.

**Which kinds may be CONFIGURED is a switch, separate from which exist** —
`ENABLED_PAYOUT_METHODS`, currently `['mobile_money']`. Two schemas express the split:
`PayoutMethodShapeZodSchema` is what a payout method *is* (all three kinds, always), and
`PayoutMethodZodSchema` — what every write path parses with — is the switch **piped in front of**
it, so a client posting a half-filled bank form hears "not available right now" instead of
"bank_name is required". Three things deliberately ignore the switch: reads (`maskPayoutMethods`
and both DTO maskers), the payout pipeline (`resolvePreferredPayoutMethod`, `describePayoutMethod`),
and the Mongoose enum. Switching a kind off must never hide an owner's stored destination or strand
money already addressed to one — it closes the door on *new* configuration only. Re-enabling is
adding the string back to that array; the tests assert the current setting rather than a hardcoded
one, so they follow it.

**`card` holds no PAN and no CVV, and that asymmetry with `bank` is deliberate.** A card's account
number *is* the PAN, so storing it the way `bank.account_number` is stored would put every
collection in PCI-DSS scope — the opposite of the rule `UserPaymentMethod` already established. A
card is identified by brand + last4 + holder + expiry, and the transfer rides an optional
`gateway_token`. The validator **refuses** `number`/`pan`/`cvv`/… rather than letting Zod silently
strip them: a client that gets a 200 back would otherwise reasonably believe the number is on file.
Don't "fix" that by adding the field. Contract is documented **per role** —
`api-doc/{vendor,agency,agent}/payout-methods.md`, one schema written out three times because each
role reaches it through different endpoints; change the schema and all three need the edit. Covered
DB-free by `npm run test:payout-methods`.

**All of the fee arithmetic lives in `EarningsQuoteService`, and `EarningsSplitService` calls it** —
that is what stops what somebody is *quoted* drifting from what they are *paid*. Four pure,
DB-free functions divide every delivery, and **both sides of the fee are named**:

| Function | Answers |
|---|---|
| `resolveEarnedFee(outcome, reservedFee, policies)` | what the run earned out of the reserved fee — the whole fee `delivered`, the clamped `rto_fee` `returned` |
| `applyFeeSplit(fee_split, earnedFee)` | the **agent's** cut, clamped to `[0, fee]` |
| `computeCodHandlingFee(config, collected)` | the COD charge, percentage-of-cash or fixed |
| `computeAgencyCut(earnedFee, agentCut, codFee)` | the **agency's** share — the complement of `applyFeeSplit` |

`agentCut + computeAgencyCut(...) === earnedFee` always. Covered DB-free by
`npm run test:earnings-quote` (29 assertions), which re-derives both split paths from these helpers,
so changing either side breaks the test. Add a fee component here, not at a call site.

Both roles are quoted from them before the money moves: `quoteForShipment(s)` is the **agent's**
offer-time estimate, `quoteAgencyForShipment(s)` the **agency's** (`earnedFee − agentCut +
codHandlingFee`, itemised) on their shipment list and detail. The agency's quote reports
`agencyEarningUnavailable: 'no_agent'` rather than a figure while a shipment is still out on offer —
there is no `fee_split` to subtract yet, and quoting the gross fee would show a number that drops the
instant somebody accepts. A missing *contract* is not unavailable: the cut is 0 and the agency keeps
the whole fee, which is exactly what the split does.

### Agent domain (`src/modules/agents/`)
The agent is a **platform identity, not an agency-owned record** — they sign up independently and may serve **several agencies at once**. `DeliveryAgent.agency_id` no longer exists; the relationship is a **contract** — `AgentAgencyContract`, one row per agent↔agency in `agent_agency_contracts` — with `AgentMembershipEvent` (`agent_membership_events`) as its append-only history.

⚠ **"Membership" is the OLD word and it survives in three places on purpose**, so do not treat any of them as a second concept: the file is still `models/agent-agency-membership.model.ts`, `AgentAgencyMembershipModel` / `MembershipStatus` / `LIVE_MEMBERSHIP_STATUSES` are backwards-compatible aliases of the contract exports, and the eligibility rule is still keyed `approved` on the wire (`membership_not_approved`). The events collection kept its name too. All four are one thing: the contract.

**Statuses are `pending · rejected · withdrawn · active · paused · suspended · deactivated`, and `approved` is NOT among them** — approving is an *action*, and it lands the row in `active`. `withdrawn` arrived with the symmetric handshake and is deliberately outside `LIVE_CONTRACT_STATUSES`, so a withdrawn request does not block the re-request it exists to permit. Three lists derive from that enum and none is a synonym for another: `ALLOCATING_CONTRACT_STATUSES` (`active|paused|suspended`) consume the COD pool, `LIVE_CONTRACT_STATUSES` back the partial unique index on `(agent_id, agency_id)`, and `COUNTED_CONTRACT_STATUSES` bound the max-relationships cap.

**The rule for any new agent field: if the value could differ per agency, it belongs on the contract.** Employment terms, coverage, the fee split and the contract's COD **threshold** are per-contract; identity, trust score, availability, device and tracking permission are per-agent.

⚠ **The COD limit is a SHARED POOL, not a per-agency cap, and that is the whole refactor.** The agent owns one `cod.max_threshold`; every contract's `cod.threshold` is a **sub-allocation** of it, and `AgentCodThresholdService` enforces `Σ (allocating contracts' thresholds) ≤ the agent's pool` from both directions, inside the caller's transaction. The old `cod.max_exposure_override` was an *independent* cap per agency — three agencies could each grant 1M to an agent willing to hold 1M, and the platform discovered the 3M of real exposure only when cash went missing. A pool cannot be over-committed by construction. Lowering a threshold below that contract's outstanding balance is a hard rejection with no side effects. ⚠ One naming leftover: `CodExposureService.effectiveLimit(agent, maxExposureOverride)` is still named for the dead field and its `?? AGENT_MAX_EXPOSURE_DEFAULT` fallback is dead — both call sites pass a definite number. Left alone deliberately (live dispatch path, cosmetic rename); tracked in the handoff doc.

⚠ **Since 2026-09-21 the pool itself is DERIVED — plan × KYC × administrator pin (owner decision).** `cod.max_threshold` is `0` while `kyc.status !== 'verified'`, otherwise the plan's new `PricingPlan.max_cod_pool` (seeded Free 500 000 · Plus 1 000 000 · Pro 2 000 000; ⚠ `null` there means **zero**, not unlimited), unless an administrator **pinned** one (`cod.pool_override`, which outranks the plan in both directions but never KYC). The agent may only **lower** it (`PUT /api/agent/cod/pool`); any change of ceiling resets that choice. The rule is pure in `agents/domain/services/agent-cod-pool.ts`; **`AgentCodPoolService` is the only writer** of `cod.max_threshold` / `cod.pool_*`, through one compare-and-set (`AgentRepository.writeCodPool`, keyed on `pool_synced_at`). It runs from four places: in-line after a KYC verdict (`AgentGateService.setKycStatus`), on `plan.activated`, on `pricing_plan.updated` (an in-place plan edit emits no `plan.activated`), and nightly in `AgentCodPoolReconcileWorker` — the lossy-bus backstop, and what converges agents written before the rule. Two consequences worth knowing: a sync can leave the pool **below** what contracts hold (a downgrade cannot be refused), so `CodExposureService.limitBreakdown` now caps each dispatch at `min(slice, pool)` (`poolBinds`); and `setAgentThreshold` / `setCodMaxThreshold` are **deleted** — a direct write of the pool would be undone by the next sync. `test:agent-cod-pool` pins all of it.

⚠ **AMENDED 2026-10-02 — the plan no longer sets the pool, and two new caps sit above the agent** (owner decisions). The ceiling is now `AGENT_CONFIG.COD_POOL_DEFAULT` (500 000) for every verified agent without a pin, sourced `default` (`plan` is retired but still schema-valid until the reconcile rewrites it; `pool_plan_code` is always written `null`). `agent-plan-cod-pool.consumer.ts` and `EntitlementService.resolveAgentCodPool` are **deleted**; `max_cod_pool` stays on plans, dormant. Above the agent: every **agency** may hold at most `COD_CONFIG.AGENCY_COD_LIMIT_DEFAULT` (1 000 000) of un-remitted COD cash (in-flight COD shipments + collected-unsettled collections), pinnable by an administrator (`delivery_agencies.cod_limit_override`, `PUT /api/internal/admin/agencies/:id/cod-limit`), and every **vendor** has COD terms on `vendor_settings.cod_terms` (`codEnabled: false` refuses COD at checkout with `COD_VENDOR_NOT_ACCEPTED`; `maxCashPerAgency` caps that vendor's share). Both caps gate the hand-off of a COD shipment to an agency (`CodLimitsService.evaluateHandoffs`; the rules are pure in `cod/domain/cod-limits.ts`): auto-redirect **holds** (`shipment.cod_limit_hold`), manual dispatch / change-agency **refuse** with `422 COD_AGENCY_LIMIT_EXCEEDED` unless `force` (`shipment.cod_limit_force`). Agency → agent `force` waives only `exposure_exceeded` (`isForceableCodRefusal`) and is persisted on the offer (`cod_limit_forced`) for the accept re-check. Pinned by `npm run test:cod-limits`; contract `api-doc/FRONTEND-CHANGELOG-cod-limits.md`.

⚠ **Since 2026-09-27 an UNVERIFIED agent's contract may carry a COD slice, and it is DORMANT** (owner decision: KYC gates COD cash only, not contracting). `AgentCodThresholdService.assertContractThresholdAllowed` skips the pool-headroom check while `kyc.status !== 'verified'` — the absolute per-contract min/max still apply — so approval with `cod.threshold > 0` or an agency threshold write no longer fails `CONTRACT_COD_THRESHOLD_EXCEEDS_HEADROOM` for them. The slice pays nothing: `CodExposureService` refuses every COD shipment with blocker `kyc_not_verified` (outranks trust / shortfall / exposure; `422 AGENT_KYC_NOT_VERIFIED`, `{ kycStatus, hint }`). Once verified, the pool opens to the plan value; if the dormant slices sum past it, `poolBinds` caps dispatch and `/cod-allocation` shows `overAllocatedBy > 0` — the same state a downgrade produces. COD therefore needs **both** a verified agency (checkout, `CodEligibilityService`) and a verified agent (dispatch).

**The handshake is symmetric, and the terms are NEGOTIATED.** Both directions —
`requestFromAgency` (an agency naming a specific agent, **terms required**) and `requestToJoin` (an
agent applying, terms optional) — land in `pending`; neither shortcuts to `active`.

Who may answer is derived from **`terms_proposed_by`**, not from `origin`, by
`AgentContractService.proposerOf`: the counterparty of the standing proposal `approve`/`reject`s or
**counters**, the proposer `withdraw`s, and asking for the wrong one is a 403. A counter overwrites
the terms, flips `terms_proposed_by` and bumps `terms_version` — which is exactly what `origin`
cannot express, being immutable. `origin` survives as audit plus the **fallback** for legacy rows
(`proposerOf` reads it when `terms_proposed_by` is null), which reproduces the old behaviour
exactly. The DTO exposes the verdict as **`awaitingDecisionFrom`**; `initiatedBy` is still there but
is no longer the button rule.

Scoping *all three* of approve/reject/withdraw to the proposer is load-bearing, not tidiness. Key
`withdraw` on `origin` instead and an agency-invited contract the agent counters leaves the agency
two exits (withdraw as initiator, reject as counterparty) and the agent **none** — trapped inside
their own counter-offer. See `PROPOSER_SCOPED_TRANSITIONS`.

**Terms nobody proposed cannot be approved** (`assertTermsApprovable` → 422
`CONTRACT_TERMS_NOT_PROPOSED`). One guard covers three cases: a bare agent join-request, a legacy
row whose fee split was never configured, and the `contractDefaults.feeSplit()` trap — a
`percentage` model with a null share, which `applyFeeSplit` resolves to a cut of **zero**. Before
this, approving such a contract bound the agent to being paid nothing and nobody was asked.

**A live contract's terms change by proposal, never by edit.** `ContractTermsProposal` is a separate
collection precisely so the agreed `fee_split` keeps applying while a change is pending —
`EarningsQuoteService` goes on dividing by it, unaware the model exists. `PATCH …/terms` is
status-aware: on `pending` it delegates to `counterTerms` (one code path, no drift); on a live
contract it is **409 `CONTRACT_TERMS_LIVE_EDIT_NOT_ALLOWED`**. Formation and amendment differ
because a pending contract *is* the offer while a live one *has* one — don't unify them.

The agent's levers are **`fee_split` + `coverage` only** (`AGENT_NEGOTIABLE_TERM_GROUPS`).
`employment` and `cod.threshold` are outside negotiation entirely and keep their own unilateral
routes — the first is the agency's HR record, the second a pool sub-allocation that must stay
transactional.

**Discovery is the front door, and the email-invite subsystem is gone.** `AgentInvite` (model,
repository, service, and all six routes) was deleted: an agency finds agents through
`GET /api/agency/agents/browse` and requests one by id, and an agent finds agencies through
`GET /api/agent/agencies/browse`. `AgentDirectoryService` owns both, deliberately apart from the
contract FSM. The directory's hard filter is `assertCanHoldContract` plus completed onboarding —
listing an agent who cannot accept would render a button whose request dead-ends. (Since
2026-09-27 that means active + not platform-banned only: KYC left the contract gate, so
unverified agents ARE listed, with `kycVerified: false` as the badge.) Exposure is a
**public work profile only**: `AgentDirectoryMapper` never emits email, phone, `legal_identity`,
`payout_details`, `emergency_contact`, device telemetry or raw capacity counters, and load is the
`working_state` label rather than a count. `AgentRosterEntryDto` *does* carry contact details — the
two DTOs answer different questions and must not be merged. The cost of dropping invites, accepted
knowingly: an agency can no longer approach someone who has not signed up yet.

**The whole surface is an endpoint-for-endpoint mirror of `agency-connections/`, on purpose.** Four
verbs — `approve`, `reject`, `withdraw`, `terminate` — mean the same thing on all four routers of
both flows, plus `browse` / a request POST / a paginated list / a single GET. Don't reintroduce a
role-specific spelling: the HTTP verbs used to say `accept`/`decline` on one side while the FSM said
`approve`/`reject`, and that split bought nothing. `POST /:id/terminate` is canonical on the agency
side; `DELETE /:membershipId` is the same handler under its original name. `deactivate` is
deliberately **not** in `RequestTransitionSchema` — `/terminate` owns it, and leaving it in the
dispatcher would be a second way to end a contract with a different status code.

**Both list endpoints return every status by default**, terminal rows included, and paginate exactly
like `ConnectionRepository.listForVendor` (`{ data, meta: { total, page, limit, pages } }`, renamed
to `totalPages` on the wire). The old live-only default made a relationship history impossible to
fetch. Nothing on the dispatch path reads them — eligibility and COD go through `findActive` /
`findLive` / `listAllocating`, which are still status-scoped. The admin agent view uses
`listAllForAgent` and stays unpaginated: an investigation must not lose rows to a page boundary.

Four state axes are kept deliberately separate — collapsing any two makes "is he offline, or just full?" unanswerable:

| Axis | Question | Written by |
|---|---|---|
| `status` | may this account work at all? | admin |
| `availability` | does the agent *want* work now? | the agent |
| `working_state` | how loaded is he? (derived from shipment counts) | system |
| `tracking.allowed` | may he be tracked? | admin (`PUT /api/internal/admin/agents/:agentId/tracking-allow`) — there is no agency or agent write path |

Two more are worth knowing because nothing agent-facing writes them either: `kyc.status` (admin;
⚠ **since 2026-09-27 it gates COD cash ONLY** — owner decision, "verification is a trust badge,
not a licence to work": an unverified agent may contract, be browsed and be dispatched prepaid
work, while `CodExposureService` refuses every COD shipment to them with `422
AGENT_KYC_NOT_VERIFIED` and their pool stays `0`. Before that date eligibility passed only on
`verified` and an unverified agent was undispatchable — do not restore it, it would take all
prepaid work from every new agent) and
`capacity.max_active_shipments` (the billing plan, via `AgentPlanCapacityConsumer` — never the
agent, or a plan renewal would undo it). Both are readable on the agent's profile.

Note the two active-shipment counters are **not** interchangeable: `capacity.active_shipment_count`
is authoritative — it is what `tryReserveCapacity` compare-and-sets on accept — while
`working_state.active_shipment_count` is a recomputed input to the label above and can lag it.
Report the former.

#### Agent trust score: live vs shadow

**Two numbers exist, one is live, and mixing them up moves real cash.**

| Field | Written by | Read by | Status |
|---|---|---|---|
| `cod.trust_score` | `CodTrustService.applyEvent` — deltas, `+`/`−` per event | `CodExposureService` → the agent's permitted cash | **LIVE** |
| `trust_signals.composite_score` | `AgentTrustRecomputeWorker` via `agentRepository.setTrustSignalsShadow` | `npm run audit:trust-shadow`, and **wi-admin's** agent read (`compositeScore`) | **SHADOW — read by nothing that decides anything** |

The composite is the design locked with the product owner (`AGENT-CONTRACT-REFACTOR.md` § "Decisions locked"): a pure function of five weighted factors — **COD 30 · activity 20 · customer rating 30 · agency rating 10 · vendor rating 10** — recomputed nightly, replacing the delta model. `AgentTrustService` splits deliberately into `computeComposite(signals)` (**pure**, no I/O, no clock — this is what `test:agent-trust` asserts) and `collectSignals(agentId)` (the I/O half). `agent.config.ts` throws at import if the weights don't sum to 100.

**A factor with no evidence resolves to the SEED, never to zero** — zero would assert "untrustworthy" where the truth is "we do not know". Below `TRUST_MIN_OBSERVATIONS` (5) a rating factor blends toward `TRUST_SCORE_SEED`.

⚠ **`TRUST_SCORE_SEED` is 100 and `TRUST_SCORE_MAX` is 100, so the seed IS the maximum**, and three things follow that are easy to misread: an unmeasured factor contributes its **full** weight rather than a neutral one; sparse evidence is pulled *upward* (a genuine 3-star average from one review resolves to 0.92 on that factor); and therefore "every delta is ≥ 0" on a roster with no reviews is **arithmetic, not a finding about the agents**. This is the locked design — *a new agent is trusted by default* — not a defect. `audit:trust-shadow` prints rating coverage beside every row so the table cannot be read without it.

**Why it is still a shadow.** Flipping is a **one-line** change in the worker (`setTrustSignalsShadow` → `setTrustScore`), and it is held back by two measured blockers, not by caution:

- **There are zero delivery reviews**, so all 50 rating weight still resolves to the seed on every agent and the composite is structurally incapable of lowering anybody. `modules/reviews` gave those three factors a *source* (Phase 6 Step 10); it did not give them *values*.
- ~~**The flip erases every administrative adjustment.**~~ ✅ **CLOSED 2026-08-23 — O-7 answered, and the mechanism is built.** Measured on the dev roster: an agent the platform had **blocked** at a live 35 scores **100** under the composite, so the next nightly recompute would have handed them full cash exposure. The owner chose the **persistent override**, and it exists: `cod.trust_override`.

  **It is a separate field read at decision time, and that is the whole design.** `resolveEffectiveTrustScore(agent)` is the one resolver; `CodExposureService` reads it at both decision points and **never** `agent.cod.trust_score`. Because the override is not coupled to whichever mechanism computes the score, it behaves identically before and after the cutover, and **no recompute can erase it — none writes the field at all.** `setTrustOverride` is its only writer.

  It wins in **both** directions — not a floor, not a ceiling. `reason` is required (this outranks the entire scoring system, so an unexplained pin is unreviewable), the write appends a `CodTrustEvent` with `delta: 0` (truthfully — the *computed* score did not move), and releasing returns the agent to what the platform thinks **today** rather than to what it thought when they were pinned. `PUT /api/internal/admin/cod/agents/:id/trust-override`, `score: null` releases. ⚠ Do not "tidy" this into a write to `cod.trust_score`: that is precisely what does not survive, and it is the failure O-7 was raised about.

Run `npm run audit:trust-shadow [-- --json]` to see the two numbers side by side (READ-ONLY; it recomputes in memory and persists nothing — it does not even refresh the stored shadow). ⚠ **No jovi-mall DTO carries `composite_score`** — not the directory, not the profile, not the COD self-view, all of which report `cod.trust_score` as `trustScore`. The shadow is visible through that script and through **wi-admin**, whose agent read projects it field by field. The decision, its table and the trigger for reopening it are `../PRODUCTION-READINESS/PHASE-6-UNBUILT-SCOPE-PLAN.md` Step 11.

**The nightly sweep is not the only recompute.** `recomputeOne(agentId)` runs synchronously-ish (`void`-dispatched, self-catching) after two writes: a COD discrepancy resolution (`CodTrustService`) and a review that moves an agent's aggregate (`ReviewService`). That closes the safety regression the refactor flagged — with nightly-only recompute a cash shortfall would not throttle an agent until the next night, where the delta model's `−20` is instant. The sweep is the backstop, not the mechanism. Cadence and kill-switch: `AGENT_TRUST_RECOMPUTE_CRON` (default `0 3 * * *`) and `AGENT_TRUST_RECOMPUTE_ENABLED`.

⚠ **One writer at every hop, and `test:agent-trust`'s source scan is what keeps the shadow a shadow** — it asserts the worker never writes `cod.trust_score`. Do not "tidy" `setTrustScore` and `setTrustSignalsShadow` into one repository method: the two-method split is the seam the scan reads.

Consume the domain through the barrel (`src/modules/agents/index.ts`) — **except routes**, which the API layer imports directly from `routes/*`. Routers pull in `auth.middleware` → `auth.service` → the barrel; re-exporting routes from it closes a require cycle that crashes at boot with "AuthService is not a constructor".

**Eligibility** (`agent-eligibility.service.ts`) gates assignment on the agent: active · an **`active` contract** with the *dispatching* agency · online · tracking allowed · device location not disabled · under capacity. It reports **every** failed rule at once, never just the first. An agent may hold several active shipments — capacity bounds that, and counts across all agencies. Note the second rule is still **keyed `approved`** on the wire and reports `membership_not_approved`; that is the old vocabulary kept for clients, and what it tests is `findActive` — `paused` and `suspended` contracts fail it even though they still consume the pool. ⚠ KYC is **not** a rule here since 2026-09-27 — `kyc_not_verified` is gone from the reasons; KYC now refuses COD shipments only, in the `cod_exposure` contract gate below.

**Contract terms gate the SHIPMENT, and live elsewhere.** `evaluate(agentId, agencyId)` takes no shipment, so a rule that needs one cannot go there. `contract-coverage.service.ts` holds the two pure predicates — `contractCoversRegion` (against `order.delivery_address.components.region`) and `contractAllowsShipmentValue` — enforced in `AssignmentCandidateService.buildRanking` (the auto pool) and in `ShipmentAssignmentService.assertContractPolicy`, which runs on **all three** command paths: `offerToAgent`, `accept` and `reassign`. Gate the ranking but miss a command path and a manual assign silently bypasses the term, which is worse than not enforcing it — the rule would appear to work.

⚠ **Those rules are no longer inline in `assertContractPolicy`.** They live in
`shipment-assignment/domain/services/contract-policy.service.ts`, which evaluates all four
contract gates — active contract · coverage · value ceiling · **COD exposure** — *without
throwing*, and whose `assert` throws the first failure with the same codes, statuses and
`details` as before. `assertContractPolicy` is a one-line delegation now.

**The extraction was forced by a diagnostic, and the reason generalises.** Assignment is
gated by TWO families and only one was inspectable: `AgentEligibilityService` had
`/eligibility`, and the contract family had **no read surface at all**. So an agency refused
with `COD_AGENT_EXPOSURE_EXCEEDED` could see its own `contract.cod.threshold` on three admin
screens and could see **neither** the agent's actual exposure — which counts undelivered COD
packages, not just held cash, and spans **every agency the agent serves** — **nor** the
trust multiplier that had halved that threshold. Support had the wrong number in front of
them with no way to know it. `GET /api/internal/admin/agents/:agentId/assignability?agencyId=&shipmentId=`
(`AgentAssignabilityService`) composes both families and reports every gate with its
numbers; wi-admin delegates it as its **fourth** verdict read.

Two rules it establishes, and neither is optional:

- **A chain of throws can only report the FIRST refusal, and only as an exception.** That is
  the right shape for a gate and the wrong shape for an explanation — the same argument
  `AgentEligibilityService` already makes about reporting every failed rule at once. Any new
  gate belongs in the non-throwing evaluator, with `assert` as the thin throw over it.
- ⚠ **A drifted diagnostic does not fail, it LIES.** Nothing may re-derive one of these rules
  — not the diagnostic, not wi-admin, which could genuinely compute the cash half from
  fields it reads directly and would be wrong three ways (the trust thresholds are
  jovi-mall env config; exposure counts pending collections it has no read model for; the
  effective score is `trust_override ?? trust_score`). An operator believes a diagnostic and
  repeats it to an agency.

⚠ **The route is a SECOND router mounted at the same `/agents` prefix**
(`shipment-assignment/admin-assignability.routes.ts`), because its handler reaches into
cod/ and orders/ and declaring it in `agents/routes/` would close an import cycle — agents
is what shipment-assignment imports. Express tries routers at a shared prefix in order and
`/:agentId` never matches two segments, so nothing is shadowed. wi-admin's `test:agents`
cross-repo path scan reads **both** files; reading only the first is how that assertion
would silently stop covering a route.

**Everything unknown here FAILS OPEN.** Empty `coverage.regions` is the schema default on every contract ever written, so treating it as "covers nowhere" would make the whole roster undispatchable at once; a missing delivery region (orders predating the snapshot) and an uncomputable shipment value do the same. These are narrowing terms, not authorization — see the header of `contract-coverage.service.ts`.

**Writing coverage is the strict half, and that asymmetry is the design.** `coverage.regions` used to be free text; it is now **picked**, from the agency's country's region catalogue in `locations.json` — the same list the agency's own `coverage_areas` use on its location tab. `normalizeContractRegions` (third pure function in `contract-coverage.service.ts`) canonicalises every write and refuses anything that does not resolve to a region of that country: `"Extrême-Nord"` → `far_north`, `"Douala"` → `400 CONTRACT_COVERAGE_REGION_INVALID`. It runs through **one choke point**, `AgentContractService.normalizeCoverageTerms`, called on all six terms-write paths (both request paths, `updateTerms`→`counterTerms`, `counterTerms`, `proposeTermsChange`, `counterTermsProposalAs`) — a term is only as good as its weakest write path. Reading still fails open for the legacy free-text rows. The catalogue is the **country's**, deliberately not the agency's declared areas (an agency contracts agents for a region before it declares it); the agent side is given `agencyCountry` + `agencyCoverageAreas` on `AgentMembershipWithAgencyDto` so its picker can scope itself and mark what the agency actually serves.

**`remittance_terms` drives the COD late-deposit clock** via `nextRemittanceDueAt` (pure, UTC, `on_demand` ⇒ no deadline ever). `CodDepositDeadlineWorker` iterates **contracts, not cash accounts**: the agent's cash pot is global while the cadence is per-agency, so there is no single deadline to compare a pot against. The `late_deposit` flag is now per-contract while the trust penalty stays agent-global and applied once — four agencies must each learn they are owed, and the agent must not take four penalties for one bad week.

**Device location** is the one input jovi-mall cannot observe; it resolves via `IAgentDeviceLocationProvider` (`ports/device-location.port.ts`), swapped in `agent.bootstrap.ts`. The signal is tri-state and `null` (unknown) must never be coerced to `false` — that would make every agent ineligible the instant geo-tracker went down. Policy for unknown lives in `AGENT_CONFIG`, not in the rule.

**Tracking split:** jovi-mall owns whether tracking is *allowed*; geo-tracker owns *execution*. `agent.last_known_tracking_state` is a business mirror, stale by construction — never serve it as a live position, and no assignment rule reads it.

**The admin tracking flag now actually reaches geo-tracker (Phase 9).** `agent.tracking_allow_changed` was published from the day the flag existed and **nothing subscribed to it**, so disabling tracking refused new dispatch (`assertEligible`) and changed nothing else — the agent kept streaming and kept being broadcast. `setTrackingAllowed` now writes an `agent.tracking_allow_changed` outbox row carrying `trackingAllowed` and **no shipment verdicts** (it says nothing about any shipment), the dispatcher POSTs it to `/webhooks/node`, and geo-tracker suppresses the live position. ⚠ Since plan step 3.A.1 that write is **inside a transaction with the flag itself** — the method had none, and this is the one event with no reconciliation path on geo-tracker's side, so a row lost between the flag write and its enqueue meant an administrator was shown success while the agent went on broadcasting indefinitely. `TrackingAllowReconcileWorker` is the second line. **This changed the outbox event shape, so it was a two-repo change** — `webhook/domain/entity.go` gained `TrackingAllowed *bool` in the same commit. Note what it still does not do: `visible-agents` does not consult the flag, so a watcher is not revoked — they stay subscribed and receive nothing.

Because `assertEligible` requires tracking-allowed before dispatch, geo-tracker **refuses** an agent's attempt to switch Tracking Allow off while they hold an active shipment (it would strand a delivery assigned on that promise). Note what Tracking Allow is *for* on geo-tracker's side: it is the permission to read an agent's **live position at all** — including an agent with no shipment, which is exactly the read that finds the one nearest a pickup. It is not what starts a tracking session; only a shipment is.

**Migrations here were for LEGACY data, and D-5 says there is none — so the last one is gone.** `migrate:agent-memberships` carried a pre-refactor `DeliveryAgent.agency_id` into one contract row, and it was **deleted 2026-08-23** (Phase 6 Step 17) along with its npm binding and its `MIGRATIONS` row. It was not merely redundant: it wrote `status: 'approved'`, a literal retired from `ContractStatus` at the refactor, so its create would have thrown a Mongoose `ValidationError` and its idempotence filter could never have matched its own rows. Repairing it would have moved the checksum of an already-applied migration to fix a script whose only job is to carry rows D-5 says will never exist. Its `schema_migrations` row survives as history and is not reported. The **collection rename** (`agent_agency_memberships` → `agent_agency_contracts`) and the **`cod.outstanding_balance` backfill** were never written and are **closed as not applicable pre-production** — the code has been post-rename throughout, and the fix for the balance went into `seed:cod-shipments` rather than into a backfill of rows nobody is keeping. See `AGENT-CONTRACT-REFACTOR.md` § "Not built at all" item 4.

The orphaned `agent_invites` collection — nothing anywhere reads it — is dropped by `npm run migrate:drop-agent-invites`, a ledgered migration as of 2026-08-19 rather than the manual call this line used to describe. It is the only destructive one; read its `--dry-run` output before applying it anywhere you have not personally inspected.

### Base repository (`src/core/repositories/base.repository.ts`)
Generic `BaseRepository<TDoc, TDomain>` provides: `findOne`, `findById`, `paginate`, `create`, `softDelete`, `restore`, `hardDelete`. All queries automatically filter `deletedAt: null`. Pass a Mongoose `ClientSession` for transactional operations.

### Storage (`src/core/storage/`)
Factory + Strategy pattern. Active provider is selected via `STORAGE_PROVIDER` env var (`local` | `firebase` | `cloudinary`). Use `getStorageProvider()` singleton — never instantiate providers directly. Interface: `IStorageProvider` in `storage-provider.interface.ts`.

**Several storage trees are PRIVATE, and the classification is `core/storage/storage-trees.ts`** (ADR-A01 D-2) — `digital/`, `shipments/`, `cod-proofs/`, `kyc/`, `admin-identity/` and `ticket-attachments/` today. They are off `express.static`; every other tree is mounted, and the mount list is **derived** from that table so the two cannot drift. An **unknown tree is private** — `isPrivateStorageKey` fails closed, so a tree added next year is private until somebody classifies it, and `test:uploads` fails if any `folder:` literal is unclassified rather than letting its files 404 silently.

⚠ **This sentence said "Three storage trees" until 2026-09-14 and named three.** Two landed that day from separate pieces of work — `kyc/` (a vendor's, agency's or agent's identity documents) and `admin-identity/` (a staff member's) — so **re-read the table rather than this paragraph**; `test:uploads` pins the exact list and is what is authoritative. The two new ones are deliberately **separate trees** despite holding the same kind of document: one holds applicants, the other employees, and a retention or export policy written for either must not silently apply to both.

⚠ **Adding a private tree is a TWO-REPO change in the same commit.** wi-admin holds a verbatim copy of this map (`admin/src/infra/storage/storage-trees.ts`, BR-015 L-3) because it builds `FileDetail.url` itself, and its `test:files` diffs the two **in both directions**. A tree added here and not mirrored there fails that suite; the safe direction is the one it fails in, but only until somebody classifies a tree as public.

The enforcement is `toFileDetail`: a private key gets **`url: null`** and `access: 'authorized'`, and the bytes come from the owning entity's own route (`GET /api/digital/download/:token`, `GET /api/{agent,agency}/shipments/:id/delivery-proof/file`, `GET /api/{vendor,agency,agent}/kyc/documents/:fileId/content`, and — for an administrator, audited — wi-admin's `GET /api/v1/files/:fileId/content`). `url` is `string | null` rather than an authorized path **because a path is a string indistinguishable from a public URL** — clients would keep rendering it into nothing; the type change makes the compiler produce the migration list instead.

⚠ **A new storage provider can undo all of that without touching either file.** The rule lives in `toFileDetail` and the mount list, *not* in any provider, so an object-storage provider returning a public CDN URL silently republishes the private trees and no test fails. The reasoning is written at the provider switch in `storage.factory.ts`, where the next author will be standing.

⚠ **`storage/ticket-attachments/` has NO WRITER** and holds one legacy file. A ticket attachment today is an ordinary `by-type` upload landing in `documents/` or `images/` — **beside public product imagery** — and attached by id afterwards, so it cannot be made private by moving a tree. That half of D-2 is open and needs a dedicated ticket-attachment upload path.

⚠ **Step 7b added a SECOND writer of those trees and deliberately did NOT close that gap.**
`POST /api/internal/bot/files/inbound` takes a photo a customer sent in a chat and uploads it
`folder: 'by-type'`, exactly as `POST /api/files/upload` does. It could not do otherwise: the
whole point of the two-step design is that **intake does not know what the file is for** — a
customer photographs a damaged item before there is a ticket to put it on at least as often
as after, and the model decides afterwards by spending the handle. Naming the tree at intake
would mean claiming a purpose nobody has stated, and would put a purpose folder's access rule
on a file that may never become an attachment. So the number of chat-uploaded images sitting
beside product imagery now grows with traffic, which makes D-2's open half **larger, not
different** — and any fix has to move the file at ATTACH time rather than at upload time.

### Upload security (`src/core/uploads/`)

**Every upload path goes through `UploadIntakeService`, and `resolveVirusScanner()` is the only place a scanner is constructed.** Before Phase 4 the configuration named a provider and nothing read it: `UPLOAD_VIRUS_SCAN_PROVIDER` was parsed and never used, and each site hand-built a no-op — two `NoOpVirusScanner` definitions plus a `MockScanner` on the **digital-products** path, the tree whose bytes travel furthest. Nothing was scanned while the config said otherwise.

Three rules hold it together, and each exists because the obvious version failed:

- **The factory is the only door**, asserted by source scan. The reason this finding survived is that *a scanner which does nothing is indistinguishable from one that works* — same shape, same latency, same log line — so it can only be prevented structurally, never by testing the happy path.
- **A provider that cannot scan REFUSES, at boot.** `cloud`, a typo, and `mock` under `NODE_ENV=production` all throw `CONFIG_INVALID_UPLOAD_SCANNER` from `assertUploadScannerSafe()`, beside `assertSigningSecrets()`. `mock` is the fallback, so "forgot the variable in production" is the *default* misconfiguration and it does not start. `UPLOAD_VIRUS_SCAN_ENABLED=false` is logged rather than refused — that variable claims nothing, and the finding was about a config that *claimed* to scan.
- ⚠ **No config factory may write its own `virusScan` block.** All of them spread `resolveVirusScanConfig()`. Four used to hardcode `provider: 'mock'`, so only *one* of the wired sites actually scanned: in development the digital-products path stayed unscanned, and in production three paths threw on every upload — with the boot guard passing, because it checks the one config that was already right. `test:uploads` scans for a `provider:` literal.

**`ClamAVScanner` speaks `clamd` INSTREAM over a raw socket** (no dependency; `clamscan` shells out to binaries the runtime image lacks). One **whole-operation** deadline, deliberately not `socket.setTimeout` — an idle timeout restarts on every byte, so `blockOnFailure` never gets a verdict. ⚠ Its reply is **NUL-terminated with no newline**, so an anchored `/…FOUND$/m` matches nothing; that was a live bug every source scan passed, and `test:uploads` now pins the wire protocol against a fake daemon.

⚠ **The two policy-document endpoints used to bypass all of this** (`POST /api/{vendor,agency}/profile/policy-documents`), calling `storageProvider.put` directly with only a **client-claimed** MIME check. They go through `PolicyDocumentUploadService` now. **The trap that makes it non-trivial**: a `File` with no reference is *permanently deleted* by `LonelyFileDeletionService` (its clock falls back to `createdAt` for never-attached uploads), so the service writes a `file_reference` **at upload** — otherwise routing them through the pipeline would trade an unscanned upload for the loss of every vendor's policy PDFs. Accepted cost: an uploaded-but-never-submitted document is retained, a leak rather than a loss.

### Phone verification (`src/modules/phone-verification/`)

**There are TWO proofs of a phone number now, and the older one is the stronger.**

| Proof | Who it serves | What it is |
|---|---|---|
| WhatsApp **connection** (`POST /api/me/phone/confirm`) | customers | a message actually *arrived* from that number — beats any code we send ourselves |
| WhatsApp **OTP** (`POST /api/me/phone/verify/{request,confirm}`) | vendor · agency · agent · admin | a six-digit code we send and they type back |

The OTP exists because the dashboard roles **never register through the bot**. They have no
connection to check, so `phone_verified` could never become true for them — which is why it
sits `false` on role entities that have been trading for months. The customer path is
unchanged; this is additive.

Six things are load-bearing:

- ⚠ **The attempt limit IS the security, not the code length.** Five tries against 10⁶ is
  1-in-200,000 per issued code. Raising `PHONE_VERIFY_MAX_ATTEMPTS` to 50 makes it 1-in-20,000
  and looks like a usability tweak. Lengthening the code to compensate for a weak limit is the
  wrong trade — it degrades every honest retype and barely moves the attack.
- **The whole policy is PURE** (`domain/otp.ts`): expiry, exhaustion, the cooldown and the
  comparison all take `now` and their limits as arguments. That is why the *refusals* are
  asserted — a refusal needing Redis and a ten-minute wait to reproduce is one nobody tests.
  `crypto.randomInt` never `Math.random()`; `timingSafeEqual` never `===`. Both source-scanned.
- ⚠ **The resend cooldown is ACCOUNT-scoped, not number-scoped.** A number-scoped gate bounds
  nothing when the attacker chooses the number: one account could walk a list of strangers'
  phones at full speed, each a paid WhatsApp message the recipient reads as spam from us.
- ⚠ **The intent is stored WITH the code, never re-derived at confirm.** A pending phone change
  can be cancelled in the ten minutes between send and type; re-deriving would stamp the *old*
  number verified using a code that proved the *new* one.
- ⚠ **One owner for the write.** The coordinator calls `ContactChangeService.applyProvenPhone`
  — it does not touch `UserModel`. A second copy of the change mechanics is how the
  compare-and-set, the uniqueness re-check and the role-entity sync end up applied on one path
  and forgotten on the other, and the forgetful one is always the newer one. Source-scanned.
- **The confirm body is `.strict()` and takes only `code`.** The number is decided server-side
  when the code is minted. Accepting one here would let a caller prove control of number A and
  have number B marked verified.

✅ **The out-of-window TEMPLATE blocker is gone as of 2026-09-15.** Inside Meta's 24-hour window
the code goes as styled text; outside it, only an approved template may be sent, and the
AUTHENTICATION-category `wi_mall_phone_verification` is **APPROVED** on the WABA in `en` and `fr`.
It is generated with the rest by `scripts/generate-whatsapp-templates.ts`. The failure is still
loud (`PHONE_VERIFICATION_DELIVERY_FAILED`, naming both templates), never silent.

⛔ **THE PLATFORM STILL CANNOT SEND A SINGLE WHATSAPP MESSAGE, and this gate is ABOVE everything
else in this section.** A live send returned `(#131037) WhatsApp provided number needs display
name approval`; the sending number has `name_status: "NON_EXISTS"` — **no display name has ever
been submitted**. A free-form in-window text fails identically, *before* the window is checked.
So all three of business verification, template approval and the service window are necessary and
**none is sufficient**. It is an account action; no code in these repositories can affect it —
and it is **blocked until next month**, because `new_display_name` answers 403 / subcode 2593011,
*"you have exceeded the 10 display name changes allowed per month"*, with `name_status` still
`NON_EXISTS` and nothing pending. ⚠ **Check `GET /{phone_number_id}?fields=verified_name,name_status` before
diagnosing any delivery failure** — it presents as a template or window problem and is neither.

⚠ **This paragraph said the opposite until 2026-09-15, and that state lasted one day.** The WABA
held zero templates on 2026-09-13, 188 on 2026-09-14, and the OTP template was *uncreatable* in
between because Meta gates the AUTHENTICATION category behind business verification and the
owning business was `rejected`. It reached `verified` and the template was approved within
seconds, with **no code change** — the send path had always tried AUTHENTICATION first.
⛔ **The UTILITY fallback (`wi_mall_phone_verification_utility`) did not come back with it and
must never be resubmitted**: Meta rejected it for `INCORRECT_CATEGORY` on the *content*, which
the business verification does not affect. See `api-doc/notifications/whatsapp-templates.md`.

⚠ **`PHONE_VERIFY_TTL_SECONDS` is half a Meta-side value.** The approved template's footer and
its copy-code button both embed `code_expiration_minutes`, frozen at approval and not
overridable at send time, so lowering the TTL makes the message promise an expiry the code does
not have. The generator derives the submitted value from that variable and
`test:phone-verification` § 6c fails on a mismatch — but correcting an approved template means
resubmitting under a new name, exactly like the button host.

⚠ **Administrators cannot be served from here alone.** They hold no `users` row in this service
— they live in wi-admin's own database — so the admin case needs wi-admin to call an internal
endpoint on this side. ✅ **That endpoint IS built** (this line said "not built" until
2026-09-15): `POST /api/internal/admin/phone-verification/{request,confirm}`, behind
`requireAdminCaller`, mounted from `internal-admin.routes.ts`. This service **sends and judges
the OTP and writes nothing** — it holds no administrator row; wi-admin stamps its own
`admin_accounts`. The subject is namespaced `admin:<id>` so it cannot collide with a `users._id`.

⚠ It shares `LOGIN_CODE_DB` (14) behind a `phoneverify:` prefix. A concession, not the rule —
the 5–15 index budget is full. Both halves hold short-lived credentials with the same blast
radius, so a flush is equally (in)convenient for each.

Covered by `npm run test:phone-verification` (**119** on 2026-09-15, no DB, no Redis, no network
— it said 73 for as long as that was wrong by 46). ⚠ Re-measure rather than trusting the number.

### The mail provider chain (`src/modules/mail/`)

Same factory + strategy + singleton shape as storage and geocoding. `MAIL_PROVIDER` selects
`console` (the default — prints and delivers nothing) · `smtp` · `brevo` · `resend` · or —
**the intended production setting** — `chain`.

**`chain` exists because the ceiling is measured in HUNDREDS PER DAY, not thousands.** Brevo's
free tier is **300/day**; Resend's is **100/day and 3 000/month**. Four notification stacks send
on every order, shipment transition, booking and password reset, so picking one provider just
moves the ceiling. The chain adds the allowances together — `MAIL_PROVIDER_CHAIN`, default
`brevo,resend,smtp` — and each position is a decision: Brevo first because its daily bucket is
the largest, Resend second because it reports *which* window it exhausted, **SMTP last** because
the relay behind it is typically a personal mailbox whose limits are enforced by *silently
dropping mail* rather than by an error a chain can read. A provider whose ceiling cannot be
observed is the wrong one to spend first.

**The adapters own the vendor vocabulary; the chain owns none of it.** Every refusal is mapped
onto one of six verdicts (`domain/mail-failure.ts`) and the chain switches on `error.code`, the
mechanism `ChainedGeocodingProvider` already uses. That indirection is not ceremony — **the two
providers disagree about statuses for the same condition, in both directions**:

| Condition | Brevo | Resend |
|---|---|---|
| allowance spent | `402`, **or `not_enough_credits` at 400** | `429 daily_quota_exceeded` / `429 monthly_quota_exceeded` / `403 email_above_quota` |
| too fast right now | `429` (its cap is 1 000 **rps** — nothing this platform reaches) | `429 rate_limit_exceeded` |
| bad credential | `401`, `permission_denied`, `account_under_validation` | `401 missing_api_key`, `403 suspended_api_key` |
| unverified sender domain | a DMARC/DNS error | **`403 validation_error`** |

Read that table before touching either adapter. A chain switching on HTTP status would latch
Brevo's rate limit until midnight *and* treat Resend's exhausted month as a five-minute blip —
wrong in both directions, in the expensive direction each time. `test:mail-chain` pins every row.

Six things are load-bearing:

- ⭐ **A latch may NEVER be the reason a message is not sent.** A provider that reports
  exhaustion is latched (`domain/mail-latch.ts`) so the chain stops spending round trips to be
  told the same thing — thousands a day against a 300 cap. But a latch is a *guess* about a
  counter on somebody else's server, so once the unlatched providers are exhausted the chain
  **tries the latched ones anyway**, in order. Dropping a password reset to save one API call is
  not a trade this platform makes. `mail.chain.ts` builds one ordered list rather than two passes
  precisely so that rule cannot be deleted by somebody tidying a nested retry away.
- **The latch releases at a CALENDAR boundary, not `now + 24h`** (`domain/quota-window.ts`, pure).
  An allowance exhausted at 23:50 comes back ten minutes later; a fixed duration would hold the
  primary out for almost a second full day. `MAIL_QUOTA_RESET_PERIOD` (default `daily`, because
  Brevo's free tier is daily and Brevo is the one that does not say) and
  `MAIL_QUOTA_RESET_TIMEZONE` (default **UTC, not `Africa/Douala`** — the day being modelled is
  the *provider's* accounting day). ⚠ Resend's own verdict **overrides** the configured period,
  which is why it needs none.
- **A rate limit and an outage get a short cooldown instead** (`MAIL_QUOTA_COOLDOWN_MS`, 5 min).
  Two different things get called "we hit the limit" and treating them alike is wrong both ways.
- ⚠ **An auth failure fails over and is deliberately NEVER latched.** This is the one place this
  chain diverges from the geocoding one, which refuses to fail over on a 401 so a rejected key
  surfaces. That argument does not survive the change of subject: a failed lookup costs an
  address, a failed send costs somebody their password reset and they cannot tell a broken
  platform from one ignoring them. So the chain moves on — **and refuses to go quiet**: no latch
  means every subsequent send re-tries the misconfigured provider, logs at `error`, and
  increments `jovimall_mail_sends_total{outcome="auth_failed"}`. Loud costs one round trip per
  send; silent costs a deployment running on half its capacity for months.
- ⚠ **`console` can never be a chain member**, and the factory drops it with a warning. It cannot
  fail, so it would absorb every message the real providers refused and report success — the
  exact silent non-delivery this module was built to end. It is appended **only** when the chain
  would otherwise be empty (no keys at all), which keeps a laptop working and says so loudly.
  This is where the module deliberately departs from `buildChain` in the geocoding factory, where
  keyless Nominatim *is* always appended: Nominatim genuinely resolves addresses.
- ⚠ **`MailService` reaches the provider through `getMailProvider()` on every call, never a
  field.** The latch is per-process in-memory state, so it is only shared if the chain holding it
  is. `new MailService()` appears at **eight** call sites — four notification handlers, auth,
  password reset, contact change, admin credential delivery — and before this each built its own
  provider, which would have meant Brevo's exhaustion being re-discovered eight times over, once
  per subsystem, on every send. No behavioural test can see that; `test:mail-chain`'s source scan
  can.

**Why the latch is in-process rather than Redis or Mongo, stated because both look better than
they are.** Redis would converge across instances — but the logical-database budget is full (5–15,
eleven slots, two already doubled up behind key prefixes). Mongo would survive a restart and show
on the ops surface — at the cost of a read on the send path and, decisively, **a latch an operator
who has just upgraded their Brevo plan cannot clear**. What losing the state actually costs is
*one wasted API call per provider per restart*. That is the whole downside, and it is the argument.

**The operations surface reports it, and that is half the feature.** A message delivered by the
reserve after the primary refused it looks identical to an ordinary send from every other angle.
`/system/integrations` (key still **`smtp`** — a wire value wi-admin proxies and `?probe=smtp`
selects, so it was left alone; the label carries the truth) reports the chain **as built**, which
member keys are set, and any live latch with its reason and release time.
`jovimall_mail_sends_total{provider,outcome}` is the metric — 4 × 7 = 28 series, bounded.
⚠ `configured` used to be `MAIL_PROVIDER !== 'console' && SMTP_HOST`, which became **wrong** the
moment a non-SMTP provider existed: a deployment sending everything through Brevo with no relay
would have shown red while working perfectly.

Covered by `npm run test:mail-chain` (110, no DB, no network),
`npm run test:mail-templates` (92, no DB) and `npm run verify:mail-providers` (NEEDS keys;
sending is opt-in via `-- --send=<address>`). Contract for operators is `.env.example` § 10.

**The BODIES are a design system now, not seven hand-rolled pages** (`templates/partials/`).
Three partials — `mail-head`, `mail-foot`, `mail-button` — carry the chrome, registered once on
the global `handlebars` module by `ensurePartialsRegistered()`. Four rules, each because the
web-HTML instinct is wrong here: **tables, not divs** (Outlook renders with Word's engine — no
float, no flexbox); **inline styles are the baseline and `<style>` is progressive enhancement**
(Gmail strips it in several contexts); **the button is a table cell with a background**, since
Outlook ignores padding and border-radius on an inline `<a>` and the common styled-anchor form
renders there as bare coloured text; and every template sets a **preheader**, or the client
previews whatever text comes first.

**Brand is INJECTED, never passed** (`domain/mail-brand.ts`, merged *under* the caller's
variables). There are eight `send()` call sites and Handlebars renders an unknown variable as
the empty string — so a forgotten `brandName` produces "Welcome to ." and a forgotten
`brandColor` produces `background:;`, a button with no colour. `test:mail-templates` asserts
both by rendering and scanning the output. `BRAND_NAME` · `BRAND_COLOR` · `BRAND_LOGO_URL`
(unset ⇒ a typographic wordmark, which cannot fail to load) · `MAIL_SUPPORT_EMAIL`.

⛔ **`customer-notification.hbs` DID NOT EXIST**, and nothing could see it. The handler has
asked for it by name since the customer stack shipped, so every customer email notification
threw `MAIL_TEMPLATE_NOT_FOUND` on a best-effort path — logged, dropped, customer never
emailed. A template name is a **string**: no compiler, linter or type-checker relates it to a
file, and the four stacks are near-identical so a reviewer's eye slides over the missing one.
`test:mail-templates` § 1 now diffs every `template: '<name>'` literal in `src/` against the
directory **in both directions** — a missing template is a dead channel, an orphan is dead
weight nobody dares delete. `welcome.hbs` is the one documented orphan (`KNOWN_UNWIRED`): it is
written and styled but sent by nothing, deliberately, because registration already sends the
verification email and a welcome beside it is a second message in the same minute saying less.

✅ **Live-verified 2026-09-14** on `wi-mall.com`: Brevo (free, 300/day) and Resend
(`eu-west-1`, domain verified) both authenticate and both accepted a real message — Brevo from
`support@wi-mall.com`, Resend from `info@wi-mall.com` — and the chain delivered a templated
message end to end. Failover was proven with a real 401 rather than a fake.

⚠ **Two findings from that first live run, and neither was visible offline.** The Gmail relay
in `SMTP_*` answers `535-5.7.8 Username and Password not accepted` — the App Password is revoked
— so **`MAIL_PROVIDER=smtp` had been delivering nothing at all**, which is what "we can't send
email notifications" turned out to mean. And `MAIL_PROVIDER_CHAIN` had been set to `chain`, a
value that is the *mode* and not a provider name; `config/env.ts` refuses the boot on it by
design, which is the "a misspelt name is fatal" rule doing its job rather than a bug.

✅ **Live-verified 2026-09-14** on `wi-mall.com`: Brevo (free, 300/day) and Resend
(`eu-west-1`, domain verified) both authenticate and both accepted a real message — Brevo from
`support@wi-mall.com`, Resend from `info@wi-mall.com` — and the chain delivered a templated
message end to end. Failover was proven with a real 401 rather than a fake.

⚠ **Two findings from that first live run, and neither was visible offline.** The Gmail relay
in `SMTP_*` answers `535-5.7.8 Username and Password not accepted` — the App Password is revoked
— so **`MAIL_PROVIDER=smtp` had been delivering nothing at all**, which is what "we can't send
email notifications" turned out to mean. And `MAIL_PROVIDER_CHAIN` had been set to `chain`, a
value that is the *mode* and not a provider name; `config/env.ts` refuses the boot on it by
design, which is the "a misspelt name is fatal" rule doing its job rather than a bug.

### Geocoding & geospatial addresses (`src/core/geocoding/` + `src/core/types/geo-address.types.ts`)
Same factory + strategy + singleton shape as storage. Active provider is `GEO_PROVIDER`: `nominatim` (the keyless default), `mapbox`, `geoapify`, `locationiq`, or — **the intended production setting** — `chain`. `google | here` are named seams with no adapter and the factory throws `GEO_PROVIDER_NOT_CONFIGURED` for them, so what is missing stays visible.

**`chain` is a failover order, not a provider** (ADR-A04 **D-3**, answering O-5). Every provider with a usable free tier caps out in the low thousands of calls a day, so picking one just moves the ceiling; the chain **adds the allowances together** — default `GEO_PROVIDER_CHAIN=mapbox,locationiq,geoapify`, with keyless Nominatim always appended last. A link with no key is skipped, so a deployment without `GEO_MAPBOX_TOKEN` runs the previous `locationiq,geoapify` order unchanged. Five rules:

- ⚠ **Mapbox went FIRST on 2026-10-18 by owner decision, and `GEO_MAPBOX_PERMANENT` is a LICENCE switch** (`providers/mapbox.provider.ts`, Geocoding v6). Mapbox's terms forbid caching or storing *temporary* results (free, 100k/month), and this platform does both — the Redis result cache and the picked candidate on every order and saved address. So `permanent=true` is the default: billed from the first request (~US$5 / 1 000 at the time of writing) and refused with a **403** unless the account has a card on file — and a 403 is `GEO_SEARCH_FAILED`, which the chain does **not** fall over on, so a card-less account breaks address search rather than degrading. Setting it `false` is a boot warning, never silent. ⚠ A query past v6's 256-char / 20-word limit is answered `[]` **locally**, not sent: a 422 would be `GEO_SEARCH_FAILED` too, and long landmark-style Cameroonian addresses that LocationIQ resolves would start failing outright. ⛔ **Mapbox answers ONLY at address / street / neighbourhood / locality level** (`SPECIFIC_FEATURE_TYPES`) — a city answer is "no match" — because its first live result for a Douala street was the Douala centroid, which the chain would never have corrected. **Measured 2026-10-18: Mapbox has nothing finer than a city anywhere in Cameroon**, so in this market every lookup costs a Mapbox call and falls through to LocationIQ. Do not remove the filter to "get Mapbox results back" — the results it would bring back are city centroids stored as delivery addresses.
- **Order is load-bearing, and it is chosen on RELEVANCE rather than on rate limits.** Behind Mapbox: `locationiq,geoapify`. The rate-limit argument says the opposite (Geoapify: 5 rps, *soft*; LocationIQ: 2 rps, *hard*) and it is aimed at the wrong failure: **the chain only consults the next provider when the first returns NOTHING**, so a confidently-wrong first answer is never corrected while a 429 always is. The failover absorbs the rate limit; nothing absorbs bad relevance. Measured on six real Cameroonian addresses (2026-08-23): LocationIQ's top result was within 10 km **6/6**, Geoapify **5/6** — and its miss returned *"Akwa, Akonolinga"* **267 km** away, ranking the exact street match third at `confidence: 0`. That is a ranking defect with no adapter-side fix; sorting by the provider's own confidence makes it worse. Accepted cost: more 429s on the front line, absorbed by the failover and by the cache.
- **It falls over on a 429/outage AND on an empty result** — coverage genuinely differs on Cameroonian addresses. It does **not** fall over on `GEO_SEARCH_FAILED`: a malformed query is malformed everywhere, and a **401** must surface rather than be papered over by the reserve. Every provider failing re-throws; a 429 *then* an honest miss is a **miss**.
- ⚠ **The chain is never stored.** `GEO_PROVIDERS` has `locationiq` and deliberately no `'chain'` — that value is persisted on every `GeoAddress.provider` and must name the *service* that resolved it, or `provider_place_id` stops being resolvable. Candidates pass through the chain untouched.

**Provider text is HTML-DECODED on the way out, and that is not cosmetic** (`geocoding.sanitize.ts`, 2026-08-26). Providers HTML-escape their strings because the data comes from OpenStreetMap, so a real LocationIQ result reads `École Bilingue la Pouponnière d&apos;AKWA, …`. Untouched, that entity reached a chat window, a delivery label and the stored `order.delivery_address.formatted_address` **as literal text** — not a rendering bug a frontend can fix, because the entity is in the stored value. Four properties:

- **It wraps `createGeocodingProvider`'s return**, so every adapter is covered and so is a fourth written next year, whose author need not know the file exists. Same "the factory is the only door" argument as `resolveVirusScanner`. `test:geocoding-sanitize` asserts the wrap by source scan, because no behavioural test can observe an adapter that does not exist yet.
- ⚠ **It sits INSIDE the cache**, so Redis stores decoded values and the work happens once rather than on every read. Do not move it outside — and do not wrap a second time, which would decode twice.
- ⚠ **One regex pass, and the single pass IS the protection.** `&amp;apos;` must stay `&apos;` and never become `'`; a loop, or decoding `&amp;` separately, is the classic double-unescape bug. `String.replace` does not rescan its replacements.
- ⚠ **`provider_place_id` is deliberately NOT decoded.** It is an opaque handle that must round-trip byte-identically or a stored address stops being re-resolvable; an `&` inside one is data, not markup.

⚠ **The cache key version moved `v1 → v2` in the same change**, and the rule on `KEY_VERSION` was widened from "the SHAPE of a cached value" to shape **or content rules**. Nothing about the shape changed here — only the content — so a reader applying the old rule literally would have left it alone and shipped a fix that appeared not to work for 24 hours on exactly the most-searched addresses.
- **A missing key skips its provider with a warning; a misspelt name is fatal.** The first lets one setting serve a keyless laptop and a two-key production host; the second stops a deployment running on its fallback while believing it runs on its primary.

✅ **Both adapters are live-verified** — `npm run verify:geocoding-providers` **28/0**, 2026-08-23: field mapping, the components the platform branches on, the `[lng, lat]` **order** (a swapped pair puts Douala in the Gulf of Guinea, and both halves stay plausible numbers), reverse, and that a no-match returns `[]` rather than throwing (Geoapify signals it with an empty `FeatureCollection`, LocationIQ with a **404**). ⚠ It asserts the **mapping** and only *reports* the **ranking** — pinning somebody else's relevance would make the suite fail on their release, and the printed top-result distance is the number that decides the chain order. It **skips green** without a key and says so loudly. `npm run test:geocoding-chain` (25, no DB, no network) covers the failover rules against fakes, because a real 429 cannot be produced without burning a day's quota. Use `getGeocodingProvider()`; the interface is `IGeocodingProvider` (`search` + `reverse`). **No business logic ever branches on the provider.** The HTTP surface is `src/modules/geo/` → `GET /api/geo/search` + `GET /api/geo/reverse` (any signed-in role), backing a Maps-style "type → search → select → store" flow.

The stored value object is **`GeoAddress`** (`geo-address.types.ts`): `formatted_address` + `coordinates` (GeoJSON `[lng,lat]`) + `provider` + `provider_place_id` + structured `components` (city/region/country/postal…) + `raw_input`. It is embedded at all five address sites — customer `saved_addresses[].geo`, vendor `business_addresses[].geo`, agency `headquarters_addresses[].geo`, the order pickup snapshot (`items[].delivery.pickup_location.address_snapshot.geo`), and the order **drop-off** (`order.delivery_address`, snapshotted at checkout). Adoption is **additive**: legacy loose fields are kept and geo is optional at the schema level, enforced on write by the Zod validators; use `toGeoAddress` / `withGeoAddress` (`geo-address.types.ts`) to normalise a validated candidate before persisting. A `2dsphere` index sits on every `…geo.coordinates`. Full contract: `api-doc/geo/README.md`.

Geocoding lives in jovi-mall by the governing rule: an address is order/profile-model data, and jovi-mall owns that — geo-tracker owns live positions and road networks, not address resolution. The order's durable geocoded drop-off is **available to geo-tracker routing** but was a **data-only** change: no outbox event shape changed, so geo-tracker code is untouched.

### Pickup locations, and which agency depot (`agency_address_id`)

A physical product's `delivery.pickup_location` is `{ source, vendor_address_id, agency_address_id }`, and **exactly one id is meaningful per source** — `mergeDeliveryConfig` normalises the other to null rather than trusting the caller, so a stale id can't resurface if the source is flipped back.

The two sources snapshot **different amounts** onto the order at checkout, and the asymmetry is the design:

| | `vendor_address` | `agency_storage` |
|---|---|---|
| snapshotted onto the order | the whole address (`address_snapshot`) | only the **choice** (`agency_address_id`) |
| address resolved | frozen at checkout | **live**, every read |
| why | it is the vendor's record of a place they chose per product; history must not re-point when they edit their profile | the depot's address is the *agency's* record — an agent must be driven to where it is now, so a corrected typo fixes every in-flight shipment |

**`agency_address_id: null` means the agency's PRIMARY depot** (`headquarters_addresses[0]`), and that is a real steady state, not a missing value: it keeps tracking the primary if the agency reorders. Three populations rely on it — every product predating the depot picker, every auto-derived one (`PickupLocationResolver` deliberately never picks a depot, even when the agency has exactly one), and any product whose depot the agency later deleted. Consequently **activation can never fail over a depot**, and no backfill was needed.

**`resolveHqAddress` (`magazin/domain/hq-address.resolver.ts`) is the only place that fallback lives.** Four readers route an agent off it — `ShipmentService._resolvePickupEntries` + the detail builder, `AssignmentCandidateService.resolvePickupLocation`, and `HandoverPickupService.fromAgencyBusiness` — and they resolve **per item**, not per shipment, because two items can name two depots of one agency (the pickup dedupe then correctly reports two stops). `MagazinRepository.findHqAddressListsByAgencyIds` returns the whole list for the batch paths; it replaced the old index-0 method rather than sitting beside it, so nothing can keep resolving the primary by accident.

**HQ subdocument `_id`s are now a durable reference, and the magazin PATCH is a full-array replace.** `MagazinHeadquartersAddressSchema` accepts an optional `id` that clients echo back; `toPersistableHeadquarters` sets `_id` from it, and falls back to a **one-to-one consuming** content match (`address_description` + `geoAddressEquals`) for clients that don't. An `id` not on the caller's own magazin is `409 MAGAZIN_CONFLICT` — same remedy as a version miss. Both write paths (`PATCH /api/agency/magazin` and onboarding Step 1) must pass the **raw** `headquarters_addresses` for preservation, never the country-gated `existingHq`, or a country change re-mints every `_id` and orphans every product pointing at one.

`PickupLocationValidationService` takes depot **ids** (`string[] | null`) as a required 4th parameter rather than the magazin document — it stays repository-free, and required-not-optional so a new call site must decide instead of silently skipping the check. Both call sites load the list only when a depot was actually named. The vendor-facing picker is `GET /api/vendor/delivery-agencies/:agencyId/locations` (connection-gated) — the one place the "only the primary HQ is exposed" rule in `VendorAgencyMapper.toListItemDto` is narrowly reversed.

Covered DB-free by `npm run test:pickup-depot`.

### Agency inventory (`src/modules/inventory/`)

`agency_stock_levels` — `(agency_id, location_id, vendor_id, product_id, variant_id)` + `quantity_on_hand` / `quantity_reserved` — is the platform's only record of **what an agency warehouses**. Before it, `agency_storage` was a routing flag carrying no quantity and `ProductVariant.stock` was one global scalar with no location dimension. `GET /api/agency/inventory` + `/:id` read it.

**A row is DERIVED until somebody counts it, and the wire says which** (`countsAreDerived` + per-row `source: 'derived' | 'counted'`). `AgencyInventoryReconciler` builds the roster from products whose pickup is `agency_storage` and whose effective agency is this one, one row per active variant, with quantities of **0**. Do not seed those from `variant.stock` — that is the vendor's global number across every channel, and copying it per depot manufactures precision nobody can verify. Reconciliation is **mark-and-sweep** (one shared `last_reconciled_at`, then retire older `derived` rows); `source: 'counted'` rows are **never** swept, because once a row asserts goods are physically present a config change must not silently delete it.

**Counted quantities are real since Phase 6 Step 14 (D-6), and intake is what creates them.** A row becomes `counted` on its first `receipt` or `count_adjustment` — never automatically — and from then on the order path projects onto it and the storage statement bills against it. Four rules hold the design together:

- **`AgencyStockMovementRepository` is the only writer of the two counters**, and it writes the counter and its ledger row in one transaction, so `quantity_on_hand === Σ on_hand_delta` is true by construction. The reconcile worker checks it anyway and repairs the counter *to* the ledger (never the reverse, and never against `variant.stock` — P-14's lesson: assert the invariant the application maintains, not a re-derivation from another collection). `setCounters` is the single documented exception and exists only for that repair.
- **The non-negative rule is ASYMMETRIC.** An agency movement that would drive a counter below zero is refused (`422 INVENTORY_INSUFFICIENT_STOCK`); a system movement is not. If the shelf record says 0 and an order sells one, refusing would fail a checkout over bookkeeping and clamping would break the invariant above — a negative balance is the variance an agency settles with `POST /:id/count`. That is why the model carries **no `min: 0`**.
- **The projection touches COUNTED rows only, and never throws at its caller.** `AgencyStockProjectionService` hangs off `OrderStockService`'s four existing moments (reserve · commit · release · restock) and skips every row nobody has counted — D-6 says the platform claims nothing about those. Each write is idempotent on the reservation id `OrderStockService` already derives, so a retried payment webhook cannot sell one shelf twice.
- **The reconciler is a WORKER now** (`AgencyInventoryReconcileWorker`, 15-minutely), not a read-path debounce. It also walks the movement ledger, which is not work to hang off a page load — and an agency nobody is looking at is exactly the one whose drift wants finding.

⚠ **`countsAreDerived` is computed, not a literal.** It is true only when *every* row in the response is uncounted, so a mixed page reports `false` while uncounted rows are still on it — the per-row `source` is the precise answer. It used to be the hardcoded `true`, which was honest while nothing could count.

**`resolveStockLocationId` is not `resolveHqAddress`, and the difference is the whole design.** Both send a product naming no depot to the primary, and a product naming a live depot to that depot. They diverge on a **dangling** id: routing falls back to the primary (an agent must be sent *somewhere*), inventory records **`location_id: null`** and the screen surfaces it as unassigned. Falling back would move goods between buildings on paper. Never call the routing resolver from the inventory module.

**Deleting a depot that holds stock is refused** — `409 MAGAZIN_LOCATION_IN_USE` on both magazin write paths (`MagazinProfileService.updateMagazin`, `AgencyProfileService.persistLogisticsToMagazin`). Removals are diffed against the array `toPersistableHeadquarters` is about to persist, **not** the request: an entry that omitted its `id` may still have kept one by content match, and diffing the raw payload would 409 every save from a client that hasn't shipped the id echo. **"Holds stock" is QUANTITY** (`quantity_on_hand !== 0 || quantity_reserved !== 0`) since Step 14; it tested row *existence* while every quantity was 0, and leaving it there once counts are real would mean an agency could never close a depot it had emptied. Configured-but-uncounted rows no longer block a removal — they land as **unassigned** on the next reconcile, which is what that state is for. The guard is check-then-write (`updateByAgencyId` is not session-aware); the `version` CAS narrows the race.

**Re-pointing a product while its shelves hold counted stock is refused too** — `409 INVENTORY_DEPOT_CHANGE_HOLDS_STOCK` on `changeDepot`. Moving goods is `POST /api/agency/inventory/:id/transfers`, which writes a `transfer_out`/`transfer_in` pair in one transaction; `changeDepot` stays a change of *arrangement*. Letting a config edit move goods on paper is the exact failure `resolveStockLocationId` exists to prevent, one level up.

**`IShipmentItem.variant_id` exists now and is nullable forever.** Stock lives on the variant, so a delivered shipment previously could not say which variant left. Written at all three construction sites (checkout + both reassignment branches). Nullable because legacy shipments have none and `addItem` uses a raw `$push` no default reaches — readers treat null as "legacy, join `order_item_id` against the order", which is what they already do for title/sku. `sku` is deliberately **not** denormalized: `CashCollectionService.computeExpectedAmount` hard-throws on a missing order-item join where ~14 other readers tolerate it, and a second source of truth would change that failure behaviour for money code.

Covered DB-free by `npm run test:agency-inventory` (99). Contracts in
`api-doc/agency/inventory.md` and `api-doc/agency/storage-invoices.md`.

**The agency now WRITES, and three of the four writes are one-sided on purpose.** Phase 1
was read-only; `src/modules/inventory/services/agency-stored-product.service.ts` adds
`PATCH /products/:productId/depot` + `POST /products/:productId/{suspend,unsuspend}`, all
keyed on the **product** (the depot lives once on `product.delivery.pickup_location`;
suspension is a product status) and all authorised by the same predicate —
`findRowsForAgencyAndProduct` returning rows. That predicate *is* the storage arrangement,
it avoids a cross-vendor product query, and it yields the `vendorId` each write needs to
stay vendor-scoped. Depot changes go through `mergeDeliveryConfig` and force a reconcile so
the row moves before the next read; they apply with **no vendor confirmation**, because the
depot's address is already the agency's own record (the same reason checkout snapshots only
the depot *choice* for `agency_storage`).

**Suspension reuses `Product.status = 'suspended'` with a fourth reason,
`agency_storage_suspended`.** Two properties keep it from colliding with the
delivery-agency cascade, and both are load-bearing: `DELIVERY_AGENCY_REASONS` is a closed
list that excludes it (so a restore sweep can never lift an agency's leverage — **do not
widen it**), and `suspendVendorPhysicalProducts` only touches `active` products (so the
cascade skips an already-suspended one, and the agency's later unsuspend re-runs the gate
and correctly refuses).

**There are now FOUR disjoint reason sets, and none may absorb another's members.** Vendor
management added `vendor_suspended` (the vendor-level cascade — a system act, reversed by
reinstating the vendor) and `platform_oversight` (one listing removed by an administrator —
a *human* act, so nothing automatic clears it, **including the vendor restore**). That last
exclusion is the point: suspending and reinstating a vendor must not silently republish a
counterfeit listing somebody took down on its merits. `ProductPlatformSuspensionService`
owns both, mirrors `ProductDeliveryAgencySuspensionService` including its `restoreEligible`
re-validation, and covers **every product type** rather than physical only — a suspension
that left the downloads and the bookable services selling would not be one.

The `enum` on `suspension.reason` is now spread from `PRODUCT_SUSPENSION_REASONS` rather
than hand-maintained beside the union — the same rule the notification stacks follow, for
the same reason.

**`ProductStatusValidationService` now blocks activation while the VENDOR is suspended**
(`CATALOG_PRODUCT_VENDOR_SUSPENDED`), as a product-level check that applies to every type.
That is not belt-and-braces: the vendor cascade takes listings down, but three *other*
paths put them back — the delivery-agency cascade, the agency-storage unsuspend, and the
vendor's own activation — and an agency problem resolved while a vendor is suspended would
otherwise walk their catalogue back onto the storefront. Putting the rule in the one
function that answers "may this be on sale" closes all of them at once, and closes the ones
added later by construction. Unsuspend is the one place a 422 carries the whole blocker
checklist (`INVENTORY_PRODUCT_UNSUSPEND_BLOCKED` + `details.blockers`) rather than silently
skipping, because it is an explicit human action. `findAgencyStoredVariants` was widened to
keep `agency_storage_suspended` rows — otherwise suspending a product deletes the row its
own unsuspend button lives on.

**The storage fee is RECORDED and still never charged (D-7).** `storage-fee.calculator.ts`
is pure and quotes `monthly_storage_fee_per_sku × quantity`; `AgencyStorageInvoiceWorker`
turns those quotes into a monthly per-(agency, vendor) statement on `agency_storage_invoices`,
readable from both sides and settleable by the agency. **No money moves** — no earnings entry,
no wallet debit, no payout, and `EarningsQuoteService` still excludes the fee from every
per-order split. `test:agency-inventory` scans the module for exactly that.

⚠ **The quantity it bills is `quantity_on_hand`, and it used to be the catalogue number.**
Rent is owed on what is physically on a shelf, and since Step 14 the platform knows that.
The consequence is visible and deliberate: an agency that has recorded no intake is billed
**0**, and the quote says which case it is in (`storageFee.quantityBasis`) so a screen can
distinguish "not counted yet" from "nothing owed". `catalogStock` stays on the wire as the
vendor's agreed number, and the two are allowed to disagree.

Size still does not price anything: dimensions and volume are surfaced so an agency can
sanity-check a flat rate against what it is shelving, and a client must not multiply by them.

### Per-shipment delivery-fee proposals (`src/modules/delivery-fee-proposals/`) — 2026-10-02

The agency (or the agent holding the accepted offer, if `assignment_settings.agents_can_propose_delivery_fee`)
proposes a different fee for ONE shipment; the vendor approves or rejects. Window `assigned` /
`handing_over`; one pending (shipment pointer `pending_delivery_fee_proposal_id`, claimed by CAS,
plus a partial unique index); two non-withdrawn max; ceiling is `vendorNet > 0` on the split's
unit — the 30% cap does NOT apply. Pure rules: `domain/delivery-fee-proposal.rules.ts`
(`test:delivery-fee-proposals`). Four things are load-bearing:

- **The approved fee lives on `shipment.delivery_fee_override` and is read FIRST by
  `EarningsQuoteService.computeShipmentDeliveryFee`** — the one function every split and quote
  calls, so COD, unsplit prepaid, the agent's and the agency's quotes all follow it without
  call-site edits.
- **An already-split prepaid order is re-priced IN PLACE** (`planFeeApplication`): snapshot
  rewritten, the vendor's held `('order', vendor)` allocation CAS-adjusted by `snapshot − newFee`,
  pending balance moved + a `delivery_fee_adjustment` ledger row, all in the approval's
  transaction. Not an adjusting row: allocations cannot be negative, and a new source type would
  have to be swept by `onOrderCompleted`. A non-`held` allocation refuses (409).
- **Pickup is blocked in the SHARED transition core** — pre-check plus
  `requireNoPendingDeliveryFeeProposal` in `applyStatusChangeIfCurrent`'s filter.
- **The shipment moving on closes the proposal**: `reject` (decline) withdraws it and cancels a
  bound agent's pending COD code; `reassignAgent` / `releaseForAgentCancel` withdraw the detached
  agent's own proposal — all inside their transactions.

**Notified since 2026-10-02** (vendor: received / edited / withdrawn; agency: approved /
rejected / agent_proposed / agent_edited; agent: its own proposal's approved / rejected /
edited-by-agency / system-withdrawn). ⚠ `withdrawPendingInSession` emits nothing — it runs
inside the caller's transaction — so `ShipmentService` publishes `delivery_fee_proposal.withdrawn`
(`withdrawnBy: 'system'`) post-commit at its three call sites. Record:
`api-doc/FRONTEND-CHANGELOG-cod-fee-notifications.md`.
Indexes: `npm run migrate:delivery-fee-proposal-indexes`. Contract:
`api-doc/FRONTEND-CHANGELOG-delivery-fee-proposals.md`.

**Since 2026-10-14 the PAYER proposes too, and the agency answers** (`docs/ADR-A12-PAYER-FEE-PROPOSALS.md`,
owner decision). The vendor on a vendor-paid parcel, the customer on a customer-paid one (storefront
and chat), higher or lower: `proposed_by_role: 'vendor' | 'customer'`, `approver: 'agency'`,
`origin: 'payer'`. The agency answers — its agent too while `agents_can_propose_delivery_fee` is on —
and **pickup waits** (the same pointer). Four rules: (1) accepting runs ONLY existing money paths —
vendor-paid through `applyVendorPaidApproval` (the transaction the vendor's own approval runs),
customer-paid through `planDecrease` / `planCustomerApprovedIncrease` + `applyInSession`; an ONLINE
higher fee freezes (`payer_acceptance` + `customer_approval` + `topup`) and the unchanged top-up
settlement applies it. (2) The two-proposal cap is PER SIDE (`proposalSideOf`): payer vs agency.
(3) `resolveAvailableActions`' `approver: 'agency'` branch is the authority: payer withdraw/edit,
agency approve/reject, and after an online acceptance payer pay/reject, agency reject. (4) A customer
declining their own accepted proposal is recorded `withdrawn`, never `rejected` by the customer.
Pinned by `test:delivery-fee-proposals` § 14.

### Two-sided stock adjustment (`src/modules/stock-requests/`)

**On an `agency_storage` product, nobody writes `ProductVariant.stock` alone.** One party
proposes, the other approves, and the number moves in the same transaction that records the
approval — a request marked `approved` whose stock never landed would leave the two sides
believing different things about a warehouse. The module is an endpoint-for-endpoint mirror
of `agency-connections/` (`approve`/`reject`/`withdraw` on both routers, per-outcome
sub-documents, every status in the list by default); the FSM mechanics are lifted from
`ContractTermsProposal` — one-open-per-SKU as a partial unique index, and resolution as a
compare-and-set on `status: 'pending'` whose null return is a **conflict, never a
not-found**.

Three things worth knowing before extending it:

- **`resolveAvailableActions` is the single authority table**, read by the service to
  enforce and by the DTO to render buttons. The asymmetry is deliberate: author ⇒
  `withdraw` only, counterparty ⇒ `approve`/`reject` only. A second copy is how a
  dashboard offers a verb the API refuses.
- **The quantity is ABSOLUTE, never a delta.** A delta approved days later applies to a
  number nobody agreed on. `quantity_before` (proposal time) and
  `approval.quantity_at_apply` (approval time) both persist, so drift is *auditable*
  rather than rejected — it is not a 409.
- **`StockChangeGate` intercepts the three existing vendor write paths** (variant PATCH,
  simple-product PATCH, `PATCH /api/vendor/inventory/bulk-update`) rather than sitting
  beside them as an opt-in surface. Leaving those writing directly would make the rule
  advisory — bypassable by not using it. They return **200** (not 202) with
  `meta.stockAdjustment` and an unchanged `data.stock`; bulk-update gains
  `requested[]`/`notRequested[]` siblings to `variants[]`, raised **after** the commit
  because a proposal is not a stock write. *Creating* a variant or a simple product still
  writes stock directly: an initial quantity is a declaration, not an adjustment.

**A warehoused product cannot have unlimited stock**
(`catalog/domain/services/agency-storage-stock.rule.ts`). Enforced in three places from one
definition — as an activation blocker, as a refusal on `ProductUpdateService` when pickup
becomes `agency_storage` (throwing rather than letting `revalidateActiveStatus` silently
demote a live product to `draft`), and at request *creation*, so no approvable request can
leave a product failing its own gate. Deliberately **not** a `stock > 0` rule: that would
unpublish a product the moment it sold out. Pre-existing offenders are listed by
`npm run audit:infinite-agency-stock` (read-only, no migration).

Covered DB-free by `npm run test:stock-requests` (40) and the extended
`npm run test:agency-inventory` (99). Contracts in `api-doc/{agency,vendor}/stock-requests.md`;
the dashboard hand-off is `api-doc/FRONTEND-CHANGELOG-agency-storage.md`.

### Plan quota (`src/modules/plan-quota/`)

Plan limits used to bind **only at creation time**, on two endpoints — so a downgrade changed
nothing. A vendor dropping from `business` (unlimited products, 100 GB) to `starter` (15, 1 GB)
kept every product live and every byte served, forever, because nothing ever recounted. This
module is the recount, and it runs on every plan transition.

**Nothing is deleted.** Products past the allowance are **suspended**; files past it are
**blocked**. Both are reversible, and an upgrade releases them **oldest-first** until the new
allowance is full — the same computation against a bigger number, so restoration cannot disagree
with suspension. Contract: [api-doc/FRONTEND-CHANGELOG-plan-quota.md](./api-doc/FRONTEND-CHANGELOG-plan-quota.md).

**The rule is a PREFIX, on both axes.** Items are ordered `createdAt` ASC with an `_id`
tie-break, the allowance is filled from the oldest end, and everything after the cut-off is held
back. For storage the first file that does not fit **ends the run** — a later, smaller file is not
squeezed in. Packing the allowance fuller would make the visible set depend on file *sizes* rather
than on age, and would let an unrelated deletion silently reshuffle which images a customer sees.
The `_id` tie-break is not decoration: a bulk upload lands several rows in one millisecond, and an
unstable sort would move the cut-off between runs.

Six things are load-bearing:

- ⚠ **`countActiveByVendor` EXCLUDES quota-suspended products, and that exclusion is what makes
  the sweep converge.** A `suspended` product is otherwise counted (it is still the vendor's
  catalog), so if quota-suspended ones counted too, suspending one would never reduce the number
  the sweep is trying to reduce — it would suspend the entire catalog and still report the vendor
  over cap. Products suspended for the **other four** reasons keep their slot and are *pinned*:
  they consume allowance and are never touched, which pushes a suspendable product out instead.
- ⚠ **The quota is NOT an activation blocker, deliberately.** `collectActivationBlockers` is
  called by `revalidateActiveStatus`, which **silently demotes** a live product to `draft`
  rather than refusing — so a quota blocker there would quietly unpublish a product every time an
  over-cap vendor edited anything. Exactly the trap `agency-storage-stock.rule.ts` documents. The
  quota refuses at the write endpoints instead (`assertCanAddProduct`/`assertCanAddProducts`).
- **`plan_quota_exceeded` is the FIFTH disjoint suspension reason**, and no vendor, agency or
  administrator restore may clear it — none of them buys a bigger plan. It is also the only reason
  that attaches to a **draft** (a draft occupies a slot), which is why it cannot reuse
  `suspendProduct`: that primitive compare-and-sets on `status: 'active'`.
- **Durability comes from committed state, not from the event bus.** `plan.activated` is
  in-process, unpersisted and un-retried, and `publish` swallows handler errors — a dropped event
  would leave a vendor on the free tier with a hundred live products and no symptom. An outbox is
  not needed because the authority is already committed transactionally: `plan_quota_states`
  records which plan, **and which limit VALUES**, the current suspensions were computed for, and
  `PlanQuotaReconcileWorker` recomputes wherever that disagrees with the live plan. Stamping the
  values is what catches an administrator **editing a plan in place** — that changes no `plan_id`
  anywhere and `PricingPlanService.update` emits nothing at all.
- ⚠ **The sweep also picks up owners who are merely HOLDING something back.** Drift alone is a
  hole: the remedy offered to an over-cap owner is "archive something older and the next item
  returns", and archiving changes neither plan nor limits, so a drift-only sweep would skip that
  vendor forever. `quota.capacity_freed` (published by the archive and file-delete paths) makes it
  immediate; the sweep is what makes it certain.
- **Blocking is expressed at ONE place on the way out** — `toFileDetail`, which now returns
  `access: 'quota_blocked'` with `url: null`, **checked before the privacy rule** so a blocked
  private file is not reported as merely authorized. `isRenderableImage` drops blocked files from
  every product gallery, which is what makes "the product stays listed and shows the images that
  still fit" true with no DTO edit anywhere.

⚠ **`toFileDetail` was NOT the choke point it was documented to be, and this change made it
one.** Three sites built a URL outside it — `VectorisationService` (a ternary), 
`ticket-attachment.service` (a bare return, and **no privacy check at all**) and
`ticket-reference.service` (the field was named `firstFileUrl`) — and `test:uploads`' guard
regex, anchored on `url: …getPublicUrl(`, missed all three. All three now route through the
resolver, and the scan refuses **any** `getPublicUrl` call outside `core/storage` and the
resolver itself. A guard anchored on one spelling only ever catches the shape somebody already
thought of.

**wi-admin needed the same change**, because it builds `FileDetail.url` itself (ADR-021 L-3):
the third `access` value, and `quotaBlockedAt` added to both file read projections. An omitted
column there reads as "not blocked", so leaving it out does not fail — it silently republishes URLs
this service has stopped serving.

**Reactivation is automatic, and the release rides the SAME event a payment does.** A gateway
confirming a plan purchase reaches `PlanPurchaseService.completePurchase` →
`SubscriberPlanService.assignPlan` → `plan.activated` → the consumer, with no quota-specific step
anywhere on the payment path. `verify:plan-quota` § 5 drives exactly that chain rather than
calling the enforcement service, because everything else in that suite proves the rule and nothing
proves that anything ever *calls* it.

⚠ **One case does NOT reactivate immediately, and it is pre-existing billing behaviour rather
than a quota defect.** `assignPlan` replaces a free or lapsed plan at once, but a plan bought
while a **paid term is still running** is queued as `pending_activation` — so the entitlements,
and the release with them, wait for the current term to end. The queued plan releases normally when
`PlanExpiryWorker` promotes it (`activatePending` emits `plan.activated` too). Pinned by
`verify:plan-quota` § 6 so nobody reports it as a reactivation bug. The ordinary downgrade path is
unaffected: a lapsed plan drops to the free tier, whose `expires_at` is null, so re-purchase
applies instantly.

**Administrative staff keep full visibility, and that is deliberate rather than incidental.**
wi-admin's product read applies no default status filter and projects `suspension.reason`, so a
quota-suspended listing is visible with its reason and counted in the status breakdown; the media
library reports `access: 'quota_blocked'`. The **bytes** of a blocked file remain reachable through
`GET /api/internal/admin/files/:id/content` (proxied by wi-admin's audited `files.content.read`),
which is not gated on the quota — an administrator investigating "why did this vendor's image
vanish" must be able to look at it. There is deliberately **no admin un-suspend** for this reason:
nothing an administrator can do to a product buys the vendor a bigger plan, so the remedy is to
assign one (`POST /api/internal/admin/billing/vendors/:vendorId/plan`), which releases through the
same consumer.

Covered by `npm run test:plan-quota` (64 on 2026-12-01 incl. the team-seat cases — re-measure; no
DB — the whole cut-off decision table plus the source scans) and `npm run verify:plan-quota` (39 on
2026-12-01 — re-measure; NEEDS Mongo — that the count really converges,
that a **draft** is really suspendable, that `previousStatus: '$status'` really captures the status
rather than the literal, that an upgrade really returns the same files, and §§ 5-6 above). Indexes:
`npm run migrate:plan-quota-indexes`.

**Since team accounts the recount has a third axis, staff seats** (`plan-quota/domain/team-seat-quota.ts`,
pure): live invitations over the plan's `max_team_members` are revoked newest-first, seated members
keep their seats oldest-first by `joined_at`, the rest are suspended with reason `plan_quota`, and an
upgrade restores those oldest-first. Owner and administrator suspensions are pinned, never touched.
The assertion counts above predate it — re-measure rather than trusting them.

### Team accounts (`src/modules/team/`) — 2026-12-01

A vendor or agency **owner** invites **staff** into the business. Plan, decisions (O-1…O-23) and
the work-package history: `../PRODUCTION-READINESS/TEAM-ACCOUNTS-PLAN.md`. Client contract:
[api-doc/FRONTEND-CHANGELOG-team-accounts.md](./api-doc/FRONTEND-CHANGELOG-team-accounts.md), which
links every per-area page.

**Layout.** `domain/` is pure: the closed permission catalog (`team-permission.catalog.ts`), the
presets (code, not data), notification topics, location and scope helpers (`team-location.ts`,
`team-scope.ts`), the session/workspace types. `models/` holds the four collections
(`team_members`, `team_roles`, `team_member_events` — no TTL, written in the change's own
transaction — and `team_activity`, 365-day TTL). `services/` (management, invitations, scope context,
activity recorder, admin), `routes/` (owner screen at `/vendor/team` and `/agency/team`, the invitee's
`/team-invitations/:token`, the staff member's `/me/team-*`, the internal-admin `/team-members`),
`events/viewer-revoked.emitter.ts`. Outside the module: `api/middlewares/team-permission.middleware.ts`,
the `tm` branch of `requireAuth`, `auth/services/workspace.service.ts` + `auth/domain/workspace-decision.ts`
(sign in, then choose a workspace; tickets and handoff codes in `auth_one_time_codes`, redeemed by an
atomic find-and-delete, never Redis `GETDEL`). ⚠ `team/index.ts` is a **light** barrel — no service
reaching `AuthService`, mail, notifications or `orders/`; the agents barrel already caused an "is not
a constructor" boot crash that way.

**Approach A, and `users.roles` is unchanged.** The owner keeps today's session path and a token with
**no `tm` claim is the owner**, holding every permission of the business type. Staff are
`team_members` rows; a staff token carries `tm` (the row id), copied on every re-issue exactly like
`auth_time` (never on `addRole`, whose new role is the person's own). `requireAuth` loads the row on
**every** request — that is what makes suspend / remove effective on the next request with no token
blacklist — and sets `req.auth.team` (`TeamContext`: `isOwner`, `memberId`, `permissions`, `scope`,
`topics`; always set, owner included). `role_entity` is the **business**. Staff do **not** gain the
`vendor` / `agency` role, and an account created through an invitation has `roles: []` — the schema
default is `['customer']`, so `[]` must be passed explicitly. The name is "team member" because
"membership" is the agent↔agency contract (see § Agent domain); riders are not staff.

**Every vendor / agency route declares exactly one permission.** `requirePermission('key')`,
`requirePermission.ownerOnly()` or `requirePermission.personal()` (the person's own things — `/me/*`,
their inbox, sign-in plumbing). Owners pass everything; staff need the key, and a key of the other
business type fails closed (`403 AUTH_TEAM_PERMISSION_FORBIDDEN`, `details.required`).
`requirePermission(key, { ownerOnlyFields })` splits a mixed body (vendor / agency `PATCH /profile`).
Three rules that a reader would not guess:

- **Per route, never `router.use`, in the routers mounted at bare `/vendor` or `/agency`** — a
  router-level guard there guards every later mount too (the same warning as `vendor-kind.middleware.ts`).
- ⚠ **ONE line per route.** `test:service-listings` reads each vendor route as a single line to find
  its vendor-kind token; splitting a declaration over several lines turned it red once (86b0ec2).
  Put options in a named constant (`PROFILE_OWNER_ONLY`).
- **`test:team-routes` is the scan**: it walks every `*routes.ts` under `src/` and refuses a reachable
  route with zero or two declarations, or a key absent from the catalog of the business type that
  reaches it. A new vendor / agency route without a declaration fails CI. It also pins that
  `GET /api/tracking/visible-agents` answers staff without `tracking.view` **`200 { all: false,
  agents: [] }`**, never a 403 — geo-tracker drops a watcher on any non-2xx with a misleading reason.

**Location scope** (`team/domain/team-scope.ts`, `services/team-scope-context.service.ts`). A location
is a vendor business address, an agency depot, or (vendor only) "online & services" — digital
products, bookings, listings, leads. Owners and "all locations" members skip every check **before**
any query. A miss answers **the resource's existing 404, never a 403**, so existence is not confirmed.
⚠ **`agency_address_id: null` means the agency's PRIMARY depot** (`resolveHqAddress`): every depot
filter must also match `{ agency_address_id: null, agency_id }` for the primary, and shipments /
order parts store the resolved real id. Agency deliveries are **never** location-limited (Q-3);
depot limits apply to stock. Deleting an address or depot that is in someone's scope is
`409 TEAM_LOCATION_IN_USE`.

**Order parts.** Orders are never split. `Order.location_parts` is written at checkout, one part per
pickup location; each location confirms its own part (`POST /vendor/orders/:id/parts/:partId/confirm`
| `/cannot-fulfil`), and the last confirm runs **the existing confirm transition**. Whole-order
confirm, cancel and refund need every location (`403 ORDER_CANCEL_NEEDS_ALL_LOCATIONS`); dispatch
and change of agency need one part. ⚠ **Every write to `processing` marks pending parts confirmed** —
the vendor update, both payment-success paths and the fulfilment aggregation; a new path to
`processing` must do the same. Orders older than the change have no parts and are matched by item
pickups. `locationParts` is on vendor DTOs only, never customer or bot surfaces.

**Notifications are per-recipient copies.** Every vendor / agency `dispatch` carries a topic (`null` =
owner-only) and the event's locations. The owner's delivery is unchanged; then each active member
holding the topic (covered by their roles, or given as extra) and in scope gets an in-app **copy**
with `recipientMemberId` (owner rows are `null`/absent — owner queries filter `recipientMemberId:
null`), a push (`sendToUser` filtered by the device token's `app`, O-2), and, if they opted in, the
business's secondary channel at their own address. **The owner's preference switches mute only the
owner** (O-18). Team, KYC and account/security situations are never fanned out.

**The activity log** (`team_activity`, 12 months). `markDeclared` — the one function all three
declaration forms pass through — attaches a single `res.on('finish')` hook that records non-GET
requests of any vendor / agency session, owner included (`personal()` skipped): route **template**,
params, outcome, `request_id`. **Never the request body** (source-scanned). Best-effort: a failed
write logs and bumps a counter, the request never waits. Read at `GET /{vendor,agency}/team/activity`,
merged with `team_member_events`.

**Cross-service.** A staff token's `tm` is part of geo-tracker's permission-cache key, and losing the
live map writes a `viewer.revoked` outbox row in the transaction (agency rows only;
`TrackingOutboxEmitter.emitViewerRevoked`). Both are in the workspace `../CLAUDE.md` contract table,
with their consumer-first deploy order. Closure: role closure lists staff as the `team_members`
blocker (`422 ROLE_CLOSURE_BLOCKED`, re-counted inside the confirm transaction); account closure
refuses an owner with staff (`409 TEAM_MEMBERS_REMAIN`) and ends a staff member's own seats
(`account_closed`).

**Suites** — offline: `test:team` (catalog invariants, presets, resolvePermissions, workspace
decision matrix, the SHA-256 pin of `requireAuth`'s silent-refresh block), `test:team-routes`,
`test:team-api`, `test:team-scope`, `test:team-insights`, `test:team-notify`, `test:team-activity`,
`test:team-admin`; plus `test:shipment-regions` (WP-7). Live (throwaway replica set, refuse a
non-local `MONGO_URI`): `verify:team`, `verify:team-scope`, `verify:team-notify`,
`verify:team-activity`, `verify:team-admin`. Assertion counts move with every change — re-measure.
Indexes: `migrate:team-indexes`, `migrate:team-scope-indexes`, `migrate:team-insights-indexes`,
`migrate:team-notify-indexes` (and `migrate:shipment-region-indexes`). Local fixtures:
`npm run seed:team`.

### Product categories (`src/modules/categories/`) — 2026-10-04

**One marketplace-wide list (`product_categories`), and a product holds 1–5 entries by id
(`Product.categoryIds`, vendor's order, `[0]` = primary).** The free-text `category` is retired:
`migrate:product-categories` converts it through the same matcher and unsets it. Plan and owner
decisions C-1…C-6: `../PRODUCTION-READINESS/PRODUCT-CATEGORIES-PLAN.md`. Contract:
`api-doc/FRONTEND-CHANGELOG-product-categories.md`.

**Vendors create categories by NAMING them on a product write** (`categories: [{id} | {name,
confirmNew?}]`, all four write schemas). There is no create route. The duplicate guard is pure,
in `domain/category-match.ts`:
- `exact` means the same `matchKey`: case, accents, punctuation, `&`/`and`/`et`, a deterministic
  EN/FR singular rule, and no spaces, so "T-shirt" equals "Tshirt". It also matches an
  admin-merged **alias**. The existing category is reused silently.
- `similar` means a typo, using OSA distance: 1 for keys of 4–7 characters, 2 for 8 and over,
  **0 under 4**, so "Cap" is never pushed to "Cup". It also covers the same words in another
  order. The whole write is refused with `422 CATEGORY_SIMILAR_EXISTS`, listing every conflict,
  and **nothing is written**.
- `new` creates the category.

⚠ **The singular rule only has to be CONSISTENT, not linguistic.** "movie" and "movies" both
become `movy`. Do not "fix" it into a dictionary.

Six things are load-bearing:
- **`CategoryResolutionService.resolveForWrite` is the only door that creates a category for a
  vendor.** The three product services call it, and `test:product-categories` source-scans for
  that. It judges every entry before creating any.
- **The partial unique index on `match_key` is the guarantee; the in-memory match is only a
  pre-check.** An E11000 on create is answered by reusing the winner, never by a duplicate.
- **Products store ids, never names.** Readers resolve them through `categoryCatalogCache`, an
  in-process list with a 60 s TTL that local writes invalidate. That is why a rename is one row
  and a merge is one `updateMany`. Revisit the cache at about 10 k categories.
- **Every product DTO carries `categories[]` AND the deprecated `category`
  (`categories[0].name`)**, and every write still accepts the old `category` string. That is a
  transition, announced in the changelog. Sending both is a 400.
- **`?category=` (public, bot, negotiation) resolves an id, a slug or an EXACT name variant**
  through `resolveFilter`. A typo resolves to nothing, because a filter must not show a shelf
  nobody asked for. A merged-away id follows `merged_into`. Bot category buttons carry
  `cat:<id>`, and a legacy `cat:<name-digest>` from an old chat still resolves.
- **Admin rename / merge / delete are internal-only** (`/api/internal/admin/categories`,
  `CategoryAdminService`). A rename keeps the old key as an alias. A merge rewrites products,
  keeping order and removing duplicates, and copies the source's keys into the target's
  `alias_keys`, so after it the vendor-side check treats the merged spelling as the target's.
  Delete is refused (`CATEGORY_IN_USE`) while a live product holds the category.

The vectoriser payload carries `categories: string[]` beside `category` (the primary). The n8n
half was applied, published and proven live on 2026-10-04 (`api-doc/n8n/vectoriser/README.md`
§ 16). Existing index rows were deliberately NOT re-vectorised. ⚠ Until
`migrate:product-categories` has run, `VectorisationService.legacyCategoryOf` keeps unconverted
products eligible, because an ineligible product has its AI-search opt-in switched OFF. Delete it
once the conversion has run everywhere.

Covered by `npm run test:product-categories` (91, no DB) and the multikey and unique-index
assertions in `verify:storefront`.

### Permanent product deletion (`catalog/domain/services/ProductPermanentDeleteService.ts`) — 2026-10-18

`DELETE /api/vendor/products/:id/permanent` (body `{ confirm: true }`, `.strict()`) removes a
product **immediately** — hard delete, no `purgeAt`. ⚠ `DELETE /api/vendor/products/:id` still
**archives**, and must: every dashboard calls it meaning "archive". Owner decision "option A":
only an **archived** product that was **never sold** — never on an order, booked, downloaded or
reviewed — may go. That bar exists because those readers resolve the product LIVE (order-history
picture, purchased download, booking name, public reviews). A sold product stays archived.
Four things are load-bearing:

- **The decision is pure** (`product-permanent-delete.rule.ts`) and reports EVERY blocker at
  once: `422 CATALOG_PRODUCT_DELETE_BLOCKED`, `details.blockers[]`. The "ever" counts carry **no
  `deletedAt` filter** on purpose.
- **Check and delete share ONE transaction** (`runInTransactionWithRetry`), so a checkout racing
  the delete is either seen or forces a retry.
- **The AI index is told AFTER the commit, by id** (`VectorisationService.removeFromIndex`).
  `deleteVectorisation` cannot be used: it looks the row up first and finds nothing.
- ⚠ **A new collection that references a product must be classified.** `test:product-delete`
  § 3 walks every model with `ref: MODELS.PRODUCT|PRODUCT_VARIANT` and fails unless the service
  imports it or its `KEPT` list names it with a reason. Kept: shipments, agency storage invoices,
  the agency stock movement ledger.

Files the product held are deleted after commit **only if nothing else references them**
(Duplicate shares pictures); a failure leaves them to the lonely-file sweep. The old
`ProductDeleteService` (soft delete + a `purgeAt` nothing ever purged, zero callers) is deleted.
Same change: both archive routes now `notifyStatusChange(…, 'archived')`, which before only
`PATCH /:id/status` did. Contract: `api-doc/vendor/products.md#delete-product-permanently`.

### Bargainable pricing (`catalog/domain/services/bargain-price.rule.ts`)

A variant may carry `bargain: { minPrice, maxPrice }` — the window a buyer may haggle within.
**`minPrice === price`, always**, which is what makes this a window rather than a second price
field: nothing downstream (cart, orders, COD, earnings) reads `bargain`, and all of it still
reads `price` alone. `maxPrice` is a negotiation ceiling and is unrelated to `compareAtPrice`.

**Every write path funnels through `resolveBargainWrite`** — the variant controller's create and
update, and both SimpleProduct services. It is three-valued (`undefined` leave alone / `null`
clear / a **complete** pair), and returning only complete pairs is what lets
`VariantRepositoryMongo` keep a whole-object `$set` here instead of `digitalConfig`'s dotted-path
expansion. Four properties are load-bearing:

- **The min/max ordering check is NOT in Zod.** The same violation arrives three ways — inside one
  object, as `price` + `bargain` siblings, and as a bare `price` against stored state — and only
  the first is visible to a schema. Splitting it would raise one code at both 400 and 422, which
  `test:errors`' census refuses. Zod does shape and non-negativity; the rule does the rest at 422.
- **A bare `price` edit auto-syncs `minPrice`**, so a caller that knows nothing about bargaining
  cannot break the invariant. A price rising above the stored ceiling is a 422, never a silent
  ceiling lift — that is the vendor's call.
- **The rule must run before every side effect.** In `updateVariant` that means before
  `fileReferenceService.reconcile` and `stockChangeGate.intercept`; a 422 after the gate leaves an
  approval request in an agency's queue for a PATCH that failed. `test:bargain-price` asserts the
  ordering by source scan rather than trusting it.
- **`bargain: null` is a write-only clear signal** the repository turns into `$unset` — never
  `$set: null`, or "never configured" and "cleared" become two documents meaning the same thing on
  a `default: undefined` path. `toDomain` never produces a `null`.

**The vectorisation flag gates the EFFECT, not the write.** A window may be configured at any time
and is always price-validated; it is live only while `Product.vectorisationEnabled` is true, which
the read model reports as the derived `bargainable`. Nothing is ever deleted when the flag flips —
`prepareForVectorisation` silently resets it on any product that becomes ineligible, so deleting
would destroy vendor config nobody asked to remove. A hard write-gate was rejected because
eligibility requires the product to already be `active`, which would make a window unconfigurable
while building a product.

Service products are refused (400) — their `price` is a per-minute base `BookingPriceResolver`
prorates and peak-surcharges. Clearing is allowed on every type, so a stray window is never stuck.
**No activation blocker**, deliberately: `collectActivationBlockers` runs from
`revalidateActiveStatus`, which silently demotes a live product to `draft` rather than refusing a
write — the same failure mode `agency-storage-stock.rule.ts` was written to avoid.

⚠ `VariantPricingService` — dead, barrel-only, and writing `price` with no `minPrice` sync — was
**deleted** 2026-08-19 (plan step 4.A.6.2). A dead service documenting the invariant it would break
is a loaded gun: the header's warning does not survive a copy-paste. `variants/index.ts` carries a
comment in its place naming `resolveBargainWrite` and the three live write paths, so new variant
pricing is written against the rule from the start.

Covered DB-free by `npm run test:bargain-price` (145). Contract in
`api-doc/vendor/variants.md#bargainable-pricing`; the dashboard hand-off is
`api-doc/FRONTEND-CHANGELOG-bargainable-pricing.md`.

⚠ **This paragraph used to end "This phase is configuration only — there is no offer/counter-offer
flow and no path by which a bargained price reaches a cart or an order", and BOTH halves are now
false.** The offer/counter-offer flow is `src/modules/negotiation/` (the gate, the session ledger,
the durable profile), and the path to a cart and an order is the negotiated-price port below. The
sentence outlived its subject by a day in one half and by two in the other, which is what
[verify-docs-against-code] is about. Two consequences of the flip are load-bearing here:
**`bargain.maxPrice` is what the storefront DISPLAYS** (D-1), so `variant.price` is the vendor's
FLOOR rather than the shelf price — and **the second sentence above, "nothing downstream reads
`bargain`", is now true only of the un-negotiated path**; `LiveWindowReader` reads it on every
haggling turn and on every lock verdict.

### The negotiated price seam (`catalog/domain/ports/negotiated-price.port.ts`)

**A bargained price reaches a cart and an order through a PORT, and never through an import.**
`catalog` declares the interface, `modules/negotiation` implements it
(`services/negotiated-price.resolver.ts`), and `negotiation.bootstrap.ts` — called from
`lifecycle.ts` — joins them. A direct import would close a require cycle: `negotiation` needs
`catalog` to read the vendor's window at gate time, and `PriceResolverService` would need
`negotiation` to check the lock. This service has been broken by exactly that before
(`modules/agents/index.ts`, "AuthService is not a constructor"), which is why the bootstrap is
imported by **path** in `lifecycle.ts` and not through a module barrel.

⚠ **Registering the resolver is not optional, and forgetting it is LOUD.** The port's default
`UnregisteredNegotiatedPriceResolver` **refuses** a presented lock with a 500 rather than falling
through to the shelf price — falling through would charge a customer more than they agreed, which
is the one failure direction nobody reports as a bug (the customer assumes they misremembered and
the vendor sees an ordinary sale). That default was live until 2026-09-08: nothing anywhere called
`setNegotiatedPriceResolver`, so every haggled add-to-cart answered
`500 "Negotiated pricing is not available on this deployment"`. `test:negotiation-lock` asserts
the `lifecycle.ts` call, and is the one assertion that would have caught it.

Five properties, and each is a decision rather than an implementation detail:

- **The verdict is `negotiation`'s; the error mapping is `catalog`'s.** `judgeLock`
  (`negotiation/domain/lock-verdict.rule.ts`) returns a closed five-value refusal set and **never
  throws**; `PriceResolverService` maps it onto the `NEGOTIATION_LOCK_*` codes. Throwing from the
  resolver bypasses that mapping and hands the chat a 500 it cannot explain to a customer.
- **`peek` at add-to-cart, `consume` inside the order transaction (D-12).** A customer may remove
  and re-add the line, or leave the basket overnight, without burning the price they haggled for —
  and a checkout that rolls back does not burn it either. The burn is a **compare-and-set** on
  `lock.consumed_at: null`, not a read-then-save: two checkouts racing for one single-use lock
  otherwise both win.
- ⚠ **`floorSnapshot` is the LIVE floor, not `lock.floor_snapshot`.** The two published
  instructions look contradictory and agree once you read which MOMENT each is about — the floor is
  read at the **verdict**, written onto the order item as `floor_price_snapshot`, and the earnings
  split reads that column and never the variant again. Returning the stored agreement-time basis
  would under-report a floor the vendor has since raised, and the AI margin would take 30% of an
  uplift measured against a floor no longer in force.
- **D-10's window re-read belongs to the resolver alone.** A lock whose price now falls outside the
  live window is refused as `window_moved` — a vendor is never paid below the floor in force at the
  moment of sale. That deliberately accepts stranding a customer who did nothing wrong, which is
  why `NEGOTIATION_LOCK_TTL_MINUTES` must stay in minutes and why the refusal is recoverable copy
  rather than a generic error. `catalog` must not re-derive it; `test:negotiation-pricing` § 7
  asserts `PriceResolverService` mentions no `minPrice` or `maxPrice`.
- **One definition of "the live window".** `negotiation/services/live-window.reader.ts` serves both
  the gate (every turn) and the resolver (every verdict), down to the `isBargainEffective` gate — a
  variant the dashboard calls non-negotiable cannot be negotiated *and* cannot be honoured at a
  negotiated price. It reports a **miss** and maps nothing: the gate raises the catalogue's codes,
  the resolver answers `window_moved`.

Covered DB-free by `npm run test:negotiation-lock` (41 — the whole verdict table plus the boot
wiring) and against real Mongo by `npm run verify:negotiation-lock` (15 — NEEDS a replica set;
its subject is the three things no fake can reach, chiefly that **a rolled-back checkout leaves
the lock spendable**).

### Structured product descriptions (`src/core/richtext/`)

A product carries **two** descriptions and they are one value in two forms.
`description` is plain text; `descriptionRich` is the typed block document the
vendor authored in the dashboard's formatting editor. They always travel
together — the client sends the pair — and **the server never derives one from
the other**, because a client with no formatting editor sends `description`
alone and must not have a document invented for it.

**`description` stays authoritative for everything except chat formatting.** It
is the only one of the two the storefront renders, `product_storefront_text`
tokenises and the vectoriser embeds. Three rules follow and none is optional:
`descriptionRich` is **not** in the `$text` index (a `$text` index on a nested
document tokenises its structural keys and every `href`, handing a vendor free
relevance for words no customer typed), **not** in the vectoriser payload, and
**not** in any public DTO. The activation gate still reads `description`, so an
emptied document produces an empty projection and `CATALOG_PRODUCT_NO_DESCRIPTION`
still fires.

Four properties are load-bearing:

- **All four write endpoints accept it, and they had to land together.** The two
  `/simple` schemas are top-level `.strict()`, so an unknown key there is a
  `400` on the *entire* save rather than a stripped field, while the two layered
  ones merely strip it. Adding it to only some would make the advanced wizard
  appear to work while quick-add 400s on every save. One shared fragment
  (`validators/rich-description.validator.ts`) is wired onto all four.
- **`null` clears; absent leaves alone.** Every hop reads it with
  `!== undefined`, never a truthiness check. A `!command.descriptionRich` guard
  turns "the vendor deleted their formatting" into "leave it alone", and the
  next read resurrects formatting they removed on purpose.
- **The `href` scheme allowlist is enforced at PARSE time** (`https`/`http`/
  `mailto`/`tel`), not at render time. A `javascript:` href caught only by a
  renderer is one missed call site away from being live. The column is
  Mongoose `Mixed`, so that Zod schema is the *only* shape check there is —
  the same position `article-body.validator.ts` holds for the blog.
- **Formatted output is fitted by trimming the DOCUMENT, never the string.**
  Cutting WhatsApp output can sever a `*` and the client renders the rest as one
  bold run; cutting Telegram HTML severs a `</b>` and the Bot API rejects the
  whole send. `fitFormatted` trims the document, measures, and feeds the marker
  overhead back as a smaller budget.

`core/richtext/` is a **file-for-file mirror** of the dashboard's
`src/lib/richtext/` — there is no shared package, so `test:rich-description`
(149, no DB) asserts this side's WhatsApp and Telegram output against the
dashboard's own fixtures byte-for-byte. A vocabulary change is a two-repo change.

⚠️ **`telegram-bot.service.ts` no longer hardcodes `parse_mode: 'Markdown'`**,
and that was a live defect rather than preparation. Every message this service
sends interpolates user-authored text, and any `_`, `*`, `[` or backtick in it
made the Bot API answer `400 can't parse entities`, `sendMessage` return `false`,
and the notification vanish with only a log line — a vendor trading as
"Chez L_Artisan" was simply never told anything. `parseMode` is now an explicit
option **defaulting to `'none'`** (an unformatted message always arrives; a
malformed formatted one arrives not at all), all four notification stacks compose
their body through `toTelegramNotificationBody` (escaped HTML), and MarkdownV2 is
deliberately not offered — eighteen escape characters that commerce prose collides
with constantly, where one miss drops the message rather than degrading it.

Contract: `api-doc/vendor/product-description-rich.md`; the dashboard hand-off is
`api-doc/FRONTEND-CHANGELOG-rich-descriptions.md`.

**The send path exists now** — `POST /api/vendor/products/:id/share`
(`catalog/domain/services/ProductShareService.ts`, Phase 6 Step 5). It is the first
caller of `toWhatsApp` / `toTelegramHtml`, and `test:product-share` (28, no DB) scans
for those imports so the path cannot rot back to "the formatters are ready and nothing
calls them".

⚠ **A share goes to the VENDOR'S OWN connected identity, and there is deliberately no
recipient field.** Neither channel can address a stranger: WhatsApp permits only an
approved `template` outside its 24-hour service window (and there is no share template),
and the Telegram Bot API sends to a `chat_id` that exists only once that person has
started the bot. The vendor receives the formatted message and forwards it. The window is
checked *before* sending — not because the policy layer would miss it, but because
reaching that layer yields an error naming message types where this one names the remedy
(`PRODUCT_SHARE_WINDOW_CLOSED`).

One rendering rule is its own: **the header is clamped to 200 characters.**
`Product.title` has no `maxlength`, so an unclamped header pushes the body past 4096
however small the description budget goes — and `WaServiceMessage.text` then hard-cuts the
rendered *string*, which is the severed-marker failure `fitFormatted` exists to prevent.

### Blog / editorial (`src/modules/blog/`)

The marketing site's article pages. **This service now holds the public reader and the data
model only** (`/api/public/articles`, no auth, `Cache-Control: public, max-age=300`); the editor
moved to wi-admin at Phase 5 Part A and serves `/api/v1/content` there (ADR-004 D-4).
`/api/admin/articles` and `/api/admin/article-authors` no longer exist. Built to
`api-doc/BACKEND-BLOG-REQUIREMENTS.md`; contract in `api-doc/public/articles.md`, the editor's in
`../admin/api-doc/api/content.md`.

⚠ **wi-admin WRITES a collection whose schema and indexes are declared here**, on the raw driver,
which applies none of this schema's defaults or validators. That split is the thing to check before
editing either side: a field added to `ArticleSchema` without being added to wi-admin's writer
produces documents the public DTO renders wrong, and no test in either repository would see it.
The index definitions stay here because the public reader needs the schema and `autoIndex` is off
in production, so they come from this service's migration ledger.

**Both repositories now carry a copy of `ArticleBodySchema`**, and there is no shared package. They
are pinned to each other the way `test-rich-description.ts` pins the vendor dashboard's formatters:
`test:blog` § 2b holds a fixture list of block documents with their expected verdict and wi-admin's
`test:content` holds the identical list. Changing the union is a two-repo change, in one commit.

**Bodies are typed blocks, never an HTML string, and `article-body.validator.ts` is the security
boundary.** The frontend renders blocks through React components rather than
`dangerouslySetInnerHTML`, so what that Zod union accepts is what renders on the same origin as the
auth pages. It is `.strict()` throughout — an unknown block type *and* an unknown key on a known
block are both 400s. Mongoose stores `body` as `Mixed` on purpose (a parallel sub-schema would be a
second copy of a 9-type union that nothing keeps in step), which makes one rule load-bearing: **no
write path may set a body that did not come through `ArticleBodySchema`.** Adding a block type is a
two-repo change — `ArticleBody.tsx` switches exhaustively over the union.

**One article, many translations — not one document per language.** `hreflang` and the sitemap's
language alternates are only reconstructible if the languages are one document.

⚠ **The cover's alt text is per-locale (`translation.cover_alt`), and `IArticleCover` carries no
`alt`** — changed 2026-08-25, in both repositories in one commit, which is the same-change rule
this section warns about. One image serves five languages because `url`/`width`/`height` are
properties of the file; the alt string is prose, read aloud by a screen reader and carried as the
`og:image` description, so a shared one put English words on the French page. **The PUBLIC shape
did not change** — `public-article.dto.ts` reassembles `{ url, alt, width, height }` from the
translation being served, so the marketing frontend needed no edit. wi-admin refuses to publish a
live language whose cover has no description, so the `?? translation.title` stand-in in `coverFor`
is unreachable from this route and exists only so a legacy document renders a real sentence rather
than `alt: ""` — which is the HTML for *decorative, skip me*, and a lie about a cover. The corollary is
that **a missing translation is a 404, never a fallback**: serving English at a Portuguese URL
publishes a page contradicting its own `lang` attribute and competing with its own original. The one
deliberate fallback in the module is the **author bio** (`toPublicAuthorDto`), because a blank byline
where the structured data expects an author is worse than a bio in the wrong language.

**`slug_keys` exists because MongoDB refuses the index you'd reach for first.** A compound unique
index on `translations.locale` + `translations.slug` is two parallel array paths and is rejected at
write time, so every `(locale, slug)` pair is flattened to `"<locale>:<slug>"` in one array with an
ordinary unique multikey index. It holds **retired slugs too**: a renamed slug keeps answering
(`404 BLOG_ARTICLE_MOVED` carrying the current one) and no other article can claim it, because a
reused slug turns a permanent redirect into a wrong answer. `buildSlugKeys` derives it on every
write — never set it by hand.

**The redirect is a machine-readable hint, not an HTTP redirect, and that is the correct split.**
This API can only redirect its own URL; the address needing the 301 is the *page*, which only the
frontend can emit. Same reasoning behind `410 BLOG_ARTICLE_GONE` carrying `categoryKey`.

**`draft` and `archived` are both invisible publicly and are not interchangeable** — a draft 404s
(never live), an archived article 410s with its hub (was live, has inbound links). That is why
`DELETE` is refused once `published_at` is set (in wi-admin, which owns the delete), and why a
preview is `GET /api/v1/content/articles/:articleKey/preview` **there**, returning the *public* DTO
behind the admin guard rather than a flag that returns drafts from the public route. **Do not add
such a flag here** — that preview endpoint exists precisely so previewing never becomes a reason to
relax the public endpoints.

**`content_updated_at` is stamped from a content comparison, not from Mongoose's `updatedAt`.**
`featured`, `categoryKey` and a translation's `published` all move the document; stamping off the row
would put a `dateModified` in the structured data for a revision that never happened. `contentChanged`
fingerprints only what a reader sees. Both that comparison and the `wordCount` derivation are
wi-admin's now (they run on write); this service serves the stored values. `readingMinutes` is
deliberately **not sent** — the frontend computes it from the body it is about to render.

Two rules the requirements ask for that are **not** enforced in code, by agreement: no prices in
article bodies (they go stale silently — link `/pricing`), and no invented metrics.

Covered by `npm run test:blog` (91 assertions, DB-free — the block union incl. the cross-repo
fixture list, the body derivations, `buildSlugKeys` and the public DTO) and `npm run verify:blog`
(needs Mongo — index builds, that the unique `slug_keys` index actually REJECTS a duplicate, the
public queries against real persistence, and that `/articles/index` is declared before
`/articles/:slug`). Both shrank at Phase 5 Part A: the write rules they used to assert —
slug-taken, reserved slugs, the featured demotion, publish-twice, delete-once-published, the
author-in-use guard — are wi-admin's now and its `test:content` / `verify:content` own them.
`verify:blog` drives its lifecycle through `ArticleModel` fixtures rather than a service, and
asserts that **no `/api/admin/article*` route survives** — the half of a mount deletion that can
silently fail. `npm run seed:blog` creates the house byline; **no articles are seeded**,
deliberately.

### The public storefront (`/api/public/*` — catalog half)

The shop's read side, built to `api-doc/public/BACKEND-SHOP-REQUIREMENTS.md` Tiers 1–2.
Contract: `api-doc/public/catalog.md`. **There was no catalog-browse API before this** — the
only non-vendor product router was service booking, so cart and checkout were blocked by the
same gap as browse (a mock catalogue's ids are not ObjectIds).

**Visibility is ONE predicate, in one file.** `catalog/domain/services/public-catalog.filter.ts`
— `status: 'active'` + `deletedAt: null` + `suspension: null` + vendor not `inactive` — applied
by every read in `PublicCatalogRepositoryMongo` and by the booking-availability route. Six
hand-written copies is how a product ends up in the grid and 404ing on its own page.

The vendor half is `!== 'inactive'`, **never `=== 'active'`** — the same form
`ProductStatusValidationService` uses, and for the same reason `requireAuth` does:
`pending_verification` is the registration default, so the positive form hides those vendors'
stores while their products stay listed. §2.4 of the requirements asked for the positive form;
it is wrong.

**Products are nested under their store, and that was a decision.** `Product.slug` is unique
per *vendor*, so `/products/:slug` cannot resolve two vendors owning `blue-shirt`. The
canonical URL is `/public/stores/:storeSlug/products/:productSlug` — which resolves the store
first and therefore hits the existing `{vendorId, slug}` unique index exactly. No migration was
run. `/public/products/:productId` (ObjectId) is a deep-link fallback, not an alternative.

**The DTOs are the security boundary**, and they are explicit projections for one reason: a
spread publishes whatever the model gains next, silently. Do **not** reuse `EnrichedProduct` —
it is `Omit<Product,'fileIds'>` and carries `vendorId`, `suspension.note` (free vendor-facing
text), `delivery.pickup_location` (vendor home/warehouse address ids) and the vectorisation
fields, and is N+1 on files. `test:public-catalog` asserts the absence of each by serialising a
DTO built from a document carrying all of them.

⚠ **The first `$text` index in this codebase** is on `products` (title/tags/description,
`default_language: 'none'`). Every other search here is unanchored `$regex`, which cannot use
an index and has no relevance score — so `sort=relevance` would have had nothing to rank by and
public search would scan the collection. Trade: whole-word matching, and Mongo permits exactly
one text index per collection. Built by `npm run migrate:storefront-indexes`.

**`GET /variants/by-sku/:sku` is the one route here keyed on something a customer TYPES**
(GAP-003). It exists precisely because the `$text` index above does **not** cover SKU: a
customer typing a code off a package matched nothing, indistinguishably from "we do not sell
that". Four properties, and each is the answer to an obvious wrong version:

- **It starts at the variant, not the product.** `ProductVariant.sku` is a unique index, so
  this is a point lookup; joining every product's variants and filtering afterwards would be
  a collection scan on a world-readable route.
- **Case is forgiven with an `$in`, never a regex.** As-typed, uppercase and lowercase go in
  one indexed lookup and **the as-typed spelling wins** (`abc` and `ABC` can both be SKUs).
  `$options: 'i'` would abandon the index and make every mistyped code a scan. ⚠ The accepted
  cost: a SKU stored in **mixed** case resolves only when typed exactly.
- **It answers a resolution, not a product card** — the *variant's* price and stock, plus the
  ids. A SKU usually names a variant that is not the default one a card quotes, so a card
  would misquote exactly the customer who typed a precise code.
- **The publishable predicate is inside the product `$lookup`**, so a code is not a way past
  it: a draft or suspended product's SKU 404s exactly as its URL does. `verify:storefront`
  asserts both, after mutating the fixture.

The pure halves — which spellings to try, and which row wins — are
`catalog/domain/services/sku-resolution.ts`, so the judgement is testable with no database.
Naming the variant goes through `buildVariantDisplayName`, shared with the product detail's
variant list: one rule, so a variant is not called two different things on two screens.

`/api/public/*` has its own IP-scoped rate-limit bucket on top of Layer A, so anonymous browse
traffic cannot exhaust the global counter for the signed-in users behind the same NAT.

### App distribution (`src/modules/app-distribution/`)

The agent app is **not on Google Play**, so an agent installs it by downloading an APK from the
marketing site. One row per published build (`app_releases`), two unauthenticated reads under
`/api/public/app`, one PUBLIC storage tree (`app-releases`). Contract:
`api-doc/public/app-downloads.md`. Suite: `npm run test:app-releases` (63, no DB, no network).

**The write path is a script, not a route** — `npm run app:publish -- --apk <path>`. Publishing
uploads ~79 MB and then asserts "this is what an agent should install"; neither half belongs
behind a request timeout or a button that can be clicked twice. There is no HTTP writer, and a
publishing screen — if one is ever wanted — belongs in wi-admin behind a permission (ADR-004 D-4).

⚠ **`GET /api/public/app/:app/download` answers a `302` and never the bytes.** The artefact lives
in a public tree, so the CDN serves it directly. Streaming it through this process instead is a
four-line change that looks tidier and moves the platform’s whole install traffic onto the
2 vCPU box `docs/DEPLOY-VPS.md` sizes for *everything* — while also dropping the range requests a
79 MB download over a mobile connection depends on. `test:app-releases` § 4 pins it, including the
assertion that neither the controller nor the service names `getDownloadStream`.

⚠ **302, not 301.** A 301 is cached by browsers indefinitely, pinning a device to one build’s CDN
object for the life of the profile. The entire point of the endpoint is that its target changes.

⚠ **The publish script refuses the Android DEBUG key, and that refusal is the most valuable line
in the module.** `agent_app/android/app/build.gradle.kts` falls back to the debug keystore when
`key.properties` is absent — correct for a developer’s own build, and indistinguishable from a
real release by size, by name and by how it runs. A debug-signed build installs fine and then
cannot take a Play-signed update without an **uninstall**, so the failure lands months later on
other people’s phones and cannot be repaired server-side. `--dry-run` runs that gate for real.

⚠ **`versionCode`, never `publishedAt`, decides "latest".** It is the number Android itself
compares. Ordering by recency would make a rollback (`--promote <versionCode>`) the newest row and
hand every downloader a build their phone refuses to install over what they already have.

⚠ **A release artefact is NOT a `FileDetail` and has no `file_references` row.** It has no owner,
no quota and no virus scan, and `file-cleanup` must never see it — the `app_releases` row is its
only reference. This is the one file exempted from `test:uploads`’ "every `getPublicUrl` call goes
through `toFileDetail`" scan; the exemption is named, and the compensating `isPrivateStorageKey`
guard it relies on is asserted in `test:app-releases` § 4.

Publishing is the ONE state. `AppReleaseStatus` has no `draft`, because the tree is public — an
uploaded artefact is fetchable the instant the upload finishes, and a `draft` would name a
confidentiality this module does not provide.

### Reviews & ratings (`src/modules/reviews/`)

**ONE collection, TWO subjects, THREE author roles**, and the reason it is not just a storefront
feature is arithmetic: `DeliveryAgent.trust_signals` carries three rating factors worth **50 of the
trust composite's 100 weight**, and until this module shipped nothing wrote any of them. Building
only the product half would have left the composite unflippable forever (Phase 6 Step 10, O-1).

A review is a rating 1–5, optional prose, by one identified person, about one identified thing.
`subject_type` tells the two kinds apart:

| `subject_type` | subject | authors | visibility |
|---|---|---|---|
| `product` | a product | the **customer** who bought it | **public** — the storefront's `aggregateRating` |
| `delivery` | a **shipment** | the **customer**, the **vendor** *and* the **agency** | **internal** — feeds the agent's trust score |

**All three delivery authors rate the same shipment and land in three different aggregates**
(customer 30, agency 10, vendor 10). The vendor is in because they are the one non-recipient who
actually *meets* the agent — `vendor-order.service.ts` puts the agent's name, phone and avatar on
their order view. The customer rates the *delivery* and the attribution happens **server-side**;
they never choose an agent, and that half is unchanged.

⚠ **The other half of this paragraph used to read "the customer is the one role that never learns
which agent carried their parcel", and it is no longer true** (2026-08-23,
`docs/ADR-A06-AGENT-IDENTITY-DISCLOSURE.md`). `orders/dto/customer-shipment.dto.ts` now publishes
a **partial name and a photo, and never a phone number**, only while that agent is physically
carrying the parcel, revoked at `delivered`/`returned`. What did not change is what the review
path cares about: a customer still cannot *name* a target, so a delivery review still cannot be
aimed at a person of the author's choosing.

Five rules, each because the obvious version is wrong:

- **`subject_type` and `target_type` are DIFFERENT axes.** The subject is what was reviewed; the
  target is what carries the score. For a product they coincide; for a delivery the subject is a
  shipment and the targets are the agent and the agency, both **snapshotted on the row** so a later
  reassignment cannot move somebody else's reputation. `targetsOf` is the whole matrix, and it is
  pure.
- **An agency's review moves the AGENT's aggregate and never its own.** An agency's directory
  rating comes from its *customers'*, so a business's public score can never be self-reported.
- **Every review publishes on submission, prose included; moderation is AFTER the fact** (owner
  decision, 2026-10-05). Statuses are `published` · `unpublished`, and wi-admin can unpublish,
  republish or delete any review (`/api/internal/admin/reviews`). ⚠ It used to be "a bare star
  publishes, prose is held" (`initialStatusOf`, deleted) — but no admin screen ever worked the
  queue, so every written review stayed invisible with its star. `migrate:reviews-publish-all`
  published the held rows and renamed `rejected` → `unpublished`. **Delete differs from unpublish
  in one way that matters:** it frees the author to write again (the unique index is partial on
  `deletedAt: null`); an unpublished review still holds the author's slot.
- **The aggregate is RECOMPUTED, never incremented.** An `$inc` path must get submit, unpublish,
  republish and delete right forever; one missed transition is a permanently drifted average
  nobody can detect without recomputing anyway. Recompute makes "an unpublished or deleted review
  counts for nothing, star included" a property of the query rather than of a subtraction
  somebody remembered.
- **`rating` is `null`, never `{average: 0, count: 0}`** — on the product row, the product detail
  and the agency card. That is what closes `aggregateRating`: the frontend rule is *emit it iff
  `rating` is non-null*, and a client cannot get it wrong because the server never sends a
  zero-count summary. Invented review counts are a Google spam-policy violation.

⚠ **One writer at every hop, and that is the rule the whole trust design rests on.**
`ReviewService.refreshTargets` is the *only* function that refreshes an aggregate;
`ReviewAggregateRepository` is the *only* writer of `review_aggregates`;
`AgentTrustService.collectSignals` is its only reader; and the nightly worker is the only writer of
`trust_signals`. **Nothing in `modules/reviews` touches `delivery_agents`**, and the trust collector
never reads `reviews`. `test:reviews` asserts all of it by source scan.

⚠ **`review_one_live_per_author_per_subject` is the ONLY thing enforcing one review per author.**
The service pre-checks, and a pre-check is a race — two submissions in the same millisecond both
read "none". It is partial on `deletedAt: null` (it replaced the non-partial
`review_one_per_author_per_subject` on 2026-10-05). `autoIndex` is off in production, so
`migrate:review-indexes` (fresh database) or `migrate:reviews-publish-all` (existing one) is what
creates it, and `verify:reviews` is the only place it is proven to **bind** — and to admit a
deleted review's author — rather than merely exist.

Contracts: [api-doc/reviews.md](./api-doc/reviews.md) (cross-role) and
[api-doc/admin/reviews.md](./api-doc/admin/reviews.md) (moderation). Covered by
`npm run test:reviews` (79, no DB) and `npm run verify:reviews` (28, NEEDS Mongo).

### Stock reservation (`catalog/domain/services/pricing-inventory/` + `orders/services/order-stock.service.ts`)

**Nothing in the order path used to touch `variant.stock`** — the `StockReservation` family
existed with zero call sites anywhere, so `activeReservations` was read from a collection
nothing wrote and overselling was unconstrained.

⚠ **The dead code could not be wired as written, and the fix is the important part.**
`reservePhysicalStock` decremented at *reserve* time while the model TTL-**deletes** an expired
reservation — and only the release restored stock, which can never run on a row that no longer
exists. Every abandoned checkout would have permanently destroyed its units. It also
double-counted against `InventoryAvailabilityCalculator`'s `stock − activeReservations`.

Corrected, and this is now the contract:

| Stage | `variant.stock` | reservation row |
|---|---|---|
| **reserve** (checkout) | untouched | `active`, 30-min TTL |
| **commit** (payment success; COD at *creation*) | decremented **once** | `committed`, TTL pushed out so the audit survives |
| **release** (cancel) | untouched | `released` |
| **expiry** | untouched | TTL-deleted; availability self-heals |

Three properties are load-bearing: availability is `stock − Σ active reservations` and
`countActiveByVariant` sums **quantity** while **excluding already-expired rows** (so a lapsed
hold frees units immediately rather than waiting for Mongo's 60s sweep); all three services
accept the caller's `session` so a rolled-back order cannot leave a hold behind; and a
**returned** shipment *restocks* rather than releases — a committed reservation is refused by
design, because those units were sold and physically came back. `OrderStockService` owns the
wiring and derives the reservation id as `"<cartId>:<variantId>"`, so commit and release
reconstruct it with no new column.

Covered DB-free by `npm run test:storefront-checkout`, which is largely a **source scan**: the
invariant "reserve writes no stock · commit writes it once · release writes none" is structural,
and a regression there is invisible to every other test — stock would just quietly drain.

### Payments (`src/modules/payments/`)

Gateway-agnostic orchestrator (`PaymentOrchestratorService`) over Stripe (cards), NotchPay and
My-CoolPay (mobile money). **All three are real** as of Phase 1; the two mobile adapters used to
make no HTTP call at all, fabricating a `PENDING` response with a hardcoded USSD code when
unkeyed. Contract: `api-doc/payments/README.md`. Covered DB-free by `npm run test:payments` (113).

**One registry, one lookup table.** `gateways/registry.ts` is the only place a gateway is
constructed. There used to be three identical `Map`s — the orchestrator, `CreditTopupService` and
`PlanPurchaseService` — with the orchestrator itself instantiated twice at import, so five
gateway instances each read `process.env` in a constructor. `test:payments` enumerates that
registry and asserts every member implements `verifyWebhook` and `parseWebhookEvent`, which is
what stops a fourth gateway shipping with an unverified endpoint.

**Webhook verification is on the interface, and refusing is not optional.** Both mobile routes
previously read a signature header into a variable and passed it to a method whose first act was
a comment saying it skips verification — on endpoints that are rate-limit-exempt and
maintenance-exempt, reaching `handlePaymentSuccess`. Four rules hold now:

- **An unconfigured gateway refuses its own callback.** Never "skip verification when
  unconfigured" — that is the shape of the original bug, and it means forgetting one environment
  variable silently reopens the hole. `config/env.ts` refuses the boot for the same reason.
- **The status code is the contract.** `domain/webhook-response.ts` holds the whole table, pure
  and testable. Every branch of both mobile routes used to answer `200`, including the catch —
  so a confirmation lost to a restart was acknowledged as delivered and never resent. A
  **transient** failure now answers 5xx so the gateway retries; a permanent one answers 2xx.
  Stripe's written justification for its own 200-after-verification does **not** generalise, and
  the split is on the error's status, not on the gateway.
- **A verified callback is cross-checked against `amountSnapshot`/`currencySnapshot`** before
  anything settles. This is the real compensation for My-CoolPay's MD5 signature: defeating that
  construction still does not let an attacker choose the amount.
- **Replay protection is `payment_webhook_events`**, unique on `(gateway, eventId)`,
  insert-first-wins. `gatewayPayloadHash` remembered only the *last* payload and was shared with
  the initiate/verify paths, so `SUCCEEDED → FAILED → SUCCEEDED` reprocessed.

**`merchantRef` is ours; `gatewayRef` is theirs.** A random 128-bit reference minted per attempt,
sent as NotchPay's `reference` and My-CoolPay's `app_transaction_ref`, and echoed back on the
callback. It replaced sending `idempotencyKey` — `sha256(orderId:userId:amount)`, whose
determinism is right for initiate-dedup and wrong for a gateway-facing identifier. Its typed
prefix (`jm_pt_` / `jm_pp_` / `jm_ct_`) is what lets a mobile-money **plan purchase or credit
top-up** settle from a callback at all; those create no `PaymentTransaction`, so before this they
reached an orchestrator that found nothing and answered success, and only client polling ever
completed one. ⚠ The random part is **hex, not base64url**: base64url contains `_`, the parser
split on `_`, and roughly half of all references would have failed to route intermittently.

**`refundPayment` serves BOTH payable things** — orders and bookings — via a `RefundSource`
discriminated union. Only four points branch (the payment lookup, the `RefundTransaction`
foreign key, the source-status write, the earnings reversal); the money invariants in between are
shared *on purpose*, so a second implementation cannot drift on refundable balance or escrow.

**Refunds ask TWO questions, and conflating them puts a dead button in front of an operator.**

*Does the provider have a refund API?* — `gatewayImplementsRefund()`, answered by the method's
presence. My-CoolPay's API has none (verified against their documentation and their official
SDK), so `MyCoolPayGateway` **omits the method** rather than stubbing it, and the ABSENCE is the
contract: the orchestrator's `typeof … !== 'function'` guard raises
`REFUND_GATEWAY_NOT_SUPPORTED`. That guard used to be dead — both mobile gateways defined a
`refundPayment` that always failed, so the code actually raised was `REFUND_GATEWAY_FAILED`
while the api-doc and a hardcoded `NON_REFUNDABLE_GATEWAYS` list both promised otherwise.

*May our account use it?* — `refundAvailable()`, an account-level gate. ⚠ **NotchPay implements
refunds and this merchant account may not use them**: verified live 2026-08-18, `GET /refunds`
answers 200 with our credentials and `POST /refunds` answers a bare 403 for every body shape
tried. So `NOTCHPAY_REFUNDS_ENABLED` defaults to **false** and NotchPay refunds degrade to the
manual-payout ticket exactly as My-CoolPay's do. Flip the flag when NotchPay enables it; no code
changes with it.

`gatewaySupportsRefund()` reads both, and both `AdminRefundService`'s up-front verdict and the
enforcement in `refundPayment` read *it* — so the verdict and the enforcement cannot disagree.

**A provider that WON'T is not a provider that COULDN'T.** `RefundResult.unsupported` carries
that distinction, and it decides where the money goes: `REFUND_GATEWAY_FAILED` is a 502 that
`VendorRefundService` has **no fallback for**, so a vendor would see an outage for a policy
refusal. `REFUND_GATEWAY_NOT_SUPPORTED` is a documented `business_rule` outcome that
`BookingRefundService` already routes to `refund_pending` + earnings reversal + a HIGH ticket.

**`PaymentReconciliationWorker` is the safety net** (the 14th worker to be built — the roster is 18 now; count it in `WORKER_INVENTORY`, never here). A mobile-money confirmation
arrives minutes after the request that opened it, by which time the customer has closed the page —
so the callback is the settlement path, not a supplement to polling. Nothing swept
`payment_transaction` before this. It re-verifies through `verifyPayment`, never infers: an
unreachable provider leaves the row alone, because "could not ask" is not "failed". For the same
reason an unknown gateway status maps to `PENDING` rather than `FAILED` — only a `PENDING` row is
swept again, so calling a live payment dead strands the money. `npm run audit:stuck-payments`
measures the pre-existing backlog and deliberately fixes nothing.

### Refunds (`payments/services/refund-request.service.ts`) — 2026-10-05

⚠ **This supersedes the refund paragraphs in § Payments above** (the gateway-refund pipeline,
`refundAvailable()`, `NOTCHPAY_REFUNDS_ENABLED`, the manual-payout ticket). Plan and owner
decisions: `../PRODUCTION-READINESS/REFUND-FLOW-PLAN.md` (R-1…R-9, C-1…C-7, D-1…D-6).

- **A mobile-money refund is a PAYOUT, not a gateway refund.** It is sent by `createPayout` on the
  ACTIVE payout gateway (`payment_settings.payout_aggregator`) to the number that paid
  (`PaymentTransaction.payer.phone`, normalised to E.164), or to a typed number that needs a
  picture proof and a **second** administrator. **Stripe is the one exception** — cards keep
  Stripe's refund API (`refundCardLeg`) and return the full amount.
- **Every entry point opens a `refund_requests` row** (vendor, legacy admin route, the wi-admin
  queue, booking cancel, delivery-fee refunds, seller-cancel D-4). Statuses: `awaiting_approval →
  approved → [waiting_for_cash →] sending → completed`, plus `failed` (retry reuses the
  `jm_rf_` reference) and `rejected` (never from `sending`). A **partial unique index**
  (`refund_one_open_per_source`) allows one open request per source — it is the only thing
  stopping two refunds paying one order twice. Completion writes the `refund_transactions` ledger
  (`refundAmount` = GROSS), payment totals and the source status in ONE transaction.
- **2% fee** (`payment_settings.refund_fee_percent`, default 2, 0–20) off every transfer or
  external refund, on the amount recorded as paid: 5000 → 4900. Cards: 0. Platform income on the
  request (`fee_amount`), never an earnings allocation.
- **COD waits for coverage** (`waiting_for_cash`): it sends only once deposits FULLY cover the
  shipment's cash, and coverage is FIFO by **delivery date** (`cash_collections.delivered_at`,
  tie-break `_id`). `cod.collections.settled` releases it; `RefundCashRecheckWorker` is the
  nightly backstop.
- **Earnings: paused while open, clawed back on arrival — never on acceptance.** Released money
  is recovered from future earnings: `EarningsAccount.clawback_balance` (debt, netted on every
  inflow), `EarningsAllocation.clawed_amount` (`amount` is never edited, so `NET_FORMULA` holds),
  append-only `earnings_adjustments` unique per (refund, allocation). Agency/agent delivery shares
  are never touched (C-1). Write-off (C-6) and the role-closure blocker
  `earnings_clawback_outstanding` (C-5) exist.
- **Proof pictures live in the PRIVATE `refund-proofs/` tree**, uploaded and read only through
  `/api/internal/admin/refunds/proofs` — never `/files/upload` (every `by-type` tree is public).
- **Wiring:** `initializeRefundDomain()` (`payments/refund.bootstrap.ts`, from `lifecycle.ts`)
  registers the earnings and COD-coverage ports; without it every request refuses
  `REFUND_PORT_NOT_REGISTERED`. Callbacks route by the `rf` merchant-reference kind (CinetPay and
  Fapshi had to learn it, or a refund callback reads as an incoming payment).

Contracts: `api-doc/admin/refunds.md` (the wi-admin queue), `api-doc/admin/orders.md` (the legacy
route), `api-doc/vendor/orders.md` (breaking response), `api-doc/payments/README.md`,
`api-doc/admin/earnings.md` (clawbacks). Suites: `test:refund-flow`, `test:refund-entry-points`,
`test:refund-admin-api`, `test:refund-customer-surface`, `test:earnings-clawback` (offline);
`verify:refund-flow-live`, `verify:earnings-clawback-live` (need a REPLICA SET). Migrations, in
this order: `migrate:earnings-clawback-fields`, `migrate:cod-collection-delivered-at`,
`migrate:legacy-refunds-to-requests`, `migrate:refund-requests-indexes`, then
`migrate:declared-indexes`.

### Bookings (`src/modules/booking/`) — service products

Services never enter the cart; they are booked. Availability → 15-min Redis hold → booking → payment.

**A GROUP service is a different thing from a busy hour, and `GroupBookingService` is where
that difference lives** (`services/group-booking.service.ts`). A capacity product — a class, a
tour, a workshop — breaks three assumptions the single-occupancy path is built on, and every
one of them had produced a defect:

- **The checkout hold is owner-scoped** (`slot:lock:{slotId}:{userId}`), so several customers
  can hold one class at once. Every `SlotLockService` call about a group slot must pass
  `scopeToOwner`, or it addresses a key nothing wrote. ⚠ **This is KI-1**: `rescheduleBooking`
  defaulted it to `false`, so moving a group booking failed with `BOOKING_SLOT_NOT_LOCKED`
  **always** — storefront and bot alike — however free the target was.
  `SlotLockService.extend` had the identical bug and its docstring still warns about it.
- **Occupancy is a seat COUNT, not a free/busy verdict.** "Is this window free" refuses a move
  into a class that has anybody else in it. The question is whether fewer than `maxBookings`
  seats are taken, matched on the **exact** window (which is how the create path defines a
  seat — counting by overlap would refuse a slot the booking path accepts), under the per-slot
  capacity mutex so a concurrent commit cannot take the last seat between the count and the write.
- **The calendar event is SHARED by every seat.** So a per-booking `updateEvent` drags the whole
  class to one attendee's new time, and a per-booking `deleteEvent` removes the class because
  one person dropped out — which is what all three cancellation paths did. A move re-renders
  BOTH `[x/N]` events (left and joined); a cancel re-renders one and deletes only on the last seat.

⚠ **`resolveCapacity` is the ONE place that decides whether a product is a group service**, and
that is the structural half of the KI-1 fix rather than a tidy-up. The rule was being answered in
two places — `ProductBookingService.isCapacityProduct` (which picks the lock-key namespace) and
nowhere at all in `rescheduleBooking` — and a hold written under one key and read under another
IS the defect. `isCapacityProduct` now delegates. `createCapacityBooking` is a delegate too, so
the create path and the move path count seats through one implementation.

Covered DB-free by `npm run test:group-booking` (24). Three of its assertions are **source scans**,
because KI-1's shape is a MISSING ARGUMENT — `assertLocked(slot, owner)` and
`assertLocked(slot, owner, true)` both compile, both run, and address different Redis keys, so
nothing behavioural can tell them apart. `npm run seed:group-service` builds the fixture that
made testing it possible: a 4-seat class with four slots seeded to the four states a move can
land in (the mover's class, one seat free, full, empty). ⚠ Before it, this database held two
`capacity` variants that were **orphans** — their `products` row was gone — and zero bookings of
any kind.

**The booking rows are the authority on a product's own occupancy, not Google Calendar.** This is the load-bearing rule. Availability previously derived busy time from the calendar alone, so a `manual` booking — which writes no calendar event until the vendor accepts it — never blocked its own slot and the same hour could be sold without limit. `ProductBookingService.getAvailability` now subtracts `fullWindows(bookedWindows, seats)` for **every** mode; the calendar only ever *adds* the vendor's other commitments on top. Consequences that follow, and must not be "simplified" back:

- Calendar writes are **best-effort everywhere** (create, reschedule, capacity). A Google outage can no longer reject or lose a confirmed sale, and a vendor with no calendar connected still sells correctly. Safe *only* because of the rule above.
- `AvailabilityService` **unions** persisted `ExternalCalendarBlock` rows with a live query rather than choosing one. Subtracting an interval twice is idempotent, so a union only ever over-blocks (self-healing on the next sync) and never under-blocks. `InboundCalendarSyncWorker` is registered in `lifecycle.ts` and keeps that cache warm.
- `createBooking` re-checks overlap and inserts **inside one transaction** (`BOOKING_SLOT_UNAVAILABLE`, 409). The Redis hold is the first line of defence; it evaporates if Redis restarts, so the CAS is what actually guarantees single occupancy.

**Wall-clock times resolve in the VENDOR's timezone.** `Vendor.timezone` (required, defaults `Africa/Douala`) is the source of truth; `AvailabilityRule.timezone` is now an optional per-rule override, not a `'UTC'` default nobody read. Both availability windows and the peak-hours surcharge go through `booking/utils/availability-timezone.util.ts` — never `setHours`/`getHours`, which resolved against the *server's* clock and shifted every vendor's day when the server moved. `npm run migrate:booking-rule-timezones` (idempotent, `--dry-run`, reports every rule whose hours would move) clears legacy `'UTC'` rows to inherit.

**The pure window arithmetic lives in `booking/utils/availability-windows.util.ts`**, extracted off `AvailabilityService` so it can be tested without Mongo *and* Google. Every availability defect found in review lived there — notably `clipWindow`, which now trims a window to the query range instead of discarding any window not wholly inside it (a mid-day query used to lose the whole day, indistinguishable from fully booked). Covered DB-free by `npm run test:booking-availability` (54).

**Cancelling a paid booking refunds it** (`BookingRefundService`), from **both** the customer and vendor paths — neither refunded anything before. ⚠ Since 2026-10-05 (REFUND-FLOW-PLAN § 4) it opens a SYSTEM **refund request** for everything refundable — the primary charge **and a settled balance payment** — sent at once: card → refunded in the call; mobile money → a payout to the number that paid. With no number on record it waits `awaiting_approval` in the refund queue. `paymentStatus: 'refund_pending'` now means **"a refund request is open"** (set by a CAS from `paid`; the request's completion sets `refunded`). Earnings are **paused, never reversed**, until the money arrives — only where no request can be opened at all (cash, no payment found) does the old HIGH ticket remain, with a `booking_cancelled_unrefunded` pause. A refund failure never blocks the cancellation: releasing the slot matters more.

**Every refund entry point is a refund request now** (vendor, legacy admin, booking, delivery-fee, seller-cancel D-4); the ports behind `RefundRequestService` are registered by `initializeRefundDomain()` (`payments/refund.bootstrap.ts`, called from `lifecycle.ts` before the listener — until then every request refuses with `REFUND_PORT_NOT_REGISTERED`), and `RefundCashRecheckWorker` re-checks COD refunds waiting on cash nightly. Pinned by `npm run test:refund-entry-points`.

**The customer surface is `/api/customer/bookings`** (list · detail · cancel · reschedule), beside `/customer/orders`. Before it, a customer could pay and then do nothing — `cancelBooking` was fully written, complete with `assertCancellationAllowed`, and simply had no route, so the vendor's cancellation policy was enforced *nowhere*. `UnpaidBookingCancelWorker` sweeps confirmed-but-unpaid bookings (never `pending` ones, which await the vendor).

**The completion balance is REQUESTED, never auto-charged.** `CompletionPricingService` used to compute a shortfall, bury it in `metadata` and stop. It now writes a first-class `booking.settlement` (`finalPrice`, `balanceDue`, `balancePaid`, `creditDue`, indexed for the vendor's outstanding-balance report) and asks the customer for it (`booking.balance.due`). Three rules hold it together:

- **The balance is measured against what was PAID, not what was quoted.** `max(0, finalPrice − amountPaid)`, where `amountPaid` is 0 unless the booking is `paid`. Comparing to `priceSnapshot` billed an unpaid customer only for the overrun and let the original price vanish.
- **Charging is the customer's action.** They agreed to the quote, not to whatever the vendor settles at afterwards. They pay via `POST /api/customer/bookings/:id/pay-balance`, or the vendor records cash via `POST /api/vendor/bookings/:id/settle-balance` (clamped to what is owed, so a mistyped amount cannot inflate earnings).
- **A balance payment is a SECOND payment on the same booking**, discriminated by `PaymentTransaction.purpose = 'booking_balance'` (default `'primary'`, so no migration). Without it the webhook's already-paid early return swallows it. It splits through `splitBookingBalance`, which uses its own source id — `('booking', bookingId)` is already taken by the original — and matures immediately, since the completion that would otherwise start the hold clock has already happened.

`creditDue` (settling *below* what was paid) is **recorded, not refunded**, by explicit product decision — usually a goodwill discount the vendor hands back themselves. It is surfaced so it is at least visible.

**Every booking carries a NUMBER, and it is generated rather than written.** `BKG-2026-000123` — `booking/utils/booking-number.generator.ts`, stamped at creation on both creation paths (`createBooking` and the group/capacity one), never editable, no endpoint sets it. Deliberately the same shape as `Order.order_number` because a vendor reads both on one screen. Four things about it:

- **The sequence is an atomic `$inc`** on `sequence_counters` (`core/database/sequence.model.ts`), **not** `OrderNumberGenerator`'s `countDocuments() + 1`, which is a read-then-write race: two bookings committed in the same instant both count N and both claim N+1, and the second loses to the unique index. Orders survive that because a failed insert is a lost sale; a booking is worse placed to absorb it — the slot is already held. Orders are deliberately **not** migrated onto the counter in the same change; the counter is written generically so they can be.
- ⚠ **It is drawn OUTSIDE the creating transaction, and must stay there.** The counter is a single document, so incrementing it inside would make every concurrent booking conflict on that one row — an atomic increment turned into a retry storm. The cost is that a booking failing afterwards **burns its number**, so the sequence is unique and **not dense**: `BKG-2026-000042` does not mean "the 42nd booking of 2026". Do not report it as a count.
- **`null` on legacy rows, and not backfilled** (D-5). The schema path is deliberately not `required` — a required path would make `.save()` throw on every legacy booking, including on the cancel and settle paths, which load and save existing documents. Every reader has a fallback.
- **Uniqueness is a PARTIAL unique index** (`$type: 'string'`), so it tolerates those nulls; a plain unique index treats every missing value as the same null and would refuse to build. `npm run migrate:booking-number-index`.

**Customers are notified now** — see the notifications section. `BookingReminderWorker` fires ~24h before `startAt`, which the platform owed them: it records `no-show` against people it had never once reminded. Each sweep covers `[now+lead, now+lead+interval)` so consecutive passes tile exactly, and the idempotency key makes a replay harmless.

### Redis (`src/infra/redis/redis.factory.ts`)
Uses dedicated DB indices per feature (email tokens, booking slot locks, download tokens, connection codes, etc.). Connects lazily — **never at boot**, which is why the readiness probe treats it as non-required (see System operations above).

⚠ **4 and 9 are RETIRED, not free.** They held `wa_verify:{CODE}` and `tlgt:{token}` for the two account-linking mechanisms that `CONNECTION_CODE_DB` (13) replaced. They are left unassigned so a stale key from a pre-cutover deployment cannot be read back by whatever claims the number next. **10 and 16 were RECLAIMED in 2026-08-25 and that is a different thing** — 10 (`TELEGRAM_WINDOW_DB`) was reserved for a 24-hour service window *the Telegram Bot API does not have*, so nothing ever wrote it, and 16 was never a valid index at all.

⛔ **THIS SERVICE MAY ONLY ASSIGN 5–15, and both halves of that are load-bearing.**

**The ceiling is 16.** Redis's `databases` directive defaults to 16, so 0–15 are the only valid indices. Measured 2026-08-25: `CONFIG GET databases` → `16`, `SELECT 16` → `ERR invalid DB index`, and `CONFIG SET databases 32` → `ERR Unsupported CONFIG parameter` — it is **startup-only**, so raising it means editing a conf file and restarting every Redis this platform runs against. True of the compose stack too, whose three `redis:7-alpine` services carry no `command:` override. An index above the ceiling does **not** fail loudly: the connection opens, the `SELECT` errors, and any caller that fails open degrades to "never cached" with no symptom. That is exactly what had happened to `RECOMMENDATION_CACHE_DB = 16` — its cache had never once run since 2026-08-21, silently, because `related-products.cache.ts` correctly races a timeout and returns null.

**The floor is 5, because wi-admin owns the low indices.** It claims `ADMIN_SESSION_DB = 1`, `ADMIN_RATE_LIMIT_DB = 2` and `PERMISSION_CACHE_DB = 3` on the SAME Redis whenever the two services share one — which the compose stack avoids by giving each its own instance, and which a developer machine does not: both `.env` files point at `redis://localhost:6379`. Verified 2026-08-25, DB 1 held twelve live `admin-sessions:*` keys. **Check `admin/src/infra/redis/redis.factory.ts` before assuming a number is yours.** ⚠ `EMAIL_VERIFY_DB = 3` already collides with wi-admin's permission cache and is left alone deliberately: both are exact gets so neither reads the other's keys, and moving it would invalidate every verification link in flight for a problem the separate-instance deployment already solves. `test:system` refuses anything above the ceiling or newly below 5, with 3 baselined.

⚠ **TWO databases now hold two things each behind key prefixes, and that is a CONCESSION rather than the rule.** Eleven slots, thirteen things. `BOT_SURFACE_DB` (10) holds `bot:idem:` (DESTRUCTIVE — the duplicate-checkout guard) and `bot:geo:` (trivial); `CACHE_DB` (15) holds `geo:` (spends a rate-limited provider call to refill) and `related:` (free). What keeps it honest is that **the flush endpoint takes a prefix**, so each half stays independently clearable and each policy row states both radii rather than averaging them — and `BOT_SURFACE_DB` is prefix-only for exactly that reason. **A third pairing is not available**: the next feature wanting a logical database has to raise `databases` everywhere, or share one of these two.

⚠ **DB 0 is used and is NOT catalogued.** `InboundCalendarSyncService` writes `calendar_sync_lock:{vendorId}` there with a `PX` TTL, fail-open. The factory header used to claim nothing uses DB 0 — corrected 2026-08-25; the readiness-probe argument that rested on it survives, because the calendar sync is one optional consumer and a probe still provisions a connection where it is idle. It stays out of `REDIS_DB_CATALOG` because everything in that table is flushable and `db: 0` is refused there outright.

`REDIS_DB_CATALOG` is the table three separate features needed (`/system/dependencies`, `/system/cache`, the flush allowlist) and which previously existed only as trailing comments on the eight constants. The constants stay exported, so no call site changed.

Two accessors, and they are not interchangeable: `getRedisClient(db)` connects if needed (real work, and the cache flush); `peekRedisClient(db)` returns an already-open client or null and **never connects** (every diagnostics read). `redisClientSnapshot()` hands out data rather than handles — exporting the `clients` map would let a caller `quit()` a client out from under a live request.

### Live tracking integration (`src/modules/tracking-integration/`)
The whole jovi-mall half of the geo-tracker contract: the durable outbox (`models/tracking-outbox.model.ts` + repository), `services/tracking-outbox.emitter.ts` (**the only writer** — called by the nine producing transactions listed below, never from the event bus), `services/visible-agents.service.ts` (**the tracking authorization policy** — admin=all, agent=self, agency=agents on approved+active shipments, customer=agents on active orders, vendor=none), `workers/tracking-dispatch.worker.ts` (drains every 2s, HMAC-SHA256, POSTs), and `GET /api/tracking/visible-agents`.

`shipment.agent_released` is the reassignment release: it carries the **old** agent's id with a forced `shipmentTrackable=false, shipmentTerminal=null` verdict (a *release*, independent of the shipment's resulting `assigned`/`handing_over` status), so geo-tracker closes that agent's session and drops the agency/customer's visibility of them — without terminating the shipment, which a fresh session resumes when the replacement accepts.

**jovi-mall decides when geo-tracker tracks a shipment.** A geo-tracker *tracking session* is one shipment's tracking lifecycle, and geo-tracker has no shipment model — so it cannot start or end one on its own. Every outbox event therefore carries three verdicts computed here, in the source of truth, from the same `TRACKABLE_SHIPMENT_STATUSES` that drives agency visibility:

| Field | Scope | Effect in geo-tracker |
|---|---|---|
| `shipmentTrackable` | this shipment | `true` **opens** its tracking session; `false` closes it |
| `shipmentTerminal` | this shipment | `delivered`/`returned`/`failed` — closes it with the outcome stamped |
| `agentHasActiveShipment` | the whole agent | aggregate backstop: `false` closes every session; can open none |

`visibleAgentsService.shipmentTrackability(status)` is the policy. Note `rejected` and `pending_agency_reassignment` are **not** terminal — the shipment isn't over, it just left this agent, so geo-tracker *releases* the session instead. Verdicts are derived from the status the event was emitted **for**, not a re-read of the shipment, so a burst of transitions produces one honest verdict each rather than all reporting the final state. **Changing this shape means changing geo-tracker's `webhook/domain/entity.go` in the same change** — see the cross-service contract in `../CLAUDE.md`.

**Agent-action audit (Phase 6):** `services/agent-action-audit.service.ts` emits `agent.action` outbox rows describing an agent shipment action (pickup/delivery/return/cancel) and its outcome (attempt/success/validation/authorization/system failure). It is wired into `AgentCodController.collect` (the agent's own COD delivery — the full outcome spectrum) and, post-commit, into `ShipmentService.updateStatus`/`reject` (agency-driven lifecycle transitions on an agent's shipment — success). The dispatcher routes these rows to geo-tracker's `/webhooks/agent-actions`, which captures the agent's GPS and writes an immutable spatial-audit row. jovi-mall keeps the **business** event; geo-tracker keeps the **spatial** audit — the two never merge.

Inert when `GEO_TRACKER_BASE_URL` is unset — the outbox still fills, nothing dispatches. That is the intended local default.

**The outbox IS transactional now, and it was not until plan step 3.A.1 (X-1).** Every row is
written by `services/tracking-outbox.emitter.ts` **inside the transaction that made the change it
describes**, so a crash can no longer lose an event. `TrackingEventSubscriber` is **deleted** — the
event bus was the wrong transport for two reasons that cannot be worked around: it carries no Mongo
session, so a row reached through it is necessarily written after the state change has already
committed; and `publish` catches and logs every handler error, so the one hop with no retry was
also the one hop with no alarm.

**Nine write sites, and each one awaits its emit inside its own transaction:**

| Site | Emitter call |
|---|---|
| `ShipmentService` shared transition core | `emitShipmentStatusChanged` |
| `ShipmentService.reject` | `emitShipmentStatusChanged` (`rejected` — a release, not a terminal) |
| `ShipmentService._applyDeliveryConfirmation` | `emitShipmentStatusChanged` (`delivered`) |
| `ShipmentService.reassignAgent` | `emitAgentReleased` |
| `ShipmentService.releaseForAgentCancel` | `emitAgentReleased` |
| `CashCollectionService.collect` | `emitCodCollectionRecorded` |
| `CashCollectionService.autoCollectWithoutCode` | `emitCodCollectionRecorded` |
| `ShipmentAssignmentService.accept` | `emitShipmentStatusChanged` — **the session-OPENING row** |
| `AgentTrackingPolicyService.setTrackingAllowed` | `emitTrackingAllowChanged` (this method **gained** a transaction; it had none) |

Plus `agentActionAuditService.emitShipmentTransition(doc, role, session)` at the first two.

**One event type, `viewer.revoked` (team accounts, WP-11b), is about a VIEWER, not an agent, and its write sites are outside the nine.** One
agency staff session lost tracking access; the row carries `viewer_user_id` +
`viewer_team_member_id` and no verdict, and the dispatcher sends **exactly** `eventId`, `type`,
`viewerUserId`, `viewerTeamMemberId`, `occurredAt` (`buildTrackingDispatchPayload`, exported and
pure). Its one door is `team/events/viewer-revoked.emitter.ts` → `emitViewerRevoked(input,
session)` (session REQUIRED; it reads the `team_members` row back in the session and writes only
for an agency row of that agency held by that person). Callers: the team verbs (suspend, remove,
member/role PATCH losing `tracking.view`, leave), the plan-quota seat step, and the closure
manifest (`endTeamPresenceOfPerson`, `retireTeam`). ⚠ geo-tracker's consumer (`afe5497`) must be
deployed first — an older one marks the unknown type processed and the revocation is lost.
Contract: `api-doc/tracking/live-tracking.md` § The outbox event types.

⚠ **`_emitTrackingStatusChanged` (and the identically-named method on `ShipmentAssignmentService`)
is now BUS-ONLY.** Both keep their names and their `eventBus.publish` because in-process consumers
need the event — the customer notification stack and `assignment-event-subscriber.ts` — but neither
reaches geo-tracker any more. **A new status-changing path needs its own emitter call inside its own
transaction; publishing the event is not enough.** Both docstrings say so in their first lines.

**One status write deliberately emits nothing:** `assignPendingByOrderId` (`pending → assigned`, at
checkout). The shipment has no `agent_id` yet — agents bind at `accept` — and geo-tracker's webhook
no-ops on an empty agent id, so there is nobody to track. It publishes `shipment.assigned`, which is
a different event with different consumers, and it never fed the outbox.

**The boundary this establishes, and it is worth stating as a rule:** *nothing that crosses a
service boundary rides the event bus.* The bus is in-process only, and after step 3.A.1 it has no
cross-service consumer at all. A census (73 publish sites, 84 distinct event names, 54 subscribed)
confirms **no subscriber anywhere reaches `TrackingOutboxRepository`, `trackingOutboxEmitter` or
`agentActionAuditService`**. Keep it that way: a durable, ordered, retryable delivery needs a
transaction, and the bus cannot offer one.

**What the bus's lossiness still costs (R-2), stated rather than implied.** 32 of the 84 published
names have **no subscriber** and collapse to `eventBusPublishedTotal{event_type="unhandled"}` —
mostly deliberate audit/future-consumer hooks (`ticket.*`, `store.*`, `agent.*`, `earnings.*`,
`cod.remittance.*`). Two are worth knowing: `vendor.order.${newStatus}` in `vendor-order.service.ts`
builds its name by interpolation and nothing subscribes to any of them, and
`cod.collection.recorded` became unhandled at step 3.A.1b — deliberately, since its publish is a
documented future-consumer hook and its outbox row now comes from the transaction instead. **No
event is subscribed-but-never-published**; there are no dead handlers.

Of the handled ones, only the two money splits have a recovery sweep when a handler fails
(`recoverMissedCodSplits`, `recoverMissedDeliverySplits` in `EarningsReleaseWorker`). **The four
notification stacks have none** — a handler that throws leaves a log line and nothing else, and the
customer is simply never told. That asymmetry is R-2's remaining cost. The durable replacement (J8)
is deferred, and ADR-013 D-2 argues against building a Redis hop as a bandage; agreed, and it means
this stays open rather than fixed.

### Messaging connections (`src/modules/channel-connections/`)

**One mechanism connects any messaging channel to an account, and the code travels bot → user → platform.** It replaced two flows that shared nothing: WhatsApp minted a 16-hex code into a `wa` sub-document duplicated on **four** role models (with an `update_other_roles` flag to fan it out, and no uniqueness index anywhere, so two accounts could claim one number), while Telegram minted a deep-link token into a user-scoped `telegram_links` collection. Both had the *platform* mint the secret.

Now the **bot** mints. A user sends `/connect`, the bot answers with a 6-character code stored against the *messaging identity* it can actually observe, and `POST /api/me/connections` binds that identity to whoever is authenticated. Neither half is told something it cannot verify.

Five things are load-bearing:

- **It binds to the User, never a role entity.** One person has one WhatsApp number. `channel_connections` carries two unique compound indexes: `(user_id, channel)` — one connection per channel per account — and `(channel, external_id)` — one account per messaging identity, which is the constraint WhatsApp never had. `autoIndex` fails *silently*, so `npm run verify:connections` is the only place they are proven to build.
- **Six characters is 2^30, which is NOT enough on its own.** Four guards make it safe: `issue()` revokes the identity's previous code so the guessable set never accumulates; `consume()` is atomic so a code cannot be spent twice; a per-account attempt counter (5 per 10 min) bounds guessing; and `CONNECTION_CODE_POLICY` — the service's **first Layer C limiter** — bounds it again at 30/min per **IP**. The last two key on different axes deliberately: accounts are free to mint, so an account-scoped limit alone bounds nothing. Remove one and the code length becomes the whole defence.
- **The bot webhooks are authenticated now, and `/connect` is why.** They were open — no secret, no signature, unlike geo-tracker's HMAC and the payment gateways' — which was tolerable while they only *redeemed* a code somebody already held. `/connect` makes them **mint** one for whatever identity the request names, so an open endpoint lets anyone mint a code against a stranger's number and attach it to their own account. `BOT_WEBHOOK_SECRET` + `X-Webhook-Secret`, timing-safe. ⛔ **Unset REFUSES THE BOOT, in every environment, since GAP-011 (2026-08-26)** — `assertBotWebhookSecretConfigured()` runs beside `assertSigningSecrets()`, and `reportBotWebhookGuard` still prints the state. It used to refuse in production and warn in development, on the argument that an open dev webhook could at worst mint a connection code; GAP-002 removed that bound, because registration is dispatchable now with no consent step and an open webhook creates platform accounts against strangers' numbers. Setting it means setting it on the automation layer too.
- **`/connect` reads the sender from the CONTEXT, never the payload.** The controller puts `wa_phone_id` / `chat_id` there from the webhook's own fields; the payload is caller-supplied and carries cosmetic name/handle only. The deleted `link` command read `payload.wa_data.wa_phone_id`, which is the same trust mistake one layer down. Source-scanned.
- **The reply is RETURNED, not sent.** The command result carries `message` and the automation layer relays it. Sending from here would mean two outbound APIs, two failure modes, and a code minted whether or not anyone received it. It is also the one piece of outbound copy in this service that is **English only** — localisation reads `preferred_language` off a role entity, and at `/connect` time there is no account to read.
- **`CONNECTION_CODE_EXPIRED` and `CONNECTION_CODE_INVALID` are different answers**, and the key TTL is what buys that: it is validity **plus a grace window**, with `expiresAt` in the record deciding redeemability. A store whose TTL *is* its validity can only ever say "invalid", which is the wrong thing to tell the common failure (a slow user). The bounded cost is a small oracle, accepted here because the code names no account — contrast `AUTH_RESET_TOKEN_INVALID`, which stays undifferentiated because a reset token does.
- **The consume is a Lua script, not `GETDEL`.** `GETDEL` needs Redis 6.2 and the dev Redis here is **3.0**, where it is an unknown command — caught by `verify:connections`, invisible to any source scan. A script is atomic from 2.6 and is the shape `core/jobs/worker-lock.ts` already uses. It must never become a `get` then a `del`: that is exactly what made the old Telegram token redeemable twice while its docstring called it single-use.
- **The alphabet excludes I, L, O and U**, and `normalizeConnectionCode` maps `O→0`, `I/L→1` on both the mint and the redeem side. Because no *generated* code can contain those glyphs, normalization only ever rescues a mistyping user and can never collapse two live codes — `test:connections` asserts every generated code is a fixed point of it.
- **The endpoints are under `/api/me`, deliberately not `/api/webhooks`.** That prefix is exempt from rate limiting and from maintenance windows, and both predecessors had inherited those exemptions purely by being routed next to a webhook. Under `/api/me` the redeem endpoint gets Layer B on top of its own attempt counter. `test:connections` source-scans for it.

`external_id` **never leaves the service** — `domain/identity-mask.ts` renders `••••1234` or `@handle`, and the DTO has no expanded variant. Telegram's old `isActive` toggle is gone with the rest: it muted delivery *and* made `telegramVerified` report `false`, so a connected user was offered "Connect" again.

**The linking rules are a closed table** (`ConnectionService.redeemCode`): unconnected → bind; already this account → **idempotent success**, no second row; another account → `409 MESSAGING_IDENTITY_ALREADY_LINKED`, never a silent transfer, and the refusal names no account because the caller already knows the *identity* and must not learn who else holds it. A code is spent by the attempt, so even a refusal means "send `/connect` again".

Contract: `api-doc/connections/README.md`. Covered by `npm run test:connections` (100, no DB) and `npm run verify:connections` (23, NEEDS Redis + Mongo).

### Messaging login (`src/modules/messaging-login/`)

The module owns **bot-initiated account access**: resolving a messaging identity to an account,
the Telegram contact-share handshake, and the two credentials that follow — `/login` (a
customer session) and `/reset-password` (a password-reset link, any role).

**A customer sends `/login` to the bot and gets two credentials for ONE session** — a magic
link and an 8-character code. Either signs them in, using one kills the other, both die in ten
minutes. It shares `/connect`'s webhook, command bus and code alphabet and **nothing else**,
which is why it is a separate module: `/connect` mints a credential for a messaging identity
nobody owns yet, this mints one that **grants a session on an existing account**. Folding them
together would put a passwordless login path inside the module every notification service
imports, and make one blast radius look like the other.

**The session is always `customer`.** The role is a literal in `MessagingLoginService`, never
read from a request or from the stored record, and a customer role is **never auto-provisioned**
— a vendor who messages the bot is told to use their password.

- **Identity resolution is a three-step ladder** (`identity-resolver.service.ts`), and it reads
  `channel_connections` rather than a new column: that collection already *is* the
  `(user, channel, external_id)` mapping, with unique indexes both ways, and a second one would
  drift. (1) the identity is already bound — instant, both channels. (2) **WhatsApp only:**
  `wa_phone_id` IS the sender's number, so it matches `login_phone` directly; the connection is
  persisted so step 1 serves every later `/login`. (3) **Telegram only:** a `chat_id` matches no
  column anywhere, so the bot asks for a verified contact.
- ⚠ **`wa_phone_id` arrives as BARE DIGITS and `login_phone` is strict E.164**, and the shared
  helpers do not bridge that gap — `toE164('237600123456')` is `null`. A naive
  `findByPhone(wa_phone_id)` therefore matches **nothing, for every user**, while looking
  perfectly implemented. `messagingPhoneToE164` prepends the `+` when the value is all digits;
  Telegram's `contact.phone_number` has the same inconsistency and goes through the same
  function. Both suites carry a bare-digits fixture — it is the single easiest way to ship this
  broken.
- ⚠ **The Telegram contact guard is the whole security of that path.** A user can share somebody
  else's contact card and it arrives in the same shape, so only a contact whose `user_id` is the
  sender's own is accepted; missing or mismatched is refused outright (`400
  MAGIC_CONTACT_UNVERIFIED`), never treated as a hint. The comparand is the **context's**
  `chat_id`, not a payload `from.id` — in a private chat they are the same number, and taking
  both sides from the payload would make the guard forgeable by anyone reaching the webhook.
- **One record, several pointers, on `LOGIN_CODE_DB` (14).** `login:session:{id}` holds the
  record; the link, the code and the messaging identity are keys pointing at it. Spending is one
  atomic delete of the **record**, which is what makes "using either kills the other" true
  without a second source of truth. It stores **ids, never a snapshot** — every gate
  (status, role, customer profile) is re-checked at **redemption**, so a suspension inside the
  ten minutes is seen.
- ⚠ **The grace window is on the credential pointers too, not only the record.** A pointer
  expiring at plain TTL could never resolve to its record, so `MAGIC_*_EXPIRED` would be
  unreachable and every late user would be told INVALID. The *identity* pointer keeps the
  validity alone — an expired session needs no revoking.
- **Key names are hashed; values are not.** `/system/cache/keys` lists key names and offers no
  value read, so a raw token there is a live session credential on the ops surface and a raw
  phone number is personal data in a listing. `digestForKey` covers the token, the code, the
  identity and the attempt counter. This goes further than `channel-connections`, deliberately.
- ⚠ **`MAGIC_CODE_INVALID` is ONE code for four situations** — wrong code, unknown identifier,
  expired-and-swept, and a code/identifier mismatch. Splitting any of them makes the endpoint a
  registration oracle answering "is this phone a customer here?" for any number, with no account.
  `MAGIC_CODE_EXPIRED` is reached only *after* the code is matched to the record's own account.
- ⚠ **Two identifiers match a typed code, and `/login` and the code do not find an account the same
  way** (2026-11-03). `/login` reads `channel_connections` first, so a number linked with `/connect`
  reaches an account whose `login_phone` is a different one. So the WhatsApp number that requested
  the code matches as well as the account's own phone or email. WhatsApp only, because a Telegram
  chat id merely looks like a number, and the session is always the record's account.
- ⚠ **The magic link points at `STOREFRONT_URL`, never `API_PUBLIC_URL`, and the page POSTs the
  token.** WhatsApp and Telegram *fetch* URLs to build preview cards, so a `GET` that signed you
  in would be spent by the crawler before the user tapped — a dead link, every time.
- **The redeem routes sit under `/api/auth`** so they inherit the 20/min credential bucket;
  `rate-limit/auth-paths.ts` is an allowlist, so *not* naming them there is how they get it.

**`/reset-password` is the same ladder with a different gate, and it serves EVERY role.**
`resolveForReset` runs steps 1–3 exactly as `/login` does and then checks only that the account
is active — no customer role, no customer profile. A password belongs to the `users` row, so
gating it on the customer role would lock out precisely the people most likely to have one to
forget (customers largely do not have a password at all). It is therefore the only self-service
recovery a vendor or agency has from a chat, **and** the route by which a passwordless customer
acquires a real password.

- **It is a new ENTRANCE, not a second reset mechanism.** `PasswordResetService.issueResetLinkFor`
  shares `mintToken` and `buildResetLink` with the email/WhatsApp path, so the token, its 30
  minutes, its `password_reset:` key space and its redemption at `POST /auth/reset-password`
  are the existing ones — including the `password_changed_at` stamp that makes a reset revoke
  every live session. A second store is how the two entrances drift on single-use or on
  expiry; `test:messaging-login` asserts there is exactly one `randomBytes(32)` and one
  `/reset-password?token=` in that file.
- **It may say "no account" where `POST /auth/forgot-password` may not.** That endpoint must
  answer identically for a real and an imaginary account because an anonymous caller chooses
  the identifier; a bot caller has already proved they control the number, so the oracle does
  not exist. Same reasoning as `/login`.
- **No identity-scoped revocation, deliberately** — unlike `/login`'s credentials. A reset
  token is 2^256, so several live at once is not a guessing risk, and the email path has never
  revoked either; adding it on one path only would make the two disagree for no gain.
- **Link previews are harmless here**, unlike the magic sign-in link: this URL is a page whose
  token is spent by the form's POST, so a crawler fetching it changes nothing.

⚠ **The Telegram contact-share now serves TWO commands, so it needed state.** Both commands hit
the same wall on an unknown chat and answer it with the same keyboard, but the contact that
comes back says nothing about which was asked. `pending-intent.store.ts` records it when the
prompt is rendered and `login_contact` reads it. The original design note said no Redis state
was needed there — true while there was one intent. Three properties: the state is **ours, not
n8n's** (a workflow we do not version or test must not hold security-relevant state, and a
third command would mean re-editing it); it is **a hint, never an authorisation** — the contact
guard, the ladder and the refusal table all run identically, so a lost key degrades to the
default; and **the default is `login`**, the lesser outcome, because defaulting to `reset` would
hand a reset credential to somebody who never asked.

**Customers are passwordless in practice, and that changed registration.** `RegisterSchema` no
longer requires `password` for `role: 'customer'` and **strips one if sent** — honouring a
caller-supplied password would create accounts whose password somebody else chose and knows.
`AuthService.register` mints a random one (`core/auth/system-password.ts`, 32 bytes base64url,
under bcrypt's 72-byte truncation limit) so `password_hash` stays `required: true` and the reset
flow has something to replace. Every other role is unchanged, and `role` still defaults to
`vendor`, so an old body with neither field is refused exactly as before. Consequence:
**`POST /auth/login` always fails for a customer who has never reset**, so the storefront must
route them to the messaging flow rather than showing a password field that cannot work.

⚠ `telegram.controller.ts` used to flatten **every** webhook error into `INTERNAL_SERVER_ERROR`,
keeping only the message — so a command raising a deliberate code had it erased. An `AppError` is
now forwarded unchanged; that is what lets `MAGIC_CONTACT_UNVERIFIED` be distinguishable from a
null-pointer bug.

**The feature is inert without n8n work** (outside this repo): map `/login` **and
`/reset-password` → `reset_password`**, relay `message` verbatim, render a `request_contact`
keyboard on `requestContact: true` (**both** commands can return it), post an inbound `contact`
as `login_contact` **with `user_id`** (one mapping serves both — this service decides which it
completes), relay `error.message` on a 400, and disable link previews.

Contract: `api-doc/auth/magic-login.md`. Covered by `npm run test:messaging-login` (158, no DB —
it drives the real store against a fake Redis) and `npm run verify:messaging-login` (37, NEEDS
Redis + Mongo — it boots the app in-process, redeems over real HTTP, and proves a bot-minted
reset token really changes a **vendor's** password and that the old one stops working).

### The curated bot surface (`src/modules/bot-surface/`) — GAP-001

**The door the automation layer acts through**, and the only way anything can act *as a
customer* without holding a customer session. A closed set of named operations at
`/api/internal/bot/*` — **106 rows in `BOT_ROUTES` (re-measured 2026-10-04, W-H), 9 of them `DELETE`** — each
delegating to the same service the customer API calls, with a customer id the backend
resolved from a **messaging identity**. Contract: `api-doc/n8n/bot-surface.md`; the plan it
was built from is `api-doc/n8n/BACKEND-GAPS.md` § GAP-001, and the tool-parity work on top of
it is `api-doc/n8n/MCP-PARITY-PLAN.md`.

⚠ **Do not trust the count in the sentence above over the table.** It read "Forty-five named
operations" while the table held 81, and the same sentence had already been wrong about the
`DELETE` rows twice. `test:bot-surface` § 1 asserts the table against `catalog.json` row for
row; that assertion is the contract, and this paragraph is orientation.

**Not a proxy and not a session mint**, and the second is the load-bearing half. A route
forwarding arbitrary paths would make whatever the customer API grows next reachable from a
chat window with no decision taken. And **no customer bearer token is ever issued** — a
passwordless customer has no session-revocation path at all (`password_changed_at` is this
service's only lever and they have never set it), so a compromised automation layer must not
be able to hold customer sessions. `test:bot-surface` scans the module for `issueTokenPair`,
`setAuthCookies` and the login-session store.

⚠ **TWO credentials guard it, not one.** `INTERNAL_SERVICE_TOKEN` *and* `BOT_WEBHOOK_SECRET`.
A leaked service token already opens the agent and shipment surfaces; it must not also open
every customer's cart, orders and addresses. The two secrets are held by different parts of
the deployment and rotate on different schedules.

⚠ **The identity is never a parameter.** No route takes a `customerId`, a `userId` or a
token; the envelope is `.strict()`, so one sent anyway is a **400** rather than a silently
stripped field. That is the rule `/connect` already enforces — the deleted `link` command let
a caller name somebody else's number, and on a surface reaching carts and addresses a
caller-supplied identity is account takeover rather than a leak.

**It REUSES `LoginIdentityResolver` rather than reimplementing it**, which is what keeps the
E.164 repair from being got wrong a second time: `wa_phone_id` arrives as bare digits while
`login_phone` is strict E.164, and a hand-rolled `findByPhone(externalId)` here would match
NOTHING, FOR EVERY USER, while looking perfectly implemented. Resolution binds the identity on
success (as `/login` does) and binds nothing on a refusal.

Five things are load-bearing:

- **One route TABLE, four consumers** (`domain/bot-route-table.ts`, which imports *nothing*).
  The router mounts from it, the idempotency guard reads its `mutating` column, `maintenance-
  mode.ts` reads it to tell a bot read from a bot write, and `test:bot-surface` asserts it
  against `api-doc/n8n/tools/catalog.json` row for row. A hand-kept list in any of the four
  drifts from the other three, invisibly. Two guards run at IMPORT and refuse to boot: a
  shadowed route (`/orders/:orderId` above `/orders/list` — this service has been bitten by
  route order twice) and a handler registry that is not closed in both directions.
- **`Idempotency-Key` is REQUIRED on every mutating route**, and `POST /checkout` is why: it
  is not idempotent underneath, so a retried chat message creates a second set of orders and a
  second thirty-minute stock hold. The record is scoped to `(resolved identity, key, request
  fingerprint)` — a key reused for a *different* request is refused rather than answered — and
  **only a 2xx is stored**, so a 422 releases the key and the caller may retry it.
  ⚠ **This guard FAILS CLOSED**, unlike `FailOpenStore` and `withWorkerLock`. Their absence
  costs one window of allowance or one overlapping sweep; this one's costs a second set of
  orders on a money path, at exactly the moment retries are most likely.
- **Every route is a POST, a PATCH or a DELETE — never a GET.** The identity envelope is a
  body, and a messaging identifier in a query string is a real person's phone number written
  into every access log on the path. ⚠ That is also why `readonly` maintenance needed its own
  branch: this surface's *reads* are POSTs, so the ordinary safe-method rule refuses all of
  them, and a window meant to leave reads working would 503 "where is my order?".
- **Coordinates never leave the backend (GAP-005).** `/geo/search` returns an opaque
  single-use `candidateRef` and `POST /addresses` takes only that. Two reasons, and the second
  has already cost this platform something: a machine that can build a `geo` object can build a
  wrong one, and **a null inside the 2dsphere-indexed saved-address array makes the whole
  customer document unwritable**. The builder writes no `location` key at all.
- **`codCollections[].deliveryCode` is stripped from BOTH order reads.** It is a payment
  credential — what the customer hands the agent to prove they paid — and on the customer API
  it rides along because a browser is showing it to its owner. Here it would land in a model's
  context on every "where is my order?". Disclosure happens once, through the dedicated
  `/orders/:orderId/cod-code`. GAP-001 named only the group read; both are built by the same
  projection, so closing one alone would have been pointless.

⚠ **ONE Redis database, `BOT_SURFACE_DB` (10)**, holding both stores behind key prefixes —
`bot:idem:*` (24 h) and `bot:geo:*` (30 min) — and **prefix-only** in the flush policy, because
a whole-database flush would take the duplicate-checkout guard along with the harmless half.
That merge is a concession forced by the index budget (5–15, eleven slots), not the rule; the
reasoning and the two pre-existing defects it surfaced — `RECOMMENDATION_CACHE_DB = 16` above
the ceiling with a cache that had never run, and `EMAIL_VERIFY_DB = 3` colliding with
wi-admin — are in `infra/redis/redis.factory.ts` and in the Redis section above.

**Two gaps beside it are still OPEN and the surface is usable without them:** GAP-006 (rate
limiting — the automation layer is a single IP for every customer and Layer A is IP-scoped at
1200/min) and GAP-007 (a per-tool audit trail).

#### Support routing (GAP-004, 2026-08-26)

`POST /support/context` — **who the customer should be talking to.** Contract:
`api-doc/n8n/bot-surface.md` § 12. Code: `services/support-context.service.ts`.

⚠ **The one route on this surface that COMPOSES rather than delegates**, and the exception is
the point: every input already existed (the store's contacts, the order list, the shipment's
agency), but the *ladder that joins them* existed nowhere — so it lived in n8n, in three
round-trips, as a routing policy nobody could test. That is what GAP-004 was on the list for.
Every fact still comes from an existing repository; only the order of consultation is new.

Four things are load-bearing:

- **The rungs are not filtered by `scope`.** The subject resolves first (hint order → hint
  product → most recent order → most recently viewed → `recentProductCode` → nothing) and the
  scope narrows the answer afterwards. `scope: 'agency'` against a product is a legitimate
  `409 BOT_SUPPORT_SCOPE_UNAVAILABLE`, never a reason to climb on looking for *some* order —
  that would answer about a purchase the customer is not looking at.
- **The two refusals answer different questions, and neither is reachable from `auto`.**
  404 `BOT_SUPPORT_NO_CONTEXT` is "nothing to route from at all"; 409 is "there is a subject
  and this party does not exist for it". `auto` and `platform` end at GAP-004's own last rung
  — *nothing → platform only* — because a customer who says "I need help" having never
  ordered should be offered a ticket, not told nothing was found. The spec's error table and
  its ladder contradicted each other here; both are true now, on different requests.
- ⚠ **The delivery company is read from the order's SHIPMENTS, never from
  `items[].delivery.agency_id`.** The item carries an agency from checkout onward, but
  `GET /api/customer/orders/:orderId/shipments` is the only place this platform has ever
  disclosed which agency carries a parcel. Reading the item would make this the first door to
  name one the customer has not been told about — and one that reassignment can still change.
- **A hint that does not resolve is REFUSED** (`ORDER_NOT_FOUND` / `CATALOG_PRODUCT_NOT_FOUND`),
  never fallen through to the recency ladder. The reply names its own subject, so a
  fall-through produces a confident sentence about the wrong thing — which is what
  `must_echo` exists to prevent. `hintOrderId` takes an order NUMBER as well as an id, and
  wins over `hintProductId`.

The ladder is unit-tested DB-free because every fact it reads comes from an injected port
(`test:bot-surface` § 9) — the policy is the deliverable, so the policy is what is pinned.

#### Registration on first contact (GAP-002 + GAP-011, 2026-08-26)

**GAP-002 is BUILT**, and two of its five written design decisions were **reversed by the
product owner** in the process. Contract: `api-doc/n8n/bot-surface.md` § 11. Code:
`services/bot-registration.service.ts` + `domain/bot-onboarding.ts`. Verified by
`npm run verify:bot-registration` (73, NEEDS Mongo + Redis).

**`POST /identity/sync` is called on EVERY inbound message** and upserts the customer from
the messaging identity — there is no `identity/register` and no `consentToken`.
`POST /identity/onboarding` then collects the profile one step at a time. Both are the only
rows in the route table flagged **`anonymous`**, which is a new column: on those,
`requireBotIdentity` resolves *softly* and hands the handler `caller: null` plus the raw
envelope rather than refusing. That column exists because `requiresCustomerRole` could not
serve as the seam — `identity_resolve_sender` is `false` there and must still refuse an
unresolved sender.

⚠ **D-2 reversed: there is no consent step.** The account is created silently on the first
message. The written argument against that — creating an account is a durable act with a
data-protection footprint — is unchanged and was accepted as a **cost**, not settled.

⚠ **D-3 reversed: a business account IS upgraded.** A vendor, agency or agent messaging the
bot acquires a customer role and profile instead of the `not_customer` refusal, via a third
**`register` intent** on `LoginIdentityResolver` whose gate checks only that the account is
active. **The consequence reaches outside this surface**: once that role exists,
`resolveForLogin` succeeds for them, so the bot `/login` command mints them a customer
session where it used to refuse. `/reset-password` still resolves against their real roles.

**The checklist is STORED on `Customer.bot_onboarding`, not derived** — four ordered steps
(`phone` → `name` → `email` → `address`), the first two required. Field presence cannot tell
"not asked yet" from "asked, and they declined", so a derived checklist would ask a customer
for their email on every message for the rest of the account's life. `phone` is first because
an unbound Telegram `chat_id` has no account to record anything on, so the contact share is
the only actionable step in that state. It is a **separate axis from `onboarding_step`**,
which stays `max: 0` and still means "no dashboard onboarding".

⚠ **A suspended account is REFUSED, never routed around.** Without that branch the
"no account" fallthrough creates a *second* account the moment the first is suspended — an
administrator's decision undone by the suspended person sending one message.

**GAP-011 shipped with it: `BOT_WEBHOOK_SECRET` is now REQUIRED IN EVERY ENVIRONMENT** and
`assertBotWebhookSecretConfigured()` refuses the boot without it. Registration is
dispatchable with no consent step, so an open webhook creates platform accounts against
strangers' phone numbers at scale.

⚠ **GAP-002's own abuse bounds (3/hour per identity, 10/hour per address) are NOT built.**
They were part of the consent step's safety case and the consent step is gone. GAP-006 is
where they belong.

#### `error.customerMessage` — the one envelope change

**Every `/api/internal/bot/*` failure now carries a second message, written for the customer,
in their language** (`domain/bot-error-copy.ts`; `en · fr · pt · es · ar`). Added at the
product owner's request 2026-08-26, and the premise it corrects is written into
`DEFAULT_ERROR_MESSAGES`' own bot block: that block says its copy is for the AUTOMATION LAYER
because n8n turns an outcome into words. **n8n has no copy table and no translator** — it can
relay a string. So an error whose only human-readable half is *"No platform account is bound
to this messaging identity"* reaches a customer as that sentence or as nothing.

Four properties:

- **It is ADDED, never a replacement for `message`.** Two audiences, two strings — an
  operator reading *"Something went wrong. Please try again."* in an incident has been told
  nothing.
- **Always present, for all 623 codes.** Per-code copy exists only where being specific
  changes what the customer *does*; everything else falls back to a sentence keyed on the
  nine-value **category**, which is derived and always present. There is no path by which a
  raw code reaches a chat window.
- **The language is stamped on `req.bot` while the request is still HEALTHY** — from
  `preferences.language`, or the envelope's hint before an account exists. Resolving it in
  the error handler would mean a database query on the failure path, at the moment the
  database is the most likely thing to be broken.
- **Absent off the bot surface.** The four dashboards ship their own localised copy and
  branch on `code`; a server-chosen sentence would be a second source of truth for wording
  they already own.

A half-translated entry **refuses the boot** (`assertBotErrorCopyComplete()`), the same
completeness assert the four notification stacks run.

#### `reply` — the channel-ready request body (2026-08-26)

**Every bot response now carries a top-level `reply: { channel, method, body }`** — the
complete Telegram / WhatsApp Cloud API request body, which the automation layer POSTs
unmodified. Contract: `api-doc/n8n/bot-surface.md` § 14. Code:
`domain/channel-reply.ts` (the renderer) + `domain/bot-chrome-copy.ts` (button labels) +
`middlewares/bot-reply.middleware.ts` (the interceptor).

**It is the THIRD time the same false premise has been corrected**, and that is the thing to
notice. `error.customerMessage` moved failure copy server-side; `next.prompt` moved question
copy; this moves the *request*. Each was reported as a defect, each rested on
*"the automation layer will handle the presentation"*, and n8n has no copy table, no
translator and no reason to know WhatsApp's twenty-character button cap.
`ARCHITECTURE.md`'s "PLATFORM RENDERER … the ONLY place platform-specific code lives" is
amended, not deleted: the box was right about the shape, wrong about the address.

Six properties:

- **Top-level, a sibling of `data`/`error`, on success and failure alike** — so one n8n
  expression serves every response. Nested beside the copy it renders would have cost a
  branch per shape, and `/geo/search` returns a bare array with nowhere to nest.
- **Absent, never null, when the platform has nothing to say.** The common case is a
  finished onboarding checklist: that turn belongs to the model answering what the customer
  actually asked, and a cheerful "all done!" would talk over it.
- ⚠ **`method` is a PATH SEGMENT** appended to a base URL the caller holds
  (`…/bot<TOKEN>` · `…/v18.0/<PHONE_ID>`) — which is why no token, phone-number id or API
  version appears in any response body. It also makes `sendPhoto` a new value rather than a
  new n8n branch.
- **The recipient is `identity.externalId` and there is no parameter for it**, so this
  cannot become a send-to-anyone primitive on a surface reachable with a service token.
- ⚠ **`attachBotReply` is mounted TWICE** — above `requireBotIdentity` (that guard refuses by
  throwing, and `next(error)` skips everything below it) and below `botIdempotency` (the last
  `res.json` wrapper installed runs first, so this is what puts `reply` in the body *before*
  the idempotency guard captures it). Dropping either mount is silent: the first loses every
  identity refusal, the second replays a 200 with nothing to send. Pinned by source scan.
- ⚠ **`requireBotIdentity` now stamps `req.bot` BEFORE resolving**, which fixed a
  pre-existing hole: `service.resolve` throws, so the three identity refusals
  (`BOT_IDENTITY_UNRESOLVED` · `NEEDS_CONTACT` · `NOT_CUSTOMER`) carried **no
  `customerMessage` either** despite the copy table having an entry for each. So
  `BOT_IDENTITY_NEEDS_CONTACT` — whose copy says *"tap the button below"* — answered with an
  English operator sentence and no button.

Scope is deliberate: prompts, every error, the geo picker, the pay-link CTA. Carts, orders
and products stay **data for the model to narrate**. Covered by `test:bot-surface` § 11 (the
renderer, every branch, no DB) and `verify:bot-registration` § 9 (the wiring, over real
HTTP — a renderer nothing calls is the shape of the defect this closed).

##### ⭐ A determined answer is a BUTTON, never a typed word (2026-08-27)

**The rule for every turn built from here on: if the set of valid answers is known in
advance — skip · yes · no · which of these · which payment method — render buttons and put
a token in the id. Free text is only for what nobody but the customer can supply.**
Vocabulary and builders: `domain/bot-action-id.ts`.

The reason is parsing, not ergonomics. The email prompt used to end *"just say \"skip\" if
you would rather not"*, so a French customer typed *« passer »*, a Portuguese one `saltar`,
an Arabic one `تخطٍّ` — and something on the path back had to know five spellings of one
intent, **in the layer with no copy table**. It also forced the prose to teach an interface
instead of asking a question, and made `Skip`, `skip.` and `Passer !` three strings for one
meaning. A button fixes all three at once: **the label is translated, the id is not.**

- **Token shape is `<verb>:<argument>`**, self-describing because a tap arrives with no
  memory of the turn that produced it (the automation layer is stateless between turns by
  design). One verb today, `skip:<step>` → `{ step, action: 'skip' }`.
- ⚠ **Adding a verb means documenting its token → request-body mapping in
  `api-doc/n8n/bot-surface.md` § 14.6 in the same change.** A token nobody can map is a
  button that does nothing, and Telegram reports no error for an unhandled callback.
- ⚠ **A geo picker row carries NO verb** — its id is the bare `candidateRef`. Deliberate,
  and the same rule taken further: the ref *is* the value to post back, so the caller
  forwards what it received and transforms nothing. Refs self-identify (`gc_`).
- **`BotReplyIntent` grew `actions?` on the `text` kind** rather than a new intent. `choice`
  still means *pick one of these and nothing else*; a skip is an action beside an open
  question, and the customer may still type instead.
- ⚠ **On WhatsApp actions are ALWAYS reply buttons, never a list** — a list hides its rows
  behind a "Choose" tap, so the option would be invisible exactly while the customer is
  deciding whether to answer or decline. A `choice` still picks its control by content.
- ⚠ **Telegram cannot combine `inline_keyboard` with `remove_keyboard`** (`reply_markup` is
  a union), so a reply carrying actions does not clear a lingering custom keyboard. Bounded:
  the only one this service shows is the contact request, and the checklist order always
  puts a plain `name` prompt between it and the first action turn.

Three copy rules moved with it and one was **reversed**: `bot-onboarding-copy.ts` used to
require that a skippable step's prompt SAY it is skippable, and `test:bot-surface` asserted
that word was present. Both are inverted — the prompt is a plain question, and the test now
fails if any skippable prompt in any language contains a skip vocabulary again.

#### ⭐ Product cards, and the Telegram Mini App (2026-09-08)

**`bot-surface.md` § 14.3 used to end *"a product … is data for your model to narrate"*, and
that was right about ONE product and wrong about a LIST of them.** Narrating a list is what
shipped: five products as a numbered markdown list, no pictures, no price a customer could tap
and no way to buy — a catalogue read aloud. The model was doing exactly what it was asked, and
there was nothing else it could do: `BotReplyIntent` had five kinds and none of them was media,
and no `catalog_*` route existed on this surface at all (the nine in the catalogue are
`surface: public` and hit `/api/public/*`, so they carry no `reply`, no `customerMessage` and
no window `meta`).

Two routes now: `catalog_show_products` (`POST /catalog/display`) and `catalog_display_action`
(`POST /catalog/action`). Design record is `api-doc/n8n/bot-surface.md` § 14.8.

**The rule is narrowed, not reversed.** One product, a cart, an order, a support context — still
data, still narrated. A **set the customer is meant to choose from** is a rendering, and a
rendering belongs on this side of the wire for the reason every other one does.

Six things are load-bearing:

- ⭐ **`product_list` is the first intent that renders to SEVERAL messages**, which is why
  `renderBotReplies` exists beside `renderBotReply`. ⚠ **`reply` stays a single object on the
  wire, always**, and a multi-message turn gains a `replies` SIBLING that includes it. That
  field is read by an n8n expression this repository does not own (`$json.reply.channel`);
  widening it to an array would have broken every existing turn on both channels for a feature
  none of them uses.
- ⚠ **A WhatsApp carousel is a marketing-category TEMPLATE, and Meta sends it only with the
  exact card count it was approved with.** So five is a hard number rather than a maximum, a
  four-product answer takes the card path even where the template exists, and "See more"
  follows as its own message because a card takes at most two buttons. Gated on
  `WHATSAPP_PRODUCT_CAROUSEL_TEMPLATE`; unset renders interactive image cards, which need no
  approval and work inside the 24-hour window. ⚠ `whatsapp/handlers/media-carousel-message.handler.ts`
  builds `interactive.type: 'carousel'`, which **is not a Cloud API message type** — Meta
  rejects it. It has no callers, and neither do the two Meta-catalogue product handlers beside
  it (GAP-009). Nothing here builds on any of the three.
- ⛔ **Pictures are fetched SERVER-SIDE by Telegram and by Meta**, so a URL on a loopback,
  RFC1918 or carrier-NAT host is not a slow image — on Telegram the whole `sendPhoto` fails and
  the caption and keyboard go with it. `isReachableByPlatformServers` refuses those and the card
  degrades to text. `BOT_MEDIA_PUBLIC_BASE_URL` is what makes them appear; **`STORAGE_LOCAL_URL`
  points at a `100.64/10` Tailscale address on the development box**, which is the case that
  check was written against.
- **The Mini App is Telegram-only and mounted OUTSIDE `/api/internal/bot`, deliberately.** A
  browser cannot hold `INTERNAL_SERVICE_TOKEN` or `BOT_WEBHOOK_SECRET` — either in a page served
  to a customer's phone hands every viewer the whole bot surface. `/api/bot/miniapp/*` is
  authorised by an opaque handle naming one conversation's list for thirty minutes, the posture
  `pay-link.ts` established. ⚠ The handle is a **different string** from the `more:` set id: one
  travels in a callback payload, the other in a URL through a browser, and one string doing both
  jobs is how a payload token becomes a bearer credential. ⚠ The page carries its **own CSP** —
  `helmet()`'s `default-src 'self'` would refuse its inline script, its inline style and
  Telegram's `telegram-web-app.js`, and the customer would see a blank white screen with no error
  on this side.
- ⚠ **`add:`/`buy:` carry IDS and `more:` carries a set handle, and the asymmetry is the point.**
  A card sits in a chat history forever, so its buy buttons must not expire; `add:` plus two
  ObjectIds is **53 bytes against Telegram's 64**, which is why ids were chosen over slugs (an
  oversized `callback_data` is truncated SILENTLY and the button does nothing). "Show me more of
  that list" has no meaning once the list is gone, so `more:` is allowed to lapse.
- ⛔ **A SERVICE is drawn without buy buttons.** Found live: a seeded yoga class rendered a
  working-looking "Add to cart" whose every tap came back `400
  CART_SERVICE_PRODUCT_NOT_ALLOWED`. `CartService.addToCart` refuses a service by design, so the
  card offers Details instead — as a WhatsApp `cta_url`, because a URL cannot ride a reply
  button there.

**"Buy now" does NOT place an order**, and the copy says so. Checkout needs a delivery address
and a payment method, and a bot-registered customer routinely has neither (GAP-002 creates the
account on their first message and the address step is skippable), so both verbs add to the
basket and differ only in what the customer is told next.

⚠ **The display set is a THIRD prefix on `BOT_SURFACE_DB` (10)** — `bot:display:` and
`bot:miniapp:`, beside `bot:idem:` and `bot:geo:`. The 5–15 index budget is full and the ceiling
is 16, so there was no database to take; the flush policy there is prefix-scoped for exactly
this. Both are as cheap to lose as `bot:geo:` — the customer asks again and gets live prices.

Covered by `test:bot-surface` § 18 (31 assertions, no DB) and by `verify:bot-surface`. The n8n
half is `wi-mall-product-cards` (a tool sub-workflow that echoes the bodies to Redis, because an
MCP tool result lands in the model's context where a `sendPhoto` body can do nothing) plus four
edits to `wi-mall-core`.

#### Proactive messaging and the card page (GAP-012 + GAP-008, 2026-08-26)

Three routes: `messaging/window`, `messaging/notify`, and `payments/:id/pay-link`. Contract:
`api-doc/n8n/bot-surface.md` § 13 and `api-doc/payments/README.md`.

⚠ **The gap was NOT the window/template machinery, which had worked all along.**
`customer-notification-event-handler.service.ts` has branched free-form-vs-template on
`WhatsappService.canSendFreeMessage` since the customer stack shipped. Three other things
were wrong, and the first is the one that made every template unreachable:

- **A bot-registered customer had NO notification channel enabled.** `emailEnabled`,
  `telegramEnabled` and `whatsappEnabled` all default to **false**, and GAP-002's
  registration seeded none of them — so a customer created from a WhatsApp conversation got
  an in-app row and a push to a device token they do not have, and nothing on the channel
  they were writing from. `BotRegistrationService.seedNotificationChannel` now points them
  at the channel they arrived on, on the two paths that CREATE a profile and never on the
  backfill branch. Best-effort and self-catching: a preference is not worth failing a
  registration over.
- **`ticket.*` had no subscriber**, so "your support request was answered" reached nobody on
  any channel. Three situations now exist — `ticket.replied`, `ticket.awaiting_customer`,
  `ticket.resolved` — and `customerTicketSituationFor` is the pure policy (five of the eight
  statuses stay silent; `waiting_on_admin` and friends mean "somebody else has it"). ⚠ The
  gate that decides whether a ticket is a customer's is **`created_by_role`**, never "does
  this user have a customer profile" — since the D-3 reversal every bot user has one, so the
  weaker test would put a vendor's payout thread in their customer inbox.
- **None of the 18 `customer_*` templates were documented**, which is the same as not
  existing: an unapproved template fails on send and one nobody wrote down never gets
  approved. All 22 are now in `api-doc/notifications/whatsapp-templates.md` § 13, and
  `test:customer-notifications` fails if a situation is added without approval copy.

  ⚠ **That pass surfaced a defect that is NOT fixed.** Five situations' `bodyParams` do not
  cover their own copy — the missing placeholder is mid-sentence, so the approved body cannot
  say what the in-window sentence says, and `booking.balance.due` stripped down to a claim
  that is untrue about the money. Each carries a hand-written body and a ⚠ note. Widening
  those five is a Business Manager operation and was deliberately not done blind from here.

**`messaging/notify` takes a SITUATION from a closed set, never a message**, and the set has
**one** member. A free-text route could send nothing at all outside the service window —
which is the only situation it would be reached in — and would make ARCHITECTURE § 12's "no
proactive marketing" unenforceable by anything but good intentions. Everything else proactive
is a consequence of something the platform did, so the platform raises it itself.

**The card page (GAP-008) is the backend half only** — the page is frontend work and is not
in this repository. `payments/domain/pay-link.ts` holds the rules; three are load-bearing:

- **An opaque handle, not the transaction id.** Opening `GET /payments/:transactionId` up was
  declined on that route's own argument — ids are the only thing between one customer and
  another's payment record, so an unauthenticated read on them is walkable.
- ⚠ **It lives on the transaction, not in Redis**, unlike every other opaque handle here. A
  link sits in a chat and must survive a deploy, a Redis restart and an operator's **cache
  flush**; the 5–15 index budget is full besides. Revocation is not lost — the read
  re-derives its verdict from the live status, so a settled payment stops disclosing a client
  secret whatever its link says, and a re-mint overwrites the previous handle.
- ⚠ **Status is checked BEFORE expiry.** A customer who paid and comes back reads `settled`,
  never `expired` — the second reading invites them to pay twice.

`STRIPE_PUBLISHABLE_KEY` is read by this service now, and `.env.example` used to state the
opposite in as many words. A value starting `sk_`/`rk_` is refused and logged rather than
published.

### Key external integrations
- **Google Calendar** — OAuth 2.0 with encrypted token vault (`src/modules/integrations/calendar/`)
- **WhatsApp** — Meta Cloud API v18.0 (`src/modules/whatsapp/`) — outbound messaging + the bot webhook. Account connection is **not** here (see above)
- **Telegram** — Bot API sends + the bot webhook (`src/modules/telegram/`). Account connection is **not** here (see above)
- **Email** — a provider CHAIN: Brevo, Resend, SMTP (Nodemailer) and console, selected by
  `MAIL_PROVIDER` (`src/modules/mail/`). See "The mail provider chain" below; `chain` is the
  intended production setting

## Critical Files

| Purpose | Path |
|---|---|
| App bootstrap & middleware stack | `src/app.ts` |
| Route mounting | `src/api/index.ts` |
| Agent domain public surface | `src/modules/agents/index.ts` |
| Agent↔agency contract lifecycle + handshake | `src/modules/agents/domain/services/agent-contract.service.ts` |
| Agent/agency discovery (both browse directions) | `src/modules/agents/domain/services/agent-directory.service.ts` |
| Assignment eligibility rules | `src/modules/agents/domain/services/agent-eligibility.service.ts` |
| Tracking-allow policy (geo-tracker consumes) | `src/modules/agents/domain/services/agent-tracking-policy.service.ts` |
| geo-tracker integration seam | `src/modules/agents/ports/device-location.port.ts` |
| Agent domain config (all eligibility assumptions) | `src/modules/agents/config/agent.config.ts` |
| Article block vocabulary (the blog's security boundary) | `src/modules/blog/validators/article-body.validator.ts` |
| The bot surface's route table (four consumers, imports nothing) | `src/modules/bot-surface/domain/bot-route-table.ts` |
| The bot surface's identity resolution + refusal table | `src/modules/bot-surface/services/bot-identity.service.ts` |
| Error factory & AppError class | `src/core/errors.ts` |
| Error code registry | `src/core/error-codes.ts` |
| Base repository | `src/core/repositories/base.repository.ts` |
| Auth middleware | `src/api/middlewares/auth.middleware.ts` |
| Passwordless `/login` identity ladder (D-1, the E.164 repair) | `src/modules/messaging-login/services/identity-resolver.service.ts` |
| The Telegram contact-share guard | `src/modules/messaging-login/commands/login-contact.command.ts` |
| Storage factory/singleton | `src/core/storage/storage.factory.ts` |
| Geocoding provider abstraction | `src/core/geocoding/` (factory, `getGeocodingProvider()`, Nominatim adapter) |
| GeoAddress value object (all address sites) | `src/core/types/geo-address.types.ts` |
| Transaction manager | `src/core/database/transaction.manager.ts` |
| The migration ledger (model + the four status states) | `src/core/database/schema-migration.model.ts` |
| The migration runner (declared order, closed registry) | `scripts/migrate.ts` |
| Boot sequence + the ordered drain | `src/lifecycle.ts` |

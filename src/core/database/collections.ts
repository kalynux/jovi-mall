/**
 * Central Database Naming Registry
 *
 * Single source of truth for:
 *  - MODELS:      Mongoose model registration names. Used as the first argument
 *                 to `model()` AND in every `ref:` for populate(). Changing a
 *                 value here renames the model everywhere it is referenced.
 *  - COLLECTIONS: Physical MongoDB collection names. Passed as the third argument
 *                 to `model()` so the on-disk collection name is explicit and
 *                 decoupled from Mongoose's default pluralization rules.
 *
 * Rules:
 *  - Keys mirror the model name in SCREAMING_SNAKE_CASE.
 *  - COLLECTION values are snake_case and plural.
 *  - Object.freeze prevents mutation at runtime.
 *
 * To rename a collection in the DB: change only the COLLECTIONS value.
 * To rename a model in code:        change only the MODELS value.
 */

export const MODELS = Object.freeze({
  // Users & roles
  USER: 'User',
  ADMIN: 'Admin',
  CUSTOMER: 'Customer',
  VENDOR: 'Vendor',

  // Store
  STORE: 'Store',

  // Magazin (delivery agency's business surface — the Store-equivalent for agencies)
  AGENCY_MAGAZIN: 'AgencyMagazin',

  // Catalog
  PRODUCT: 'Product',
  PRODUCT_VARIANT: 'ProductVariant',
  // The ONE marketplace-wide category list. A product holds 1–5 of these by id
  // (`Product.categoryIds`) — see modules/categories.
  PRODUCT_CATEGORY: 'ProductCategory',
  PRODUCT_OPTION: 'ProductOption',
  PRODUCT_OPTION_VALUE: 'ProductOptionValue',
  SHIPPING_CONFIG: 'ShippingConfig',
  SERVICE_CONFIG: 'ServiceConfig',
  SERVICE_AVAILABILITY: 'ServiceAvailability',
  STOCK_RESERVATION: 'StockReservation',
  STOCK_AUDIT_LOG: 'StockAuditLog',
  // What an agency stores, per depot. Distinct from STOCK_RESERVATION (which is
  // vendor-global and has no location) — see modules/inventory.
  AGENCY_STOCK_LEVEL: 'AgencyStockLevel',
  // Append-only: every movement of a depot row, with the balances it produced.
  // The counted quantities on AGENCY_STOCK_LEVEL are the sum of these, and the
  // reconciler asserts exactly that — never a re-derivation from the catalogue.
  AGENCY_STOCK_MOVEMENT: 'AgencyStockMovement',
  // A month of storage rent, per (agency, vendor). A RECORD, not a money
  // movement — D-7. Nothing charges it and nothing pays it out.
  AGENCY_STORAGE_INVOICE: 'AgencyStorageInvoice',
  // A proposed change to `ProductVariant.stock` on an agency-warehoused SKU,
  // awaiting the other party's approval — see modules/stock-requests.
  STOCK_ADJUSTMENT_REQUEST: 'StockAdjustmentRequest',
  // An agency's (or its agent's) proposed per-shipment delivery fee, awaiting the
  // vendor's approval — see modules/delivery-fee-proposals.
  DELIVERY_FEE_PROPOSAL: 'DeliveryFeeProposal',
  // ADR-A11 (W-E): a customer asking one agency for a combined price on several of their
  // parcels, and the ledger of delivery-fee money returned to customers.
  COMBINED_DELIVERY_REQUEST: 'CombinedDeliveryRequest',
  DELIVERY_FEE_REFUND: 'DeliveryFeeRefund',
  // An administrator's request to close ONE role of a user, awaiting that user's
  // confirmation — ADR-A10, modules/role-closure.
  ROLE_CLOSURE_REQUEST: 'RoleClosureRequest',
  // Team accounts (modules/team): the people working inside one vendor or agency
  // business, the business's own custom roles, the append-only record of who had
  // access when (kept), and who did what (12-month TTL).
  TEAM_MEMBER: 'TeamMember',
  TEAM_ROLE: 'TeamRole',
  TEAM_MEMBER_EVENT: 'TeamMemberEvent',
  TEAM_ACTIVITY: 'TeamActivity',
  // Single-use sign-in secrets (modules/auth): the workspace ticket and the cross-app
  // handoff code. Stored hashed, minutes-long, redeemed by an atomic find-and-delete.
  AUTH_ONE_TIME_CODE: 'AuthOneTimeCode',
  FILE: 'File',
  FILE_REFERENCE: 'FileReference',
  FILE_CLEANUP_AUDIT: 'FileCleanupAudit',
  CATALOG_DIGITAL_ASSET: 'CatalogDigitalAsset',

  // Cart
  CART: 'Cart',

  // Orders
  ORDER: 'Order',
  ORDER_TIMELINE: 'OrderTimeline',
  VENDOR_ORDER_NOTE: 'VendorOrderNote',

  // Shipments & delivery
  SHIPMENT: 'Shipment',
  SHIPMENT_ASSIGNMENT_OFFER: 'ShipmentAssignmentOffer',
  SHIPMENT_ASSIGNMENT_SESSION: 'ShipmentAssignmentSession',
  DELIVERY_AGENCY: 'DeliveryAgency',
  DELIVERY_AGENT: 'DeliveryAgent',

  // Agent domain (agent ↔ agency contracts; an agent may serve many agencies,
  // each contract sub-allocating a slice of the agent's global COD threshold)
  AGENT_AGENCY_CONTRACT: 'AgentAgencyContract',
  AGENT_MEMBERSHIP_EVENT: 'AgentMembershipEvent',
  CONTRACT_STATUS_REQUEST: 'ContractStatusRequest',
  CONTRACT_TERMS_PROPOSAL: 'ContractTermsProposal',
  // No CONTRACT_SETTLEMENT: agent→agency cash settles through AgentDeposit +
  // CodCashLedger, and the platform pays the agent through the earnings module.
  // A third ledger for the same movements was removed rather than filled in.

  // Vendor <-> agency connections
  VENDOR_AGENCY_CONNECTION: 'VendorAgencyConnection',

  // Live-tracking integration (outbox → geo-tracker service)
  TRACKING_OUTBOX: 'TrackingOutbox',

  // System operations — the maintenance-mode singleton
  SYSTEM_STATE: 'SystemState',

  // Payment routing — the admin-set aggregator/provider singleton (ADR-A08)
  PAYMENT_SETTINGS: 'PaymentSettings',

  /**
   * System logs (Phase 15) — a CAPPED collection with no Mongoose model, deliberately.
   *
   * It is listed here so the collection registry stays the single source of truth for physical
   * names, but `core/logging/mongo-sink.ts` reaches it through the raw driver. Compiling a
   * Mongoose model for it would let `autoIndex` create the collection UNCAPPED before
   * `enableLogPersistence()` gets to create it properly — and a capped collection cannot be
   * converted afterwards. See that file's header.
   */
  SYSTEM_LOG: 'SystemLog',

  /**
   * The migration ledger (plan step 2.C.1) — what has been applied, where, and from which
   * VERSION of the script.
   *
   * Forward-only, append-only, no down migrations: the same semantics geo-tracker's
   * `internal/platform/postgres/migrate.go` has always had, and for the same reason — a
   * service that owns its schema outright needs an answer to "has this run here", not a
   * migration framework. The one field that is not in the Go version is `checksum`, which
   * turns "this migration ran" into "*this version of* this migration ran"; all fifteen
   * scripts are files somebody may still edit.
   */
  SCHEMA_MIGRATION: 'SchemaMigration',

  /**
   * Monotonic named sequences. One document per sequence key, `_id` IS the key,
   * and the only write is an upserting `$inc` — so "give me the next number" is a
   * single atomic round trip rather than a read-then-write race.
   *
   * Exists because a human-readable number has to be UNIQUE, and the counting
   * approach `OrderNumberGenerator` uses (`countDocuments() + 1`) is NOT: two
   * bookings committed in the same instant both count N and both claim N+1, and
   * the second loses to the unique index — a failed booking for a customer who
   * did nothing wrong.
   */
  SEQUENCE_COUNTER: 'SequenceCounter',

  // Payments
  PAYMENT_TRANSACTION: 'PaymentTransaction',
  REFUND_TRANSACTION: 'RefundTransaction',
  /** The money-out lifecycle of a refund (REFUND-FLOW-PLAN § 3.1); wi-admin reads it directly. */
  REFUND_REQUEST: 'RefundRequest',
  USER_PAYMENT_METHOD: 'UserPaymentMethod',

  /**
   * Gateway webhook deliveries, kept for deduplication.
   *
   * ⚠ Registered here on 2026-09-13, having been absent since the model was written. The
   * model compiled its names as literals — `mongoose.model('PaymentWebhookEvent', …,
   * 'payment_webhook_events')` — so it worked, and nothing complained. The cost was
   * invisible and specific: `inspectDatabase()` walks `Object.values(COLLECTIONS)`, so
   * `GET /system/database` and the boot-time `reportIndexDrift()` never looked at this
   * collection at all, and its five declared indexes were reported by neither.
   *
   * One of them is `{gateway, eventId}` UNIQUE, which is the whole of webhook dedup —
   * `migrate:payment-indexes`'s own ledger note says in capitals that without it every
   * gateway redelivery is reprocessed. So the single most consequential unique index in the
   * service sat in the one collection the drift report could not see, and a clean
   * "index drift: none" at boot was never evidence about it either way.
   *
   * Found while verifying `migrate:declared-indexes`, which iterates REGISTERED MODELS
   * rather than this registry and therefore covered the collection all along: the two counts
   * disagreed by exactly these five.
   */
  PAYMENT_WEBHOOK_EVENT: 'PaymentWebhookEvent',

  // Booking
  BOOKING: 'Booking',
  AVAILABILITY_RULE: 'AvailabilityRule',
  EXTERNAL_CALENDAR_BLOCK: 'ExternalCalendarBlock',

  // Digital delivery
  DIGITAL_ASSET: 'DigitalAsset',
  CUSTOMER_DIGITAL_ENTITLEMENT: 'CustomerDigitalEntitlement',

  // Tickets
  TICKET: 'Ticket',
  TICKET_NOTE: 'TicketNote',
  TICKET_FOLLOWER: 'TicketFollower',
  TICKET_ATTACHMENT: 'TicketAttachment',

  // Vendor analytics & settings
  VENDOR_SETTINGS: 'VendorSettings',
  VENDOR_CUSTOMER: 'VendorCustomer',
  // 2026-09-27: replaces VendorDailyMetrics / VendorVariantDailyMetrics, whose models were
  // deleted (their collections are kept in COLLECTIONS below — wi-admin copies that map and the
  // old rows are not dropped). Finished days of vendor MONEY, read from the earnings allocations.
  VENDOR_MONEY_DAILY: 'VendorMoneyDaily',
  // TEAM-ACCOUNTS-PLAN WP-8: finished days of SALES per location, for location-limited staff.
  VENDOR_LOCATION_SALES_DAILY: 'VendorLocationSalesDaily',

  // Notifications
  VENDOR_NOTIFICATION: 'VendorNotification',
  VENDOR_NOTIFICATION_PREFERENCE: 'VendorNotificationPreference',
  AGENCY_NOTIFICATION: 'AgencyNotification',
  AGENCY_NOTIFICATION_PREFERENCE: 'AgencyNotificationPreference',
  AGENT_NOTIFICATION: 'AgentNotification',
  AGENT_NOTIFICATION_PREFERENCE: 'AgentNotificationPreference',
  CUSTOMER_NOTIFICATION: 'CustomerNotification',
  CUSTOMER_NOTIFICATION_PREFERENCE: 'CustomerNotificationPreference',
  DEVICE_TOKEN: 'DeviceToken',

  // A customer's own relationship to the catalogue: what they saved, and what
  // they looked at. Both are one row per (customer, product) with a unique
  // compound index — the index IS the deduplication, never application code.
  WISHLIST_ITEM: 'WishlistItem',
  RECENTLY_VIEWED_ITEM: 'RecentlyViewedItem',

  // Integrations
  CONNECTED_CALENDAR_ACCOUNT: 'ConnectedCalendarAccount',
  CHANNEL_CONNECTION: 'ChannelConnection',

  // Billing (pricing plans & credit wallet)
  PRICING_PLAN: 'PricingPlan',
  SUBSCRIBER_PLAN: 'SubscriberPlan',
  CREDIT_WALLET: 'CreditWallet',
  CREDIT_TRANSACTION: 'CreditTransaction',
  CREDIT_TOPUP: 'CreditTopup',
  AI_COPY_GENERATION: 'AiCopyGeneration',
  PLAN_PURCHASE: 'PlanPurchase',
  PLAN_QUOTA_STATE: 'PlanQuotaState',
  BILLING_SETTINGS: 'BillingSettings',

  // Earnings (commission, escrow & payout ledger)
  EARNINGS_ACCOUNT: 'EarningsAccount',
  EARNINGS_ALLOCATION: 'EarningsAllocation',
  EARNINGS_LEDGER: 'EarningsLedger',
  EARNINGS_RESERVE_HOLD: 'EarningsReserveHold',
  EARNINGS_ADJUSTMENT: 'EarningsAdjustment',
  AGENCY_CLAIM: 'AgencyClaim',
  PAYOUT_REQUEST: 'PayoutRequest',

  // Referral program (REFERRAL-PROGRAM-PLAN): partners earn from commission on accounts they brought
  REFERRAL_SETTINGS: 'ReferralSettings',
  REFERRAL_PARTNER: 'ReferralPartner',
  REFERRAL_RELATIONSHIP: 'ReferralRelationship',
  REFERRAL_REWARD: 'ReferralReward',

  // Blog / editorial (the marketing site's article pages)
  ARTICLE: 'Article',
  ARTICLE_AUTHOR: 'ArticleAuthor',

  /**
   * App distribution — one row per published build of a first-party mobile app.
   *
   * ⚠ **Not a `FileDetail`, and deliberately not a `file_references` row.** Every other
   * stored file on this platform belongs to somebody — a vendor's product image, an agent's
   * proof photo — and is reference-counted so `file-cleanup` can reclaim it when the owner
   * drops it. A release artefact belongs to the platform, is written by a script rather than
   * by a request, and must survive every sweep: the row below IS its owner and its only
   * reference. See modules/app-distribution.
   */
  APP_RELEASE: 'AppRelease',

  /**
   * Reviews & ratings (Phase 6 Step 10) — ONE collection, two subjects.
   *
   * A row rates either a `product` or a `delivery`, told apart by `subject_type`.
   * The split is the whole design: a product review is what the storefront's
   * `aggregateRating` is built from, and a delivery review is what finally gives
   * `DeliveryAgent.trust_signals` its three rating factors — 50 of the composite's
   * 100 weight, seeded since the score existed. Building only the product half
   * would leave the trust composite unflippable. See modules/reviews.
   */
  REVIEW: 'Review',
  /**
   * The derived side of the above: one row per (target, author role), rebuilt from
   * the published reviews whenever one of them changes state. It is a CACHE of an
   * aggregation and never a second source of truth, which is why every write
   * recomputes from `reviews` rather than incrementing a counter.
   */
  REVIEW_AGGREGATE: 'ReviewAggregate',

  /**
   * Informational service listings (2026-10-19, `PRODUCTION-READINESS/SERVICE-LISTINGS-PLAN.md`).
   * A provider vendor's public listing, and — in a SEPARATE collection — its contact details,
   * so nothing that indexes or lists `listings` can carry a phone number (privacy by where
   * the data is stored, not by remembering to strip it). Leads and reveals are the money
   * record of a customer unlocking a contact; blocks, consents and messages are L-29 / L-14.
   */
  LISTING: 'Listing',
  LISTING_CONTACT: 'ListingContact',
  LISTING_LEAD: 'ListingLead',
  LISTING_REVEAL: 'ListingReveal',
  LISTING_REVEAL_BLOCK: 'ListingRevealBlock',
  PROVIDER_CONTACT_CONSENT: 'ProviderContactConsent',
  PROVIDER_CUSTOMER_MESSAGE: 'ProviderCustomerMessage',

  // COD (cash on delivery: collections, cash liabilities, reconciliation)
  CASH_COLLECTION: 'CashCollection',
  COD_CASH_ACCOUNT: 'CodCashAccount',
  COD_CASH_LEDGER: 'CodCashLedger',
  AGENT_DEPOSIT: 'AgentDeposit',
  AGENCY_REMITTANCE: 'AgencyRemittance',
  COD_DISCREPANCY: 'CodDiscrepancy',
  COD_TRUST_EVENT: 'CodTrustEvent',

  /**
   * The bargaining agent's playbook — the instructions served to the negotiation
   * sub-agent as its system prefix. Authored as a SKILL.md in git and SEEDED here;
   * the database is what the running service reads, so the wording can change from
   * a dashboard without a deploy. Append-only versions, one active row per key.
   */
  NEGOTIATION_PLAYBOOK: 'NegotiationPlaybook',
  /** One haggle over one (customer, variant, quantity) line. A ledger, not a policy. */
  NEGOTIATION_SESSION: 'NegotiationSession',
  /** How a customer bargains — model-authored traits that outlive the chat memory. */
  NEGOTIATION_PROFILE: 'NegotiationProfile',
  /** An AI Group Assistance alert from Vendor Tools, waiting in Wi-Vendor or Wi-Mall (48 h TTL). */
  ASSISTANT_ALERT: 'AssistantAlert',
} as const);

export const COLLECTIONS = Object.freeze({
  // Users & roles
  USER: 'users',
  ADMIN: 'admins',
  CUSTOMER: 'customers',
  VENDOR: 'vendors',

  // Store
  STORE: 'stores',

  // Magazin (delivery agency's business surface — the Store-equivalent for agencies)
  AGENCY_MAGAZIN: 'agency_magazins',

  // Catalog
  PRODUCT: 'products',
  PRODUCT_VARIANT: 'product_variants',
  PRODUCT_CATEGORY: 'product_categories',
  PRODUCT_OPTION: 'product_options',
  PRODUCT_OPTION_VALUE: 'product_option_values',
  SHIPPING_CONFIG: 'shipping_configs',
  SERVICE_CONFIG: 'service_configs',
  SERVICE_AVAILABILITY: 'service_availabilities',
  STOCK_RESERVATION: 'stock_reservations',
  STOCK_AUDIT_LOG: 'stock_audit_logs',
  AGENCY_STOCK_LEVEL: 'agency_stock_levels',
  AGENCY_STOCK_MOVEMENT: 'agency_stock_movements',
  AGENCY_STORAGE_INVOICE: 'agency_storage_invoices',
  STOCK_ADJUSTMENT_REQUEST: 'stock_adjustment_requests',
  DELIVERY_FEE_PROPOSAL: 'delivery_fee_proposals',
  COMBINED_DELIVERY_REQUEST: 'combined_delivery_requests',
  DELIVERY_FEE_REFUND: 'delivery_fee_refunds',
  ROLE_CLOSURE_REQUEST: 'role_closure_requests',
  TEAM_MEMBER: 'team_members',
  TEAM_ROLE: 'team_roles',
  TEAM_MEMBER_EVENT: 'team_member_events',
  TEAM_ACTIVITY: 'team_activity',
  AUTH_ONE_TIME_CODE: 'auth_one_time_codes',
  FILE: 'files',
  FILE_REFERENCE: 'file_references',
  FILE_CLEANUP_AUDIT: 'file_cleanup_audit',
  CATALOG_DIGITAL_ASSET: 'catalog_digital_assets',

  // Cart
  CART: 'carts',

  // Orders
  ORDER: 'orders',
  ORDER_TIMELINE: 'order_timelines',
  VENDOR_ORDER_NOTE: 'vendor_order_notes',

  // Shipments & delivery
  SHIPMENT: 'shipments',
  SHIPMENT_ASSIGNMENT_OFFER: 'shipment_assignment_offers',
  SHIPMENT_ASSIGNMENT_SESSION: 'shipment_assignment_sessions',
  DELIVERY_AGENCY: 'delivery_agencies',
  DELIVERY_AGENT: 'delivery_agents',

  // Agent domain (agent ↔ agency contracts; an agent may serve many agencies,
  // each contract sub-allocating a slice of the agent's global COD threshold)
  AGENT_AGENCY_CONTRACT: 'agent_agency_contracts',
  AGENT_MEMBERSHIP_EVENT: 'agent_membership_events',
  CONTRACT_STATUS_REQUEST: 'contract_status_requests',
  CONTRACT_TERMS_PROPOSAL: 'contract_terms_proposals',

  // Vendor <-> agency connections
  VENDOR_AGENCY_CONNECTION: 'vendor_agency_connections',

  // Live-tracking integration (outbox → geo-tracker service)
  TRACKING_OUTBOX: 'tracking_outbox',

  // System operations — the maintenance-mode singleton
  SYSTEM_STATE: 'system_state',

  // Payment routing — the admin-set aggregator/provider singleton (ADR-A08)
  PAYMENT_SETTINGS: 'payment_settings',

  /** Capped, driver-managed. See the MODELS entry above for why there is no Mongoose model. */
  SYSTEM_LOG: 'system_logs',

  /** The migration ledger. See the MODELS entry above. */
  SCHEMA_MIGRATION: 'schema_migrations',

  /** Named sequences for human-readable numbers. See the MODELS entry above. */
  SEQUENCE_COUNTER: 'sequence_counters',

  // Payments
  PAYMENT_TRANSACTION: 'payment_transactions',
  REFUND_TRANSACTION: 'refund_transactions',
  REFUND_REQUEST: 'refund_requests',
  USER_PAYMENT_METHOD: 'user_payment_methods',
  /** See the MODELS entry above — absent from this registry until 2026-09-13, and invisible
   *  to the index-drift report for as long as it was. The VALUE is unchanged: it is the same
   *  literal the model has always passed, so nothing moves on disk. */
  PAYMENT_WEBHOOK_EVENT: 'payment_webhook_events',

  // Booking
  BOOKING: 'bookings',
  AVAILABILITY_RULE: 'availability_rules',
  EXTERNAL_CALENDAR_BLOCK: 'external_calendar_blocks',

  // Digital delivery
  DIGITAL_ASSET: 'digital_assets',
  CUSTOMER_DIGITAL_ENTITLEMENT: 'customer_digital_entitlements',

  // Tickets
  TICKET: 'tickets',
  TICKET_NOTE: 'ticket_notes',
  TICKET_FOLLOWER: 'ticket_followers',
  TICKET_ATTACHMENT: 'ticket_attachments',

  // Vendor analytics & settings
  VENDOR_SETTINGS: 'vendor_settings',
  VENDOR_CUSTOMER: 'vendor_customers',
  VENDOR_DAILY_METRICS: 'vendor_daily_metrics',
  VENDOR_VARIANT_DAILY_METRICS: 'vendor_variant_daily_metrics',
  VENDOR_MONEY_DAILY: 'vendor_money_daily',
  VENDOR_LOCATION_SALES_DAILY: 'vendor_location_sales_daily',

  // Notifications
  VENDOR_NOTIFICATION: 'vendor_notifications',
  VENDOR_NOTIFICATION_PREFERENCE: 'vendor_notification_preferences',
  AGENCY_NOTIFICATION: 'agency_notifications',
  AGENCY_NOTIFICATION_PREFERENCE: 'agency_notification_preferences',
  AGENT_NOTIFICATION: 'agent_notifications',
  AGENT_NOTIFICATION_PREFERENCE: 'agent_notification_preferences',
  CUSTOMER_NOTIFICATION: 'customer_notifications',
  CUSTOMER_NOTIFICATION_PREFERENCE: 'customer_notification_preferences',
  DEVICE_TOKEN: 'device_tokens',
  WISHLIST_ITEM: 'wishlist_items',
  RECENTLY_VIEWED_ITEM: 'recently_viewed_items',

  // Integrations
  CONNECTED_CALENDAR_ACCOUNT: 'connected_calendar_accounts',
  CHANNEL_CONNECTION: 'channel_connections',

  // Billing (pricing plans & credit wallet)
  PRICING_PLAN: 'pricing_plans',
  SUBSCRIBER_PLAN: 'subscriber_plans',
  CREDIT_WALLET: 'credit_wallets',
  CREDIT_TRANSACTION: 'credit_transactions',
  CREDIT_TOPUP: 'credit_topups',
  AI_COPY_GENERATION: 'ai_copy_generations',
  PLAN_PURCHASE: 'plan_purchases',
  PLAN_QUOTA_STATE: 'plan_quota_states',
  BILLING_SETTINGS: 'billing_settings',

  // Earnings (commission, escrow & payout ledger)
  EARNINGS_ACCOUNT: 'earnings_accounts',
  EARNINGS_ALLOCATION: 'earnings_allocations',
  EARNINGS_LEDGER: 'earnings_ledgers',
  EARNINGS_RESERVE_HOLD: 'earnings_reserve_holds',
  EARNINGS_ADJUSTMENT: 'earnings_adjustments',
  AGENCY_CLAIM: 'agency_claims',
  PAYOUT_REQUEST: 'payout_requests',

  // Referral program
  REFERRAL_SETTINGS: 'referral_settings',
  REFERRAL_PARTNER: 'referral_partners',
  REFERRAL_RELATIONSHIP: 'referral_relationships',
  REFERRAL_REWARD: 'referral_rewards',

  // Blog / editorial (the marketing site's article pages)
  ARTICLE: 'articles',
  ARTICLE_AUTHOR: 'article_authors',

  // App distribution (see the MODELS entry above for why this is not a file_references row)
  APP_RELEASE: 'app_releases',

  // Reviews & ratings (see the MODELS entries above for what each holds)
  REVIEW: 'reviews',
  REVIEW_AGGREGATE: 'review_aggregates',

  // Informational service listings (see the MODELS entries above)
  LISTING: 'listings',
  LISTING_CONTACT: 'listing_contacts',
  LISTING_LEAD: 'listing_leads',
  LISTING_REVEAL: 'listing_reveals',
  LISTING_REVEAL_BLOCK: 'listing_reveal_blocks',
  PROVIDER_CONTACT_CONSENT: 'provider_contact_consents',
  PROVIDER_CUSTOMER_MESSAGE: 'provider_customer_messages',

  // COD (cash on delivery: collections, cash liabilities, reconciliation)
  CASH_COLLECTION: 'cash_collections',
  COD_CASH_ACCOUNT: 'cod_cash_accounts',
  COD_CASH_LEDGER: 'cod_cash_ledgers',
  AGENT_DEPOSIT: 'agent_deposits',
  AGENCY_REMITTANCE: 'agency_remittances',
  COD_DISCREPANCY: 'cod_discrepancies',
  COD_TRUST_EVENT: 'cod_trust_events',

  /**
   * Administrative actions performed on THIS service (Phase 12).
   *
   * Interim: it exists because the dashboard still calls `/api/admin/*` here until the
   * cutover, and those actions were recorded nowhere. wi-admin reads it directly and serves
   * it on a separate, labelled endpoint — it is NOT the compliance record, which is
   * `admin_audit_log` in the `wi-admin` database.
   *
   * Deleted with the legacy surface at cutover.
   */
  ADMIN_ACTION_LOG: 'admin_action_log',

  // The bargaining agent's playbook. See MODELS.NEGOTIATION_PLAYBOOK.
  NEGOTIATION_PLAYBOOK: 'negotiation_playbooks',
  NEGOTIATION_SESSION: 'negotiation_sessions',
  NEGOTIATION_PROFILE: 'negotiation_profiles',

  // Vendor Tools' assistant alerts. See MODELS.ASSISTANT_ALERT.
  ASSISTANT_ALERT: 'assistant_alerts',
} as const);

export type ModelName = (typeof MODELS)[keyof typeof MODELS];
export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

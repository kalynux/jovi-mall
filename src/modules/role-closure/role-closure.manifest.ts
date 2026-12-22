import { ClientSession, Types } from 'mongoose';
import { UserModel } from '../users/user.model';
import { AccountClosureRepository } from '../users/account-closure.repository';
import { VendorModel } from '../vendors/vendor.model';
import { StoreModel } from '../store/models/store.model';
import { DeliveryAgencyModel } from '../delivery/delivery-agency.model';
import { AgencyMagazinModel } from '../magazin/models/magazin.model';
import { DeliveryAgentModel } from '../agents/models/agent.model';
import { AgentAgencyContractModel, LIVE_CONTRACT_STATUSES } from '../agents/models/agent-agency-membership.model';
import { ContractStatusRequestModel } from '../agents/models/contract-status-request.model';
import { ContractTermsProposalModel } from '../agents/models/contract-terms-proposal.model';
import { agentContractRepository } from '../agents/repositories/agent-contract.repository';
import { agentMembershipEventRepository } from '../agents/repositories/agent-membership-event.repository';
import { VendorAgencyConnectionModel, ConnectionParty } from '../agency-connections/connection.model';
import { UserPaymentMethodModel } from '../payment-methods/models/user-payment-method.model';
import { VendorNotificationModel } from '../notifications/models/vendor-notification.model';
import { VendorNotificationPreferenceModel } from '../notifications/models/vendor-notification-preference.model';
import { AgencyNotificationModel } from '../notifications/models/agency-notification.model';
import { AgencyNotificationPreferenceModel } from '../notifications/models/agency-notification-preference.model';
import { AgentNotificationModel } from '../notifications/models/agent-notification.model';
import { AgentNotificationPreferenceModel } from '../notifications/models/agent-notification-preference.model';
import { CustomerNotificationPreferenceModel } from '../notifications/models/customer-notification-preference.model';
import { ConnectedCalendarAccount } from '../integrations/calendar/google/connected-account.model';
import { FileReferenceRepositoryMongo } from '../catalog/repositories/mongo/file-reference.repository.mongo';
import { FileReferenceEntityType } from '../catalog/models/file-reference.model';
import { ProductPlatformSuspensionService } from '../catalog/domain/services/ProductPlatformSuspensionService';
import { AdminAgencyService } from '../delivery/services/admin-agency.service';
import { agentRepository } from '../agents/repositories/agent.repository';
import { trackingOutboxEmitter } from '../tracking-integration/services/tracking-outbox.emitter';
import { ListingModel } from '../listings/models/listing.model';
import { listingContactRepository } from '../listings/repositories/listing-contact.repository';
import { ProviderContactConsentModel } from '../listings/models/provider-contact-consent.model';
import { TeamMemberModel, SEATED_TEAM_MEMBER_STATUSES } from '../team/models/team-member.model';
import { TeamMemberEventModel } from '../team/models/team-member-event.model';
import { teamMemberEventRepository } from '../team/repositories/team-member-event.repository';
import { emitViewerRevoked } from '../team/events/viewer-revoked.emitter';
import type { TeamBusinessType } from '../team/domain/team-permission.catalog';
import { ClosableRole } from './role-closure.types';

/**
 * Role closure — the write half. ONE FILE, on purpose (ADR-A10, extending ADR-A02).
 *
 * The rule `AccountClosureRepository` states for the customer applies per role: the property
 * that matters is **every collection holding one role's identifiers is named in one place**,
 * so a collection added next year that stores a name or a phone number is visibly missing
 * from this file rather than silently left behind.
 *
 * ── The three verbs, per role ─────────────────────────────────────────────────
 *   ANONYMISE  the role entity (and its storefront — Store or Magazin) keeps its `_id`, which
 *              orders, shipments, earnings and payouts point at, and loses every identifier.
 *              It lands on `status: 'inactive'` — the value every business gate already treats
 *              as "off" — plus `closed_at`, which `requireAuth` and every reinstate verb refuse.
 *   DELETE     rows that ARE an identifier or an address to reach the person on: role-scoped
 *              notifications and their preferences, saved payment instruments, calendar OAuth
 *              tokens; and file references, which start each file's orphan clock.
 *   END        relationships with other parties (owner decision O-5): agent↔agency contracts
 *              and vendor↔agency connections. Blockers have already proved nothing live rides
 *              on them, so ending them strands nothing — it stops a counterparty seeing an
 *              "active" partner who no longer exists.
 *   UNTOUCHED  money and transactions, exactly as ADR-A02 D-1.
 *
 * ── Informational service listings (SERVICE-LISTINGS-PLAN § C-2, § C-8a, L-12) ──
 * Seven collections; every one holding a name, a number or a link is classified here.
 *   listings                    ARCHIVED on a vendor closure (`closeListings`). Public business
 *                               content only — no contact is ever stored on it (§ C-2) — and its
 *                               `_id` is what leads, reveals and the ledger point at, so it stays.
 *   listing_contacts            ERASED on a vendor closure: `published` and `pending` nulled. It
 *                               IS the provider's reachable contact data (phone, WhatsApp, email,
 *                               links, the exact pin, the video link) — the one thing a closure must
 *                               not leave behind. The row survives (one per listing, unique index).
 *   listing_leads               KEPT. The record that a customer engaged a listing — money context
 *                               for every reveal (ADR-A02 D-1). Ids only — which is why the masked
 *                               name and number a provider sees must be DERIVED from the customer
 *                               profile at read time, never snapshotted onto the lead: derived, a
 *                               closed customer's lead reads "Closed account" with no write here.
 *   listing_reveals             KEPT. The MONEY record (ledger refs, refunds). Holds a sha256
 *                               fingerprint of each revealed value, never the value (§ C-2).
 *   listing_reveal_blocks       KEPT. An administrator's fraud decision, cited by a report ticket
 *                               and by refunds; ids plus the administrator's own reason text.
 *   provider_contact_consents   CUSTOMER closure: every GRANTED consent is REVOKED (`revoked_at`).
 *                               A consent is permission to reach the person — the class of row this
 *                               file deletes — revoked rather than deleted so the history of who
 *                               could message whom stays with the leads it explains. Vendor closure:
 *                               kept; an inactive vendor can send nothing.
 *   provider_customer_messages  KEPT. Messages already delivered to a customer; the L-24 caps count
 *                               from them. Each carries the PROVIDER's own text, which the customer
 *                               already holds.
 *
 * ── The saved list (owner RS-10, 2026-11-08) ─────────────────────────────────
 *   wishlist_items              DELETED on a customer closure, products and listings both
 *                               (`AccountClosureRepository.deleteSavedItems`, shared with ADR-A02's
 *                               account closure). Until 2026-11-08 nothing deleted it.
 *   recently_viewed_items       ⚠ Still KEPT, unchanged and unasked: RS-10 named the saved list
 *                               only. Ids and timestamps, readable by nobody once the role closes.
 *
 * ── Team accounts (TEAM-ACCOUNTS-PLAN D-8/Q-9, WP-11b) ─────────────────────────
 * Four collections. A vendor or agency closure is REFUSED while the business has staff
 * (the `team_members` blocker, `422 ROLE_CLOSURE_BLOCKED` — re-counted by `RoleClosureService`
 * inside the confirm transaction, O-21),
 * so a closing business has only HISTORY left, and history is kept:
 *   team_members         BUSINESS closure (`retireTeam`): every row not yet `removed` ends with
 *                        `business_closed` — after the guard that can only be an EXPIRED
 *                        invitation, whose token hash is nulled so nothing can revive it. An
 *                        agency row that somehow still had a person gets `viewer.revoked`. The
 *                        rows stay: they are who had access, and when.
 *                        ACCOUNT closure (`endTeamPresenceOfPerson`, last role here and ADR-A02
 *                        self-closure): every seat the person holds in OTHER businesses ends with
 *                        `account_closed` (+ its event, + `viewer.revoked` for agency seats), and
 *                        the person's name snapshots (`display_name`, `*_by_name`) become
 *                        `ANONYMISED_ROLE_NAME` — the rows belong to those businesses' history,
 *                        the name belonged to the person.
 *   team_member_events   KEPT, no TTL (plan § 2.2: who had access when). On an account closure the
 *                        person's `actor_name` snapshots are anonymised; ids stay.
 *   team_roles           KEPT on a business closure. A custom role is a list of permission keys
 *                        and a name the OWNER typed for a job — business content, no person.
 *   team_activity        KEPT. Ids and route templates only, and it ages out on its own
 *                        365-day TTL (D-7/Q-8).
 *
 * ── User-scoped rows survive a ROLE closure ───────────────────────────────────
 * Messaging connections and device tokens belong to the person, and their remaining roles
 * still use them. They go only in `closeAccountIfLastRole`, i.e. when nothing is left.
 *
 * ── Every method takes the session ────────────────────────────────────────────
 * The whole role closes in ONE transaction with the request's compare-and-set, so a failure
 * anywhere leaves the role exactly as it was and the request still pending.
 */

/** Placeholder for a REQUIRED name column. Says what happened, as `ANONYMISED_CUSTOMER_NAME` does. */
export const ANONYMISED_ROLE_NAME = 'Closed account';
export const ANONYMISED_STORE_NAME = 'Closed store';
export const ANONYMISED_MAGAZIN_NAME = 'Closed agency';
/**
 * `Vendor.phone` and a depot's `support_contact.phone` are `required` and cannot be unset. Deliberately NOT E.164-shaped, so no
 * sender, validator or lookup can ever mistake it for a reachable number.
 */
export const ANONYMISED_PHONE = 'closed';

const CLOSURE_REASON = 'role_closed';

/** What a closure ended, so the counterparties can be told (O-5). */
export interface EndedRelationships {
  contracts: { contractId: string; agentId: string; agencyId: string }[];
  connections: { connectionId: string; vendorId: string; agencyId: string }[];
}

export function countEnded(ended: EndedRelationships): number {
  return ended.contracts.length + ended.connections.length;
}

const NOTHING_ENDED = (): EndedRelationships => ({ contracts: [], connections: [] });

export interface ManifestActor {
  /** The account whose role is closing — they confirmed it. */
  userId: string;
  role: ClosableRole;
}

export class RoleClosureManifest {
  private readonly accountClosure = new AccountClosureRepository();
  private readonly fileReferences = new FileReferenceRepositoryMongo();
  private readonly productSuspension = new ProductPlatformSuspensionService();
  private readonly agencyCascade = new AdminAgencyService();

  // ─── customer ──────────────────────────────────────────────────────────────

  /** The ADR-A02 customer manifest, minus the user-scoped rows (see the header). */
  async closeCustomer(customerId: string, closedAt: Date, session: ClientSession): Promise<EndedRelationships> {
    await this.releaseFiles('customer', customerId, session);
    await this.accountClosure.anonymiseCustomer(customerId, closedAt, session);
    await this.accountClosure.deletePaymentMethods(customerId, session);
    await this.accountClosure.deleteNotifications(customerId, session);
    await this.accountClosure.clearVendorAnnotations(customerId, session);
    // Owner RS-10 (2026-11-08): saved products and listings go with the account.
    await this.accountClosure.deleteSavedItems(customerId, session);
    await CustomerNotificationPreferenceModel.deleteMany({ customerId }, { session }).exec();
    // L-14: a closed customer can no longer be messaged by any provider. See the header.
    await ProviderContactConsentModel.updateMany(
      { customer_id: customerId, granted_at: { $ne: null }, revoked_at: null },
      { $set: { revoked_at: closedAt } },
      { session },
    ).exec();
    return NOTHING_ENDED();
  }

  // ─── vendor ────────────────────────────────────────────────────────────────

  async closeVendor(vendorId: string, actor: ManifestActor, closedAt: Date, session: ClientSession): Promise<EndedRelationships> {
    const store = await StoreModel.findOne({ vendor_id: vendorId }).session(session).exec();

    await this.releaseFiles('vendor', vendorId, session);
    if (store) await this.releaseFiles('store', store._id.toString(), session);

    await VendorModel.updateOne(
      { _id: vendorId },
      {
        $set: {
          status: 'inactive',
          closed_at: closedAt,
          display_name: ANONYMISED_ROLE_NAME,
          phone: ANONYMISED_PHONE,
          email_verified: false,
          phone_verified: false,
          avatar_file_id: null,
          // Emptied, never nulled: `business_addresses.location` is 2dsphere-indexed, and a
          // null inside an indexed array makes the whole document unwritable.
          business_addresses: [],
          operating_hours: [],
          payout_details: [],
          default_delivery_agency_id: null,
          'notification_preferences.email': false,
          'notification_preferences.whatsapp': false,
          'notification_preferences.phone': false,
        },
        // `$unset`, not null: `email` carries a PARTIAL unique index on `$type: 'string'`.
        // The three sub-documents fall back to their schema defaults on read.
        $unset: { email: '', kyc_details: '', social_links: '', policies: '' },
      },
      { session },
    ).exec();

    if (store) {
      await StoreModel.updateOne(
        { _id: store._id },
        {
          // `slug` is kept: it is globally unique and immutable, and freeing it would let a
          // new shop answer an old URL a customer bookmarked.
          $set: {
            name: ANONYMISED_STORE_NAME,
            description: null,
            logo_file_id: null,
            banner_file_id: null,
            support_email: null,
            support_phone: null,
            support_whatsapp: null,
            is_open: false,
          },
          $inc: { version: 1 },
        },
        { session },
      ).exec();
    }

    // Every ACTIVE product off sale, reason `vendor_suspended`. Nothing republishes them: the
    // activation gate refuses an `inactive` vendor, and the vendor restore refuses `closed_at`.
    await this.productSuspension.suspendForVendor(vendorId, { session });

    // A provider's listings (SERVICE-LISTINGS-PLAN § C-8a). Unconditional: a seller has none, so
    // this costs two no-op writes, and gating it on the kind would make a mis-kinded row the
    // one place contacts survive a closure.
    await this.closeListings(vendorId, closedAt, session);

    await UserPaymentMethodModel.deleteMany({ owner_role: 'vendor', owner_id: vendorId }, { session }).exec();
    await VendorNotificationModel.deleteMany({ vendorId }, { session }).exec();
    await VendorNotificationPreferenceModel.deleteMany({ vendorId }, { session }).exec();
    // OAuth tokens to the vendor's Google calendar — a live credential to their account.
    await ConnectedCalendarAccount.deleteMany({ vendorId }, { session }).exec();

    // Team accounts: only history is left (the confirm refused while staff remained). See the header.
    await this.retireTeam('vendor', vendorId, actor, closedAt, session);

    return { contracts: [], connections: await this.endConnections('vendor', vendorId, actor, closedAt, session) };
  }

  /**
   * Archive every listing and erase every contact set (§ C-8a, header above).
   *
   * Archived, never deleted: leads, reveals and the ledger reference the listing's `_id`.
   * `suspension` is CLEARED — archived is terminal here, and a suspension left on an archived
   * row would describe a state the listing is no longer in (the product `update` invariant). The
   * unsubmitted or in-review revision (`pending` + `review`) is dropped too, so nothing of a
   * closed provider waits in the review queue. `archived_at` is kept where already set.
   */
  private async closeListings(vendorId: string, closedAt: Date, session: ClientSession): Promise<void> {
    await ListingModel.updateMany(
      { vendor_id: vendorId, status: { $ne: 'archived' } },
      { $set: { status: 'archived', archived_at: closedAt } },
      { session },
    ).exec();
    await ListingModel.updateMany(
      { vendor_id: vendorId },
      { $set: { suspension: null, pending: null, review: null } },
      { session },
    ).exec();
    // Through the ONE door to the sensitive collection (test:service-listings § 5), not the model.
    await listingContactRepository.eraseForVendor(String(vendorId), session);
  }

  // ─── agency ────────────────────────────────────────────────────────────────

  async closeAgency(agencyId: string, actor: ManifestActor, closedAt: Date, session: ClientSession): Promise<EndedRelationships> {
    const magazin = await AgencyMagazinModel.findOne({ agency_id: agencyId }).session(session).exec();

    await this.releaseFiles('agency', agencyId, session);
    if (magazin) await this.releaseFiles('agency_magazin', magazin._id.toString(), session);

    // The admin-deactivate cascade: products whose delivery depends on this agency come off
    // sale, order items it was to carry are held for re-homing.
    await this.agencyCascade.applyDeactivationCascade(agencyId, session);

    await DeliveryAgencyModel.updateOne(
      { _id: agencyId },
      {
        $set: {
          status: 'inactive',
          closed_at: closedAt,
          display_name: ANONYMISED_ROLE_NAME,
          email_verified: false,
          phone_verified: false,
          avatar_file_id: null,
          payout_details: [],
          cod_limit_override: null,
        },
        $unset: { email: '', phone: '', kyc_details: '', policies: '' },
      },
      { session },
    ).exec();

    if (magazin) {
      await AgencyMagazinModel.updateOne(
        { _id: magazin._id },
        {
          // ⚠ `headquarters_addresses` is NOT emptied. Its subdocument `_id`s are durable
          // references (product pickup `agency_address_id`, `agency_stock_levels.location_id`,
          // historical shipments' live pickup resolution), and a depot is a business address,
          // not a personal one. Only the per-depot CONTACT is personal, and that is cleared.
          $set: {
            name: ANONYMISED_MAGAZIN_NAME,
            logo_file_id: null,
            description: null,
            support_email: null,
            support_phone: null,
            support_whatsapp: null,
            coverage_areas: [],
            // `support_contact.phone` is required on the subdocument, hence the placeholder.
            'headquarters_addresses.$[].support_contact': { phone: ANONYMISED_PHONE, email: null },
          },
          $inc: { version: 1 },
        },
        { session },
      ).exec();
    }

    await UserPaymentMethodModel.deleteMany({ owner_role: 'agency', owner_id: agencyId }, { session }).exec();
    await AgencyNotificationModel.deleteMany({ agencyId }, { session }).exec();
    await AgencyNotificationPreferenceModel.deleteMany({ agencyId }, { session }).exec();

    // Team accounts: only history is left (the confirm refused while staff remained). See the header.
    await this.retireTeam('agency', agencyId, actor, closedAt, session);

    const contracts = await this.endContracts('agency', agencyId, actor, closedAt, session);
    const connections = await this.endConnections('agency', agencyId, actor, closedAt, session);
    return { contracts, connections };
  }

  // ─── agent ─────────────────────────────────────────────────────────────────

  async closeAgent(agentId: string, actor: ManifestActor, closedAt: Date, session: ClientSession): Promise<EndedRelationships> {
    const agent = await DeliveryAgentModel.findById(agentId).session(session).exec();
    const wasTrackingAllowed = agent?.tracking?.allowed === true;

    await this.releaseFiles('agent', agentId, session);

    // Tracking Allow OFF, and geo-tracker told in the SAME transaction (Phase 9's rule: this
    // is the one event with no reconciliation path on that side). Emitted only on a real
    // change, as `AgentTrackingPolicyService` does.
    await agentRepository.setTrackingAllowed(
      agentId,
      false,
      CLOSURE_REASON,
      { userId: actor.userId, source: 'platform', name: null, role: actor.role },
      session,
    );
    if (wasTrackingAllowed) {
      await trackingOutboxEmitter.emitTrackingAllowChanged(
        { agentId, allowed: false, reason: CLOSURE_REASON, actorRole: actor.role, occurredAt: closedAt },
        session,
      );
    }

    await DeliveryAgentModel.updateOne(
      { _id: agentId },
      {
        $set: {
          status: 'inactive',
          status_reason: CLOSURE_REASON,
          closed_at: closedAt,
          name: ANONYMISED_ROLE_NAME,
          email_verified: false,
          phone_verified: false,
          avatar_file_id: null,
          avatar_url: null,
          vehicle_info: null,
          emergency_contact: null,
          payout_details: [],
          'availability.state': 'offline',
          'availability.changed_at': closedAt,
          'availability.reason': CLOSURE_REASON,
        },
        // Sub-documents fall back to their schema defaults on read. `home_base.location` and
        // `last_known_tracking_state.last_position` are 2dsphere-indexed — removing the parent
        // keeps them out of the index rather than writing a null into it.
        $unset: {
          email: '',
          phone: '',
          legal_identity: '',
          kyc: '',
          home_base: '',
          device: '',
          last_known_tracking_state: '',
        },
      },
      { session },
    ).exec();

    await UserPaymentMethodModel.deleteMany({ owner_role: 'agent', owner_id: agentId }, { session }).exec();
    await AgentNotificationModel.deleteMany({ agentId }, { session }).exec();
    await AgentNotificationPreferenceModel.deleteMany({ agentId }, { session }).exec();

    return { contracts: await this.endContracts('agent', agentId, actor, closedAt, session), connections: [] };
  }

  // ─── the account ───────────────────────────────────────────────────────────

  /**
   * Take the role off the account, and close the account if it was the last one.
   *
   * The `$pull` is what the refresh rotation reads (`AUTH_ROLE_CLOSED`); `closed_at` on the
   * entity is what `requireAuth` reads. Both land in this transaction.
   *
   * The last-role branch is ADR-A02's account half verbatim: identifiers unset, the hash
   * replaced, `password_changed_at` stamped (revoking every token), user-scoped rows deleted.
   */
  async closeAccountIfLastRole(
    userId: string,
    role: ClosableRole,
    replacementPasswordHash: string,
    closedAt: Date,
    session: ClientSession,
  ): Promise<{ accountClosed: boolean }> {
    const user = await UserModel.findOneAndUpdate(
      { _id: userId },
      { $pull: { roles: role } },
      { new: true, session },
    ).exec();
    const remaining = (user?.roles ?? []).filter((r) => r !== 'admin');
    if (remaining.length > 0) return { accountClosed: false };

    const closed = await this.accountClosure.anonymiseUser(userId, replacementPasswordHash, closedAt, session);
    if (!closed) return { accountClosed: false };
    await this.accountClosure.deleteChannelConnections(userId, session);
    await this.accountClosure.deleteDeviceTokens(userId, session);
    // The person may be STAFF of other businesses: those seats end with the account.
    await this.endTeamPresenceOfPerson(userId, closedAt, session);
    return { accountClosed: true };
  }

  // ─── team accounts (D-8/Q-9, WP-11b) ───────────────────────────────────────

  /**
   * An ACCOUNT is closing: end every seat the person holds as STAFF, and take their name off
   * the team history they appear in. Called by the last-role branch above and by ADR-A02's
   * self-closure (`AccountClosureService`), both inside their transaction.
   *
   * Each seat is a compare-and-set from the status it was read in → `removed`
   * (`account_closed`), with its `team_member_events` row, and an agency seat gets
   * `viewer.revoked` — all in `session`. A staff-only account (`roles: []`) cannot reach either
   * closure path; a person holding staff seats AND a customer role can.
   *
   * Invitations addressed to the person are left alone: they name an ADDRESS, not this account,
   * and whoever holds that address later may still accept one (D-6).
   */
  async endTeamPresenceOfPerson(userId: string, closedAt: Date, session: ClientSession): Promise<{ seatsEnded: number }> {
    const person = new Types.ObjectId(userId);
    const seats = await TeamMemberModel.find({ user_id: person, status: { $in: SEATED_TEAM_MEMBER_STATUSES } })
      .session(session)
      .exec();

    let seatsEnded = 0;
    for (const seat of seats) {
      const ended = await TeamMemberModel.findOneAndUpdate(
        { _id: seat._id, user_id: person, status: seat.status },
        {
          $set: {
            status: 'removed',
            ended_at: closedAt,
            ended_reason: 'account_closed',
            ended_note: null,
            ended_by_user_id: person,
            ended_by_source: 'platform',
            ended_by_name: ANONYMISED_ROLE_NAME,
          },
          $unset: { is_member: 1 },
        },
        { new: true, session },
      ).exec();
      if (!ended) continue;
      seatsEnded += 1;
      await teamMemberEventRepository.record(
        {
          businessType: ended.business_type,
          businessId: ended.business_id,
          memberId: ended._id,
          type: 'removed',
          actor: { userId: person, source: 'platform', name: ANONYMISED_ROLE_NAME },
          before: { status: seat.status },
          after: { status: 'removed', reason: 'account_closed' },
        },
        session,
      );
      if (ended.business_type === 'agency') {
        await emitViewerRevoked(
          {
            agencyId: String(ended.business_id),
            viewerUserId: userId,
            viewerTeamMemberId: String(ended._id),
            reason: 'closed',
          },
          session,
        );
      }
    }

    // The person's name, wherever a team row snapshotted it. Ids stay (ADR-A02 D-1).
    await TeamMemberModel.updateMany({ user_id: person }, { $set: { display_name: ANONYMISED_ROLE_NAME } }, { session }).exec();
    await TeamMemberModel.updateMany({ suspended_by_user_id: person }, { $set: { suspended_by_name: ANONYMISED_ROLE_NAME } }, { session }).exec();
    await TeamMemberModel.updateMany({ ended_by_user_id: person }, { $set: { ended_by_name: ANONYMISED_ROLE_NAME } }, { session }).exec();
    await TeamMemberEventModel.updateMany(
      { actor_user_id: person, actor_source: 'platform' },
      { $set: { actor_name: ANONYMISED_ROLE_NAME } },
      { session },
    ).exec();
    return { seatsEnded };
  }

  /**
   * A BUSINESS is closing: end every `team_members` row it still has that is not `removed`.
   *
   * `RoleClosureService.confirm` has already refused, inside this transaction, while any row was
   * active, suspended or a live invitation — so what this ends is EXPIRED invitations (nobody
   * can accept them, but the owner could have resent one). Written for any non-removed row all
   * the same, with `business_closed`, its event and — for an agency row with a person —
   * `viewer.revoked`, so the closure never depends on the guard for the cut-off.
   * `team_roles`, `team_member_events` and `team_activity` are KEPT (see the header).
   */
  private async retireTeam(
    businessType: TeamBusinessType,
    businessId: string,
    actor: ManifestActor,
    closedAt: Date,
    session: ClientSession,
  ): Promise<void> {
    const rows = await TeamMemberModel.find({
      business_type: businessType,
      business_id: new Types.ObjectId(businessId),
      status: { $ne: 'removed' },
    }).session(session).exec();

    for (const row of rows) {
      const ended = await TeamMemberModel.findOneAndUpdate(
        { _id: row._id, status: row.status },
        {
          $set: {
            status: 'removed',
            ended_at: closedAt,
            ended_reason: 'business_closed',
            ended_note: null,
            ended_by_user_id: new Types.ObjectId(actor.userId),
            ended_by_source: 'platform',
            ended_by_name: null,
            'invite.token_hash': null,
          },
          $unset: { is_member: 1 },
        },
        { new: true, session },
      ).exec();
      if (!ended) continue;
      await teamMemberEventRepository.record(
        {
          businessType,
          businessId,
          memberId: ended._id,
          type: row.status === 'invited' ? 'invite_revoked' : 'removed',
          actor: { userId: actor.userId, source: 'platform', name: null },
          before: { status: row.status },
          after: { status: 'removed', reason: 'business_closed' },
        },
        session,
      );
      if (businessType === 'agency' && ended.user_id) {
        await emitViewerRevoked(
          { agencyId: businessId, viewerUserId: String(ended.user_id), viewerTeamMemberId: String(ended._id), reason: 'closed' },
          session,
        );
      }
    }
  }

  // ─── relationships (O-5) ───────────────────────────────────────────────────

  /**
   * End every live agent↔agency contract the closing party holds.
   *
   * `pending` → `withdrawn` (it was never agreed); `active|paused|suspended` → `deactivated`.
   * Each a compare-and-set on the status it was read in, with its event, and the open
   * status-requests and terms-proposals on it closed so no inbox keeps a dead item.
   */
  private async endContracts(
    party: 'agent' | 'agency',
    entityId: string,
    actor: ManifestActor,
    closedAt: Date,
    session: ClientSession,
  ): Promise<EndedRelationships['contracts']> {
    const field = party === 'agent' ? 'agent_id' : 'agency_id';
    const contracts = await AgentAgencyContractModel.find({
      [field]: entityId,
      status: { $in: LIVE_CONTRACT_STATUSES },
    }).session(session).exec();

    const ended: EndedRelationships['contracts'] = [];
    for (const contract of contracts) {
      const contractId = contract._id.toString();
      const agentId = contract.agent_id.toString();
      const agencyId = contract.agency_id.toString();
      const wasPrimary = contract.is_primary === true;

      const updated = contract.status === 'pending'
        ? await agentContractRepository.transition(contractId, 'pending', 'withdrawn', { withdrawn_at: closedAt }, session)
        : await agentContractRepository.transition(
          contractId,
          contract.status,
          'deactivated',
          {
            deactivated_at: closedAt,
            deactivated_by_user_id: new Types.ObjectId(actor.userId),
            deactivation_reason: CLOSURE_REASON,
            is_primary: false,
          },
          session,
        );
      if (!updated) continue;
      ended.push({ contractId, agentId, agencyId });

      await agentMembershipEventRepository.append(
        {
          membershipId: contractId,
          agentId,
          agencyId,
          type: contract.status === 'pending' ? 'withdrawn' : 'removed',
          fromStatus: contract.status,
          toStatus: updated.status,
          actorUserId: actor.userId,
          actorRole: 'system',
          reason: `${party}_${CLOSURE_REASON}`,
        },
        session,
      );

      await ContractStatusRequestModel.updateMany(
        { contract_id: contract._id, state: 'pending' },
        { $set: { state: 'cancelled', resolved_by_role: 'system', resolved_at: closedAt } },
        { session },
      ).exec();
      await ContractTermsProposalModel.updateMany(
        { contract_id: contract._id, state: 'pending' },
        { $set: { state: 'withdrawn', resolved_at: closedAt } },
        { session },
      ).exec();

      // An agent losing its primary contract because the AGENCY closed keeps working for its
      // other agencies — promote the next, as the contract service does on any deactivation.
      if (party === 'agency' && wasPrimary) {
        const next = (await agentContractRepository.listAllocating(agentId, session))
          .find((c) => c._id.toString() !== contractId && c.status === 'active');
        if (next) {
          await agentContractRepository.setPrimary(next._id.toString(), session);
          await agentMembershipEventRepository.append(
            {
              membershipId: next._id.toString(),
              agentId,
              agencyId: next.agency_id.toString(),
              type: 'primary_changed',
              actorUserId: null,
              actorRole: 'system',
              reason: 'previous primary contract ended: agency role closed',
            },
            session,
          );
        }
      }
    }
    return ended;
  }

  /**
   * End every live vendor↔agency connection the closing party holds.
   *
   * `pending` → `withdrawn`; `active|paused_reapproval` → `terminated` with reason
   * `role_closed`. The counterparty's dependent products are already off sale: a closing
   * vendor's own products were suspended above, and a closing agency's cascade suspended
   * every product delivered through it.
   */
  private async endConnections(
    party: ConnectionParty,
    entityId: string,
    actor: ManifestActor,
    closedAt: Date,
    session: ClientSession,
  ): Promise<EndedRelationships['connections']> {
    const field = party === 'vendor' ? 'vendor_id' : 'agency_id';
    const actorUserId = new Types.ObjectId(actor.userId);
    const historyEntry = (status: string) => ({
      status,
      changed_at: closedAt,
      changed_by_role: 'system',
      changed_by_user_id: actorUserId,
      note: `${party}_${CLOSURE_REASON}`,
    });

    const live = await VendorAgencyConnectionModel.find(
      { [field]: entityId, status: { $in: ['pending', 'active', 'paused_reapproval'] } },
      { _id: 1, vendor_id: 1, agency_id: 1 },
    ).session(session).lean().exec();

    await VendorAgencyConnectionModel.updateMany(
      { [field]: entityId, status: 'pending' },
      {
        $set: {
          status: 'withdrawn',
          withdrawal: { withdrawn_by_role: party, withdrawn_by_user_id: actorUserId, withdrawn_at: closedAt },
        },
        $push: { status_history: historyEntry('withdrawn') },
      },
      { session },
    ).exec();

    await VendorAgencyConnectionModel.updateMany(
      { [field]: entityId, status: { $in: ['active', 'paused_reapproval'] } },
      {
        $set: {
          status: 'terminated',
          termination: {
            terminated_by_role: party,
            terminated_by_user_id: actorUserId,
            terminated_at: closedAt,
            reason: CLOSURE_REASON,
            note: null,
          },
        },
        $unset: { reapproval_required_from: '', paused_at: '', paused_reason: '' },
        $push: { status_history: historyEntry('terminated') },
      },
      { session },
    ).exec();

    // Both writes are filtered on the statuses `live` was read in, inside this transaction,
    // so the rows read are the rows ended.
    return live.map((c) => ({
      connectionId: c._id.toString(),
      vendorId: c.vendor_id.toString(),
      agencyId: c.agency_id.toString(),
    }));
  }

  // ─── files ─────────────────────────────────────────────────────────────────

  /**
   * Detach every file reference the entity holds — avatar, logo, banner, KYC documents,
   * policy PDFs — in the transaction. Each detached file starts its orphan clock, so the
   * bytes are swept by `file-cleanup` rather than deleted here.
   */
  private async releaseFiles(entityType: FileReferenceEntityType, entityId: string, session: ClientSession): Promise<void> {
    await this.fileReferences.removeAllForEntity(entityType, entityId, { session });
  }
}

export const roleClosureManifest = new RoleClosureManifest();

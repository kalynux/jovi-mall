import { OrderModel } from '../../orders/order.model';
import { ORDER_IN_FLIGHT_FILTER } from '../../orders/domain/order-in-flight.rule';
import { Booking } from '../../booking/models/booking.model';
import { CashCollectionModel } from '../../cod/models/cash-collection.model';
import { CodCashAccountModel } from '../../cod/models/cod-cash-account.model';
import { AgentDepositModel } from '../../cod/models/agent-deposit.model';
import { AgencyRemittanceModel } from '../../cod/models/agency-remittance.model';
import { CodDiscrepancyModel } from '../../cod/models/cod-discrepancy.model';
import { PayoutRequestModel, PAYOUT_HELD_STATUSES } from '../../earnings/models/payout-request.model';
import { EarningsAccountModel } from '../../earnings/models/earnings-account.model';
import { EarningsAllocationModel } from '../../earnings/models/earnings-allocation.model';
import { AgencyStockLevelModel } from '../../inventory/models/agency-stock-level.model';
import { AgencyStorageInvoiceModel } from '../../inventory/models/agency-storage-invoice.model';
import { NegotiationSessionModel } from '../../negotiation/models/negotiation-session.model';
import { StockAdjustmentRequestModel } from '../../stock-requests/models/stock-adjustment-request.model';
import { ShipmentModel, UNTERMINATED_SHIPMENT_STATUSES } from '../../shipments/shipment.model';
import { ShipmentAssignmentOfferModel } from '../../shipment-assignment/models/shipment-assignment-offer.model';
import { SubscriberPlanModel } from '../../billing/models/subscriber-plan.model';
import { CreditWalletModel } from '../../billing/models/credit-wallet.model';
import { freePlanCodesForRole } from '../../billing/billing.types';
import { debtToWriteOff } from '../../billing/domain/wallet-debt';
import { ACTIVE_SHIPMENT_STATUSES } from '../../agents/config/agent.config';
import { UserModel } from '../../users/user.model';
import { ReferralPartnerModel } from '../../referrals/models/referral-partner.model';
import { countTeamRemaining } from './team-closure.guard';
import {
  ClosableRole,
  RoleClosureBlocker,
  RoleClosureBlockerCode,
  RoleClosureWarning,
} from '../role-closure.types';

/**
 * What stops a role closing (O-2), and what closing it costs the user (O-6) — ADR-A10.
 *
 * ── Every blocker is a REFUSAL, not a cascade ────────────────────────────────────
 * Each one names something another party depends on: a parcel an agent is holding, cash a
 * platform is owed, a payout in flight, goods on an agency's shelf. Closing over any of them
 * either strands it or corrupts someone else's balance, and anonymising the role removes the
 * contact details needed to settle it afterwards. So the answer is "settle it first", itemised,
 * and the list is evaluated TWICE — when the administrator asks and when the user confirms —
 * because seven days is long enough for a new order to arrive.
 *
 * ── Exclusion lists, where the source has one ────────────────────────────────────
 * "In flight" for orders is `ORDER_IN_FLIGHT_FILTER`, the rule `AccountClosureRepository` uses
 * too: derived by exclusion from the settled fulfilment statuses (a status added later counts as
 * live until somebody says otherwise), with a COMPLETED order settled whatever its status — a
 * physical order never moves past `delivered`, so the status alone would block forever.
 *
 * ── Reads only, and outside any transaction ───────────────────────────────────────
 * These are counts deciding whether to start. The confirm's transaction re-runs nothing here
 * except the `team_members` count (an invitation is a one-click write a pending request cannot
 * fully stop — see `RoleClosureService.confirm`);
 * the compare-and-set on the request and on each entity is what guards the race, and the
 * window between this read and that transaction is the same one ADR-A02 self-closure accepts.
 */

const OPEN_BOOKING_STATUSES = ['pending', 'confirmed'];
const OPEN_BOOKING_PAYMENT_STATUSES = ['pending', 'disputed', 'refund_pending'];
/** `failed` is not terminal for an agency (`failed → in_transit | returned`). */
const AGENCY_LIVE_SHIPMENT_STATUSES = [...UNTERMINATED_SHIPMENT_STATUSES, 'failed'];

type Push = (code: RoleClosureBlockerCode, count: number, money?: { amount: number; currency?: string }) => void;

/**
 * The credit-wallet warning for a balance (O-6, SERVICE-LISTINGS-PLAN L-12) — pure.
 * Positive: forfeited. Negative: the debt is written off at confirm (`amount` is the debt, as a
 * positive number). Zero: nothing to say. Never blocking — closing in debt is allowed.
 */
export function creditWarningsFor(balance: number): RoleClosureWarning[] {
  if (balance > 0) return [{ code: 'credit_balance_forfeited', amount: balance }];
  const debt = debtToWriteOff(balance);
  return debt > 0 ? [{ code: 'credit_debt_written_off', amount: debt }] : [];
}

function collector(): { blockers: RoleClosureBlocker[]; push: Push } {
  const blockers: RoleClosureBlocker[] = [];
  const push: Push = (code, count, money) => {
    if (count <= 0) return;
    blockers.push(money ? { code, count, amount: money.amount, currency: money.currency } : { code, count });
  };
  return { blockers, push };
}

export class RoleClosureBlockersService {
  /** Every reason this role cannot close now. Empty means it may. */
  async evaluate(role: ClosableRole, roleEntityId: string, userId: string): Promise<RoleClosureBlocker[]> {
    const { blockers, push } = collector();
    const now = new Date();

    switch (role) {
      case 'customer':
        await this.customer(roleEntityId, userId, push);
        break;
      case 'vendor':
        await this.vendor(roleEntityId, push, now);
        break;
      case 'agency':
        await this.agency(roleEntityId, push, now);
        break;
      case 'agent':
        await this.agent(roleEntityId, push);
        break;
    }
    await this.referralWallet(userId, push);
    return blockers;
  }

  /** O-6 — forfeitures to show the user before they confirm. Never blocking. */
  async warnings(role: ClosableRole, roleEntityId: string): Promise<RoleClosureWarning[]> {
    if (role === 'customer') return [];
    const now = new Date();
    const out: RoleClosureWarning[] = [];

    const plans = await SubscriberPlanModel.find({
      owner_type: role,
      owner_id: roleEntityId,
      status: { $in: ['active', 'pending_activation'] },
      // Every free tier of the role — both vendor kinds (SERVICE-LISTINGS-PLAN § C-5).
      plan_code: { $nin: freePlanCodesForRole(role) },
      expires_at: { $gt: now },
    }).lean().exec();
    for (const plan of plans) {
      out.push({ code: 'prepaid_plan_forfeited', planCode: plan.plan_code, expiresAt: plan.expires_at ?? undefined });
    }

    const wallet = await CreditWalletModel.findOne({ owner_type: role, owner_id: roleEntityId }).lean().exec();
    out.push(...creditWarningsFor(wallet?.balance ?? 0));
    return out;
  }

  /** Only on the last open role: with another role left, the person can still reach their wallet. */
  private async referralWallet(userId: string, push: Push): Promise<void> {
    const user = await UserModel.findById(userId).select('roles').lean().exec();
    if (!user || user.roles.length > 1) return;
    const partner = await ReferralPartnerModel.findOne({ user_id: userId }).select('_id').lean().exec();
    if (!partner) return;
    const account = await EarningsAccountModel.findOne({ owner_type: 'referral_partner', owner_id: partner._id }).lean().exec();
    if (!account) return;
    const total =
      (account.pending_balance ?? 0)
      + (account.available_balance ?? 0)
      + (account.requested_balance ?? 0)
      + (account.clawback_balance ?? 0);
    if (total !== 0) push('referral_balance', 1, { amount: total, currency: account.currency });
  }

  // ─── Per role ──────────────────────────────────────────────────────────────

  private async customer(customerId: string, userId: string, push: Push): Promise<void> {
    const [orders, bookings] = await Promise.all([
      OrderModel.countDocuments({
        customer_id: customerId,
        ...ORDER_IN_FLIGHT_FILTER,
      }).exec(),
      // Bookings key the customer by `userId` (the account), not by the customer profile.
      Booking.countDocuments({
        userId,
        $or: [
          { status: { $in: OPEN_BOOKING_STATUSES } },
          { paymentStatus: { $in: OPEN_BOOKING_PAYMENT_STATUSES } },
        ],
      }).exec(),
    ]);
    push('orders_in_flight', orders);
    push('bookings_upcoming', bookings);
  }

  private async vendor(vendorId: string, push: Push, now: Date): Promise<void> {
    const [orders, bookings, cod, stock, invoices, negotiations, stockRequests] = await Promise.all([
      OrderModel.countDocuments({
        vendor_id: vendorId,
        ...ORDER_IN_FLIGHT_FILTER,
      }).exec(),
      Booking.countDocuments({
        vendorId,
        $or: [
          { status: { $in: OPEN_BOOKING_STATUSES } },
          { paymentStatus: { $in: OPEN_BOOKING_PAYMENT_STATUSES } },
          { 'settlement.balanceDue': { $gt: 0 } },
        ],
      }).exec(),
      CashCollectionModel.countDocuments({ vendor_id: vendorId, status: 'pending' }).exec(),
      AgencyStockLevelModel.countDocuments({
        vendor_id: vendorId,
        $or: [{ quantity_on_hand: { $ne: 0 } }, { quantity_reserved: { $ne: 0 } }],
      }).exec(),
      AgencyStorageInvoiceModel.countDocuments({ vendor_id: vendorId, status: 'open' }).exec(),
      // A spendable price lock is a price a customer was promised; an open session is one
      // being haggled right now. Stale sessions past their expiry are neither.
      NegotiationSessionModel.countDocuments({
        vendor_id: vendorId,
        $or: [
          { status: 'open', expires_at: { $gt: now } },
          { status: 'agreed', 'lock.consumed_at': null, 'lock.expires_at': { $gt: now } },
        ],
      }).exec(),
      StockAdjustmentRequestModel.countDocuments({ vendor_id: vendorId, status: 'pending' }).exec(),
    ]);
    push('vendor_orders_in_flight', orders);
    push('vendor_bookings_open', bookings);
    push('cod_collections_pending', cod);
    push('agency_stock_held', stock);
    push('storage_invoices_open', invoices);
    push('negotiations_open', negotiations);
    push('stock_requests_pending', stockRequests);
    await this.team('vendor', vendorId, push, now);
    await this.money('vendor', vendorId, push);
  }

  private async agency(agencyId: string, push: Push, now: Date): Promise<void> {
    const [shipments, cod, remittances, discrepancies, stock, invoices, stockRequests] = await Promise.all([
      ShipmentModel.countDocuments({ agency_id: agencyId, status: { $in: AGENCY_LIVE_SHIPMENT_STATUSES } }).exec(),
      CashCollectionModel.countDocuments({ agency_id: agencyId, status: 'pending' }).exec(),
      AgencyRemittanceModel.countDocuments({ agency_id: agencyId, status: 'declared' }).exec(),
      CodDiscrepancyModel.countDocuments({ agency_id: agencyId, status: 'open' }).exec(),
      AgencyStockLevelModel.countDocuments({
        agency_id: agencyId,
        $or: [{ quantity_on_hand: { $ne: 0 } }, { quantity_reserved: { $ne: 0 } }],
      }).exec(),
      AgencyStorageInvoiceModel.countDocuments({ agency_id: agencyId, status: 'open' }).exec(),
      StockAdjustmentRequestModel.countDocuments({ agency_id: agencyId, status: 'pending' }).exec(),
    ]);
    push('shipments_unterminated', shipments);
    push('cod_collections_pending', cod);
    push('cod_remittances_declared', remittances);
    push('cod_discrepancies_open', discrepancies);
    push('agency_stock_held', stock);
    push('storage_invoices_open', invoices);
    push('stock_requests_pending', stockRequests);
    await this.team('agency', agencyId, push, now);
    await this.codCash('agency', agencyId, push);
    await this.money('agency', agencyId, push);
  }

  private async agent(agentId: string, push: Push): Promise<void> {
    const [shipments, handover, offers, cod, deposits, discrepancies] = await Promise.all([
      ShipmentModel.countDocuments({ agent_id: agentId, status: { $in: [...ACTIVE_SHIPMENT_STATUSES] } }).exec(),
      // After a post-pickup reassignment `agent_id` is cleared while the OLD agent still
      // physically holds the parcel until the replacement collects it.
      ShipmentModel.countDocuments({ status: 'handing_over', 'handover.from_agent_id': agentId }).exec(),
      ShipmentAssignmentOfferModel.countDocuments({ agent_id: agentId, status: 'pending' }).exec(),
      CashCollectionModel.countDocuments({ agent_id: agentId, status: 'pending' }).exec(),
      AgentDepositModel.countDocuments({ agent_id: agentId, status: 'declared' }).exec(),
      CodDiscrepancyModel.countDocuments({ agent_id: agentId, status: 'open' }).exec(),
    ]);
    push('shipments_active', shipments);
    push('shipments_handover_held', handover);
    push('offers_pending', offers);
    push('cod_collections_pending', cod);
    push('cod_deposits_declared', deposits);
    push('cod_discrepancies_open', discrepancies);
    await this.codCash('agent', agentId, push);
    await this.money('agent', agentId, push);
  }

  // ─── Team accounts (D-8/Q-9, O-21) ─────────────────────────────────────────

  /**
   * Staff still on the business: active, suspended, or a LIVE invitation — the shared
   * `countRemaining` filter the seat count and the roster use. Listed like every other blocker,
   * so the user's closure screen names it and `canConfirm` stays false until the team is empty.
   * `RoleClosureService.confirm` re-counts it INSIDE its transaction (an invitation can land
   * between this read and that write); both refusals are `ROLE_CLOSURE_BLOCKED`.
   */
  private async team(businessType: 'vendor' | 'agency', businessId: string, push: Push, now: Date): Promise<void> {
    push('team_members', await countTeamRemaining(businessType, businessId, now));
  }

  // ─── Shared money checks ──────────────────────────────────────────────────

  /** Cash the role holds on the platform's behalf. Its own blocker: it is a liability, not earnings. */
  private async codCash(ownerType: 'agent' | 'agency', ownerId: string, push: Push): Promise<void> {
    const account = await CodCashAccountModel.findOne({ owner_type: ownerType, owner_id: ownerId }).lean().exec();
    const balance = account?.balance ?? 0;
    if (balance !== 0) push('cod_cash_held', 1, { amount: balance });
  }

  /**
   * Earnings the role is owed or has requested. Closing over a balance clears the payout
   * details it would be paid to, so the money becomes unpayable — including auto-threshold
   * payouts nobody is watching.
   */
  private async money(ownerType: 'vendor' | 'agency' | 'agent', ownerId: string, push: Push): Promise<void> {
    const [held, accounts, allocations] = await Promise.all([
      PayoutRequestModel.countDocuments({
        owner_type: ownerType,
        owner_id: ownerId,
        status: { $in: [...PAYOUT_HELD_STATUSES] },
      }).exec(),
      EarningsAccountModel.find({ owner_type: ownerType, owner_id: ownerId }).lean().exec(),
      EarningsAllocationModel.countDocuments({
        beneficiary_type: ownerType,
        beneficiary_id: ownerId,
        status: 'held',
      }).exec(),
    ]);
    push('payout_request_held', held);
    push('earnings_allocations_held', allocations);
    for (const account of accounts) {
      const total =
        (account.pending_balance ?? 0)
        + (account.available_balance ?? 0)
        + (account.reserve_balance ?? 0)
        + (account.requested_balance ?? 0);
      if (total !== 0) push('earnings_balance', 1, { amount: total, currency: account.currency });
      // Beside the balance, never inside it: the balance is what we owe the role, this is what
      // the role owes us (C-5). Closing over it would anonymise the party a debt is owed by.
      const owed = account.clawback_balance ?? 0;
      if (owed > 0) push('earnings_clawback_outstanding', 1, { amount: owed, currency: account.currency });
    }
  }
}

export const roleClosureBlockersService = new RoleClosureBlockersService();

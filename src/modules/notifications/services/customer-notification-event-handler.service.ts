import mongoose from 'mongoose';
import { formatInTimeZone } from 'date-fns-tz';
import { CustomerNotificationRepository } from '../repositories/customer-notification.repository';
import { CustomerNotificationPreferenceRepository } from '../repositories/customer-notification-preference.repository';
import { CustomerModel, ICustomer } from '../../customers/customer.model';
import { Booking } from '../../booking/models/booking.model';
import { ProductModel } from '../../catalog/models/product.model';
import { StoreRepository } from '../../store/repositories/store.repository';
import { connectionService } from '../../channel-connections';
/**
 * ⚠ **The one reach from a notification stack into the bot surface, and it is one-way.** A chat
 * notification is a message the conversational model never sees; this is how it learns. Nothing
 * here reads anything back, and the import graph of that store is Redis plus a pure rules file,
 * so it closes no cycle. See `noteSentToChat`.
 */
import { botRecentlySentStore } from '../../bot-surface/services/bot-recently-sent.store';
import { buttonOnlySentText } from '../../bot-surface/domain/bot-recently-sent';
import { MailService } from '../../mail/mail.service';
import { TelegramNotificationService } from '../../telegram/services/telegram-notification.service';
import { getWhatsAppMessagingService } from '../../whatsapp/services/whatsapp-messaging.service';
import { WaServiceMessage } from '../../whatsapp/builders/service-message.builder';
import { WhatsappService } from '../../whatsapp/whatsapp.service';
import { TemplateComponent } from '../../whatsapp/types/whatsapp-message.types';
import { FcmPushService, ANDROID_CHANNELS } from './fcm-push.service';
import {
    CustomerDeliveryChannel,
    ICustomerNotification,
    CustomerNotificationType,
    CustomerAggregateType,
    CustomerNotificationAction
} from '../models/customer-notification.model';
import { ICustomerNotificationPreference } from '../models/customer-notification-preference.model';
import {
    renderCustomerInApp,
    renderCustomerChannelText,
    renderCustomerWhatsAppTemplateParams,
    renderCustomerButton,
    renderCustomerQuickReplies,
    renderCustomerTemplateQuickReplies,
    CUSTOMER_NOTIFICATION_CATALOG,
    viewLineFor,
    customerWhatsAppTemplateName,
    deliveryFailureLine,
    codReadyLine,
    deliveryFeeCashReadyLine,
    ticketReopenLine,
    refundAmountLine,
    refundDestinationLabel
} from '../catalog/customer-notification-catalog';
import type { ShipmentFailureReason } from '../../shipments/shipment.model';
import { ChannelText } from '../catalog/notification-catalog';
import { Language, resolveLanguage, templateLanguage, DEFAULT_LANGUAGE } from '../catalog/notification-i18n';
import { RenderContext, formatMomentsInContext, toTelegramNotificationBody, toWhatsAppNotificationBody } from '../catalog/message-renderer';
import { appointmentWhenPhrase } from '../../booking/domain/party-reminder';
import { DomainEvent } from '../../../core/events/event-bus';
import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import {
    closureReasonParam,
    closureDeadlineParam,
    occurredAtIso,
    RoleClosureRequestedPayload
} from './role-closure-context';

/**
 * Which preference group gates a situation, if any.
 *
 * ABSENCE MEANS ALWAYS-SEND, and that is the important half of this table.
 * Money (payments, refunds, balances) and cancellations carry no key, so no
 * preference can silence them — a customer is the counterparty to someone else's
 * action there, not the owner of a dashboard. See the preference model's
 * docstring for the reasoning.
 */
const SITUATION_PREFERENCE: Partial<
    Record<CustomerNotificationType, keyof ICustomerNotificationPreference['preferences']>
> = {
    'booking.created': 'bookingUpdates',
    'booking.confirmed': 'bookingUpdates',
    'booking.rescheduled': 'bookingUpdates',
    'booking.reschedule_proposed': 'bookingUpdates',
    'booking.reschedule_declined': 'bookingUpdates',
    'booking.completed': 'bookingUpdates',
    'booking.reminder': 'bookingReminders',
    'order.created': 'orderUpdates',
    'order.shipped': 'orderUpdates',
    'order.out_for_delivery': 'orderUpdates',
    'order.delivered': 'orderUpdates',
    'order.delivery_failed': 'orderUpdates',
    // The one situation nobody's action caused — so the one that most needs an off switch.
    'cart.abandoned': 'cartReminders'
    // Deliberately absent (always sent):
    //   booking.cancelled, booking.payment.received, booking.balance.due,
    //   booking.refunded, booking.refund.pending,
    //   order.cancelled, order.payment.received, order.refunded,
    //   ticket.replied, ticket.awaiting_customer, ticket.resolved,
    //   account.closure_requested (ADR-A10 — a closure request a setting could silence
    //   would expire unseen)
    //
    // ⚠ The three `ticket.*` situations are ungated, and the reason is NOT the
    // counterparty argument the money and cancellation groups rest on — a support
    // request is the customer's own. It is narrower: all three are the ANSWER to a
    // question they asked, and `awaiting_customer` is the platform saying it is
    // blocked on them. A preference that silenced those would mute the reply to your
    // own question and then hold the request open waiting for you, which is not a
    // setting anybody means to choose. No new preference key was added for them
    // either — one that can only sensibly hold one value is a switch with a wrong
    // position.
};

/** The questions a typed word must never answer, because the answer commits the customer's money. */
export const BUTTON_ONLY_SITUATIONS: ReadonlySet<CustomerNotificationType> = new Set<CustomerNotificationType>([
    'booking.price_proposed',
    'booking.reschedule_price_proposed',
]);

/**
 * Which of the eight ticket statuses a customer is told about (GAP-012).
 *
 * Exported and PURE so `test:customer-notifications` can drive the whole table without a
 * database — the same reason `deriveWorkingState` and `aggregatePaymentStatus` are extracted.
 * The handler below does the I/O; this is the policy, and the policy is what a regression
 * would silently change.
 *
 * ⚠ **Five of the eight are deliberately silent.** `in_progress` and the four
 * `waiting_on_{admin,vendor,agency,agent}` all mean "somebody else has it" — internal
 * progress, not news. This is the same rule `handleShipmentStatusChanged` applies to
 * `assigned` and `handing_over`, and for the same reason: forwarding them trains people to
 * ignore the channel that carries the answer.
 *
 * ⚠ **`open` is silent too, and that is not an oversight.** A customer arriving at `open` has
 * either just created the request — they know — or had it REOPENED, which only happens
 * because they replied. Both cases are the customer's own action.
 */
export function customerTicketSituationFor(
    newStatus: string | undefined
): CustomerNotificationType | null {
    if (newStatus === 'waiting_on_customer') return 'ticket.awaiting_customer';
    // Both terminal statuses share a situation. They do NOT share a sentence — only one can
    // be reopened by replying, and `reopenLine` carries the difference.
    if (newStatus === 'resolved' || newStatus === 'closed') return 'ticket.resolved';
    return null;
}

/** `payment.refunded` — the fields the refund messages read (REFUND-FLOW-PLAN § 3.4). */
interface RefundedPayload {
    orderId?: string;
    bookingId?: string;
    sourceKind?: string;
    refundId?: string | null;
    refundRequestId?: string;
    /** What the CUSTOMER receives (the net). */
    amount: number;
    grossAmount?: number;
    feeAmount?: number;
    feeRate?: number;
    /** 2026-10-22: the fee the payment provider kept when the customer paid, and the transfer fee. */
    paymentFee?: number;
    transferFee?: number;
    netAmount?: number;
    currency: string;
    /** `card_refund` · `payout` · `external`; absent on a legacy (orchestrator) event. */
    channel?: string | null;
    destinationMasked?: string | null;
}

/** `refund.status_changed` — published by `RefundRequestService` after every lifecycle write. */
export interface RefundStatusChangedPayload {
    refundRequestId?: string;
    sourceKind?: string;
    orderId?: string;
    bookingId?: string;
    orderNumber?: string | null;
    status?: string;
    requestedByRole?: string | null;
    paymentChannel?: string;
    channel?: string | null;
    grossAmount?: number;
    feeAmount?: number;
    feeRate?: number;
    paymentFee?: number;
    transferFee?: number;
    netAmount?: number;
    currency?: string;
    destinationMasked?: string | null;
}

/** Who may start a refund the customer is TOLD about at the request stage (R9). */
const CUSTOMER_VISIBLE_REQUESTERS: readonly string[] = ['vendor', 'system', 'admin'];

/**
 * Which situation a refund request's CURRENT status is, for its customer (REFUND-FLOW-PLAN § 8).
 * Pure and exported so `test:refund-customer-surface` drives the whole table without a database.
 *
 *  - `awaiting_approval` / `approved` → `*.refund.requested`, but ONLY when a vendor, the system or
 *    an administrator started it. A Support request is an internal step on the customer's own
 *    ticket — they asked; telling them "requested" back adds nothing, and the ticket reply does.
 *  - `waiting_for_cash` → `order.refund.waiting_for_cash` (COD orders only; a booking is never COD).
 *  - `sending` → `*.refund.sending`, ONLY for a payout: a card refund that is "sending" is a Stripe
 *    answer we could not read, which is not news for the customer.
 *  - `rejected` → `*.refund.declined`.
 *  - `completed` → null here: `payment.refunded` carries it, with the ledger ids.
 *  - `failed` → null, always: a customer never sees a failed transfer — the team retries it or pays
 *    it by hand, and the customer is still owed the money.
 */
export function customerRefundSituationFor(p: Pick<RefundStatusChangedPayload, 'sourceKind' | 'status' | 'requestedByRole' | 'channel'>): CustomerNotificationType | null {
    const order = p.sourceKind === 'order';
    if (!order && p.sourceKind !== 'booking') return null;
    switch (p.status) {
        case 'awaiting_approval':
        case 'approved':
            if (!CUSTOMER_VISIBLE_REQUESTERS.includes(String(p.requestedByRole))) return null;
            return order ? 'order.refund.requested' : 'booking.refund.requested';
        case 'waiting_for_cash':
            return order ? 'order.refund.waiting_for_cash' : null;
        case 'sending':
            if (p.channel !== 'payout') return null;
            return order ? 'order.refund.sending' : 'booking.refund.sending';
        case 'rejected':
            return order ? 'order.refund.declined' : 'booking.refund.declined';
        default:
            return null;
    }
}

/**
 * Which situation a COMPLETED refund is (`payment.refunded`): a card refund — or a legacy event
 * with no channel — keeps the existing full-amount message; a payout and an external settlement
 * carry the net and the R-3 fee line. Pure; exported for the suite.
 */
export function customerRefundCompletedSituationFor(
    sourceKind: 'order' | 'booking',
    channel: string | null | undefined
): CustomerNotificationType {
    if (sourceKind === 'order') {
        return channel === 'payout' ? 'order.refund.completed' : channel === 'external' ? 'order.refund.paid_externally' : 'order.refunded';
    }
    return channel === 'payout' ? 'booking.refund.completed' : channel === 'external' ? 'booking.refund.paid_externally' : 'booking.refunded';
}

/** The fee rate, recovered from the amounts when an event does not carry it (one decimal at most). */
function feePercentOf(gross: number, fee: number): number {
    if (!(gross > 0) || !(fee > 0)) return 0;
    return Math.round((fee / gross) * 1000) / 10;
}

interface DispatchParams {
    situation: CustomerNotificationType;
    customerId: string;
    aggregateType: CustomerAggregateType;
    aggregateId: string;
    idempotencyKey: string;
    context: RenderContext;
    /**
     * The chat this notification ANSWERS, when it answers one — today only a checkout's payment
     * result, carried from `IPaymentTransaction.originChat`. It takes the one secondary slot
     * ahead of the preference order; see `determineDeliveryChannels`.
     */
    originChat?: OriginChatChannel;
    /**
     * The chat that has ALREADY told the customer this, in its own words — today only a booking
     * made in a chat, whose confirmation that conversation sent itself. When the account is still
     * connected there, the notification is kept in the inbox and sent NOWHERE else: one message,
     * in the chat they booked from (owner decision, 2026-09-27). Unlinked since → preference order.
     */
    alreadyToldInChat?: OriginChatChannel;
    /**
     * The vendor's one-time reminder: reaches a customer who muted the automatic ones, because it
     * is someone else's action, capped at one (BOOKING-PARTY-REMINDER-PLAN D-5).
     */
    deliverDespiteMute?: boolean;
}

/** A chat a notification can answer in — the two the bot runs on. */
type OriginChatChannel = 'whatsapp' | 'telegram';

/** An event payload's `originChannel`, accepted only as one of the two — anything else is none. */
function originChatOf(value: unknown): OriginChatChannel | undefined {
    return value === 'whatsapp' || value === 'telegram' ? value : undefined;
}

/**
 * CustomerNotificationEventHandler
 *
 * Fourth multi-channel counterpart to the vendor / agency / agent handlers —
 * same rules (mandatory in-app record, always-on push, at most one
 * preference-gated secondary channel, catalog-driven localized copy).
 *
 * Two things are specific to customers:
 *
 * 1. **Times are formatted in the CUSTOMER's timezone** before they reach a
 *    template. `Customer.timezone` exists and defaults to `Africa/Douala`; a
 *    reminder that prints a UTC instant is worse than no reminder.
 * 2. **Some situations cannot be muted.** See SITUATION_PREFERENCE above.
 */
export class CustomerNotificationEventHandler {
    private notificationRepo: CustomerNotificationRepository;
    private preferenceRepo: CustomerNotificationPreferenceRepository;
    private mailService: MailService;
    private telegramService: TelegramNotificationService;
    private whatsappWindow: WhatsappService;
    private fcmPushService: FcmPushService;
    private storeRepo: StoreRepository;

    constructor() {
        this.notificationRepo = new CustomerNotificationRepository();
        this.preferenceRepo = new CustomerNotificationPreferenceRepository();
        this.mailService = new MailService();
        this.telegramService = new TelegramNotificationService();
        this.whatsappWindow = new WhatsappService();
        this.fcmPushService = new FcmPushService();
        this.storeRepo = new StoreRepository();
    }

    private isWhatsAppProviderConfigured(): boolean {
        return !!(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
    }

    // ─── Public entry point ──────────────────────────────────────────────────

    /**
     * Send one situation to one customer.
     *
     * Public because two callers are not events: `BookingReminderWorker` (time-
     * based) and the balance-due request raised at completion. Everything else
     * arrives through the consumer's event subscriptions.
     *
     * Never throws — a notification failure must not fail the business action
     * that triggered it.
     */
    async notify(params: DispatchParams): Promise<void> {
        try {
            await this.dispatch(params);
        } catch (error) {
            console.error(
                `[CustomerNotifications] Failed to dispatch '${params.situation}' to customer ${params.customerId}:`,
                error
            );
        }
    }

    /**
     * A vendor used their one reminder on this appointment. The same `booking.reminder` the sweep
     * sends: approved template, tested copy, and it already names the vendor.
     *
     * ⚠ **Throws, unlike `notify`.** The caller has already spent the reminder and releases it if
     * the inbox row could not be written, so a failure has to reach it. A failed secondary channel
     * still does not throw: it is recorded on the notification, as everywhere.
     */
    async sendBookingReminderFromVendor(p: {
        customer: ICustomer;
        bookingId: string;
        serviceName?: string | null;
        vendorName?: string | null;
        startAt: Date;
    }): Promise<void> {
        const lang = resolveLanguage(p.customer);
        await this.dispatch({
            situation: 'booking.reminder',
            customerId: p.customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.reminder.from_vendor:${p.bookingId}`,
            deliverDespiteMute: true,
            context: {
                bookingId: p.bookingId,
                serviceName: p.serviceName || this.genericService(lang),
                vendorName: p.vendorName || this.genericVendor(lang),
                whenPhrase: appointmentWhenPhrase(p.startAt, lang, p.customer.timezone),
                startAt: p.startAt
            }
        });
    }

    // ─── Booking events ──────────────────────────────────────────────────────

    async handleBookingCreated(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            customerId?: string;
            userId: string;
            productTitle?: string;
            vendorName?: string;
            startAt: string | Date;
            status?: string;
            requiresPayment?: boolean;
            /** The chat the booking was made in, if any (`booking.metadata.bookedInChat`). */
            bookedInChat?: string;
        };

        const customer = await this.resolveCustomerByUserId(p.customerId, p.userId);
        if (!customer) return;

        const lang = resolveLanguage(customer);
        const pending = p.status === 'pending';

        await this.notify({
            situation: 'booking.created',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.created:${p.bookingId}`,
            /**
             * ⭐ **One message, in the chat they booked from** (owner, 2026-09-27). A booking made
             * in a chat is confirmed THERE by that conversation — the screen's receipt, or the
             * assistant's answer — so this one is kept in the inbox and not sent a second time,
             * by email or on the other app. A storefront booking carries no mark and is unchanged.
             */
            alreadyToldInChat: originChatOf(p.bookedInChat),
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                vendorName: p.vendorName ?? this.genericVendor(lang),
                startAt: this.formatMoment(p.startAt, customer, lang),
                // Whether this is settled or waiting on the vendor is the single
                // most useful sentence in the message, and it depends on the
                // vendor's booking mode — so it is composed here, not templated.
                confirmationLine: pending
                    ? this.line(lang, {
                        en: 'The provider still needs to accept it — we will tell you as soon as they do.',
                        fr: 'Le prestataire doit encore l\'accepter — nous vous préviendrons dès que ce sera fait.',
                        pt: 'O prestador ainda tem de aceitar — avisamos assim que o fizer.',
                        es: 'El proveedor todavía debe aceptarla — te avisaremos en cuanto lo haga.',
                        ar: 'لا يزال مقدم الخدمة بحاجة إلى قبوله — سنخبرك بمجرد أن يفعل ذلك.'
                    })
                    : this.line(lang, {
                        en: 'It is confirmed.',
                        fr: 'Elle est confirmée.',
                        pt: 'Está confirmada.',
                        es: 'Está confirmada.',
                        ar: 'تم تأكيده.'
                    })
            }
        });
    }

    async handleBookingConfirmed(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            productTitle?: string;
            vendorName?: string;
            startAt: string | Date;
        };

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'booking.confirmed',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.confirmed:${p.bookingId}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                vendorName: p.vendorName ?? this.genericVendor(lang),
                startAt: this.formatMoment(p.startAt, customer, lang)
            }
        });
    }

    async handleBookingRescheduled(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            productTitle?: string;
            startAt: string | Date;
            previousStartAt: string | Date;
        };

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'booking.rescheduled',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            // Keyed on the new time: a booking can legitimately move more than
            // once, and each move is its own message.
            idempotencyKey: `customer.booking.rescheduled:${p.bookingId}:${new Date(p.startAt).getTime()}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                startAt: this.formatMoment(p.startAt, customer, lang),
                previousStartAt: this.formatMoment(p.previousStartAt, customer, lang)
            }
        });
    }

    /** `booking.reschedule_proposed` — the customer hears only of the VENDOR's proposals (D-9). */
    async handleBookingRescheduleProposed(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            proposedBy: 'vendor' | 'customer';
            productTitle?: string;
            vendorName?: string | null;
            startAt: string | Date;
            previousStartAt: string | Date;
            expiresAt: string | Date;
            currency?: string;
            price?: number | null;
            previousPrice?: number | null;
        };
        if (p.proposedBy !== 'vendor') return;

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);
        const priced = p.price !== null && p.price !== undefined;

        await this.notify({
            situation: priced ? 'booking.reschedule_price_proposed' : 'booking.reschedule_proposed',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: priced
                ? `customer.booking.reschedule_price_proposed:${p.bookingId}:${new Date(p.startAt).getTime()}:${p.price}`
                : `customer.booking.reschedule_proposed:${p.bookingId}:${new Date(p.startAt).getTime()}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                vendorName: p.vendorName ?? this.genericVendor(lang),
                startAt: this.formatMoment(p.startAt, customer, lang),
                previousStartAt: this.formatMoment(p.previousStartAt, customer, lang),
                expiresAt: this.formatMoment(p.expiresAt, customer, lang),
                currency: p.currency,
                amountFormatted: priced ? this.formatAmount(p.price!) : undefined,
                previousFormatted: priced ? this.formatAmount(p.previousPrice ?? 0) : undefined
            }
        });
    }

    /** `booking.price_proposed` — the vendor asks for a different price. No preference silences it. */
    async handleBookingPriceProposed(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            productTitle?: string | null;
            vendorName?: string | null;
            currency: string;
            startAt: string | Date;
            amount: number;
            previousAmount: number;
            proposedAt: string | Date;
            expiresAt: string | Date;
        };
        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'booking.price_proposed',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.price_proposed:${p.bookingId}:${new Date(p.proposedAt).getTime()}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                vendorName: p.vendorName ?? this.genericVendor(lang),
                currency: p.currency,
                amountFormatted: this.formatAmount(p.amount),
                previousFormatted: this.formatAmount(p.previousAmount),
                startAt: this.formatMoment(p.startAt, customer, lang),
                expiresAt: this.formatMoment(p.expiresAt, customer, lang)
            }
        });
    }

    /**
     * `booking.price_topup_due` — the agreed price is set, and this is what is owed for it. `purpose`
     * picks which of the two Pay buttons is drawn, because the two charges open differently: the first
     * payment of an unpaid booking, or the difference on one already paid.
     */
    async handleBookingPriceTopupDue(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            productTitle?: string | null;
            currency: string;
            amount: number;
            price: number;
            dueAt: string | Date;
            purpose: 'primary' | 'balance';
        };
        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'booking.price_topup_due',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.price_topup_due:${p.bookingId}:${p.amount}:${new Date(p.dueAt).getTime()}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                currency: p.currency,
                amountFormatted: this.formatAmount(p.amount),
                priceFormatted: this.formatAmount(p.price),
                dueAt: this.formatMoment(p.dueAt, customer, lang),
                payPriceBookingId: p.purpose === 'primary' ? p.bookingId : '',
                payBalanceBookingId: p.purpose === 'balance' ? p.bookingId : ''
            }
        });
    }

    /**
     * `booking.reschedule_answered` — the customer hears the vendor's answer to THEIR request
     * (D-8). An acceptance already reaches them as `booking.rescheduled` (the new time, both
     * times quoted), so only a decline is sent from here.
     */
    async handleBookingRescheduleAnswered(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            proposedBy: 'vendor' | 'customer';
            answer: 'accepted' | 'declined';
            productTitle?: string;
            vendorName?: string | null;
            proposedStartAt: string | Date;
            startAt: string | Date;
        };
        if (p.proposedBy !== 'customer' || p.answer !== 'declined') return;

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'booking.reschedule_declined',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.reschedule_declined:${p.bookingId}:${new Date(p.proposedStartAt).getTime()}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                vendorName: p.vendorName ?? this.genericVendor(lang),
                proposedStartAt: this.formatMoment(p.proposedStartAt, customer, lang),
                startAt: this.formatMoment(p.startAt, customer, lang)
            }
        });
    }

    async handleBookingCancelled(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            productTitle?: string;
            startAt: string | Date;
            cancelledByRole?: 'customer' | 'vendor' | 'system' | 'admin';
            paymentStatus?: string;
            priceSnapshot?: number;
            currency?: string;
        };

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'booking.cancelled',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.cancelled:${p.bookingId}`,
            context: {
                bookingId: p.bookingId,
                /**
                 * Only for the "Book again" quick reply, and deliberately looked up rather
                 * than taken from the event: `booking.cancelled`'s payload carries
                 * `productTitle` but no id, and widening it would be an event-shape change
                 * in the booking module for one button. A miss leaves the key absent, which
                 * DROPS the button — the right outcome when the service no longer exists.
                 */
                productId: await this.bookingProductId(p.bookingId),
                serviceName: p.productTitle ?? this.genericService(lang),
                startAt: this.formatMoment(p.startAt, customer, lang),
                cancelledBy: this.actorLabel(p.cancelledByRole, lang),
                // Where the money went belongs in THIS message. Splitting it into a
                // separate refund notification that may arrive minutes later (or
                // never, if the refund path fails) is how a cancellation reads as
                // theft.
                refundLine: this.refundLine(lang, p.paymentStatus)
            }
        });
    }

    async handleBookingCompleted(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            productTitle?: string;
            vendorName?: string;
            finalPrice: number;
            currency: string;
            balanceDue?: number;
        };

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);
        const balance = p.balanceDue ?? 0;

        await this.notify({
            situation: 'booking.completed',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.completed:${p.bookingId}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? this.genericService(lang),
                vendorName: p.vendorName ?? this.genericVendor(lang),
                currency: p.currency,
                finalPriceFormatted: this.formatAmount(p.finalPrice),
                balanceLine:
                    balance > 0
                        ? this.line(lang, {
                            en: 'There is a balance still to pay — see the booking.',
                            fr: 'Un solde reste à payer — voir la réservation.',
                            pt: 'Ainda há um saldo a pagar — veja a reserva.',
                            es: 'Queda un saldo por pagar — mira la reserva.',
                            ar: 'لا يزال هناك رصيد مستحق — راجع الحجز.'
                        })
                        : this.line(lang, {
                            en: 'Nothing further to pay.',
                            fr: 'Rien de plus à payer.',
                            pt: 'Nada mais a pagar.',
                            es: 'Nada más que pagar.',
                            ar: 'لا شيء آخر للدفع.'
                        })
            }
        });
    }

    async handleBookingPaymentUpdated(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            bookingId: string;
            userId: string;
            paymentStatus: string;
            productTitle?: string;
            startAt?: string | Date;
            amount?: number;
            currency?: string;
        };

        // Only the transitions a customer benefits from hearing about. `pending`
        // is the state during their own checkout — telling them is noise.
        //
        // ⚠ `refunded` and `refund_pending` are NOT taken here any more (REFUND-FLOW-PLAN § 8).
        // Refund news comes from the refund REQUEST — `refund.status_changed` (requested · sending
        // · declined) and `payment.refunded` (completed) — keyed per request, with the net and the
        // fee. Mapping the payment status as well would tell the customer twice, in two different
        // sentences. (Nothing published these two statuses on this event anyway.)
        const situation: CustomerNotificationType | null =
            p.paymentStatus === 'paid' ? 'booking.payment.received' : null;
        if (!situation) return;

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        /**
         * ⛔ **The payload is ENRICHED from the booking, and without it this message said "XAF 0".**
         *
         * `BookingService.markAsPaidByCash` — the only publisher of this event — sends no amount,
         * no currency, no service name and no time. This handler used to fill those with
         * `amount ?? 0` and an empty `startAt`, so the one booking payment confirmation that
         * actually fired told a customer *"Payment received: XAF 0 … for your service on ."* Fields
         * the publisher does send still win; the booking only fills the gaps.
         */
        const booking = await this.bookingContext(p.bookingId, customer, lang);

        await this.notify({
            situation,
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.${situation}:${p.bookingId}`,
            context: {
                bookingId: p.bookingId,
                serviceName: p.productTitle ?? booking?.serviceName ?? this.genericService(lang),
                startAt: p.startAt
                    ? this.formatMoment(p.startAt, customer, lang)
                    : booking?.startAt ?? '',
                currency: p.currency ?? booking?.currency ?? 'XAF',
                amountFormatted: this.formatAmount(p.amount ?? booking?.price ?? 0)
            }
        });
    }

    /**
     * ⭐ An ONLINE booking payment went through — and until this handler existed, nobody told the
     * customer.
     *
     * ── WHY A SUBSCRIBER, NOT A NEW PUBLISHER ─────────────────────────────────
     * The orchestrator always published `payment.received.full` / `.partial` for a booking,
     * carrying `aggregateType: 'booking'`; the vendor stack heard it and this stack returned on it.
     * The gap was a missing subscriber. Publishing a second event for one payment would give two
     * audiences two chances to disagree about it.
     *
     * ⚠ **Routed on `purpose`, never on full vs partial.** The event name compares THIS payment
     * with the original price, so a balance arrives as `partial` when it is smaller and `full`
     * when it is larger.
     *
     * ⚠ **A BALANCE payment is deliberately NOT announced here yet, and that is an open decision,
     * not an oversight.** `booking.payment.received`'s approved copy ends *"Nothing else to do — see
     * you then"*, which is false for a balance: a balance is paid AFTER the appointment happened.
     * Reusing it would send a sentence about the future for a visit that is over, and its words
     * live in a template Meta has already approved, so they cannot be edited here. Whether a
     * balance gets its own message (and a new template to approve) belongs to the proactive-message
     * design, where the template budget is decided once. Until then a balance payment stays silent
     * rather than wrong.
     *
     * ⚠ **Shares its idempotency key with the cash path on purpose**
     * (`customer.booking.payment.received:<bookingId>`): one booking is paid once, by one method,
     * and must never be confirmed twice.
     */
    async handleBookingPaymentReceived(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            aggregateType?: string;
            bookingId?: string;
            userId?: string;
            purpose?: string;
            paymentId?: string;
            amount?: number;
            currency?: string;
            /** The chat the payment was asked for from, if any (`IPaymentTransaction.originChat`). */
            originChannel?: string;
        };

        if (p.aggregateType !== 'booking' || !p.bookingId) return;

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);
        const booking = await this.bookingContext(p.bookingId, customer, lang);

        /**
         * ⭐ **A balance gets its OWN situation; it used to get silence.**
         *
         * This was `if (p.purpose === 'booking_balance') return;` — a deliberate early exit,
         * because `booking.payment.received` ends "see you then" and a balance is paid after
         * the appointment. Avoiding the false sentence by saying nothing left a customer who
         * had just handed over money with no confirmation at all.
         *
         * ⚠ **The two situations are told apart by `purpose`, exactly as the FAILURE twin
         * keys its idempotency on it** — and for the same underlying reason: a customer can
         * pay, and fail to pay, at both the original price and the balance, so the two must
         * never collapse onto one record.
         */
        const isBalance = p.purpose === 'booking_balance';

        await this.notify({
            situation: isBalance ? 'booking.balance.received' : 'booking.payment.received',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            // ⚠ A balance is keyed by its PAYMENT: since price proposals one booking can take several
            // (a difference, another after a reschedule, a balance at completion), and a key per
            // booking swallowed every receipt after the first.
            idempotencyKey: isBalance
                ? `customer.booking.balance.received:${p.bookingId}:${p.paymentId ?? ''}`
                : `customer.booking.payment.received:${p.bookingId}`,
            /**
             * ⭐ **In the chat the customer paid in** — the booking twin of the order fix of
             * 2026-09-22. The pay screen promised "I'll tell you in the chat"; without this the
             * preference order sent the receipt to Telegram, or by email, for a WhatsApp payer.
             */
            originChat: originChatOf(p.originChannel),
            context: {
                bookingId: p.bookingId,
                serviceName: booking?.serviceName ?? this.genericService(lang),
                // Unused by the balance copy, which carries no time by design.
                startAt: booking?.startAt ?? '',
                currency: p.currency ?? booking?.currency ?? 'XAF',
                amountFormatted: this.formatAmount(p.amount ?? booking?.price ?? 0)
            }
        });
    }

    /**
     * ⭐ A mobile-money charge for a booking did not go through — the original price or a balance.
     *
     * The orchestrator publishes `payment.failed` with `aggregateType: 'booking'` ONLY where the
     * gateway gave a verdict (webhook, verify / reconciliation sweep), on the transition into a dead
     * status — never from the catch of the gateway call, where a timeout cannot be told from a
     * refusal and a charge may still be live. Those exclusions are the orchestrator's and are
     * pinned there; this handler trusts that anything reaching it is a real failure.
     *
     * ⚠ **Both purposes are announced**, unlike success: `booking.payment_failed`'s copy was
     * written with no time and no "see you then", so the same sentence is true for a first payment
     * and for a balance.
     *
     * ⚠ **The key separates the original price from a balance**, because they are different charges
     * with different amounts and a customer can fail at both.
     */
    async handleBookingPaymentFailed(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            aggregateType?: string;
            bookingId?: string;
            userId?: string;
            purpose?: string;
            amount?: number;
            currency?: string;
            /** The failed charge, for the "Try again" quick reply. Published already. */
            paymentId?: string;
            /** The chat the payment was asked for from, if any (`IPaymentTransaction.originChat`). */
            originChannel?: string;
        };

        if (p.aggregateType !== 'booking' || !p.bookingId) return;

        const customer = await this.resolveCustomerByUserId(undefined, p.userId);
        if (!customer) return;
        const lang = resolveLanguage(customer);
        const booking = await this.bookingContext(p.bookingId, customer, lang);
        const isBalance = p.purpose === 'booking_balance';

        await this.notify({
            situation: 'booking.payment_failed',
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.booking.payment_failed:${p.bookingId}${isBalance ? ':balance' : ''}`,
            /** In the chat the customer paid in — as `handleBookingPaymentReceived`. */
            originChat: originChatOf(p.originChannel),
            context: {
                bookingId: p.bookingId,
                /**
                 * ⭐ **Try again re-opens the BOOKING's payment screen (`bpay:`)** — it drew
                 * `pay:rt:<transactionId>` until bookings phase 6, whose handler serves orders
                 * only and answered the customer about their orders; the transaction id it
                 * carried went with it. Exactly ONE of these two is filled: an empty
                 * placeholder drops its button (`renderCustomerQuickReplies`), which is how one
                 * message offers the price's screen or the balance's and never both. A button
                 * that outlives its failure is safe: the tap re-checks what is owed NOW
                 * (`assertSomethingDue`) and the screen re-resolves the amount.
                 */
                payPriceBookingId: isBalance ? '' : p.bookingId,
                payBalanceBookingId: isBalance ? p.bookingId : '',
                serviceName: booking?.serviceName ?? this.genericService(lang),
                currency: p.currency ?? booking?.currency ?? 'XAF',
                amountFormatted: this.formatAmount(p.amount ?? 0)
            }
        });
    }

    /**
     * What a booking message needs to say about the booking itself, read from the booking.
     *
     * ⚠ **Null rather than a throw on any miss.** A notification must never fail because a product
     * was since deleted or a booking id is stale; the callers fall back to the localized generic
     * wording, which is what every other booking message here already does.
     */
    /**
     * The product a booking was made against, for the "Book again" quick reply.
     *
     * ⚠ **Empty string on ANY miss, never a throw** — same rule as `bookingContext`. An
     * absent value drops the button (`renderCustomerQuickReplies`), which is exactly what
     * should happen when the service has since been deleted: offering to rebook something
     * that no longer exists is worse than offering nothing.
     */
    private async bookingProductId(bookingId: string): Promise<string> {
        if (!mongoose.Types.ObjectId.isValid(bookingId)) return '';
        const booking = await Booking.findById(bookingId).select('productId').lean();
        return booking?.productId?.toString() ?? '';
    }

    private async bookingContext(
        bookingId: string,
        customer: ICustomer,
        lang: Language
    ): Promise<{ serviceName: string | null; startAt: string; currency: string; price: number } | null> {
        if (!mongoose.Types.ObjectId.isValid(bookingId)) return null;
        const booking = await Booking.findById(bookingId)
            .select('productId startAt currency priceSnapshot')
            .lean();
        if (!booking) return null;

        const product = booking.productId
            ? await ProductModel.findById(booking.productId).select('title').lean()
            : null;

        return {
            serviceName: (product as { title?: string } | null)?.title ?? null,
            startAt: booking.startAt ? this.formatMoment(booking.startAt, customer, lang) : '',
            currency: booking.currency,
            price: booking.priceSnapshot
        };
    }

    // ─── Order events ────────────────────────────────────────────────────────

    async handleOrderCreated(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            orderId: string;
            vendorId?: string;
            customerId: string;
            orderNumber: string;
            vendorName?: string;
            totalAmount: number;
            currency: string;
            itemCount: number;
            /** Units (sum of quantities). `itemCount` is LINES — two packs of one product are 1. */
            unitCount?: number;
            paymentStatus?: string;
            /** Part online, part in cash (2026-11-01): the order waits for the online part. */
            partialPayment?: boolean;
        };

        const customer = await this.loadCustomer(p.customerId);
        if (!customer) return;
        const lang = resolveLanguage(customer);
        const vendorName = p.vendorName ?? (await this.shopNameOf(p.vendorId));

        await this.notify({
            situation: 'order.created',
            customerId: customer._id.toString(),
            aggregateType: 'order',
            aggregateId: p.orderId,
            idempotencyKey: `customer.order.created:${p.orderId}`,
            context: {
                orderId: p.orderId,
                orderNumber: p.orderNumber,
                vendorName: vendorName ?? this.genericVendor(lang),
                // What the customer counts is packs, not lines: "2 item(s)" for two of one product.
                itemCount: String(p.unitCount && p.unitCount > 0 ? p.unitCount : (p.itemCount ?? 1)),
                currency: p.currency,
                amountFormatted: this.formatAmount(p.totalAmount),
                paymentLine:
                    p.partialPayment === true
                        ? this.line(lang, {
                            en: 'Pay your part online to confirm it. The rest is paid in cash at delivery.',
                            fr: 'Payez votre part en ligne pour la confirmer. Le reste se paie en espèces à la livraison.',
                            pt: 'Pague a sua parte online para a confirmar. O resto paga-se em dinheiro na entrega.',
                            es: 'Paga tu parte en línea para confirmarlo. El resto se paga en efectivo en la entrega.',
                            ar: 'ادفع حصتك عبر الإنترنت لتأكيده. يُدفع الباقي نقدًا عند التسليم.'
                        })
                        : p.paymentStatus === 'paid'
                        ? this.line(lang, {
                            en: 'Payment received.',
                            fr: 'Paiement reçu.',
                            pt: 'Pagamento recebido.',
                            es: 'Pago recibido.',
                            ar: 'تم استلام الدفعة.'
                        })
                        : this.line(lang, {
                            en: 'We will confirm once payment is complete.',
                            fr: 'Nous confirmerons dès que le paiement sera finalisé.',
                            pt: 'Confirmaremos assim que o pagamento estiver concluído.',
                            es: 'Confirmaremos en cuanto se complete el pago.',
                            ar: 'سنؤكد بمجرد اكتمال الدفع.'
                        })
            }
        });
    }

    async handleOrderPaymentReceived(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            orderId: string;
            customerId?: string;
            orderNumber?: string;
            vendorName?: string;
            amount: number;
            currency: string;
            aggregateType?: string;
            /** The chat the checkout came from, if it came from one (`IPaymentTransaction.originChat`). */
            originChannel?: string;
        };

        // The event also fires for plan purchases and credit top-ups, which are
        // not customer orders. No orderId → not ours.
        if (!p.orderId || (p.aggregateType && p.aggregateType !== 'order')) return;

        const { customer, orderNumber, vendorName } = await this.customerFromOrder(p.orderId, p.customerId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'order.payment.received',
            customerId: customer._id.toString(),
            aggregateType: 'order',
            aggregateId: p.orderId,
            idempotencyKey: `customer.order.payment.received:${p.orderId}`,
            originChat: originChatOf(p.originChannel),
            context: {
                orderId: p.orderId,
                orderNumber: p.orderNumber ?? orderNumber ?? p.orderId,
                vendorName: p.vendorName ?? vendorName ?? this.genericVendor(lang),
                currency: p.currency,
                amountFormatted: this.formatAmount(p.amount)
            }
        });
    }

    /** A partial order's online part arrived. Answered in the chat the checkout came from, if any. */
    async handleOrderPrepaymentReceived(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            orderId: string;
            customerId?: string;
            orderNumber?: string;
            amountPaidOnline: number;
            balanceDue: number;
            currency: string;
            originChannel?: string;
        };

        const { customer, orderNumber, vendorName } = await this.customerFromOrder(p.orderId, p.customerId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'order.prepayment.received',
            customerId: customer._id.toString(),
            aggregateType: 'order',
            aggregateId: p.orderId,
            idempotencyKey: `customer.order.prepayment.received:${p.orderId}`,
            originChat: originChatOf(p.originChannel),
            context: {
                orderId: p.orderId,
                orderNumber: p.orderNumber ?? orderNumber ?? p.orderId,
                vendorName: vendorName ?? this.genericVendor(lang),
                currency: p.currency,
                paidFormatted: this.formatAmount(p.amountPaidOnline),
                balanceFormatted: this.formatAmount(p.balanceDue)
            }
        });
    }

    /**
     * ⭐ The charge did not go through, and until this existed nobody told the customer.
     *
     * ── WHAT WAS WRONG ──────────────────────────────────────────────────────
     * Every other checkout outcome spoke. A failed payment did not: the orchestrator published
     * `payment.received.full` on success and published nothing at all on FAILED or CANCELLED,
     * so a refused mobile-money push was indistinguishable from a successful payment that had
     * gone quiet. The customer waited for an order that was never coming — at the exact moment
     * they most needed to hear from us, and with the copy for it already sitting in the
     * catalogue.
     *
     * ── THREE THINGS THE COPY MUST KEEP DOING, ALL LOAD-BEARING ─────────────
     * They belong to `order.payment_failed`'s own entry, and they constrain this handler too
     * because they decide what may be interpolated:
     *
     *   - **It does not say cancelled.** The basket survives, the orders exist and the charge
     *     is retryable (`checkout_retry_payment`). Announcing a cancellation would destroy a
     *     recoverable sale and send the customer back to start from nothing.
     *   - **It blames nobody.** The common causes are an unapproved prompt and a timeout,
     *     neither of which is a judgement on the customer — which is also why the gateway's own
     *     `reason` is NEVER relayed. It is provider-sourced text that names provider codes.
     *   - **It names the amount**, so a customer with two orders in flight knows which this is.
     *
     * ── ⚠ IT IS UNGATED BY PREFERENCE, AND THAT IS THE MONEY RULE ───────────
     * `SITUATION_PREFERENCE` deliberately has no key for it. Money and cancellations carry
     * none, so no setting can silence them — and this is the strongest case for that rule on
     * the whole table: a customer who muted "order updates" and then quietly lost an order to
     * a failed charge would have muted the one message that was not optional.
     *
     * ⚠ **De-duplicated by the orchestrator's transition guard, not by the key alone.**
     * `createIfNotExists` upserts the in-app row but `dispatch` still re-delivers the push and
     * the WhatsApp template, so what actually stops three identical messages is that the
     * publisher fires on the *change* into a dead status. The key is the backstop.
     */
    async handleOrderPaymentFailed(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            orderId?: string;
            customerId?: string;
            orderNumber?: string;
            amount: number;
            currency: string;
            aggregateType?: string;
            /** The failed charge, for the "Try again" quick reply. Published already. */
            paymentId?: string;
            /** The chat the checkout came from, if it came from one (`IPaymentTransaction.originChat`). */
            originChannel?: string;
        };

        // The same charge pipeline carries bookings, plan purchases and credit top-ups.
        // No orderId → not ours, exactly as `handleOrderPaymentReceived` decides.
        if (!p.orderId || (p.aggregateType && p.aggregateType !== 'order')) return;

        const { customer, orderNumber } = await this.customerFromOrder(p.orderId, p.customerId);
        if (!customer) return;

        await this.notify({
            situation: 'order.payment_failed',
            customerId: customer._id.toString(),
            aggregateType: 'order',
            aggregateId: p.orderId,
            idempotencyKey: `customer.order.payment_failed:${p.orderId}`,
            originChat: originChatOf(p.originChannel),
            context: {
                orderId: p.orderId,
                /** See the booking twin: the tap must name the charge it was drawn under. */
                transactionId: p.paymentId ?? '',
                orderNumber: p.orderNumber ?? orderNumber ?? p.orderId,
                currency: p.currency,
                amountFormatted: this.formatAmount(p.amount)
            }
        });
    }

    async handleOrderCancelled(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            orderId: string;
            customerId?: string;
            orderNumber?: string;
            paymentStatus?: string;
        };

        const { customer, orderNumber } = await this.customerFromOrder(p.orderId, p.customerId);
        if (!customer) return;
        const lang = resolveLanguage(customer);

        await this.notify({
            situation: 'order.cancelled',
            customerId: customer._id.toString(),
            aggregateType: 'order',
            aggregateId: p.orderId,
            idempotencyKey: `customer.order.cancelled:${p.orderId}`,
            context: {
                orderId: p.orderId,
                orderNumber: p.orderNumber ?? orderNumber ?? p.orderId,
                refundLine: this.refundLine(lang, p.paymentStatus)
            }
        });
    }

    /**
     * ⭐ The money went back, and until this existed nobody said so.
     *
     * `order.refunded` was fully built — copy in five languages, an approved template, a URL
     * button, and a written decision to send it ungated — and NOTHING raised it. Meanwhile the
     * orchestrator has published `payment.refunded` after every completed refund, carrying
     * `orderId` for an order, and nothing subscribed to that either. This joins the two; the
     * money path is untouched.
     *
     * ⚠ **Keyed per REFUND, not per order.** A refund can be partial and an order can take
     * several (`totalRefunded` accumulates), and the copy names the amount of THIS refund. A key
     * per order would deliver the first partial refund and silently swallow every later one —
     * the customer would be told about 2,000 of a 5,000 return and never about the rest.
     *
     * ⚠ **Bookings are dropped here on purpose** — `handleBookingRefunded` takes them, from the
     * same event. (This used to say `booking.payment.updated` told that customer; nothing ever
     * published it with `refunded`, so a booking refund was announced to nobody.)
     *
     * ⭐ **Routed on `channel` since the refund flow (REFUND-FLOW-PLAN § 8).** A CARD refund (or a
     * legacy event with no channel) is `order.refunded`: full amount, back to the card, no fee. A
     * PAYOUT is `order.refund.completed` and an EXTERNAL settlement `order.refund.paid_externally`,
     * both with the net and the 2% fee line. `amount` is the NET — what the customer receives.
     *
     * Ungated by preference, as money is everywhere on this table (`SITUATION_PREFERENCE`).
     */
    async handleOrderRefunded(event: DomainEvent): Promise<void> {
        const p = event.payload as RefundedPayload;

        if (!p.orderId || p.bookingId || (p.sourceKind && p.sourceKind !== 'order')) return;

        const { customer, orderNumber, currency } = await this.customerFromOrder(p.orderId);
        if (!customer) return;
        const lang = resolveLanguage(customer);
        const situation = customerRefundCompletedSituationFor('order', p.channel)!;
        const refundKey = p.refundRequestId ?? p.refundId ?? event.occurredAt?.valueOf?.() ?? Date.now();

        await this.notify({
            situation,
            customerId: customer._id.toString(),
            aggregateType: 'order',
            aggregateId: p.orderId,
            // No refundId would mean an event published by something other than the
            // orchestrator; fall back to the stamp so it still cannot collide with a real one.
            idempotencyKey: situation === 'order.refunded'
                ? `customer.order.refunded:${p.orderId}:${p.refundId ?? event.occurredAt?.valueOf?.() ?? Date.now()}`
                : `customer.${situation}:${refundKey}`,
            context: {
                orderId: p.orderId,
                orderNumber: orderNumber ?? p.orderId,
                currency: p.currency ?? currency,
                amountFormatted: this.formatAmount(p.amount),
                ...this.refundMoneyContext(p, p.currency ?? currency ?? 'XAF', lang)
            }
        });
    }

    /**
     * ⭐ A BOOKING refund arrived — the booking half of `payment.refunded`, which nothing
     * announced until the refund flow (REFUND-FLOW-PLAN § 8). Same routing as the order half:
     * card → `booking.refunded`, payout → `booking.refund.completed`, external →
     * `booking.refund.paid_externally`. Keyed per refund request.
     */
    async handleBookingRefunded(event: DomainEvent): Promise<void> {
        const p = event.payload as RefundedPayload;
        if (!p.bookingId || (p.sourceKind && p.sourceKind !== 'booking')) return;

        const { customer, context } = await this.refundBookingContext(p.bookingId);
        if (!customer || !context) return;
        const lang = resolveLanguage(customer);
        const situation = customerRefundCompletedSituationFor('booking', p.channel)!;
        const refundKey = p.refundRequestId ?? p.refundId ?? event.occurredAt?.valueOf?.() ?? Date.now();
        const currency = p.currency ?? context.currency ?? 'XAF';

        await this.notify({
            situation,
            customerId: customer._id.toString(),
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey: `customer.${situation}:${p.bookingId}:${refundKey}`,
            context: {
                bookingId: p.bookingId,
                serviceName: context.serviceName ?? this.genericService(lang),
                currency,
                amountFormatted: this.formatAmount(p.amount),
                ...this.refundMoneyContext(p, currency, lang)
            }
        });
    }

    /**
     * A refund request moved (`refund.status_changed`, REFUND-FLOW-PLAN § 8) — requested, waiting
     * for the courier's cash (COD), being sent, or declined. The policy is
     * `customerRefundSituationFor` (pure, exported for the suite); this does the I/O.
     *
     * Keyed per (request, situation): a request can announce the same status twice (a retry goes
     * back to `sending`), and the customer must hear it once.
     */
    async handleRefundStatusChanged(event: DomainEvent): Promise<void> {
        const p = event.payload as RefundStatusChangedPayload;
        const situation = customerRefundSituationFor(p);
        if (!situation || !p.refundRequestId) return;

        if (p.sourceKind === 'order' && p.orderId) {
            const { customer, orderNumber, currency } = await this.customerFromOrder(p.orderId);
            if (!customer) return;
            const lang = resolveLanguage(customer);
            const cur = p.currency ?? currency ?? 'XAF';
            await this.notify({
                situation,
                customerId: customer._id.toString(),
                aggregateType: 'order',
                aggregateId: p.orderId,
                idempotencyKey: `customer.${situation}:${p.refundRequestId}`,
                context: {
                    orderId: p.orderId,
                    orderNumber: p.orderNumber ?? orderNumber ?? p.orderId,
                    currency: cur,
                    amountFormatted: this.formatAmount(p.grossAmount ?? 0),
                    ...this.refundMoneyContext({ ...p, amount: p.netAmount ?? 0 }, cur, lang)
                }
            });
            return;
        }

        if (p.sourceKind === 'booking' && p.bookingId) {
            const { customer, context } = await this.refundBookingContext(p.bookingId);
            if (!customer || !context) return;
            const lang = resolveLanguage(customer);
            const cur = p.currency ?? context.currency ?? 'XAF';
            await this.notify({
                situation,
                customerId: customer._id.toString(),
                aggregateType: 'booking',
                aggregateId: p.bookingId,
                idempotencyKey: `customer.${situation}:${p.refundRequestId}`,
                context: {
                    bookingId: p.bookingId,
                    serviceName: context.serviceName ?? this.genericService(lang),
                    currency: cur,
                    amountFormatted: this.formatAmount(p.grossAmount ?? 0),
                    ...this.refundMoneyContext({ ...p, amount: p.netAmount ?? 0 }, cur, lang)
                }
            });
        }
    }

    /** The money half of every refund message: net, destination and the R-3 fee line. */
    private refundMoneyContext(
        p: {
            amount?: number;
            netAmount?: number;
            grossAmount?: number;
            feeAmount?: number;
            feeRate?: number;
            paymentFee?: number;
            transferFee?: number;
            destinationMasked?: string | null;
        },
        currency: string,
        lang: Language
    ): RenderContext {
        const net = p.netAmount ?? p.amount ?? 0;
        const fee = p.feeAmount ?? 0;
        const gross = p.grossAmount ?? net + fee;
        return {
            netFormatted: this.formatAmount(net),
            destination: refundDestinationLabel(p.destinationMasked ?? null, lang),
            amountLine: refundAmountLine(
                {
                    netAmount: net,
                    grossAmount: gross,
                    feeAmount: fee,
                    feePercent: p.feeRate ?? feePercentOf(gross, fee),
                    currency,
                    paymentFee: p.paymentFee,
                    transferFee: p.transferFee,
                },
                lang
            )
        };
    }

    /** The customer and the service name behind a booking refund. `Booking.userId` is a USERS id. */
    private async refundBookingContext(
        bookingId: string
    ): Promise<{ customer: ICustomer | null; context: { serviceName: string | null; currency: string } | null }> {
        if (!mongoose.Types.ObjectId.isValid(bookingId)) return { customer: null, context: null };
        const booking = await Booking.findById(bookingId).select('userId').lean<{ userId?: unknown } | null>();
        if (!booking?.userId) return { customer: null, context: null };
        const customer = await this.resolveCustomerByUserId(undefined, String(booking.userId));
        if (!customer) return { customer: null, context: null };
        const ctx = await this.bookingContext(bookingId, customer, resolveLanguage(customer));
        return { customer, context: ctx ? { serviceName: ctx.serviceName, currency: ctx.currency } : null };
    }

    /**
     * Delivery progress, derived from the shipment lifecycle.
     *
     * Only four of the shipment statuses are worth a customer's attention, and
     * the mapping is deliberately narrow: `assigned`, `handing_over` and the rest
     * are internal logistics that would train someone to ignore the channel.
     */
    async handleShipmentStatusChanged(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            shipmentId: string;
            orderId: string;
            customerId?: string | null;
            status: string;
            trackingNumber?: string | null;
            failureReason?: ShipmentFailureReason | null;
            failureNote?: string | null;
        };

        const situation: CustomerNotificationType | null =
            p.status === 'picked_up'
                ? 'order.shipped'
                : p.status === 'in_transit'
                    ? 'order.out_for_delivery'
                    : p.status === 'delivered'
                        ? 'order.delivered'
                        : p.status === 'failed'
                            ? 'order.delivery_failed'
                            : null;
        if (!situation) return;

        const { customer, orderNumber, isCod, amountDue, currency, deliveryFeeCashOrder } = await this.customerFromOrder(
            p.orderId,
            p.customerId ?? undefined
        );
        if (!customer) return;
        const lang = resolveLanguage(customer);
        // Cash for delivery (W-F): the goods were paid online, THIS parcel's delivery fee is handed
        // to the rider — the out-for-delivery message says how much, like the COD line does.
        const feeCash = !isCod && deliveryFeeCashOrder
            ? await this.deliveryFeeCashOf(deliveryFeeCashOrder, p.shipmentId)
            : 0;

        await this.notify({
            situation,
            customerId: customer._id.toString(),
            aggregateType: 'shipment',
            aggregateId: p.shipmentId,
            // Keyed by shipment AND status: an order can have several parcels, and
            // `failed → in_transit → failed` is an allowed cycle.
            idempotencyKey: `customer.${situation}:${p.shipmentId}`,
            context: {
                orderId: p.orderId,
                orderNumber: orderNumber ?? p.orderId,
                trackingNumber: p.trackingNumber ?? '',
                // "Have the cash ready" — the out-for-delivery message exists to get
                // someone to the door, and for a COD order arriving without the
                // money is a wasted trip and a `payment_refused` failure.
                codLine: feeCash > 0
                    ? deliveryFeeCashReadyLine(feeCash, currency ?? 'XAF', lang)
                    : codReadyLine(isCod ?? false, amountDue ?? 0, currency ?? 'XAF', lang),
                // The agent's operational reason, phrased for the person who was
                // waiting in. `failureNote` is deliberately NOT surfaced — it is
                // internal free text written for a dispatcher.
                reasonLine: deliveryFailureLine(p.failureReason, lang)
            }
        });
    }

    // ─── Context helpers ─────────────────────────────────────────────────────

    /**
     * A booking stores `userId` (the User), not the Customer profile id, so the
     * customer is resolved through it. Returns null when there is no customer
     * profile — a vendor can book on their own account, and there is nobody to
     * notify.
     */
    private async resolveCustomerByUserId(
        customerId: string | undefined,
        userId: string | undefined
    ): Promise<ICustomer | null> {
        if (customerId) {
            const byId = await this.loadCustomer(customerId);
            if (byId) return byId;
        }
        if (!userId || !mongoose.Types.ObjectId.isValid(userId)) return null;
        return CustomerModel.findOne({ user_id: new mongoose.Types.ObjectId(userId) });
    }

    // ─── Support requests (GAP-012) ──────────────────────────────────────────

    /**
     * A note was added to a ticket.
     *
     * ── THREE GATES, AND EACH DROPS A DIFFERENT WRONG RECIPIENT ─────────────
     * 1. **Public notes only.** A private note is visible to its author, admins and an
     *    explicit list; telling the customer one arrived would disclose that a
     *    conversation they cannot read is happening about them, which is the whole
     *    distinction `NoteVisibility` exists to draw.
     * 2. **Not the customer's own note.** Otherwise every message they send notifies
     *    them about themselves — and on WhatsApp, inside their own service window,
     *    immediately after they typed it.
     * 3. **A ticket the customer opened AS a customer** (`created_by_role`). Since the
     *    GAP-002 D-3 reversal every vendor, agency and agent who messages the bot holds a
     *    customer profile too, so "does this user have a customer row" no longer means
     *    "this is a customer's ticket". Without this gate a vendor's support thread about
     *    their payout would arrive in their customer inbox, in customer vocabulary.
     */
    async handleTicketNoteCreated(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            ticketId: string;
            noteId: string;
            authorRole?: string;
            visibility?: string;
        };

        if (p.visibility !== 'public') return;
        if (p.authorRole === 'customer') return;

        const ticket = await this.customerTicket(p.ticketId);
        if (!ticket) return;

        await this.notify({
            situation: 'ticket.replied',
            customerId: ticket.customer._id.toString(),
            aggregateType: 'ticket',
            aggregateId: p.ticketId,
            // Keyed on the NOTE, not the ticket: a second reply is a second thing to be
            // told about. Every other key on this handler is keyed on the aggregate
            // because those situations happen once.
            idempotencyKey: `customer.ticket.replied:${p.noteId}`,
            context: { ticketId: p.ticketId, subject: ticket.subject }
        });
    }

    /**
     * A ticket changed status.
     *
     * Only three of the eight statuses reach the customer — `waiting_on_customer`, and the
     * two terminal ones. The rest (`in_progress`, and waiting on admin/vendor/agency/agent)
     * all mean "somebody else has it", which is the same reason the shipment handler drops
     * `assigned` and `handing_over`.
     *
     * ⚠ **`resolved` and `closed` share a situation but not a sentence.** Both are terminal
     * and only one can be reopened by replying, so `reopenLine` carries the difference —
     * see `ticketReopenLine`. Collapsing them into one wording would have the platform
     * promise a route it has shut.
     */
    async handleTicketStatusChanged(event: DomainEvent): Promise<void> {
        const p = event.payload as {
            ticketId: string;
            oldStatus?: string;
            newStatus?: string;
        };

        const isClosed = p.newStatus === 'closed';
        const situation = customerTicketSituationFor(p.newStatus);
        if (!situation) return;

        const ticket = await this.customerTicket(p.ticketId);
        if (!ticket) return;

        await this.notify({
            situation,
            customerId: ticket.customer._id.toString(),
            aggregateType: 'ticket',
            aggregateId: p.ticketId,
            // The TRANSITION, not the ticket: `resolved → in_progress → resolved` is a
            // legal cycle and each arrival is worth telling somebody about, exactly as
            // `failed → in_transit → failed` is on a shipment.
            idempotencyKey: `customer.ticket.status:${p.ticketId}:${p.oldStatus ?? 'unknown'}:${p.newStatus}`,
            context: {
                ticketId: p.ticketId,
                subject: ticket.subject,
                /**
                 * ⭐ **The "Not sorted" button's condition, expressed as a present-or-absent
                 * id rather than as a second conditional mechanism.**
                 *
                 * `ticket.resolved`'s quick reply names `{{reopenableTicketId}}`, and
                 * `renderCustomerQuickReplies` drops any button whose placeholders are not
                 * supplied. So setting this only for a RESOLVED request makes the button
                 * appear exactly where `reopenLine` already promises a reply will be read,
                 * and vanish on a CLOSED one — where offering it would send somebody at a
                 * door the platform has shut, which is the fault the two sentences exist to
                 * avoid. The button and the sentence cannot disagree, because both are
                 * driven by `isClosed`.
                 */
                reopenableTicketId: isClosed ? '' : p.ticketId,
                reopenLine: ticketReopenLine(isClosed, resolveLanguage(ticket.customer))
            }
        });
    }

    /**
     * The ticket and its customer, or null when this ticket is not a customer's.
     *
     * ⚠ **The subject is TRUNCATED to 60 characters**, and that is not cosmetic. It is a
     * customer-authored string up to 200 characters that reaches a lock-screen push, an
     * email subject line and — the binding one — a WhatsApp template parameter. Meta caps a
     * parameter's length and rejects the whole send if it is exceeded, so an untruncated
     * subject would make long-titled requests silently undeliverable on the one channel
     * GAP-012 is about. Newlines are collapsed for the same reason: a template parameter
     * may not contain one at all.
     */
    private async customerTicket(
        ticketId: string
    ): Promise<{ customer: ICustomer; subject: string } | null> {
        if (!ticketId || !mongoose.Types.ObjectId.isValid(ticketId)) return null;

        // Lazily imported: the tickets module reaches back into notifications, and a
        // top-level import here closes a require cycle at boot — the same reason
        // `customerFromOrder` imports the order model this way.
        const { TicketModel } = await import('../../tickets/models/ticket.model');
        const ticket = await TicketModel.findById(ticketId)
            .select('subject created_by_role created_by_user_id')
            .lean();

        if (!ticket || ticket.created_by_role !== 'customer') return null;

        const customer = await CustomerModel.findOne({ user_id: ticket.created_by_user_id });
        if (!customer) return null;

        const subject = String(ticket.subject ?? '').replace(/\s+/g, ' ').trim();
        return {
            customer,
            subject: subject.length > 60 ? `${subject.slice(0, 57)}…` : subject
        };
    }

    // ─── Role closure (ADR-A10) ──────────────────────────────────────────────

    /**
     * `role_closure.requested` with `role: 'customer'` → ask the customer to confirm closing
     * their account. **Unmutable** — `account.closure_requested` has no key in
     * `SITUATION_PREFERENCE`, on the same footing as money: a closure request that a setting
     * could silence would simply expire unseen.
     */
    async handleRoleClosureRequested(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as RoleClosureRequestedPayload;
            if (p?.role !== 'customer' || !p.roleEntityId || !p.requestId) return;

            const customer = await this.loadCustomer(p.roleEntityId);
            if (!customer) return;
            const lang = resolveLanguage(customer);

            await this.notify({
                situation: 'account.closure_requested',
                customerId: customer._id.toString(),
                aggregateType: 'account',
                aggregateId: p.requestId,
                idempotencyKey: `account.closure_requested:${p.requestId}:${occurredAtIso(event.occurredAt)}`,
                context: {
                    requestId: p.requestId,
                    reason: closureReasonParam(p.reason, lang),
                    // `closureDeadlineParam` formats exactly as `formatMoment` does, in
                    // `Customer.timezone`, and never returns '' (an empty template parameter
                    // is a refused send).
                    expiresAt: closureDeadlineParam(p.expiresAt, customer.timezone, lang)
                }
            });
        } catch (error) {
            console.error('[CustomerNotifications] Failed to handle role_closure.requested:', error);
        }
    }

    /**
     * The delivery fee a parcel of a `cash_to_rider` order hands the rider (W-F): its pending
     * fee-only collection when one exists (it follows any fee change), else the shipment's
     * customer fee. 0 when the parcel collects no cash. Best-effort: a read failure drops the line.
     */
    private async deliveryFeeCashOf(
        order: { payment_method: string; delivery_fee_payment: 'cash_to_rider'; delivery_payer: any },
        shipmentId: string
    ): Promise<number> {
        try {
            if (!shipmentId || !mongoose.Types.ObjectId.isValid(shipmentId)) return 0;
            // Imported lazily for the same require-cycle reason as the order model below.
            const [{ ShipmentModel }, { CashCollectionModel }, { customerDeliveryFeeOf, paysDeliveryFeeInCash }] = await Promise.all([
                import('../../shipments/shipment.model'),
                import('../../cod/models/cash-collection.model'),
                import('../../orders/domain/delivery-payer'),
            ]);
            const shipment = await ShipmentModel.findById(shipmentId).select('delivery_payer customer_delivery_fee').lean();
            if (!shipment || !paysDeliveryFeeInCash(order as any, shipment as any)) return 0;
            const collection = await CashCollectionModel.findOne({ shipment_id: shipmentId }).select('status expected_amount').lean();
            if (collection) return collection.status === 'pending' ? collection.expected_amount : 0;
            return customerDeliveryFeeOf(order as any, shipment as any);
        } catch (error) {
            console.error('[CustomerNotificationEventHandler] delivery-fee cash line skipped:', error);
            return 0;
        }
    }

    private async loadCustomer(customerId: string | undefined): Promise<ICustomer | null> {
        if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) return null;
        return CustomerModel.findById(customerId);
    }

    /**
     * Resolve the customer and the order facts the copy needs.
     *
     * Always reads the order even when `customerId` is on the event: the order
     * number and the COD amount are what the messages actually say, and a
     * notification that calls an order by its ObjectId is no use to anybody.
     */
    private async customerFromOrder(
        orderId: string,
        customerId?: string
    ): Promise<{
        customer: ICustomer | null;
        orderNumber?: string;
        isCod?: boolean;
        amountDue?: number;
        currency?: string;
        /** Set on an online order paying its delivery fee to the rider in cash (W-F). */
        deliveryFeeCashOrder?: { payment_method: string; delivery_fee_payment: 'cash_to_rider'; delivery_payer: any } | null;
        /** The SHOP's name (the Store's, never the vendor's personal display name), or null. */
        vendorName?: string | null;
    }> {
        if (!orderId || !mongoose.Types.ObjectId.isValid(orderId)) {
            // No order to read — fall back to whatever the event named.
            return { customer: await this.loadCustomer(customerId) };
        }

        // Imported lazily: the orders module reaches back into notifications, and
        // a top-level import here closes a require cycle at boot.
        const { OrderModel } = await import('../../orders/order.model');
        const order = await OrderModel.findById(orderId)
            .select('customer_id vendor_id order_number payment_method payment_status total_amount currency delivery_fee_payment delivery_payer')
            .lean();

        if (!order) return { customer: await this.loadCustomer(customerId) };

        const isCod = order.payment_method === 'cash_on_delivery';

        return {
            customer: await this.loadCustomer(
                customerId ?? order.customer_id?.toString()
            ),
            orderNumber: order.order_number,
            isCod,
            // What is actually still owed at the door. A COD order can be
            // `partially_paid` (some shipments collected, others not), and quoting
            // the full total to someone who has already paid part of it invites an
            // argument with the agent on the doorstep.
            amountDue: isCod && order.payment_status !== 'paid' ? order.total_amount : 0,
            currency: order.currency,
            deliveryFeeCashOrder: !isCod && order.delivery_fee_payment === 'cash_to_rider'
                ? { payment_method: order.payment_method, delivery_fee_payment: 'cash_to_rider', delivery_payer: order.delivery_payer ?? null }
                : null,
            vendorName: await this.shopNameOf(order.vendor_id?.toString())
        };
    }

    /**
     * The shop's name, as the customer knows it — the STORE's name, never the vendor's personal
     * display name (business identity lives on the Store).
     *
     * ⚠ Why this exists: neither `order.created` nor `payment.received.full` carries a vendor
     * name, so both messages fell back to "the provider" on every order — measured on the
     * owner's handset 2026-09-22, "…ORD-2026-000004. the provider is preparing it now." Null
     * (never a throw) when there is no store, so the caller keeps its generic wording.
     */
    private async shopNameOf(vendorId?: string | null): Promise<string | null> {
        if (!vendorId || !mongoose.Types.ObjectId.isValid(vendorId)) return null;
        try {
            const name = (await this.storeRepo.findNameByVendorId(vendorId))?.trim();
            return name ? name : null;
        } catch {
            return null;
        }
    }

    /**
     * Format an instant in the CUSTOMER's timezone.
     *
     * `Customer.timezone` is required and defaults to `Africa/Douala`. Printing a
     * UTC instant to somebody who is being told when to turn up is the same class
     * of bug the availability rules had.
     */
    private formatMoment(value: string | Date, customer: ICustomer, lang: Language): string {
        const date = value instanceof Date ? value : new Date(value);
        if (isNaN(date.getTime())) return '';

        const timezone = customer.timezone || 'Africa/Douala';
        try {
            // Locale-neutral and unambiguous — no month names to translate, and no
            // US/EU day-month ambiguity.
            return formatInTimeZone(date, timezone, 'yyyy-MM-dd HH:mm');
        } catch {
            void lang;
            return date.toISOString().slice(0, 16).replace('T', ' ');
        }
    }

    /** Amounts are whole units of the smallest denomination (XAF has no cents). */
    private formatAmount(amount: number): string {
        return new Intl.NumberFormat('en-US').format(Math.round(amount));
    }

    /** Pick one pre-written localized line. */
    private line(lang: Language, variants: Record<Language, string>): string {
        return variants[lang] ?? variants[DEFAULT_LANGUAGE];
    }

    private genericService(lang: Language): string {
        return this.line(lang, {
            en: 'your service',
            fr: 'votre service',
            pt: 'o seu serviço',
            es: 'tu servicio',
            ar: 'خدمتك'
        });
    }

    private genericVendor(lang: Language): string {
        return this.line(lang, {
            en: 'the provider',
            fr: 'le prestataire',
            pt: 'o prestador',
            es: 'el proveedor',
            ar: 'مقدم الخدمة'
        });
    }

    private actorLabel(role: string | undefined, lang: Language): string {
        if (role === 'customer') {
            return this.line(lang, {
                en: 'you', fr: 'vous', pt: 'si', es: 'ti', ar: 'أنت'
            });
        }
        if (role === 'system') {
            return this.line(lang, {
                en: 'the system (payment was not completed in time)',
                fr: 'le système (le paiement n\'a pas été finalisé à temps)',
                pt: 'o sistema (o pagamento não foi concluído a tempo)',
                es: 'el sistema (el pago no se completó a tiempo)',
                ar: 'النظام (لم يكتمل الدفع في الوقت المحدد)'
            });
        }
        // An administrator settling a case (ADMIN-BOOKINGS-PLAN § 4). Saying "the provider" here
        // would blame the vendor for a decision the platform made.
        if (role === 'admin') {
            return this.line(lang, {
                en: 'Wi-Mall support',
                fr: 'le support Wi-Mall',
                pt: 'o apoio Wi-Mall',
                es: 'el soporte de Wi-Mall',
                ar: 'دعم Wi-Mall'
            });
        }
        return this.line(lang, {
            en: 'the provider',
            fr: 'le prestataire',
            pt: 'o prestador',
            es: 'el proveedor',
            ar: 'مقدم الخدمة'
        });
    }

    /** What happens to the money, in one sentence, given a payment status. */
    private refundLine(lang: Language, paymentStatus: string | undefined): string {
        if (paymentStatus === 'refunded') {
            return this.line(lang, {
                en: 'Your payment has been refunded and usually appears within a few working days.',
                fr: 'Votre paiement a été remboursé et apparaît généralement sous quelques jours ouvrés.',
                pt: 'O seu pagamento foi reembolsado e costuma aparecer em poucos dias úteis.',
                es: 'Tu pago ha sido reembolsado y suele aparecer en unos días hábiles.',
                ar: 'تم رد دفعتك وعادة ما تظهر خلال أيام عمل قليلة.'
            });
        }
        // Since 2026-10-05 (REFUND-FLOW-PLAN § 4) `refund_pending` means "a refund request is
        // open": usually already sending to the number that paid, sometimes waiting for an
        // administrator. It no longer means a person is paying it by hand, so the copy says neither.
        if (paymentStatus === 'refund_pending') {
            return this.line(lang, {
                en: 'A refund of your payment has been requested — we will tell you when the money is sent.',
                fr: 'Le remboursement de votre paiement a été demandé — nous vous préviendrons dès que l\'argent sera envoyé.',
                pt: 'Foi pedido o reembolso do seu pagamento — avisamos quando o dinheiro for enviado.',
                es: 'Se ha solicitado el reembolso de tu pago — te avisaremos cuando se envíe el dinero.',
                ar: 'تم طلب استرداد دفعتك — سنخبرك عند إرسال المبلغ.'
            });
        }
        if (paymentStatus === 'paid') {
            return this.line(lang, {
                en: 'Your payment is being refunded.',
                fr: 'Votre paiement est en cours de remboursement.',
                pt: 'O seu pagamento está a ser reembolsado.',
                es: 'Tu pago se está reembolsando.',
                ar: 'يتم رد دفعتك.'
            });
        }
        return this.line(lang, {
            en: 'Nothing was charged.',
            fr: 'Aucun montant n\'a été débité.',
            pt: 'Não foi cobrado nada.',
            es: 'No se cobró nada.',
            ar: 'لم يتم خصم أي مبلغ.'
        });
    }

    // ─── Dispatch + delivery ─────────────────────────────────────────────────

    private async dispatch(params: DispatchParams): Promise<void> {
        const customer = await this.loadCustomer(params.customerId);
        if (!customer) return;

        const lang = resolveLanguage(customer);
        const prefs = await this.preferenceRepo.getByCustomer(params.customerId);

        // A muted group suppresses the whole notification, in-app record included.
        // Money and cancellations carry no key and therefore cannot be muted.
        const prefKey = SITUATION_PREFERENCE[params.situation];
        if (prefKey && !params.deliverDespiteMute && prefs.preferences[prefKey] === false) return;

        const deliveredVia = await this.determineDeliveryChannels(
            customer,
            prefs,
            params.originChat,
            params.alreadyToldInChat,
        );
        const context = formatMomentsInContext(params.context, customer.timezone || 'Africa/Douala');
        const inApp = renderCustomerInApp(params.situation, lang, context);
        const action = this.resolveAction(params.situation, lang, context);

        const notification = await this.notificationRepo.createIfNotExists({
            customerId: params.customerId,
            type: params.situation,
            title: inApp.title,
            message: inApp.message,
            aggregateType: params.aggregateType,
            aggregateId: params.aggregateId,
            action: action ?? undefined,
            deliveredVia,
            idempotencyKey: params.idempotencyKey
        });

        await this.deliverPush(notification, params.situation, inApp, action, customer);
        await this.deliverToSecondaryChannels(
            notification,
            deliveredVia,
            params.situation,
            lang,
            customer,
            context
        );
    }

    private async deliverPush(
        notification: ICustomerNotification,
        situation: CustomerNotificationType,
        inApp: { title: string; message: string },
        action: CustomerNotificationAction | null,
        customer: ICustomer
    ): Promise<void> {
        try {
            const targeted = await this.fcmPushService.sendToUser(customer.user_id.toString(), {
                title: inApp.title,
                body: inApp.message,
                channelId: ANDROID_CHANNELS.DEFAULT,
                data: {
                    type: situation,
                    aggregateType: notification.aggregateType,
                    aggregateId: notification.aggregateId.toString(),
                    path: action?.path,
                    url: action?.url
                }
            // O-2: the customer app's devices (and legacy devices that never named their app).
            }, { app: 'customer' });

            if (targeted > 0) {
                await this.notificationRepo.addDeliveredChannel(
                    notification._id as mongoose.Types.ObjectId,
                    'push'
                );
            }
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            console.error('[CustomerNotificationHandler] push delivery failed:', message);
            try {
                await this.notificationRepo.recordDeliveryError(
                    notification._id as mongoose.Types.ObjectId,
                    'push',
                    message
                );
            } catch (recordErr) {
                console.error('[CustomerNotificationHandler] Failed to record push error:', recordErr);
            }
        }
    }

    /**
     * At most ONE secondary channel, and only if it is verified.
     * Priority order: telegram > email > whatsapp — same as the sibling stacks.
     *
     * ⭐ **Except for the answer to something done in a chat.** When `originChat` names the chat a
     * checkout was placed from and the account is still connected there, THAT chat is the
     * secondary channel, whatever the order above would pick. Measured 2026-09-22: an order
     * placed and approved on WhatsApp had its "payment received" sent to Telegram, minutes after
     * the WhatsApp chat promised "the result arrives in this chat".
     *
     * ⚠ **It REPLACES the preference choice, it is not added to it** — one result, told once, in
     * the conversation that asked. And it is not gated on that channel's own `…Enabled` flag:
     * those flags choose where UNPROMPTED news goes, and this is the reply to the customer's own
     * action, the same standing as the bot answering them there. A muted situation group still
     * silences everything (`dispatch` returns before this), and money carries no group.
     * With no connection left for that chat (unlinked since), the preference order applies.
     */
    /**
     * The ONE secondary channel this customer's notifications go to — for a message that is
     * not a notification but must follow the same rule (the COD delivery code). Same
     * preferences, same priority, same connection checks, read through the same function, so
     * "the channel set up for notifications" cannot mean two things. No `originChat`: nothing
     * here answers a chat. `null` when there is none (the code stays in the app).
     */
    async notificationChannelFor(customer: ICustomer): Promise<Exclude<CustomerDeliveryChannel, 'in-app'> | null> {
        const prefs = await this.preferenceRepo.getByCustomer(customer._id.toString());
        const channels = await this.determineDeliveryChannels(customer, prefs);
        const secondary = channels.find(channel => channel !== 'in-app');
        return (secondary as Exclude<CustomerDeliveryChannel, 'in-app'> | undefined) ?? null;
    }

    private async determineDeliveryChannels(
        customer: ICustomer,
        prefs: ICustomerNotificationPreference,
        originChat?: OriginChatChannel,
        alreadyToldInChat?: OriginChatChannel
    ): Promise<CustomerDeliveryChannel[]> {
        const channels: CustomerDeliveryChannel[] = ['in-app'];

        // Both channels resolved in ONE query, then reused by the branches
        // below. Telegram is no longer gated on a second `isActive` flag:
        // muting is `telegramEnabled` alone, exactly as WhatsApp already
        // worked. See connections/services/connection.service.ts.
        const connections = await connectionService.getConnectionMap(customer.user_id);

        // The conversation already said it — see `DispatchParams.alreadyToldInChat`. Inbox only.
        if (alreadyToldInChat && connections[alreadyToldInChat]) {
            return channels;
        }

        if (originChat && connections[originChat]) {
            channels.push(originChat);
            return channels;
        }

        if (prefs.telegramEnabled && connections.telegram) {
            channels.push('telegram');
            return channels;
        }

        if (prefs.emailEnabled && customer.email_verified && customer.email) {
            channels.push('email');
            return channels;
        }

        if (prefs.whatsappEnabled && connections.whatsapp) {
            channels.push('whatsapp');
            return channels;
        }

        return channels;
    }

    private async deliverToSecondaryChannels(
        notification: ICustomerNotification,
        channels: CustomerDeliveryChannel[],
        situation: CustomerNotificationType,
        lang: Language,
        customer: ICustomer,
        context: RenderContext
    ): Promise<void> {
        const button = this.resolveButton(situation, lang, context);

        /**
         * Phase 10, stage 1: the chat channels get quick replies; email and the in-app
         * inbox deliberately do not.
         *
         * ⚠ **Email is excluded structurally, not by omission.** A tap token has nowhere
         * to go in an inbox — there is no tap-back — so email keeps the link it always
         * had. Same reasoning excludes in-app/push: a token addressed to the bot's
         * dispatcher is meaningless to the mobile app, and a control that reaches no
         * handler is worse than none.
         */
        const quickReplies = renderCustomerQuickReplies(situation, lang, context);

        if (channels.includes('telegram')) {
            const content = renderCustomerChannelText(situation, 'telegram', lang, context);
            const delivered = await this.attemptDelivery(notification, 'telegram', () =>
                this.sendTelegram(customer, content, button, quickReplies)
            );
            if (delivered) this.noteSentToChat(customer, 'telegram', content, button, quickReplies, situation);
        }

        if (channels.includes('email')) {
            const content = renderCustomerChannelText(situation, 'email', lang, context);
            await this.attemptDelivery(notification, 'email', () =>
                this.sendEmail(customer, content, button, context)
            );
        }

        if (channels.includes('whatsapp')) {
            const delivered = await this.attemptDelivery(notification, 'whatsapp', () =>
                this.sendWhatsApp(customer, situation, lang, context, notification.idempotencyKey)
            );
            if (delivered) {
                /**
                 * ⚠ **The IN-WINDOW wording, even when a template was what actually went out.**
                 * Outside Meta's 24-hour window `sendWhatsApp` sends an approved template, whose
                 * body this service holds only as an ordered list of parameters — there is no
                 * renderable sentence on this side to record. The two say the same thing about
                 * the same situation in the customer's language, and the record's job is to let
                 * a model recognise WHICH message the customer is replying to, not to be a
                 * byte-exact transcript of it.
                 */
                const content = renderCustomerChannelText(situation, 'whatsapp', lang, context);
                this.noteSentToChat(customer, 'whatsapp', content, button, quickReplies, situation);
            }
        }
    }

    /**
     * ⭐ **Tell the bot surface that the PLATFORM just messaged this chat.**
     *
     * ── WHY A NOTIFICATION HANDLER KNOWS ABOUT THE BOT SURFACE AT ALL ───────
     * This is the third of the three reasons the conversational model is blind to its own
     * conversation, and the only one that cannot be closed from inside `bot-surface`: a
     * notification is dispatched from a background consumer that has never heard of a chat turn,
     * so "payment received" or "your order is on its way" reaches the customer and the model has
     * no idea it happened. The customer's next message is frequently a reply to it.
     * `domain/bot-recently-sent.ts` carries the other two and the reasoning.
     *
     * ⚠ **Only what was ACTUALLY delivered, and only to a chat.** Email and the in-app inbox are
     * excluded structurally: the record answers "what has this customer been shown in THIS
     * conversation", and an email is a different place. A send that failed, was skipped for an
     * unconfigured provider, or found no connection records nothing — see `attemptDelivery`'s
     * boolean and `sendWhatsApp`'s early returns.
     *
     * ⚠ **Fire-and-forget and self-catching.** The notification is already delivered by the time
     * this runs; a Redis blip must cost the model some context, never a customer their message.
     */
    private noteSentToChat(
        customer: ICustomer,
        channel: 'whatsapp' | 'telegram',
        content: ChannelText,
        button: { label: string; url: string } | null,
        quickReplies: Array<{ token: string; label: string }>,
        situation: CustomerNotificationType
    ): void {
        const labels = [
            ...(button ? [button.label] : []),
            ...quickReplies.map(reply => reply.label)
        ];

        botRecentlySentStore
            .noteSent(
                { userId: customer.user_id.toString(), channel },
                // Subject and body, exactly as both channels compose them — the record is one
                // line, so the two are joined rather than kept apart. A question about money only a
                // button can answer tells the model that instead of its body (owner, 2026-11-03).
                BUTTON_ONLY_SITUATIONS.has(situation)
                    ? buttonOnlySentText(content.subject)
                    : `${content.subject}: ${content.body}`,
                labels
            )
            .catch((error: unknown) => {
                console.warn(
                    '[CustomerNotificationHandler] could not record what was sent to this conversation',
                    error
                );
            });
    }

    private resolveButton(
        situation: CustomerNotificationType,
        lang: Language,
        context: RenderContext
    ): { label: string; url: string } | null {
        const baseUrl = process.env.STOREFRONT_URL;
        if (!baseUrl) return null;

        const button = renderCustomerButton(situation, lang, context, baseUrl);
        return button ? { label: button.label, url: button.url } : null;
    }

    private resolveAction(
        situation: CustomerNotificationType,
        lang: Language,
        context: RenderContext
    ): CustomerNotificationAction | null {
        const baseUrl = process.env.STOREFRONT_URL;
        const button = renderCustomerButton(situation, lang, context, baseUrl);
        if (!button) return null;

        return {
            label: button.label,
            path: button.urlSuffix,
            url: baseUrl ? button.url : undefined
        };
    }

    /**
     * ⚠ **It returns whether the message actually went out**, which it did not used to.
     *
     * Two things can mean "not sent" and only one of them throws: a delivery that failed (caught
     * here, written to the row as a delivery error) and a sender that declined to send at all —
     * an unconfigured WhatsApp provider, a customer with no connection left on that channel.
     * `send` therefore returns `false` for the second case, and a `void` return keeps meaning
     * "sent" so the telegram and email senders need no change. The caller uses this to decide
     * whether to record the message in `customer.recentlySent`; nothing else reads it, and a
     * false negative there costs a line of prompt context rather than a delivery.
     */
    private async attemptDelivery(
        notification: ICustomerNotification,
        channel: CustomerDeliveryChannel,
        send: () => Promise<boolean | void>
    ): Promise<boolean> {
        try {
            return (await send()) !== false;
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`[CustomerNotificationHandler] ${channel} delivery failed:`, message);
            try {
                await this.notificationRepo.recordDeliveryError(
                    notification._id as mongoose.Types.ObjectId,
                    channel,
                    message
                );
            } catch (recordErr) {
                console.error('[CustomerNotificationHandler] Failed to record delivery error:', recordErr);
            }
            return false;
        }
    }

    private async sendEmail(
        customer: ICustomer,
        content: ChannelText,
        button: { label: string; url: string } | null,
        context: RenderContext
    ): Promise<void> {
        if (!customer.email_verified || !customer.email) return;

        await this.mailService.send({
            to: customer.email,
            subject: content.subject,
            template: 'customer-notification',
            type: 'SYSTEM',
            variables: {
                customerName: customer.name,
                title: content.subject,
                message: content.body,
                actionLabel: button?.label ?? null,
                actionUrl: button?.url ?? null,
                ...context
            }
        });
    }

    private async sendTelegram(
        customer: ICustomer,
        content: ChannelText,
        button: { label: string; url: string } | null,
        quickReplies: Array<{ token: string; label: string }> = []
    ): Promise<void> {
        // Escaped HTML, never the legacy Markdown this used to ride on — see
        // toTelegramNotificationBody for the failure it closes.
        const message = toTelegramNotificationBody(content.subject, content.body);

        /**
         * ⚠ **Telegram keeps BOTH** — an inline keyboard row mixes a URL button and
         * callback buttons freely, so nothing is displaced here and the body gains no
         * compensating link line. That is the one structural difference from WhatsApp,
         * whose interactive message is either/or.
         */
        const result = await this.telegramService.send({
            userId: customer.user_id.toString(),
            message,
            button: button ?? undefined,
            quickReplies: quickReplies.length > 0 ? quickReplies : undefined,
            parseMode: 'HTML'
        });

        if (!result.success) {
            throw createAppError(
                ERROR_CODES.CUSTOMER_NOTIFICATION_DELIVERY_FAILED,
                502,
                result.error || 'Telegram delivery failed'
            );
        }
    }

    /**
     * WhatsApp, respecting the 24-hour service window: free-form text inside it,
     * an approved template outside. Same logic as the sibling handlers.
     *
     * ⚠ **`false` means "nothing was sent", and is NOT a failure** — an unconfigured provider or
     * an account with no WhatsApp connection left. It was a bare `return` before, indistinguishable
     * from success to a caller; it has to be distinguishable now that `attemptDelivery`'s verdict
     * decides whether the message is recorded as having reached the customer.
     */
    private async sendWhatsApp(
        customer: ICustomer,
        situation: CustomerNotificationType,
        lang: Language,
        context: RenderContext,
        idempotencyKey: string
    ): Promise<boolean> {
        if (!this.isWhatsAppProviderConfigured()) {
            console.log('[CustomerNotificationHandler] WhatsApp not configured; skipping delivery');
            return false;
        }

        // The address comes from the connections store now, not from a `wa`
        // sub-document on the role entity. One person, one WhatsApp number,
        // whichever role this notification is for.
        const connection = await connectionService.getConnection(customer.user_id, 'whatsapp');
        if (!connection) return false;

        const waPhoneId = connection.external_id;
        const to = waPhoneId.startsWith('+') ? waPhoneId : `+${waPhoneId}`;

        const withinWindow = await this.whatsappWindow.canSendFreeMessage(waPhoneId);

        let result;
        if (withinWindow) {
            const content = renderCustomerChannelText(situation, 'whatsapp', lang, context);
            const button = process.env.STOREFRONT_URL
                ? renderCustomerButton(situation, lang, context, process.env.STOREFRONT_URL)
                : null;
            const quickReplies = renderCustomerQuickReplies(situation, lang, context);

            /**
             * ⭐ **Phase 10, stage 1 — the one place the two affordances COMPETE.**
             *
             * A WhatsApp interactive message is `cta_url` **or** `button` and never both:
             * `InteractiveMessage.subtype` is a discriminator, which is Meta's model, not
             * ours. So a situation with quick replies cannot also keep its URL button, and
             * the link would simply vanish from the message.
             *
             * ⚠ **So the link moves into the BODY, as one appended line** — WhatsApp
             * auto-links a bare URL in body text, and `viewLineFor` composes it from the
             * SAME label and URL the CTA button would have carried, so the two cannot
             * drift. The customer keeps both the action and the way to look at it.
             *
             * ⚠ **Only where a quick reply actually displaced the button.** A situation
             * with no quick reply takes the `ctaUrl` branch below completely unchanged —
             * same payload, same bytes — and must never gain this line.
             */
            if (quickReplies.length > 0) {
                const viewLine = viewLineFor(button);
                result = await getWhatsAppMessagingService().send(
                    WaServiceMessage.buttons({
                        to,
                        header: content.subject,
                        body: viewLine ? `${content.body}\n\n${viewLine}` : content.body,
                        buttons: quickReplies.map(q => ({ id: q.token, title: q.label }))
                    })
                );
            } else if (button) {
                result = await getWhatsAppMessagingService().send(
                    WaServiceMessage.ctaUrl({
                        to,
                        header: content.subject,
                        body: content.body,
                        displayText: button.label,
                        url: button.url
                    })
                );
            } else {
                result = await getWhatsAppMessagingService().send(
                    WaServiceMessage.text({ to, body: toWhatsAppNotificationBody(content.subject, content.body) })
                );
            }
        } else {
            /**
             * ⛔ **An in-window-only situation sends NOTHING here** (`IN_WINDOW_ONLY_SITUATIONS`;
             * the basket reminder). It has no template by decision, and a free message outside
             * the window is refused by Meta. Not a delivery error: the in-app row and any other
             * channel still carried it.
             */
            const templateName = customerWhatsAppTemplateName(situation);
            if (!templateName) return false;

            const components: TemplateComponent[] = [
                {
                    type: 'body',
                    parameters: renderCustomerWhatsAppTemplateParams(situation, lang, context).map(
                        text => ({ type: 'text' as const, text })
                    )
                }
            ];

            const button = renderCustomerButton(situation, lang, context, process.env.STOREFRONT_URL);
            if (button) {
                components.push({
                    type: 'button',
                    sub_type: 'url',
                    index: 0,
                    /**
                     * ⚠ **`whatsappSuffix`, never `urlSuffix`.** Meta's approved button URL is
                     * `{STOREFRONT_URL}/{{1}}`, so what goes here is the whole path AFTER the
                     * host — including the locale prefix, which no other consumer of this
                     * component adds. `urlSuffix` is deliberately locale-free (it is stored as
                     * the inbox row's `action.path`, which the bot surface prefixes itself), so
                     * sending it here opens the English page for every customer.
                     */
                    parameters: [{ type: 'text', text: button.whatsappSuffix }]
                });
            }

            /**
             * Stage 2: the template's quick replies, each with an EXPLICIT payload. Indices
             * follow the URL button, because the generator submits them after it
             * (`customerTemplateQuickReplyLabels` — the same groups this reads).
             *
             * ⛔ **One payload per template button, never fewer.** A template button cannot be
             * hidden at send time; one sent without a payload is still shown, and its tap
             * arrives as the label text. So an unresolvable button carries its
             * `templateFallback` instead of being left out — `renderCustomerTemplateQuickReplies`.
             */
            const quickReplyOffset = CUSTOMER_NOTIFICATION_CATALOG[situation].button ? 1 : 0;
            renderCustomerTemplateQuickReplies(situation, context).forEach((payload, i) => {
                components.push({
                    type: 'button',
                    sub_type: 'quick_reply',
                    index: quickReplyOffset + i,
                    parameters: [{ type: 'payload', payload }]
                });
            });

            result = await getWhatsAppMessagingService().send({
                to,
                type: 'template',
                message: {
                    type: 'template',
                    name: templateName,
                    /**
                     * ⛔ **`templateLanguage`, never `META_LANGUAGE_CODE[lang]`.** Our templates
                     * are approved in English and French only, so naming the customer's own
                     * language here asks Meta for a template that does not exist for `pt`, `es`
                     * or `ar` — the send is refused, the refusal is caught below and written to
                     * the row as a delivery error, and **the customer is told nothing**. Outside
                     * the 24-hour window a template is the only way to reach them, so that is
                     * total silence on exactly the messages that matter most.
                     *
                     * The fallback to English is explicit and named — see `templateLanguage`.
                     */
                    language: templateLanguage(lang),
                    components
                },
                meta: {
                    idempotencyKey: `notif:${idempotencyKey}:whatsapp`
                }
            });
        }

        if (!result?.success) {
            throw createAppError(
                ERROR_CODES.CUSTOMER_NOTIFICATION_DELIVERY_FAILED,
                502,
                result?.error?.message || 'WhatsApp delivery failed'
            );
        }

        return true;
    }
}

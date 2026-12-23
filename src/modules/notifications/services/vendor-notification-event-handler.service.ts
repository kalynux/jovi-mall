import mongoose from 'mongoose';
import { formatInTimeZone } from 'date-fns-tz';
import { VendorNotificationRepository } from '../repositories/vendor-notification.repository';
import { VendorNotificationPreferenceRepository } from '../repositories/vendor-notification-preference.repository';
import { FcmPushService } from './fcm-push.service';
import { VendorRepository } from '../../vendors/vendor.repository';
import { StoreRepository } from '../../store/repositories/store.repository';
import { IVendor } from '../../vendors/vendor.model';
import { connectionService } from '../../channel-connections';
import { MailService } from '../../mail/mail.service';
import { TelegramNotificationService } from '../../telegram/services/telegram-notification.service';
import { getWhatsAppMessagingService } from '../../whatsapp/services/whatsapp-messaging.service';
import { WaServiceMessage } from '../../whatsapp/builders/service-message.builder';
import { WhatsappService } from '../../whatsapp/whatsapp.service';
import { TemplateComponent } from '../../whatsapp/types/whatsapp-message.types';
import {
    DeliveryChannel,
    IVendorNotification,
    NotificationType,
    AggregateType,
    NotificationAction
} from '../models/vendor-notification.model';
import { IVendorNotificationPreference } from '../models/vendor-notification-preference.model';
import {
    renderInApp,
    renderChannelText,
    renderWhatsAppTemplateParams,
    renderButton,
    whatsAppTemplateName,
    ChannelText
} from '../catalog/notification-catalog';
import { Language, DEFAULT_LANGUAGE, resolveLanguage, templateLanguage } from '../catalog/notification-i18n';
import { RenderContext, toTelegramNotificationBody, toWhatsAppNotificationBody } from '../catalog/message-renderer';
import { DomainEvent } from '../../../core/events/event-bus';
import type { TeamInvitationAnsweredPayload } from '../../team/services/team-write-helpers';
import { renderTemplate } from '../catalog/message-renderer';
import { VENDOR_COD_HOLD_REASON } from '../catalog/notification-catalog';
import { MagazinRepository } from '../../magazin/repositories/magazin.repository';
import { listingRepository } from '../../listings/repositories/listing.repository';
import { OrderModel } from '../../orders/order.model';
import {
    closureReasonParam,
    closureDeadlineParam,
    closingPartyName,
    occurredAtIso,
    RoleClosureRequestedPayload,
    RoleClosureRelationshipsEndedPayload
} from './role-closure-context';

/**
 * `delivery_fee_proposal.edited` payload readers (2026-10-02). The producer was built in a
 * concurrent change; the documented contract is "the usual payload plus the editor's role and
 * the fee before/after". Both readers accept the spellings that contract admits, so a
 * different choice of name degrades to a missing figure rather than a missing notification.
 */
function editedByRoleOf(p: any): string | null {
    return p?.editedByRole ?? p?.editedBy?.role ?? p?.lastEditedBy?.role ?? null;
}
function previousProposedFeeOf(p: any): number | null {
    const v = p?.previousProposedFee ?? p?.proposedFeeBefore ?? p?.previousFee ?? p?.fromFee ?? p?.editedFrom ?? null;
    return typeof v === 'number' ? v : null;
}

import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { vendorKindOf } from '../../vendors/domain/vendor-kind';
import { EventLocationSpec, memberContacts, teamAudienceFor } from '../team/team-notification-fanout.service';
import { AudienceRecipient, memberCopyKey, memberSecondaryChannel, recipientLanguage } from '../team/team-notification-audience';
import { loadOrderParts, locationPartsDto } from '../../team/services/team-scope-context.service';
import { ownerTeamContext } from '../../team/domain/team-context.types';

/**
 * Parameters for dispatching a single notification situation.
 */
/** The six provider situations `handleListingEvent` renders (SERVICE-LISTINGS-PLAN § C-5; reviews 2026-11-08). */
export const LISTING_SITUATIONS: ReadonlySet<NotificationType> = new Set<NotificationType>([
    'listing.approved',
    'listing.rejected',
    'listing.suspended',
    'listing.resumed',
    'listing.video_unavailable',
    'listing.review_published',
]);

const LISTING_FALLBACK_TITLE: Record<Language, string> = {
    en: 'your listing', fr: 'votre annonce', pt: 'o seu anúncio', es: 'tu anuncio', ar: 'إعلانك',
};

/** Why a listing is paused, in the provider's language — one sentence, never empty. */
const LISTING_SUSPENSION_SENTENCE: Record<string, Record<Language, string>> = {
    insufficient_credits: {
        en: 'Your credits are below the cost of one contact reveal. Top up and it comes back on its own.',
        fr: 'Vos crédits sont inférieurs au coût d\'un contact révélé. Rechargez et elle revient d\'elle-même.',
        pt: 'Os seus créditos estão abaixo do custo de um contacto revelado. Carregue e ele volta sozinho.',
        es: 'Tus créditos están por debajo del costo de un contacto revelado. Recarga y vuelve por sí solo.',
        ar: 'رصيدك أقل من تكلفة كشف جهة اتصال واحدة. اشحن رصيدك وسيعود الإعلان تلقائيًا.',
    },
    platform_oversight: {
        en: 'A Wi-Mall administrator took it offline. Open the listing to see why, or contact support.',
        fr: 'Un administrateur Wi-Mall l\'a mise hors ligne. Ouvrez l\'annonce pour savoir pourquoi, ou contactez le support.',
        pt: 'Um administrador da Wi-Mall colocou-o offline. Abra o anúncio para ver porquê, ou contacte o suporte.',
        es: 'Un administrador de Wi-Mall lo desconectó. Abre el anuncio para ver por qué, o contacta con soporte.',
        ar: 'أوقف أحد مسؤولي Wi-Mall هذا الإعلان. افتح الإعلان لمعرفة السبب، أو تواصل مع الدعم.',
    },
    plan_quota_exceeded: {
        en: 'Your plan allows fewer live listings. Upgrade your plan to bring it back.',
        fr: 'Votre forfait autorise moins d\'annonces en ligne. Passez à un forfait supérieur pour la rétablir.',
        pt: 'O seu plano permite menos anúncios ativos. Mude para um plano superior para o recuperar.',
        es: 'Tu plan permite menos anuncios activos. Mejora tu plan para recuperarlo.',
        ar: 'تسمح خطتك بعدد أقل من الإعلانات النشطة. قم بترقية خطتك لإعادته.',
    },
};

function listingSuspensionSentence(reason: string | undefined, lang: Language): string {
    const byReason = LISTING_SUSPENSION_SENTENCE[reason ?? ''] ?? LISTING_SUSPENSION_SENTENCE.platform_oversight;
    return byReason[lang] ?? byReason.en;
}

const LISTING_REJECTION_LEAD: Record<Language, string> = {
    en: 'The reviewer said:', fr: 'Le modérateur a indiqué :', pt: 'O revisor indicou:', es: 'El revisor indicó:', ar: 'قال المراجع:',
};

const LISTING_REJECTION_NONE: Record<Language, string> = {
    en: 'Open the listing to see the reviewer\'s notes.',
    fr: 'Ouvrez l\'annonce pour voir les remarques du modérateur.',
    pt: 'Abra o anúncio para ver as notas do revisor.',
    es: 'Abre el anuncio para ver las notas del revisor.',
    ar: 'افتح الإعلان للاطلاع على ملاحظات المراجع.',
};

/** The reviewer's reasons as one sentence (a template takes one parameter for all of them). */
function listingRejectionSentence(reasons: string[], lang: Language): string {
    const kept = reasons.map((r) => String(r).trim()).filter(Boolean);
    if (kept.length === 0) return LISTING_REJECTION_NONE[lang] ?? LISTING_REJECTION_NONE.en;
    const joined = kept.map((r) => (/[.!?]$/.test(r) ? r : `${r}.`)).join(' ');
    return `${LISTING_REJECTION_LEAD[lang] ?? LISTING_REJECTION_LEAD.en} ${joined}`;
}

interface DispatchParams {
    situation: NotificationType;
    prefs: IVendorNotificationPreference;
    vendorId: string | mongoose.Types.ObjectId;
    aggregateType: AggregateType;
    aggregateId: string | mongoose.Types.ObjectId;
    idempotencyKey: string;
    /** Placeholder values for catalog rendering. */
    context: RenderContext;
    /**
     * TEAM-ACCOUNTS-PLAN WP-9 (§ 3.4): the team topic this situation belongs to — which staff
     * members ALSO receive it — or `null` for an owner-only situation (account / security
     * messages, and every situation that belongs to no topic). REQUIRED at every call site, so
     * a new situation cannot forget to decide; `test:team-notify` scans for it.
     */
    topic: VendorTeamTopic | null;
    /** Where the event happened, for `order_parts` / `depot` topics (see the fan-out service). */
    locations?: EventLocationSpec;
    /**
     * The OWNER muted this situation in their preferences. Their own copy is skipped exactly as
     * before; members whose roles cover the topic still receive theirs (D-3: staff always get
     * the topics their roles cover — the owner's mute is the owner's).
     */
    ownerMuted?: boolean;
    /** People never copied besides the owner — the member who caused the event, for one. */
    excludeUserIds?: Array<string | null | undefined>;
}

/** The vendor topics (`team/domain/team-notification-topics.ts`). */
type VendorTeamTopic =
    | 'orderCreated' | 'orderCancelled' | 'paymentReceivedPartial' | 'paymentReceivedFull'
    | 'shipmentRejected' | 'orderPartCannotFulfil'
    | 'bookingCreated' | 'bookingCancelled' | 'bookingRescheduled' | 'listingUpdates'
    | 'connectionUpdated' | 'deliveryFeeProposals' | 'codLimitUpdates'
    | 'agencyStorageUpdates' | 'storageAlert' | 'payoutUpdates' | 'planUpdates';

/** Who one copy is delivered to — the owner, or one staff member (WP-9). */
interface VendorRecipient {
    userId: string;
    /** A verified address to email, or null (no email delivery). */
    email: string | null;
}

/**
 * VendorNotificationEventHandler
 *
 * Event-driven notification creation with multi-channel, multi-language delivery.
 *
 * CRITICAL Rules:
 * - Idempotency enforced via unique idempotencyKey
 * - in-app delivery is MANDATORY
 * - At most ONE secondary channel per notification
 * - Secondary-channel priority: telegram > email > whatsapp
 * - Secondary channel failures MUST NOT break flow (recorded on the notification)
 * - All copy comes from the localized catalog (no inline strings)
 * - Rendered in the recipient's preferred language
 * - No DB enrichment - use event payload only
 */
export class VendorNotificationEventHandler {
    private notificationRepo: VendorNotificationRepository;
    private preferenceRepo: VendorNotificationPreferenceRepository;
    private vendorRepo: VendorRepository;
    private storeRepo: StoreRepository;
    private mailService: MailService;
    private telegramService: TelegramNotificationService;
    private whatsappWindow: WhatsappService;
    private fcmPushService: FcmPushService;
    private magazinRepo: MagazinRepository;

    constructor() {
        this.magazinRepo = new MagazinRepository();
        this.notificationRepo = new VendorNotificationRepository();
        this.preferenceRepo = new VendorNotificationPreferenceRepository();
        this.vendorRepo = new VendorRepository();
        this.storeRepo = new StoreRepository();
        this.mailService = new MailService();
        this.telegramService = new TelegramNotificationService();
        this.whatsappWindow = new WhatsappService();
        this.fcmPushService = new FcmPushService();
    }

    /** True when the WhatsApp Cloud API provider can be constructed and used. */
    private isWhatsAppProviderConfigured(): boolean {
        return !!(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
    }

    // ─── Event handlers ──────────────────────────────────────────────────────

    /** Handle order.created event */
    async handleOrderCreated(event: DomainEvent): Promise<void> {
        try {
            const { orderId, vendorId, orderNumber, totalAmount, currency, partialPayment } = event.payload;

            // A partial order: nothing is paid yet, and the vendor must not prepare it. They are
            // told by `order.prepayment.received` when there is money behind it.
            if (partialPayment === true) return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'order.created',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.orderCreated,
                topic: 'orderCreated',
                locations: { order: orderId },
                aggregateType: 'order',
                aggregateId: orderId,
                idempotencyKey: `order.created:${orderId}:${vendorId}`,
                context: {
                    orderNumber,
                    currency,
                    amountFormatted: Number(totalAmount).toLocaleString(),
                    orderId
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle order.created:', error);
            // Do not throw - event processing must continue
        }
    }

    /** The online part of a partial order was paid: the vendor's "new order", with the split in it. */
    async handleOrderPrepaymentReceived(event: DomainEvent): Promise<void> {
        try {
            const { orderId, vendorId, orderNumber, totalAmount, amountPaidOnline, balanceDue, currency } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'order.created.partial',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.orderCreated,
                topic: 'orderCreated',
                locations: { order: orderId },
                aggregateType: 'order',
                aggregateId: orderId,
                idempotencyKey: `order.created.partial:${orderId}:${vendorId}`,
                context: {
                    orderNumber,
                    currency,
                    amountFormatted: Number(totalAmount).toLocaleString(),
                    paidFormatted: Number(amountPaidOnline).toLocaleString(),
                    balanceFormatted: Number(balanceDue).toLocaleString(),
                    orderId
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle order.prepayment.received:', error);
        }
    }

    /** Handle order.cancelled event */
    async handleOrderCancelled(event: DomainEvent): Promise<void> {
        try {
            const { orderId, vendorId, orderNumber } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'order.cancelled',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.orderCancelled,
                topic: 'orderCancelled',
                locations: { order: orderId },
                aggregateType: 'order',
                aggregateId: orderId,
                idempotencyKey: `order.cancelled:${orderId}:${vendorId}`,
                context: { orderNumber, orderId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle order.cancelled:', error);
        }
    }

    /**
     * Handle booking.created event.
     *
     * WARNING: EVERY FIELD READ HERE MUST BE ONE THAT
     * `BookingService.emitBookingCreatedEvent` PUBLISHES. This handler used to read
     * `bookingNumber`, `serviceName` and `startTime`; the producer has never sent
     * any of those three names, so all three were `undefined` on every event.
     * `renderTemplate` turns nullish into an empty string and `new Date(undefined)`
     * stringifies to "Invalid Date", so the message every vendor actually received
     * was:
     *
     *     "New booking # for scheduled on Invalid Date."
     *
     * — in all five languages, over in-app, email and Telegram. The WhatsApp send
     * did not even get that far: Meta rejects an empty template parameter, so that
     * channel failed into `deliveryErrors` on every single booking.
     *
     * Nothing could have caught it at compile time — `event.payload` is `any`, so
     * both halves type-check perfectly while agreeing on nothing.
     * `scripts/test/test-booking-notification.ts` now asserts the producer and this
     * consumer name the same fields, by source scan, which is the only instrument
     * that sees it.
     */
    async handleBookingCreated(event: DomainEvent): Promise<void> {
        try {
            const {
                bookingId,
                vendorId,
                bookingNumber,
                productTitle,
                customerName,
                startAt,
                vendorTimezone,
                status
            } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            // Resolved here rather than in `dispatch` because four of the five
            // context values below are localized, and they have to be composed in
            // the same language `dispatch` will render the template in.
            const vendor = await this.vendorRepo.findById(String(vendorId));
            const lang = resolveLanguage(vendor);

            await this.dispatch({
                situation: 'booking.created',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.bookingCreated,
                topic: 'bookingCreated',
                aggregateType: 'booking',
                aggregateId: bookingId,
                idempotencyKey: `booking.created:${bookingId}:${vendorId}`,
                context: {
                    // Each of these is the subject of a clause, so each gets a
                    // localized fallback rather than a bare value. An empty one
                    // leaves a sentence with a hole in it — which is precisely the
                    // failure this handler exists to have fixed, and an empty
                    // WhatsApp parameter is a rejected send.
                    bookingNumber: bookingNumber || this.genericBookingRef(lang),
                    serviceName: productTitle || this.genericService(lang),
                    customerName: customerName || this.genericCustomer(lang),
                    startDate: this.formatBookingMoment(startAt, vendorTimezone),
                    // Whether the vendor has to DO something is the most useful
                    // sentence in this message, and it is not in the payload as
                    // text: a `manual`-mode booking lands `pending` and is waiting
                    // on them, a `calendar` one is already settled. Composed here,
                    // in their language, for the same reason the customer's copy
                    // composes its own `confirmationLine`.
                    actionLine: status === 'pending'
                        ? this.line(lang, {
                            en: 'It is waiting for you to confirm or decline it.',
                            fr: 'Elle attend que vous la confirmiez ou la refusiez.',
                            pt: 'Está à espera de que a confirme ou recuse.',
                            es: 'Está esperando a que la confirmes o la rechaces.',
                            ar: 'في انتظار تأكيدك لها أو رفضها.'
                        })
                        : this.line(lang, {
                            en: 'It is already confirmed — nothing to do.',
                            fr: 'Elle est déjà confirmée — rien à faire.',
                            pt: 'Já está confirmada — não é preciso fazer nada.',
                            es: 'Ya está confirmada — no hace falta hacer nada.',
                            ar: 'تم تأكيده بالفعل — لا حاجة لأي إجراء.'
                        }),
                    bookingId
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle booking.created:', error);
        }
    }

    /**
     * A booking's start time, in the VENDOR's timezone.
     *
     * `yyyy-MM-dd HH:mm` deliberately: locale-neutral, no month names to translate
     * across five languages, and no US/EU day-month ambiguity. Same format and the
     * same reasoning as the customer stack's `formatMoment`.
     *
     * The ZONE matters more than the format. This used to be
     * `new Date(startTime).toLocaleString()` — no zone and no locale, so it
     * rendered in whatever zone the Node process runs in (UTC in a container) and
     * whatever locale the host defaults to. A vendor in Douala reading a
     * UTC-rendered appointment time is an hour early, and nothing in the message
     * tells them so. Their availability rules are already authored in this zone
     * (`availability-rule.model.ts`), so it is the zone they think in.
     *
     * Falls back to the platform zone rather than the process zone: a wrong guess
     * that is the SAME wrong guess everywhere beats one that changes when the
     * deployment moves. Mirrors the customer stack's default.
     */
    private formatBookingMoment(value: unknown, timezone: unknown): string {
        const date = value instanceof Date ? value : new Date(String(value ?? ''));
        if (isNaN(date.getTime())) return '';

        const zone = typeof timezone === 'string' && timezone ? timezone : 'Africa/Douala';
        try {
            return formatInTimeZone(date, zone, 'yyyy-MM-dd HH:mm');
        } catch {
            // An unrecognised IANA name. A UTC-truncated ISO string is at least a
            // real instant, which "Invalid Date" never was.
            return date.toISOString().slice(0, 16).replace('T', ' ');
        }
    }

    /** Pick one pre-written localized line. Mirrors the customer handler's. */
    private line(lang: Language, variants: Record<Language, string>): string {
        return variants[lang] ?? variants[DEFAULT_LANGUAGE];
    }

    /**
     * Stands in for a missing booking number.
     *
     * Only legacy bookings have none — everything created since
     * `BookingNumberGenerator` landed carries one, and D-5 leaves the legacy rows
     * un-backfilled. Says so, rather than leaving a "#" pointing at nothing.
     */
    private genericBookingRef(lang: Language): string {
        return this.line(lang, {
            en: '(no number)',
            fr: '(sans numéro)',
            pt: '(sem número)',
            es: '(sin número)',
            ar: '(بدون رقم)'
        });
    }

    /** Stands in for a service title the event could not resolve. */
    private genericService(lang: Language): string {
        return this.line(lang, {
            en: 'a service',
            fr: 'un service',
            pt: 'um serviço',
            es: 'un servicio',
            ar: 'خدمة'
        });
    }

    /**
     * Stands in for a customer with no profile name — a booking placed by a user
     * who never completed a customer profile, which the storefront allows.
     */
    private genericCustomer(lang: Language): string {
        return this.line(lang, {
            en: 'a customer',
            fr: 'un client',
            pt: 'um cliente',
            es: 'un cliente',
            ar: 'عميل'
        });
    }

    /**
     * Handle booking.cancelled event.
     *
     * `bookingNumber` had the same defect as `booking.created` and the same cause:
     * the producer never sent it. This message is one sentence whose ONLY specific
     * detail is the number, so it rendered "Booking # has been cancelled." —
     * naming no booking at all, which for a vendor holding several is
     * indistinguishable from noise. The producer carries it now.
     */
    async handleBookingCancelled(event: DomainEvent): Promise<void> {
        try {
            const { bookingId, vendorId, bookingNumber } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            const vendor = await this.vendorRepo.findById(String(vendorId));
            const lang = resolveLanguage(vendor);

            await this.dispatch({
                situation: 'booking.cancelled',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.bookingCancelled,
                topic: 'bookingCancelled',
                aggregateType: 'booking',
                aggregateId: bookingId,
                idempotencyKey: `booking.cancelled:${bookingId}:${vendorId}`,
                context: { bookingNumber: bookingNumber || this.genericBookingRef(lang), bookingId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle booking.cancelled:', error);
        }
    }

    /**
     * `booking.rescheduled` — told to the shop ONLY when the CUSTOMER moved it (D-8). A move the
     * shop proposed and the customer accepted reaches it as `booking.reschedule_accepted` instead,
     * and `agreed` here would be the same news twice.
     */
    async handleBookingRescheduled(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (p.movedBy !== 'customer') return;
            await this.dispatchMove('booking.rescheduled', p, `booking.rescheduled:${p.bookingId}:${new Date(p.startAt).getTime()}`);
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle booking.rescheduled:', error);
        }
    }

    /** `booking.reschedule_proposed` — the shop hears only of the CUSTOMER's requests (D-8). */
    async handleBookingRescheduleProposed(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (p.proposedBy !== 'customer') return;
            await this.dispatchMove('booking.reschedule_requested', p, `booking.reschedule_requested:${p.bookingId}:${new Date(p.startAt).getTime()}`);
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle booking.reschedule_proposed:', error);
        }
    }

    /** `booking.reschedule_answered` — the shop hears the customer's answer to the SHOP's proposal (D-9). */
    async handleBookingRescheduleAnswered(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (p.proposedBy !== 'vendor') return;
            // A move that carried a price is told as the price: it is the one message that says both.
            if (p.price !== null && p.price !== undefined) {
                await this.dispatchPriceAnswer({ ...p, amount: p.price });
                return;
            }
            const situation = p.answer === 'accepted' ? 'booking.reschedule_accepted' : 'booking.reschedule_declined';
            await this.dispatchMove(situation, p, `${situation}:${p.bookingId}:${new Date(p.proposedStartAt).getTime()}`);
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle booking.reschedule_answered:', error);
        }
    }

    /**
     * A customer used their one reminder on this appointment.
     *
     * ⚠ **Throws, unlike every event handler above.** The caller has already spent the reminder and
     * releases it if the inbox row could not be written, so a failure has to reach it. A failed
     * secondary channel still does not throw: it is recorded on the notification, as everywhere.
     *
     * No preference is read as a gate — see the catalog entry.
     */
    async sendBookingReminderFromCustomer(p: {
        vendorId: string;
        bookingId: string;
        bookingNumber?: string | null;
        serviceName?: string | null;
        customerName?: string | null;
        startAt: Date;
    }): Promise<void> {
        await this.dispatchBookingReminder(
            p,
            (lang) => p.customerName || this.genericCustomer(lang),
            `booking.reminder:${p.bookingId}:${p.vendorId}`,
        );
    }

    /**
     * An administrator reminded the vendor. Same message and template as the customer's, opening
     * with the platform's name in the sender's place. A fresh key per request, because an
     * administrator may send it again; it neither spends nor is limited by the customer's one.
     * Throws for the same reason `sendBookingReminderFromCustomer` does.
     */
    async sendBookingReminderFromAdmin(p: {
        vendorId: string;
        bookingId: string;
        bookingNumber?: string | null;
        serviceName?: string | null;
        startAt: Date;
        requestId: string;
    }): Promise<void> {
        await this.dispatchBookingReminder(
            p,
            (lang) => ({
                en: 'Wi-Mall support',
                fr: 'Le support Wi-Mall',
                pt: 'O apoio Wi-Mall',
                es: 'El soporte de Wi-Mall',
                ar: 'دعم Wi-Mall',
            })[lang],
            `booking.reminder.admin:${p.bookingId}:${p.requestId}`,
        );
    }

    /** No preference is read as a gate — see the catalog entry. */
    private async dispatchBookingReminder(
        p: { vendorId: string; bookingId: string; bookingNumber?: string | null; serviceName?: string | null; startAt: Date },
        senderName: (lang: Language) => string,
        idempotencyKey: string,
    ): Promise<void> {
        const [prefs, vendor] = await Promise.all([
            this.preferenceRepo.getByVendor(p.vendorId),
            this.vendorRepo.findById(p.vendorId),
        ]);
        const lang = resolveLanguage(vendor);
        await this.dispatch({
            situation: 'booking.reminder',
            prefs,
            vendorId: p.vendorId,
            // No preference of its own; for staff it follows the bookings topic (WP-9 decision).
            topic: 'bookingCreated',
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey,
            context: {
                bookingNumber: p.bookingNumber || this.genericBookingRef(lang),
                serviceName: p.serviceName || this.genericService(lang),
                customerName: senderName(lang),
                startDate: this.formatBookingMoment(p.startAt, vendor?.timezone),
                bookingId: p.bookingId
            }
        });
    }

    /** `booking.price_answered` — the shop hears the customer's answer to its proposed price. */
    async handleBookingPriceAnswered(event: DomainEvent): Promise<void> {
        try {
            await this.dispatchPriceAnswer(event.payload);
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle booking.price_answered:', error);
        }
    }

    /** No preference silences either: the shop asked this question and is waiting on the answer. */
    private async dispatchPriceAnswer(p: Record<string, any>): Promise<void> {
        const situation = p.answer === 'accepted' ? 'booking.price_accepted' : 'booking.price_declined';
        const [prefs, vendor] = await Promise.all([
            this.preferenceRepo.getByVendor(p.vendorId),
            this.vendorRepo.findById(String(p.vendorId)),
        ]);
        const lang = resolveLanguage(vendor);
        await this.dispatch({
            situation,
            prefs,
            vendorId: p.vendorId,
            // No preference of its own; for staff it follows the appointment-change topic, the
            // flow a price proposal rides (WP-9 decision).
            topic: 'bookingRescheduled',
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            // The amount is in the key: a vendor may propose again, and each answer is its own news.
            idempotencyKey: `${situation}:${p.bookingId}:${p.amount}:${Date.now()}`,
            context: {
                bookingNumber: p.bookingNumber || this.genericBookingRef(lang),
                serviceName: p.productTitle || this.genericService(lang),
                customerName: p.customerName || this.genericCustomer(lang),
                currency: p.currency,
                amountFormatted: Number(p.amount).toLocaleString(),
                currentFormatted: Number(p.currentPrice).toLocaleString(),
                startDate: this.formatBookingMoment(p.startAt, vendor?.timezone),
                bookingId: p.bookingId
            }
        });
    }

    /** The four appointment-move messages share their context and their preference flag. */
    private async dispatchMove(
        situation: 'booking.rescheduled' | 'booking.reschedule_requested' | 'booking.reschedule_accepted' | 'booking.reschedule_declined',
        p: Record<string, any>,
        idempotencyKey: string
    ): Promise<void> {
        const prefs = await this.preferenceRepo.getByVendor(p.vendorId);

        const vendor = await this.vendorRepo.findById(String(p.vendorId));
        const lang = resolveLanguage(vendor);
        await this.dispatch({
            situation,
            prefs,
            vendorId: p.vendorId,
            // Rows from before the flag existed carry no value: `undefined` is ON.
            ownerMuted: prefs.preferences.bookingRescheduled === false,
            topic: 'bookingRescheduled',
            aggregateType: 'booking',
            aggregateId: p.bookingId,
            idempotencyKey,
            context: {
                bookingNumber: p.bookingNumber || this.genericBookingRef(lang),
                serviceName: p.productTitle || this.genericService(lang),
                customerName: p.customerName || this.genericCustomer(lang),
                startDate: this.formatBookingMoment(p.startAt, p.vendorTimezone),
                previousStartDate: this.formatBookingMoment(p.previousStartAt, p.vendorTimezone),
                expiresDate: p.expiresAt ? this.formatBookingMoment(p.expiresAt, p.vendorTimezone) : '',
                bookingId: p.bookingId
            }
        });
    }

    /** Handle payment.received.partial event */
    async handlePaymentReceivedPartial(event: DomainEvent): Promise<void> {
        try {
            const { paymentId, vendorId, amount, currency, orderId } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'payment.received.partial',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.paymentReceivedPartial,
                topic: 'paymentReceivedPartial',
                locations: { order: orderId },
                aggregateType: 'payment',
                aggregateId: paymentId,
                idempotencyKey: `payment.received.partial:${paymentId}:${vendorId}`,
                context: {
                    currency,
                    amountFormatted: Number(amount).toLocaleString(),
                    paymentId,
                    orderId
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle payment.received.partial:', error);
        }
    }

    /** Handle payment.received.full event */
    async handlePaymentReceivedFull(event: DomainEvent): Promise<void> {
        try {
            const { paymentId, vendorId, amount, currency, orderId } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'payment.received.full',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.paymentReceivedFull,
                topic: 'paymentReceivedFull',
                locations: { order: orderId },
                aggregateType: 'payment',
                aggregateId: paymentId,
                idempotencyKey: `payment.received.full:${paymentId}:${vendorId}`,
                context: {
                    currency,
                    amountFormatted: Number(amount).toLocaleString(),
                    paymentId,
                    orderId
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle payment.received.full:', error);
        }
    }

    /**
     * Handle vendor.storage.alert event
     *
     * Fired by the file-cleanup worker when a vendor's media storage usage
     * crosses a configured threshold. The worker computes a stable idempotency
     * key (vendor + threshold + period) so a given threshold alerts once per
     * period even though the sweep runs daily.
     */
    async handleStorageAlert(event: DomainEvent): Promise<void> {
        try {
            const { vendorId, usageBytes, limitBytes, percentUsed, threshold, idempotencyKey } = event.payload;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'storage.alert',
                prefs,
                vendorId,
                ownerMuted: prefs.preferences.storageAlert === false, // Opted out
                topic: 'storageAlert',
                aggregateType: 'storage',
                aggregateId: vendorId,
                idempotencyKey: idempotencyKey ?? `storage.alert:${vendorId}:${threshold}`,
                context: {
                    percentUsed,
                    usageFormatted: this.formatBytes(usageBytes),
                    limitFormatted: this.formatBytes(limitBytes),
                    threshold
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle storage.alert:', error);
        }
    }

    /** Handle connection.request_received event (agency sent the vendor a request). */
    async handleConnectionRequestReceived(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, vendorId, agencyName } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'connection.request_received',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.request_received:${connectionId}`,
                context: { agencyName, connectionId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle connection.request_received:', error);
        }
    }

    /** Handle connection.approved event (the agency approved/reapproved a request the vendor sent). */
    async handleConnectionApproved(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, vendorId, agencyName } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'connection.approved',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                // Distinct key per state-change (not just per connection) since the same
                // connection can be approved, paused, and reapproved multiple times.
                idempotencyKey: `connection.approved:${connectionId}:${event.occurredAt.toISOString()}`,
                context: { agencyName, connectionId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle connection.approved:', error);
        }
    }

    /** Handle connection.rejected event (the agency rejected a request the vendor sent). */
    async handleConnectionRejected(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, vendorId, agencyName } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'connection.rejected',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.rejected:${connectionId}:${event.occurredAt.toISOString()}`,
                context: { agencyName, connectionId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle connection.rejected:', error);
        }
    }

    /** Handle connection.reapproval_needed event (the agency changed its policies; vendor must reapprove). */
    async handleConnectionReapprovalNeeded(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, vendorId, agencyName } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'connection.reapproval_needed',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.reapproval_needed:${connectionId}:${event.occurredAt.toISOString()}`,
                context: { agencyName, connectionId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle connection.reapproval_needed:', error);
        }
    }

    /** Handle payout.requested event (fires for both vendor and agency payouts). */
    async handlePayoutRequested(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(ownerId);

            await this.dispatch({
                situation: 'payout.requested',
                prefs,
                vendorId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                idempotencyKey: `payout.requested:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle payout.requested:', error);
        }
    }

    /**
     * ⭐ **The gateway did not complete the transfer** — published since the payout-execution
     * work and consumed by nothing on any of the three stacks until now.
     *
     * The only one of the four payout outcomes where silence freezes money. A *rejected*
     * payout returns the amount to the available balance; this leaves it held in
     * `requested_balance`, so the vendor cannot request again (one open request per owner) and
     * an administrator has to retry the send or reject it. `payout-request.service.ts` says so
     * in its own ticket note: *"The funds remain held — retry the transfer or reject the
     * request to return them."*
     *
     * ⚠ **`reason` is on the payload and deliberately NOT relayed.** It is the gateway's own
     * text and can name the payment provider and its internal codes. It is already noted on
     * the ticket for whoever retries, and `ticketId` is what sends the vendor there.
     */
    async handlePayoutTransferFailed(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(ownerId);

            await this.dispatch({
                situation: 'payout.transfer_failed',
                prefs,
                vendorId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                /**
                 * ⚠ Keyed on the PAYOUT, not the attempt. A retried transfer that fails again
                 * republishes this event, and a second identical "we hit a problem" message
                 * reads as a second, separate failure.
                 */
                idempotencyKey: `payout.transfer_failed:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle payout.transfer_failed:', error);
        }
    }

    /** Handle payout.paid event (fires for both vendor and agency payouts). */
    async handlePayoutPaid(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(ownerId);

            await this.dispatch({
                situation: 'payout.paid',
                prefs,
                vendorId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                idempotencyKey: `payout.paid:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle payout.paid:', error);
        }
    }

    /** Handle payout.rejected event (fires for both vendor and agency payouts). */
    async handlePayoutRejected(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(ownerId);

            await this.dispatch({
                situation: 'payout.rejected',
                prefs,
                vendorId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                idempotencyKey: `payout.rejected:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle payout.rejected:', error);
        }
    }

    /**
     * Handle shipment.rejected event (a delivery agency declined a shipment).
     *
     * The vendor must reassign the affected items to another agency, so the
     * notification deep-links to the order. The specific reason + note are shown
     * on the order view itself (see vendor-order.service enrichment) — this alert
     * only tells the vendor which order needs attention.
     */
    async handleShipmentRejected(event: DomainEvent): Promise<void> {
        try {
            const { shipmentId, orderId, orderNumber, vendorId, agencyName } = event.payload;
            if (!vendorId) return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'shipment.rejected',
                prefs,
                vendorId,
                ownerMuted: !prefs.preferences.shipmentRejected,
                topic: 'shipmentRejected',
                locations: { order: orderId },
                aggregateType: 'order',
                aggregateId: orderId,
                // One shipment is rejected at most once (status guard on 'assigned'),
                // so the shipment id is a stable idempotency key.
                idempotencyKey: `shipment.rejected:${shipmentId}`,
                context: { orderNumber, agencyName, orderId }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle shipment.rejected:', error);
        }
    }

    /**
     * Handle plan.expiring — the vendor's subscription plan crosses into its
     * notice window. Owner-typed event shared across roles; only the vendor case
     * is ours (the agency/agent consumers handle theirs). Idempotent on the plan's
     * expiry date so a re-run on the same day does not re-notify.
     */
    async handlePlanExpiring(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, planCode, expiresAt, daysUntilExpiry } = event.payload;
            if (ownerType !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(ownerId);

            await this.dispatch({
                situation: 'plan.expiring',
                prefs,
                vendorId: ownerId,
                ownerMuted: prefs.preferences.planUpdates === false, // opted out (default on)
                topic: 'planUpdates',
                aggregateType: 'plan',
                aggregateId: ownerId,
                idempotencyKey: `plan.expiring:${ownerId}:${new Date(expiresAt).toISOString()}`,
                context: {
                    planCode,
                    daysUntilExpiry,
                    expiresDate: new Date(expiresAt).toLocaleDateString()
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle plan.expiring:', error);
        }
    }

    /**
     * Handle plan.expired — the vendor's plan lapsed and was handed over to a
     * queued plan or downgraded to free. One message covers both (the new plan
     * code is accurate either way).
     */
    async handlePlanExpired(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, expiredPlanCode, newPlanCode } = event.payload;
            if (ownerType !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(ownerId);

            await this.dispatch({
                situation: 'plan.expired',
                prefs,
                vendorId: ownerId,
                ownerMuted: prefs.preferences.planUpdates === false,
                topic: 'planUpdates',
                aggregateType: 'plan',
                aggregateId: ownerId,
                idempotencyKey: `plan.expired:${ownerId}:${expiredPlanCode}:${event.occurredAt.toISOString().slice(0, 10)}`,
                context: { expiredPlanCode, newPlanCode }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle plan.expired:', error);
        }
    }

    // ─── Agency-warehoused stock ─────────────────────────────────────────────

    /**
     * The three stock-request situations, from the vendor's side.
     *
     * One handler for all three because only the situation string differs — the
     * discriminator, the pref gate, the aggregate and the context are identical. The
     * three `handle*` wrappers below exist so the consumer can subscribe per event
     * name, which is what the event bus keys on.
     *
     * `idempotencyKey` needs no timestamp suffix: a request is resolved exactly once
     * (the repository's compare-and-set on `status: 'pending'` guarantees it), so
     * situation + requestId is already unique.
     */
    private async handleStockRequestSituation(
        situation: 'storage.stock_request.received' | 'storage.stock_request.approved' | 'storage.stock_request.rejected',
        event: DomainEvent,
    ): Promise<void> {
        try {
            const {
                requestId, recipientRole, vendorId, agencyName,
                productTitle, sku, quantityBefore, requestedQuantity, productId,
            } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation,
                prefs,
                vendorId,
                ownerMuted: prefs.preferences.agencyStorageUpdates === false,
                topic: 'agencyStorageUpdates',
                // The depot the product is warehoused at (where the shelf is).
                locations: { product: productId },
                aggregateType: 'stock_request',
                aggregateId: requestId,
                idempotencyKey: `${situation}:${requestId}`,
                context: { requestId, agencyName, productTitle, sku, quantityBefore, requestedQuantity }
            });
        } catch (error) {
            console.error(`[NotificationHandler] Failed to handle ${situation}:`, error);
        }
    }

    async handleStockRequestReceived(event: DomainEvent): Promise<void> {
        await this.handleStockRequestSituation('storage.stock_request.received', event);
    }

    async handleStockRequestApproved(event: DomainEvent): Promise<void> {
        await this.handleStockRequestSituation('storage.stock_request.approved', event);
    }

    async handleStockRequestRejected(event: DomainEvent): Promise<void> {
        await this.handleStockRequestSituation('storage.stock_request.rejected', event);
    }

    /**
     * The agency moved a warehoused product to a different depot.
     *
     * `locationSuffix` is pre-composed rather than passed as a bare label, because
     * the copy has to read naturally whether or not the depot has a name: an unnamed
     * depot would otherwise render "…to a different warehouse ." The suffix carries
     * its own leading separator.
     */
    async handleStorageDepotChanged(event: DomainEvent): Promise<void> {
        try {
            const { productId, recipientRole, vendorId, agencyName, locationLabel } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'storage.depot_changed',
                prefs,
                vendorId,
                ownerMuted: prefs.preferences.agencyStorageUpdates === false,
                topic: 'agencyStorageUpdates',
                locations: { product: productId },
                aggregateType: 'product',
                aggregateId: productId,
                // Timestamped: a depot can be changed repeatedly for one product, and
                // each move is its own piece of news.
                idempotencyKey: `storage.depot_changed:${productId}:${event.occurredAt.toISOString()}`,
                context: {
                    productId,
                    agencyName,
                    locationSuffix: locationLabel ? ` (${locationLabel})` : '',
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle storage.depot_changed:', error);
        }
    }

    /**
     * The agency suspended a warehoused product — usually over unpaid storage rent,
     * which the platform does not track and cannot state, so the agency's own note is
     * the only explanation there is. Pre-composed for the same reason as
     * `locationSuffix` above: a missing note must not leave dangling punctuation.
     */
    async handleStorageProductSuspended(event: DomainEvent): Promise<void> {
        try {
            const { productId, recipientRole, vendorId, agencyName, note } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'storage.product_suspended',
                prefs,
                vendorId,
                ownerMuted: prefs.preferences.agencyStorageUpdates === false,
                topic: 'agencyStorageUpdates',
                locations: { product: productId },
                aggregateType: 'product',
                aggregateId: productId,
                idempotencyKey: `storage.product_suspended:${productId}:${event.occurredAt.toISOString()}`,
                context: {
                    productId,
                    agencyName,
                    noteSuffix: note ? ` Their note: “${note}”.` : '',
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle storage.product_suspended:', error);
        }
    }

    async handleStorageProductUnsuspended(event: DomainEvent): Promise<void> {
        try {
            const { productId, recipientRole, vendorId, agencyName } = event.payload;
            if (recipientRole !== 'vendor') return;

            const prefs = await this.preferenceRepo.getByVendor(vendorId);

            await this.dispatch({
                situation: 'storage.product_unsuspended',
                prefs,
                vendorId,
                ownerMuted: prefs.preferences.agencyStorageUpdates === false,
                topic: 'agencyStorageUpdates',
                locations: { product: productId },
                aggregateType: 'product',
                aggregateId: productId,
                idempotencyKey: `storage.product_unsuspended:${productId}:${event.occurredAt.toISOString()}`,
                context: { productId, agencyName }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle storage.product_unsuspended:', error);
        }
    }

    // ─── COD limits + delivery-fee proposals (2026-10-02) ────────────────────

    /**
     * `shipment.cod_limit_held` — auto-redirect left one of this vendor's COD shipments at
     * `pending` because the agency is over a limit. Links to the order, where "dispatch
     * anyway" and "change agency" live. One per shipment (the hold is evaluated once, at
     * payment), so the shipment id is the idempotency key.
     */
    async handleCodLimitHeld(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.vendorId) return;
            const prefs = await this.preferenceRepo.getByVendor(p.vendorId);

            const lang = resolveLanguage(await this.vendorRepo.findById(String(p.vendorId)));
            const currency = p.currency ?? '';
            const reasonTemplate = (VENDOR_COD_HOLD_REASON as any)[p.kind]?.[lang]
                ?? VENDOR_COD_HOLD_REASON.agency_limit[lang];
            const limitReason = renderTemplate(reasonTemplate, {
                currency,
                capFormatted: Number(p.limit ?? 0).toLocaleString(),
                heldFormatted: Number(p.currentExposure ?? 0).toLocaleString()
            });

            await this.dispatch({
                situation: 'shipment.cod_limit_held',
                prefs,
                vendorId: p.vendorId,
                ownerMuted: prefs.preferences.codLimitUpdates === false,
                topic: 'codLimitUpdates',
                aggregateType: 'order',
                aggregateId: p.orderId,
                idempotencyKey: `shipment.cod_limit_held:${p.shipmentId}`,
                context: {
                    orderId: p.orderId,
                    orderNumber: p.orderNumber ?? '—',
                    agencyName: p.agencyName || this.fallbackAgencyName(lang),
                    currency,
                    amountFormatted: Number(p.additionalAmount ?? 0).toLocaleString(),
                    limitReason
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle shipment.cod_limit_held:', error);
        }
    }

    /** `delivery_fee_proposal.created` → the vendor has a fee to approve or reject. */
    async handleDeliveryFeeProposalCreated(event: DomainEvent): Promise<void> {
        await this.feeProposalSituation(event, 'delivery_fee_proposal.received');
    }

    /** `delivery_fee_proposal.edited` → the figure the vendor must answer changed. */
    async handleDeliveryFeeProposalEdited(event: DomainEvent): Promise<void> {
        await this.feeProposalSituation(event, 'delivery_fee_proposal.edited');
    }

    /** `delivery_fee_proposal.withdrawn` → informational; nothing left to answer. */
    async handleDeliveryFeeProposalWithdrawn(event: DomainEvent): Promise<void> {
        await this.feeProposalSituation(event, 'delivery_fee_proposal.withdrawn');
    }

    /**
     * `delivery_fee_proposal.rejected` (ADR-A11, D-10) — only the one case that is the vendor's
     * news: the CUSTOMER declined to pay a change-agency difference, so the vendor's net carries
     * it. A vendor who covered it themselves is not told (they did it), and a vendor-paid
     * proposal's rejection is the vendor's own answer.
     */
    async handleDeliveryFeeProposalRejected(event: DomainEvent): Promise<void> {
        const p = event.payload;
        if (p?.origin === 'payer') {
            if (p.proposedByRole === 'vendor') await this.payerAnswerSituation(event, 'delivery_fee_proposal.agency_rejected');
            return;
        }
        if (!p?.coveredByVendor || p.respondedByRole !== 'customer') return;
        try {
            if (!p.vendorId || !p.orderId) return;
            const prefs = await this.preferenceRepo.getByVendor(p.vendorId);
            await this.dispatch({
                situation: 'delivery_fee_proposal.customer_declined',
                prefs,
                vendorId: p.vendorId,
                ownerMuted: prefs.preferences.deliveryFeeProposals === false,
                topic: 'deliveryFeeProposals',
                // A fee proposal is about ONE order's delivery: its locations (§ 3.4).
                locations: { order: p.orderId },
                aggregateType: 'order',
                aggregateId: p.orderId,
                idempotencyKey: `delivery_fee_proposal.customer_declined:${p.proposalId}`,
                context: {
                    orderId: p.orderId,
                    orderNumber: (await this.orderNumberOf(p)) ?? '—',
                    currency: p.currency ?? '',
                    differenceFormatted: Number(p.vendorBorneDelta ?? 0).toLocaleString()
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle delivery_fee_proposal.customer_declined:', error);
        }
    }

    /** `delivery_fee_proposal.approved` (2026-10-14) — only the agency's yes to the VENDOR's own proposal. */
    async handleDeliveryFeeProposalApproved(event: DomainEvent): Promise<void> {
        const p = event.payload;
        if (p?.origin !== 'payer' || p.proposedByRole !== 'vendor') return;
        await this.payerAnswerSituation(event, 'delivery_fee_proposal.agency_approved');
    }

    /** The agency answered the fee THIS vendor proposed (2026-10-14). */
    private async payerAnswerSituation(
        event: DomainEvent,
        situation: 'delivery_fee_proposal.agency_approved' | 'delivery_fee_proposal.agency_rejected'
    ): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.vendorId || !p?.orderId) return;
            const prefs = await this.preferenceRepo.getByVendor(p.vendorId);
            const lang = resolveLanguage(await this.vendorRepo.findById(String(p.vendorId)));
            const agencyName = (await this.magazinRepo.findNameByAgencyId(String(p.agencyId)).catch(() => null))
                || this.fallbackAgencyName(lang);
            const note = typeof p.note === 'string' && p.note.trim() ? p.note.trim() : null;
            await this.dispatch({
                situation,
                prefs,
                vendorId: p.vendorId,
                ownerMuted: prefs.preferences.deliveryFeeProposals === false,
                topic: 'deliveryFeeProposals',
                // A fee proposal is about ONE order's delivery: its locations (§ 3.4).
                locations: { order: p.orderId },
                aggregateType: 'order',
                aggregateId: p.orderId,
                idempotencyKey: `${situation}:${p.proposalId}`,
                context: {
                    orderId: p.orderId,
                    orderNumber: (await this.orderNumberOf(p)) ?? '—',
                    agencyName,
                    currency: p.currency ?? '',
                    proposedFeeFormatted: Number(p.proposedFee ?? 0).toLocaleString(),
                    feeBeforeFormatted: Number(p.feeBefore ?? 0).toLocaleString(),
                    noteLine: note
                        ? this.line(lang, { en: `Their note: ${note}.`, fr: `Leur message : ${note}.`, pt: `A nota deles: ${note}.`, es: `Su nota: ${note}.`, ar: `ملاحظتهم: ${note}.` })
                        : ''
                }
            });
        } catch (error) {
            console.error(`[NotificationHandler] Failed to handle ${situation}:`, error);
        }
    }

    private async feeProposalSituation(
        event: DomainEvent,
        situation: 'delivery_fee_proposal.received' | 'delivery_fee_proposal.edited' | 'delivery_fee_proposal.withdrawn'
    ): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.vendorId || !p?.orderId) return;
            // ADR-A11: a CUSTOMER-paid shipment's fee change is the customer's to answer (or was
            // applied directly) — telling the vendor "approve or reject" would offer a verb the
            // API refuses. Rows before ADR-A11 carry no approverRole: vendor.
            if (p.approverRole && p.approverRole !== 'vendor') return;
            const prefs = await this.preferenceRepo.getByVendor(p.vendorId);

            const lang = resolveLanguage(await this.vendorRepo.findById(String(p.vendorId)));
            const agencyName = (await this.magazinRepo.findNameByAgencyId(String(p.agencyId)).catch(() => null))
                || this.fallbackAgencyName(lang);
            const at = new Date(event.occurredAt ?? Date.now()).getTime();

            await this.dispatch({
                situation,
                prefs,
                vendorId: p.vendorId,
                ownerMuted: prefs.preferences.deliveryFeeProposals === false,
                topic: 'deliveryFeeProposals',
                // A fee proposal is about ONE order's delivery: its locations (§ 3.4).
                locations: { order: p.orderId },
                aggregateType: 'order',
                aggregateId: p.orderId,
                // A proposal is created and withdrawn once; it may be EDITED several times,
                // so the edit key carries the emission time.
                idempotencyKey: situation === 'delivery_fee_proposal.edited'
                    ? `${situation}:${p.proposalId}:${at}`
                    : `${situation}:${p.proposalId}`,
                context: {
                    orderId: p.orderId,
                    orderNumber: (await this.orderNumberOf(p)) ?? '—',
                    agencyName,
                    currency: p.currency ?? '',
                    proposedFeeFormatted: Number(p.proposedFee ?? 0).toLocaleString(),
                    feeBeforeFormatted: Number(p.feeBefore ?? 0).toLocaleString(),
                    previousFeeFormatted: Number(previousProposedFeeOf(p) ?? 0).toLocaleString()
                }
            });
        } catch (error) {
            console.error(`[NotificationHandler] Failed to handle ${situation}:`, error);
        }
    }

    /** The order number — from the payload when the producer sent it, else one read. */
    private async orderNumberOf(p: { orderNumber?: string | null; orderId?: string }): Promise<string | null> {
        if (p.orderNumber) return p.orderNumber;
        if (!p.orderId) return null;
        try {
            const order = await OrderModel.findById(p.orderId).select('order_number').lean().exec();
            return (order as any)?.order_number ?? null;
        } catch {
            return null;
        }
    }

    private fallbackAgencyName(lang: Language): string {
        return this.line(lang, {
            en: 'Your delivery agency',
            fr: 'Votre agence de livraison',
            pt: 'A sua agência de entrega',
            es: 'Tu agencia de entrega',
            ar: 'وكالة التوصيل الخاصة بك'
        });
    }

    // ─── Role closure (ADR-A10) ───────────────────────────────────────────────

    /**
     * `role_closure.requested` with `role: 'vendor'` → ask the vendor to confirm closing the
     * shop. **Deliberately NOT gated by any preference** — a closure request that a setting
     * could silence would expire unseen, and the request is about the account itself.
     */
    async handleRoleClosureRequested(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as RoleClosureRequestedPayload;
            if (p?.role !== 'vendor' || !p.roleEntityId || !p.requestId) return;

            const prefs = await this.preferenceRepo.getByVendor(p.roleEntityId);
            const vendor = await this.vendorRepo.findById(String(p.roleEntityId));
            const lang = resolveLanguage(vendor);

            await this.dispatch({
                situation: 'account.closure_requested',
                prefs,
                vendorId: p.roleEntityId,
                // OWNER-ONLY (§ 3.4): an account message — only the owner can confirm a closure.
                topic: null,
                aggregateType: 'account',
                aggregateId: p.requestId,
                idempotencyKey: `account.closure_requested:${p.requestId}:${occurredAtIso(event.occurredAt)}`,
                context: {
                    requestId: p.requestId,
                    reason: closureReasonParam(p.reason, lang),
                    expiresAt: closureDeadlineParam(p.expiresAt, vendor?.timezone, lang)
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle role_closure.requested:', error);
        }
    }

    /**
     * `role_closure.relationships_ended` with `closingRole: 'agency'` → one notice per ended
     * vendor↔agency connection, to the vendor. Gated by `connectionUpdated`, like every
     * other `connection.*` situation on this stack.
     */
    // ─── Service listings (SERVICE-LISTINGS-PLAN § C-5) ─────────────────────────

    /**
     * `listing.approved` / `rejected` / `suspended` / `resumed` / `video_unavailable` → the
     * provider. Gated since 2026-11-29 by `listingUpdates` (owner decision O-19, default ON,
     * `undefined` = ON) — for the OWNER's copy only; staff holding `listings.manage` always
     * receive theirs (topic `listingUpdates`, the "online & services" bucket). The payload is `{ listingId, vendorId, ...extra }` (`listing-events.ts`);
     * the title is read here, so the five publish sites stay one line each.
     *
     * The idempotency key carries the event's own instant: a listing is approved, paused and
     * resumed many times over its life, and each is its own news.
     */
    async handleListingEvent(event: DomainEvent): Promise<void> {
        try {
            const situation = event.eventType as NotificationType;
            if (!LISTING_SITUATIONS.has(situation)) return;
            const p = event.payload as {
                listingId?: string; vendorId?: string; reason?: string; reasons?: string[]; note?: string;
                reviewId?: string; rating?: number;
            };
            if (!p.listingId || !p.vendorId) return;

            const [prefs, vendor, listing] = await Promise.all([
                this.preferenceRepo.getByVendor(p.vendorId),
                this.vendorRepo.findById(p.vendorId),
                listingRepository.findById(p.listingId),
            ]);
            const lang = resolveLanguage(vendor);
            const listingTitle = listing?.published?.title || listing?.pending?.title || LISTING_FALLBACK_TITLE[lang];

            const context: RenderContext = { listingId: p.listingId, listingTitle };
            if (situation === 'listing.suspended') {
                context.suspensionReason = listingSuspensionSentence(p.reason, lang);
            }
            if (situation === 'listing.rejected') {
                context.rejectionReasons = listingRejectionSentence(p.reasons ?? [], lang);
            }
            if (situation === 'listing.review_published') {
                // A review carries a 1–5 integer; anything else is a producer bug, and an empty
                // star count would read as copy rather than as a fault (test:booking-notification's
                // lesson), so it is refused rather than rendered.
                if (!p.reviewId || !Number.isInteger(p.rating) || p.rating! < 1 || p.rating! > 5) return;
                context.rating = String(p.rating);
            }

            await this.dispatch({
                situation,
                prefs,
                vendorId: p.vendorId,
                // Owner decision O-19: staff holding `listings.manage` receive all six; listings
                // have no pickup address, so it is the "online & services" bucket. The owner may
                // mute their OWN copy (`listingUpdates`, `undefined` = ON).
                ownerMuted: prefs.preferences.listingUpdates === false,
                topic: 'listingUpdates',
                aggregateType: 'listing',
                aggregateId: p.listingId,
                // One review is one notice, however often the event is replayed; the other five
                // are keyed on their instant because a listing is approved and paused many times.
                idempotencyKey: situation === 'listing.review_published'
                    ? `${situation}:${p.reviewId}`
                    : `${situation}:${p.listingId}:${new Date(event.occurredAt).toISOString()}`,
                context
            });
        } catch (error) {
            console.error(`[NotificationHandler] Failed to handle ${event.eventType}:`, error);
        }
    }

    async handleRoleClosureRelationshipsEnded(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as RoleClosureRelationshipsEndedPayload;
            if (p?.closingRole !== 'agency') return;
            const at = occurredAtIso(event.occurredAt);

            for (const c of p.connections ?? []) {
                try {
                    if (!c?.vendorId || !c.connectionId) continue;
                    const prefs = await this.preferenceRepo.getByVendor(c.vendorId);
                    const lang = resolveLanguage(await this.vendorRepo.findById(String(c.vendorId)));

                    await this.dispatch({
                        situation: 'connection.ended_by_closure',
                        prefs,
                        vendorId: c.vendorId,
                        ownerMuted: !prefs.preferences.connectionUpdated,
                        topic: 'connectionUpdated',
                        aggregateType: 'connection',
                        aggregateId: c.connectionId,
                        idempotencyKey: `connection.ended_by_closure:${c.connectionId}:${at}`,
                        context: {
                            agencyName: closingPartyName(p.closingName, 'agency', lang),
                            connectionId: c.connectionId
                        }
                    });
                } catch (error) {
                    // One recipient's failure must not cost the others their notice.
                    console.error('[NotificationHandler] Failed to notify connection.ended_by_closure:', error);
                }
            }
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle role_closure.relationships_ended:', error);
        }
    }

    // ─── Team invitations answered (owner decision 2026-12-23) ───────────────

    /**
     * `team.invitation_accepted` / `team.invitation_declined` (published post-commit by
     * `team/services/team-invitation.service.ts`) → tell the OWNER the person they invited
     * answered. OWNER-ONLY (topic null): hiring is the owner's business, and the team-member
     * events in the owner's activity view stay the record. Gated by no preference. The name
     * falls back to the invited address, so the body is never empty.
     */
    async handleTeamInvitationAnswered(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as TeamInvitationAnsweredPayload;
            if (p?.businessType !== 'vendor' || !p.businessId || !p.memberId) return;
            const situation = event.eventType === 'team.invitation_declined' ? 'team.invitation_declined' : 'team.invitation_accepted';

            const prefs = await this.preferenceRepo.getByVendor(p.businessId);
            await this.dispatch({
                situation,
                prefs,
                vendorId: p.businessId,
                // OWNER-ONLY (§ 3.4): staff are not told who the owner hires.
                topic: null,
                aggregateType: 'team',
                aggregateId: p.memberId,
                // One answer per invitation row: a row leaves `invited` exactly once.
                idempotencyKey: `${situation}:${p.memberId}`,
                context: {
                    memberId: p.memberId,
                    personName: (p.personName ?? '').trim() || p.invitedAddress,
                    invitedAddress: p.invitedAddress
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle team invitation answer:', error);
        }
    }

    // ─── Team accounts (TEAM-ACCOUNTS-PLAN WP-9) ─────────────────────────────

    /**
     * `order.part_cannot_fulfil` (published by `VendorOrderService.cannotFulfilPart`, post-commit)
     * → the owner, and members with `orders.manage` whose locations cover ALL of the order's
     * locations (topic `orderPartCannotFulfil`, `requiresAllLocations`). The member who marked
     * the part is not told about their own decision.
     *
     * Gated for the owner by `orderPartCannotFulfil` — default ON, `undefined` = ON.
     */
    async handleOrderPartCannotFulfil(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as {
                orderId?: string; vendorId?: string; partId?: string; reason?: string | null; decidedByUserId?: string | null;
            };
            if (!p?.orderId || !p.vendorId || !p.partId) return;

            const prefs = await this.preferenceRepo.getByVendor(p.vendorId);
            const lang = resolveLanguage(await this.vendorRepo.findById(String(p.vendorId)));

            // The part's address / depot label, read with the owner's eyes (every label visible).
            let locationName: string | null = null;
            let unlocated = false;
            const loaded = await loadOrderParts(p.orderId, p.vendorId);
            if (loaded) {
                const parts = await locationPartsDto(p.vendorId, loaded.order, ownerTeamContext('vendor'));
                const part = parts.find((candidate) => candidate.id === String(p.partId));
                locationName = part?.location?.label ?? null;
                unlocated = !!part && part.location === null && !part.implicit;
            }
            const reason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : null;

            await this.dispatch({
                situation: 'order.part_cannot_fulfil',
                prefs,
                vendorId: p.vendorId,
                ownerMuted: prefs.preferences.orderPartCannotFulfil === false,
                topic: 'orderPartCannotFulfil',
                locations: { order: p.orderId },
                excludeUserIds: [p.decidedByUserId],
                aggregateType: 'order',
                aggregateId: p.orderId,
                // A part is decided once (`ORDER_PART_ALREADY_DECIDED` on a second answer).
                idempotencyKey: `order.part_cannot_fulfil:${p.orderId}:${p.partId}`,
                context: {
                    orderId: p.orderId,
                    orderNumber: (await this.orderNumberOf({ orderId: p.orderId })) ?? '—',
                    locationName: locationName
                        ?? (unlocated
                            ? this.line(lang, { en: 'Online & services', fr: 'En ligne et services', pt: 'Online e serviços', es: 'En línea y servicios', ar: 'عبر الإنترنت والخدمات' })
                            : this.line(lang, { en: 'One of your locations', fr: 'L\'un de vos sites', pt: 'Um dos seus locais', es: 'Uno de tus locales', ar: 'أحد مواقعك' })),
                    // The location's own words, after a dash — raw text, not localized.
                    reasonSuffix: reason ? ` — “${reason}”` : ''
                }
            });
        } catch (error) {
            console.error('[NotificationHandler] Failed to handle order.part_cannot_fulfil:', error);
        }
    }

    /**
     * Copy one notification to every staff member of the business who receives its topic, for
     * the event's locations (§ 3.4; the rules are `team/team-notification-audience.ts`). Runs
     * AFTER the owner's delivery and never throws: a team-side failure must not cost the owner
     * anything, and one member's failure must not cost the others their copy.
     *
     * Each member gets: an in-app copy (`recipientMemberId`), a push to their own devices of the
     * VENDOR app, and — only if they opted in — the business's secondary channel at their OWN
     * address. Copy is rendered in the member's language (`personal.language`, else the
     * business's). ⚠ Values a handler localized BEFORE dispatch (a fallback name, an action
     * line) stay in the business's language — the template around them is the member's.
     */
    private async fanOutToTeam(params: DispatchParams, vendor: IVendor, businessLang: Language): Promise<void> {
        if (params.topic === null) return;
        let recipients: AudienceRecipient[];
        try {
            recipients = await teamAudienceFor({
                businessType: 'vendor',
                businessId: params.vendorId.toString(),
                vendorKind: vendorKindOf(vendor as { kind?: unknown }),
                topic: params.topic,
                locations: params.locations,
                excludeUserIds: [vendor.user_id?.toString(), ...(params.excludeUserIds ?? [])],
            });
        } catch (error) {
            console.error('[NotificationHandler] team audience lookup failed:', error);
            return;
        }

        for (const member of recipients) {
            try {
                await this.deliverToMember(params, vendor, businessLang, member);
            } catch (error) {
                console.error(`[NotificationHandler] team copy for member ${member.memberId} failed:`, error);
            }
        }
    }

    private async deliverToMember(
        params: DispatchParams,
        vendor: IVendor,
        businessLang: Language,
        member: AudienceRecipient
    ): Promise<void> {
        const lang = recipientLanguage(member.language, businessLang);
        const contacts = member.optIn ? await memberContacts(member.userId) : null;
        // Q-6 / § 7: the BUSINESS's channel (the owner's preference row, read only), at the
        // member's own address, and only when they opted in.
        const channel = contacts ? memberSecondaryChannel(member.optIn, params.prefs, contacts.channels) : null;
        const deliveredVia: DeliveryChannel[] = channel ? ['in-app', channel] : ['in-app'];

        const inApp = renderInApp(params.situation, lang, params.context);
        const action = this.resolveAction(params.situation, lang, params.context);

        const copy = await this.notificationRepo.createIfNotExists({
            vendorId: params.vendorId,
            recipientMemberId: member.memberId,
            type: params.situation,
            title: inApp.title,
            message: inApp.message,
            aggregateType: params.aggregateType,
            aggregateId: params.aggregateId,
            action: action ?? undefined,
            deliveredVia,
            idempotencyKey: memberCopyKey(params.idempotencyKey, member.memberId)
        });

        await this.deliverPush(copy, params.situation, inApp, action, member.userId);
        await this.deliverToSecondaryChannels(
            copy,
            deliveredVia,
            params.situation,
            lang,
            vendor,
            params.context,
            { userId: member.userId, email: channel === 'email' ? contacts?.email ?? null : null }
        );
    }

    // ─── Dispatch + delivery ─────────────────────────────────────────────────

    /**
     * Create the in-app notification (mandatory) and fan out to the selected
     * secondary channel, all rendered in the vendor's preferred language.
     *
     * TEAM-ACCOUNTS-PLAN WP-9: the OWNER's delivery below is unchanged (skipped only when the
     * owner muted the situation, exactly as the early returns used to); then the team copies.
     */
    private async dispatch(params: DispatchParams): Promise<void> {
        const vendor = await this.vendorRepo.findById(params.vendorId.toString());
        const lang = resolveLanguage(vendor);

        if (!params.ownerMuted) {
            await this.deliverToOwner(params, vendor, lang);
        }

        if (vendor) {
            await this.fanOutToTeam(params, vendor, lang);
        }
    }

    /** The owner's copy — today's delivery, byte for byte. */
    private async deliverToOwner(params: DispatchParams, vendor: IVendor | null, lang: Language): Promise<void> {
        const deliveredVia: DeliveryChannel[] = vendor
            ? await this.determineDeliveryChannels(vendor, params.prefs)
            : ['in-app'];

        const inApp = renderInApp(params.situation, lang, params.context);

        // The clickable action (deep-link), localized. Carried on the in-app
        // notification AND the push so the frontend can open the relevant page
        // when the notification is clicked — same action as the channel buttons.
        const action = this.resolveAction(params.situation, lang, params.context);

        const notification = await this.notificationRepo.createIfNotExists({
            vendorId: params.vendorId,
            type: params.situation,
            title: inApp.title,
            message: inApp.message,
            aggregateType: params.aggregateType,
            aggregateId: params.aggregateId,
            action: action ?? undefined,
            deliveredVia,
            idempotencyKey: params.idempotencyKey
        });

        if (vendor) {
            // Push is a companion transport for the in-app notification (not a
            // mutually-exclusive secondary channel). Fire it for every vendor
            // that has registered devices, always-on.
            await this.deliverPush(notification, params.situation, inApp, action, vendor.user_id.toString());

            await this.deliverToSecondaryChannels(
                notification,
                deliveredVia,
                params.situation,
                lang,
                vendor,
                params.context,
                // The owner: their own user, and the vendor profile's email when verified.
                { userId: vendor.user_id.toString(), email: vendor.email_verified && vendor.email ? vendor.email : null }
            );
        }
    }

    /**
     * Deliver the notification to the vendor's registered devices via FCM.
     *
     * Always-on companion to the in-app notification: best-effort, never throws.
     * Records 'push' on deliveredVia when at least one device was targeted, and
     * captures a deliveryErrors entry on total failure (in-app stays the source
     * of truth).
     */
    private async deliverPush(
        notification: IVendorNotification,
        situation: NotificationType,
        inApp: { title: string; message: string },
        action: NotificationAction | null,
        userId: string
    ): Promise<void> {
        try {
            const targeted = await this.fcmPushService.sendToUser(userId, {
                title: inApp.title,
                body: inApp.message,
                data: {
                    type: situation,
                    aggregateType: notification.aggregateType,
                    aggregateId: notification.aggregateId.toString(),
                    path: action?.path,
                    url: action?.url
                }
            // O-2: a business alert rings in the VENDOR app only (plus legacy devices that never
            // named their app) — not in the agent app or shop the same person uses.
            }, { app: 'vendor' });

            if (targeted > 0) {
                await this.notificationRepo.addDeliveredChannel(notification._id as any, 'push');
            }
        } catch (error: any) {
            const message = error?.message || String(error);
            console.error('[NotificationHandler] push delivery failed:', message);
            try {
                await this.notificationRepo.recordDeliveryError(notification._id as any, 'push', message);
            } catch (recordErr) {
                console.error('[NotificationHandler] Failed to record push delivery error:', recordErr);
            }
        }
    }

    /** Human-readable byte size (B/KB/MB/GB). */
    private formatBytes(bytes: number): string {
        if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes ?? 0} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }

    /**
     * Determine delivery channels based on preferences and live verification.
     *
     * Rules:
     * - in-app is ALWAYS included (mandatory)
     * - At most ONE secondary channel
     * - The channel must be both enabled in preferences AND verified
     * - Platform priority: telegram > email > whatsapp (first available wins)
     */
    private async determineDeliveryChannels(
        vendor: IVendor,
        prefs: IVendorNotificationPreference
    ): Promise<DeliveryChannel[]> {
        const channels: DeliveryChannel[] = ['in-app']; // Always included

        // Priority order: telegram > email > whatsapp. Pick the first that is
        // both enabled and verified.
        // Both channels resolved in ONE query, then reused by the branches
        // below. Telegram is no longer gated on a second `isActive` flag:
        // muting is `telegramEnabled` alone, exactly as WhatsApp already
        // worked. See connections/services/connection.service.ts.
        const connections = await connectionService.getConnectionMap(vendor.user_id);

        if (prefs.telegramEnabled && connections.telegram) {
            channels.push('telegram');
            return channels;
        }

        if (prefs.emailEnabled && vendor.email_verified) {
            channels.push('email');
            return channels;
        }

        if (prefs.whatsappEnabled && connections.whatsapp) {
            channels.push('whatsapp');
            return channels;
        }

        return channels;
    }

    /**
     * Deliver notification to the selected secondary channel(s) using localized
     * catalog copy.
     *
     * Each send is awaited so failures can be recorded against the notification
     * (deliveryErrors). In-app remains the source of truth, so a secondary-channel
     * failure is captured but never breaks the flow.
     */
    private async deliverToSecondaryChannels(
        notification: IVendorNotification,
        channels: DeliveryChannel[],
        situation: NotificationType,
        lang: Language,
        vendor: IVendor,
        context: RenderContext,
        /** WHO receives it — the owner, or one staff member at their own address (WP-9). */
        recipient: VendorRecipient
    ): Promise<void> {
        const button = this.resolveButton(situation, lang, context);

        if (channels.includes('telegram')) {
            const content = renderChannelText(situation, 'telegram', lang, context);
            await this.attemptDelivery(notification, 'telegram', () =>
                this.sendTelegram(recipient, content, button)
            );
        }

        if (channels.includes('email')) {
            const content = renderChannelText(situation, 'email', lang, context);
            await this.attemptDelivery(notification, 'email', () =>
                this.sendEmail(recipient, vendor, content, button, context)
            );
        }

        if (channels.includes('whatsapp')) {
            await this.attemptDelivery(notification, 'whatsapp', () =>
                this.sendWhatsApp(recipient, notification, situation, lang, context)
            );
        }
    }

    /**
     * Resolve the situation's localized action button (label + absolute URL) when
     * a deep-link base URL (VENDOR_APP_URL) is configured. Used as a native button
     * on every channel (Telegram inline keyboard, email CTA, WhatsApp cta_url).
     */
    private resolveButton(
        situation: NotificationType,
        lang: Language,
        context: RenderContext
    ): { label: string; url: string } | null {
        const baseUrl = process.env.VENDOR_APP_URL;
        if (!baseUrl) return null;

        const button = renderButton(situation, lang, context, baseUrl);
        return button ? { label: button.label, url: button.url } : null;
    }

    /**
     * Resolve the situation's localized action for the in-app/push channel.
     *
     * Unlike resolveButton (secondary channels, which need an absolute URL and
     * thus VENDOR_APP_URL), this always returns the relative `path` so the SPA
     * can route internally; `url` is added only when VENDOR_APP_URL is set.
     */
    private resolveAction(
        situation: NotificationType,
        lang: Language,
        context: RenderContext
    ): NotificationAction | null {
        const baseUrl = process.env.VENDOR_APP_URL;
        const button = renderButton(situation, lang, context, baseUrl);
        if (!button) return null;

        return {
            label: button.label,
            path: button.urlSuffix,
            url: baseUrl ? button.url : undefined
        };
    }

    /**
     * Run one channel send, recording a deliveryErrors entry only on failure.
     */
    private async attemptDelivery(
        notification: IVendorNotification,
        channel: DeliveryChannel,
        send: () => Promise<void>
    ): Promise<void> {
        try {
            await send();
        } catch (error: any) {
            const message = error?.message || String(error);
            console.error(`[NotificationHandler] ${channel} delivery failed:`, message);
            try {
                await this.notificationRepo.recordDeliveryError(notification._id as any, channel, message);
            } catch (recordErr) {
                console.error('[NotificationHandler] Failed to record delivery error:', recordErr);
            }
        }
    }

    /** Send a preformatted email notification with an optional CTA button. */
    private async sendEmail(
        recipient: VendorRecipient,
        vendor: IVendor,
        content: ChannelText,
        button: { label: string; url: string } | null,
        context: RenderContext
    ): Promise<void> {
        // The owner's address is the vendor profile's VERIFIED email; a member's is their own
        // login email. `null` = nothing to send to (the owner's unverified case, as before).
        if (!recipient.email) return;

        // Business name lives on the Store (source of truth).
        const vendorName = (await this.storeRepo.findNameByVendorId(vendor._id.toString())) ?? vendor.display_name ?? '';

        await this.mailService.send({
            to: recipient.email,
            subject: content.subject,
            template: 'vendor-notification',
            type: 'SYSTEM',
            variables: {
                vendorName,
                title: content.subject,
                message: content.body,
                actionLabel: button?.label ?? null,
                actionUrl: button?.url ?? null,
                ...context
            }
        });
    }

    /** Send a preformatted Telegram notification with an optional inline URL button. */
    private async sendTelegram(
        recipient: VendorRecipient,
        content: ChannelText,
        button: { label: string; url: string } | null
    ): Promise<void> {
        // Escaped HTML, never the legacy Markdown this used to ride on — the
        // catalog copy interpolates vendor-authored values, and one stray `_` in
        // a store or product name used to drop the whole notification.
        const message = toTelegramNotificationBody(content.subject, content.body);

        const result = await this.telegramService.send({
            userId: recipient.userId,
            message,
            button: button ?? undefined,
            parseMode: 'HTML'
        });

        if (!result.success) {
            throw createAppError(
                ERROR_CODES.VENDOR_NOTIFICATION_DELIVERY_FAILED,
                502,
                result.error || 'Telegram delivery failed'
            );
        }
    }

    /**
     * Send a WhatsApp notification in the vendor's language.
     *
     * Chooses the deliverable format for Meta's policy:
     * - Inside the 24h window → free-form preformatted text (+ action link)
     * - Outside the window    → the situation's approved template (catalog),
     *   sent with the matching Meta language code and an optional URL button.
     * Sent as a free system message (no billing attribution).
     */
    private async sendWhatsApp(
        recipient: VendorRecipient,
        notification: IVendorNotification,
        situation: NotificationType,
        lang: Language,
        context: RenderContext
    ): Promise<void> {
        if (!this.isWhatsAppProviderConfigured()) {
            console.log('[NotificationHandler] WhatsApp not configured; skipping delivery');
            return;
        }

        // The address comes from the connections store now, not from a `wa`
        // sub-document on the role entity. One person, one WhatsApp number,
        // whichever role this notification is for.
        const connection = await connectionService.getConnection(recipient.userId, 'whatsapp');
        if (!connection) return;

        const waPhoneId = connection.external_id;
        const to = waPhoneId.startsWith('+') ? waPhoneId : `+${waPhoneId}`;

        const withinWindow = await this.whatsappWindow.canSendFreeMessage(waPhoneId);

        let result;
        if (withinWindow) {
            // Inside the 24h window we can send free-form service messages. When the
            // situation has an action button, send an interactive CTA-URL message
            // (tappable button); otherwise fall back to plain text.
            const content = renderChannelText(situation, 'whatsapp', lang, context);
            const button = process.env.VENDOR_APP_URL
                ? renderButton(situation, lang, context, process.env.VENDOR_APP_URL)
                : null;

            if (button) {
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
            // Outside the window only approved templates are deliverable — and an in-window-only
            // situation has none yet (`VENDOR_IN_WINDOW_ONLY_SITUATIONS`). It still reached the
            // vendor in-app, by push and on their other channels; WhatsApp is skipped, honestly.
            const templateName = whatsAppTemplateName(situation);
            if (!templateName) {
                console.log(`[NotificationHandler] ${situation} has no WhatsApp template; outside the 24h window it is not sent on WhatsApp`);
                return;
            }
            const components: TemplateComponent[] = [
                {
                    type: 'body',
                    parameters: renderWhatsAppTemplateParams(situation, lang, context).map(text => ({
                        type: 'text' as const,
                        text
                    }))
                }
            ];

            const button = renderButton(situation, lang, context, process.env.VENDOR_APP_URL);
            if (button) {
                components.push({
                    type: 'button',
                    sub_type: 'url',
                    index: 0,
                    parameters: [{ type: 'text', text: button.urlSuffix }]
                });
            }

            result = await getWhatsAppMessagingService().send({
                to,
                type: 'template',
                message: {
                    type: 'template',
                    name: templateName,
                    /**
                     * ⛔ **`templateLanguage`, never `META_LANGUAGE_CODE[lang]`.** Templates are
                     * approved in English and French ONLY, so naming the recipient's own language
                     * asks Meta for a template that does not exist for `pt`, `es` or `ar`: the
                     * send is refused, the refusal is caught below and written to the row as a
                     * delivery error, and **the recipient is told nothing**. Outside the 24-hour
                     * window a template is the only way to reach them.
                     *
                     * Fixed across all four stacks in one change — the customer stack was found
                     * first and these three carried the identical line.
                     */
                    language: templateLanguage(lang),
                    components
                },
                meta: {
                    // Templates require an idempotency key; derive a stable one per notification.
                    idempotencyKey: `notif:${notification.idempotencyKey}:whatsapp`
                }
            });
        }

        if (!result.success) {
            throw createAppError(
                ERROR_CODES.VENDOR_NOTIFICATION_DELIVERY_FAILED,
                502,
                result.error?.message || 'WhatsApp delivery failed'
            );
        }
    }
}

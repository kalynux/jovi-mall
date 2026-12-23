import { AgencyNotificationRepository } from '../repositories/agency-notification.repository';
import { AgencyNotificationPreferenceRepository } from '../repositories/agency-notification-preference.repository';
import { DeliveryAgencyRepository } from '../../delivery/delivery-agency.repository';
import { MagazinRepository } from '../../magazin/repositories/magazin.repository';
import { IDeliveryAgency } from '../../delivery/delivery-agency.model';
import { AgentRepository } from '../../agents';
import { COD_CONFIG } from '../../cod/config/cod.config';
import { connectionService } from '../../channel-connections';
import { MailService } from '../../mail/mail.service';
import { TelegramNotificationService } from '../../telegram/services/telegram-notification.service';
import { getWhatsAppMessagingService } from '../../whatsapp/services/whatsapp-messaging.service';
import { WaServiceMessage } from '../../whatsapp/builders/service-message.builder';
import { WhatsappService } from '../../whatsapp/whatsapp.service';
import { TemplateComponent } from '../../whatsapp/types/whatsapp-message.types';
import { FcmPushService } from './fcm-push.service';
import {
    AgencyDeliveryChannel,
    IAgencyNotification,
    AgencyNotificationType,
    AgencyAggregateType,
    AgencyNotificationAction
} from '../models/agency-notification.model';
import { IAgencyNotificationPreference } from '../models/agency-notification-preference.model';
import {
    renderAgencyInApp,
    renderAgencyChannelText,
    renderAgencyWhatsAppTemplateParams,
    renderAgencyButton,
    agencyWhatsAppTemplateName,
    AGENT_CONTRACT_TRANSITION_LABEL,
    AGENT_CONTRACT_RESOLUTION_LABEL,
    AGENT_TERMS_PROPOSAL_RESOLUTION_LABEL
} from '../catalog/agency-notification-catalog';
import type { ContractTransition, StatusRequestState, TermsProposalState } from '../../agents';
import { ChannelText } from '../catalog/notification-catalog';
import { Language, resolveLanguage, templateLanguage } from '../catalog/notification-i18n';
import { RenderContext, toTelegramNotificationBody, toWhatsAppNotificationBody } from '../catalog/message-renderer';
import { DomainEvent } from '../../../core/events/event-bus';
import type { TeamInvitationAnsweredPayload } from '../../team/services/team-write-helpers';
import { renderTemplate } from '../catalog/message-renderer';
import { AGENCY_COD_FORCE_REASON, AGENCY_VENDOR_COD_TERMS_LINE } from '../catalog/agency-notification-catalog';
import { StoreRepository } from '../../store/repositories/store.repository';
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
import { EventLocationSpec, memberContacts, teamAudienceFor } from '../team/team-notification-fanout.service';
import { AudienceRecipient, memberCopyKey, memberSecondaryChannel, recipientLanguage } from '../team/team-notification-audience';

/**
 * Agent-driven shipment status → the agency notification situation it renders.
 *
 * Four situations rather than one with a `{{statusLabel}}` placeholder: the
 * render context is built here, BEFORE `dispatch` resolves the agency's
 * language, so a status label would inject an English word into a French or
 * Arabic body. Four keys also let each outcome read naturally.
 *
 * `in_transit` is absent by design — the domain never emits for it (see
 * AGENT_TRANSITIONS_NOTIFYING_AGENCY); this map is the second fence.
 */
const AGENT_STATUS_SITUATION: Record<string, AgencyNotificationType | undefined> = {
    picked_up: 'shipment.agent.picked_up',
    agent_delivered: 'shipment.agent.delivered',
    failed: 'shipment.agent.failed',
    returned: 'shipment.agent.returned',
};

interface DispatchParams {
    situation: AgencyNotificationType;
    prefs: IAgencyNotificationPreference;
    agencyId: string;
    aggregateType: AgencyAggregateType;
    aggregateId: string;
    idempotencyKey: string;
    context: RenderContext;
    /**
     * TEAM-ACCOUNTS-PLAN WP-9 (§ 3.4): the team topic — which staff members ALSO receive this —
     * or `null` for an owner-only situation. REQUIRED at every call site (`test:team-notify`).
     */
    topic: AgencyTeamTopic | null;
    /** Where the event happened, for the `depot` topic (see the fan-out service). */
    locations?: EventLocationSpec;
    /** The OWNER muted this situation: their copy is skipped, staff copies are not (D-3). */
    ownerMuted?: boolean;
}

/** The agency topics (`team/domain/team-notification-topics.ts`). */
type AgencyTeamTopic =
    | 'shipmentAssigned' | 'deliveryFeeProposals' | 'connectionUpdated' | 'contractUpdated'
    | 'stockRequestUpdates' | 'codDepositUpdates' | 'codLimitUpdates' | 'storageAlert'
    | 'payoutUpdates' | 'planUpdates';

/** Who one copy is delivered to — the owner, or one staff member (WP-9). */
interface AgencyRecipient {
    userId: string;
    /** A verified address to email, or null (no email delivery). */
    email: string | null;
}

/**
 * AgencyNotificationEventHandler
 *
 * Multi-channel counterpart to VendorNotificationEventHandler — same rules
 * (mandatory in-app, always-on push, at most one preference-gated secondary
 * channel, catalog-driven localized copy). See that file's doc comment for
 * the full rule set; this handler mirrors it 1:1 for agencies.
 */
export class AgencyNotificationEventHandler {
    private notificationRepo: AgencyNotificationRepository;
    private preferenceRepo: AgencyNotificationPreferenceRepository;
    private agencyRepo: DeliveryAgencyRepository;
    private magazinRepo: MagazinRepository;
    private agentRepo: AgentRepository;
    private mailService: MailService;
    private telegramService: TelegramNotificationService;
    private whatsappWindow: WhatsappService;
    private fcmPushService: FcmPushService;
    private storeRepo: StoreRepository;

    constructor() {
        this.storeRepo = new StoreRepository();
        this.notificationRepo = new AgencyNotificationRepository();
        this.preferenceRepo = new AgencyNotificationPreferenceRepository();
        this.agencyRepo = new DeliveryAgencyRepository();
        this.magazinRepo = new MagazinRepository();
        this.agentRepo = new AgentRepository();
        this.mailService = new MailService();
        this.telegramService = new TelegramNotificationService();
        this.whatsappWindow = new WhatsappService();
        this.fcmPushService = new FcmPushService();
    }

    private isWhatsAppProviderConfigured(): boolean {
        return !!(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
    }

    // ─── Event handlers ──────────────────────────────────────────────────────

    /** Handle connection.request_received event (a vendor sent this agency a request). */
    async handleConnectionRequestReceived(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, agencyId, vendorName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'connection.request_received',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.request_received:${connectionId}:agency`,
                context: { vendorName, connectionId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle connection.request_received:', error);
        }
    }

    /** Handle connection.approved event (the vendor approved/reapproved a request this agency sent). */
    async handleConnectionApproved(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, agencyId, vendorName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'connection.approved',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.approved:${connectionId}:agency:${event.occurredAt.toISOString()}`,
                context: { vendorName, connectionId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle connection.approved:', error);
        }
    }

    /** Handle connection.rejected event (the vendor rejected a request this agency sent). */
    async handleConnectionRejected(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, agencyId, vendorName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'connection.rejected',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.rejected:${connectionId}:agency:${event.occurredAt.toISOString()}`,
                context: { vendorName, connectionId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle connection.rejected:', error);
        }
    }

    /** Handle connection.reapproval_needed event (the vendor changed its policies; this agency must reapprove). */
    async handleConnectionReapprovalNeeded(event: DomainEvent): Promise<void> {
        try {
            const { connectionId, recipientRole, agencyId, vendorName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'connection.reapproval_needed',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.connectionUpdated,
                topic: 'connectionUpdated',
                aggregateType: 'connection',
                aggregateId: connectionId,
                idempotencyKey: `connection.reapproval_needed:${connectionId}:agency:${event.occurredAt.toISOString()}`,
                context: { vendorName, connectionId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle connection.reapproval_needed:', error);
        }
    }

    // ─── Agent contract handshake ────────────────────────────────────────────
    //
    // The agent↔agency relationship, NOT the vendor↔agency one above. Same
    // shape and the same `recipientRole` discriminator, but a different
    // counterparty, a different preference flag and a different deep link.

    /** An agent applied to deliver for this agency — pending its approval. */
    async handleAgentContractRequestReceived(event: DomainEvent): Promise<void> {
        try {
            const { contractId, recipientRole, agencyId, agentName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'agent_contract.request_received',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                idempotencyKey: `agent_contract.request_received:${contractId}:agency`,
                context: { agentName, contractId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle agent_contract.request_received:', error);
        }
    }

    /** An agent accepted a request this agency raised. */
    async handleAgentContractApproved(event: DomainEvent): Promise<void> {
        try {
            const { contractId, recipientRole, agencyId, agentName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'agent_contract.approved',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                idempotencyKey: `agent_contract.approved:${contractId}:agency:${event.occurredAt.toISOString()}`,
                context: { agentName, contractId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle agent_contract.approved:', error);
        }
    }

    /** An agent declined a request this agency raised. */
    async handleAgentContractRejected(event: DomainEvent): Promise<void> {
        try {
            const { contractId, recipientRole, agencyId, agentName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'agent_contract.rejected',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                idempotencyKey: `agent_contract.rejected:${contractId}:agency:${event.occurredAt.toISOString()}`,
                context: { agentName, contractId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle agent_contract.rejected:', error);
        }
    }

    // ─── Agent contract status requests ──────────────────────────────────────
    //
    // Changes to a contract that already exists, as opposed to the handshake
    // that forms one. Same `recipientRole` discriminator and `contractUpdated`
    // gate; the transition is a parameter here, so the copy takes a LOCALIZED
    // label rather than the raw enum — which is why the language is resolved
    // before dispatch rather than inside it.

    /** An agent proposed a contract change — most often asking to leave. */
    async handleAgentContractStatusRequestRaised(event: DomainEvent): Promise<void> {
        try {
            const { contractId, requestId, recipientRole, agencyId, agentName, transition } =
                event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            const lang = await this.resolveAgencyLanguage(agencyId);

            await this.dispatch({
                situation: 'agent_contract.status_request_raised',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                // Keyed on the REQUEST, not the contract: one contract can be
                // paused, reactivated and later terminated, each its own answer.
                idempotencyKey: `agent_contract.status_request_raised:${requestId}`,
                context: {
                    contractId,
                    agentName,
                    transitionLabel:
                        AGENT_CONTRACT_TRANSITION_LABEL[transition as ContractTransition][lang]
                }
            });
        } catch (error) {
            console.error(
                '[AgencyNotificationHandler] Failed to handle agent_contract.status_request_raised:',
                error
            );
        }
    }

    /** A request this agency raised was approved, declined, or cancelled by the agent. */
    async handleAgentContractStatusRequestResolved(event: DomainEvent): Promise<void> {
        try {
            const { contractId, requestId, recipientRole, agencyId, agentName, transition, state } =
                event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            const lang = await this.resolveAgencyLanguage(agencyId);

            await this.dispatch({
                situation: 'agent_contract.status_request_resolved',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                // A request resolves exactly once (the repository compare-and-set
                // on `state: 'pending'`), so the request id alone suffices.
                idempotencyKey: `agent_contract.status_request_resolved:${requestId}`,
                context: {
                    contractId,
                    agentName,
                    transitionLabel:
                        AGENT_CONTRACT_TRANSITION_LABEL[transition as ContractTransition][lang],
                    resolutionLabel:
                        AGENT_CONTRACT_RESOLUTION_LABEL[state as StatusRequestState][lang]
                }
            });
        } catch (error) {
            console.error(
                '[AgencyNotificationHandler] Failed to handle agent_contract.status_request_resolved:',
                error
            );
        }
    }

    // ─── Agent contract terms negotiation ────────────────────────────────────
    //
    // The mirror of the agent stack's trio: same discriminator, same
    // `contractUpdated` gate, and the same rule that `terms_proposed` must land
    // with "the current terms stay in force until you answer".

    /** The agent countered the terms on a pending contract; the agency answers. */
    async handleAgentContractTermsCountered(event: DomainEvent): Promise<void> {
        try {
            const { contractId, recipientRole, agencyId, agentName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'agent_contract.terms_countered',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                // Keyed on emission time: a negotiation is a sequence of counters
                // on ONE contract, so keying on the contract alone would suppress
                // every counter after the first.
                idempotencyKey: `agent_contract.terms_countered:${contractId}:agency:${event.occurredAt.toISOString()}`,
                context: { contractId, agentName }
            });
        } catch (error) {
            console.error(
                '[AgencyNotificationHandler] Failed to handle agent_contract.terms_countered:',
                error
            );
        }
    }

    /** A change proposed to a LIVE contract, awaiting this agency's answer. */
    async handleAgentContractTermsProposed(event: DomainEvent): Promise<void> {
        try {
            const { contractId, proposalId, recipientRole, agencyId, agentName } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'agent_contract.terms_proposed',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                idempotencyKey: `agent_contract.terms_proposed:${proposalId}`,
                context: { contractId, agentName }
            });
        } catch (error) {
            console.error(
                '[AgencyNotificationHandler] Failed to handle agent_contract.terms_proposed:',
                error
            );
        }
    }

    /** A proposal was accepted, declined, withdrawn or superseded. */
    async handleAgentContractTermsResolved(event: DomainEvent): Promise<void> {
        try {
            const { contractId, proposalId, recipientRole, agencyId, agentName, state } =
                event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            const lang = await this.resolveAgencyLanguage(agencyId);

            await this.dispatch({
                situation: 'agent_contract.terms_resolved',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.contractUpdated,
                topic: 'contractUpdated',
                aggregateType: 'contract',
                aggregateId: contractId,
                // A proposal resolves exactly once (repository compare-and-set on
                // `state: 'pending'`), so the proposal id alone suffices.
                idempotencyKey: `agent_contract.terms_resolved:${proposalId}`,
                context: {
                    contractId,
                    agentName,
                    resolutionLabel:
                        AGENT_TERMS_PROPOSAL_RESOLUTION_LABEL[state as TermsProposalState][lang]
                }
            });
        } catch (error) {
            console.error(
                '[AgencyNotificationHandler] Failed to handle agent_contract.terms_resolved:',
                error
            );
        }
    }

    /** Handle shipment.assigned event (a vendor dispatched an order to this agency). */
    async handleShipmentAssigned(event: DomainEvent): Promise<void> {
        try {
            const { shipmentId, agencyId, orderNumber, itemCount, codLimitForce } = event.payload;

            // 2026-10-02: a vendor's `force: true` dispatch past a COD limit. ONE
            // notification for the hand-off, keyed like shipment.assigned so it can never
            // be followed by a second "new shipment" for the same shipment.
            if (codLimitForce) {
                await this.dispatchCodLimitForced({
                    shipmentId,
                    agencyId,
                    vendorId: codLimitForce.vendorId,
                    orderNumber,
                    kind: codLimitForce.kind,
                    amount: codLimitForce.amount,
                    currency: codLimitForce.currency,
                    idempotencyKey: `shipment.assigned:${shipmentId}`
                });
                return;
            }

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'shipment.assigned',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.shipmentAssigned,
                topic: 'shipmentAssigned',
                aggregateType: 'shipment',
                aggregateId: shipmentId,
                idempotencyKey: `shipment.assigned:${shipmentId}`,
                context: { orderNumber, itemCount, shipmentId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle shipment.assigned:', error);
        }
    }

    /** Handle shipment.offer_accepted — an agent took a shipment this agency offered. */
    async handleOfferAccepted(event: DomainEvent): Promise<void> {
        try {
            const { shipmentId, agencyId, orderNumber, agentName } = event.payload;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'shipment.offer.accepted',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.shipmentAssigned,
                topic: 'shipmentAssigned',
                aggregateType: 'shipment',
                aggregateId: shipmentId,
                idempotencyKey: `shipment.offer.accepted:${shipmentId}`,
                context: { shipmentId, orderNumber: orderNumber ?? '—', agentName: agentName ?? 'The agent' }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle shipment.offer_accepted:', error);
        }
    }

    /**
     * Handle shipment.no_agent_available — nobody accepted (declined, timed out,
     * or the auto pool was exhausted). Tells the agency to assign manually. The
     * idempotency key carries the event time so a shipment that goes unfilled
     * again after a manual retry still notifies rather than being deduped away.
     */
    async handleAssignmentUnfilled(event: DomainEvent): Promise<void> {
        try {
            const { shipmentId, agencyId, orderNumber, reason, expectedCodAmount, currency } = event.payload;

            // 2026-10-02: every candidate was over their COD AMOUNT limit — the one refusal
            // the agency may force past. Sent INSTEAD of the generic "nobody accepted", and
            // keyed on the shipment alone (no timestamp): repeated auto-assign attempts on a
            // shipment still blocked for the same reason must not spam the agency.
            if (reason === 'cod_exposure_exceeded') {
                const codPrefs = await this.preferenceRepo.getByAgency(agencyId);
                await this.dispatch({
                    situation: 'shipment.assignment.cod_limit_blocked',
                    prefs: codPrefs,
                    agencyId,
                    ownerMuted: codPrefs.preferences.codLimitUpdates === false,
                    topic: 'codLimitUpdates',
                    aggregateType: 'shipment',
                    aggregateId: shipmentId,
                    idempotencyKey: `shipment.assignment.cod_limit_blocked:${shipmentId}`,
                    context: {
                        shipmentId,
                        orderNumber: orderNumber ?? '—',
                        currency: currency ?? '',
                        amountFormatted: Number(expectedCodAmount ?? 0).toLocaleString()
                    }
                });
                return;
            }

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            const at = new Date(event.occurredAt ?? Date.now()).getTime();
            await this.dispatch({
                situation: 'shipment.assignment.unfilled',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.shipmentAssigned,
                topic: 'shipmentAssigned',
                aggregateType: 'shipment',
                aggregateId: shipmentId,
                idempotencyKey: `shipment.assignment.unfilled:${shipmentId}:${at}`,
                context: { shipmentId, orderNumber: orderNumber ?? '—' }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle shipment.no_agent_available:', error);
        }
    }

    /**
     * Handle shipment.agent_status_changed — this agency's AGENT advanced one of
     * its shipments from the agent app (POST /api/agent/shipments/:id/status).
     *
     * The event is only emitted for the four transitions worth pushing (see
     * AGENT_TRANSITIONS_NOTIFYING_AGENCY in shipment.service.ts — `in_transit` is
     * excluded as a routine progress ping); the map below is defence in depth, so
     * an unmapped status returns rather than throwing on a missing situation.
     *
     * Like handleAssignmentUnfilled, the idempotency key carries the event time:
     * a shipment can legitimately fail twice (failed → in_transit → failed), and
     * a shipment-only key would dedup the second failure into silence.
     */
    async handleAgentStatusChanged(event: DomainEvent): Promise<void> {
        try {
            const { shipmentId, agencyId, agentId, orderNumber, status, reason, note } = event.payload;

            const situation = AGENT_STATUS_SITUATION[status as string];
            if (!situation) return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            // The agent's own words, appended after a dash rather than woven into
            // the sentence: it is raw agent text and is NOT localized, so it must
            // not sit mid-clause in a French or Arabic body. Empty when none was
            // given — the full record is on the shipment's `deliveryFailures`.
            const detail = note || reason || null;

            const at = new Date(event.occurredAt ?? Date.now()).getTime();
            await this.dispatch({
                situation,
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.shipmentAssigned,
                topic: 'shipmentAssigned',
                aggregateType: 'shipment',
                aggregateId: shipmentId,
                idempotencyKey: `${situation}:${shipmentId}:${at}`,
                context: {
                    shipmentId,
                    orderNumber: orderNumber ?? '—',
                    agentName: await this.resolveAgentName(agentId),
                    reasonSuffix: detail ? ` — ${detail}` : ''
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle shipment.agent_status_changed:', error);
        }
    }

    /** Handle payout.requested event (fires for both vendor and agency payouts). */
    async handlePayoutRequested(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'payout.requested',
                prefs,
                agencyId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                idempotencyKey: `payout.requested:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle payout.requested:', error);
        }
    }

    /** Handle payout.paid event (fires for both vendor and agency payouts). */
    async handlePayoutPaid(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'payout.paid',
                prefs,
                agencyId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                idempotencyKey: `payout.paid:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle payout.paid:', error);
        }
    }

    /** Handle payout.rejected event (fires for both vendor and agency payouts). */
    async handlePayoutRejected(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'payout.rejected',
                prefs,
                agencyId: ownerId,
                ownerMuted: !prefs.preferences.payoutUpdates,
                topic: 'payoutUpdates',
                aggregateType: 'payout',
                aggregateId: payoutRequestId,
                idempotencyKey: `payout.rejected:${payoutRequestId}`,
                context: { currency, amountFormatted: Number(amount).toLocaleString(), ticketId }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle payout.rejected:', error);
        }
    }

    /**
     * ⭐ **The gateway did not complete the transfer — and nothing consumed this event on any
     * of the three stacks until now.**
     *
     * It is the worst of the four payout outcomes to miss, because it is the only one where
     * silence freezes money. A *rejected* payout returns the amount to the available balance;
     * this leaves it held in `requested_balance`, so the agency cannot request again (one open
     * request per owner) and an administrator must retry the send or reject it.
     * `payout-request.service.ts` says so in its own ticket note: *"The funds remain held —
     * retry the transfer or reject the request to return them."*
     *
     * ⚠ **`reason` is on the payload and deliberately NOT relayed.** It is the gateway's own
     * text and can name the payment provider and its internal codes. It is already noted on
     * the ticket for whoever retries, and `ticketId` below is what sends the agency there.
     */
    async handlePayoutTransferFailed(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, amount, currency, payoutRequestId, ticketId } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'payout.transfer_failed',
                prefs,
                agencyId: ownerId,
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
            console.error('[AgencyNotificationHandler] Failed to handle payout.transfer_failed:', error);
        }
    }

    /**
     * Handle cod.deposit.declared — one of this agency's agents says they handed
     * cash over, and the agency now has DEPOSIT_CONFIRM_DEADLINE_DAYS to confirm
     * or reject it before a `deposit_not_confirmed` flag freezes their reserve
     * releases.
     *
     * Only the 'agency' recipient: a platform-bound declaration is the admin's to
     * answer, and telling the agency to review something they cannot act on would
     * be worse than saying nothing.
     */
    async handleCodDepositDeclared(event: DomainEvent): Promise<void> {
        try {
            const { depositId, agencyId, agentId, amount, currency, recipient } = event.payload;
            if (recipient !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'cod.deposit.declared',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.codDepositUpdates,
                topic: 'codDepositUpdates',
                aggregateType: 'deposit',
                aggregateId: depositId,
                idempotencyKey: `cod.deposit.declared:${depositId}`,
                context: {
                    depositId,
                    agentName: await this.resolveAgentName(agentId),
                    currency,
                    amountFormatted: Number(amount).toLocaleString(),
                    deadlineDays: COD_CONFIG.DEPOSIT_CONFIRM_DEADLINE_DAYS
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle cod.deposit.declared:', error);
        }
    }

    /**
     * Handle cod.deposit.recorded — but ONLY the direct-to-platform case.
     *
     * The agency route is the agency's own action, so telling them about it would
     * be pure echo. A platform payment is different: the agency's liability fell
     * and its collections settled without it doing anything, so silence would
     * look like its books had drifted.
     *
     * This event is shared with the agent consumer, which handles the rest — the
     * same pattern the connection.* events already use.
     */
    async handleCodDepositRecorded(event: DomainEvent): Promise<void> {
        try {
            const { depositId, agencyId, agentId, amount, currency, recipient } = event.payload;
            if (recipient !== 'platform') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'cod.deposit.direct_to_platform',
                prefs,
                agencyId,
                ownerMuted: !prefs.preferences.codDepositUpdates,
                topic: 'codDepositUpdates',
                aggregateType: 'deposit',
                aggregateId: depositId,
                idempotencyKey: `cod.deposit.direct_to_platform:${depositId}`,
                context: {
                    depositId,
                    agentName: await this.resolveAgentName(agentId),
                    currency,
                    amountFormatted: Number(amount).toLocaleString()
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle cod.deposit.recorded:', error);
        }
    }

    /**
     * Handle plan.expiring — this agency's subscription plan crosses into its
     * notice window. Owner-typed event shared across roles; only the agency case
     * is ours. Idempotent on the plan's expiry date.
     */
    async handlePlanExpiring(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, planCode, expiresAt, daysUntilExpiry } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'plan.expiring',
                prefs,
                agencyId: ownerId,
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
            console.error('[AgencyNotificationHandler] Failed to handle plan.expiring:', error);
        }
    }

    /** Handle plan.expired — this agency's plan lapsed (handed over or downgraded). */
    async handlePlanExpired(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, expiredPlanCode, newPlanCode } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'plan.expired',
                prefs,
                agencyId: ownerId,
                ownerMuted: prefs.preferences.planUpdates === false,
                topic: 'planUpdates',
                aggregateType: 'plan',
                aggregateId: ownerId,
                idempotencyKey: `plan.expired:${ownerId}:${expiredPlanCode}:${event.occurredAt.toISOString().slice(0, 10)}`,
                context: { expiredPlanCode, newPlanCode }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle plan.expired:', error);
        }
    }

    /**
     * Handle agency.shipment_cap.exceeded — this agency is at/over its plan's
     * unterminated-shipment SOFT cap. Deliveries are never blocked; this is a
     * monitoring nudge. The cap sweep already debounces (once per crossing), and
     * the idempotency key dedups a same-day re-alert.
     */
    async handleShipmentCapExceeded(event: DomainEvent): Promise<void> {
        try {
            const { agencyId, planCode, cap, current } = event.payload;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation: 'shipment.cap.exceeded',
                prefs,
                agencyId,
                ownerMuted: prefs.preferences.planUpdates === false,
                topic: 'planUpdates',
                aggregateType: 'plan',
                aggregateId: agencyId,
                idempotencyKey: `shipment.cap.exceeded:${agencyId}:${event.occurredAt.toISOString().slice(0, 10)}`,
                context: { planCode, cap, current }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle agency.shipment_cap.exceeded:', error);
        }
    }

    /**
     * Handle agency.storage.alert — this agency's media storage crossed a usage
     * threshold (80/90/100%). Fired by the file-cleanup sweep; the idempotency key
     * (agency + threshold + month) bounds re-alerts to once per month per band.
     */
    async handleStorageAlert(event: DomainEvent): Promise<void> {
        try {
            const { ownerType, ownerId, usageBytes, limitBytes, percentUsed, threshold, idempotencyKey } = event.payload;
            if (ownerType !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(ownerId);

            await this.dispatch({
                situation: 'storage.alert',
                prefs,
                agencyId: ownerId,
                ownerMuted: prefs.preferences.storageAlert === false, // opted out (default on)
                topic: 'storageAlert',
                aggregateType: 'storage',
                aggregateId: ownerId,
                idempotencyKey: idempotencyKey ?? `agency.storage.alert:${ownerId}:${threshold}`,
                context: {
                    percentUsed,
                    usageFormatted: this.formatBytes(usageBytes),
                    limitFormatted: this.formatBytes(limitBytes),
                    threshold
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle agency.storage.alert:', error);
        }
    }

    // ─── Stock adjustment on a warehoused SKU ────────────────────────────────

    /**
     * The three stock-request situations, from the agency's side.
     *
     * One implementation for all three: only the situation string differs, and the
     * `handle*` wrappers exist because the event bus subscribes per event name.
     *
     * Gated on `stockRequestUpdates`, NOT `storageAlert` — the latter is the
     * media-file quota and shares only the word "storage". Note that opting out
     * silences the push, not the obligation: a vendor's request still sits in the
     * inbox awaiting an answer.
     *
     * `idempotencyKey` needs no timestamp: a request resolves exactly once, enforced
     * by the repository's compare-and-set on `status: 'pending'`.
     */
    private async handleStockRequestSituation(
        situation: 'storage.stock_request.received' | 'storage.stock_request.approved' | 'storage.stock_request.rejected',
        event: DomainEvent,
    ): Promise<void> {
        try {
            const {
                requestId, recipientRole, agencyId, vendorName,
                productTitle, sku, quantityBefore, requestedQuantity, productId,
            } = event.payload;
            if (recipientRole !== 'agency') return;

            const prefs = await this.preferenceRepo.getByAgency(agencyId);

            await this.dispatch({
                situation,
                prefs,
                agencyId,
                ownerMuted: prefs.preferences.stockRequestUpdates === false,
                topic: 'stockRequestUpdates',
                // The depots holding a shelf of this product (a warehouse clerk's scope, Q-3).
                locations: { agencyProduct: productId },
                aggregateType: 'stock_request',
                aggregateId: requestId,
                idempotencyKey: `${situation}:${requestId}:agency`,
                context: { requestId, vendorName, productTitle, sku, quantityBefore, requestedQuantity }
            });
        } catch (error) {
            console.error(`[AgencyNotificationHandler] Failed to handle ${situation}:`, error);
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

    /** Human-readable byte size (B/KB/MB/GB). */
    private formatBytes(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }

    /**
     * The agent's display name, or a neutral fallback. Never throws: a missing
     * agent must not cost the agency a notification about real money.
     */
    private async resolveAgentName(agentId: string): Promise<string> {
        try {
            const agent = await this.agentRepo.findById(agentId);
            return agent?.name ?? 'An agent';
        } catch {
            return 'An agent';
        }
    }

    /**
     * The agency's language, for copy a handler has to localize BEFORE handing it
     * to `dispatch` — which resolves the language again for the template itself.
     * The double read is deliberate: a caller-substituted label has to be in the
     * same language the template will be rendered in, and `resolveLanguage`
     * falling back to the default keeps the two consistent even when the agency
     * cannot be loaded.
     */
    private async resolveAgencyLanguage(agencyId: string): Promise<Language> {
        return resolveLanguage(await this.agencyRepo.findById(agencyId));
    }

    // ─── COD limits + delivery-fee proposals (2026-10-02) ────────────────────

    /**
     * Shared by `shipment.cod_limit_forced` (change-agency onto an already-dispatched
     * shipment) and the forced branch of `shipment.assigned`. Keyed on the shipment AND the
     * emission time: one shipment can be forced past a limit more than once (two items moved
     * onto it), and each is a new cash commitment.
     */
    async handleCodLimitForced(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.agencyId) return;
            await this.dispatchCodLimitForced({
                shipmentId: p.shipmentId,
                agencyId: p.agencyId,
                vendorId: p.vendorId,
                orderNumber: p.orderNumber,
                kind: p.kind,
                amount: p.amount,
                currency: p.currency,
                idempotencyKey: `shipment.cod_limit.forced:${p.shipmentId}:${new Date(event.occurredAt ?? Date.now()).getTime()}`
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle shipment.cod_limit_forced:', error);
        }
    }

    private async dispatchCodLimitForced(args: {
        shipmentId: string;
        agencyId: string;
        vendorId?: string;
        orderNumber?: string | null;
        kind?: string;
        amount?: number;
        currency?: string | null;
        idempotencyKey: string;
    }): Promise<void> {
        const prefs = await this.preferenceRepo.getByAgency(args.agencyId);
        const lang = await this.resolveAgencyLanguage(args.agencyId);
        await this.dispatch({
            situation: 'shipment.cod_limit.forced',
            prefs,
            agencyId: args.agencyId,
            ownerMuted: prefs.preferences.codLimitUpdates === false,
            topic: 'codLimitUpdates',
            aggregateType: 'shipment',
            aggregateId: args.shipmentId,
            idempotencyKey: args.idempotencyKey,
            context: {
                shipmentId: args.shipmentId,
                orderNumber: args.orderNumber ?? '—',
                vendorName: await this.resolveVendorName(args.vendorId, lang),
                currency: args.currency ?? '',
                amountFormatted: Number(args.amount ?? 0).toLocaleString(),
                limitReason: ((AGENCY_COD_FORCE_REASON as any)[args.kind ?? ''] ?? AGENCY_COD_FORCE_REASON.agency_limit)[lang]
            }
        });
    }

    /** `vendor.cod_terms_changed` — fanned out per ACTIVE connection by CodLimitsService. */
    async handleVendorCodTermsChanged(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.agencyId || !p?.connectionId) return;
            const prefs = await this.preferenceRepo.getByAgency(p.agencyId);
            const lang = await this.resolveAgencyLanguage(p.agencyId);
            const line = p.codEnabled === false
                ? AGENCY_VENDOR_COD_TERMS_LINE.disabled[lang]
                : p.maxCashPerAgency === null || p.maxCashPerAgency === undefined
                    ? AGENCY_VENDOR_COD_TERMS_LINE.noCap[lang]
                    : renderTemplate(AGENCY_VENDOR_COD_TERMS_LINE.cap[lang], {
                        currency: p.currency ?? '',
                        capFormatted: Number(p.maxCashPerAgency).toLocaleString()
                    });
            await this.dispatch({
                situation: 'connection.cod_terms_changed',
                prefs,
                agencyId: p.agencyId,
                ownerMuted: prefs.preferences.codLimitUpdates === false,
                topic: 'codLimitUpdates',
                aggregateType: 'connection',
                aggregateId: p.connectionId,
                idempotencyKey: `connection.cod_terms_changed:${p.connectionId}:${new Date(event.occurredAt ?? Date.now()).getTime()}`,
                context: {
                    connectionId: p.connectionId,
                    vendorName: p.vendorName || (await this.resolveVendorName(p.vendorId, lang)),
                    termsLine: line
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle vendor.cod_terms_changed:', error);
        }
    }

    /** `agency.cod_limit_changed` — an administrator pinned or released this agency's limit. */
    async handleCodLimitChanged(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.agencyId) return;
            const prefs = await this.preferenceRepo.getByAgency(p.agencyId);
            const situation = p.pinned ? 'cod.limit.pinned' : 'cod.limit.released';
            await this.dispatch({
                situation,
                prefs,
                agencyId: p.agencyId,
                ownerMuted: prefs.preferences.codLimitUpdates === false,
                topic: 'codLimitUpdates',
                aggregateType: 'cod_limit',
                aggregateId: p.agencyId,
                idempotencyKey: `${situation}:${p.agencyId}:${new Date(event.occurredAt ?? Date.now()).getTime()}`,
                context: {
                    currency: p.currency ?? '',
                    limitFormatted: Number(p.limit ?? 0).toLocaleString(),
                    defaultFormatted: Number(p.defaultLimit ?? 0).toLocaleString()
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle agency.cod_limit_changed:', error);
        }
    }

    /**
     * `delivery_fee_proposal.created` — an AGENT's proposal, or (2026-10-14) a PAYER's proposal
     * the agency must answer. The agency's own proposal is echo.
     */
    async handleDeliveryFeeProposalCreated(event: DomainEvent): Promise<void> {
        if (event.payload?.origin === 'payer') {
            await this.feeProposalSituation(event, 'delivery_fee_proposal.payer_proposed');
            return;
        }
        if (event.payload?.proposedByRole !== 'agent') return;
        await this.feeProposalSituation(event, 'delivery_fee_proposal.agent_proposed');
    }

    /** `delivery_fee_proposal.edited` — when the AGENT or a PAYER edited (the agency's own edit is echo). */
    async handleDeliveryFeeProposalEdited(event: DomainEvent): Promise<void> {
        const by = editedByRoleOf(event.payload);
        if (by === 'vendor' || by === 'customer') {
            await this.feeProposalSituation(event, 'delivery_fee_proposal.payer_edited');
            return;
        }
        if (by !== 'agent') return;
        await this.feeProposalSituation(event, 'delivery_fee_proposal.agent_edited');
    }

    /** `delivery_fee_proposal.withdrawn` — only a PAYER taking their own proposal back (2026-10-14). */
    async handleDeliveryFeeProposalWithdrawn(event: DomainEvent): Promise<void> {
        const p = event.payload;
        if (p?.origin !== 'payer' || (p.withdrawnBy !== 'vendor' && p.withdrawnBy !== 'customer')) return;
        await this.feeProposalSituation(event, 'delivery_fee_proposal.payer_withdrawn');
    }

    /**
     * The answer — the agency hears it whoever proposed. Since ADR-A11 the answer may be the
     * CUSTOMER's (customer-paid delivery): the copy then names the customer. Two answers are not
     * the agency's news and stay silent: a decrease the system applied directly (the agency's own
     * action, confirmed by its response), and a change-agency difference (the agency is paid the
     * new fee whoever covers it).
     */
    async handleDeliveryFeeProposalApproved(event: DomainEvent): Promise<void> {
        // A PAYER's proposal: the agency (or its agent) answered it — echo — except when it
        // closes on the customer's top-up, which is what unblocks the pickup (2026-10-14).
        if (event.payload?.origin === 'payer') {
            if (event.payload?.topupPaid) await this.feeProposalSituation(event, 'delivery_fee_proposal.payer_paid');
            return;
        }
        if (event.payload?.respondedByRole === 'system' || event.payload?.origin === 'change_agency') return;
        await this.feeProposalSituation(event, 'delivery_fee_proposal.approved');
    }

    async handleDeliveryFeeProposalRejected(event: DomainEvent): Promise<void> {
        // A payer proposal is rejected by the agency side itself — its own answer.
        if (event.payload?.origin === 'change_agency' || event.payload?.origin === 'payer') return;
        await this.feeProposalSituation(event, 'delivery_fee_proposal.rejected');
    }

    /** `combined_delivery_request.created` (ADR-A11 D-8) — a customer asks for one price. */
    async handleCombinedDeliveryRequestCreated(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.agencyId || !p?.firstShipmentId) return;
            const prefs = await this.preferenceRepo.getByAgency(p.agencyId);
            await this.dispatch({
                situation: 'combined_delivery_request.received',
                prefs,
                agencyId: p.agencyId,
                ownerMuted: prefs.preferences.deliveryFeeProposals === false,
                topic: 'deliveryFeeProposals',
                aggregateType: 'shipment',
                aggregateId: p.firstShipmentId,
                idempotencyKey: `combined_delivery_request.received:${p.requestId}`,
                context: {
                    shipmentId: p.firstShipmentId,
                    parcelCount: String(p.parcelCount ?? ''),
                    currency: p.currency ?? '',
                    totalFeeFormatted: Number(p.totalFee ?? 0).toLocaleString()
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle combined_delivery_request.created:', error);
        }
    }

    private async feeProposalSituation(
        event: DomainEvent,
        situation:
            | 'delivery_fee_proposal.approved'
            | 'delivery_fee_proposal.rejected'
            | 'delivery_fee_proposal.agent_proposed'
            | 'delivery_fee_proposal.agent_edited'
            | 'delivery_fee_proposal.payer_proposed'
            | 'delivery_fee_proposal.payer_edited'
            | 'delivery_fee_proposal.payer_withdrawn'
            | 'delivery_fee_proposal.payer_paid'
    ): Promise<void> {
        try {
            const p = event.payload;
            if (!p?.agencyId || !p?.shipmentId) return;
            const prefs = await this.preferenceRepo.getByAgency(p.agencyId);
            const lang = await this.resolveAgencyLanguage(p.agencyId);
            const at = new Date(event.occurredAt ?? Date.now()).getTime();
            await this.dispatch({
                situation,
                prefs,
                agencyId: p.agencyId,
                ownerMuted: prefs.preferences.deliveryFeeProposals === false,
                topic: 'deliveryFeeProposals',
                aggregateType: 'shipment',
                aggregateId: p.shipmentId,
                idempotencyKey: situation === 'delivery_fee_proposal.agent_edited' || situation === 'delivery_fee_proposal.payer_edited'
                    ? `${situation}:${p.proposalId}:${at}`
                    : `${situation}:${p.proposalId}`,
                context: {
                    shipmentId: p.shipmentId,
                    orderNumber: (await this.orderNumberOf(p)) ?? '—',
                    // ADR-A11: the answer to a customer-paid change is the CUSTOMER's.
                    vendorName: p.respondedByRole === 'customer'
                        ? ({ en: 'The customer', fr: 'Le client', pt: 'O cliente', es: 'El cliente', ar: 'العميل' } as Record<Language, string>)[lang]
                        : await this.resolveVendorName(p.vendorId, lang),
                    agentName: p.proposedByAgentId ? await this.resolveAgentName(p.proposedByAgentId) : 'An agent',
                    // 2026-10-14: who proposed, when the payer did — the vendor's store, or the customer.
                    payerName: p.proposedByRole === 'customer'
                        ? ({ en: 'The customer', fr: 'Le client', pt: 'O cliente', es: 'El cliente', ar: 'العميل' } as Record<Language, string>)[lang]
                        : await this.resolveVendorName(p.vendorId, lang),
                    currency: p.currency ?? '',
                    proposedFeeFormatted: Number(p.proposedFee ?? 0).toLocaleString(),
                    feeBeforeFormatted: Number(p.feeBefore ?? 0).toLocaleString(),
                    previousFeeFormatted: Number(previousProposedFeeOf(p) ?? 0).toLocaleString()
                }
            });
        } catch (error) {
            console.error(`[AgencyNotificationHandler] Failed to handle ${situation}:`, error);
        }
    }

    /** The vendor's store name, or a localized neutral fallback. Never throws. */
    private async resolveVendorName(vendorId: string | undefined, lang: Language): Promise<string> {
        const fallback: Record<Language, string> = {
            en: 'The vendor', fr: 'Le vendeur', pt: 'O vendedor', es: 'El vendedor', ar: 'البائع'
        };
        if (!vendorId) return fallback[lang];
        try {
            return (await this.storeRepo.findNameByVendorId(String(vendorId))) || fallback[lang];
        } catch {
            return fallback[lang];
        }
    }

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

    // ─── Role closure (ADR-A10) ───────────────────────────────────────────────

    /**
     * `role_closure.requested` with `role: 'agency'` → ask the agency to confirm closing its
     * account. **Deliberately NOT gated by any preference** — a closure request that a setting
     * could silence would expire unseen.
     */
    async handleRoleClosureRequested(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as RoleClosureRequestedPayload;
            if (p?.role !== 'agency' || !p.roleEntityId || !p.requestId) return;

            const prefs = await this.preferenceRepo.getByAgency(p.roleEntityId);
            const agency = await this.agencyRepo.findById(p.roleEntityId);
            const lang = resolveLanguage(agency);

            await this.dispatch({
                situation: 'account.closure_requested',
                prefs,
                agencyId: p.roleEntityId,
                // OWNER-ONLY (§ 3.4): an account message — only the owner can confirm a closure.
                topic: null,
                aggregateType: 'account',
                aggregateId: p.requestId,
                idempotencyKey: `account.closure_requested:${p.requestId}:${occurredAtIso(event.occurredAt)}`,
                context: {
                    requestId: p.requestId,
                    reason: closureReasonParam(p.reason, lang),
                    expiresAt: closureDeadlineParam(p.expiresAt, agency?.timezone, lang)
                }
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle role_closure.requested:', error);
        }
    }

    /**
     * `role_closure.relationships_ended` → the agency is the COUNTERPARTY when an agent
     * (`contracts`, gated by `contractUpdated`) or a vendor (`connections`, gated by
     * `connectionUpdated`) closed. When the AGENCY itself closed, it is not told here.
     */
    async handleRoleClosureRelationshipsEnded(event: DomainEvent): Promise<void> {
        try {
            const p = event.payload as RoleClosureRelationshipsEndedPayload;
            const at = occurredAtIso(event.occurredAt);

            if (p?.closingRole === 'agent') {
                for (const c of p.contracts ?? []) {
                    try {
                        if (!c?.agencyId || !c.contractId) continue;
                        const prefs = await this.preferenceRepo.getByAgency(c.agencyId);
                        const lang = await this.resolveAgencyLanguage(c.agencyId);

                        await this.dispatch({
                            situation: 'agent_contract.ended_by_closure',
                            prefs,
                            agencyId: c.agencyId,
                            ownerMuted: !prefs.preferences.contractUpdated,
                            topic: 'contractUpdated',
                            aggregateType: 'contract',
                            aggregateId: c.contractId,
                            idempotencyKey: `agent_contract.ended_by_closure:${c.contractId}:${at}`,
                            context: {
                                agentName: closingPartyName(p.closingName, 'agent', lang),
                                contractId: c.contractId
                            }
                        });
                    } catch (error) {
                        // One recipient's failure must not cost the others their notice.
                        console.error('[AgencyNotificationHandler] Failed to notify agent_contract.ended_by_closure:', error);
                    }
                }
            } else if (p?.closingRole === 'vendor') {
                for (const c of p.connections ?? []) {
                    try {
                        if (!c?.agencyId || !c.connectionId) continue;
                        const prefs = await this.preferenceRepo.getByAgency(c.agencyId);
                        const lang = await this.resolveAgencyLanguage(c.agencyId);

                        await this.dispatch({
                            situation: 'connection.ended_by_closure',
                            prefs,
                            agencyId: c.agencyId,
                            ownerMuted: !prefs.preferences.connectionUpdated,
                            topic: 'connectionUpdated',
                            aggregateType: 'connection',
                            aggregateId: c.connectionId,
                            idempotencyKey: `connection.ended_by_closure:${c.connectionId}:${at}`,
                            context: {
                                vendorName: closingPartyName(p.closingName, 'vendor', lang),
                                connectionId: c.connectionId
                            }
                        });
                    } catch (error) {
                        console.error('[AgencyNotificationHandler] Failed to notify connection.ended_by_closure:', error);
                    }
                }
            }
        } catch (error) {
            console.error('[AgencyNotificationHandler] Failed to handle role_closure.relationships_ended:', error);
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
            if (p?.businessType !== 'agency' || !p.businessId || !p.memberId) return;
            const situation = event.eventType === 'team.invitation_declined' ? 'team.invitation_declined' : 'team.invitation_accepted';

            const prefs = await this.preferenceRepo.getByAgency(p.businessId);
            await this.dispatch({
                situation,
                prefs,
                agencyId: p.businessId,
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
            console.error('[AgencyNotificationHandler] Failed to handle team invitation answer:', error);
        }
    }

    // ─── Dispatch + delivery ─────────────────────────────────────────────────

    /**
     * TEAM-ACCOUNTS-PLAN WP-9: the OWNER's delivery is unchanged (skipped only when the owner
     * muted the situation, exactly as the early returns used to); then the team copies.
     */
    private async dispatch(params: DispatchParams): Promise<void> {
        const agency = await this.agencyRepo.findById(params.agencyId);
        const lang = resolveLanguage(agency);

        if (!params.ownerMuted) {
            await this.deliverToOwner(params, agency, lang);
        }

        if (agency) {
            await this.fanOutToTeam(params, agency, lang);
        }
    }

    /**
     * Copy one notification to every staff member of the agency who receives its topic (§ 3.4;
     * rules in `team/team-notification-audience.ts`). Never throws; one member's failure costs
     * the others nothing. Same three deliveries as the vendor stack: an in-app copy
     * (`recipientMemberId`), a push to the member's AGENCY-app devices, and — if they opted in —
     * the agency's secondary channel at their own address, in their own language.
     */
    private async fanOutToTeam(params: DispatchParams, agency: IDeliveryAgency, businessLang: Language): Promise<void> {
        if (params.topic === null) return;
        let recipients: AudienceRecipient[];
        try {
            recipients = await teamAudienceFor({
                businessType: 'agency',
                businessId: params.agencyId,
                topic: params.topic,
                locations: params.locations,
                excludeUserIds: [agency.user_id?.toString()],
            });
        } catch (error) {
            console.error('[AgencyNotificationHandler] team audience lookup failed:', error);
            return;
        }

        for (const member of recipients) {
            try {
                await this.deliverToMember(params, agency, businessLang, member);
            } catch (error) {
                console.error(`[AgencyNotificationHandler] team copy for member ${member.memberId} failed:`, error);
            }
        }
    }

    private async deliverToMember(
        params: DispatchParams,
        agency: IDeliveryAgency,
        businessLang: Language,
        member: AudienceRecipient
    ): Promise<void> {
        const lang = recipientLanguage(member.language, businessLang);
        const contacts = member.optIn ? await memberContacts(member.userId) : null;
        // Q-6 / § 7: the AGENCY's channel (the owner's preference row, read only), at the
        // member's own address, and only when they opted in.
        const channel = contacts ? memberSecondaryChannel(member.optIn, params.prefs, contacts.channels) : null;
        const deliveredVia: AgencyDeliveryChannel[] = channel ? ['in-app', channel] : ['in-app'];

        const inApp = renderAgencyInApp(params.situation, lang, params.context);
        const action = this.resolveAction(params.situation, lang, params.context);

        const copy = await this.notificationRepo.createIfNotExists({
            agencyId: params.agencyId,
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
            agency,
            params.context,
            { userId: member.userId, email: channel === 'email' ? contacts?.email ?? null : null }
        );
    }

    /** The owner's copy — today's delivery, byte for byte. */
    private async deliverToOwner(params: DispatchParams, agency: IDeliveryAgency | null, lang: Language): Promise<void> {
        const deliveredVia: AgencyDeliveryChannel[] = agency
            ? await this.determineDeliveryChannels(agency, params.prefs)
            : ['in-app'];

        const inApp = renderAgencyInApp(params.situation, lang, params.context);
        const action = this.resolveAction(params.situation, lang, params.context);

        const notification = await this.notificationRepo.createIfNotExists({
            agencyId: params.agencyId,
            type: params.situation,
            title: inApp.title,
            message: inApp.message,
            aggregateType: params.aggregateType,
            aggregateId: params.aggregateId,
            action: action ?? undefined,
            deliveredVia,
            idempotencyKey: params.idempotencyKey
        });

        if (agency) {
            await this.deliverPush(notification, params.situation, inApp, action, agency.user_id.toString());
            await this.deliverToSecondaryChannels(
                notification, deliveredVia, params.situation, lang, agency, params.context,
                // The owner: their own user, and the agency profile's email when verified.
                { userId: agency.user_id.toString(), email: agency.email_verified && agency.email ? agency.email : null }
            );
        }
    }

    private async deliverPush(
        notification: IAgencyNotification,
        situation: AgencyNotificationType,
        inApp: { title: string; message: string },
        action: AgencyNotificationAction | null,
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
            // O-2: a business alert rings in the AGENCY app only (plus legacy devices that never
            // named their app).
            }, { app: 'agency' });

            if (targeted > 0) {
                await this.notificationRepo.addDeliveredChannel(notification._id as any, 'push');
            }
        } catch (error: any) {
            const message = error?.message || String(error);
            console.error('[AgencyNotificationHandler] push delivery failed:', message);
            try {
                await this.notificationRepo.recordDeliveryError(notification._id as any, 'push', message);
            } catch (recordErr) {
                console.error('[AgencyNotificationHandler] Failed to record push delivery error:', recordErr);
            }
        }
    }

    /**
     * Determine delivery channels based on preferences and live verification.
     * Same rules as VendorNotificationEventHandler.determineDeliveryChannels.
     */
    private async determineDeliveryChannels(
        agency: IDeliveryAgency,
        prefs: IAgencyNotificationPreference
    ): Promise<AgencyDeliveryChannel[]> {
        const channels: AgencyDeliveryChannel[] = ['in-app'];

        // Both channels resolved in ONE query, then reused by the branches
        // below. Telegram is no longer gated on a second `isActive` flag:
        // muting is `telegramEnabled` alone, exactly as WhatsApp already
        // worked. See connections/services/connection.service.ts.
        const connections = await connectionService.getConnectionMap(agency.user_id);

        if (prefs.telegramEnabled && connections.telegram) {
            channels.push('telegram');
            return channels;
        }

        if (prefs.emailEnabled && agency.email_verified) {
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
        notification: IAgencyNotification,
        channels: AgencyDeliveryChannel[],
        situation: AgencyNotificationType,
        lang: Language,
        agency: IDeliveryAgency,
        context: RenderContext,
        /** WHO receives it — the owner, or one staff member at their own address (WP-9). */
        recipient: AgencyRecipient
    ): Promise<void> {
        const button = this.resolveButton(situation, lang, context);

        if (channels.includes('telegram')) {
            const content = renderAgencyChannelText(situation, 'telegram', lang, context);
            await this.attemptDelivery(notification, 'telegram', () =>
                this.sendTelegram(recipient, content, button)
            );
        }

        if (channels.includes('email')) {
            const content = renderAgencyChannelText(situation, 'email', lang, context);
            await this.attemptDelivery(notification, 'email', () =>
                this.sendEmail(recipient, agency, content, button, context)
            );
        }

        if (channels.includes('whatsapp')) {
            await this.attemptDelivery(notification, 'whatsapp', () =>
                this.sendWhatsApp(recipient, notification, situation, lang, context)
            );
        }
    }

    private resolveButton(
        situation: AgencyNotificationType,
        lang: Language,
        context: RenderContext
    ): { label: string; url: string } | null {
        const baseUrl = process.env.AGENCY_APP_URL;
        if (!baseUrl) return null;

        const button = renderAgencyButton(situation, lang, context, baseUrl);
        return button ? { label: button.label, url: button.url } : null;
    }

    private resolveAction(
        situation: AgencyNotificationType,
        lang: Language,
        context: RenderContext
    ): AgencyNotificationAction | null {
        const baseUrl = process.env.AGENCY_APP_URL;
        const button = renderAgencyButton(situation, lang, context, baseUrl);
        if (!button) return null;

        return {
            label: button.label,
            path: button.urlSuffix,
            url: baseUrl ? button.url : undefined
        };
    }

    private async attemptDelivery(
        notification: IAgencyNotification,
        channel: AgencyDeliveryChannel,
        send: () => Promise<void>
    ): Promise<void> {
        try {
            await send();
        } catch (error: any) {
            const message = error?.message || String(error);
            console.error(`[AgencyNotificationHandler] ${channel} delivery failed:`, message);
            try {
                await this.notificationRepo.recordDeliveryError(notification._id as any, channel, message);
            } catch (recordErr) {
                console.error('[AgencyNotificationHandler] Failed to record delivery error:', recordErr);
            }
        }
    }

    /** Send a preformatted email notification with an optional CTA button. */
    private async sendEmail(
        recipient: AgencyRecipient,
        agency: IDeliveryAgency,
        content: ChannelText,
        button: { label: string; url: string } | null,
        context: RenderContext
    ): Promise<void> {
        // The owner's address is the agency profile's VERIFIED email; a member's is their own
        // login email. `null` = nothing to send to (the owner's unverified case, as before).
        if (!recipient.email) return;

        // Business name lives on the Magazin (source of truth).
        const agencyName = (await this.magazinRepo.findNameByAgencyId(agency._id.toString())) ?? agency.display_name ?? '';

        await this.mailService.send({
            to: recipient.email,
            subject: content.subject,
            template: 'agency-notification',
            type: 'SYSTEM',
            variables: {
                agencyName,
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
        recipient: AgencyRecipient,
        content: ChannelText,
        button: { label: string; url: string } | null
    ): Promise<void> {
        // Escaped HTML, never the legacy Markdown this used to ride on — see
        // toTelegramNotificationBody for the failure it closes.
        const message = toTelegramNotificationBody(content.subject, content.body);

        const result = await this.telegramService.send({
            userId: recipient.userId,
            message,
            button: button ?? undefined,
            parseMode: 'HTML'
        });

        if (!result.success) {
            throw createAppError(
                ERROR_CODES.DELIVERY_AGENCY_NOTIFICATION_DELIVERY_FAILED,
                502,
                result.error || 'Telegram delivery failed'
            );
        }
    }

    /**
     * Send a WhatsApp notification in the agency's language. Same
     * inside-window/outside-window logic as VendorNotificationEventHandler.sendWhatsApp.
     */
    private async sendWhatsApp(
        recipient: AgencyRecipient,
        notification: IAgencyNotification,
        situation: AgencyNotificationType,
        lang: Language,
        context: RenderContext
    ): Promise<void> {
        if (!this.isWhatsAppProviderConfigured()) {
            console.log('[AgencyNotificationHandler] WhatsApp not configured; skipping delivery');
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
            const content = renderAgencyChannelText(situation, 'whatsapp', lang, context);
            const button = process.env.AGENCY_APP_URL
                ? renderAgencyButton(situation, lang, context, process.env.AGENCY_APP_URL)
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
            // situation has none (`AGENCY_IN_WINDOW_ONLY_SITUATIONS`). It still reached the agency
            // in-app, by push and on their other channels; WhatsApp is skipped, honestly.
            const templateName = agencyWhatsAppTemplateName(situation);
            if (!templateName) {
                console.log(`[AgencyNotificationHandler] ${situation} has no WhatsApp template; outside the 24h window it is not sent on WhatsApp`);
                return;
            }
            const components: TemplateComponent[] = [
                {
                    type: 'body',
                    parameters: renderAgencyWhatsAppTemplateParams(situation, lang, context).map(text => ({
                        type: 'text' as const,
                        text
                    }))
                }
            ];

            const button = renderAgencyButton(situation, lang, context, process.env.AGENCY_APP_URL);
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
                    idempotencyKey: `notif:${notification.idempotencyKey}:whatsapp`
                }
            });
        }

        if (!result.success) {
            throw createAppError(
                ERROR_CODES.DELIVERY_AGENCY_NOTIFICATION_DELIVERY_FAILED,
                502,
                result.error?.message || 'WhatsApp delivery failed'
            );
        }
    }
}

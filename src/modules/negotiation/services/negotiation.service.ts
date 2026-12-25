import crypto from 'crypto';
import { Types } from 'mongoose';

import { createAppError } from '../../../core/errors';
import { ERROR_CODES } from '../../../core/error-codes';
import { botIdentityService } from '../../bot-surface/services/bot-identity.service';
import { NEGOTIATION_CONFIG } from '../config/negotiation.config';
import {
    GateRefusal,
    REFUSAL_CODES,
    judgeProposedPrice,
    reviseInstruction,
} from '../domain/negotiation-gate.rule';
import {
    INegotiationRepeatCeiling,
    INegotiationSession,
    NegotiationLockCloser,
    NegotiationSessionModel,
} from '../models/negotiation-session.model';
import { isRecordReplay, ReplaySessionView } from '../domain/record-replay.rule';
import {
    ceilingFromVerdict,
    NegotiationRepeatPriceBlock,
    nextRepeatCeiling,
    RepeatCeiling,
    repeatPriceBlockOf,
} from '../domain/repeat-ceiling.rule';
import type { RepeatPriceVerdict } from '../domain/repeat-price.rule';
import { negotiationProfileRepository } from '../repositories/negotiation-profile.repository';
import { negotiationSessionStore } from '../repositories/negotiation-session.store';
import {
    NegotiationContextInput,
    NegotiationIdentity,
    NegotiationRecordInput,
} from '../validators/negotiation.validator';
import { CART_DEAL_BASKET, placeDealInBasket } from './deal-basket.service';
/** The live window, read fresh on every turn. Never a snapshot — see invariant 3. */
import { LiveWindow, liveWindowReader } from './live-window.reader';
import {
    acceptOffer,
    AcceptOfferInput,
    AcceptOfferOutcome,
    MONGO_OFFER_ACCEPTANCE,
} from './offer-acceptance.service';
import { buildClosedDealOutbound, buildCounterOfferOutbound } from './offer-outbound.service';
import { repeatPriceService } from './repeat-price.service';
import type { BotChannelReply } from '../../bot-surface/domain/channel-reply';

/**
 * How many times `record` re-reads after losing its compare-and-set.
 *
 * One loss is ordinary: the customer pressed **Lock it in** while the model was composing, or two
 * turns raced. The re-read then finds a settled session and answers from it. Three is a backstop
 * against a pathological interleaving, never a retry budget anybody should reach.
 */
const MAX_RECORD_ATTEMPTS = 3;

/**
 * The one question the bargainer asks about a returning customer (REPEAT-PURCHASE-PRICE-PLAN D-7).
 * `RepeatPriceService` in production; a fake in `test:negotiation`.
 */
export interface RepeatPriceReader {
    repeatPriceFor(customerId: string, variantId: string): Promise<RepeatPriceVerdict>;
}

/** A closed deal once it has been taken to the basket: what the customer is sent, and what happened. */
interface SettledDeal {
    outbound: BotChannelReply | null;
    basket: { placed: true } | { placed: false; code: string };
}

export interface NegotiationContextResult {
    sessionId: string;
    round: number;
    currency: string;
    /** ⚠ The vendor's real minimum. Handed to the model deliberately — plan D-2. */
    floor: number;
    /** The asking price, and what the storefront displays. */
    ask: number;
    quantity: number;
    /** The last price this session quoted, or null on the first turn. */
    currentCounter: number | null;
    lastCustomerOffer: number | null;
    offers: Array<{ round: number; customerOffer: number | null; agentProposedPrice: number }>;
    /** The durable behavioural profile. Empty on a customer who has never haggled. */
    traits: Record<string, string | number | boolean>;
    stats: { sessionsStarted: number; sessionsAgreed: number; lastSessionAt: Date | null };
    expiresAt: Date;
    /**
     * ⭐ **The deal on this line is ALREADY CLOSED** — non-null whenever a live, unspent price lock
     * exists for this exact (customer, variant, quantity).
     *
     * ── WHY THE MODEL HAS TO BE TOLD ────────────────────────────────────────
     * `context` used to resume only `open` sessions, so a haggle closed a moment ago was invisible
     * here: the next turn opened a FRESH session at round 0, and the agent — whose chat memory
     * never saw the close, because a button press is not a message it read — would cheerfully
     * start bargaining again over something the customer had already bought at an agreed price.
     * That became reachable the day the customer could close a deal themselves by pressing
     * **Lock it in**.
     *
     * So an agreed session is now RESUMED rather than replaced, and this field says so. The gate
     * refuses a priced turn on it in any case (`session_closed`), which is the guarantee; this is
     * what lets the agent behave correctly instead of merely being stopped.
     *
     * ⚠ **The lock's handle is deliberately NOT here.** It is a bearer credential for a price, and
     * the model has no use for one: the line is already in the basket, spent later by checkout.
     */
    agreed: {
        unitPrice: number;
        expiresAt: Date;
        /** `button` = the customer pressed the offer; `model` = the agent closed it through the gate. */
        closedBy: NegotiationLockCloser;
    } | null;
    /**
     * ⭐ **What this customer last paid for this variant**, and the ceiling it puts on this session
     * (REPEAT-PURCHASE-PRICE-PLAN D-7). Always present; `kind: 'none'` for a customer who never
     * bought it. On `repeat` the gate refuses any offer above `ceiling` (`above_repeat_price`),
     * because the basket already gives them that price with no haggle. `price_went_up` /
     * `lapsed` / `listed_is_lower` change nothing in the gate: the block is there so the playbook
     * can say so honestly. Carries no floor of its own — `floor` above is the only copy.
     */
    repeatPrice: NegotiationRepeatPriceBlock;
}

export type NegotiationRecordResult =
    | {
        verdict: 'approved';
        sessionId: string;
        round: number;
        /**
         * The line this verdict is about — the SESSION's product, variant and quantity.
         *
         * ⭐ Added 2026-10-25 for several haggles at once: the bargaining agent can move between a
         * customer's open items inside one turn, so the item the automation layer was handed is no
         * longer necessarily the one this verdict closed. It reads this to drop exactly that item
         * from its open list. Ids only — nothing here touches the price window.
         */
        subject: { productId: string; variantId: string; quantity: number };
        /** The sentence to send, unchanged from what was submitted. */
        reply: string;
        agreedPrice: number;
        lock: { ref: string; unitPrice: number; expiresAt: Date } | null;
        /**
         * ⭐ **The same turn as a channel-ready body — the message the customer is actually sent.**
         *
         * Two shapes, by whether the turn closed the deal:
         *   - **a standing offer** (`lock: false`) — the approved sentence with a
         *     *Lock it in · 18 000 XAF* button, so the customer can accept by pressing;
         *   - **a close** (`lock: true`, since 2026-09-22) — the approved sentence, then the press's
         *     own *"Deal — it's in your basket at that price."* and View basket · Checkout · Keep
         *     shopping. The item is already in the basket by then (see `basket`); when the basket
         *     refused it, the cart's own explanation takes that line's place instead.
         *
         * Null only when the body could not be built at all, in which case the caller sends `reply`
         * exactly as it always has.
         *
         * ⚠ **A sibling of `reply`, never a replacement.** The live bargaining flow sends
         * `data.reply` (a string) and must keep working; a flow that knows about this field prefers
         * it. Widening `reply` itself would have broken the automation layer for every existing
         * turn, which is the same reasoning that gave the bot surface `replies` beside `reply`.
         *
         * ⚠ The live `decide send` already prefers this on EVERY approved turn, lock or not
         * (`UP-wi-mall-bargain` 58c25a1a) — which is why a close needed no workflow change to reach
         * the customer with its buttons.
         */
        outbound: BotChannelReply | null;
        /**
         * What the close did to the basket. Null on a turn that did not close.
         *
         * `placed: false` means the deal STANDS — the lock is live — but the cart refused the line
         * (`code` is the cart's own, e.g. `CART_MIXED_PRODUCT_TYPES`). The lock can still be spent
         * by `cart_add_item` once the basket can take it, which is why `lock.ref` still travels.
         */
        basket: { placed: true } | { placed: false; code: string } | null;
      }
    | {
        verdict: 'revise';
        sessionId: string;
        code: string;
        /** An instruction for the MODEL, in English. Never customer copy. */
        instruction: string;
        details: Record<string, unknown>;
      };

/**
 * The negotiation gate and its ledger.
 *
 * Two operations, mirroring the two tools the sub-agent is given:
 *
 *   `context` — open or resume this line's session and hand over everything the
 *               model needs to take a turn, including the real window.
 *   `record`  — judge the price the model wants to quote, persist the turn, and
 *               mint the lock when the model asks for one — then, on that close,
 *               put the item in the basket at the locked price, exactly as the
 *               Lock it in press does (`deal-basket.service.ts`).
 *
 * ── `record` is a GATE, and it runs BEFORE the customer sees anything ────────
 *
 * Plan D-4. The automation layer submits the sentence it intends to send and only
 * sends it once this returns `approved`. That is what makes "the bot never promises
 * a price the cart cannot honour" true by construction rather than by the model
 * being careful. The `PriceResolverService` guard behind it is a backstop that
 * should never fire.
 *
 * ── A refusal is NOT an HTTP error ───────────────────────────────────────────
 *
 * `judgeProposedPrice` returning a refusal produces a **200** with
 * `verdict: 'revise'`. It is a normal, expected outcome — the model proposed
 * something outside the window and is being told to try again — and turning it into
 * a 4xx would put an exception on the happy path of an agent that is working
 * correctly, and would tempt the automation layer into a retry loop instead of a
 * re-draft. The 4xx codes are reserved for the caller getting the CALL wrong
 * (unknown session, unresolvable identity, a variant that is not bargainable).
 */
export class NegotiationService {
    constructor(private readonly repeatPrices: RepeatPriceReader = repeatPriceService) {}

    /** Open or resume the session for (customer, variant, quantity). */
    async context(input: NegotiationContextInput): Promise<NegotiationContextResult> {
        const caller = await botIdentityService.resolve(input.identity);
        const window = await this.readLiveWindow(input.variantId);

        /**
         * Read on every context call, like the window: the verdict moves with the vendor's floor,
         * the clock and the customer's own orders. Not fail-soft on purpose — a context that hid a
         * failed read would let a new session open with no ceiling for a customer who has one.
         */
        const repeatVerdict = await this.repeatPrices.repeatPriceFor(caller.customerId, input.variantId);

        /**
         * ⭐ **A closed deal is resumed, not replaced.** An agreed session holding a live, unspent
         * lock is this line's current state, and handing the model a fresh round-0 session instead
         * is what let the agent reopen a haggle the customer had already settled — see `agreed` on
         * the result. Only a lock that is spent or lapsed falls through to a new negotiation, which
         * is correct: then there really is nothing in force.
         */
        const found =
            (await this.findAgreedSession(caller.customerId, input))
            ?? (await this.openOrResume(caller, input, window, repeatVerdict));

        /**
         * ⭐ **An open session's ceiling follows the verdict DOWN, never up.** A session opened
         * before the customer's verdict existed (an order placed mid-haggle, or a session from
         * before this field) gains one here; a cheaper repurchase lowers it; a verdict that
         * disappears leaves it where it was. An agreed session is never touched: its price is
         * settled and the gate refuses every turn on it anyway.
         */
        const session =
            found.status === 'open' ? await this.applyRepeatCeiling(found, caller.customerId, repeatVerdict) : found;

        /**
         * Recorded only while the haggle is live. Writing the customer's number onto a session
         * whose price is already agreed would edit the record of a closed deal.
         */
        if (input.customerOffer !== undefined && session.status === 'open') {
            session.last_customer_offer = input.customerOffer;
            await session.save();
        }

        const profile = await negotiationProfileRepository.findOrEmpty(caller.customerId);

        return {
            sessionId: session._id.toString(),
            round: session.round,
            currency: session.currency,
            floor: window.floor,
            ask: window.ask,
            quantity: session.quantity,
            currentCounter: session.current_counter ?? null,
            lastCustomerOffer: session.last_customer_offer ?? null,
            offers: session.turns.map((turn) => ({
                round: turn.round,
                customerOffer: turn.customer_offer ?? null,
                agentProposedPrice: turn.agent_proposed_price,
            })),
            traits: profile.traits,
            stats: {
                sessionsStarted: profile.sessions_started,
                sessionsAgreed: profile.sessions_agreed,
                lastSessionAt: profile.last_session_at ?? null,
            },
            expiresAt: session.expires_at,
            agreed:
                session.status === 'agreed' && session.lock
                    ? {
                          unitPrice: session.lock.unit_price,
                          expiresAt: session.lock.expires_at,
                          closedBy: session.lock.closed_by ?? 'model',
                      }
                    : null,
            repeatPrice: repeatPriceBlockOf(repeatVerdict, session.repeat_ceiling?.unit_price ?? null, window.floor),
        };
    }

    /**
     * The gate. Judge, persist, and mint a lock when the model asks for one.
     *
     * ── ⛔ THE WRITE IS A COMPARE-AND-SET, AND THE LOOP IS WHY ───────────────
     * A session has two writers now: this, and a customer pressing **Lock it in** on the agent's
     * latest offer. Both decide against a session they have just read, so the write must only land
     * if nothing moved in between — `appendTurnIfStillOpen` refuses otherwise
     * (`repositories/negotiation-session.store.ts` has the interleaving that used to lose a deal).
     *
     * A refused write is not an error: it means the session moved, so this re-reads and judges
     * again against what is actually there. What the loser is told follows from that state and is
     * never silence — a session the button closed answers `session_closed` carrying the agreed
     * price, which `reviseInstruction` turns into "the customer already accepted; do not quote a
     * price", and an expired one answers `session_expired`.
     */
    async record(input: NegotiationRecordInput): Promise<NegotiationRecordResult> {
        const caller = await botIdentityService.resolve(input.identity);

        for (let attempt = 0; attempt < MAX_RECORD_ATTEMPTS; attempt += 1) {
            const session = await NegotiationSessionModel.findOne({
                _id: this.asObjectId(input.sessionId),
                customer_id: new Types.ObjectId(caller.customerId),
                deletedAt: null,
            });

            // Scoped to the caller, so a wrong session id is a 404 rather than a 403 —
            // the same rule `findByIdAndAgent` follows. Telling a caller that a session
            // exists but is somebody else's is itself a disclosure.
            if (!session) throw createAppError(ERROR_CODES.NEGOTIATION_SESSION_NOT_FOUND, 404);

            const now = new Date();

            /**
             * ⭐ **A retry of the closing turn is answered as the closing turn**, not judged as a new
             * price on a closed deal. The gate carries no idempotency key, and the flow echoes only
             * the LAST verdict — so a retried close used to overwrite its own `approved` with a
             * `revise` and the customer who had just agreed heard nothing. The rule is narrow on
             * purpose (same price, same sentence, this model's lock, live and unspent); see
             * `domain/record-replay.rule.ts`. Checked before the window read: the lock is already
             * minted, and whether it still holds is the cart's peek to decide, not this door's.
             */
            if (isRecordReplay(this.replayViewOf(session), input, now)) {
                return this.replayClosingTurn(session, caller.customerId, input);
            }

            // Re-read the window EVERY turn (invariant 3). The snapshots on the session
            // are audit only; judging against them would let a vendor's price edit be
            // exploited for the life of the session.
            const window = await this.readLiveWindow(session.variant_id.toString());

            const readAtRound = session.round;
            const verdict = judgeProposedPrice({
                floor: window.floor,
                ask: window.ask,
                proposedPrice: input.agentProposedPrice,
                previousCounter: session.current_counter ?? null,
                // REPEAT-PURCHASE-PRICE-PLAN D-7: the customer's previous price caps this session.
                repeatCeiling: session.repeat_ceiling?.unit_price ?? null,
                sessionStatus: session.status,
                sessionExpiresAt: session.expires_at,
                now,
            });

            if (!verdict.approved) {
                /**
                 * Expiry discovered by reading is written down, so the next turn does not have to
                 * re-derive it and the status column tells the truth.
                 *
                 * ⚠ **Guarded like every other write here.** An unguarded `status: 'expired'`
                 * landing just after a press closed the deal would re-label an agreed session, and
                 * `context` would stop reporting the close — so the agent would reopen a haggle the
                 * customer had already settled.
                 */
                if (verdict.refusal === 'session_expired' && session.status === 'open') {
                    await negotiationSessionStore.markExpiredIfStillOpen(
                        session._id.toString(),
                        caller.customerId,
                        readAtRound,
                    );
                }
                return this.revise(session, verdict.refusal, this.refusalDetails(session, verdict.details));
            }

            // The traits are written even on a turn that mints no lock: what the model
            // learned about the person is true regardless of whether the deal closed, and
            // it is the half that has to survive the session.
            if (input.traits) {
                await negotiationProfileRepository.replaceTraits(caller.customerId, input.traits);
            }

            let lock: { ref: string; unitPrice: number; expiresAt: Date } | null = null;
            const expiresAt = new Date(now.getTime() + NEGOTIATION_CONFIG.LOCK_TTL_MINUTES * 60_000);
            // 128 bits of randomness, hex. The handle is what the cart presents, so it
            // is deliberately NOT the session id: a session id is guessable from a
            // listing and appears in logs, and a lock is a bearer credential for a price.
            const ref = `nlk_${crypto.randomBytes(16).toString('hex')}`;

            const written = await negotiationSessionStore.appendTurnIfStillOpen(
                session._id.toString(),
                caller.customerId,
                readAtRound,
                {
                    turn: {
                        at: now,
                        round: readAtRound + 1,
                        customer_offer: input.customerOffer ?? null,
                        agent_proposed_price: input.agentProposedPrice,
                        lock_requested: input.lock,
                        reply: input.reply,
                    },
                    counter: input.agentProposedPrice,
                    ...(input.customerOffer !== undefined ? { customerOffer: input.customerOffer } : {}),
                    ...(input.lock
                        ? {
                              lock: {
                                  ref,
                                  closed_by: 'model' as const,
                                  unit_price: input.agentProposedPrice,
                                  // Stream C/E's uplift basis, snapshotted HERE at the moment of
                                  // agreement. Re-reading it at split time would read a floor the
                                  // vendor may since have changed, and the 30% would be computed
                                  // against a number nobody agreed to.
                                  floor_snapshot: window.floor,
                                  issued_at: now,
                                  expires_at: expiresAt,
                                  consumed_at: null,
                                  consumed_by_order_id: null,
                              },
                          }
                        : {}),
                },
            );

            /**
             * Somebody else moved the session between the read and the write — the customer's own
             * press, or a concurrent turn. Re-read and judge against what is there now; the answer
             * comes from the fresh state rather than from this stale one.
             */
            if (!written) continue;

            /**
             * ⭐ **A deal agreed in words does exactly what the Lock it in press does** (owner,
             * 2026-09-22): the item goes into the basket at the locked price, through the SAME
             * core the press uses, and the customer is sent the press's line and its three buttons
             * under the agent's sentence. Before this the spoken close minted the lock and stopped
             * — the customer was asked for an address, nothing was in the basket, and no button
             * was drawn (executions 1914 → 1934).
             *
             * ⚠ **The basket write runs after the commit and can never fail this call.** The deal
             * is agreed once the lock is written; a refused basket is reported in `basket` and in
             * the message, never as a gate error that would make the flow hand back in silence.
             */
            let closed: SettledDeal | null = null;
            if (input.lock) {
                lock = { ref, unitPrice: input.agentProposedPrice, expiresAt };
                closed = await this.settleClosedDeal({
                    identity: input.identity,
                    customerId: caller.customerId,
                    session,
                    lockRef: ref,
                    reply: input.reply,
                });

                /**
                 * ⚠ **A failed statistic never costs the customer their deal** — the press's rule
                 * (`offer-acceptance.service.ts`). `sessions_agreed` is colour for the agent; throwing
                 * here, after the lock and the basket, would report a failed gate call for a deal that
                 * exists and is in the basket.
                 */
                await negotiationProfileRepository.recordAgreement(caller.customerId).catch((error: unknown) => {
                    console.warn('[Negotiation] agreement statistic not recorded', error);
                });
            }

            /**
             * ⭐ **A standing offer is sent with the price ON a button.** Only a turn that did NOT
             * close the deal gets one: a lock means the haggle is over, and a "Lock it in" button
             * under a message confirming an agreement would invite a customer to accept something
             * they have already accepted. A close is sent with the basket's three buttons instead.
             *
             * ⚠ **`reply` is untouched and remains the contract.** `outbound` is a sibling the
             * bargaining flow prefers when present and falls back from when absent, so an
             * automation layer that knows nothing about it keeps working exactly as it does today.
             */
            const outbound = closed
                ? closed.outbound
                : await buildCounterOfferOutbound({
                      identity: input.identity,
                      customerId: caller.customerId,
                      sessionId: session._id.toString(),
                      round: readAtRound + 1,
                      reply: input.reply,
                      unitPrice: input.agentProposedPrice,
                      currency: session.currency,
                  });

            return {
                verdict: 'approved',
                sessionId: session._id.toString(),
                round: readAtRound + 1,
                subject: subjectOf(session),
                reply: input.reply,
                agreedPrice: input.agentProposedPrice,
                lock,
                outbound,
                basket: closed ? closed.basket : null,
            };
        }

        /**
         * Three reads in a row each lost their write. That is not a state any real conversation
         * produces — it needs a third writer hammering one session — so it is answered as a
         * conflict rather than retried forever, and the model re-reads its context next turn.
         */
        throw createAppError(
            ERROR_CODES.NEGOTIATION_SESSION_CLOSED,
            409,
            'That negotiation is being changed elsewhere',
        );
    }

    /**
     * Accept the agent's standing offer on the customer's behalf — the **Lock it in** press.
     *
     * The decision and its compare-and-set live in `services/offer-acceptance.service.ts`; this is
     * the module's door onto them, so a caller outside `negotiation` never reaches past the
     * service layer. This mints the lock, exactly as the gate does when the model closes a deal;
     * the caller then puts the line in the basket through `placeDealInBasket` — the same core the
     * gate's own close uses (`deal-basket.service.ts`), so the two closers end in one state.
     */
    async acceptOffer(input: AcceptOfferInput): Promise<AcceptOfferOutcome> {
        return acceptOffer(MONGO_OFFER_ACCEPTANCE, input);
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * Put the closed deal in the basket and render what the customer reads. Never throws.
     *
     * Every field of the basket write comes from the NEGOTIATION RECORD — the product, the variant,
     * the quantity the lock is bound to, the currency — and none from the caller: the gate's input
     * names a session and a price, and a price is the one thing a basket write must never be told.
     */
    private async settleClosedDeal(args: {
        identity: NegotiationIdentity;
        customerId: string;
        session: INegotiationSession;
        lockRef: string;
        reply: string;
    }): Promise<SettledDeal> {
        const placed = await placeDealInBasket(CART_DEAL_BASKET, {
            customerId: args.customerId,
            productId: args.session.product_id.toString(),
            variantId: args.session.variant_id.toString(),
            quantity: args.session.quantity,
            currency: args.session.currency,
            lockRef: args.lockRef,
        });

        if (!placed.placed) {
            console.warn('[Negotiation] an agreed deal could not be put in the basket', {
                sessionId: args.session._id.toString(),
                code: placed.refusal.code,
            });
        }

        const outbound = await buildClosedDealOutbound({
            identity: args.identity,
            customerId: args.customerId,
            reply: args.reply,
            refusal: placed.placed ? null : placed.refusal,
        });

        return {
            outbound,
            basket: placed.placed ? { placed: true } : { placed: false, code: placed.refusal.code },
        };
    }

    /**
     * The closing turn, answered again — same lock, same round, the basket write repeated.
     *
     * Nothing is written to the ledger: the turn is already there, verbatim, and the replay IS that
     * turn. The basket write is repeated because it is idempotent (a locked add SETS the line) and
     * because it repairs the one case a retry exists for — a first call whose basket write never
     * happened. Traits and the agreement statistic are not re-recorded; they were, by the original.
     */
    private async replayClosingTurn(
        session: INegotiationSession,
        customerId: string,
        input: NegotiationRecordInput,
    ): Promise<NegotiationRecordResult> {
        // `isRecordReplay` answers true only for a session holding a lock; the guard keeps the type honest.
        const lock = session.lock;
        if (!lock) throw createAppError(ERROR_CODES.NEGOTIATION_SESSION_CLOSED, 409);

        const closed = await this.settleClosedDeal({
            identity: input.identity,
            customerId,
            session,
            lockRef: lock.ref,
            reply: input.reply,
        });

        return {
            verdict: 'approved',
            sessionId: session._id.toString(),
            round: session.round,
            subject: subjectOf(session),
            reply: input.reply,
            agreedPrice: lock.unit_price,
            lock: { ref: lock.ref, unitPrice: lock.unit_price, expiresAt: lock.expires_at },
            outbound: closed.outbound,
            basket: closed.basket,
        };
    }

    /** The session as the replay rule reads it — its status, its lock, its latest turn. */
    private replayViewOf(session: INegotiationSession): ReplaySessionView {
        const last = session.turns.length > 0 ? session.turns[session.turns.length - 1] : null;
        return {
            status: session.status,
            lock: session.lock
                ? {
                      closedBy: session.lock.closed_by ?? 'model',
                      unitPrice: session.lock.unit_price,
                      expiresAt: session.lock.expires_at,
                      consumedAt: session.lock.consumed_at ?? null,
                  }
                : null,
            lastTurn: last
                ? {
                      agentProposedPrice: last.agent_proposed_price,
                      lockRequested: last.lock_requested,
                      reply: last.reply,
                  }
                : null,
        };
    }

    private revise(
        session: INegotiationSession,
        refusal: GateRefusal,
        details: Record<string, unknown>,
    ): NegotiationRecordResult {
        return {
            verdict: 'revise',
            sessionId: session._id.toString(),
            code: REFUSAL_CODES[refusal],
            instruction: reviseInstruction(refusal, details),
            details,
        };
    }

    /**
     * The refusal's own details, plus **what was agreed** when the session is already closed.
     *
     * ⚠ **This is what makes a lost race legible to the model.** `judgeProposedPrice` can only
     * report `status: 'agreed'` — it is pure and sees no lock — and "this negotiation is closed" is
     * a dead end for an agent mid-sentence. With the price and the closer attached, the instruction
     * becomes the actionable truth: the customer has accepted this price, by their own press, so
     * stop selling and talk about delivery.
     */
    private refusalDetails(
        session: INegotiationSession,
        details: Record<string, unknown>,
    ): Record<string, unknown> {
        // The repeat-price refusal names the earlier order, so the model can say "same as last time".
        if (typeof details.repeatPrice === 'number' && session.repeat_ceiling) {
            return { ...details, orderNumber: session.repeat_ceiling.order_number };
        }
        if (session.status !== 'agreed' || !session.lock) return details;
        return {
            ...details,
            agreedPrice: session.lock.unit_price,
            closedBy: session.lock.closed_by ?? 'model',
        };
    }

    /**
     * The closed deal in force on this line, if there is one.
     *
     * A lock that is **spent** (an order exists) or **lapsed** does not count: both mean nothing is
     * in force, and a fresh negotiation is the right answer. Sorted newest-first because a line may
     * have been haggled more than once over its life and only the latest close is current.
     */
    private async findAgreedSession(customerId: string, input: NegotiationContextInput) {
        return NegotiationSessionModel.findOne({
            customer_id: new Types.ObjectId(customerId),
            variant_id: new Types.ObjectId(input.variantId),
            quantity: input.quantity,
            status: 'agreed',
            deletedAt: null,
            'lock.consumed_at': null,
            'lock.expires_at': { $gt: new Date() },
        }).sort({ updatedAt: -1 });
    }

    /**
     * The variant's window as it stands now.
     *
     * Refuses a variant with no effective window — `isBargainEffective` is the same
     * derivation the vendor's own read model reports as `bargainable`, so a variant
     * the dashboard shows as non-negotiable cannot be negotiated through this door.
     *
     * ⚠ **The READ lives in `LiveWindowReader`; only the mapping to codes is here.**
     * `NegotiatedPriceResolver` asks the same reader when it re-validates a lock
     * (D-10), and the two must agree about what the window is down to the
     * `isBargainEffective` gate. What differs is what an absence MEANS: this door
     * is a tool being told it named something unusable, so it raises the
     * catalogue's own codes; the resolver holds a price promise, so it answers
     * `window_moved`. Hence a shared reader returning a miss, and one switch each.
     */
    private async readLiveWindow(variantId: string): Promise<LiveWindow> {
        const read = await liveWindowReader.read(variantId);
        if (read.ok) return read.window;

        switch (read.miss) {
            case 'variant_not_found':
                throw createAppError(ERROR_CODES.CATALOG_VARIANT_NOT_FOUND, 404);
            case 'variant_archived':
                throw createAppError(ERROR_CODES.CATALOG_VARIANT_ARCHIVED, 422);
            case 'product_not_found':
                throw createAppError(ERROR_CODES.CATALOG_PRODUCT_NOT_FOUND, 404);
            case 'product_inactive':
                throw createAppError(ERROR_CODES.CATALOG_PRODUCT_INVALID_STATE, 422, undefined, {
                    status: read.productStatus,
                });
            case 'not_bargainable':
                throw createAppError(ERROR_CODES.NEGOTIATION_NOT_BARGAINABLE, 422, undefined, {
                    variantId,
                });
        }
    }

    /**
     * Lower an open session's ceiling when the verdict asks for it (`nextRepeatCeiling`), and
     * answer the session as it now stands.
     *
     * The write goes through a filter that refuses a raise, so two racing calls cannot leave the
     * higher of their prices behind; after a write — won or lost — the session is re-read rather
     * than patched in memory, because a lost write means somebody else's value is the true one.
     * ⚠ The document is never assigned to: a later `save()` in `context` would otherwise write
     * this value back unguarded.
     */
    private async applyRepeatCeiling(
        session: INegotiationSession,
        customerId: string,
        verdict: RepeatPriceVerdict,
    ): Promise<INegotiationSession> {
        const { ceiling, lowered } = nextRepeatCeiling(ceilingOfSession(session), verdict);
        if (!lowered || ceiling === null) return session;

        await negotiationSessionStore.lowerRepeatCeilingIfOpen(
            session._id.toString(),
            customerId,
            ceilingDocument(ceiling, new Date()),
        );

        const reread = await NegotiationSessionModel.findOne({
            _id: session._id,
            customer_id: new Types.ObjectId(customerId),
            deletedAt: null,
        });
        return reread ?? session;
    }

    private async openOrResume(
        caller: { userId: string; customerId: string },
        input: NegotiationContextInput,
        window: LiveWindow,
        repeatVerdict: RepeatPriceVerdict,
    ) {
        const now = new Date();

        const existing = await NegotiationSessionModel.findOne({
            customer_id: new Types.ObjectId(caller.customerId),
            variant_id: new Types.ObjectId(input.variantId),
            quantity: input.quantity,
            status: 'open',
            deletedAt: null,
        });

        if (existing) {
            if (existing.expires_at.getTime() > now.getTime()) return existing;
            // Lapsed while nobody was looking. Mark it and fall through to a fresh one
            // rather than resurrecting it — its `current_counter` is a promise made in a
            // conversation the customer has almost certainly forgotten.
            //
            // ⚠ Guarded, like every other write that moves a session out of `open`: a press
            // closing the deal at this exact instant must not be overwritten by an expiry.
            await negotiationSessionStore.markExpiredIfStillOpen(
                existing._id.toString(),
                caller.customerId,
                existing.round,
            );
        }

        const created = await NegotiationSessionModel.create({
            user_id: new Types.ObjectId(caller.userId),
            customer_id: new Types.ObjectId(caller.customerId),
            product_id: new Types.ObjectId(window.productId),
            variant_id: new Types.ObjectId(input.variantId),
            vendor_id: new Types.ObjectId(window.vendorId),
            quantity: input.quantity,
            currency: window.currency,
            status: 'open',
            round: 0,
            turns: [],
            floor_at_open: window.floor,
            ask_at_open: window.ask,
            /**
             * ⭐ D-7: a returning customer's session opens with their previous price as its
             * ceiling, so the very first offer can be no higher than what they last paid.
             */
            repeat_ceiling: ceilingDocumentOrNull(ceilingFromVerdict(repeatVerdict), now),
            expires_at: new Date(now.getTime() + NEGOTIATION_CONFIG.SESSION_TTL_MINUTES * 60_000),
        });

        await negotiationProfileRepository.recordSessionStart(caller.customerId);
        return created;
    }

    private asObjectId(id: string): Types.ObjectId {
        if (!Types.ObjectId.isValid(id)) {
            throw createAppError(ERROR_CODES.NEGOTIATION_SESSION_NOT_FOUND, 404);
        }
        return new Types.ObjectId(id);
    }
}

/** A session's stored ceiling in the domain's shape, or null. */
function ceilingOfSession(session: INegotiationSession): RepeatCeiling | null {
    const stored = session.repeat_ceiling;
    if (!stored) return null;
    return {
        unitPrice: stored.unit_price,
        fromOrderId: stored.from_order_id.toString(),
        orderNumber: stored.order_number,
        orderedAt: stored.ordered_at,
    };
}

/** The ceiling as the session document stores it. */
function ceilingDocument(ceiling: RepeatCeiling, setAt: Date): INegotiationRepeatCeiling {
    return {
        unit_price: ceiling.unitPrice,
        from_order_id: new Types.ObjectId(ceiling.fromOrderId),
        order_number: ceiling.orderNumber,
        ordered_at: ceiling.orderedAt,
        set_at: setAt,
    };
}

function ceilingDocumentOrNull(ceiling: RepeatCeiling | null, setAt: Date): INegotiationRepeatCeiling | null {
    return ceiling === null ? null : ceilingDocument(ceiling, setAt);
}

/** The `subject` of an approved verdict: which line it was about. */
function subjectOf(session: INegotiationSession): { productId: string; variantId: string; quantity: number } {
    return {
        productId: session.product_id.toString(),
        variantId: session.variant_id.toString(),
        quantity: session.quantity,
    };
}

export const negotiationService = new NegotiationService();

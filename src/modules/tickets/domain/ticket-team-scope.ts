/**
 * Which of a business's tickets a STAFF member may see (TEAM-ACCOUNTS-PLAN WP-9, § 3.2
 * `tickets.manage` — "location-filtered"). PURE: `test:team-notify` drives it.
 *
 * ── The two halves of the rule ──────────────────────────────────────────────────
 *   1. WHICH tickets: the BUSINESS's — every ticket the business is a party to, i.e. one its
 *      OWNER follows in the business role (`ticket_followers { user_id: owner, role: 'vendor' |
 *      'agency' }`). Not only the ones the member follows. The follower model stays
 *      person-keyed; the owner's row is what makes a ticket "the business's". A ticket the
 *      owner follows as a CUSTOMER is the owner's private business and never matches.
 *   2. WHICH of those, for a location-limited member: a ticket tied to something with a
 *      location is visible only when that thing is inside their scope —
 *        vendor   ORDER / SHIPMENT  the order is visible (any part in scope — WP-6's rule)
 *                 PRODUCT           the product is in scope
 *                 BOOKING / LISTING_LEAD  the "online & services" bucket (bookings and leads
 *                                   have no pickup address — Q-2; WP-6 gates them the same way)
 *        agency   PRODUCT           the product is stored at one of their depots
 *                 (deliveries are never location-limited for agency staff — Q-3)
 *      Everything else (a general question, the vendor itself) is visible.
 *
 * A miss is the ticket's existing 404, never a 403 (§ 2.2).
 */

export type TicketBusinessType = 'vendor' | 'agency';

/** The slice of a ticket the decision reads. */
export interface TicketScopeSubject {
    entity_type: string;
    entity_id: string;
}

/** What the impure half loaded for one batch of tickets. */
export interface TicketScopeFacts {
    /** The member holds every location (or is the owner): nothing to filter. */
    allLocations: boolean;
    /** The member holds the "online & services" bucket. */
    includeUnlocated: boolean;
    /** order id → visible to the member. An order not of this business is absent (hidden). */
    orderVisible: ReadonlyMap<string, boolean>;
    /** shipment id → its order id. */
    shipmentOrder: ReadonlyMap<string, string | null>;
    /** product id → in the member's scope. */
    productVisible: ReadonlyMap<string, boolean>;
}

export function staffTicketVisible(
    ticket: TicketScopeSubject,
    businessType: TicketBusinessType,
    facts: TicketScopeFacts,
): boolean {
    if (facts.allLocations) return true;
    const id = String(ticket.entity_id ?? '');

    if (businessType === 'agency') {
        return ticket.entity_type === 'PRODUCT' ? facts.productVisible.get(id) === true : true;
    }

    switch (ticket.entity_type) {
        case 'ORDER':
            return facts.orderVisible.get(id) === true;
        case 'SHIPMENT': {
            const orderId = facts.shipmentOrder.get(id);
            return !!orderId && facts.orderVisible.get(orderId) === true;
        }
        case 'PRODUCT':
            return facts.productVisible.get(id) === true;
        case 'BOOKING':
        case 'LISTING_LEAD':
            return facts.includeUnlocated;
        default:
            return true;
    }
}

/** The ids a batch needs loaded, by kind (the impure half issues one query per kind). */
export function scopeLookupsFor(
    tickets: readonly TicketScopeSubject[],
    businessType: TicketBusinessType,
): { orderIds: string[]; shipmentIds: string[]; productIds: string[] } {
    const orders = new Set<string>();
    const shipments = new Set<string>();
    const products = new Set<string>();
    for (const t of tickets) {
        const id = String(t.entity_id ?? '');
        if (!/^[a-f0-9]{24}$/i.test(id)) continue;
        if (t.entity_type === 'PRODUCT') products.add(id);
        else if (businessType === 'vendor' && t.entity_type === 'ORDER') orders.add(id);
        else if (businessType === 'vendor' && t.entity_type === 'SHIPMENT') shipments.add(id);
    }
    return { orderIds: [...orders], shipmentIds: [...shipments], productIds: [...products] };
}

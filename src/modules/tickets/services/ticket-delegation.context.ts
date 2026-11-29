import { AsyncLocalStorage } from 'async_hooks';

/**
 * The request-scoped "this staff member may act on this ticket" grant (TEAM-ACCOUNTS-PLAN WP-9).
 *
 * Opened ONLY by `staffTicketParam` (`ticket-team-access.service.ts`), after it verified that the
 * member's business is a party to the ticket and the ticket is inside the member's locations.
 * `TicketFollowerRepository.isFollower` honours it for exactly that (user, ticket) pair.
 *
 * Its own file, with no imports, because the follower repository is imported almost everywhere
 * in the ticket module and must not pull the scope machinery (orders, catalog, inventory) in.
 */
interface DelegationScope {
    userId: string;
    ticketId: string;
}

const delegation = new AsyncLocalStorage<DelegationScope>();

/** Run `fn` (the rest of the request) with the grant open. */
export function runAsDelegatedFollower<T>(scope: DelegationScope, fn: () => T): T {
    return delegation.run({ userId: String(scope.userId), ticketId: String(scope.ticketId) }, fn);
}

/** True only inside a request whose param handler verified THIS member on THIS ticket. */
export function isDelegatedFollower(ticketId: string, userId: string): boolean {
    const scope = delegation.getStore();
    return !!scope && scope.ticketId === String(ticketId) && scope.userId === String(userId);
}

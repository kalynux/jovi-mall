import { Request } from 'express';

/**
 * Small response helpers the three auth controllers share for team accounts
 * (TEAM-ACCOUNTS-PLAN § WP-5). No service imports — the controllers already hold those.
 */

/** The `choose_workspace` login answer, identical in all three namespaces (no session exists yet). */
export function chooseWorkspaceBody(result: {
  ticket: string;
  ticketExpiresIn: number;
  workspaces: Array<Record<string, unknown>>;
}): Record<string, unknown> {
  return {
    step: 'choose_workspace',
    ticket: result.ticket,
    ticketExpiresIn: result.ticketExpiresIn,
    workspaces: result.workspaces,
  };
}

/**
 * The O-4 answer when the chosen workspace belongs to another app: no session here — no cookie,
 * no tokens — only where to go. Identical in all three namespaces.
 */
export function handoffBody(handoff: { app: string; url: string | null }): Record<string, unknown> {
  return { step: 'handoff', handoff };
}

/**
 * The `tm` an `auth-me` re-issue must COPY: the verified team-member id `requireAuth` resolved,
 * and only when the requested role is the session's own. Any other role is the legacy role
 * switcher — the person's own profile — and gets no `tm`. Never read from the request body.
 */
export function teamClaimToCopy(req: Request, requestedRole: unknown): string | null {
  const team = req.auth?.team;
  if (!team || team.isOwner || !team.memberId) return null;
  return requestedRole === req.auth?.role ? team.memberId : null;
}

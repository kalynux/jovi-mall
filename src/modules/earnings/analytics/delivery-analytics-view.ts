/**
 * The agency analytics a session may see (TEAM-ACCOUNTS-PLAN WP-8, the by-design row under § 2.3).
 *
 * `GET /api/agency/analytics` mixes ACTIVITY (deliveries reached, runs credited per rider) with
 * MONEY (earnings, net, payouts, the COD cash position) in one response. It is declared
 * `analytics.read`; the money parts are returned only to a session holding `money.read` — the
 * owner always does. The same rule as Q-4 for vendors. Deliveries are never location-limited
 * (Q-3), so there is no location filter here.
 *
 * PURE — `test:team-insights` drives it. Hand-written per field rather than a delete-list over a
 * spread: a field the service gains later is withheld until somebody decides it is not money.
 */

export type AgencyAnalyticsView = 'full' | 'activity';

export interface AgencyAnalyticsData {
  earnings: { deliveriesCredited: number; [money: string]: unknown };
  deliveries: { delivered: number; returned: number; failed: number };
  cod?: unknown;
  perAgent: Array<{ agentId: string; name: string | null; deliveriesCredited: number; [money: string]: unknown }>;
  payouts?: unknown;
}

/** The money-free view: deliveries, runs credited, and per rider who ran how many. */
export function agencyActivityOnly(data: AgencyAnalyticsData) {
  return {
    earnings: { deliveriesCredited: data.earnings.deliveriesCredited },
    deliveries: { delivered: data.deliveries.delivered, returned: data.deliveries.returned, failed: data.deliveries.failed },
    perAgent: data.perAgent.map((a) => ({ agentId: a.agentId, name: a.name, deliveriesCredited: a.deliveriesCredited })),
  };
}

export function projectAgencyAnalytics<T extends AgencyAnalyticsData>(data: T, canSeeMoney: boolean): { data: T | ReturnType<typeof agencyActivityOnly>; view: AgencyAnalyticsView } {
  return canSeeMoney ? { data, view: 'full' } : { data: agencyActivityOnly(data), view: 'activity' };
}

import { TeamActivityModel } from '../models/team-activity.model';
import { logger } from '../../../core/logging';
import { TeamActivityRecord } from '../domain/team-activity';

/**
 * The activity log's WRITE — best-effort, never awaited (TEAM-ACCOUNTS-PLAN § WP-10).
 *
 * Called from the `finish` hook in `api/middlewares/team-permission.middleware.ts`, i.e. after
 * the response has been handed to the socket. It returns `void` on purpose: there is nothing for
 * a caller to await, so no caller can make a request wait on the activity store, and an
 * activity-store outage can never fail the request it describes.
 *
 * Kept apart from `team-activity.service.ts` (the owner's read view) so the permission
 * middleware — which sits under every vendor and agency route — imports one model and the logger
 * and nothing that reaches the people/storage stack.
 *
 * ── A failed write ──────────────────────────────────────────────────────────────
 * Logs a warning (`teamActivityWriteFailed: true` is the field to search the log sink for) and
 * increments a PROCESS-LOCAL counter. Deliberately not a Prometheus counter: adding one means
 * editing the metrics registry (`modules/system/metrics/metrics.ts`), which `test:system`'s
 * cardinality rules guard and which this package does not own. The warning carries no user or
 * business label beyond the request id — the log line is the record, the counter is a tally.
 */

let writeFailures = 0;

/** How many activity writes have failed in this process since boot. */
export function teamActivityWriteFailures(): number {
  return writeFailures;
}

function onWriteFailure(error: unknown, record: TeamActivityRecord): void {
  writeFailures++;
  try {
    logger().warn(
      {
        teamActivityWriteFailed: true,
        failuresSinceBoot: writeFailures,
        method: record.method,
        route: record.route,
        outcome: record.outcome,
        requestId: record.request_id,
        err: error instanceof Error ? error.message : String(error),
      },
      'A team activity row could not be written (the request it describes was not affected)',
    );
  } catch {
    // A logger failure must not escape into a socket callback either.
  }
}

/** Write one row. Fire-and-forget: never throws, never returns a promise. */
export function recordTeamActivity(record: TeamActivityRecord): void {
  let pending: Promise<unknown>;
  try {
    pending = Promise.resolve(TeamActivityModel.create(record));
  } catch (error) {
    onWriteFailure(error, record);
    return;
  }
  pending.then(undefined, (error: unknown) => onWriteFailure(error, record));
}

/**
 * GET /api/admin/worker-status — heartbeat status for every worker service.
 *
 * Returns three things, and the difference between them matters:
 *   · `liveness` — the derived "is the worker alive" answer (see
 *     `summarizeWorkerLiveness`). NOT the boot stamp, which only proves the
 *     process started once.
 *   · `services` — only the services that have EVER written a heartbeat.
 *   · `known`    — every service that is supposed to write one. A name in
 *     `known` but absent from `services` has NEVER RUN, which is a different
 *     fact from "ran and did nothing" and must not be rendered as a zero.
 *
 * Reads persisted Redis state only. It never imports worker code — the worker
 * is a separate Railway process (see CLAUDE.md).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  readAllHeartbeats,
  summarizeWorkerLiveness,
  STALE_THRESHOLDS,
} from "@/lib/worker-heartbeat";

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin("page:stats");
  if (error) return error;

  // Railway (its Redis and the workers) may be switched off (2026-11-22). A
  // failed read is "no heartbeats", which the liveness summary already reports
  // as down; the admin page stays usable instead of erroring.
  let heartbeats: Awaited<ReturnType<typeof readAllHeartbeats>>;
  let redisUnavailable = false;
  try {
    heartbeats = await readAllHeartbeats();
  } catch (err) {
    console.error(
      "[admin/worker-status] heartbeat read failed:",
      err instanceof Error ? err.message : "unknown error",
    );
    heartbeats = { services: {}, workerStartedAt: null };
    redisUnavailable = true;
  }
  return NextResponse.json({
    ...heartbeats,
    redisUnavailable,
    liveness: summarizeWorkerLiveness(heartbeats, Date.now()),
    known: Object.keys(STALE_THRESHOLDS),
  });
}

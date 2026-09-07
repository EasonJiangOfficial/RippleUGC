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

  const heartbeats = await readAllHeartbeats();
  return NextResponse.json({
    ...heartbeats,
    liveness: summarizeWorkerLiveness(heartbeats, Date.now()),
    known: Object.keys(STALE_THRESHOLDS),
  });
}

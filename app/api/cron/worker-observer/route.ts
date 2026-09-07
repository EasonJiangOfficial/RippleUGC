import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronObserver } from "@/lib/auth/cron-observer";
import { withCronLock } from "@/lib/cron-lock";
import { cronObservationContext } from "@/lib/worker/cron-observation-context";
import { runHeartbeatMonitor } from "@/lib/alerts/heartbeat-monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store" };

async function evaluateWithinDeadline() {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error("Observer deadline")); }, 45_000);
  });
  try {
    return await Promise.race([runHeartbeatMonitor("heartbeat-monitor-vercel", controller.signal), deadline]);
  } finally { clearTimeout(timer); }
}

export async function GET(request: NextRequest) {
  if (!isAuthorizedCronObserver(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  let lockError = false;
  try {
    const outcome = await cronObservationContext.run({
      primaryLockClaimed: false,
      report(event) { if (event === "lock-error") lockError = true; },
    }, () => withCronLock("worker-observer-vercel", 2 * 60_000, evaluateWithinDeadline));
    if (!outcome.ran) {
      return NextResponse.json({ status: "skipped", reason: lockError ? "lock-unavailable" : "lock-held" }, { status: lockError ? 503 : 200, headers });
    }
    const result = outcome.result!;
    const degraded = result.staleCount > 0 || result.erroringCount > 0 || result.cron.failed > 0 || result.storage.status === "error";
    const unknown = result.storage.status === "unknown" || result.cron.pending > 0;
    return NextResponse.json({ status: degraded ? "degraded" : unknown ? "unknown" : "completed", ...result }, { status: degraded ? 503 : 200, headers });
  } catch {
    // No exception body, account identity, destination key or credential leaks.
    return NextResponse.json({ status: "unavailable" }, { status: 503, headers });
  }
}

/**
 * GET /api/cron/subscription-price-restore — the daily Vercel cron that moves
 * subscribers on retired V2 Pro/Max prices to the restored prices at their
 * next renewal (lib/stripe/subscription-price-restore.ts).
 *
 * Service-only: the same fail-closed CRON_SECRET bearer as the worker
 * observer, no session. DRY-RUN unless SUBSCRIPTION_PRICE_RESTORE_ENABLED is
 * "true". The response carries counts only; the per-subscription list is in
 * the function log, so no customer id leaves through this body.
 */
import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronObserver } from "@/lib/auth/cron-observer";
import { runSubscriptionPriceRestore } from "@/lib/stripe/subscription-price-restore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  if (!isAuthorizedCronObserver(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  try {
    const r = await runSubscriptionPriceRestore();
    const body = {
      status: r.aborted ? "aborted" : r.failed > 0 ? "partial" : "completed",
      mode: r.mode,
      aborted: r.aborted,
      scanned: r.scanned,
      toSwap: r.changes.length,
      swapped: r.swapped,
      failed: r.failed,
      skipped: r.skipped.length,
    };
    return NextResponse.json(body, { status: r.aborted || r.failed > 0 ? 503 : 200, headers });
  } catch (err) {
    console.error(
      "[subscription-price-restore] run failed:",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ status: "unavailable" }, { status: 503, headers });
  }
}

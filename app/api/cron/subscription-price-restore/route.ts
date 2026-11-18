/**
 * GET /api/cron/subscription-price-restore — the hourly Vercel cron that moves
 * subscribers on retired V2 Pro/Max prices to the restored prices at their
 * next renewal (lib/stripe/subscription-price-restore.ts).
 *
 * Service-only: the same fail-closed CRON_SECRET bearer as the worker
 * observer, no session. DRY-RUN unless SUBSCRIPTION_PRICE_RESTORE_ENABLED is
 * "true". The response carries counts only, so no customer id leaves through
 * this body. The function log names each swap (or DRY-RUN would-swap), each
 * failure and each NEEDS MANUAL subscription; plain skips are only counted, in
 * the closing summary line.
 */
import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronObserver } from "@/lib/auth/cron-observer";
import { runSubscriptionPriceRestore } from "@/lib/stripe/subscription-price-restore";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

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
    // Retired-price subscriptions this job will NEVER move (a schedule, or
    // several items): every run would skip them quietly, so a person is told.
    // Ids only, no customer data. recordAlert dedupes the daily repeat.
    if (r.needsManual.length > 0) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.CRON_SUBSCRIPTION_PRICE_RESTORE,
        code: ALERT_CODES.STRIPE_PRICE_RESTORE_NEEDS_MANUAL,
        message: `${r.needsManual.length} subscription(s) on a retired V2 price cannot be moved by the restore job. Move each one by hand in Stripe (runbook §4).`,
        context: { subscriptions: r.needsManual },
      });
    }
    const body = {
      status: r.aborted ? "aborted" : r.failed > 0 ? "partial" : "completed",
      mode: r.mode,
      aborted: r.aborted,
      scanned: r.scanned,
      toSwap: r.changes.length,
      swapped: r.swapped,
      failed: r.failed,
      skipped: r.skipped.length,
      needsManual: r.needsManual.length,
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

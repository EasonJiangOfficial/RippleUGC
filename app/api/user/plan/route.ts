/**
 * GET /api/user/plan — returns current user's plan status and trial usage.
 * Also syncs plan from Stripe if the DB is out of date (e.g. missed webhook).
 */
import { NextRequest, NextResponse } from "next/server";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { requireSession } from "@/lib/session";
import { getPlanStatus, syncPlanFromStripe } from "@/lib/plan";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Attempt to sync from Stripe if DB plan looks stale. A sync failure (e.g.
  // Stripe API outage) must NOT hard-fail the request — we still return the
  // best-known DB plan below — but we DO record an alert so the desync is
  // visible to operators instead of being silently swallowed.
  const sync = await syncPlanFromStripe(userId!);
  if (!sync.success) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.INTERNAL_PLAN_SYNC,
      code: ALERT_CODES.PLAN_SYNC_FAILED,
      message: `syncPlanFromStripe failed for user ${userId}: ${sync.error}`,
      context: { userId },
    });
  }

  const status = await getPlanStatus(userId!);
  if (!status) return NextResponse.json({ error: "User not found" }, { status: 404 });

  return NextResponse.json(status);
}

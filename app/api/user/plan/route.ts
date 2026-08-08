/**
 * GET /api/user/plan — returns current user's plan status and trial usage.
 * Also syncs plan from Stripe if the DB is out of date (e.g. missed webhook).
 *
 * Impersonation ("View as"): when a community/brand leader is doing a read-only
 * "View as" of a creator, this endpoint returns FULL (Max-level) view access so
 * every Pro/Max-gated creator page renders for the leader exactly as it would
 * for the creator. This is the single choke point the client plan gates
 * (Research Desk, Sidebar nav) read from, so unlocking it here unlocks them all.
 * It is a view-only grant — the middleware non-GET block keeps impersonation
 * read-only, and the leader is already a paying owner. We do NOT sync Stripe or
 * read the creator's real plan in this path.
 */
import { NextRequest, NextResponse } from "next/server";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community";
import {
  getPlanStatus,
  impersonationViewPlanStatus,
  syncPlanFromStripe,
} from "@/lib/plan";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Read-only "View as": grant full view access so every gated creator page
  // renders. Resolved BEFORE the Stripe sync so an impersonation view never
  // touches the leader's billing. `resolveActingUserId` validates the signed
  // httpOnly cookie + live audit row, so this only fires for a genuine session.
  const acting = await resolveActingUserId(userId!);
  if (acting.error) return acting.error;
  if (acting.impersonating) {
    return NextResponse.json(impersonationViewPlanStatus());
  }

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

  // Drive STATUS — OPT-IN via ?drive=1. driveLinked = ANY watch folder with
  // live tokens. Impersonation views return the plain status above.
  //
  // ⚠️ CORRECTED 2026-08-08. This said "Drive-GATE signals for the planner …
  // (only app/posts/create asks)". Both halves were wrong and the first was
  // misleading enough to matter: there is NO planner Drive gate anywhere in
  // this codebase — nothing waits on `driveLinked` to unlock anything. And the
  // sole caller is the signup wizard's tour panel
  // (components/onboarding/StepTour.tsx), not app/posts/create, which reads
  // Drive state from DriveAutoPostSettings' own fetches instead.
  //
  // The payload is unchanged; only the description of it is.
  if (req.nextUrl.searchParams.get("drive") === "1") {
    const [me, linkedCount] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId! },
        select: { createdAt: true },
      }),
      prisma.driveWatchFolder.count({
        where: { userId: userId!, driveTokenExpiry: { not: null } },
      }),
    ]);
    return NextResponse.json({
      ...status,
      createdAt: me?.createdAt?.toISOString() ?? null,
      driveLinked: linkedCount > 0,
    });
  }

  return NextResponse.json(status);
}

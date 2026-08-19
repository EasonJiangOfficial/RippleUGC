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
import { canSeeAutoEditingUi } from "@/lib/editor/send-clips-copy";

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

  // `autoEditingUi` — the ONE extra boolean the Sidebar needs to decide whether
  // to render the /editing nav row. It lives HERE, on a payload the Sidebar
  // already fetches once per page, rather than in GET /api/creator/editors:
  // that route runs four queries including two unbounded ScheduledPost scans,
  // and the Sidebar renders on every page.
  //
  // Same predicate the rest of the auto-editing UI uses — assigned editor AND
  // the creator's own toggle (lib/editor/send-clips-copy.ts). NOT `isPro`: the
  // owner rejected a plan gate here ("dont gate it to plans gate it to people
  // with assigned editors"). One findUnique, both facts, both indexed:
  // `managedByEditor` is EditorAssignment.creatorUserId, which has an index.
  const editing = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      autoEditingEnabled: true,
      managedByEditor: { take: 1, select: { id: true } },
    },
  });
  const autoEditingUi = canSeeAutoEditingUi(
    (editing?.managedByEditor.length ?? 0) > 0,
    editing?.autoEditingEnabled ?? true,
  );

  // Drive-gate signals for the planner — OPT-IN via ?drive=1 (only
  // app/posts/create asks). driveLinked = ANY watch folder with live tokens.
  // Impersonation views return the plain status above (gate fails open).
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
      autoEditingUi,
      createdAt: me?.createdAt?.toISOString() ?? null,
      driveLinked: linkedCount > 0,
    });
  }

  return NextResponse.json({ ...status, autoEditingUi });
}

/**
 * POST /api/brand/pay-cycles/[id]/retry-wise-batch
 *
 * Codex G4(F2): operator re-run of a stranded Wise batch. When a WISE-routed cycle's
 * close-time batch sent NOTHING (short/unfunded Wise balance, an enqueue failure, or
 * the admin kill switch was OFF at run time), the cycle stays CLOSED with its rows
 * PENDING+WISE and there is NO way to re-drive it: the close route 400s a non-OPEN
 * cycle (no reopen), and the completed job's deterministic jobId + removeOnComplete
 * retention block a naive re-enqueue. This endpoint re-enqueues the batch with a
 * FRESH jobId so it runs again.
 *
 * Re-running is inherently safe: the batch claims each row via the existing guarded
 * PENDING/APPROVED→SENT updateMany, so already-SENT rows are never re-claimed and a
 * partial prior send is never double-paid.
 *
 * Guards (money-config seam — copied from PATCH /api/brand/payout-method):
 *  - requireBrandSession + teamRole OWNER — only an owner can re-drive money.
 *  - guardAdminImpersonation — an admin acting-AS a brand must not initiate payouts.
 *  - blockIfCommunityOrg — community orgs are metrics-only.
 *  - 404 for an unknown id or a cross-tenant cycle (never leak existence).
 *  - 400 unless the cycle is CLOSED AND it still has unsent WISE-sentinel rows (F13:
 *    keyed to THIS cycle's own route — the provider=WISE PENDING/APPROVED rows it was
 *    closed with — NOT the brand's current live route).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { WISE_PAYMENT_PROVIDER } from "@/lib/payout/wise-batch-queue";
import { enqueueWiseBatchPayoutRetry } from "@/lib/payout/wise-batch-queue";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // OWNER-only: re-driving a cycle's money is a money action, gated exactly like
  // changing the payout rail / closing a cycle. VA seats (MANAGER) must not.
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can retry a Wise payout" },
      { status: 403 },
    );
  }

  // Act-as must not initiate payouts.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no payouts.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id: payCycleId } = await params;

  // 404 for unknown OR cross-tenant (scope by brandId; never leak existence).
  const cycle = await prisma.payCycle.findFirst({
    where: { id: payCycleId, brandId: brandId! },
    select: { id: true, status: true },
  });
  if (!cycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  // Only a CLOSED cycle can be retried (the batch pays a closed cycle's rows).
  if (cycle.status !== "CLOSED") {
    return NextResponse.json(
      { error: "Only a closed pay cycle can be retried" },
      { status: 400 },
    );
  }

  // F13: gate on THIS cycle's OWN route, not the brand's CURRENT one. A cycle closed as
  // a Wise batch stamped its rows provider=WISE at close; the presence of still-unsent
  // WISE-sentinel rows (PENDING/APPROVED) is the durable proof this cycle is a genuine
  // Wise batch to re-drive. Gating on resolvePayoutRoute(brandId) (the pre-H bug) let a
  // brand that LATER switched TO Wise re-drive a historical MANUAL/LEGACY cycle —
  // auto-paying creators never previewed as a Wise batch — and BLOCKED recovery of a
  // real Wise cycle once the brand switched AWAY from Wise. The batch itself rechecks
  // the kill switch FRESH at run time (F8-wise), so no route resolution is needed here.
  const wiseSentinelRowCount = await prisma.payment.count({
    where: {
      payCycleId,
      provider: WISE_PAYMENT_PROVIDER,
      status: { in: ["PENDING", "APPROVED"] },
    },
  });
  if (wiseSentinelRowCount === 0) {
    return NextResponse.json(
      {
        error:
          "This cycle has no unsent Wise payouts to retry — it was not closed as a Wise batch, or all its Wise creators are already paid. Pay any remaining creators manually.",
      },
      { status: 400 },
    );
  }

  const jobId = await enqueueWiseBatchPayoutRetry(payCycleId);

  return NextResponse.json({ ok: true, payCycleId, jobId });
}

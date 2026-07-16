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
 *  - 400 unless the cycle is CLOSED AND the brand's resolved payout route is
 *    WISE_BATCH (the kill switch is ON + a CONNECTED Wise integration exists).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { resolvePayoutRoute } from "@/lib/pay-cycle-service";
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

  // The brand's resolved payout route must currently be WISE_BATCH (kill switch ON
  // + CONNECTED Wise integration). Resolves FRESH — a brand whose Wise lane is off
  // or whose integration soft-disconnected can't re-drive a Wise batch.
  const route = await resolvePayoutRoute(brandId!);
  if (route !== "WISE_BATCH") {
    return NextResponse.json(
      {
        error:
          "This brand is not currently on the Wise batch payout lane — pay these creators manually or check your Wise connection and payout settings.",
      },
      { status: 400 },
    );
  }

  const jobId = await enqueueWiseBatchPayoutRetry(payCycleId);

  return NextResponse.json({ ok: true, payCycleId, jobId });
}

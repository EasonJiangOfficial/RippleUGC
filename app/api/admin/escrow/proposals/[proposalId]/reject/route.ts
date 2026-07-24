/**
 * POST /api/admin/escrow/proposals/[proposalId]/reject — U6 fast-follow
 * (H12): the "no" branch of the two-step "propose -> approve/reject"
 * workflow. Same server-side gates as approve (admin-only, rejecter !=
 * proposer, PENDING + not-expired) but no ledger post / freeze-state change
 * — a rejection is a pure status flip, so it doesn't file a money-movement
 * alert.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import {
  rejectAdjustmentProposal,
  ProposalNotFoundError,
  ProposalNotPendingError,
  ProposalExpiredError,
  ProposalSelfResolutionError,
} from "@/lib/escrow/proposal";

type Params = { params: Promise<{ proposalId: string }> };

async function postHandler(_req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  const rejectedByUserId = guard.userId!;

  const { proposalId } = await params;

  try {
    const proposal = await rejectAdjustmentProposal({ proposalId, rejectedByUserId });
    return NextResponse.json({ proposal });
  } catch (err) {
    if (err instanceof ProposalNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof ProposalSelfResolutionError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ProposalExpiredError) {
      return NextResponse.json(
        { error: "This proposal expired before it was resolved." },
        { status: 409 },
      );
    }
    if (err instanceof ProposalNotPendingError) {
      return NextResponse.json(
        { error: "This proposal was already resolved by another admin — refresh and try again." },
        { status: 409 },
      );
    }
    throw err;
  }
}

export const POST = withJsonErrorBoundary(
  "admin/escrow/proposals/[proposalId]/reject POST",
  postHandler,
);

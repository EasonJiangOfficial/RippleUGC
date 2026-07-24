/**
 * POST /api/admin/escrow/[brandId]/unfreeze — U6 fast-follow (H12).
 *
 * An account with `outstandingDebtCents > 0` (a post-payout clawback the
 * account couldn't fully absorb — see lib/escrow/debt.ts) must NOT be
 * casually reopened by one admin: real money could move again before the
 * debt is settled. That case ALWAYS routes through the same second-approver
 * proposal queue as an over-cap adjustment (202, `EscrowAdjustmentProposal`
 * with `action: "UNFREEZE"`) — a DIFFERENT admin must approve it via
 * POST /api/admin/escrow/proposals/[proposalId]/approve.
 *
 * With zero outstanding debt, unfreezing is single-admin and immediate
 * (200) — mirrors `unfreezeEscrowAccountInTx`'s own idempotent contract:
 * unfreezing an already-ACTIVE account is a no-op 200, not an error.
 *
 * Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { getEscrowAccountByBrandId, unfreezeEscrowAccount } from "@/lib/escrow/account";
import { createUnfreezeProposal, ProposalReasonRequiredError } from "@/lib/escrow/proposal";
import { serializeEscrowAccountForJson } from "@/lib/escrow/serialize";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

type Params = { params: Promise<{ brandId: string }> };

const unfreezeSchema = z.object({
  reason: z.string().trim().min(1, "reason is required").max(2000),
});

async function postHandler(req: NextRequest, { params }: Params): Promise<NextResponse> {
  const guard = await requireAdmin();
  if (guard.error) return guard.error;
  const adminUserId = guard.userId!;

  const { brandId } = await params;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, role: true },
  });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found." }, { status: 404 });
  }

  const body = await parseJsonBody(req);
  const parsed = unfreezeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request body." },
      { status: 400 },
    );
  }

  const existingAccount = await getEscrowAccountByBrandId(brandId);
  if (!existingAccount) {
    return NextResponse.json(
      { error: "No escrow account exists for this brand yet." },
      { status: 404 },
    );
  }

  if (existingAccount.outstandingDebtCents > 0) {
    try {
      const proposal = await createUnfreezeProposal({
        brandId,
        reason: parsed.data.reason,
        proposedByUserId: adminUserId,
      });
      return NextResponse.json({ proposal, routedToProposal: true }, { status: 202 });
    } catch (err) {
      if (err instanceof ProposalReasonRequiredError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  }

  const wasFrozen = existingAccount.status === "FROZEN";
  const account = await unfreezeEscrowAccount({
    escrowAccountId: existingAccount.id,
    reason: parsed.data.reason,
    createdById: adminUserId,
  });

  if (wasFrozen) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.API_ADMIN_ESCROW_UNFREEZE,
      code: ALERT_CODES.ESCROW_ACCOUNT_FREEZE_TOGGLED,
      message: `Escrow account UNFROZEN: brand ${brandId} — "${parsed.data.reason}"`,
      context: { adminUserId, brandId, reason: parsed.data.reason, action: "UNFREEZE" },
      entityType: "escrowAccount",
      entityId: account.id,
    });
  }

  return NextResponse.json({
    account: serializeEscrowAccountForJson(account),
    routedToProposal: false,
  });
}

export const POST = withJsonErrorBoundary("admin/escrow/[brandId]/unfreeze POST", postHandler);

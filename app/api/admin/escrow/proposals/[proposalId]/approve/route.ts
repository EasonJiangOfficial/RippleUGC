/**
 * POST /api/admin/escrow/proposals/[proposalId]/approve — U6 fast-follow
 * (H12): the second half of the two-step "propose -> approve" workflow.
 *
 * Enforces (all server-side, defense-in-depth behind `lib/escrow/proposal.ts`
 * doing the SAME checks again inside its transaction):
 *   - admin-only,
 *   - the approver must be a DIFFERENT admin than the proposer,
 *   - the proposal must still be PENDING and not aged out (72h default,
 *     ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS — checked lazily here, no
 *     cron).
 *
 * On success, executes the proposal's action (posts the ADJUSTMENT ledger
 * entry, or unfreezes the account) via the SAME audited primitives every
 * other escrow write goes through, and files the SAME
 * ESCROW_MANUAL_ADJUSTMENT-class alert a direct adjustment would (only for
 * the ADJUSTMENT action — an UNFREEZE approval has no balance to alert on
 * beyond the freeze-toggle alert already covered by the unfreeze route's
 * doc comment; a proposal-routed unfreeze fires the SAME
 * ESCROW_ACCOUNT_FREEZE_TOGGLED code here since this route — not the
 * original unfreeze POST — is what actually flips the status).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  approveAdjustmentProposal,
  ProposalNotFoundError,
  ProposalNotPendingError,
  ProposalExpiredError,
  ProposalSelfResolutionError,
} from "@/lib/escrow/proposal";
import { InsufficientEscrowError, StaleEscrowVersionError } from "@/lib/escrow/errors";
import { serializeEscrowAccountForJson } from "@/lib/escrow/serialize";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

type Params = { params: Promise<{ proposalId: string }> };

async function postHandler(_req: NextRequest, { params }: Params): Promise<NextResponse> {
  /**
   * ⚠️ `escrow.adjust`, NOT `page:escrow`. This route EXECUTES the proposal:
   * it posts the ADJUSTMENT ledger entry or performs the UNFREEZE. A proposal
   * only exists because the amount was OVER ESCROW_MAX_ADJUSTMENT_CENTS, or
   * was a positive credit onto a FROZEN account — i.e. the two riskiest money
   * moves in the panel. Gating it on the READ grant inverted the two-man rule:
   * creating the adjustment cost `escrow.adjust`, executing it cost nothing
   * but the ability to look at the page. The second admin in "two-man" must
   * hold at least as much as the first.
   */
  const guard = await requireAdmin("escrow.adjust");
  if (guard.error) return guard.error;
  const approverUserId = guard.userId!;

  const { proposalId } = await params;

  try {
    const { proposal, ledgerEntry, account } = await approveAdjustmentProposal({
      proposalId,
      approverUserId,
    });

    if (proposal.action === "UNFREEZE") {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.API_ADMIN_ESCROW_PROPOSAL_APPROVE,
        code: ALERT_CODES.ESCROW_ACCOUNT_FREEZE_TOGGLED,
        message: `Escrow account UNFROZEN via proposal ${proposal.id}: brand ${proposal.brandId} — "${proposal.reason}"`,
        context: {
          approverUserId,
          proposedByUserId: proposal.proposedByUserId,
          brandId: proposal.brandId,
          proposalId: proposal.id,
          reason: proposal.reason,
          action: "UNFREEZE",
        },
        entityType: "escrowAccount",
        entityId: account.id,
      });
    } else if (ledgerEntry) {
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.API_ADMIN_ESCROW_PROPOSAL_APPROVE,
        code: ALERT_CODES.ESCROW_MANUAL_ADJUSTMENT,
        message: `Escrow adjustment proposal APPROVED: brand ${proposal.brandId} ${
          proposal.amountCents > 0 ? "+" : ""
        }${proposal.amountCents}c — "${proposal.reason}"`,
        context: {
          approverUserId,
          proposedByUserId: proposal.proposedByUserId,
          brandId: proposal.brandId,
          proposalId: proposal.id,
          amountCents: proposal.amountCents,
          reason: proposal.reason,
          ledgerEntryId: ledgerEntry.id,
          balanceAfterCents: ledgerEntry.balanceAfterCents,
        },
        entityType: "escrowAccount",
        entityId: account.id,
      });
    }

    return NextResponse.json({
      proposal,
      ledgerEntry,
      account: serializeEscrowAccountForJson(account),
    });
  } catch (err) {
    if (err instanceof ProposalNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof ProposalSelfResolutionError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof ProposalExpiredError) {
      return NextResponse.json(
        { error: "This proposal expired before it was resolved and can no longer be approved." },
        { status: 409 },
      );
    }
    if (err instanceof ProposalNotPendingError) {
      return NextResponse.json(
        { error: "This proposal was already resolved by another admin. Refresh and try again." },
        { status: 409 },
      );
    }
    if (err instanceof InsufficientEscrowError) {
      return NextResponse.json(
        {
          error: `Approving would drive the ${err.bucket} balance negative (have ${err.haveCents}c, requested ${err.requestedCents}c). Refusing.`,
        },
        { status: 409 },
      );
    }
    if (err instanceof StaleEscrowVersionError) {
      return NextResponse.json(
        { error: "The account changed concurrently. Please retry." },
        { status: 409 },
      );
    }
    throw err;
  }
}

export const POST = routeHandler(
  "admin/escrow/proposals/[proposalId]/approve POST",
  postHandler,
);

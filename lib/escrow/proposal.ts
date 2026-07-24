/**
 * Escrow epic (U6 fast-follow, H12) — the second-approver workflow for a
 * manual adjustment the direct break-glass path (`lib/escrow/adjust.ts`)
 * refuses to post outright:
 *   - |amountCents| > ESCROW_MAX_ADJUSTMENT_CENTS (the existing H12 cap), or
 *   - a POSITIVE adjustment on a FROZEN account (ANY magnitude) — inflating a
 *     frozen balance is exactly the failure mode freezing exists to prevent,
 *     so it always needs a second, different admin's sign-off regardless of
 *     size. (A negative/debiting adjustment on a FROZEN account is still
 *     posted directly — see the routing decision in the adjust route — since
 *     writing a balance DOWN while frozen isn't the risk this guards
 *     against, and `postLedgerEntryInTx` already permits ADJUSTMENT on a
 *     FROZEN account by design.)
 *
 * A proposal sits PENDING until a DIFFERENT admin approves or rejects it
 * (never the proposer — enforced here, defense-in-depth behind the routes'
 * own checks) or it ages out (EXPIRED, lazily detected the next time someone
 * tries to resolve it — no new cron; see `isProposalExpired`).
 *
 * Two `action`s share this one queue/table — an ADDITIVE extension beyond
 * the campaign brief's literal field list (flagged in the U6 fast-follow PR
 * description as an interpretive decision for an underspecified corner):
 *   - ADJUSTMENT (the default) — approval posts a REAL ADJUSTMENT ledger
 *     entry via the exact same `postLedgerEntryInTx` core every other escrow
 *     write goes through. `refType`/`refId` point back at this proposal row
 *     so BOTH actors (proposer + approver) are recoverable by joining
 *     through it, even though `EscrowLedgerEntry.createdById` is a single
 *     column (it gets the APPROVER's id — the admin who actually executed
 *     the write, consistent with `createdById` meaning "who caused this
 *     write" everywhere else in lib/escrow).
 *   - UNFREEZE — an account with `outstandingDebtCents > 0` must not be
 *     casually unfrozen by one admin (real money could move again before the
 *     debt is settled); approval flips the account back ACTIVE via the SAME
 *     `unfreezeEscrowAccountInTx` primitive U1 ships. No balance change —
 *     `amountCents` stays 0 for this action.
 *
 * `approvedByUserId` records whichever admin RESOLVED the proposal — approved
 * OR rejected (a deliberate, minimal-schema-footprint reuse of the one "who
 * acted" column rather than adding a second `rejectedByUserId`; `status`
 * disambiguates which action it actually was).
 *
 * A brand-debt REPAYMENT never goes through this module — it's a distinct
 * intent from a break-glass correction, and `lib/escrow/debt.ts`'s
 * `repayBrandDebtInTx` is ALREADY its own audited, single-admin primitive
 * (bounded by the debt's own outstanding balance, `createdById`-required).
 * See app/api/admin/escrow/[brandId]/debt/repay/route.ts.
 */
import { prisma } from "@/lib/prisma";
import { getOrCreateEscrowAccountInTx, unfreezeEscrowAccountInTx } from "@/lib/escrow/account";
import { postLedgerEntryInTx, type PostLedgerEntryResult } from "@/lib/escrow/ledger";
import { ESCROW_TX_OPTIONS, type PrismaTx } from "@/lib/escrow/tx";

type ProposalRow = Awaited<ReturnType<PrismaTx["escrowAdjustmentProposal"]["findUniqueOrThrow"]>>;
type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;

export class ProposalReasonRequiredError extends Error {
  constructor() {
    super("A reason is required for an escrow adjustment proposal.");
    this.name = "ProposalReasonRequiredError";
  }
}

export class ProposalAmountInvalidError extends Error {
  constructor(amountCents: unknown) {
    super(`amountCents must be a non-zero integer, got ${String(amountCents)}`);
    this.name = "ProposalAmountInvalidError";
  }
}

export class ProposalNotFoundError extends Error {
  constructor(proposalId: string) {
    super(`EscrowAdjustmentProposal not found: ${proposalId}`);
    this.name = "ProposalNotFoundError";
  }
}

export class ProposalNotPendingError extends Error {
  constructor(public readonly status: string) {
    super(`Proposal is ${status}, not PENDING — it may already have been resolved.`);
    this.name = "ProposalNotPendingError";
  }
}

export class ProposalExpiredError extends Error {
  constructor(proposalId: string) {
    super(`EscrowAdjustmentProposal ${proposalId} expired before it was resolved.`);
    this.name = "ProposalExpiredError";
  }
}

/** Thrown when the acting admin (approver or rejecter) is the SAME admin who
 * proposed it — the whole point of this workflow is a DIFFERENT second set
 * of eyes. */
export class ProposalSelfResolutionError extends Error {
  constructor() {
    super("The proposing admin cannot approve or reject their own proposal.");
    this.name = "ProposalSelfResolutionError";
  }
}

/** Defense-in-depth only — the routes' own `requireAdmin()` gate should make
 * a missing proposer id unreachable, exactly like `adjust.ts`'s equivalent
 * guard on `adminUserId`. */
export class ProposalProposerRequiredError extends Error {
  constructor() {
    super("proposedByUserId is required to create an escrow adjustment proposal.");
    this.name = "ProposalProposerRequiredError";
  }
}

const DEFAULT_EXPIRY_HOURS = 72;

/** Read fresh per-call (not module-cached) — mirrors adjust.ts's
 * `resolveMaxAdjustmentAbsCents` so an env change takes effect without a
 * redeploy, and this stays directly unit-testable. */
export function resolveProposalExpiryMs(): number {
  const raw = process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS;
  if (!raw) return DEFAULT_EXPIRY_HOURS * 60 * 60 * 1000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.warn(
      `[escrow/proposal] ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS=${raw} is not a positive number — falling back to the ${DEFAULT_EXPIRY_HOURS}h default.`,
    );
    return DEFAULT_EXPIRY_HOURS * 60 * 60 * 1000;
  }
  return parsed * 60 * 60 * 1000;
}

/** True for a PENDING proposal whose age exceeds the (env-configurable)
 * expiry window. Never true for an already-resolved proposal — expiry is
 * only ever a fate for something still PENDING. Detected LAZILY (no cron):
 * `loadPendingProposalForResolution` below checks this at the moment
 * someone tries to approve/reject and flips PENDING -> EXPIRED right then. */
export function isProposalExpired(
  proposal: { status: string; createdAt: Date },
  now: Date = new Date(),
): boolean {
  if (proposal.status !== "PENDING") return false;
  return now.getTime() - proposal.createdAt.getTime() > resolveProposalExpiryMs();
}

export interface CreateAdjustmentProposalInput {
  brandId: string;
  /** SIGNED cents — same sign convention as a raw ADJUSTMENT. Never zero. */
  amountCents: number;
  reason: string;
  proposedByUserId: string;
}

/** Create a PENDING ADJUSTMENT proposal. Lazily creates the brand's
 * EscrowAccount if one doesn't exist yet — mirrors `postManualEscrowAdjustment`
 * (a brand can have a proposal on file before its first real deposit). */
export async function createAdjustmentProposal(
  input: CreateAdjustmentProposalInput,
): Promise<ProposalRow> {
  const reason = input.reason.trim();
  if (!reason) throw new ProposalReasonRequiredError();
  if (!Number.isInteger(input.amountCents) || input.amountCents === 0) {
    throw new ProposalAmountInvalidError(input.amountCents);
  }
  if (!input.proposedByUserId) {
    throw new ProposalProposerRequiredError();
  }

  return prisma.$transaction(async (tx) => {
    const account = await getOrCreateEscrowAccountInTx(tx, input.brandId);
    return tx.escrowAdjustmentProposal.create({
      data: {
        escrowAccountId: account.id,
        brandId: input.brandId,
        action: "ADJUSTMENT",
        amountCents: input.amountCents,
        reason,
        proposedByUserId: input.proposedByUserId,
      },
    });
  }, ESCROW_TX_OPTIONS);
}

export interface CreateUnfreezeProposalInput {
  brandId: string;
  reason: string;
  proposedByUserId: string;
}

/** Create a PENDING UNFREEZE proposal (used when the account has outstanding
 * brand debt — see the unfreeze route). `amountCents` is always 0. */
export async function createUnfreezeProposal(
  input: CreateUnfreezeProposalInput,
): Promise<ProposalRow> {
  const reason = input.reason.trim();
  if (!reason) throw new ProposalReasonRequiredError();
  if (!input.proposedByUserId) {
    throw new ProposalProposerRequiredError();
  }

  return prisma.$transaction(async (tx) => {
    const account = await getOrCreateEscrowAccountInTx(tx, input.brandId);
    return tx.escrowAdjustmentProposal.create({
      data: {
        escrowAccountId: account.id,
        brandId: input.brandId,
        action: "UNFREEZE",
        amountCents: 0,
        reason,
        proposedByUserId: input.proposedByUserId,
      },
    });
  }, ESCROW_TX_OPTIONS);
}

/**
 * Shared preamble for both approve/reject: load the proposal, enforce
 * proposer != acting admin, enforce PENDING, and lazily expire it if its age
 * has crossed the window. Throws on every non-actionable state so the two
 * call sites never have to re-derive this logic.
 */
async function loadPendingProposalForResolution(
  tx: PrismaTx,
  proposalId: string,
  actingUserId: string,
): Promise<ProposalRow> {
  const proposal = await tx.escrowAdjustmentProposal.findUnique({ where: { id: proposalId } });
  if (!proposal) throw new ProposalNotFoundError(proposalId);
  if (proposal.proposedByUserId === actingUserId) throw new ProposalSelfResolutionError();
  if (proposal.status !== "PENDING") throw new ProposalNotPendingError(proposal.status);
  if (isProposalExpired(proposal)) {
    await tx.escrowAdjustmentProposal.updateMany({
      where: { id: proposal.id, status: "PENDING" },
      data: { status: "EXPIRED", resolvedAt: new Date() },
    });
    throw new ProposalExpiredError(proposal.id);
  }
  return proposal;
}

export interface ResolveProposalResult {
  proposal: ProposalRow;
  /** Only set for an ADJUSTMENT proposal's approval — null for UNFREEZE
   * (no ledger entry) and for every reject. */
  ledgerEntry: PostLedgerEntryResult["entry"] | null;
  account: AccountRow;
}

export interface ApproveAdjustmentProposalInput {
  proposalId: string;
  approverUserId: string;
}

/**
 * Approve a PENDING proposal — the ONE place a proposal's action is actually
 * executed. Fully transactional: if the ledger post (ADJUSTMENT) or the
 * unfreeze (UNFREEZE) throws, OR the final status CAS loses a race, the
 * WHOLE transaction rolls back — a proposal can never end up APPROVED
 * without its action having actually happened, or vice versa.
 */
export async function approveAdjustmentProposal(
  input: ApproveAdjustmentProposalInput,
): Promise<ResolveProposalResult> {
  return prisma.$transaction(async (tx) => {
    const proposal = await loadPendingProposalForResolution(
      tx,
      input.proposalId,
      input.approverUserId,
    );

    let ledgerEntry: PostLedgerEntryResult["entry"] | null = null;
    let account: AccountRow;
    if (proposal.action === "UNFREEZE") {
      account = await unfreezeEscrowAccountInTx(tx, {
        escrowAccountId: proposal.escrowAccountId,
        reason: proposal.reason,
        createdById: input.approverUserId,
      });
    } else {
      const posted = await postLedgerEntryInTx(tx, {
        escrowAccountId: proposal.escrowAccountId,
        type: "ADJUSTMENT",
        amountCents: proposal.amountCents,
        // Deterministic — an accidental double-submit of the SAME approval
        // (double-click, retry) re-derives the SAME key and is a no-op
        // replay, defense-in-depth alongside the status CAS below.
        idempotencyKey: `adjustment-proposal:${proposal.id}`,
        refType: "ESCROW_ADJUSTMENT_PROPOSAL",
        refId: proposal.id,
        memo: proposal.reason,
        createdById: input.approverUserId,
      });
      ledgerEntry = posted.entry;
      account = posted.account;
    }

    const cas = await tx.escrowAdjustmentProposal.updateMany({
      where: { id: proposal.id, status: "PENDING" },
      data: { status: "APPROVED", approvedByUserId: input.approverUserId, resolvedAt: new Date() },
    });
    if (cas.count !== 1) {
      // Lost a race between our read above and this write — bail; the whole
      // transaction (including any ledger post/unfreeze above) rolls back.
      throw new ProposalNotPendingError("PENDING (raced)");
    }

    const updated = await tx.escrowAdjustmentProposal.findUniqueOrThrow({
      where: { id: proposal.id },
    });
    return { proposal: updated, ledgerEntry, account };
  }, ESCROW_TX_OPTIONS);
}

export interface RejectAdjustmentProposalInput {
  proposalId: string;
  rejectedByUserId: string;
}

/** Reject a PENDING proposal — no ledger post, no account change. Same
 * proposer/pending/expiry gates as approval. */
export async function rejectAdjustmentProposal(
  input: RejectAdjustmentProposalInput,
): Promise<ProposalRow> {
  return prisma.$transaction(async (tx) => {
    const proposal = await loadPendingProposalForResolution(
      tx,
      input.proposalId,
      input.rejectedByUserId,
    );
    const cas = await tx.escrowAdjustmentProposal.updateMany({
      where: { id: proposal.id, status: "PENDING" },
      data: { status: "REJECTED", approvedByUserId: input.rejectedByUserId, resolvedAt: new Date() },
    });
    if (cas.count !== 1) throw new ProposalNotPendingError("PENDING (raced)");
    return tx.escrowAdjustmentProposal.findUniqueOrThrow({ where: { id: proposal.id } });
  }, ESCROW_TX_OPTIONS);
}

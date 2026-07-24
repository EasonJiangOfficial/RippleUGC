/**
 * Tests for lib/escrow/proposal.ts — U6 fast-follow (H12) the second-approver
 * workflow. Reuses the same in-memory fake-prisma harness as adjust.test.ts /
 * ledger.test.ts so approval's ledger post is asserted against genuine
 * postLedgerEntry bucket semantics, not a hand-rolled mock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => {
  return { current: null as unknown };
});

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

import {
  createAdjustmentProposal,
  createUnfreezeProposal,
  approveAdjustmentProposal,
  rejectAdjustmentProposal,
  isProposalExpired,
  resolveProposalExpiryMs,
  ProposalReasonRequiredError,
  ProposalAmountInvalidError,
  ProposalNotFoundError,
  ProposalNotPendingError,
  ProposalExpiredError,
  ProposalSelfResolutionError,
} from "@/lib/escrow/proposal";
import { postManualEscrowAdjustment } from "@/lib/escrow/adjust";
import { InsufficientEscrowError } from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

describe("createAdjustmentProposal — validation", () => {
  it("rejects an empty reason", async () => {
    await expect(
      createAdjustmentProposal({
        brandId: "brand_1",
        amountCents: 1_000_000,
        reason: "   ",
        proposedByUserId: "admin_1",
      }),
    ).rejects.toBeInstanceOf(ProposalReasonRequiredError);
  });

  it("rejects a zero amount", async () => {
    await expect(
      createAdjustmentProposal({
        brandId: "brand_1",
        amountCents: 0,
        reason: "test",
        proposedByUserId: "admin_1",
      }),
    ).rejects.toBeInstanceOf(ProposalAmountInvalidError);
  });
});

describe("createAdjustmentProposal — happy path", () => {
  it("creates a PENDING ADJUSTMENT proposal, lazily creating the EscrowAccount", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "large true-up",
      proposedByUserId: "admin_1",
    });
    expect(proposal.status).toBe("PENDING");
    expect(proposal.action).toBe("ADJUSTMENT");
    expect(proposal.amountCents).toBe(1_000_000);
    expect(proposal.brandId).toBe("brand_1");
    expect(proposal.proposedByUserId).toBe("admin_1");
    expect(proposal.approvedByUserId).toBeNull();
    expect(fp.accounts.size).toBe(1);
  });

  it("trims the reason", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "  padded  ",
      proposedByUserId: "admin_1",
    });
    expect(proposal.reason).toBe("padded");
  });
});

describe("createUnfreezeProposal — happy path", () => {
  it("creates a PENDING UNFREEZE proposal with amountCents 0", async () => {
    const proposal = await createUnfreezeProposal({
      brandId: "brand_1",
      reason: "debt settled externally, needs sign-off",
      proposedByUserId: "admin_1",
    });
    expect(proposal.status).toBe("PENDING");
    expect(proposal.action).toBe("UNFREEZE");
    expect(proposal.amountCents).toBe(0);
  });
});

describe("approveAdjustmentProposal — proposer cannot approve", () => {
  it("throws ProposalSelfResolutionError when approver === proposer", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    await expect(
      approveAdjustmentProposal({ proposalId: proposal.id, approverUserId: "admin_1" }),
    ).rejects.toBeInstanceOf(ProposalSelfResolutionError);

    // Nothing moved — still PENDING, no ledger entry.
    const stored = fp.adjustmentProposals.get(proposal.id)!;
    expect(stored.status).toBe("PENDING");
    expect(fp.ledgerEntries.size).toBe(0);
  });
});

describe("approveAdjustmentProposal — not found / not pending", () => {
  it("throws ProposalNotFoundError for an unknown id", async () => {
    await expect(
      approveAdjustmentProposal({ proposalId: "nope", approverUserId: "admin_2" }),
    ).rejects.toBeInstanceOf(ProposalNotFoundError);
  });

  it("throws ProposalNotPendingError when already resolved", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    await approveAdjustmentProposal({ proposalId: proposal.id, approverUserId: "admin_2" });
    await expect(
      approveAdjustmentProposal({ proposalId: proposal.id, approverUserId: "admin_3" }),
    ).rejects.toBeInstanceOf(ProposalNotPendingError);
  });
});

describe("approveAdjustmentProposal — ADJUSTMENT action, happy path", () => {
  it("posts a real ADJUSTMENT ledger entry attributed to the APPROVER, refType/refId pointing at the proposal", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "large true-up",
      proposedByUserId: "admin_1",
    });
    const { proposal: resolved, ledgerEntry, account } = await approveAdjustmentProposal({
      proposalId: proposal.id,
      approverUserId: "admin_2",
    });

    expect(resolved.status).toBe("APPROVED");
    expect(resolved.approvedByUserId).toBe("admin_2");
    expect(resolved.resolvedAt).not.toBeNull();

    expect(ledgerEntry).not.toBeNull();
    expect(ledgerEntry!.type).toBe("ADJUSTMENT");
    expect(ledgerEntry!.amountCents).toBe(1_000_000);
    expect(ledgerEntry!.createdById).toBe("admin_2"); // approver, not proposer
    expect(ledgerEntry!.refType).toBe("ESCROW_ADJUSTMENT_PROPOSAL");
    expect(ledgerEntry!.refId).toBe(proposal.id);
    expect(ledgerEntry!.memo).toBe("large true-up");

    expect(account.availableCents).toBe(1_000_000);
  });

  it("propagates InsufficientEscrowError (and rolls the proposal status back to PENDING) when the ledger post would overdraw", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_2",
      amountCents: -1_000_000, // account has $0 — this would go negative
      reason: "big debit",
      proposedByUserId: "admin_1",
    });
    await expect(
      approveAdjustmentProposal({ proposalId: proposal.id, approverUserId: "admin_2" }),
    ).rejects.toBeInstanceOf(InsufficientEscrowError);

    // Transactional: the proposal must NOT have flipped to APPROVED.
    const stored = fp.adjustmentProposals.get(proposal.id)!;
    expect(stored.status).toBe("PENDING");
  });

  it("still succeeds against a FROZEN account (ADJUSTMENT is the one type the ledger core allows while frozen)", async () => {
    const seedAccount = await fp.client.escrowAccount.create({ data: { brandId: "brand_3" } });
    await fp.client.escrowAccount.updateMany({
      where: { id: seedAccount.id, version: seedAccount.version },
      data: { status: "FROZEN", version: { increment: 1 } },
    });
    const proposal = await createAdjustmentProposal({
      brandId: "brand_3",
      amountCents: 1_000_000,
      reason: "over-cap credit on a frozen account",
      proposedByUserId: "admin_1",
    });
    const { ledgerEntry } = await approveAdjustmentProposal({
      proposalId: proposal.id,
      approverUserId: "admin_2",
    });
    expect(ledgerEntry!.amountCents).toBe(1_000_000);
  });
});

describe("approveAdjustmentProposal — UNFREEZE action", () => {
  it("flips the account back ACTIVE, no ledger entry, amountCents stays 0", async () => {
    const seedAccount = await fp.client.escrowAccount.create({ data: { brandId: "brand_4" } });
    await fp.client.escrowAccount.updateMany({
      where: { id: seedAccount.id, version: seedAccount.version },
      data: {
        status: "FROZEN",
        version: { increment: 1 },
        outstandingDebtCents: 500,
      },
    });
    const proposal = await createUnfreezeProposal({
      brandId: "brand_4",
      reason: "debt settled",
      proposedByUserId: "admin_1",
    });
    const { proposal: resolved, ledgerEntry, account } = await approveAdjustmentProposal({
      proposalId: proposal.id,
      approverUserId: "admin_2",
    });
    expect(resolved.status).toBe("APPROVED");
    expect(ledgerEntry).toBeNull();
    expect(account.status).toBe("ACTIVE");
    expect(fp.ledgerEntries.size).toBe(0);
  });
});

describe("approveAdjustmentProposal — expiry", () => {
  const ORIGINAL_ENV = process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS;
  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS;
    else process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS = ORIGINAL_ENV;
  });

  it("lazily flips a stale PENDING proposal to EXPIRED and refuses to approve it", async () => {
    process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS = "1"; // 1 hour window
    const proposal = await createAdjustmentProposal({
      brandId: "brand_5",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    // Backdate createdAt past the 1h window directly in the store (no timers
    // needed — the fake stores real Date objects).
    const stored = fp.adjustmentProposals.get(proposal.id)!;
    stored.createdAt = new Date(Date.now() - 2 * 60 * 60 * 1000);

    await expect(
      approveAdjustmentProposal({ proposalId: proposal.id, approverUserId: "admin_2" }),
    ).rejects.toBeInstanceOf(ProposalExpiredError);

    expect(fp.adjustmentProposals.get(proposal.id)!.status).toBe("EXPIRED");
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("does not expire a proposal still within the window", async () => {
    process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS = "72";
    const proposal = await createAdjustmentProposal({
      brandId: "brand_6",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    const { proposal: resolved } = await approveAdjustmentProposal({
      proposalId: proposal.id,
      approverUserId: "admin_2",
    });
    expect(resolved.status).toBe("APPROVED");
  });
});

describe("rejectAdjustmentProposal", () => {
  it("throws ProposalSelfResolutionError when rejecter === proposer", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    await expect(
      rejectAdjustmentProposal({ proposalId: proposal.id, rejectedByUserId: "admin_1" }),
    ).rejects.toBeInstanceOf(ProposalSelfResolutionError);
  });

  it("flips status to REJECTED and records the rejecting admin", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    const rejected = await rejectAdjustmentProposal({
      proposalId: proposal.id,
      rejectedByUserId: "admin_2",
    });
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.approvedByUserId).toBe("admin_2");
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("throws ProposalNotPendingError when already resolved", async () => {
    const proposal = await createAdjustmentProposal({
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "x",
      proposedByUserId: "admin_1",
    });
    await rejectAdjustmentProposal({ proposalId: proposal.id, rejectedByUserId: "admin_2" });
    await expect(
      rejectAdjustmentProposal({ proposalId: proposal.id, rejectedByUserId: "admin_3" }),
    ).rejects.toBeInstanceOf(ProposalNotPendingError);
  });
});

describe("isProposalExpired / resolveProposalExpiryMs", () => {
  const ORIGINAL_ENV = process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS;
  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS;
    else process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS = ORIGINAL_ENV;
  });

  it("defaults to 72 hours", () => {
    delete process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS;
    expect(resolveProposalExpiryMs()).toBe(72 * 60 * 60 * 1000);
  });

  it("honors an override", () => {
    process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS = "24";
    expect(resolveProposalExpiryMs()).toBe(24 * 60 * 60 * 1000);
  });

  it("falls back to the default when the env var isn't a positive number", () => {
    process.env.ESCROW_ADJUSTMENT_PROPOSAL_EXPIRY_HOURS = "not-a-number";
    expect(resolveProposalExpiryMs()).toBe(72 * 60 * 60 * 1000);
  });

  it("is never expired for a non-PENDING proposal, regardless of age", () => {
    const veryOld = new Date(Date.now() - 1000 * 60 * 60 * 24 * 365);
    expect(isProposalExpired({ status: "APPROVED", createdAt: veryOld })).toBe(false);
    expect(isProposalExpired({ status: "REJECTED", createdAt: veryOld })).toBe(false);
  });
});

describe("cross-check with the direct adjust path", () => {
  it("postManualEscrowAdjustment (direct path) and an approved proposal both land in the SAME ledger/account model", async () => {
    // Sanity: the two code paths aren't secretly writing to different stores.
    await postManualEscrowAdjustment({
      brandId: "brand_9",
      amountCents: 100,
      reason: "direct",
      adminUserId: "admin_1",
    });
    const proposal = await createAdjustmentProposal({
      brandId: "brand_9",
      amountCents: 1_000_000,
      reason: "proposed",
      proposedByUserId: "admin_1",
    });
    const { account } = await approveAdjustmentProposal({
      proposalId: proposal.id,
      approverUserId: "admin_2",
    });
    expect(account.availableCents).toBe(1_000_100);
  });
});

/**
 * Tests for POST /api/admin/escrow/proposals/[proposalId]/approve (U6
 * fast-follow, H12). `lib/escrow/proposal.ts` itself is unit-tested against
 * the real ledger core in lib/escrow/__tests__/proposal.test.ts; this file
 * covers the ROUTE contract (auth gate, error-code mapping, alerting).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const approveAdjustmentProposalMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/proposal", async () => {
  const actual = await vi.importActual<typeof import("@/lib/escrow/proposal")>(
    "@/lib/escrow/proposal",
  );
  return {
    ...actual,
    approveAdjustmentProposal: (...args: unknown[]) => approveAdjustmentProposalMock(...args),
  };
});

const recordAlertMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => recordAlertMock(...args),
  }),
);

import { POST } from "@/app/api/admin/escrow/proposals/[proposalId]/approve/route";
import {
  ProposalNotFoundError,
  ProposalNotPendingError,
  ProposalExpiredError,
  ProposalSelfResolutionError,
} from "@/lib/escrow/proposal";
import { InsufficientEscrowError, StaleEscrowVersionError } from "@/lib/escrow/errors";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/proposals/prop_1/approve", {
    method: "POST",
  });
}
const ctx = { params: Promise.resolve({ proposalId: "prop_1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_2", error: null });
  approveAdjustmentProposalMock.mockResolvedValue({
    proposal: {
      id: "prop_1",
      action: "ADJUSTMENT",
      brandId: "brand_1",
      amountCents: 1_000_000,
      reason: "large true-up",
      proposedByUserId: "admin_1",
      approvedByUserId: "admin_2",
      status: "APPROVED",
    },
    ledgerEntry: { id: "entry_1", balanceAfterCents: 1_000_000 },
    account: { id: "acct_1", lifetimeDepositedCents: 0, lifetimePaidOutCents: 0 },
  });
});

describe("POST .../approve — auth gate", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(403);
    expect(approveAdjustmentProposalMock).not.toHaveBeenCalled();
  });
});

describe("POST .../approve — happy path (ADJUSTMENT action)", () => {
  it("calls approveAdjustmentProposal with the session admin as approverUserId, alerts, returns 200", async () => {
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(200);
    expect(approveAdjustmentProposalMock).toHaveBeenCalledWith({
      proposalId: "prop_1",
      approverUserId: "admin_2",
    });
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const alertCall = recordAlertMock.mock.calls[0][0] as { code: string };
    expect(alertCall.code).toBe("ESCROW_MANUAL_ADJUSTMENT");
  });
});

describe("POST .../approve — happy path (UNFREEZE action)", () => {
  it("alerts with the freeze-toggle code instead, no ledger entry", async () => {
    approveAdjustmentProposalMock.mockResolvedValueOnce({
      proposal: {
        id: "prop_2",
        action: "UNFREEZE",
        brandId: "brand_1",
        amountCents: 0,
        reason: "debt settled",
        proposedByUserId: "admin_1",
        approvedByUserId: "admin_2",
        status: "APPROVED",
      },
      ledgerEntry: null,
      account: { id: "acct_1", status: "ACTIVE", lifetimeDepositedCents: 0, lifetimePaidOutCents: 0 },
    });
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(200);
    const alertCall = recordAlertMock.mock.calls[0][0] as { code: string };
    expect(alertCall.code).toBe("ESCROW_ACCOUNT_FREEZE_TOGGLED");
  });
});

describe("POST .../approve — error mapping", () => {
  it("maps ProposalNotFoundError -> 404", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(new ProposalNotFoundError("prop_1"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(404);
  });

  it("maps ProposalSelfResolutionError -> 403 (proposer cannot approve their own proposal)", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(new ProposalSelfResolutionError());
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(403);
  });

  it("maps ProposalExpiredError -> 409", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(new ProposalExpiredError("prop_1"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(409);
  });

  it("maps ProposalNotPendingError -> 409", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(new ProposalNotPendingError("APPROVED"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(409);
  });

  it("maps InsufficientEscrowError -> 409", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(
      new InsufficientEscrowError("available", 0, 500),
    );
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(409);
  });

  it("maps StaleEscrowVersionError -> 409", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(new StaleEscrowVersionError("acct_1"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(409);
  });

  it("an unrecognized error escapes to the JSON error boundary as a 500", async () => {
    approveAdjustmentProposalMock.mockRejectedValueOnce(new Error("boom"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(500);
  });
});

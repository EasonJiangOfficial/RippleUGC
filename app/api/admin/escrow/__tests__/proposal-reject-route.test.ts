/**
 * Tests for POST /api/admin/escrow/proposals/[proposalId]/reject (U6
 * fast-follow, H12).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const rejectAdjustmentProposalMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/proposal", async () => {
  const actual = await vi.importActual<typeof import("@/lib/escrow/proposal")>(
    "@/lib/escrow/proposal",
  );
  return {
    ...actual,
    rejectAdjustmentProposal: (...args: unknown[]) => rejectAdjustmentProposalMock(...args),
  };
});

import { POST } from "@/app/api/admin/escrow/proposals/[proposalId]/reject/route";
import {
  ProposalNotFoundError,
  ProposalNotPendingError,
  ProposalExpiredError,
  ProposalSelfResolutionError,
} from "@/lib/escrow/proposal";

function makeReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/proposals/prop_1/reject", {
    method: "POST",
  });
}
const ctx = { params: Promise.resolve({ proposalId: "prop_1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_2", error: null });
  rejectAdjustmentProposalMock.mockResolvedValue({
    id: "prop_1",
    status: "REJECTED",
    approvedByUserId: "admin_2",
  });
});

describe("POST .../reject — auth gate", () => {
  it("403s when not an admin", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(403);
    expect(rejectAdjustmentProposalMock).not.toHaveBeenCalled();
  });
});

describe("POST .../reject — happy path", () => {
  it("calls rejectAdjustmentProposal with the session admin as rejectedByUserId, returns 200", async () => {
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(200);
    expect(rejectAdjustmentProposalMock).toHaveBeenCalledWith({
      proposalId: "prop_1",
      rejectedByUserId: "admin_2",
    });
    const body = (await res.json()) as { proposal: { status: string } };
    expect(body.proposal.status).toBe("REJECTED");
  });
});

describe("POST .../reject — error mapping", () => {
  it("maps ProposalNotFoundError -> 404", async () => {
    rejectAdjustmentProposalMock.mockRejectedValueOnce(new ProposalNotFoundError("prop_1"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(404);
  });

  it("maps ProposalSelfResolutionError -> 403 (proposer cannot reject their own proposal)", async () => {
    rejectAdjustmentProposalMock.mockRejectedValueOnce(new ProposalSelfResolutionError());
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(403);
  });

  it("maps ProposalExpiredError -> 409", async () => {
    rejectAdjustmentProposalMock.mockRejectedValueOnce(new ProposalExpiredError("prop_1"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(409);
  });

  it("maps ProposalNotPendingError -> 409", async () => {
    rejectAdjustmentProposalMock.mockRejectedValueOnce(new ProposalNotPendingError("REJECTED"));
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(409);
  });
});

/**
 * Tests for POST /api/admin/escrow/[brandId]/adjust (U6) — the audited
 * manual adjustment tool's HTTP surface. `lib/escrow/adjust.ts` itself is
 * unit-tested in lib/escrow/__tests__/adjust.test.ts against the real ledger
 * core; this file covers the ROUTE contract (auth gate, validation, actor
 * threading, error-code mapping).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
const escrowAccountFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => userFindUniqueMock(...args),
    },
    escrowAccount: {
      findUnique: (...args: unknown[]) => escrowAccountFindUniqueMock(...args),
    },
  },
}));

const postManualEscrowAdjustmentMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/adjust", async () => {
  const actual = await vi.importActual<typeof import("@/lib/escrow/adjust")>(
    "@/lib/escrow/adjust",
  );
  return {
    ...actual,
    postManualEscrowAdjustment: (...args: unknown[]) =>
      postManualEscrowAdjustmentMock(...args),
  };
});

const createAdjustmentProposalMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/proposal", async () => {
  const actual = await vi.importActual<typeof import("@/lib/escrow/proposal")>(
    "@/lib/escrow/proposal",
  );
  return {
    ...actual,
    createAdjustmentProposal: (...args: unknown[]) => createAdjustmentProposalMock(...args),
  };
});

import { POST } from "@/app/api/admin/escrow/[brandId]/adjust/route";
import {
  InsufficientEscrowError,
  EscrowAccountFrozenError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/escrow/brand_1/adjust", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ brandId: "brand_1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  userFindUniqueMock.mockResolvedValue({ id: "brand_1", role: "BRAND" });
  // Default: no EscrowAccount exists yet for this brand — the routing
  // decision (over-cap / positive-on-frozen) treats that as a fresh,
  // non-frozen account, exactly like `getOrCreateEscrowAccountInTx` would.
  escrowAccountFindUniqueMock.mockResolvedValue(null);
  postManualEscrowAdjustmentMock.mockResolvedValue({
    entry: { id: "entry_1", amountCents: 500, createdById: "admin_1" },
    account: {
      id: "acct_1",
      availableCents: 500,
      lifetimeDepositedCents: 0,
      lifetimePaidOutCents: 0,
    },
    duplicate: false,
  });
  createAdjustmentProposalMock.mockResolvedValue({
    id: "prop_1",
    status: "PENDING",
    action: "ADJUSTMENT",
  });
});

describe("POST .../adjust — auth gate", () => {
  it("403s when not an admin, never calls postManualEscrowAdjustment", async () => {
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }),
    });
    const res = await POST(makeReq({ amountCents: 500, reason: "x" }), ctx);
    expect(res.status).toBe(403);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });
});

describe("POST .../adjust — brand lookup", () => {
  it("404s when the brand doesn't exist", async () => {
    userFindUniqueMock.mockResolvedValueOnce(null);
    const res = await POST(makeReq({ amountCents: 500, reason: "x" }), ctx);
    expect(res.status).toBe(404);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });
});

describe("POST .../adjust — validation (400s before calling the ledger)", () => {
  it("rejects amountCents === 0", async () => {
    const res = await POST(makeReq({ amountCents: 0, reason: "x" }), ctx);
    expect(res.status).toBe(400);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });

  it("rejects a missing reason", async () => {
    const res = await POST(makeReq({ amountCents: 500 }), ctx);
    expect(res.status).toBe(400);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });

  it("rejects a blank/whitespace-only reason", async () => {
    const res = await POST(makeReq({ amountCents: 500, reason: "   " }), ctx);
    expect(res.status).toBe(400);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });

  it("rejects a non-integer amountCents", async () => {
    const res = await POST(makeReq({ amountCents: 12.5, reason: "x" }), ctx);
    expect(res.status).toBe(400);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });

  it("rejects an amount beyond the ledger's Int32 storage range", async () => {
    const res = await POST(
      makeReq({ amountCents: 2_147_483_648, reason: "exceeds Int32" }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
    expect(createAdjustmentProposalMock).not.toHaveBeenCalled();
  });
});

// Coordinator finding H12 (second half) — over the cap no longer rejects
// outright: it routes to the second-approver proposal queue (202) instead.
describe("POST .../adjust — magnitude cap (H12) routes to a proposal instead of rejecting", () => {
  const ORIGINAL_ENV = process.env.ESCROW_MAX_ADJUSTMENT_CENTS;
  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.ESCROW_MAX_ADJUSTMENT_CENTS;
    else process.env.ESCROW_MAX_ADJUSTMENT_CENTS = ORIGINAL_ENV;
  });

  it("default cap is $5,000 (500,000c) — exactly at the cap posts directly (201)", async () => {
    delete process.env.ESCROW_MAX_ADJUSTMENT_CENTS;
    const res = await POST(makeReq({ amountCents: 500_000, reason: "at cap" }), ctx);
    expect(res.status).toBe(201);
    expect(postManualEscrowAdjustmentMock).toHaveBeenCalledTimes(1);
    expect(createAdjustmentProposalMock).not.toHaveBeenCalled();
  });

  it("default cap is $5,000 (500,000c) — one cent over routes to a proposal (202), never calls the direct post", async () => {
    delete process.env.ESCROW_MAX_ADJUSTMENT_CENTS;
    const res = await POST(makeReq({ amountCents: 500_001, reason: "over cap" }), ctx);
    expect(res.status).toBe(202);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
    expect(createAdjustmentProposalMock).toHaveBeenCalledWith({
      brandId: "brand_1",
      amountCents: 500_001,
      reason: "over cap",
      proposedByUserId: "admin_1",
    });
    const body = (await res.json()) as { routedToProposal: boolean; routingReason: string };
    expect(body.routedToProposal).toBe(true);
    expect(body.routingReason).toBe("over_cap");
  });

  it("also routes an over-cap-magnitude negative (debit) adjustment to a proposal", async () => {
    delete process.env.ESCROW_MAX_ADJUSTMENT_CENTS;
    const res = await POST(makeReq({ amountCents: -500_001, reason: "over cap debit" }), ctx);
    expect(res.status).toBe(202);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
  });

  it("honors ESCROW_MAX_ADJUSTMENT_CENTS override — posts directly under the raised cap", async () => {
    process.env.ESCROW_MAX_ADJUSTMENT_CENTS = "1000000"; // $10,000
    const res = await POST(makeReq({ amountCents: 900_000, reason: "under raised cap" }), ctx);
    expect(res.status).toBe(201);
  });

  it("falls back to the default cap when the env var is not a positive integer — still routes over-cap to a proposal", async () => {
    process.env.ESCROW_MAX_ADJUSTMENT_CENTS = "not-a-number";
    const res = await POST(
      makeReq({ amountCents: 500_001, reason: "should still be capped" }),
      ctx,
    );
    expect(res.status).toBe(202);
  });
});

// Coordinator finding H12 (second half) — a POSITIVE credit on a FROZEN
// account always routes to a proposal, regardless of magnitude; a negative
// debit on a FROZEN account still posts directly (the ledger core already
// allows ADJUSTMENT on FROZEN — see lib/escrow/ledger.ts).
describe("POST .../adjust — frozen-account routing (H12)", () => {
  it("routes ANY positive amount on a FROZEN account to a proposal, even $1 under the cap", async () => {
    escrowAccountFindUniqueMock.mockResolvedValueOnce({ id: "acct_1", status: "FROZEN" });
    const res = await POST(makeReq({ amountCents: 100, reason: "tiny credit, frozen" }), ctx);
    expect(res.status).toBe(202);
    expect(postManualEscrowAdjustmentMock).not.toHaveBeenCalled();
    const body = (await res.json()) as { routingReason: string };
    expect(body.routingReason).toBe("positive_adjustment_on_frozen_account");
  });

  it("still posts a negative (debit) adjustment directly on a FROZEN account", async () => {
    escrowAccountFindUniqueMock.mockResolvedValueOnce({ id: "acct_1", status: "FROZEN" });
    const res = await POST(makeReq({ amountCents: -100, reason: "debit, frozen" }), ctx);
    expect(res.status).toBe(201);
    expect(createAdjustmentProposalMock).not.toHaveBeenCalled();
  });

  it("posts a positive amount directly on an ACTIVE account", async () => {
    escrowAccountFindUniqueMock.mockResolvedValueOnce({ id: "acct_1", status: "ACTIVE" });
    const res = await POST(makeReq({ amountCents: 100, reason: "credit, active" }), ctx);
    expect(res.status).toBe(201);
  });
});

describe("POST .../adjust — actor threading (audit trail)", () => {
  it("passes the REQUIRE-Admin session's userId as adminUserId, brandId from the route, and the trimmed reason", async () => {
    await POST(makeReq({ amountCents: 750, reason: "  audited reason  " }), ctx);
    expect(postManualEscrowAdjustmentMock).toHaveBeenCalledWith({
      brandId: "brand_1",
      amountCents: 750,
      reason: "audited reason",
      adminUserId: "admin_1",
    });
  });

  it("returns 201 with { entry, account } on success", async () => {
    const res = await POST(makeReq({ amountCents: 500, reason: "x" }), ctx);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { entry: { id: string }; account: { id: string } };
    expect(body.entry.id).toBe("entry_1");
    expect(body.account.id).toBe("acct_1");
  });
});

describe("POST .../adjust — ledger-core error mapping", () => {
  it("maps InsufficientEscrowError → 409", async () => {
    postManualEscrowAdjustmentMock.mockRejectedValueOnce(
      new InsufficientEscrowError("available", 100, 500),
    );
    const res = await POST(makeReq({ amountCents: -500, reason: "x" }), ctx);
    expect(res.status).toBe(409);
  });

  it("maps EscrowAccountFrozenError → 409", async () => {
    postManualEscrowAdjustmentMock.mockRejectedValueOnce(
      new EscrowAccountFrozenError("acct_1"),
    );
    const res = await POST(makeReq({ amountCents: 500, reason: "x" }), ctx);
    expect(res.status).toBe(409);
  });

  it("maps StaleEscrowVersionError → 409 (retryable)", async () => {
    postManualEscrowAdjustmentMock.mockRejectedValueOnce(
      new StaleEscrowVersionError("acct_1"),
    );
    const res = await POST(makeReq({ amountCents: 500, reason: "x" }), ctx);
    expect(res.status).toBe(409);
  });

  it("an unrecognized error escapes to the JSON error boundary as a 500", async () => {
    postManualEscrowAdjustmentMock.mockRejectedValueOnce(new Error("boom"));
    const res = await POST(makeReq({ amountCents: 500, reason: "x" }), ctx);
    expect(res.status).toBe(500);
  });
});

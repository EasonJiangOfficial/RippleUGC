/**
 * Tests for POST /api/brand/escrow/deposit — creates a brand top-up.
 * Mocks brand-auth, prisma (for the escrowEnabled + community gates), and
 * lib/escrow/deposits (createEscrowDeposit) — this file tests the ROUTE
 * (auth, gating, validation, error mapping), not the deposit lifecycle logic
 * itself (covered by lib/escrow/__tests__/deposits.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(async () => ({ orgType: "BRAND", escrowEnabled: true })),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: mockRecordAlert,
  }),
);

const mockCreateEscrowDeposit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/deposits", async () => {
  const actual = await vi.importActual<typeof import("@/lib/escrow/deposits")>(
    "@/lib/escrow/deposits",
  );
  return {
    ...actual,
    createEscrowDeposit: (...args: unknown[]) => mockCreateEscrowDeposit(...args),
  };
});

import { POST } from "@/app/api/brand/escrow/deposit/route";
import {
  DepositIdempotencyKeyReusedError,
  InvalidDepositAmountError,
  NoActiveFundingSourceError,
} from "@/lib/escrow/deposits";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/brand/escrow/deposit", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const validBody = { method: "CARD", amountCents: 10_000, idempotencyKey: "client-key-12345" };

beforeEach(() => {
  mockRequireBrandSession.mockReset();
  mockPrisma.user.findUnique.mockReset();
  mockRecordAlert.mockReset();
  mockCreateEscrowDeposit.mockReset();

  mockRequireBrandSession.mockResolvedValue({
    brandId: "brand_1",
    teamRole: "OWNER",
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND", escrowEnabled: true });
  mockCreateEscrowDeposit.mockResolvedValue({
    deposit: { id: "dep_1", status: "PROCESSING" },
    clientSecret: "secret_abc",
  });
});

describe("POST /api/brand/escrow/deposit", () => {
  it("401s when unauthenticated", async () => {
    const { NextResponse } = await import("next/server");
    mockRequireBrandSession.mockResolvedValue({
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(req(validBody));
    expect(res.status).toBe(401);
  });

  it("403s for a non-OWNER team member (money-moving)", async () => {
    mockRequireBrandSession.mockResolvedValue({
      brandId: "brand_1",
      teamRole: "MANAGER",
      error: null,
    });
    const res = await POST(req(validBody));
    expect(res.status).toBe(403);
    expect(mockCreateEscrowDeposit).not.toHaveBeenCalled();
  });

  it("403s for a COMMUNITY org", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY", escrowEnabled: true });
    const res = await POST(req(validBody));
    expect(res.status).toBe(403);
    expect(mockCreateEscrowDeposit).not.toHaveBeenCalled();
  });

  it("403s when escrow is not enabled for the brand", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND", escrowEnabled: false });
    const res = await POST(req(validBody));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/not enabled/i);
    expect(mockCreateEscrowDeposit).not.toHaveBeenCalled();
  });

  it("400s on an invalid body (missing idempotencyKey)", async () => {
    const res = await POST(req({ method: "CARD", amountCents: 10_000 }));
    expect(res.status).toBe(400);
  });

  it("400s on a below-minimum amount", async () => {
    const res = await POST(req({ ...validBody, amountCents: 100 }));
    expect(res.status).toBe(400);
  });

  it("happy path: 201 with the deposit + clientSecret", async () => {
    const res = await POST(req(validBody));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.clientSecret).toBe("secret_abc");
    expect(body.deposit.id).toBe("dep_1");
    expect(mockCreateEscrowDeposit).toHaveBeenCalledWith({
      brandId: "brand_1",
      method: "CARD",
      amountCents: 10_000,
      idempotencyKey: "client-key-12345",
    });
  });

  it("maps InvalidDepositAmountError to 400", async () => {
    mockCreateEscrowDeposit.mockRejectedValue(new InvalidDepositAmountError(100));
    const res = await POST(req(validBody));
    expect(res.status).toBe(400);
  });

  it("maps DepositIdempotencyKeyReusedError to 409", async () => {
    mockCreateEscrowDeposit.mockRejectedValue(
      new DepositIdempotencyKeyReusedError("client-key-12345"),
    );
    const res = await POST(req(validBody));
    expect(res.status).toBe(409);
  });

  it("maps NoActiveFundingSourceError to 409 with a helpful message", async () => {
    mockCreateEscrowDeposit.mockRejectedValue(new NoActiveFundingSourceError("brand_1"));
    const res = await POST(req({ ...validBody, method: "ACH_DEBIT" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/connect a bank/i);
  });

  it("maps an unknown error to 500 and records an alert", async () => {
    mockCreateEscrowDeposit.mockRejectedValue(new Error("stripe exploded"));
    const res = await POST(req(validBody));
    expect(res.status).toBe(500);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "ESCROW_DEPOSIT_FAILED" }),
    );
  });
});

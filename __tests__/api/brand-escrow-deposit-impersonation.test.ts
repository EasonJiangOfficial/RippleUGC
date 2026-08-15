/**
 * Regression: an admin "logged in as" a brand must never be able to move
 * that brand's money through the escrow deposit route.
 *
 * app/api/brand/escrow/deposit was one of five money-moving routes missing
 * `guardAdminImpersonation()` — see lib/admin/impersonation.ts for the guard
 * contract (returns a 403 NextResponse while a LIVE act-as session exists,
 * or null when the caller is acting as themself).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ─── Mock brand-auth: default OWNER session for brand-1 ────────────────────
const mockRequireBrandSession = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER" as const,
    error: null,
  })),
);
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

// ─── Mock community gating: never blocked by default ────────────────────────
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: vi.fn(async () => null),
}));

// ─── Mock the admin impersonation guard — this is what we're testing ───────
const mockGuardAdminImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

// ─── Mock prisma: brand has escrow enabled ──────────────────────────────────
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () => ({ escrowEnabled: true })),
    },
  },
}));

// ─── Mock alerts (never asserted on here) ───────────────────────────────────
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}) }));

// ─── Mock the deposit business logic — track whether money actually moved ──
const mockCreateEscrowDeposit = vi.hoisted(() =>
  vi.fn(async (_arg: unknown) => ({
    deposit: { id: "dep-1" },
    clientSecret: "secret_abc",
  })),
);
vi.mock("@/lib/escrow/deposits", () => ({
  createEscrowDeposit: (arg: unknown) => mockCreateEscrowDeposit(arg),
  DepositIdempotencyKeyReusedError: class extends Error {},
  InvalidDepositAmountError: class extends Error {},
  NoActiveFundingSourceError: class extends Error {},
  MIN_ESCROW_DEPOSIT_CENTS: 500,
}));

const route = await import("@/app/api/brand/escrow/deposit/route");

function depositReq(body: unknown) {
  return new NextRequest("http://localhost:3000/api/brand/escrow/deposit", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

const VALID_BODY = {
  method: "CARD" as const,
  amountCents: 5000,
  idempotencyKey: "idem-key-12345",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue({
    userId: "brand-1",
    brandId: "brand-1",
    teamRole: "OWNER",
    error: null,
  });
  mockGuardAdminImpersonation.mockResolvedValue(null);
  mockCreateEscrowDeposit.mockResolvedValue({
    deposit: { id: "dep-1" },
    clientSecret: "secret_abc",
  });
});

describe("POST /api/brand/escrow/deposit — admin impersonation", () => {
  it("blocks an admin impersonating a brand from depositing that brand's money", async () => {
    mockGuardAdminImpersonation.mockResolvedValueOnce(
      new (await import("next/server")).NextResponse(
        JSON.stringify({ error: "blocked while impersonating" }),
        { status: 403 },
      ),
    );

    const res = await route.POST(depositReq(VALID_BODY));

    expect(res.status).toBe(403);
    expect(mockCreateEscrowDeposit).not.toHaveBeenCalled();
  });

  it("allows a normal (non-impersonated) OWNER session to deposit", async () => {
    const res = await route.POST(depositReq(VALID_BODY));

    expect(res.status).toBe(201);
    expect(mockCreateEscrowDeposit).toHaveBeenCalledTimes(1);
    expect(mockCreateEscrowDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: "brand-1", amountCents: 5000 }),
    );
  });
});

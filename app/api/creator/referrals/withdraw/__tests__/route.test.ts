/**
 * Tests for POST /api/creator/referrals/withdraw.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockUserFindUnique = vi.fn();
const mockIsActive = vi.fn();
const mockGuard = vi.fn();
const mockRequestWithdrawal = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/referral/settings", () => ({
  isReferralProgramActive: () => mockIsActive(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuard(),
}));

vi.mock("@/lib/referral/withdraw", () => ({
  ReferralWithdrawalError: class ReferralWithdrawalError extends Error {
    constructor(
      message: string,
      public code: string,
    ) {
      super(message);
    }
  },
  requestReferralWithdrawal: (...args: unknown[]) => mockRequestWithdrawal(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
  },
}));

async function loadPost() {
  vi.resetModules();
  const mod = await import("../route");
  return mod.POST;
}

describe("POST /api/creator/referrals/withdraw", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsActive.mockResolvedValue(true);
    mockRequireSession.mockResolvedValue({ userId: "creator_a", error: null });
    mockUserFindUnique.mockResolvedValue({ role: "CREATOR" });
    mockGuard.mockResolvedValue(null);
    mockRequestWithdrawal.mockResolvedValue({
      withdrawalId: "wd_1",
      amountCents: 5000,
      status: "PROCESSING",
      stripeTransferId: "tr_1",
    });
  });

  it("returns 404 when the referral program is inactive", async () => {
    mockIsActive.mockResolvedValue(false);
    const POST = await loadPost();

    const res = await POST(
      new NextRequest("https://app.example.com/api/creator/referrals/withdraw", {
        method: "POST",
      }),
    );

    expect(res.status).toBe(404);
    expect(mockRequestWithdrawal).not.toHaveBeenCalled();
  });

  it("blocks admin impersonation", async () => {
    mockGuard.mockResolvedValue(
      NextResponse.json({ error: "blocked" }, { status: 403 }),
    );
    const POST = await loadPost();

    const res = await POST(
      new NextRequest("https://app.example.com/api/creator/referrals/withdraw", {
        method: "POST",
      }),
    );

    expect(res.status).toBe(403);
    expect(mockRequestWithdrawal).not.toHaveBeenCalled();
  });

  it("returns 403 for non-creator roles", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "BRAND" });
    const POST = await loadPost();

    const res = await POST(
      new NextRequest("https://app.example.com/api/creator/referrals/withdraw", {
        method: "POST",
      }),
    );

    expect(res.status).toBe(403);
    expect(mockRequestWithdrawal).not.toHaveBeenCalled();
  });

  it("triggers withdrawal for the session creator", async () => {
    const POST = await loadPost();

    const res = await POST(
      new NextRequest("https://app.example.com/api/creator/referrals/withdraw", {
        method: "POST",
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mockRequestWithdrawal).toHaveBeenCalledWith("creator_a");
    expect(json.withdrawalId).toBe("wd_1");
    expect(json.amountCents).toBe(5000);
  });
});

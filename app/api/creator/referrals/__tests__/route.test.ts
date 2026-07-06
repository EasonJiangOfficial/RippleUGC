/**
 * Tests for GET /api/creator/referrals — auth, gating, and IDOR scope.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireSession = vi.fn();
const mockUserFindUnique = vi.fn();
const mockIsActive = vi.fn();
const mockEnsureCode = vi.fn();
const mockBuildLink = vi.fn();
const mockGetDashboard = vi.fn();
const mockGetSettings = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/referral/settings", () => ({
  isReferralProgramActive: () => mockIsActive(),
  getReferralProgramSettings: () => mockGetSettings(),
}));

vi.mock("@/lib/referral/codes", () => ({
  ensureOrCreateReferralCode: (...args: unknown[]) => mockEnsureCode(...args),
  buildReferralLink: (...args: unknown[]) => mockBuildLink(...args),
}));

vi.mock("@/lib/referral/creator-stats", () => ({
  getCreatorReferralDashboard: (...args: unknown[]) => mockGetDashboard(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
  },
}));

async function loadGet() {
  vi.resetModules();
  const mod = await import("../route");
  return mod.GET;
}

describe("GET /api/creator/referrals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsActive.mockResolvedValue(true);
    mockRequireSession.mockResolvedValue({ userId: "creator_a", error: null });
    mockUserFindUnique.mockResolvedValue({ role: "CREATOR" });
    mockEnsureCode.mockResolvedValue({ code: "alice" });
    mockBuildLink.mockReturnValue("https://rippleugc.com/?ref=alice");
    mockGetSettings.mockResolvedValue({
      referrerRewardProCents: 2000,
      referrerRewardMaxCents: 3000,
    });
    mockGetDashboard.mockResolvedValue({
      stats: {
        clicks: 2,
        signups: 1,
        conversions: 1,
        earningsCents: 2500,
        availableCents: 2500,
      },
      attributions: [{ id: "attr_1" }],
    });
  });

  it("returns 404 when the referral program is inactive", async () => {
    mockIsActive.mockResolvedValue(false);
    const GET = await loadGet();

    const res = await GET(
      new NextRequest("https://app.example.com/api/creator/referrals"),
    );

    expect(res.status).toBe(404);
    expect(mockRequireSession).not.toHaveBeenCalled();
  });

  it("returns 403 for non-creator roles", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "BRAND" });
    const GET = await loadGet();

    const res = await GET(
      new NextRequest("https://app.example.com/api/creator/referrals"),
    );

    expect(res.status).toBe(403);
    expect(mockGetDashboard).not.toHaveBeenCalled();
  });

  it("scopes dashboard data to the session creator (IDOR guard)", async () => {
    const GET = await loadGet();

    const res = await GET(
      new NextRequest("https://app.example.com/api/creator/referrals"),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mockEnsureCode).toHaveBeenCalledWith("creator_a");
    expect(mockGetDashboard).toHaveBeenCalledWith("creator_a");
    expect(json.referralLink).toBe("https://rippleugc.com/?ref=alice");
    expect(json.code).toBe("alice");
    expect(json.stats.availableCents).toBe(2500);
    expect(json.rewards).toEqual({ proCents: 2000, maxCents: 3000 });
    expect(json.attributions).toHaveLength(1);
  });

  it("passes through requireSession auth errors", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const GET = await loadGet();

    const res = await GET(
      new NextRequest("https://app.example.com/api/creator/referrals"),
    );

    expect(res.status).toBe(401);
    expect(mockGetDashboard).not.toHaveBeenCalled();
  });
});

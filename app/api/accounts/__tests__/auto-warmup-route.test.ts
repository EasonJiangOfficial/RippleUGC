import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Default: warmup feature ON for the happy-path + brand-gate tests. The
// flag-OFF case re-mocks this locally via vi.doMock + a fresh import.
vi.mock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: true }));

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockConnectedAccountFindFirst = vi.fn();
const mockConnectedAccountUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findFirst: (...args: unknown[]) => mockConnectedAccountFindFirst(...args),
      update: (...args: unknown[]) => mockConnectedAccountUpdate(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
  },
}));

const mockCountWarmupSessionsCreatedToday = vi.fn();
const mockCanCreateWarmupSession = vi.fn();
vi.mock("@/lib/plan", () => ({
  PLAN_LIMITS: {
    FREE: { warmupsPerDay: 0 },
    PRO: { warmupsPerDay: 10 },
    MAX: { warmupsPerDay: 25 },
    ADMIN: { warmupsPerDay: Infinity },
  },
  countWarmupSessionsCreatedToday: (...args: unknown[]) =>
    mockCountWarmupSessionsCreatedToday(...args),
  canCreateWarmupSession: (...args: unknown[]) =>
    mockCanCreateWarmupSession(...args),
}));

import { PATCH } from "@/app/api/accounts/[id]/auto-warmup/route";

function req(autoWarmup: boolean): NextRequest {
  return new NextRequest("http://localhost/api/accounts/ca_1/auto-warmup", {
    method: "PATCH",
    body: JSON.stringify({ autoWarmup }),
  });
}

const params = { params: Promise.resolve({ id: "ca_1" }) };

// A brand-sponsored campaign (brandId set, brand orgType BRAND) — the only
// shape that should permit ENABLING auto warmup.
const brandSponsoredCampaign = {
  brandId: "brand_1",
  brand: { orgType: "BRAND" },
};

describe("PATCH /api/accounts/[id]/auto-warmup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
      campaign: brandSponsoredCampaign,
    });
    mockConnectedAccountUpdate.mockResolvedValue({});
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    mockCountWarmupSessionsCreatedToday.mockResolvedValue(0);
    mockCanCreateWarmupSession.mockResolvedValue({ allowed: true });
  });

  it("blocks enabling auto warmup when the user is already at the daily session cap", async () => {
    mockCountWarmupSessionsCreatedToday.mockResolvedValue(10);

    const res = await PATCH(req(true), params);
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error).toContain("Daily auto warmup limit reached (10/10)");
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("enables auto warmup on a brand-sponsored campaign when below the plan cap", async () => {
    const res = await PATCH(req(true), params);

    expect(res.status).toBe(200);
    expect(mockCountWarmupSessionsCreatedToday).toHaveBeenCalledWith("u1");
    expect(mockConnectedAccountUpdate).toHaveBeenCalledWith({
      where: { id: "ca_1" },
      data: { autoWarmup: true },
    });
  });

  // ── Brand-only gate ─────────────────────────────────────────────────────────

  it("rejects enabling auto warmup on an own/creator-only campaign (brandId null)", async () => {
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
      campaign: { brandId: null, brand: null },
    });

    const res = await PATCH(req(true), params);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error).toContain("brand-sponsored campaign");
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("rejects enabling auto warmup when the account has no campaign", async () => {
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
      campaign: null,
    });

    const res = await PATCH(req(true), params);

    expect(res.status).toBe(409);
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("rejects enabling auto warmup on a COMMUNITY org campaign", async () => {
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
      campaign: { brandId: "community_1", brand: { orgType: "COMMUNITY" } },
    });

    const res = await PATCH(req(true), params);

    expect(res.status).toBe(409);
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("always allows DISABLING auto warmup, even on a non-brand-sponsored campaign", async () => {
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
      campaign: { brandId: null, brand: null },
    });

    const res = await PATCH(req(false), params);

    expect(res.status).toBe(200);
    expect(mockConnectedAccountUpdate).toHaveBeenCalledWith({
      where: { id: "ca_1" },
      data: { autoWarmup: false },
    });
  });
});

// ── Flag OFF: enabling is rejected with 403 regardless of brand-sponsorship ───
//
// Re-imports the route with WARMUP_FEATURE_ENABLED mocked false so the global
// kill-switch is exercised in isolation.
describe("PATCH /api/accounts/[id]/auto-warmup (WARMUP_FEATURE_ENABLED=false)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
      campaign: brandSponsoredCampaign,
    });
    mockConnectedAccountUpdate.mockResolvedValue({});
  });

  it("rejects enabling with 403 (kill-switch) even on a brand-sponsored campaign", async () => {
    vi.doMock("@/lib/feature-flags", () => ({ WARMUP_FEATURE_ENABLED: false }));
    const { PATCH: PATCH_OFF } = await import(
      "@/app/api/accounts/[id]/auto-warmup/route"
    );

    const res = await PATCH_OFF(req(true), params);

    expect(res.status).toBe(403);
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });
});

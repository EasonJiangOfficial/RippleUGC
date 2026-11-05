/**
 * POST /api/dashboard runs the ONE shared creator refresh loop
 * (lib/refresh/creator-accounts.ts), the same function a coach's refresh of a
 * student runs (owner 2026-11-05: "As if I were logged in as Eason and
 * refreshed my own"). Its quota and response stay the route's own; the other
 * tests in this directory pin the loop's behaviour through this route.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  claimDailyRefresh: vi.fn(),
  refreshCreatorAccounts: vi.fn(),
  prisma: { user: { findUnique: vi.fn() }, connectedAccount: { findMany: vi.fn() } },
}));
vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: async () => ({ maxProRefreshes: 3, maxMaxRefreshes: 10, viewFreezeDays: 30 }),
}));
vi.mock("@/lib/refresh-cap", () => ({ claimDailyRefresh: (...a: unknown[]) => mocks.claimDailyRefresh(...a) }));
vi.mock("@/lib/refresh/creator-accounts", () => ({
  refreshCreatorAccounts: (...a: unknown[]) => mocks.refreshCreatorAccounts(...a),
}));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (k: string) => `https://public/${k}` }));

import { POST, maxDuration } from "@/app/api/dashboard/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "user-1", error: null });
  mocks.prisma.user.findUnique.mockResolvedValue({ plan: "PRO", adminRole: "NONE", dashboardRefreshCount: 0, dashboardRefreshDate: null });
  mocks.claimDailyRefresh.mockResolvedValue({ claimed: true, count: 1 });
  mocks.refreshCreatorAccounts.mockResolvedValue({ synced: 9, accounts: 3 });
});

describe("POST /api/dashboard — the shared loop", () => {
  it("calls refreshCreatorAccounts once for the signed-in creator, with its manual context and freeze window, tracking-only accounts included", async () => {
    const res = await POST(new NextRequest("http://localhost/api/dashboard", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: 9, refreshCount: 1, maxRefreshes: 3 });
    expect(mocks.refreshCreatorAccounts).toHaveBeenCalledTimes(1);
    const [userId, options] = mocks.refreshCreatorAccounts.mock.calls[0];
    expect(userId).toBe("user-1");
    expect(options).toEqual({
      manualContext: expect.any(Object),
      viewFreezeDays: 30,
      tier: "interactive",
      includeTrackingOnly: true,
    });
    // The slot is claimed before the sync.
    expect(mocks.claimDailyRefresh.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.refreshCreatorAccounts.mock.invocationCallOrder[0],
    );
  });

  it("has the in-request room the coach refresh has (300 s)", () => {
    expect(maxDuration).toBe(300);
  });

  it("a refused claim never syncs", async () => {
    mocks.claimDailyRefresh.mockResolvedValue({ claimed: false });
    const res = await POST(new NextRequest("http://localhost/api/dashboard", { method: "POST" }));
    expect(res.status).toBe(429);
    expect(mocks.refreshCreatorAccounts).not.toHaveBeenCalled();
  });

  it("neither refresh route keeps its own copy of the loop", () => {
    for (const f of ["app/api/dashboard/route.ts", "app/api/org/members/[creatorId]/refresh/route.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("refreshCreatorAccounts(");
      expect(src, f).not.toMatch(/syncPostsForAccount|ensureFreshAccountToken|linkFromScheduledPosts|matchQueue/);
    }
  });
});

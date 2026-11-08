/**
 * Tests for POST/GET /api/community/refresh — the community-side manual re-sync
 * of EVERY member's connected accounts (across all their brands), capped at
 * 5 / UTC day. Mirrors the brand-refresh tests, but verifies the community
 * scope: accounts are resolved for member userIds with NO campaign.brandId pin.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const COMMUNITY = "community-1";

const requireCommunityLeaderMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => requireCommunityLeaderMock(),
}));

const findUniqueUserMock = vi.hoisted(() => vi.fn());
const findManyAccountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => findUniqueUserMock(a) },
    connectedAccount: { findMany: (a: unknown) => findManyAccountMock(a) },
  },
}));

const getCommunityMemberIdsMock = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/community/dashboard/aggregate", () => ({
  getCommunityMemberIds: (id: string) => getCommunityMemberIdsMock(id),
}));

const claimDailyRefreshMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh-cap", () => ({
  claimDailyRefresh: (...a: unknown[]) => claimDailyRefreshMock(...a),
  flooredRemaining: (cap: number, used: number) =>
    cap === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(0, cap - used),
}));

const syncBrandRosterMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-roster-sync", () => ({
  syncBrandRoster: (...a: unknown[]) => syncBrandRosterMock(...a),
}));

import { POST, GET } from "@/app/api/community/refresh/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireCommunityLeaderMock.mockResolvedValue({
    error: null,
    communityId: COMMUNITY,
    communityName: "Acme Community",
  });
  findUniqueUserMock.mockResolvedValue({
    adminRole: "USER",
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  getCommunityMemberIdsMock.mockResolvedValue(["m1", "m2"]);
  findManyAccountMock.mockResolvedValue([
    { id: "a1", userId: "m1", platform: "TIKTOK" },
  ]);
  claimDailyRefreshMock.mockResolvedValue({ claimed: true, count: 1 });
  syncBrandRosterMock.mockResolvedValue({
    synced: 3,
    accountsSynced: 1,
    creatorsAffected: 1,
    syncErrors: [],
  });
});

describe("POST /api/community/refresh", () => {
  it("returns the leader-auth error when not a community leader", async () => {
    requireCommunityLeaderMock.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
      communityId: null,
    });
    const res = await POST({} as never);
    expect(res.status).toBe(403);
    expect(syncBrandRosterMock).not.toHaveBeenCalled();
  });

  it("429s over the daily cap without scanning or claiming", async () => {
    findUniqueUserMock.mockResolvedValue({
      adminRole: "USER",
      dashboardRefreshCount: 5,
      dashboardRefreshDate: new Date(),
    });
    const res = await POST({} as never);
    expect(res.status).toBe(429);
    expect(claimDailyRefreshMock).not.toHaveBeenCalled();
    expect(syncBrandRosterMock).not.toHaveBeenCalled();
  });

  it("empty roster → 200 synced:0 and NO slot consumed", async () => {
    getCommunityMemberIdsMock.mockResolvedValue([]);
    findManyAccountMock.mockResolvedValue([]);
    const res = await POST({} as never);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.synced).toBe(0);
    expect(claimDailyRefreshMock).not.toHaveBeenCalled();
  });

  it("resolves member accounts with NO campaign.brandId pin (community scope)", async () => {
    await POST({} as never);
    const where = findManyAccountMock.mock.calls[0][0].where;
    expect(where.userId).toEqual({ in: ["m1", "m2"] });
    expect(where.disconnectedAt).toBe(null);
    expect(where).not.toHaveProperty("campaign");
  });

  it("happy path → claims a slot, syncs the member accounts, reports counts", async () => {
    const res = await POST({} as never);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(claimDailyRefreshMock).toHaveBeenCalledOnce();
    expect(syncBrandRosterMock).toHaveBeenCalledWith(COMMUNITY, {
      accounts: [{ id: "a1", userId: "m1", platform: "TIKTOK" }],
      manual: true,
      orgRefreshAt: expect.any(Date),
      includeTrackingOnly: true,
    });
    expect(body.synced).toBe(3);
    expect(body.accountsSynced).toBe(1);
    expect(body.refreshesUsed).toBe(1);
  });

  it("losing racer (claimed:false) → 429, no sync", async () => {
    claimDailyRefreshMock.mockResolvedValue({ claimed: false, count: 5 });
    const res = await POST({} as never);
    expect(res.status).toBe(429);
    expect(syncBrandRosterMock).not.toHaveBeenCalled();
  });

  it("admin bypasses the cap (isAdmin forwarded)", async () => {
    findUniqueUserMock.mockResolvedValue({
      adminRole: "ADMIN",
      dashboardRefreshCount: 999,
      dashboardRefreshDate: new Date(),
    });
    const res = await POST({} as never);
    expect(res.status).toBe(200);
    expect(claimDailyRefreshMock).toHaveBeenCalledOnce();
    const ctx = claimDailyRefreshMock.mock.calls[0][2];
    expect(ctx.isAdmin).toBe(true);
  });
});

describe("GET /api/community/refresh", () => {
  it("returns status without syncing", async () => {
    const res = await GET({} as never);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.maxRefreshes).toBe(5);
    expect(syncBrandRosterMock).not.toHaveBeenCalled();
  });
});

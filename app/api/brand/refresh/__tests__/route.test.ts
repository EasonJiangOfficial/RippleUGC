/**
 * Tests for POST/GET /api/brand/refresh — the brand-side manual re-sync of
 * every campaign creator's videos + view metrics, capped at 5 / UTC day.
 *
 * What we verify:
 *   1. Over-cap pre-check → 429, no roster scan, no atomic claim.
 *   2. Empty roster → 200, synced:0, and NO daily slot consumed (claim never
 *      called) so an empty brand can't burn its quota.
 *   3. Happy path: claims a slot, syncs every campaign-scoped account, triggers
 *      per-creator matching, and reports synced / accountsSynced /
 *      creatorsAffected.
 *   4. Brand scope: connectedAccount.findMany is filtered to this brand's
 *      campaign (`campaign: { brandId }`) — never another brand's accounts.
 *   5. Losing racer (claim returns claimed:false) → 429, no sync.
 *   6. Admin bypasses the cap (isAdmin:true forwarded to the helper).
 *   7. A token-expired account is skipped with an error; the rest still sync.
 *
 * The atomic-claim semantics live in lib/__tests__/refresh-cap.test.ts; here we
 * only check the route wires the helper correctly and respects its result.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const BRAND = "brand-1";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const requireBrandSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSessionMock(),
}));

const findUniqueUserMock = vi.hoisted(() => vi.fn());
const findManyMembershipMock = vi.hoisted(() => vi.fn());
const findManyAccountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (args: unknown) => findUniqueUserMock(args),
      update: () => Promise.reject(new Error("unexpected user.update call")),
      updateMany: () =>
        Promise.reject(new Error("unexpected user.updateMany call")),
    },
    brandMembership: {
      findMany: (args: unknown) => findManyMembershipMock(args),
    },
    connectedAccount: {
      findMany: (args: unknown) => findManyAccountMock(args),
    },
  },
}));

vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn(async () => ({ viewFreezeDays: 30 })),
}));

const syncPostsForAccountMock = vi.hoisted(() =>
  vi.fn(async (_account: unknown, _opts: unknown) => ({
    synced: 0,
    errors: 0,
  })),
);
vi.mock("@/lib/providers", () => ({
  syncPostsForAccount: (account: unknown, opts: unknown) =>
    syncPostsForAccountMock(account, opts),
}));

const ensureFreshAccountTokenMock = vi.hoisted(() =>
  vi.fn(async (account: unknown) => account),
);
vi.mock("@/lib/token-refresh", () => ({
  ensureFreshAccountToken: (account: unknown) =>
    ensureFreshAccountTokenMock(account),
}));

const syncFollowerCountMock = vi.hoisted(() =>
  vi.fn(async (_account: unknown, _opts: unknown) => {}),
);
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: (account: unknown, opts: unknown) =>
    syncFollowerCountMock(account, opts),
}));

const linkFromScheduledPostsMock = vi.hoisted(() =>
  vi.fn(async (_userId: string) => {}),
);
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: (userId: string) =>
    linkFromScheduledPostsMock(userId),
}));

const matchQueueAddMock = vi.hoisted(() =>
  vi.fn(async (_name: string, _data: unknown, _opts?: { jobId?: string }) => {}),
);
vi.mock("@/lib/queue", () => ({
  matchQueue: {
    add: (name: string, data: unknown, opts?: { jobId?: string }) =>
      matchQueueAddMock(name, data, opts),
  },
}));

const claimDailyRefreshMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh-cap", () => ({
  claimDailyRefresh: (
    user: unknown,
    userId: string,
    ctx: { plan: string; isAdmin: boolean },
    maxRefreshes: number,
    now: Date,
  ) => claimDailyRefreshMock(user, userId, ctx, maxRefreshes, now),
  flooredRemaining: (cap: number, used: number) =>
    cap - used > 0 ? cap - used : 0,
}));

// ─── Helpers ────────────────────────────────────────────────────────────────

function authedAsBrand(brandId = BRAND) {
  requireBrandSessionMock.mockResolvedValueOnce({
    userId: brandId,
    brandId,
    teamRole: "OWNER" as const,
    error: null,
  });
}

function makeReq(): NextRequest {
  return new NextRequest("http://test/api/brand/refresh");
}

function acct(id: string, userId: string, platform = "TIKTOK") {
  return { id, userId, platform, username: `u_${id}` };
}

beforeEach(() => {
  requireBrandSessionMock.mockReset();
  findUniqueUserMock.mockReset();
  findManyMembershipMock.mockReset();
  findManyAccountMock.mockReset();
  claimDailyRefreshMock.mockReset();
  syncPostsForAccountMock.mockClear();
  syncPostsForAccountMock.mockResolvedValue({ synced: 0, errors: 0 });
  ensureFreshAccountTokenMock.mockClear();
  ensureFreshAccountTokenMock.mockImplementation(async (a: unknown) => a);
  syncFollowerCountMock.mockClear();
  linkFromScheduledPostsMock.mockClear();
  matchQueueAddMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

// ─── POST ─────────────────────────────────────────────────────────────────

describe("POST /api/brand/refresh", () => {
  it("blocks an over-cap brand with 429 before scanning the roster", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 5, // at the cap of 5
      dashboardRefreshDate: new Date(),
    });

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as { maxRefreshes: number; error: string };

    expect(res.status).toBe(429);
    expect(body.maxRefreshes).toBe(5);
    expect(body.error).toMatch(/limit reached/i);
    // Pre-check blocked — never scanned the roster or claimed a slot.
    expect(findManyMembershipMock).not.toHaveBeenCalled();
    expect(claimDailyRefreshMock).not.toHaveBeenCalled();
  });

  it("empty roster → 200 synced:0 and does NOT consume a daily slot", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: new Date(),
    });
    findManyMembershipMock.mockResolvedValueOnce([]); // no creators
    findManyAccountMock.mockResolvedValueOnce([]); // (defensive) no accounts

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      synced: number;
      accountsSynced: number;
      refreshesUsed: number;
    };

    expect(res.status).toBe(200);
    expect(body.synced).toBe(0);
    expect(body.accountsSynced).toBe(0);
    expect(body.refreshesUsed).toBe(1); // unchanged
    expect(claimDailyRefreshMock).not.toHaveBeenCalled();
    expect(syncPostsForAccountMock).not.toHaveBeenCalled();
  });

  it("happy path: claims a slot, syncs every account, matches per creator", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: null,
    });
    findManyMembershipMock.mockResolvedValueOnce([
      { creatorId: "c1" },
      { creatorId: "c2" },
    ]);
    findManyAccountMock.mockResolvedValueOnce([
      acct("a1", "c1", "TIKTOK"),
      acct("a2", "c1", "INSTAGRAM"),
      acct("a3", "c2", "YOUTUBE"),
    ]);
    claimDailyRefreshMock.mockResolvedValueOnce({ claimed: true, count: 1 });
    // Each account reports 2 newly-synced posts.
    syncPostsForAccountMock.mockResolvedValue({ synced: 2, errors: 0 });

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      synced: number;
      accountsSynced: number;
      creatorsAffected: number;
      refreshesUsed: number;
      refreshesRemaining: number;
      maxRefreshes: number;
    };

    expect(res.status).toBe(200);
    expect(body.synced).toBe(6); // 3 accounts × 2
    expect(body.accountsSynced).toBe(3);
    expect(body.creatorsAffected).toBe(2); // c1, c2
    expect(body.refreshesUsed).toBe(1);
    expect(body.refreshesRemaining).toBe(4);
    expect(body.maxRefreshes).toBe(5);

    // Cap claimed on the brand (org-owner) id, cap=5.
    const [, userIdArg, ctxArg, capArg, nowArg] = claimDailyRefreshMock.mock.calls[0];
    expect(userIdArg).toBe(BRAND);
    expect(ctxArg).toEqual({ plan: "BRAND", isAdmin: false });
    expect(capArg).toBe(5);

    expect(syncPostsForAccountMock).toHaveBeenCalledTimes(3);
    expect(syncPostsForAccountMock.mock.calls.map(([, options]) => (options as { orgRefreshAt?: Date }).orgRefreshAt))
      .toEqual(Array(3).fill(nowArg));
    // Matching is per affected creator, deduped by jobId.
    expect(linkFromScheduledPostsMock).toHaveBeenCalledTimes(2);
    expect(matchQueueAddMock).toHaveBeenCalledTimes(2);
    const jobIds = matchQueueAddMock.mock.calls.map((c) => c[2]?.jobId);
    expect(jobIds).toContainEqual(expect.stringMatching(/^match-refresh-c1-\d+-[a-f0-9]{8}$/));
    expect(jobIds).toContainEqual(expect.stringMatching(/^match-refresh-c2-\d+-[a-f0-9]{8}$/));
  });

  it("scopes the account query to THIS brand's campaign", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: null,
    });
    findManyMembershipMock.mockResolvedValueOnce([{ creatorId: "c1" }]);
    findManyAccountMock.mockResolvedValueOnce([acct("a1", "c1")]);
    claimDailyRefreshMock.mockResolvedValueOnce({ claimed: true, count: 1 });

    const { POST } = await import("@/app/api/brand/refresh/route");
    await POST(makeReq());

    const where = findManyAccountMock.mock.calls[0][0].where as {
      campaign: { brandId: string };
      disconnectedAt: null;
      userId: { in: string[] };
    };
    expect(where.campaign).toEqual({ brandId: BRAND });
    expect(where.disconnectedAt).toBeNull();
    expect(where.userId).toEqual({ in: ["c1"] });
  });

  it("losing racer (claim returns claimed:false) skips the expensive sync", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 2,
      dashboardRefreshDate: new Date(),
    });
    findManyMembershipMock.mockResolvedValueOnce([{ creatorId: "c1" }]);
    findManyAccountMock.mockResolvedValueOnce([acct("a1", "c1")]);
    claimDailyRefreshMock.mockResolvedValueOnce({ claimed: false });

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());

    expect(res.status).toBe(429);
    expect(syncPostsForAccountMock).not.toHaveBeenCalled();
  });

  it("admin bypasses the cap (isAdmin:true forwarded, high count still allowed)", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "ADMIN",
      dashboardRefreshCount: 999, // far above the cap
      dashboardRefreshDate: new Date(),
    });
    findManyMembershipMock.mockResolvedValueOnce([{ creatorId: "c1" }]);
    findManyAccountMock.mockResolvedValueOnce([acct("a1", "c1")]);
    claimDailyRefreshMock.mockResolvedValueOnce({ claimed: true, count: 1000 });
    syncPostsForAccountMock.mockResolvedValue({ synced: 1, errors: 0 });

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    const [, , ctxArg] = claimDailyRefreshMock.mock.calls[0];
    expect(ctxArg).toEqual({ plan: "BRAND", isAdmin: true });
  });

  it("a token-expired account is skipped with an error; the rest still sync", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: null,
    });
    findManyMembershipMock.mockResolvedValueOnce([{ creatorId: "c1" }]);
    findManyAccountMock.mockResolvedValueOnce([
      acct("a1", "c1", "TIKTOK"),
      acct("a2", "c1", "INSTAGRAM"),
    ]);
    claimDailyRefreshMock.mockResolvedValueOnce({ claimed: true, count: 1 });
    // First account: token refresh throws → skipped. Second: syncs fine.
    ensureFreshAccountTokenMock
      .mockRejectedValueOnce(new Error("token dead"))
      .mockImplementationOnce(async (a: unknown) => a);
    syncPostsForAccountMock.mockResolvedValue({ synced: 3, errors: 0 });

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      synced: number;
      accountsSynced: number;
      syncErrors: string[];
    };

    expect(res.status).toBe(200);
    expect(syncPostsForAccountMock).toHaveBeenCalledTimes(1); // only a2
    expect(body.synced).toBe(3);
    expect(body.accountsSynced).toBe(2); // both attempted
    expect(body.syncErrors).toHaveLength(1);
    expect(body.syncErrors[0]).toMatch(/reconnect/i);
  });

  it("propagates the brand-auth error response when unauthorized", async () => {
    requireBrandSessionMock.mockResolvedValueOnce({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const { POST } = await import("@/app/api/brand/refresh/route");
    const res = await POST(makeReq());
    expect(res.status).toBe(401);
  });
});

// ─── GET ─────────────────────────────────────────────────────────────────

describe("GET /api/brand/refresh", () => {
  it("returns the current cap + usage without syncing", async () => {
    authedAsBrand();
    findUniqueUserMock.mockResolvedValueOnce({
      adminRole: "USER",
      dashboardRefreshCount: 2,
      dashboardRefreshDate: new Date(),
    });

    const { GET } = await import("@/app/api/brand/refresh/route");
    const res = await GET(makeReq());
    const body = (await res.json()) as {
      refreshesUsed: number;
      refreshesRemaining: number;
      maxRefreshes: number;
    };

    expect(res.status).toBe(200);
    expect(body.refreshesUsed).toBe(2);
    expect(body.refreshesRemaining).toBe(3);
    expect(body.maxRefreshes).toBe(5);
    expect(syncPostsForAccountMock).not.toHaveBeenCalled();
  });
});

/**
 * Tests for the dashboard view-refresh daily cap and the daily reset boundary.
 *
 * Exercises two related routes that share the same `dashboardRefreshCount` /
 * `dashboardRefreshDate` counter on the User row:
 *
 *   - POST /api/dashboard                       (global dashboard refresh)
 *   - POST /api/campaigns/[id]/refresh-views    (campaign view-refresh)
 *
 * What we verify (the bugs this branch fixes):
 *
 *   1. Pro cap is 3 / day (was 5 / day in the DB, was 10 / day in the schema
 *      default — both lowered to 3 in 20260523_pro_refresh_cap_3).
 *   2. Pre-check uses UTC day boundary — mid-day usage doesn't reset; a
 *      UTC date rollover DOES reset.
 *   3. The slot is claimed atomically via `claimDailyRefresh` BEFORE the
 *      expensive sync runs. A losing racer (`claimed: false`) gets 429
 *      and never touches the providers.
 *
 * The atomicity / branch correctness of `claimDailyRefresh` itself is
 * verified in lib/__tests__/refresh-cap.test.ts. Here we only check that
 * the routes invoke it correctly and respect its result.
 *
 * Free-tier and Admin behaviour are also pinned so future tweaks to the Pro
 * cap can't silently change them.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import { NextRequest } from "next/server";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const requireSessionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

const findUniqueUserMock = vi.hoisted(() => vi.fn());
const findFirstCampaignMock = vi.hoisted(() => vi.fn());
const findManyConnectedAccountMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (args: unknown) => findUniqueUserMock(args),
      // user.update / user.updateMany are unused by the routes after the
      // refactor — the helper module owns the writes. We still stub them
      // so accidental direct writes surface as a test failure.
      update: () => Promise.reject(new Error("unexpected user.update call")),
      updateMany: () =>
        Promise.reject(new Error("unexpected user.updateMany call")),
    },
    campaign: {
      findFirst: (args: unknown) => findFirstCampaignMock(args),
    },
    connectedAccount: {
      findMany: (args: unknown) => findManyConnectedAccountMock(args),
    },
  },
}));

const siteSettingsMock = vi.hoisted(() => ({
  maxFreeRefreshes: 1,
  maxProRefreshes: 3,
  viewFreezeDays: 30,
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn(async () => siteSettingsMock),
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

vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(async () => {}),
}));

vi.mock("@/lib/token-refresh", () => ({
  ensureFreshAccountToken: vi.fn(async (a: unknown) => a),
}));
vi.mock("@/lib/sync/follower-sync", () => ({
  syncFollowerCount: vi.fn(async () => {}),
}));
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: vi.fn(async () => {}),
}));
vi.mock("@/lib/queue", () => ({
  matchQueue: { add: vi.fn(async () => {}) },
}));

// Route handlers call `claimDailyRefresh` to atomically take a slot. We
// mock the helper directly so each test can pin `claimed: true|false`.
// The helper itself has dedicated unit tests in
// lib/__tests__/refresh-cap.test.ts.
const claimDailyRefreshMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/refresh-cap", () => ({
  // 3rd argument is now `ctx: { plan, isAdmin }` (was bare `plan` string).
  // `isAdmin` is sourced from `User.adminRole === "ADMIN"`, distinct from
  // the `plan` billing tier. See lib/refresh-cap.ts for the rationale.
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

function authedAs(userId: string) {
  requireSessionMock.mockResolvedValue({
    userId,
    error: null,
  });
}

function makeReq(url = "http://test/api"): NextRequest {
  return new NextRequest(url);
}

/**
 * Default mock: atomic claim succeeds (slot acquired). Caller passes the
 * post-claim count so the route's response reflects the helper's
 * authoritative read, not the stale pre-claim value.
 */
function mockClaimSucceeds(count: number) {
  claimDailyRefreshMock.mockResolvedValueOnce({ claimed: true, count });
}

/** Race-loss mock: atomic claim returns claimed:false. */
function mockClaimFails() {
  claimDailyRefreshMock.mockResolvedValueOnce({ claimed: false });
}

beforeEach(() => {
  requireSessionMock.mockReset();
  findUniqueUserMock.mockReset();
  claimDailyRefreshMock.mockReset();
  findFirstCampaignMock.mockReset();
  findManyConnectedAccountMock.mockReset();
  syncPostsForAccountMock.mockClear();
  // Reset site settings to defaults each test
  siteSettingsMock.maxFreeRefreshes = 1;
  siteSettingsMock.maxProRefreshes = 3;
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── POST /api/dashboard ────────────────────────────────────────────────────

describe("POST /api/dashboard — Pro daily refresh cap", () => {
  it("Pro user with 2 refreshes today is allowed (under cap of 3)", async () => {
    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 2,
      dashboardRefreshDate: new Date(),
    });
    // Helper returns the post-claim count of 3 (was 2, +1).
    mockClaimSucceeds(3);
    findManyConnectedAccountMock.mockResolvedValueOnce([]);

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      refreshCount: number;
      maxRefreshes: number;
    };

    expect(res.status).toBe(200);
    expect(body.refreshCount).toBe(3);
    expect(body.maxRefreshes).toBe(3);
    expect(claimDailyRefreshMock).toHaveBeenCalledOnce();
    const [, userIdArg, ctxArg, capArg] =
      claimDailyRefreshMock.mock.calls[0];
    expect(userIdArg).toBe("u-pro");
    expect(ctxArg).toEqual({ plan: "PRO", isAdmin: false });
    expect(capArg).toBe(3);
  });

  it("Pro user at the cap (3 today) is blocked with 429 (pre-check)", async () => {
    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 3,
      dashboardRefreshDate: new Date(),
    });

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      error: string;
      maxRefreshes: number;
    };

    expect(res.status).toBe(429);
    expect(body.maxRefreshes).toBe(3);
    expect(body.error).toMatch(/limit reached/i);
    // Pre-check blocked — atomic claim never attempted.
    expect(claimDailyRefreshMock).not.toHaveBeenCalled();
  });

  it("losing-racer (claim returns claimed:false) is blocked with 429", async () => {
    // Pre-check observes count 1 < 3 and passes, but the atomic claim
    // races and loses (concurrent request already took the slot). The
    // route MUST 429 and MUST NOT run the expensive sync.
    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: new Date(),
    });
    mockClaimFails();

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      error: string;
      maxRefreshes: number;
    };

    expect(res.status).toBe(429);
    expect(body.maxRefreshes).toBe(3);
    expect(findManyConnectedAccountMock).not.toHaveBeenCalled();
    expect(syncPostsForAccountMock).not.toHaveBeenCalled();
  });

  it("cap is 3 (not 5 and not 10) — guards against regression of either default", async () => {
    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 4, // would still pass under old 5- or 10-cap
      dashboardRefreshDate: new Date(),
    });

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());

    expect(res.status).toBe(429);
    expect(siteSettingsMock.maxProRefreshes).toBe(3);
  });

  it("day rollover resets the counter — yesterday's count of 3 doesn't carry over", async () => {
    const nowUtc = new Date(Date.UTC(2026, 4, 23, 12, 0, 0));
    vi.setSystemTime(nowUtc);

    const yesterdayUtc = new Date(Date.UTC(2026, 4, 22, 23, 0, 0));
    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 3, // hit yesterday's cap
      dashboardRefreshDate: yesterdayUtc,
    });
    // After UTC rollover reset + this claim: count = 1.
    mockClaimSucceeds(1);
    findManyConnectedAccountMock.mockResolvedValueOnce([]);

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      refreshCount: number;
      maxRefreshes: number;
    };

    expect(res.status).toBe(200);
    // Pre-check sees yesterday → resets to 0 in the view, then +1 = 1.
    expect(body.refreshCount).toBe(1);
    expect(body.maxRefreshes).toBe(3);
    // The captured `now` is the timer's value, not a fresh evaluation —
    // verifies the route doesn't re-call new Date() between check and claim.
    const [, , , , nowArg] = claimDailyRefreshMock.mock.calls[0];
    expect((nowArg as Date).getTime()).toBe(nowUtc.getTime());
  });

  it("mid-day refresh does NOT reset — same UTC day still passes precheck", async () => {
    const earlyDay = new Date(Date.UTC(2026, 4, 23, 0, 30, 0));
    const lateDay = new Date(Date.UTC(2026, 4, 23, 23, 59, 0));
    vi.setSystemTime(lateDay);

    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: earlyDay,
    });
    // Same-day increment: 1 → 2.
    mockClaimSucceeds(2);
    findManyConnectedAccountMock.mockResolvedValueOnce([]);

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as { refreshCount: number };

    expect(res.status).toBe(200);
    expect(body.refreshCount).toBe(2);
  });

  it("⛳ Lite tier cap is 1 — a PAID tier gets a real, non-zero allowance (2026-08-15)", async () => {
    authedAs("u-lite");
    // LITE was pinned to 0 alongside FREE, because both refresh entry points ran
    // a `MAX / PRO / else-0` ladder. Owner, 2026-08-15: "give LITE everything
    // except boosted" — refresh is neither boosted nor credit-metered, so a hard
    // 0 was the last place a plain software feature was denied to a paying tier.
    //
    // ⚠️ 1, NOT 3. Refresh is the one unlocked feature with a real per-use
    // provider cost (metered RapidAPI budget whose guards fail OPEN), so the
    // entry tier gets the smallest non-zero step and the 1/3/5 ladder survives.
    // The number is asserted EXACTLY because both entry points read it from
    // `PLAN_LIMITS.LITE.refreshesPerDay` — there is no `maxLiteRefreshes`
    // SiteSettings column, so this constant IS the enforced cap.
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "LITE",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: new Date(),
    });
    mockClaimSucceeds(1);
    findManyConnectedAccountMock.mockResolvedValueOnce([]);

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      refreshCount: number;
      maxRefreshes: number;
    };

    expect(res.status).toBe(200);
    expect(body.maxRefreshes).toBe(1);
    // The cap is not merely REPORTED as 1 — it is the number handed to the
    // atomic claim, which is what actually bounds the spend.
    const [, , ctxArg, capArg] = claimDailyRefreshMock.mock.calls[0];
    expect(ctxArg).toEqual({ plan: "LITE", isAdmin: false });
    expect(capArg).toBe(1);
  });

  it("⛳ …and a Lite user who has used that one refresh today is blocked with 429", async () => {
    // The other side of the same number. A cap that is reported but never
    // enforced would pass the case above on its own.
    authedAs("u-lite");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "LITE",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: new Date(),
    });

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as { maxRefreshes: number };

    expect(res.status).toBe(429);
    expect(body.maxRefreshes).toBe(1);
  });

  it("Free tier cap is 0 — refresh is a paid feature, denied even on the first attempt", async () => {
    authedAs("u-free");
    // Fresh day, zero refreshes used: free tier still can't refresh (cap 0).
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "FREE",
      dashboardRefreshCount: 0,
      dashboardRefreshDate: new Date(),
    });

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as {
      error: string;
      maxRefreshes: number;
    };

    expect(res.status).toBe(429);
    expect(body.maxRefreshes).toBe(0);
    expect(body.error).toMatch(/upgrade for more daily refreshes/i);
  });

  it("Admin (adminRole=ADMIN, plan=FREE) bypasses the precheck even when count exceeds the cap", async () => {
    // The bug: previous code keyed admin off `plan === "ADMIN"`, so a
    // user with plan=FREE but adminRole=ADMIN was treated as a non-admin
    // and hit the cap. The fix routes the admin gate through
    // User.adminRole. This test pins that the route reads adminRole and
    // passes isAdmin:true to the helper.
    authedAs("u-admin");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "FREE", // intentionally NOT "ADMIN" — billing tier ≠ admin
      adminRole: "ADMIN",
      dashboardRefreshCount: 999,
      dashboardRefreshDate: new Date(),
    });
    mockClaimSucceeds(1000);
    findManyConnectedAccountMock.mockResolvedValueOnce([]);

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());

    expect(res.status).toBe(200);
    expect(claimDailyRefreshMock).toHaveBeenCalledOnce();
    const [, , ctxArg] = claimDailyRefreshMock.mock.calls[0];
    expect(ctxArg).toEqual({ plan: "FREE", isAdmin: true });
  });

  it("response uses post-claim count from helper, not stale pre-claim count", async () => {
    // Pre-check observed count=1, but in the moment between pre-check
    // and the atomic claim a concurrent request also incremented. The
    // helper's authoritative read returns 3, and the route must report
    // 3 — NOT `1 + 1 = 2` (the optimistic estimate that codex r3 flagged
    // as a stale-count bug).
    authedAs("u-pro");
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: new Date(),
    });
    mockClaimSucceeds(3);
    findManyConnectedAccountMock.mockResolvedValueOnce([]);

    const { POST } = await import("@/app/api/dashboard/route");
    const res = await POST(makeReq());
    const body = (await res.json()) as { refreshCount: number };

    expect(res.status).toBe(200);
    expect(body.refreshCount).toBe(3); // post-claim, not 2
  });
});

// ─── POST /api/campaigns/[id]/refresh-views ─────────────────────────────────

describe("POST /api/campaigns/[id]/refresh-views — shares the Pro cap of 3", () => {
  function paramsFor(id: string) {
    return { params: Promise.resolve({ id }) };
  }

  it("uses UTC day boundary — yesterday's count of 3 resets to 0", async () => {
    const nowUtc = new Date(Date.UTC(2026, 4, 23, 12, 0, 0));
    vi.setSystemTime(nowUtc);
    const yesterdayUtc = new Date(Date.UTC(2026, 4, 22, 23, 30, 0));

    authedAs("u-pro");
    findFirstCampaignMock.mockResolvedValueOnce({
      id: "c1",
      connectedAccounts: [],
    });
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 3,
      dashboardRefreshDate: yesterdayUtc,
    });
    // Helper reset to today's bucket → count = 1.
    mockClaimSucceeds(1);

    const { POST } = await import(
      "@/app/api/campaigns/[id]/refresh-views/route"
    );
    const res = await POST(makeReq(), paramsFor("c1"));
    const body = (await res.json()) as {
      refreshesUsed: number;
      refreshesRemaining: number;
      maxRefreshes: number;
    };

    expect(res.status).toBe(200);
    expect(body.maxRefreshes).toBe(3);
    expect(body.refreshesUsed).toBe(1);
    expect(body.refreshesRemaining).toBe(2);
  });

  it("blocks Pro user at cap (3) with 429 — no claim attempt", async () => {
    authedAs("u-pro");
    findFirstCampaignMock.mockResolvedValueOnce({
      id: "c1",
      connectedAccounts: [],
    });
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 3,
      dashboardRefreshDate: new Date(),
    });

    const { POST } = await import(
      "@/app/api/campaigns/[id]/refresh-views/route"
    );
    const res = await POST(makeReq(), paramsFor("c1"));
    const body = (await res.json()) as { maxRefreshes: number };

    expect(res.status).toBe(429);
    expect(body.maxRefreshes).toBe(3);
    expect(claimDailyRefreshMock).not.toHaveBeenCalled();
  });

  it("losing-racer (claim returns claimed:false) skips the expensive sync", async () => {
    authedAs("u-pro");
    findFirstCampaignMock.mockResolvedValueOnce({
      id: "c1",
      connectedAccounts: [{ platform: "INSTAGRAM", username: "x" }],
    });
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: new Date(),
    });
    mockClaimFails();

    const { POST } = await import(
      "@/app/api/campaigns/[id]/refresh-views/route"
    );
    const res = await POST(makeReq(), paramsFor("c1"));

    expect(res.status).toBe(429);
    expect(syncPostsForAccountMock).not.toHaveBeenCalled();
  });

  it("mid-day refresh on same UTC day still increments", async () => {
    const earlyUtc = new Date(Date.UTC(2026, 4, 23, 1, 0, 0));
    const lateUtc = new Date(Date.UTC(2026, 4, 23, 22, 0, 0));
    vi.setSystemTime(lateUtc);

    authedAs("u-pro");
    findFirstCampaignMock.mockResolvedValueOnce({
      id: "c1",
      connectedAccounts: [],
    });
    findUniqueUserMock.mockResolvedValueOnce({
      plan: "PRO",
      dashboardRefreshCount: 1,
      dashboardRefreshDate: earlyUtc,
    });
    // Same-day increment: 1 → 2.
    mockClaimSucceeds(2);

    const { POST } = await import(
      "@/app/api/campaigns/[id]/refresh-views/route"
    );
    const res = await POST(makeReq(), paramsFor("c1"));
    const body = (await res.json()) as { refreshesUsed: number };

    expect(res.status).toBe(200);
    expect(body.refreshesUsed).toBe(2);
  });
});

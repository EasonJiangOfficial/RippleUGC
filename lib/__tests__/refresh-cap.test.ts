/**
 * Unit tests for `claimDailyRefresh` — the atomic UTC-day claim helper used
 * by the dashboard + campaign refresh routes.
 *
 * The helper issues UP TO THREE mutually-exclusive `updateMany` writes plus
 * a final `findUnique` read of the authoritative post-claim count:
 *
 *   Branch A: "today's bucket exists AND count < cap" → { increment: 1 }
 *   Branch B: "stored date null OR < todayStart"      → set count = 1
 *   Branch C (retry): re-try branch A — needed when racer A took branch B
 *           for today between this caller's pre-check and branch B attempt,
 *           which would otherwise produce a false 429 (codex r3 finding).
 *
 * After a successful claim the helper reads `dashboardRefreshCount` from
 * the row so the route can report the authoritative count instead of the
 * caller's stale `currentCount + 1` (codex r3 second finding).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { claimDailyRefresh, flooredRemaining } from "@/lib/refresh-cap";

type UpdateManyArgs = {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
};

interface FakeUserDelegate {
  updateMany: (args: UpdateManyArgs) => Promise<{ count: number }>;
  findUnique: (args: unknown) => Promise<{ dashboardRefreshCount: number } | null>;
}

function makeUser(
  responses: { count: number }[],
  finalCount = 1,
): FakeUserDelegate & {
  updateManyCalls: UpdateManyArgs[];
  findUniqueCalls: number;
} {
  const updateManyCalls: UpdateManyArgs[] = [];
  let i = 0;
  return {
    updateManyCalls,
    findUniqueCalls: 0,
    updateMany: async (args) => {
      updateManyCalls.push(args);
      return responses[i++] ?? { count: 0 };
    },
    findUnique: async () => ({ dashboardRefreshCount: finalCount }),
  };
}

beforeEach(() => {
  vi.useRealTimers();
});

const NOW = new Date(Date.UTC(2026, 4, 23, 12, 0, 0));
const EXPECTED_TODAY_START = new Date(Date.UTC(2026, 4, 23, 0, 0, 0));

describe("claimDailyRefresh — branch A: same-day under cap → increment", () => {
  it("succeeds via branch A with only one updateMany write", async () => {
    const user = makeUser([{ count: 1 }], 2);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );

    expect(res.claimed).toBe(true);
    expect(res.count).toBe(2);
    expect(user.updateManyCalls).toHaveLength(1);
    expect(user.updateManyCalls[0].data.dashboardRefreshCount).toEqual({
      increment: 1,
    });
    expect(user.updateManyCalls[0].where.dashboardRefreshCount).toEqual({
      lt: 3,
    });
  });
});

describe("claimDailyRefresh — branch B: new day → set to 1", () => {
  it("falls through to branch B when branch A matched 0 rows", async () => {
    const user = makeUser([{ count: 0 }, { count: 1 }], 1);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );

    expect(res.claimed).toBe(true);
    expect(res.count).toBe(1);
    expect(user.updateManyCalls).toHaveLength(2);
    expect(user.updateManyCalls[1].data.dashboardRefreshCount).toBe(1);
    expect(user.updateManyCalls[1].where.OR).toEqual([
      { dashboardRefreshDate: null },
      { dashboardRefreshDate: { lt: expect.any(Date) } },
      { dashboardRefreshDate: { gte: expect.any(Date) } },
    ]);
  });
});

describe("claimDailyRefresh — at cap → returns claimed:false", () => {
  it("returns false when all three branches match 0 rows", async () => {
    const user = makeUser([
      { count: 0 },
      { count: 0 },
      { count: 0 }, // branch C retry also misses
    ]);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );

    expect(res.claimed).toBe(false);
    expect(res.count).toBeUndefined();
    expect(user.updateManyCalls).toHaveLength(3);
  });
});

describe("claimDailyRefresh — concurrent UTC-rollover false-429 avoidance", () => {
  it("branch C retries branch A after branch B misses (codex r3 fix)", async () => {
    // Scenario: racer B reads yesterday's row (date < todayStart).
    //   - Branch A: needs `date >= todayStart` → row still yesterday → 0
    //     rows matched.
    //   - Branch B: was valid at the moment B read, but racer A already
    //     ran its branch B and stamped today's date → B's branch B now
    //     mismatches → 0 rows.
    //   - Branch C (retry): row is now today with count 1 (set by A);
    //     count < cap → 1 row matched, B legitimately increments to 2.
    const user = makeUser(
      [
        { count: 0 }, // branch A: row still appears yesterday
        { count: 0 }, // branch B: date now today (A already reset)
        { count: 1 }, // branch C retry: row is today, count 1 < cap
      ],
      2,
    );
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );

    expect(res.claimed).toBe(true);
    expect(res.count).toBe(2);
    expect(user.updateManyCalls).toHaveLength(3);
    // Branch C uses the same WHERE shape as branch A (increment + cap).
    expect(user.updateManyCalls[2].data.dashboardRefreshCount).toEqual({
      increment: 1,
    });
    expect(user.updateManyCalls[2].where.dashboardRefreshCount).toEqual({
      lt: 3,
    });
  });
});

describe("claimDailyRefresh — cap of 0 disables the feature", () => {
  it("returns claimed:false with no writes when maxRefreshes is 0 for a non-admin plan", async () => {
    // The admin panel accepts a cap of 0 (min(0)) — when set, the plan
    // is effectively disabled. Without an explicit guard, branch B would
    // happily reset a stale/null/future row to `1` and let one refresh
    // through.
    const user = makeUser([]);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      0,
      NOW,
    );

    expect(res.claimed).toBe(false);
    expect(user.updateManyCalls).toHaveLength(0);
  });

  it("ADMIN still proceeds even when cap is 0 (admin bypasses the cap entirely)", async () => {
    const user = makeUser([{ count: 1 }], 5);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u-admin",
      // Typical admin has plan=PRO/FREE but adminRole=ADMIN — isAdmin
      // alone is the bypass gate. Setting plan="ADMIN" here would also
      // work but defeats the test's intent.
      { plan: "PRO", isAdmin: true },
      0,
      NOW,
    );

    expect(res.claimed).toBe(true);
    expect(res.count).toBe(5);
  });
});

describe("claimDailyRefresh — ADMIN bypass", () => {
  it("ADMIN unconditionally increments + stamps, ignores cap", async () => {
    const user = makeUser([{ count: 1 }], 1000);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u-admin",
      { plan: "PRO", isAdmin: true },
      3,
      NOW,
    );

    expect(res.claimed).toBe(true);
    expect(res.count).toBe(1000);
    expect(user.updateManyCalls).toHaveLength(1);
    expect(user.updateManyCalls[0].data.dashboardRefreshCount).toEqual({
      increment: 1,
    });
    expect(user.updateManyCalls[0].where).toEqual({ id: "u-admin" });
  });

  // ───────────────────────────────────────────────────────────────────
  // Regression: the *real* bug fix — admin gate is driven by
  // `User.adminRole`, NOT `User.plan`. The previous implementation
  // checked `plan === "ADMIN"`, which silently never fired for the
  // common case of an admin on a FREE/PRO billing plan. These tests
  // pin the new behaviour by varying `plan` while keeping
  // `isAdmin: true`.
  // ───────────────────────────────────────────────────────────────────
  it("admin on a FREE plan bypasses the cap (the bug we just fixed)", async () => {
    const user = makeUser([{ count: 1 }], 42);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u-admin-free",
      { plan: "FREE", isAdmin: true },
      1, // cap is 1 — without bypass, the second call would 429
      NOW,
    );

    expect(res.claimed).toBe(true);
    expect(res.count).toBe(42);
    // Admin branch uses the unconditional WHERE `{ id }` (no cap clause).
    expect(user.updateManyCalls[0].where).toEqual({ id: "u-admin-free" });
  });

  it("admin on a FREE plan always claims regardless of current count", async () => {
    const user = makeUser([{ count: 1 }], 100);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u-admin",
      { plan: "FREE", isAdmin: true },
      // Cap=1 with an already-at-cap user would 429 any non-admin.
      1,
      NOW,
    );
    expect(res.claimed).toBe(true);
  });

  it("non-admin on FREE plan with cap=0 always returns claimed:false", async () => {
    const user = makeUser([]); // no updateMany should be invoked
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u-free",
      { plan: "FREE", isAdmin: false },
      0,
      NOW,
    );
    expect(res.claimed).toBe(false);
    expect(user.updateManyCalls).toHaveLength(0);
  });

  it("plan='ADMIN' WITHOUT isAdmin does NOT bypass the cap", async () => {
    // Defensive: the old code keyed on plan, the new code keys on
    // isAdmin. If someone reverts to passing plan='ADMIN' but
    // isAdmin=false (shouldn't happen, but pinning the contract),
    // we must enforce the cap normally.
    const user = makeUser([{ count: 0 }, { count: 0 }, { count: 0 }]);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u-weird",
      { plan: "ADMIN", isAdmin: false },
      3,
      NOW,
    );
    expect(res.claimed).toBe(false);
    // All three branches (A, B, C-retry) attempted — i.e. went through
    // the normal capped path, not the admin shortcut.
    expect(user.updateManyCalls).toHaveLength(3);
  });
});

describe("claimDailyRefresh — `now` is reused, not re-evaluated", () => {
  it("uses the passed `now` for the todayStart key (not internal new Date())", async () => {
    const user = makeUser([{ count: 0 }, { count: 1 }], 1);
    await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );
    const branchAWhere = user.updateManyCalls[0].where as {
      dashboardRefreshDate?: { gte?: Date };
    };
    expect(branchAWhere.dashboardRefreshDate?.gte?.getTime()).toBe(
      EXPECTED_TODAY_START.getTime(),
    );
    const branchBData = user.updateManyCalls[1].data as {
      dashboardRefreshDate?: Date;
    };
    expect(branchBData.dashboardRefreshDate?.getTime()).toBe(NOW.getTime());
  });
});

describe("claimDailyRefresh — future-dated rows are treated as 'not today'", () => {
  it("branch A is bounded by tomorrowStart so future-dated rows fall through", async () => {
    // Branch A's WHERE must be `gte: todayStart AND lt: tomorrowStart`.
    // Without the upper bound, a row stamped with tomorrow's date (clock
    // skew or stale data) would match branch A and be incremented as
    // "today's bucket", giving the user an unbounded number of free
    // refreshes once the bad future date is set.
    const user = makeUser([{ count: 1 }], 1);
    await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );
    const branchAWhere = user.updateManyCalls[0].where as {
      dashboardRefreshDate?: { gte?: Date; lt?: Date };
    };
    expect(branchAWhere.dashboardRefreshDate?.gte?.getTime()).toBe(
      EXPECTED_TODAY_START.getTime(),
    );
    const expectedTomorrowStart = new Date(
      EXPECTED_TODAY_START.getTime() + 24 * 60 * 60 * 1000,
    );
    expect(branchAWhere.dashboardRefreshDate?.lt?.getTime()).toBe(
      expectedTomorrowStart.getTime(),
    );
  });

  it("branch B's OR clause includes future-dated rows so they get reset", async () => {
    const user = makeUser([{ count: 0 }, { count: 1 }], 1);
    await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      3,
      NOW,
    );
    const branchBOr = user.updateManyCalls[1].where.OR as Array<{
      dashboardRefreshDate?: unknown;
    }>;
    // Three clauses: null, past, future.
    expect(branchBOr).toHaveLength(3);
    const futureClause = branchBOr.find((c) => {
      const v = c.dashboardRefreshDate as { gte?: Date } | undefined;
      return v && "gte" in v;
    });
    expect(futureClause).toBeDefined();
  });
});

describe("claimDailyRefresh — post-claim count from authoritative row read", () => {
  it("returns the helper's findUnique count, not the pre-claim value", async () => {
    // The route's `currentCount + 1` would be stale under concurrent
    // claims. The helper reads the row AFTER the write, so callers see
    // the true count even when multiple writers raced through.
    const user = makeUser([{ count: 1 }], 3);
    const res = await claimDailyRefresh(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      user as any,
      "u1",
      { plan: "PRO", isAdmin: false },
      5, // wider cap so the count can plausibly be 3
      NOW,
    );

    expect(res.claimed).toBe(true);
    // Authoritative read says count is 3 — caller would have estimated
    // `pre + 1` (often `2`); the helper's `count` field corrects that.
    expect(res.count).toBe(3);
  });
});

describe("flooredRemaining — UI helper never returns a negative count", () => {
  it("returns cap-used when used < cap", () => {
    expect(flooredRemaining(3, 1)).toBe(2);
    expect(flooredRemaining(10, 0)).toBe(10);
  });

  it("returns 0 when used === cap", () => {
    expect(flooredRemaining(3, 3)).toBe(0);
  });

  it("returns 0 (NOT negative) when used > cap (admin bypass case)", () => {
    // Admins keep incrementing the counter past the cap because the
    // bypass branch unconditionally increments. The UI must not render
    // "-2 refreshes left" or disable the button on a negative number.
    expect(flooredRemaining(3, 5)).toBe(0);
    expect(flooredRemaining(1, 999)).toBe(0);
  });

  it("returns 0 when cap is 0 (feature disabled)", () => {
    expect(flooredRemaining(0, 0)).toBe(0);
    expect(flooredRemaining(0, 1)).toBe(0);
  });
});

/**
 * Tests for lib/posts/ensure-daily-rows.ts — server-side daily generation of
 * REAL empty draft rows for the planner.
 *
 * Two layers:
 *   1. Pure helpers (no DB): local-day UTC bounds, slot-time conversion,
 *      eligibility, date parsing.
 *   2. The DB-backed `ensureDailyRows` engine: deficit math, the MAX_UNFILLED
 *      bound, idempotency, dailyVideos<=0 skip — with prisma fully mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    campaign: { findMany: vi.fn(), update: vi.fn() },
    // Backs the PER-CAMPAIGN accounts gate (owner, 2026-08-14 — see the
    // docblock on `ensureDailyRows`'s "THE ACCOUNTS GATE, PER CAMPAIGN"
    // block). Defaulted in beforeEach to "every campaign has a linked
    // account" so the suites below, none of which are about this gate,
    // are unaffected; the one test that IS about it overrides the mock.
    connectedAccount: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
// A pass-through spy: the real row writer runs; the opt-out test proves it is never reached.
vi.mock("@/lib/scheduling/create", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/create")>();
  return { ...actual, createScheduledPostRows: vi.fn(actual.createScheduledPostRows) };
});

import {
  ensureDailyRows,
  localDayWindowUtc,
  slotLocalHour,
  slotScheduledAtUtc,
  parseLocalDate,
  isCampaignEligibleForDay,
  assignShellFolders,
  MAX_UNFILLED_AUTO_ROWS,
} from "@/lib/posts/ensure-daily-rows";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { createScheduledPostRows } from "@/lib/scheduling/create";
// ─── Pure helper: parseLocalDate ─────────────────────────────────────────────

describe("parseLocalDate", () => {
  it("parses a valid YYYY-MM-DD", () => {
    expect(parseLocalDate("2026-06-18")).toEqual({
      year: 2026,
      month: 6,
      day: 18,
    });
  });

  it("rejects malformed strings", () => {
    expect(parseLocalDate("2026-6-18")).toBeNull();
    expect(parseLocalDate("not-a-date")).toBeNull();
    expect(parseLocalDate("2026-13-01")).toBeNull();
    expect(parseLocalDate("2026-06-32")).toBeNull();
  });
});

// ─── Pure helper: localDayWindowUtc ──────────────────────────────────────────

describe("localDayWindowUtc", () => {
  it("UTC offset 0 → window is exactly the UTC calendar day", () => {
    const w = localDayWindowUtc("2026-06-18", 0)!;
    expect(w.startUtc.toISOString()).toBe("2026-06-18T00:00:00.000Z");
    expect(w.endUtc.toISOString()).toBe("2026-06-19T00:00:00.000Z");
  });

  it("EST (offset 300) → local midnight is 05:00 UTC, spanning into the next UTC day", () => {
    // local = UTC − offset → UTC = local + 5h. So local 2026-06-18 00:00
    // is 2026-06-18 05:00 UTC; the window ends 24h later.
    const w = localDayWindowUtc("2026-06-18", 300)!;
    expect(w.startUtc.toISOString()).toBe("2026-06-18T05:00:00.000Z");
    expect(w.endUtc.toISOString()).toBe("2026-06-19T05:00:00.000Z");
  });

  it("returns null for a malformed date", () => {
    expect(localDayWindowUtc("garbage", 0)).toBeNull();
  });
});

// ─── Pure helper: slotLocalHour ──────────────────────────────────────────────

describe("slotLocalHour", () => {
  it("N=3 → 09:00, 13:00, 17:00 local", () => {
    expect(slotLocalHour(0, 3)).toBe(9);
    expect(slotLocalHour(1, 3)).toBe(13);
    expect(slotLocalHour(2, 3)).toBe(17);
  });

  it("N=1 → single slot at 09:00", () => {
    expect(slotLocalHour(0, 1)).toBe(9);
  });

  it("clamps to 23 for a high slot index", () => {
    // perDay=2 → step 6h: slot 0=9, slot 1=15, slot 2=21, slot 3=27→clamp 23.
    expect(slotLocalHour(3, 2)).toBe(23);
  });
});

// ─── Pure helper: slotScheduledAtUtc ─────────────────────────────────────────

describe("slotScheduledAtUtc", () => {
  it("slot 0, UTC offset 0 → 09:00 UTC", () => {
    const d = slotScheduledAtUtc("2026-06-18", 0, 3, 0)!;
    expect(d.toISOString()).toBe("2026-06-18T09:00:00.000Z");
  });

  it("slot 0 in EST (offset 300) lands at 09:00 LOCAL = 14:00 UTC", () => {
    const d = slotScheduledAtUtc("2026-06-18", 0, 3, 300)!;
    expect(d.toISOString()).toBe("2026-06-18T14:00:00.000Z");
  });

  it("returns null for a malformed date", () => {
    expect(slotScheduledAtUtc("nope", 0, 1, 0)).toBeNull();
  });
});

// ─── Pure helper: isCampaignEligibleForDay ───────────────────────────────────

describe("isCampaignEligibleForDay", () => {
  const window = localDayWindowUtc("2026-06-18", 0)!;

  it("a campaign created before the window end is eligible", () => {
    expect(
      isCampaignEligibleForDay(new Date("2026-06-01T00:00:00Z"), window),
    ).toBe(true);
  });

  it("a campaign created today (inside the window) is eligible", () => {
    expect(
      isCampaignEligibleForDay(new Date("2026-06-18T12:00:00Z"), window),
    ).toBe(true);
  });

  it("a future-day campaign (created at/after window end) is skipped", () => {
    expect(
      isCampaignEligibleForDay(new Date("2026-06-19T00:00:00Z"), window),
    ).toBe(false);
  });
});

// ─── Engine: ensureDailyRows ─────────────────────────────────────────────────

/**
 * Make a `tx` stand-in whose count/createMany delegate to the top-level
 * scheduledPost mocks, and wire $transaction to invoke the callback with it.
 */
function wireTransaction(): void {
  const tx = {
    $queryRaw: mocks.prisma.$queryRaw,
    campaign: mocks.prisma.campaign,
    connectedAccount: mocks.prisma.connectedAccount,
    scheduledPost: {
      count: mocks.prisma.scheduledPost.count,
      createMany: mocks.prisma.scheduledPost.createMany,
      findMany: mocks.prisma.scheduledPost.findMany,
      updateMany: mocks.prisma.scheduledPost.updateMany,
    },
  };
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (t: typeof tx) => Promise<number>) => fn(tx),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({ plan: "PRO", autoDailyRowsEnabled: true });
  wireTransaction();
  mocks.prisma.scheduledPost.createMany.mockResolvedValue({ count: 0 });
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.update.mockResolvedValue({});
  // Every campaign the engine asks about has a live linked account, by
  // default — one row per requested campaignId. Real shape: only
  // `campaignId` is read by the caller (see the `Set` build in
  // ensure-daily-rows.ts), so that's all this stub needs to return.
  mocks.prisma.connectedAccount.findMany.mockImplementation(
    async ({ where }: { where?: { campaignId?: { in?: string[] } } }) =>
      (where?.campaignId?.in ?? []).map((campaignId) => ({ campaignId })),
  );
});

describe("ensureDailyRows", () => {
  it("disabled template rows create nothing, but the shell hygiene still runs", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ autoDailyRowsEnabled: false });
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "camp-frase", dailyVideos: 3, createdAt: new Date("2026-06-01T00:00:00Z"), masterCampaignId: null },
    ]);
    mocks.prisma.scheduledPost.count.mockResolvedValue(0);

    expect(await ensureDailyRows({ userId: "u-owner", today: "2026-08-09", tzOffsetMinutes: 0 }))
      .toEqual({ created: 0 });
    // Campaigns are read and the hygiene runs: the legacy isMaster soft-cancel
    // and the dangling driveWatchFolderId backstop.
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalled();
    const updates = mocks.prisma.scheduledPost.updateMany.mock.calls.map(([args]) => args);
    expect(updates).toContainEqual(expect.objectContaining({
      where: expect.objectContaining({ campaign: { isMaster: true } }),
      data: { status: "CANCELLED" },
    }));
    expect(updates).toContainEqual(expect.objectContaining({
      where: expect.objectContaining({ campaignId: "camp-frase", driveWatchFolderId: { not: null } }),
      data: { driveWatchFolderId: null },
    }));
    // No row is ever created.
    expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
    expect(createScheduledPostRows).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.count).not.toHaveBeenCalled();
  });

  it("a missing auto-rows column (P2022) still creates the daily target", async () => {
    mocks.prisma.user.findUnique.mockRejectedValueOnce(
      Object.assign(new Error("column does not exist"), { code: "P2022" }),
    );
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "camp-frase", dailyVideos: 3, createdAt: new Date("2026-06-01T00:00:00Z") },
    ]);
    mocks.prisma.scheduledPost.count.mockResolvedValue(0);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await ensureDailyRows({ userId: "u-owner", today: "2026-08-09", tzOffsetMinutes: 0 }))
        .toEqual({ created: 3 });
      expect(mocks.prisma.scheduledPost.createMany.mock.calls[0][0].data).toHaveLength(3);
      expect(createScheduledPostRows).toHaveBeenCalledTimes(1); // the spy the opt-out test relies on is live
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  /**
   * THE OWNER'S QUESTION, 2026-08-09: "I want to make sure template rows still
   * load in when I set the daily posting target on the campaigns right?"
   *
   * This is that question asked directly of the engine, with nothing already
   * on the day: set dailyVideos = 3, get exactly three real, empty, fillable
   * rows for TODAY at 09:00 / 13:00 / 17:00 local. Every other test in this
   * block probes an edge (deficit, cap, idempotency); this one pins the plain
   * happy path so a regression there cannot hide behind them.
   */
  it("dailyVideos = 3 on an empty day → exactly THREE rows for today at 09/13/17 local", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-frase",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0) // nothing scheduled today yet
      .mockResolvedValueOnce(0); // no accumulated unfilled drafts

    const res = await ensureDailyRows({
      userId: "u-owner",
      today: "2026-08-09",
      tzOffsetMinutes: 0, // UTC, so local hour === UTC hour in the assertion
    });

    expect(res.created).toBe(3);
    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    expect(arg.data).toHaveLength(3);
    expect(
      arg.data.map((r: { scheduledAt: Date }) => r.scheduledAt.toISOString()),
    ).toEqual([
      "2026-08-09T09:00:00.000Z",
      "2026-08-09T13:00:00.000Z",
      "2026-08-09T17:00:00.000Z",
    ]);
    // They are fillable planner rows, not publishable posts: no video, no
    // targets, empty description, NOT_STARTED.
    for (const row of arg.data) {
      expect(row.campaignId).toBe("camp-frase");
      expect(row.description).toBe("");
      expect(row.creativePhase).toBe("NOT_STARTED");
      expect(row.status).toBe("SCHEDULED");
      expect("videoId" in row).toBe(false);
    }
  });

  it("each new row takes the creator's \"Require approval by default\" (owner 2026-10-23)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ plan: "PRO", requireApprovalByDefault: true });
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "camp-frase", dailyVideos: 2, createdAt: new Date("2026-06-01T00:00:00Z") },
    ]);
    mocks.prisma.scheduledPost.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);

    await ensureDailyRows({ userId: "u-owner", today: "2026-08-09", tzOffsetMinutes: 0 });

    const rows = mocks.prisma.scheduledPost.createMany.mock.calls[0][0].data as Array<{ creatorRequireApproval: unknown }>;
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.creatorRequireApproval).toBe(true);
  });

  /**
   * ⛳ THE ACCOUNTS GATE, PER CAMPAIGN (owner, 2026-08-14) — the root-cause
   * fix for the 1,334 overdue-ScheduledPost-row production bug. A campaign
   * with `dailyVideos > 0` but ZERO live linked accounts must generate
   * nothing, forever, until an account is linked — not once, then
   * accumulate empty shells every day the creator never notices.
   */
  it("a campaign with dailyVideos > 0 but NO linked account generates ZERO rows", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-unlinked",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    // Override the suite-wide default: this campaign has no linked account.
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);

    const res = await ensureDailyRows({
      userId: "u-owner",
      today: "2026-08-09",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
  });

  it.each([
    ["ONLY a tracking-only account (added by username) generates ZERO rows", "", false],
    // The control: same setup with a login account DOES generate rows, so the
    // zero above is the rail filter's doing and nothing else's.
    ["a login account generates its rows (control)", "enc:token", true],
  ])("a deal with %s", async (_label, accessToken, creates) => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "camp-tracked", dailyVideos: 3, createdAt: new Date("2026-06-01T00:00:00Z") },
    ]);
    // Room for rows in BOTH cases (today's count, the anti-runaway count), so
    // only the rail filter can stop the tracking-only case. Reset after.
    mocks.prisma.scheduledPost.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    // The double applies the rail filter the engine sends (accessToken not ""),
    // so dropping it fails the tracking-only case.
    const accounts = [{ campaignId: "camp-tracked", accessToken }];
    mocks.prisma.connectedAccount.findMany.mockImplementation(
      async ({ where }: { where?: { campaignId?: { in?: string[] }; accessToken?: { not?: string } } }) =>
        accounts
          .filter((a) => where?.campaignId?.in?.includes(a.campaignId))
          .filter((a) => !where?.accessToken || a.accessToken !== where.accessToken.not)
          .map((a) => ({ campaignId: a.campaignId })),
    );

    await ensureDailyRows({
      userId: "u-owner",
      today: "2026-08-09",
      tzOffsetMinutes: 0,
    });

    // Unread once-values must not leak into the next test.
    mocks.prisma.scheduledPost.count.mockReset();
    if (creates) expect(mocks.prisma.scheduledPost.createMany).toHaveBeenCalledTimes(1);
    else expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
  });

  it("raising the daily target mid-day tops the day up to the NEW number", async () => {
    // dailyVideos 3 → 5 with three rows already down: two more, and numbered
    // from the unfilled remainder (slots 3 and 4) so they don't clone 09:00.
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-frase",
        dailyVideos: 5,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(3) // today's three existing rows
      .mockResolvedValueOnce(3); // under the anti-runaway cap

    const res = await ensureDailyRows({
      userId: "u-owner",
      today: "2026-08-09",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(2);
    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    const hours = arg.data.map((r: { scheduledAt: Date }) =>
      r.scheduledAt.getUTCHours(),
    );
    // perDay 5 → step 2.4h; slots 3 and 4 → 09 + 7 = 16 and 09 + 10 = 19.
    expect(hours).toEqual([16, 19]);
    expect(new Set(hours).size).toBe(2);
  });

  it("creates the deficit (N − today's count) for a campaign", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    // First count = today's slots (1 already exists), second = unfilled drafts.
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(1) // today's window count
      .mockResolvedValueOnce(1); // unfilled drafts (under cap)

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(2); // deficit = 3 − 1
    expect(mocks.prisma.scheduledPost.createMany).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    expect(arg.data).toHaveLength(2);
    // Every row is an empty publish-safe draft, dated inside today's window.
    for (const row of arg.data) {
      expect(row.userId).toBe("u1");
      expect(row.campaignId).toBe("camp-1");
      expect(row.description).toBe("");
      expect(row.status).toBe("SCHEDULED");
      expect(row.creativePhase).toBe("NOT_STARTED");
      expect(row.sortOrder).toBeGreaterThanOrEqual(INITIAL_TOP_SORT_ORDER);
      expect(row.scheduledAt.toISOString().startsWith("2026-06-18")).toBe(true);
    }
    // sortOrders are distinct.
    const orders = arg.data.map((r: { sortOrder: number }) => r.sortOrder);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("non-UTC offset places rows in today's local window (offset 300)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 1,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0) // none yet today
      .mockResolvedValueOnce(0); // no unfilled drafts

    await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 300,
    });

    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    // slot 0, 09:00 EST local → 14:00 UTC.
    expect(arg.data[0].scheduledAt.toISOString()).toBe("2026-06-18T14:00:00.000Z");
    // The window-count query used the EST window [05:00, next 05:00) UTC.
    const countArgs = mocks.prisma.scheduledPost.count.mock.calls[0][0];
    expect(countArgs.where.scheduledAt.gte.toISOString()).toBe(
      "2026-06-18T05:00:00.000Z",
    );
    expect(countArgs.where.scheduledAt.lt.toISOString()).toBe(
      "2026-06-19T05:00:00.000Z",
    );
  });

  it("is idempotent: count == N → creates 0", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count.mockResolvedValueOnce(3); // already full

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
    // Short-circuits before checking the unfilled-draft cap.
    expect(mocks.prisma.scheduledPost.count).toHaveBeenCalledTimes(1);
  });

  it.each(["FREE", "LITE", "PRO", "MAX", "ADMIN"] as const)(
    "%s uses the same plan-independent auto-generation safety bound",
    async (plan) => {
      mocks.prisma.user.findUnique.mockResolvedValue({
        plan,
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      });
      mocks.prisma.campaign.findMany.mockResolvedValue([
        {
          id: "camp-1",
          dailyVideos: 3,
          createdAt: new Date("2026-06-01T00:00:00Z"),
        },
      ]);
      mocks.prisma.scheduledPost.count
        .mockResolvedValueOnce(0) // deficit = 3
        .mockResolvedValueOnce(MAX_UNFILLED_AUTO_ROWS);

      const res = await ensureDailyRows({
        userId: "u1",
        today: "2026-06-18",
        tzOffsetMinutes: 0,
      });

      expect(res.created).toBe(0);
      expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
      expect(MAX_UNFILLED_AUTO_ROWS).toBe(120);
      expect(mocks.prisma.user.findUnique.mock.calls).toEqual([
        [{ where: { id: "u1" }, select: { autoDailyRowsEnabled: true } }],
      ]);
    },
  );

  it("every plan keeps auto-generating beyond the retired 30-row tier wall", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0) // deficit = 3
      .mockResolvedValueOnce(30); // retired plan-dependent wall

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(3);
    // The plan is never consulted: only the auto-rows and approval switches.
    expect(mocks.prisma.user.findUnique.mock.calls).toEqual([
      [{ where: { id: "u1" }, select: { autoDailyRowsEnabled: true } }],
      [{ where: { id: "u1" }, select: { requireApprovalByDefault: true } }],
    ]);
  });

  it("respects the MAX_UNFILLED bound: at the cap → creates 0", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0) // deficit = 3
      .mockResolvedValueOnce(MAX_UNFILLED_AUTO_ROWS); // already at cap

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
  });

  it("caps the day's fill so total unfilled never exceeds MAX_UNFILLED", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0) // deficit = 3
      .mockResolvedValueOnce(MAX_UNFILLED_AUTO_ROWS - 1); // 1 slot of room

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(1); // min(deficit=3, room=1)
    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    expect(arg.data).toHaveLength(1);
  });

  it("skips campaigns with dailyVideos <= 0 (no DB reads for them)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { id: "camp-0", dailyVideos: 0, createdAt: new Date("2026-06-01T00:00:00Z") },
      { id: "camp-neg", dailyVideos: -2, createdAt: new Date("2026-06-01T00:00:00Z") },
    ]);

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.scheduledPost.count).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
  });

  it("skips future-day campaigns (createdAt after today's window)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-future",
        dailyVideos: 3,
        createdAt: new Date("2026-06-20T00:00:00Z"), // after the 6/18 window
      },
    ]);

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.scheduledPost.count).not.toHaveBeenCalled();
  });

  it("returns 0 (no DB writes) for a malformed today", async () => {
    const res = await ensureDailyRows({
      userId: "u1",
      today: "garbage",
      tzOffsetMinutes: 0,
    });
    expect(res.created).toBe(0);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("returns 0 when the user has no active campaigns", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });
    expect(res.created).toBe(0);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
  it("excludes isMaster campaigns from generation (matches GET /api/campaigns)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
    await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isMaster: false }),
      }),
    );
  });

  it("syncs stale replica dailyVideos from the linked master before deficit math", async () => {
    mocks.prisma.campaign.findMany
      .mockResolvedValueOnce([
        {
          id: "replica-1",
          dailyVideos: 2,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          masterCampaignId: "master-1",
        },
      ])
      .mockResolvedValueOnce([{ id: "replica-1", dailyVideos: 2, createdAt: new Date("2026-06-01T00:00:00Z"), masterCampaignId: "master-1" }])
      .mockResolvedValueOnce([{ id: "master-1", dailyVideos: 6 }]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: "replica-1" },
      data: { dailyVideos: 6 },
    });
    expect(res.created).toBe(6);
    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    expect(arg.data).toHaveLength(6);
  });

  it("anti-runaway cap ignores CANCELLED (dismissed) auto-shells — counts only LIVE unfilled drafts", async () => {
    // Regression for the silent per-campaign freeze: dismissed auto-shells are
    // soft-cancelled (status → CANCELLED, terminal) while keeping videoId=null +
    // no targets. Without a status predicate they'd match the cap query forever
    // and permanently stop daily generation once ≥ MAX_UNFILLED accumulate.
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
        masterCampaignId: null,
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0) // today's window count → deficit 3
      .mockResolvedValueOnce(0); // LIVE unfilled drafts (CANCELLED excluded)

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(3);
    // Load-bearing: the cap query EXCLUDES CANCELLED so dismissing a shell drops
    // it from the count and lets generation resume (the documented recovery path).
    const capWhere = mocks.prisma.scheduledPost.count.mock.calls[1][0].where;
    expect(capWhere.status).toEqual({ not: "CANCELLED" });
    // The other cap predicates still stand (empty, unfilled drafts).
    expect(capWhere.videoId).toBeNull();
    expect(capWhere.targets).toEqual({ none: {} });
    expect(capWhere.userId).toBe("u1");
    expect(capWhere.campaignId).toBe("camp-1");
  });

  it("incremental same-day fill numbers slots from todayCount — never clones the 09:00 slot", async () => {
    // deficit>0 with todayCount>0 (a mid-day dailyVideos raise, or a deleted
    // row). New rows must land in the UNFILLED remainder of the day, not restart
    // at 09:00 and duplicate an already-present slot.
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
        masterCampaignId: null,
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(1) // one row already today (the 09:00 slot) → deficit 2
      .mockResolvedValueOnce(1); // LIVE unfilled (under cap)
    mocks.prisma.scheduledPost.createMany.mockResolvedValue({ count: 2 });

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(2);
    const arg = mocks.prisma.scheduledPost.createMany.mock.calls[0][0];
    const times = arg.data.map((r: { scheduledAt: Date }) =>
      r.scheduledAt.toISOString(),
    );
    // Slots numbered todayCount+slot = 1,2 → 13:00, 17:00 (perDay=3 steps 4h).
    expect(times).toEqual([
      "2026-06-18T13:00:00.000Z",
      "2026-06-18T17:00:00.000Z",
    ]);
    // The regression guard: the already-present 09:00 slot is NOT recreated.
    expect(times).not.toContain("2026-06-18T09:00:00.000Z");
    // Newly-created times are distinct from each other.
    expect(new Set(times).size).toBe(times.length);
  });

  it("soft-cancels legacy empty shells tied to isMaster templates on run", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 1,
        createdAt: new Date("2026-06-01T00:00:00Z"),
        masterCampaignId: null,
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);

    await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          campaign: { isMaster: true },
        }),
        data: { status: "CANCELLED" },
      }),
    );
  });

});


describe("daily row consolidation boundary", () => {
  const campaign = { id: "source", dailyVideos: 2, createdAt: new Date("2026-06-01T00:00:00Z"), masterCampaignId: null };
  const args = { userId: "owner", today: "2026-06-18", tzOffsetMinutes: 0 };
  beforeEach(() => {
    mocks.prisma.campaign.findMany.mockReset().mockResolvedValue([campaign]);
    mocks.prisma.scheduledPost.count.mockReset().mockResolvedValue(0);
  });
  it("drops a stale source snapshot after the lock-time active/owner read", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValueOnce([campaign]).mockResolvedValueOnce([]);
    expect(await ensureDailyRows(args)).toEqual({ created: 0 });
    expect(mocks.prisma.campaign.findMany.mock.calls[1][0].where).toMatchObject({ id: { in: ["source"] }, userId: "owner", archivedAt: null, isMaster: false });
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
  it("locks owner then campaigns in sorted order before fresh reads", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([campaign, { ...campaign, id: "a" }]);
    await ensureDailyRows(args);
    const queries = mocks.prisma.$queryRaw.mock.calls;
    expect(queries[0][0].join("?")).toContain('FROM "User"');
    expect(queries[1][1]).toBe("a");
    expect(queries[2][1]).toBe("source");
    expect(mocks.prisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(mocks.prisma.campaign.findMany.mock.invocationCallOrder[1]);
  });
  // F1: a multi-folder deal's shells are dealt across its ACTIVE folders
  // (oldest first); 0 or 1 folder keeps the old sole-folder stamp.
  const folder = (id: string, isActive = true, day = 1) => ({ id, campaignId: "source", isActive, createdAt: new Date(`2026-05-0${day}T00:00:00Z`) });
  it.each([
    [[], [null, null]],
    [[folder("one")], ["one", "one"]],
    [[folder("one", false)], ["one", "one"]],
    [[folder("two", true, 2), folder("one", true, 1)], ["one", "two"]],
    [[folder("one"), folder("two", false, 2)], ["one", "one"]],
    [[folder("one", false), folder("two", false, 2)], [null, null]],
  ])("stamps the locked folders %j as %j", async (folders, expected) => {
    mocks.prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(folders);
    await ensureDailyRows(args);
    const rows = mocks.prisma.scheduledPost.createMany.mock.calls[0][0].data;
    expect(rows.map((row: { driveWatchFolderId: string | null }) => row.driveWatchFolderId)).toEqual(expected);
  });
  it("repairs a today-or-later unassigned shell under the folder locks before the deficit", async () => {
    mocks.prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([folder("one"), folder("two", true, 2)]);
    mocks.prisma.scheduledPost.findMany
      .mockResolvedValueOnce([{ scheduledAt: new Date("2026-06-18T09:00:00Z"), driveWatchFolderId: "one" }])
      .mockResolvedValueOnce([{ id: "orphan", scheduledAt: new Date("2026-06-18T13:00:00Z") }]);
    mocks.prisma.scheduledPost.count.mockResolvedValueOnce(2).mockResolvedValue(0);
    expect(await ensureDailyRows(args)).toEqual({ created: 0 });
    const open = { userId: "owner", campaignId: "source", videoId: null, targets: { none: {} }, status: "SCHEDULED", scheduledAt: { gte: new Date("2026-06-18T00:00:00Z") } };
    const shellQuery = mocks.prisma.scheduledPost.findMany.mock.calls[1][0].where;
    // Only untouched auto shells are dealt a folder; a creator-typed row never is.
    expect(shellQuery).toEqual({ ...open, description: "", creativePhase: "NOT_STARTED", driveWatchFolderId: null });
    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenCalledWith({ where: { ...open, driveWatchFolderId: { not: null, notIn: ["one", "two"] } }, data: { driveWatchFolderId: null } });
    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenLastCalledWith({ where: { AND: [shellQuery, { id: { in: ["orphan"] } }] }, data: { driveWatchFolderId: "two" } });
    expect(mocks.prisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(mocks.prisma.scheduledPost.updateMany.mock.invocationCallOrder[1]);
    expect(mocks.prisma.scheduledPost.updateMany.mock.invocationCallOrder[1]).toBeLessThan(mocks.prisma.scheduledPost.findMany.mock.invocationCallOrder[0]);
    expect(mocks.prisma.scheduledPost.updateMany.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.prisma.scheduledPost.count.mock.invocationCallOrder[0]);
  });
  // A deleted (or moved) folder's id is cleared on 0- and 1-folder deals too:
  // the sole folder's queue claims NULL targetless rows, never a dead id.
  it.each([
    [[], { not: null }],
    [[folder("one")], { not: null, notIn: ["one"] }],
    [[folder("one", false)], { not: null, notIn: ["one"] }],
  ])("clears a dead folder id on the locked folders %j, and deals nothing", async (folders, filter) => {
    mocks.prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(folders);
    await ensureDailyRows(args);
    expect(mocks.prisma.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { userId: "owner", campaignId: "source", videoId: null, targets: { none: {} }, status: "SCHEDULED", scheduledAt: { gte: new Date("2026-06-18T00:00:00Z") }, driveWatchFolderId: filter },
      data: { driveWatchFolderId: null },
    });
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
  it("uses the fresh daily target and can retry an unchanged deficit", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValueOnce([campaign]).mockResolvedValue([{ ...campaign, dailyVideos: 1 }]);
    expect(await ensureDailyRows(args)).toEqual({ created: 1 });
    mocks.prisma.scheduledPost.count.mockResolvedValue(1);
    expect(await ensureDailyRows(args)).toEqual({ created: 0 });
    expect(mocks.prisma.scheduledPost.createMany).toHaveBeenCalledTimes(1);
  });
});

// ─── Pure helper: assignShellFolders (F1) ────────────────────────────────────

describe("assignShellFolders", () => {
  const at = (day: number) => new Date(`2026-05-${String(day).padStart(2, "0")}T00:00:00Z`);
  const A = { id: "a", createdAt: at(1), isActive: true };
  const B = { id: "b", createdAt: at(2), isActive: true };
  const C = { id: "c", createdAt: at(3), isActive: true };
  const none = new Map<string, number>();
  const tally = (ids: Array<string | null>) => ids.reduce<Record<string, number>>((t, id) => ({ ...t, [String(id)]: (t[String(id)] ?? 0) + 1 }), {});

  it.each([
    // folders, daily target, per-folder split
    [[A], 0, {}],
    [[A], 1, { a: 1 }],
    [[A], 5, { a: 5 }],
    [[A], 7, { a: 7 }],
    [[A, B], 0, {}],
    [[A, B], 1, { a: 1 }],
    [[A, B], 5, { a: 3, b: 2 }],
    [[A, B], 7, { a: 4, b: 3 }],
    [[A, B, C], 0, {}],
    [[A, B, C], 1, { a: 1 }],
    [[A, B, C], 5, { a: 2, b: 2, c: 1 }],
    [[A, B, C], 7, { a: 3, b: 2, c: 2 }],
  ])("%j folders, target %i → %j (remainder to the earliest)", (folders, target, split) => {
    const picks = assignShellFolders(folders, none, target);
    expect(picks).toHaveLength(target);
    expect(tally(picks)).toEqual(split);
  });

  it("deals round-robin, oldest folder first, whatever order the rows were read in", () => {
    expect(assignShellFolders([C, A, B], none, 7)).toEqual(["a", "b", "c", "a", "b", "c", "a"]);
    const sameDay = { ...B, createdAt: A.createdAt, id: "0" };
    expect(assignShellFolders([A, sameDay], none, 2)).toEqual(["0", "a"]);
  });

  it("skips an archived (inactive) folder on a multi-folder deal", () => {
    expect(tally(assignShellFolders([A, { ...B, isActive: false }, C], none, 5))).toEqual({ a: 3, c: 2 });
    expect(assignShellFolders([A, { ...B, isActive: false }], none, 3)).toEqual(["a", "a", "a"]);
  });

  it("gives null on a multi-folder deal with no active folder, and keeps the sole-folder stamp otherwise", () => {
    expect(assignShellFolders([{ ...A, isActive: false }, { ...B, isActive: false }], none, 2)).toEqual([null, null]);
    expect(assignShellFolders([{ ...A, isActive: false }], none, 2)).toEqual(["a", "a"]);
    expect(assignShellFolders([], none, 2)).toEqual([null, null]);
  });

  it("is stable across re-runs: a top-up fills only the short folders and lands on the same split", () => {
    const first = assignShellFolders([A, B, C], none, 7);
    expect(assignShellFolders([A, B, C], none, 7)).toEqual(first);
    // Same day, two of A's three shells deleted (B and C still at their
    // share): the top-up goes back to A, and the split is the fresh one again.
    const have = new Map([["a", 1], ["b", 2], ["c", 2]]);
    expect(assignShellFolders([A, B, C], have, 2)).toEqual(["a", "a"]);
    // Folder B already over its share (imports): new shells go elsewhere.
    expect(assignShellFolders([A, B], new Map([["b", 3]]), 2)).toEqual(["a", "a"]);
  });
});

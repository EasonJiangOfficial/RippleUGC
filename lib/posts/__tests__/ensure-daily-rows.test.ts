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
    scheduledPost: { count: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  ensureDailyRows,
  localDayWindowUtc,
  slotLocalHour,
  slotScheduledAtUtc,
  parseLocalDate,
  isCampaignEligibleForDay,
  MAX_UNFILLED_AUTO_ROWS,
} from "@/lib/posts/ensure-daily-rows";
import { PLANNER_RUNWAY_ROWS_MAX } from "@/lib/plan/max-benefits";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";

import {
  ENTITLED_PLAN_FIELDS,
  FREE_PLAN_FIELDS,
  lapsedManagedCreator,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";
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
    scheduledPost: {
      count: mocks.prisma.scheduledPost.count,
      createMany: mocks.prisma.scheduledPost.createMany,
    },
  };
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (t: typeof tx) => Promise<number>) => fn(tx),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.user.findUnique.mockResolvedValue({ plan: "PRO" });
  wireTransaction();
  mocks.prisma.scheduledPost.createMany.mockResolvedValue({ count: 0 });
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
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

  it("skips ROSTERED creators — the script-drop cron owns their daily rows", async () => {
    // Spec Q17: membership, not plan. Two writers for one creator's daily rows
    // would collide, and the script-drop cron is the one that fills a rostered
    // creator's planner. Keying this on PRO/MAX instead would silently stop
    // generating daily rows for all 140 paying creators.
    mocks.prisma.user.findUnique.mockResolvedValue({
      managedByVa: { id: "va-assignment-1" },
      ...ENTITLED_PLAN_FIELDS,
    });

    const res = await ensureDailyRows({
      userId: "u-rostered",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "LAPSED-TRIAL rostered creator
  // is NO LONGER skipped — they get ordinary rows", which asserted a past
  // `trialEndsAt` (row still MAX) fell the creator off the managed gate, so
  // this site had to stop suppressing them (or they'd get no rows from either
  // writer). Owner ruling: the trial ends on 5 posted videos, not a date —
  // and `isVaManagedFulfilmentActive`'s entitlement half never sees the post
  // count (see lib/va/__tests__/managed-fulfilment-entitlement.test.ts's
  // REGRESSION test), so once the trial clock reads inactive it falls
  // straight through to the raw `plan` column, still "MAX" here. A merely
  // PAST trial date therefore STILL passes the gate, and this site keeps
  // suppressing the creator exactly like any other rostered+entitled row —
  // the script-drop cron still owns their rows. See the sibling test below
  // for the shape that actually un-suppresses them.
  it("a rostered creator with a PAST trial date is STILL skipped (a date ends nothing)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(lapsedManagedCreator());
    mocks.prisma.campaign.findMany.mockResolvedValue([]);

    const res = await ensureDailyRows({
      userId: "u-lapsed",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("a GENUINELY FINISHED trial (decided, stored FREE) rostered creator is NO LONGER skipped — ordinary rows", async () => {
    // The shape that actually un-suppresses a rostered creator now: not a
    // past date, but a real decision — `plan: "FREE", trialDecisionMade:
    // true`. The script-drop cron applies the same gate and stops serving
    // them too, so this site must take over or they'd get NO rows at all.
    mocks.prisma.user.findUnique.mockResolvedValue({
      managedByVa: { id: "va-assignment-1" },
      ...FREE_PLAN_FIELDS,
    });
    mocks.prisma.campaign.findMany.mockResolvedValue([]);

    await ensureDailyRows({
      userId: "u-finished-trial",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(mocks.prisma.campaign.findMany).toHaveBeenCalled();
  });

  it("does NOT skip an unrostered paying creator (the Q17 anchor)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ managedByVa: null });
    mocks.prisma.campaign.findMany.mockResolvedValue([]);

    await ensureDailyRows({
      userId: "u-paying",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(mocks.prisma.campaign.findMany).toHaveBeenCalled();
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

  /**
   * ═══ THE PER-PLAN PLANNER RUNWAY (2026-08-08, v2-max-tier lane) ═══════════
   *
   * The bound below used to be the flat `MAX_UNFILLED_AUTO_ROWS` for everybody.
   * It is now `plannerRunwayRows(effectivePlan(owner))` — MAX/ADMIN 120, every
   * other tier the SAME 30 as before. These four cases are the proof of both
   * halves, and the LITE/PRO ones are the ones that matter: this change is only
   * legitimate if it took nothing from a paying customer.
   *
   * They also pin that no EXTRA query was added — the plan columns ride along
   * on the `user.findUnique` the managed-fulfilment gate already performs.
   */
  it.each([
    ["LITE", MAX_UNFILLED_AUTO_ROWS],
    ["PRO", MAX_UNFILLED_AUTO_ROWS],
    ["MAX", PLANNER_RUNWAY_ROWS_MAX],
    ["ADMIN", PLANNER_RUNWAY_ROWS_MAX],
  ] as const)(
    "%s stops at a runway of %i unfilled drafts",
    async (plan, runway) => {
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
        .mockResolvedValueOnce(runway); // exactly at THIS plan's runway

      const res = await ensureDailyRows({
        userId: "u1",
        today: "2026-06-18",
        tzOffsetMinutes: 0,
      });

      expect(res.created).toBe(0);
      expect(mocks.prisma.scheduledPost.createMany).not.toHaveBeenCalled();
      // No extra round trip for the plan — the fulfilment gate's read supplies it.
      expect(mocks.prisma.user.findUnique).toHaveBeenCalledTimes(1);
    },
  );

  it("MAX keeps generating exactly where PRO would have stopped", async () => {
    // The positive half. At 30 accumulated drafts a PRO campaign creates 0
    // (asserted above); a MAX campaign still has 90 slots of room, so the same
    // fixture must produce a full day's fill. Without this, setting MAX's
    // runway to 30 by accident would still pass every assertion above.
    mocks.prisma.user.findUnique.mockResolvedValue({
      plan: "MAX",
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
      .mockResolvedValueOnce(MAX_UNFILLED_AUTO_ROWS); // PRO's wall

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(3);
    expect(PLANNER_RUNWAY_ROWS_MAX).toBeGreaterThan(MAX_UNFILLED_AUTO_ROWS);
  });

  // ⚠️ INVERTED TRIGGER, NOT DELETED (2026-08-15). Was "a LAPSED MAX trial
  // gets the BASE runway, not Max's", triggered by a past `trialEndsAt`
  // alone. Owner ruling: the trial ends on 5 posted videos, not a date — so
  // this fixture now spends the post budget (`trialPostsPublished: 5`)
  // instead of just aging the clock. `owner` flows straight into
  // `effectivePlan` here (unlike the reconstructed literal
  // `hasManagedFulfilmentEntitlement` builds), so the count IS read: it trips
  // `needsTrialDecision`, `effectivePlan` resolves FREE, and the base runway
  // applies — same MEANING as before ("a finished trial gets the base
  // runway"), same result, new trigger. See the sibling test below for proof
  // that a past date ALONE (budget unspent) no longer does this.
  it("a trial that has SPENT its post budget gets the BASE runway, not Max's", async () => {
    // Most stored MAX rows are trial-created. Reading the raw column instead of
    // `effectivePlan` would hand the larger runway to every finished-trial
    // free-rider.
    mocks.prisma.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      trialPostsPublished: 5,
    });
    mocks.prisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp-1",
        dailyVideos: 3,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
    ]);
    mocks.prisma.scheduledPost.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(MAX_UNFILLED_AUTO_ROWS);

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(0);
  });

  it("a PAST trial date alone (budget unspent) gets MAX's FULL runway — a date ends nothing", async () => {
    // Same fixture as above, minus the spent budget: `trialPostsPublished` is
    // absent (reads as 0 < 5), so `needsTrialDecision` never fires and
    // `effectivePlan` falls through to the raw "MAX" column — the same
    // outcome as any other MAX row with no trial at all.
    mocks.prisma.user.findUnique.mockResolvedValue({
      plan: "MAX",
      trialEndsAt: new Date(Date.now() - 86_400_000),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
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
      .mockResolvedValueOnce(MAX_UNFILLED_AUTO_ROWS); // PRO's wall, not MAX's

    const res = await ensureDailyRows({
      userId: "u1",
      today: "2026-06-18",
      tzOffsetMinutes: 0,
    });

    expect(res.created).toBe(3);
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

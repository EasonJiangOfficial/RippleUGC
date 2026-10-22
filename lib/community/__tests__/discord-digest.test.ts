import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma + every reuse helper buildCreatorDigest calls, so these tests
// exercise the digest's OWN logic (delta math, trend classification, hasContent,
// section rendering).
const { prismaMock, viewStatsMock, leaderTodosMock, selfTodosMock, weeklyGoalsMock, roadmapMock, incomeMock } =
  vi.hoisted(() => ({
    prismaMock: {
      creatorViewSnapshot: { findMany: vi.fn() },
      campaign: { findMany: vi.fn().mockResolvedValue([]) },
      scheduledPost: { count: vi.fn().mockResolvedValue(0) },
      creatorTrendAlert: { findMany: vi.fn().mockResolvedValue([]) },
      campaignMessaging: { findFirst: vi.fn() },
      creatorApprovalChannel: { findUnique: vi.fn(), findMany: vi.fn() },
      // The digest resolves the org's To-Dos + Weekly Goals master toggle
      // (owner, 2026-08-09) before it gathers sections. Default ENABLED here,
      // which is the org default, so every pre-existing case is unchanged; the
      // disabled direction gets its own case at the bottom of this file.
      user: { findUnique: vi.fn() },
    },
    viewStatsMock: vi.fn(),
    leaderTodosMock: vi.fn(),
    selfTodosMock: vi.fn(),
    weeklyGoalsMock: vi.fn(),
    roadmapMock: vi.fn(),
    incomeMock: vi.fn(),
  }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/brand-view-stats", () => ({ aggregateMemberViewStats: viewStatsMock }));
vi.mock("@/lib/community/creator-todos", () => ({ getCreatorTodosForLeader: leaderTodosMock }));
vi.mock("@/lib/community/self-todos", () => ({ getSelfTodosForCreator: selfTodosMock }));
vi.mock("@/lib/community/weekly-goals", () => ({ getWeeklyGoalsForCreator: weeklyGoalsMock }));
vi.mock("@/lib/community/roadmap", () => ({ getMemberRoadmapProgressForLeader: roadmapMock }));
vi.mock("@/lib/finances/creator-projection", () => ({ projectCreatorIncome: incomeMock }));
vi.mock("@/lib/posts/ensure-daily-rows", () => ({
  ensureDailyRows: vi.fn().mockResolvedValue({ created: 0 }),
  localDayWindowUtc: vi.fn(() => ({
    startUtc: new Date("2026-07-01T00:00:00.000Z"),
    endUtc: new Date("2026-07-02T00:00:00.000Z"),
  })),
}));

import {
  buildCreatorDigest,
  formatDigestEmbed,
  formatCompact,
  classifyViewPerformance,
  dayIndex,
  resolveDigestDiscordStatusForCreators,
  type CreatorDigestData,
} from "@/lib/community/discord-digest";

const NOW = new Date("2026-07-01T08:00:00.000Z");
const TODAY = dayIndex(NOW);
const CID = "creator1";
const BID = "brand1";

/** A view-aggregate return for our single creator. */
function agg(totalViews: number, videosPosted: number) {
  return {
    byCreator: new Map([[CID, { totalViews, videosPosted }]]),
    totalViews,
    totalVideos: videosPosted,
  };
}

/** all-time call (no `since`) returns lifetime total; windowed call returns the
 *  yesterday video count. */
function setViews(total: number, videosYesterday: number) {
  viewStatsMock.mockImplementation((_ids: string[], since?: Date) =>
    Promise.resolve(since === undefined ? agg(total, 0) : agg(0, videosYesterday)),
  );
}

/** A prior CreatorViewSnapshot row (day is an absolute day-index; pass a negative
 *  offset for "N days before today"). */
function snap(dayOffset: number, totalViews: number) {
  return { day: TODAY + dayOffset, totalViews };
}

/** Newest-first snapshot list the code pulls with findMany. */
function setSnapshots(rows: ReturnType<typeof snap>[]) {
  prismaMock.creatorViewSnapshot.findMany.mockResolvedValue(rows);
}

function todo(status: string, title: string, completed = false) {
  return {
    id: `t-${title}`,
    title,
    description: null,
    startDate: null,
    dueDate: NOW.toISOString(),
    completedAt: completed ? NOW.toISOString() : null,
    status,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  setViews(0, 0);
  prismaMock.creatorViewSnapshot.findMany.mockResolvedValue([]);
  // Org's To-Dos + Weekly Goals master toggle — ON, the org default.
  prismaMock.user.findUnique.mockResolvedValue({
    todosAndWeeklyGoalsEnabled: true,
  });
  leaderTodosMock.mockResolvedValue([]);
  selfTodosMock.mockResolvedValue([]);
  weeklyGoalsMock.mockResolvedValue([]);
  roadmapMock.mockResolvedValue(null);
  // Underivable by default (no deals / no rate) — the honest default.
  incomeMock.mockResolvedValue(null);
});

describe("formatCompact", () => {
  it("formats magnitudes (1 decimal in the K range, rounds the M boundary)", () => {
    expect(formatCompact(0)).toBe("0");
    expect(formatCompact(812)).toBe("812");
    expect(formatCompact(1000)).toBe("1K");
    expect(formatCompact(3912)).toBe("3.9K");
    expect(formatCompact(4000)).toBe("4K");
    expect(formatCompact(10900)).toBe("10.9K");
    expect(formatCompact(12340)).toBe("12.3K");
    expect(formatCompact(999_999)).toBe("1M"); // rounds up into M, never "1000K"
    expect(formatCompact(1_000_000)).toBe("1M");
    expect(formatCompact(10_900_000)).toBe("10.9M");
  });
});

describe("classifyViewPerformance", () => {
  // Recent baseline of 100 views/day (400 gained over a 4-day prior window).
  const baseline = { baselineGain: 400, baselineDays: 4, sampleCount: 3, daysSincePrior: 1 };

  it("null with no delta (brand-scoped / first-ever day)", () => {
    expect(classifyViewPerformance({ ...baseline, viewsDelta: null })).toBeNull();
  });

  it("null with too few prior snapshots to call a trend", () => {
    expect(
      classifyViewPerformance({ ...baseline, sampleCount: 2, viewsDelta: 1000 }),
    ).toBeNull();
  });

  it("null on a degenerate window (all prior snapshots on one day)", () => {
    expect(
      classifyViewPerformance({ ...baseline, baselineDays: 0, viewsDelta: 1000 }),
    ).toBeNull();
  });

  it("'up' when today's rate clears the baseline by ≥25%", () => {
    // 130/day today vs 100/day baseline → ratio 1.3.
    expect(classifyViewPerformance({ ...baseline, viewsDelta: 130 })).toBe("up");
  });

  it("'flat' when today's rate sits inside the ±band", () => {
    // 100/day == baseline; and 90/day is still inside [0.7, 1.25).
    expect(classifyViewPerformance({ ...baseline, viewsDelta: 100 })).toBe("flat");
    expect(classifyViewPerformance({ ...baseline, viewsDelta: 90 })).toBe("flat");
  });

  it("'down' when today's rate falls ≥30% below the baseline — including 0 today", () => {
    expect(classifyViewPerformance({ ...baseline, viewsDelta: 50 })).toBe("down"); // ratio 0.5
    expect(classifyViewPerformance({ ...baseline, viewsDelta: 0 })).toBe("down"); // ratio 0
  });

  it("normalises multi-day gaps: a 2-day-old prior snapshot is halved per day", () => {
    // 260 gained over 2 days = 130/day → 'up' vs the 100/day baseline; naively
    // comparing the raw 260 to 100 would ALSO say up, so use a value that only
    // classifies correctly once divided: 180 over 2 days = 90/day → 'flat'.
    expect(
      classifyViewPerformance({ ...baseline, viewsDelta: 180, daysSincePrior: 2 }),
    ).toBe("flat");
    // Without the per-day normalisation, 180 vs 100 would wrongly read "up".
  });

  it("near-zero baseline: a clear pickup is 'up', a still-quiet day is null (never 'down')", () => {
    const flatHistory = { baselineGain: 0, baselineDays: 4, sampleCount: 3, daysSincePrior: 1 };
    expect(classifyViewPerformance({ ...flatHistory, viewsDelta: 500 })).toBe("up");
    expect(classifyViewPerformance({ ...flatHistory, viewsDelta: 0 })).toBeNull();
  });

  it("a shrinking history (deleted posts → negative baseline) never yields 'down'", () => {
    const shrank = { baselineGain: -300, baselineDays: 4, sampleCount: 3, daysSincePrior: 1 };
    expect(classifyViewPerformance({ ...shrank, viewsDelta: 0 })).toBeNull();
    expect(classifyViewPerformance({ ...shrank, viewsDelta: 200 })).toBe("up");
  });
});

describe("buildCreatorDigest", () => {
  it("no prior snapshot → viewsDelta null, viewPerformance null, no content", async () => {
    setViews(1000, 0);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.totalViews).toBe(1000);
    expect(d.viewsDelta).toBeNull();
    expect(d.viewPerformance).toBeNull();
    expect(d.hasContent).toBe(false);
  });

  it("single prior snapshot → delta computed but no trend yet (needs ≥3)", async () => {
    setViews(1000, 0);
    setSnapshots([snap(-1, 700)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.viewsDelta).toBe(300);
    expect(d.viewPerformance).toBeNull();
    // Views are no longer part of the rundown, so they no longer justify a send.
    expect(d.hasContent).toBe(false);
  });

  it("clamps the delta at 0 when the cumulative total dropped (deleted video)", async () => {
    setViews(500, 0);
    setSnapshots([snap(-1, 700)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.viewsDelta).toBe(0);
    expect(d.hasContent).toBe(false);
  });

  it("derives 'up' from the recent-average window and excludes today from the baseline", async () => {
    // Baseline window: 600 → 1000 over 4 days = 100/day. Today: 1400 = +400 over
    // yesterday (400/day) → clearly up. The baseline must NOT fold in today's
    // 400 gain, or the average would inflate and hide the pickup.
    setViews(1400, 0);
    setSnapshots([snap(-1, 1000), snap(-3, 800), snap(-5, 600)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.viewsDelta).toBe(400);
    expect(d.viewPerformance).toBe("up");
  });

  it("derives 'down' when today's gain lags the recent average", async () => {
    // Baseline 100/day; today only +10 → down.
    setViews(1010, 0);
    setSnapshots([snap(-1, 1000), snap(-3, 800), snap(-5, 600)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.viewsDelta).toBe(10);
    expect(d.viewPerformance).toBe("down");
  });

  it("a video posted yesterday is NOT content (the section was removed)", async () => {
    setViews(0, 2);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.videosYesterday).toBe(2);
    expect(d.hasContent).toBe(false);
  });

  it("buckets open to-dos (due today / overdue) and ignores completed ones", async () => {
    leaderTodosMock.mockResolvedValue([todo("due", "Film a reel"), todo("overdue", "Edit bio")]);
    selfTodosMock.mockResolvedValue([todo("done", "Old task", true)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.dueToday).toEqual(["Film a reel"]);
    expect(d.overdueTodos).toBe(1);
    expect(d.openTodos).toBe(2);
    // To-dos are gathered (other surfaces read them) but no longer RENDERED,
    // so on their own they must not trigger a send.
    expect(d.hasContent).toBe(false);
  });

  it("buckets open weekly goals (due today / overdue)", async () => {
    weeklyGoalsMock.mockResolvedValue([
      { ...todo("due", "Post 3 reels"), weekStartDate: NOW.toISOString() },
      { ...todo("overdue", "Engage daily"), weekStartDate: NOW.toISOString() },
    ]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.weeklyGoalsDueToday).toEqual(["Post 3 reels"]);
    expect(d.weeklyGoalsOverdue).toBe(1);
    expect(d.openWeeklyGoals).toBe(2);
    expect(d.hasContent).toBe(true);
  });

  // ORG-WIDE To-Dos + Weekly Goals master toggle (owner, 2026-08-09): switching
  // it off has to stop the SENDING side too, the same way alertsEnabled stops
  // the trend crons — a manager must not keep receiving a digest about a list
  // their org took out of effect.
  it("org toggle OFF: the org's ASSIGNED to-dos are never even fetched", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      todosAndWeeklyGoalsEnabled: false,
    });
    leaderTodosMock.mockResolvedValue([todo("due", "Film a reel")]);
    selfTodosMock.mockResolvedValue([]);

    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });

    expect(leaderTodosMock).not.toHaveBeenCalled();
    expect(d.dueToday).toEqual([]);
    expect(d.openTodos).toBe(0);
  });

  it("org toggle OFF: the creator's OWN self-to-dos still count (not the org's to remove)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      todosAndWeeklyGoalsEnabled: false,
    });
    leaderTodosMock.mockResolvedValue([todo("due", "Assigned, withheld")]);
    selfTodosMock.mockResolvedValue([todo("due", "My own task")]);

    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });

    expect(d.dueToday).toEqual(["My own task"]);
    expect(d.openTodos).toBe(1);
  });

  it("rolls up roadmap items-left, overdue, next step AND the 1-based position", async () => {
    roadmapMock.mockResolvedValue({
      total: 5,
      done: 2,
      overdue: 1,
      steps: [
        { title: "Week 1", completedAt: NOW.toISOString() },
        { title: "Week 2", completedAt: null },
        { title: "Week 3", completedAt: null },
      ],
    });
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.roadmap).toEqual({
      itemsLeft: 3,
      overdue: 1,
      nextTitle: "Week 2",
      currentStep: 3, // done (2) + 1
      totalSteps: 5,
    });
    expect(d.hasContent).toBe(true);
  });

  it("caps currentStep at totalSteps on the final step", async () => {
    roadmapMock.mockResolvedValue({
      total: 4,
      done: 3,
      overdue: 0,
      steps: [{ title: "Last step", completedAt: null }],
    });
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.roadmap?.currentStep).toBe(4);
    expect(d.roadmap?.itemsLeft).toBe(1);
  });

  it("no published roadmap → roadmap section is null", async () => {
    roadmapMock.mockResolvedValue(null);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW });
    expect(d.roadmap).toBeNull();
  });

  it("brand scope: scopes views to the brand, no delta, no trend, never reads snapshots", async () => {
    setViews(1000, 0);
    // Even with prior snapshots present, a scoped build must not read them.
    setSnapshots([snap(-1, 700), snap(-3, 500), snap(-5, 300)]);
    const d = await buildCreatorDigest({ brandId: BID, creatorId: CID, now: NOW, scopeBrandId: BID });
    expect(d.viewsDelta).toBeNull();
    expect(d.viewPerformance).toBeNull();
    expect(d.totalViews).toBe(1000);
    expect(prismaMock.creatorViewSnapshot.findMany).not.toHaveBeenCalled();
    // Both aggregate calls carried scopeBrandId as the 3rd arg.
    expect(viewStatsMock).toHaveBeenCalledWith([CID], undefined, BID);
    expect(viewStatsMock.mock.calls.every((c) => c[2] === BID)).toBe(true);
  });
});

describe("formatDigestEmbed", () => {
  const base: CreatorDigestData = {
    creatorId: CID,
    brandId: BID,
    hasContent: true,
    totalViews: 12340,
    viewsDelta: 300,
    viewPerformance: "up",
    videosYesterday: 1,
    dueToday: ["Film a reel"],
    overdueTodos: 2,
    openTodos: 3,
    weeklyGoalsDueToday: [],
    weeklyGoalsOverdue: 0,
    openWeeklyGoals: 0,
    roadmapDueToday: [],
    roadmapOverdue: [],
    wins: [{ title: "Breakout post detected", message: "A post hit 120K views" }],
    videosTodayByBrand: [],
    income: null,
    roadmap: null,
  };
  const fieldValue = (embed: ReturnType<typeof formatDigestEmbed>, name: string) =>
    embed.fields?.find((f) => f.name.includes(name))?.value;
  const text = (embed: ReturnType<typeof formatDigestEmbed>) => JSON.stringify(embed);

  const full: CreatorDigestData = {
    ...base,
    income: { monthly: 1200, daily: 40 },
    roadmap: { itemsLeft: 3, overdue: 1, nextTitle: "Week 2", currentStep: 3, totalSteps: 5 },
    weeklyGoalsDueToday: ["Post 3 reels"],
    openWeeklyGoals: 1,
    videosTodayByBrand: [
      {
        brandLabel: "Composio",
        accentColor: "#6366f1",
        totalDue: 3,
        campaigns: [{ name: "Composio", color: "#6366f1", dueToday: 3, dailyTarget: 3 }],
      },
    ],
  };

  it("renders EXACTLY the five allowed sections, in order", () => {
    const e = formatDigestEmbed(full, "Acme", NOW);
    expect(e.fields?.map((f) => f.name)).toEqual([
      "🗺️ Roadmap",
      "💰 Projected income this month",
      "💵 Projected income today",
      "📹 Videos to film today",
      "🎯 Weekly goals",
    ]);
    expect(e.title).toContain("Your daily rundown");
    expect(e.footer?.text).toContain("Acme");
  });

  it("never mentions views, posted yesterday, wins/breakout, or to-dos", () => {
    // `full` deliberately carries a win, a to-do, views and a video posted
    // yesterday: none of them may reach the message.
    const body = text(formatDigestEmbed(full, "Acme", NOW));
    for (const banned of [
      "breakout",
      "Breakout",
      "winning",
      "Wins",
      "Views",
      "Posted yesterday",
      "recent average",
      "12.3K",
      "Film a reel",
      "to-do",
    ]) {
      expect(body).not.toContain(banned);
    }
  });

  it("attaches no image and never references the old summary card", () => {
    const e = formatDigestEmbed(full, "Acme", NOW);
    expect(e.image).toBeUndefined();
    expect(text(e)).not.toContain("attachment://");
    expect(text(e)).not.toContain("summary card");
  });

  it("uses no em dash or en dash anywhere in the copy", () => {
    expect(text(formatDigestEmbed(full, "Acme", NOW))).not.toMatch(/[–—]/);
    expect(text(formatDigestEmbed(base, "Acme", NOW))).not.toMatch(/[–—]/);
  });

  // ── 1. Roadmap ─────────────────────────────────────────────────────────────

  it("NO roadmap items → no roadmap section at all (not an empty heading)", () => {
    const e = formatDigestEmbed({ ...full, roadmap: null, roadmapDueToday: [], roadmapOverdue: [] }, "Acme", NOW);
    expect(e.fields?.some((f) => f.name.includes("Roadmap"))).toBe(false);
    expect(text(e)).not.toContain("Roadmap");
  });

  it("a finished roadmap (0 items left) also renders no section", () => {
    const e = formatDigestEmbed(
      { ...full, roadmap: { itemsLeft: 0, overdue: 0, nextTitle: null, currentStep: 5, totalSteps: 5 } },
      "Acme",
      NOW,
    );
    expect(fieldValue(e, "Roadmap")).toBeUndefined();
  });

  it("renders the roadmap position and steps left", () => {
    const v = fieldValue(formatDigestEmbed(full, "Acme", NOW), "Roadmap");
    expect(v).toContain("Step 3 of 5: Week 2");
    expect(v).toContain("3 steps left");
  });

  it("renders due-today and overdue roadmap steps when there are any", () => {
    const v = fieldValue(
      formatDigestEmbed({ ...full, roadmapDueToday: ["Week 3"], roadmapOverdue: ["Week 2"] }, "Acme", NOW),
      "Roadmap",
    );
    expect(v).toContain("• Week 3");
    expect(v).toContain("• Week 2");
  });

  // ── 2 + 3. Projected income ────────────────────────────────────────────────

  it("renders both income lines and labels the number honestly", () => {
    const e = formatDigestEmbed(full, "Acme", NOW);
    expect(fieldValue(e, "Projected income this month")).toContain("$1,200");
    // Owner, 2026-10-21: the line states the month formula.
    expect(fieldValue(e, "Projected income this month")).toContain("Base pay × daily target × 30 days");
    expect(fieldValue(e, "Projected income this month")).toContain("Bonuses and CPM are not counted");
    expect(fieldValue(e, "Projected income today")).toBe("$40");
  });

  it("shows cents when the projection is not a whole dollar amount", () => {
    const e = formatDigestEmbed({ ...full, income: { monthly: 1234.5, daily: 41.25 } }, "Acme", NOW);
    expect(fieldValue(e, "Projected income this month")).toContain("$1,234.50");
    expect(fieldValue(e, "Projected income today")).toBe("$41.25");
  });

  it("OMITS both income lines when income is underivable — never prints $0", () => {
    const e = formatDigestEmbed({ ...full, income: null }, "Acme", NOW);
    expect(fieldValue(e, "Projected income this month")).toBeUndefined();
    expect(fieldValue(e, "Projected income today")).toBeUndefined();
    expect(text(e)).not.toContain("$0");
    expect(text(e)).not.toContain("Projected income");
  });

  it("a real, derivable $0 still renders (rate known, nothing scheduled)", () => {
    const e = formatDigestEmbed({ ...full, income: { monthly: 0, daily: 0 } }, "Acme", NOW);
    expect(fieldValue(e, "Projected income today")).toBe("$0");
  });

  // ── 4. Videos to film today, per deal ──────────────────────────────────────

  it("renders the per-deal film count with the spaces intact", () => {
    const v = fieldValue(formatDigestEmbed(full, "Acme", NOW), "Videos to film today");
    expect(v).toContain("**Composio** (3 total)");
    // Guards the "3of 3" wrap bug: the spaces around `of` are load-bearing.
    expect(v).toContain("• Composio: 3 of 3 left today");
    expect(v).not.toMatch(/\d(of|left)/);
  });

  it("omits the videos section when there is nothing to film", () => {
    expect(fieldValue(formatDigestEmbed({ ...full, videosTodayByBrand: [] }, "Acme", NOW), "Videos to film")).toBeUndefined();
  });

  // ── 5. Weekly goals ────────────────────────────────────────────────────────

  it("renders weekly goals due today and the overdue count", () => {
    const v = fieldValue(
      formatDigestEmbed({ ...full, weeklyGoalsOverdue: 2, openWeeklyGoals: 3 }, "Acme", NOW),
      "Weekly goals",
    );
    expect(v).toContain("• Post 3 reels");
    expect(v).toContain("2 weekly goal overdue");
  });

  it("omits weekly goals when none are open", () => {
    expect(
      fieldValue(formatDigestEmbed({ ...full, openWeeklyGoals: 0, weeklyGoalsDueToday: [] }, "Acme", NOW), "Weekly goals"),
    ).toBeUndefined();
  });

  // ── Nothing at all ─────────────────────────────────────────────────────────

  it("with nothing to show it still reads as a sane message, not an empty embed", () => {
    const e = formatDigestEmbed(base, "Acme", NOW);
    expect(e.fields).toEqual([{ name: "📋 Today", value: "Nothing due today. Enjoy it." }]);
    // The worker never sends this one (hasContent is false); only the leader's
    // manual "send test digest" can reach it.
    expect(e.title).toContain("Your daily rundown");
  });
});

describe("resolveDigestDiscordStatusForCreators (batched per-creator status)", () => {
  beforeEach(() => {
    prismaMock.campaignMessaging.findFirst.mockReset();
    prismaMock.creatorApprovalChannel.findMany.mockReset();
  });

  it("returns an empty map without querying prisma for an empty creatorIds list", async () => {
    const result = await resolveDigestDiscordStatusForCreators(BID, []);
    expect(result.size).toBe(0);
    expect(prismaMock.campaignMessaging.findFirst).not.toHaveBeenCalled();
  });

  it("marks every creator connected=false, channelMapped=false when the org has no usable Discord integration", async () => {
    prismaMock.campaignMessaging.findFirst.mockResolvedValue(null);
    const result = await resolveDigestDiscordStatusForCreators(BID, ["c1", "c2"]);
    expect(result.get("c1")).toEqual({ connected: false, channelMapped: false });
    expect(result.get("c2")).toEqual({ connected: false, channelMapped: false });
    // Short-circuits before ever querying per-creator mappings.
    expect(prismaMock.creatorApprovalChannel.findMany).not.toHaveBeenCalled();
  });

  it("marks connected=false when the integration row exists but is missing a token/guild", async () => {
    prismaMock.campaignMessaging.findFirst.mockResolvedValue({
      id: "msg1",
      botAccessToken: null,
      guildId: "guild1",
    });
    const result = await resolveDigestDiscordStatusForCreators(BID, ["c1"]);
    expect(result.get("c1")).toEqual({ connected: false, channelMapped: false });
  });

  it("marks ONLY creators with a real per-creator channel mapping as channelMapped, in ONE findMany call", async () => {
    prismaMock.campaignMessaging.findFirst.mockResolvedValue({
      id: "msg1",
      botAccessToken: "token",
      guildId: "guild1",
    });
    prismaMock.creatorApprovalChannel.findMany.mockResolvedValue([
      { creatorUserId: "c1", channelId: "chan-1" },
      // c2 has a row but a blank channelId — must NOT count as mapped.
      { creatorUserId: "c2", channelId: "" },
      // c4 isn't in the requested creatorIds at all — must be ignored.
      { creatorUserId: "c4", channelId: "chan-4" },
    ]);

    const result = await resolveDigestDiscordStatusForCreators(BID, [
      "c1",
      "c2",
      "c3",
    ]);

    expect(result.get("c1")).toEqual({ connected: true, channelMapped: true });
    expect(result.get("c2")).toEqual({ connected: true, channelMapped: false });
    expect(result.get("c3")).toEqual({ connected: true, channelMapped: false });
    expect(result.has("c4")).toBe(false);
    expect(prismaMock.creatorApprovalChannel.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.creatorApprovalChannel.findMany).toHaveBeenCalledWith({
      where: {
        campaignMessagingId: "msg1",
        creatorUserId: { in: ["c1", "c2", "c3"] },
      },
      select: { creatorUserId: true, channelId: true },
    });
  });
});

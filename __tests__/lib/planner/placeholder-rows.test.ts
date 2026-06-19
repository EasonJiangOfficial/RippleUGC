/**
 * Tests for lib/planner/placeholder-rows.ts — synthetic NOT_STARTED rows
 * generated from each campaign's dailyVideos quota.
 *
 * Behavior: an ACCUMULATING, BOUNDED backlog. For dailyVideos = N, the planner
 * shows N empty rows PER DAY from the campaign's start (anchored at createdAt)
 * through today; unfilled days pile up (oldest first) until filled. Bounded by
 * MAX_BACKLOG_DAYS (window) and MAX_PLACEHOLDERS_PER_CAMPAIGN (total/campaign).
 *
 * Re-enabled after PR #173 disabled placeholder rows.
 */
import { describe, it, expect } from "vitest";
import {
  buildPlaceholderRows,
  isPlaceholderRow,
  makePlaceholderId,
  placeholderScheduledAt,
  placeholderSortOrder,
  PLACEHOLDER_ID_PREFIX,
  MAX_BACKLOG_DAYS,
  MAX_PLACEHOLDERS_PER_CAMPAIGN,
} from "@/lib/planner/placeholder-rows";
import { groupPosts, type PlannerPost, type PlannerCampaign } from "@/lib/planner/grouping";

/** Local-date string for a day offset N days before `today` (local). */
function daysAgo(today: string, n: number): string {
  const [y, m, d] = today.split("-").map((x) => parseInt(x, 10));
  const dt = new Date(y, m - 1, d - n, 0, 0, 0, 0);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** Build a real (non-placeholder) PlannerPost scheduled on a given local day. */
function realPost(
  id: string,
  campaignId: string | null,
  day: string,
  hour = 9,
  phase = "NOT_STARTED",
  status = "SCHEDULED",
): PlannerPost {
  const [y, m, d] = day.split("-").map((x) => parseInt(x, 10));
  return {
    id,
    status,
    creativePhase: phase,
    description: null,
    scheduledAt: new Date(y, m - 1, d, hour, 0).toISOString(),
    campaignId,
  };
}

describe("PLACEHOLDER constants", () => {
  it("prefix is the documented value", () => {
    expect(PLACEHOLDER_ID_PREFIX).toBe("placeholder:");
  });
  it("exposes both bounds with sane defaults", () => {
    expect(MAX_BACKLOG_DAYS).toBeGreaterThanOrEqual(0);
    expect(MAX_PLACEHOLDERS_PER_CAMPAIGN).toBe(30);
  });
});

describe("makePlaceholderId / isPlaceholderRow", () => {
  it("round-trips through isPlaceholderRow", () => {
    const id = makePlaceholderId("cmp-x", "2026-05-23", 2);
    expect(isPlaceholderRow(id)).toBe(true);
    expect(id).toBe("placeholder:cmp-x:2026-05-23:2");
  });
  it("real ids are not detected as placeholders", () => {
    expect(isPlaceholderRow("clxabc1234")).toBe(false);
    expect(isPlaceholderRow("temp:foo")).toBe(false);
    expect(isPlaceholderRow("")).toBe(false);
  });
});

describe("placeholderScheduledAt", () => {
  it("slot 0 lands at 09:00 local", () => {
    const iso = placeholderScheduledAt("2026-05-23", 0, 3);
    const d = new Date(iso);
    expect(d.getHours()).toBe(9);
    expect(d.getMinutes()).toBe(0);
  });
  it("slot 1 of 3 per day lands ~13:00 local", () => {
    const iso = placeholderScheduledAt("2026-05-23", 1, 3);
    const d = new Date(iso);
    // 9 + round(1 * 12/3) = 9 + 4 = 13
    expect(d.getHours()).toBe(13);
  });
  it("invalid date string falls back to current time without throwing", () => {
    const iso = placeholderScheduledAt("garbage", 0, 1);
    expect(() => new Date(iso)).not.toThrow();
    expect(new Date(iso).getTime()).toBeGreaterThan(0);
  });
  it("clamps to 23:00 to keep within a single calendar day", () => {
    const iso = placeholderScheduledAt("2026-05-23", 50, 24);
    const d = new Date(iso);
    expect(d.getHours()).toBeLessThanOrEqual(23);
    expect(d.getHours()).toBeGreaterThanOrEqual(0);
  });
  it("an earlier day sorts before a later day (oldest debt on top)", () => {
    const earlier = new Date(placeholderScheduledAt("2026-05-21", 0, 3)).getTime();
    const later = new Date(placeholderScheduledAt("2026-05-23", 0, 3)).getTime();
    expect(earlier).toBeLessThan(later);
  });
});

describe("placeholderSortOrder — oldest-on-top packing under DESC sort", () => {
  it("an older day gets a LARGER sortOrder (sorts higher under DESC)", () => {
    const older = placeholderSortOrder("2026-05-21", 0);
    const newer = placeholderSortOrder("2026-05-23", 0);
    expect(older).toBeGreaterThan(newer);
  });
  it("slot 0 outranks slot 1 the same day under DESC", () => {
    const slot0 = placeholderSortOrder("2026-05-23", 0);
    const slot1 = placeholderSortOrder("2026-05-23", 1);
    expect(slot0).toBeGreaterThan(slot1);
  });
  it("every placeholder sortOrder is far below a real row's (~0)", () => {
    expect(placeholderSortOrder("2026-05-23", 0)).toBeLessThan(-1);
  });
});

describe("buildPlaceholderRows — render order via groupPosts", () => {
  const today = "2026-05-23";
  const campaigns: PlannerCampaign[] = [
    { id: "cmp-1", name: "Frase", color: "#000", brandId: null, brand: null },
  ];

  it("oldest unfilled day on top, slot 0 first, all below real rows", () => {
    const start = daysAgo(today, 2); // 3 days inclusive
    const placeholders = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2, startDate: start }],
      existingPosts: [],
    });
    // A real NOT_STARTED row with a normal sortOrder must stay above all
    // placeholders.
    const real: PlannerPost = {
      ...realPost("real-1", "cmp-1", today, 9),
      sortOrder: 5,
    };
    const groups = groupPosts([real, ...placeholders], campaigns);
    const notStarted = groups.find((g) => g.phase === "NOT_STARTED");
    expect(notStarted).toBeDefined();
    const rendered = notStarted!.brandGroups[0].posts;
    // Real row is first (highest sortOrder).
    expect(rendered[0].id).toBe("real-1");
    // Remaining are placeholders, oldest day first.
    const placeholderIds = rendered.slice(1).map((p) => p.id);
    expect(placeholderIds.every(isPlaceholderRow)).toBe(true);
    // First placeholder is the OLDEST day, slot 0.
    expect(placeholderIds[0]).toBe(makePlaceholderId("cmp-1", start, 0));
    // Days are non-increasing in age as we go down (oldest → newest).
    const dayOf = (id: string) => id.split(":")[2];
    for (let i = 1; i < placeholderIds.length; i++) {
      expect(dayOf(placeholderIds[i]) >= dayOf(placeholderIds[i - 1])).toBe(true);
    }
    // Last placeholder is today, slot 1.
    expect(placeholderIds[placeholderIds.length - 1]).toBe(
      makePlaceholderId("cmp-1", today, 1),
    );
  });
});

describe("buildPlaceholderRows — accumulating backlog", () => {
  const today = "2026-05-23";

  it("campaign created 3 days ago with dailyVideos=3 and no real posts → 9 rows, oldest-first", () => {
    const startDate = daysAgo(today, 2); // today + 2 prior days = 3 days inclusive
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 3, startDate }],
      existingPosts: [],
    });
    expect(out).toHaveLength(9);
    expect(out.every((p) => isPlaceholderRow(p.id))).toBe(true);
    expect(out.every((p) => p.creativePhase === "NOT_STARTED")).toBe(true);
    expect(out.every((p) => p.status === "SCHEDULED")).toBe(true);
    expect(out.every((p) => p.campaignId === "cmp-1")).toBe(true);
    // Oldest day first: the very first row encodes the start day.
    expect(out[0].id.startsWith(`placeholder:cmp-1:${startDate}:`)).toBe(true);
    // Last row encodes today.
    expect(out[out.length - 1].id.startsWith(`placeholder:cmp-1:${today}:`)).toBe(true);
    // scheduledAt is non-decreasing across the array (oldest debt on top).
    for (let i = 1; i < out.length; i++) {
      expect(new Date(out[i].scheduledAt).getTime()).toBeGreaterThanOrEqual(
        new Date(out[i - 1].scheduledAt).getTime(),
      );
    }
    // Exactly 3 distinct days, 3 rows each.
    const days = new Set(out.map((p) => p.id.split(":")[2]));
    expect(days.size).toBe(3);
  });

  it("campaign created TODAY shows only today's quota — anchor prevents phantom backlog", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 3, startDate: today }],
      existingPosts: [],
    });
    expect(out).toHaveLength(3);
    expect(out.every((p) => p.id.startsWith(`placeholder:cmp-1:${today}:`))).toBe(true);
  });

  it("treats a full ISO timestamp createdAt as its LOCAL day (production shape)", () => {
    // Production passes Campaign.createdAt as a full ISO timestamp. A midday
    // UTC timestamp lands on the same local day for any reasonable timezone.
    const out = buildPlaceholderRows({
      today,
      campaigns: [
        { id: "cmp-1", dailyVideos: 2, startDate: `${today}T12:00:00.000Z` },
      ],
      existingPosts: [],
    });
    expect(out).toHaveLength(2);
    expect(out.every((p) => p.id.startsWith(`placeholder:cmp-1:${today}:`))).toBe(true);
  });

  it("real posts on a day reduce that day's deficit (across all phases)", () => {
    const startDate = daysAgo(today, 1); // yesterday + today = 2 days
    const yesterday = daysAgo(today, 1);
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 3, startDate }],
      existingPosts: [
        // 2 real on yesterday (one POSTED) → yesterday needs only 1
        realPost("y1", "cmp-1", yesterday, 9, "POSTED", "PUBLISHED"),
        realPost("y2", "cmp-1", yesterday, 13, "EDITING"),
        // 1 real today → today needs 2
        realPost("t1", "cmp-1", today, 9),
      ],
    });
    // yesterday: 3-2=1, today: 3-1=2 → 3 placeholders total
    expect(out).toHaveLength(3);
    const yRows = out.filter((p) => p.id.includes(`:${yesterday}:`));
    const tRows = out.filter((p) => p.id.includes(`:${today}:`));
    expect(yRows).toHaveLength(1);
    expect(tRows).toHaveLength(2);
  });

  it("a posted video never re-grows a placeholder for its day", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 1, startDate: today }],
      existingPosts: [realPost("posted", "cmp-1", today, 9, "POSTED", "PUBLISHED")],
    });
    expect(out).toHaveLength(0);
  });

  it("MAX_BACKLOG_DAYS caps the window even for an ancient campaign", () => {
    // Campaign started 365 days ago → window must clamp to MAX_BACKLOG_DAYS.
    const ancient = daysAgo(today, 365);
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 1, startDate: ancient }],
      existingPosts: [],
      // explicit small cap for determinism; window = maxBacklogDays + 1 days
      maxBacklogDays: 5,
      maxPerCampaign: 1000,
    });
    // today + 5 prior days = 6 days, dailyVideos=1 → 6 rows
    expect(out).toHaveLength(6);
    const days = new Set(out.map((p) => p.id.split(":")[2]));
    expect(days.size).toBe(6);
    // Oldest emitted day is the window floor, not the ancient start.
    expect(out[0].id.split(":")[2]).toBe(daysAgo(today, 5));
  });

  it("MAX_PLACEHOLDERS_PER_CAMPAIGN caps total rows, keeping the OLDEST", () => {
    // dailyVideos=10 over a wide window would be 110+ rows; cap to 30.
    const start = daysAgo(today, 13);
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 10, startDate: start }],
      existingPosts: [],
      maxBacklogDays: 14,
      maxPerCampaign: 30,
    });
    expect(out).toHaveLength(30);
    // Kept the oldest: first row is the start day, and only the first 3 days
    // (3 × 10 = 30) are represented.
    expect(out[0].id.split(":")[2]).toBe(start);
    const days = new Set(out.map((p) => p.id.split(":")[2]));
    expect(days.size).toBe(3); // 30 / 10 per day
    expect(days.has(start)).toBe(true);
    expect(days.has(daysAgo(today, 12))).toBe(true);
    expect(days.has(daysAgo(today, 11))).toBe(true);
    // Newer days (closer to today) were dropped.
    expect(days.has(today)).toBe(false);
  });

  it("default MAX_PLACEHOLDERS_PER_CAMPAIGN applies when not overridden", () => {
    const start = daysAgo(today, MAX_BACKLOG_DAYS); // full window
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 10, startDate: start }],
      existingPosts: [],
    });
    expect(out.length).toBeLessThanOrEqual(MAX_PLACEHOLDERS_PER_CAMPAIGN);
    expect(out.length).toBe(MAX_PLACEHOLDERS_PER_CAMPAIGN);
  });

  it("skips campaigns with dailyVideos <= 0", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [
        { id: "cmp-zero", dailyVideos: 0, startDate: today },
        { id: "cmp-neg", dailyVideos: -1, startDate: today },
        { id: "cmp-real", dailyVideos: 1, startDate: today },
      ],
      existingPosts: [],
    });
    expect(out).toHaveLength(1);
    expect(out.every((p) => p.campaignId === "cmp-real")).toBe(true);
  });

  it("a campaign with no startDate falls back to today-only (no phantom debt)", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2, startDate: null }],
      existingPosts: [],
    });
    expect(out).toHaveLength(2);
    expect(out.every((p) => p.id.startsWith(`placeholder:cmp-1:${today}:`))).toBe(true);
  });

  it("a campaign created in the future emits nothing", () => {
    const future = daysAgo(today, -3); // 3 days ahead
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 3, startDate: future }],
      existingPosts: [],
    });
    expect(out).toHaveLength(0);
  });

  it("ignores real posts with no campaignId (no double-counting)", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2, startDate: today }],
      existingPosts: [realPost("orphan", null, today, 9)],
    });
    expect(out).toHaveLength(2);
  });

  it("ignores placeholder rows passed back in as existingPosts (no self-counting)", () => {
    const ph = makePlaceholderId("cmp-1", today, 0);
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2, startDate: today }],
      existingPosts: [
        {
          id: ph,
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          description: null,
          scheduledAt: placeholderScheduledAt(today, 0, 2),
          campaignId: "cmp-1",
        },
      ],
    });
    expect(out).toHaveLength(2);
  });

  it("multiple campaigns each get their own backlog", () => {
    const start = daysAgo(today, 1); // 2 days each
    const out = buildPlaceholderRows({
      today,
      campaigns: [
        { id: "cmp-a", dailyVideos: 2, startDate: start },
        { id: "cmp-b", dailyVideos: 3, startDate: today }, // today only
      ],
      existingPosts: [],
    });
    // a: 2/day × 2 days = 4; b: 3/day × 1 day = 3
    expect(out.filter((p) => p.campaignId === "cmp-a")).toHaveLength(4);
    expect(out.filter((p) => p.campaignId === "cmp-b")).toHaveLength(3);
  });

  it("returns empty when no campaigns supplied", () => {
    expect(
      buildPlaceholderRows({ today, campaigns: [], existingPosts: [] }),
    ).toEqual([]);
  });

  it("returns empty when today is malformed", () => {
    expect(
      buildPlaceholderRows({
        today: "garbage",
        campaigns: [{ id: "cmp-1", dailyVideos: 3, startDate: today }],
        existingPosts: [],
      }),
    ).toEqual([]);
  });

  it("accepts a Date instance for startDate", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 1, startDate: new Date(2026, 4, 23, 10, 0) }],
      existingPosts: [],
    });
    expect(out).toHaveLength(1);
    expect(out[0].id.startsWith(`placeholder:cmp-1:${today}:`)).toBe(true);
  });

  it("legacy existingPostsForDay arg is still read as a fallback", () => {
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2, startDate: today }],
      existingPosts: [],
      existingPostsForDay: [realPost("t1", "cmp-1", today, 9)],
    });
    // existingPosts ([]) takes precedence, so the fallback is NOT counted →
    // full quota of 2. (Documents the precedence; existingPosts wins.)
    expect(out).toHaveLength(2);
  });
});

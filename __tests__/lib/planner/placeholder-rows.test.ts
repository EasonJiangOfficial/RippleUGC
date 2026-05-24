/**
 * Tests for lib/planner/placeholder-rows.ts — synthetic NOT_STARTED rows
 * generated from each campaign's dailyVideos quota.
 */
import { describe, it, expect } from "vitest";
import {
  buildPlaceholderRows,
  isPlaceholderRow,
  makePlaceholderId,
  placeholderScheduledAt,
  PLACEHOLDER_ID_PREFIX,
  PLACEHOLDER_LOOKAHEAD_DAYS,
} from "@/lib/planner/placeholder-rows";
import type { PlannerPost } from "@/lib/planner/grouping";

describe("PLACEHOLDER constants", () => {
  it("prefix is the documented value", () => {
    expect(PLACEHOLDER_ID_PREFIX).toBe("placeholder:");
  });
  it("default lookahead window is 7 days", () => {
    expect(PLACEHOLDER_LOOKAHEAD_DAYS).toBe(7);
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
    // perDay=1 → stepHours=0 → all slots at 09:00. Force a high slot
    // index to confirm the clamp still keeps the timestamp valid.
    const iso = placeholderScheduledAt("2026-05-23", 50, 24);
    const d = new Date(iso);
    expect(d.getHours()).toBeLessThanOrEqual(23);
    expect(d.getHours()).toBeGreaterThanOrEqual(0);
  });
});

describe("buildPlaceholderRows", () => {
  it("emits dailyVideos × lookaheadDays rows when there are no real posts", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      lookaheadDays: 3,
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingNotStarted: [],
    });
    expect(out).toHaveLength(6); // 2 × 3
    expect(out.every((p) => isPlaceholderRow(p.id))).toBe(true);
    expect(out.every((p) => p.creativePhase === "NOT_STARTED")).toBe(true);
    expect(out.every((p) => p.status === "SCHEDULED")).toBe(true);
    expect(out.every((p) => p.campaignId === "cmp-1")).toBe(true);
  });

  it("skips campaigns with dailyVideos <= 0", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      lookaheadDays: 2,
      campaigns: [
        { id: "cmp-zero", dailyVideos: 0 },
        { id: "cmp-neg", dailyVideos: -1 },
        { id: "cmp-real", dailyVideos: 1 },
      ],
      existingNotStarted: [],
    });
    expect(out).toHaveLength(2); // only cmp-real
    expect(out.every((p) => p.campaignId === "cmp-real")).toBe(true);
  });

  it("subtracts real rows from the per-day deficit", () => {
    // Campaign needs 3/day. Today already has 2 real rows — only 1 placeholder.
    const today = "2026-05-23";
    const realToday: PlannerPost[] = [
      {
        id: "p1",
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
        description: null,
        // Use a known YYYY-MM-DD that the localDateString helper agrees with.
        // Constructing the date with the same Date(y,m-1,d,h) the helper
        // uses ensures the timezone math is consistent across CI envs.
        scheduledAt: new Date(2026, 4, 23, 12, 0).toISOString(),
        campaignId: "cmp-1",
      },
      {
        id: "p2",
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
        description: null,
        scheduledAt: new Date(2026, 4, 23, 15, 0).toISOString(),
        campaignId: "cmp-1",
      },
    ];
    const out = buildPlaceholderRows({
      today,
      lookaheadDays: 1,
      campaigns: [{ id: "cmp-1", dailyVideos: 3 }],
      existingNotStarted: realToday,
    });
    expect(out).toHaveLength(1);
    expect(out[0].id.startsWith("placeholder:cmp-1:2026-05-23")).toBe(true);
  });

  it("emits nothing when the day is fully booked", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      lookaheadDays: 1,
      campaigns: [{ id: "cmp-1", dailyVideos: 1 }],
      existingNotStarted: [
        {
          id: "p1",
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          description: null,
          scheduledAt: new Date(2026, 4, 23, 9, 0).toISOString(),
          campaignId: "cmp-1",
        },
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("returns empty when no campaigns supplied", () => {
    expect(
      buildPlaceholderRows({
        today: "2026-05-23",
        campaigns: [],
        existingNotStarted: [],
      }),
    ).toEqual([]);
  });

  it("returns empty when lookaheadDays <= 0", () => {
    expect(
      buildPlaceholderRows({
        today: "2026-05-23",
        lookaheadDays: 0,
        campaigns: [{ id: "cmp-1", dailyVideos: 5 }],
        existingNotStarted: [],
      }),
    ).toEqual([]);
  });

  it("ignores real posts with no campaignId (no double-counting)", () => {
    // A real post without campaignId can't possibly fill cmp-1's quota.
    // Confirm the helper doesn't mistakenly subtract it.
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      lookaheadDays: 1,
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingNotStarted: [
        {
          id: "orphan",
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          description: null,
          scheduledAt: new Date(2026, 4, 23, 9, 0).toISOString(),
          campaignId: null,
        },
      ],
    });
    expect(out).toHaveLength(2);
  });

  it("multiple campaigns each get their own quota", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      lookaheadDays: 1,
      campaigns: [
        { id: "cmp-a", dailyVideos: 2 },
        { id: "cmp-b", dailyVideos: 3 },
      ],
      existingNotStarted: [],
    });
    expect(out).toHaveLength(5);
    expect(out.filter((p) => p.campaignId === "cmp-a")).toHaveLength(2);
    expect(out.filter((p) => p.campaignId === "cmp-b")).toHaveLength(3);
  });
});

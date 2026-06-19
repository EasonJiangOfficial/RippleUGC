/**
 * Tests for lib/planner/placeholder-rows.ts — synthetic NOT_STARTED rows
 * generated from each campaign's dailyVideos quota.
 *
 * FIX 1: helper now only generates placeholders for TODAY (user's local
 * timezone). Future-day windows were dropped because they cluttered the
 * NOT_STARTED section with rows the user couldn't act on yet.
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
  it("lookahead window collapsed to TODAY only (FIX 1)", () => {
    expect(PLACEHOLDER_LOOKAHEAD_DAYS).toBe(1);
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
});

describe("buildPlaceholderRows — TODAY-ONLY (FIX 1)", () => {
  it("emits exactly dailyVideos rows for today, never multiplies across days", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      // lookaheadDays is now ignored — even a huge value can't expand
      // beyond today.
      lookaheadDays: 30,
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingPostsForDay: [],
    });
    expect(out).toHaveLength(2);
    expect(out.every((p) => isPlaceholderRow(p.id))).toBe(true);
    expect(out.every((p) => p.creativePhase === "NOT_STARTED")).toBe(true);
    expect(out.every((p) => p.status === "SCHEDULED")).toBe(true);
    expect(out.every((p) => p.campaignId === "cmp-1")).toBe(true);
    // Every placeholder must encode today's date — never a future date.
    expect(out.every((p) => p.id.startsWith("placeholder:cmp-1:2026-05-23:"))).toBe(true);
  });

  it("skips campaigns with dailyVideos <= 0", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      campaigns: [
        { id: "cmp-zero", dailyVideos: 0 },
        { id: "cmp-neg", dailyVideos: -1 },
        { id: "cmp-real", dailyVideos: 1 },
      ],
      existingPostsForDay: [],
    });
    expect(out).toHaveLength(1); // only cmp-real
    expect(out.every((p) => p.campaignId === "cmp-real")).toBe(true);
  });

  it("subtracts real TODAY rows from the deficit", () => {
    // Campaign needs 3/day. Today already has 2 real rows — only 1 placeholder.
    const today = "2026-05-23";
    const realToday: PlannerPost[] = [
      {
        id: "p1",
        status: "SCHEDULED",
        creativePhase: "NOT_STARTED",
        description: null,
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
      campaigns: [{ id: "cmp-1", dailyVideos: 3 }],
      existingPostsForDay: realToday,
    });
    expect(out).toHaveLength(1);
    expect(out[0].id.startsWith("placeholder:cmp-1:2026-05-23")).toBe(true);
  });

  it("ignores real rows scheduled for OTHER days when computing today's deficit", () => {
    // FIX 1 edge case: a row scheduled for tomorrow used to crowd out a
    // placeholder on tomorrow's date. With TODAY-ONLY, tomorrow's row is
    // irrelevant — today still needs the full quota.
    const today = "2026-05-23";
    const tomorrow = new Date(2026, 4, 24, 10, 0);
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingPostsForDay: [
        {
          id: "tomorrow-row",
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          description: null,
          scheduledAt: tomorrow.toISOString(),
          campaignId: "cmp-1",
        },
      ],
    });
    expect(out).toHaveLength(2);
  });

  it("emits nothing when today is fully booked", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      campaigns: [{ id: "cmp-1", dailyVideos: 1 }],
      existingPostsForDay: [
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

  it("counts POSTED (and other non-NOT_STARTED) posts toward today's quota — so a placeholder never reappears after you publish", () => {
    // Regression: previously only NOT_STARTED rows counted, so publishing a
    // video (which moves it to POSTED) made the deficit grow and the
    // "Click to fill slot" placeholder come back. A posted video still
    // occupies its slot for the day.
    const today = "2026-05-23";
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingPostsForDay: [
        {
          id: "posted-1",
          status: "PUBLISHED",
          creativePhase: "POSTED",
          description: "went live this morning",
          scheduledAt: new Date(2026, 4, 23, 9, 0).toISOString(),
          campaignId: "cmp-1",
        },
        {
          id: "editing-1",
          status: "SCHEDULED",
          creativePhase: "EDITING",
          description: "in the cut",
          scheduledAt: new Date(2026, 4, 23, 13, 0).toISOString(),
          campaignId: "cmp-1",
        },
      ],
    });
    // 2 daily videos, 2 already exist today (one POSTED, one EDITING) →
    // zero placeholders.
    expect(out).toHaveLength(0);
  });

  it("returns empty when no campaigns supplied", () => {
    expect(
      buildPlaceholderRows({
        today: "2026-05-23",
        campaigns: [],
        existingPostsForDay: [],
      }),
    ).toEqual([]);
  });

  it("ignores real posts with no campaignId (no double-counting)", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingPostsForDay: [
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

  it("multiple campaigns each get their own quota for today", () => {
    const out = buildPlaceholderRows({
      today: "2026-05-23",
      campaigns: [
        { id: "cmp-a", dailyVideos: 2 },
        { id: "cmp-b", dailyVideos: 3 },
      ],
      existingPostsForDay: [],
    });
    expect(out).toHaveLength(5);
    expect(out.filter((p) => p.campaignId === "cmp-a")).toHaveLength(2);
    expect(out.filter((p) => p.campaignId === "cmp-b")).toHaveLength(3);
  });

  it("rolls over at midnight — yesterday's real rows don't crowd today", () => {
    // After midnight the `today` arg flips. Yesterday's real rows are
    // scheduled-at yesterday, so they no longer count against today's
    // deficit. The helper must mint a fresh 2-per-day quota.
    const today = "2026-05-24"; // a tick past midnight
    const out = buildPlaceholderRows({
      today,
      campaigns: [{ id: "cmp-1", dailyVideos: 2 }],
      existingPostsForDay: [
        {
          id: "yesterday-row",
          status: "SCHEDULED",
          creativePhase: "NOT_STARTED",
          description: null,
          scheduledAt: new Date(2026, 4, 23, 22, 0).toISOString(),
          campaignId: "cmp-1",
        },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out.every((p) => p.id.startsWith("placeholder:cmp-1:2026-05-24:"))).toBe(true);
  });
});

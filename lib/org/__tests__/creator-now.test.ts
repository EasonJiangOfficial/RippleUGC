/**
 * lib/org/creator-now.ts — the "now" facts on the creator-detail hero routes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  roadmap: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { progressLogEntry: { findMany: mocks.findMany } },
}));
vi.mock("@/lib/community/roadmap", () => ({
  getMemberRoadmapProgressForLeader: (...a: unknown[]) => mocks.roadmap(...a),
}));

import {
  countVideosInWindow,
  dayNFromJoinedAt,
  loadCreatorNowFacts,
} from "@/lib/org/creator-now";

const NOW = new Date("2026-10-23T12:00:00.000Z");
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
  mocks.roadmap.mockResolvedValue(null);
});

describe("countVideosInWindow", () => {
  it("counts a cross-posted UnifiedVideo once and ignores posts older than 7 days", () => {
    const n = countVideosInWindow(
      [
        { id: "a", postedAt: ago(1), unifiedVideoLink: { unifiedVideoId: "u1" } },
        { id: "b", postedAt: ago(2), unifiedVideoLink: { unifiedVideoId: "u1" } },
        { id: "c", postedAt: ago(3), unifiedVideoLink: null },
        { id: "d", postedAt: ago(8), unifiedVideoLink: null },
        { id: "e", postedAt: null, unifiedVideoLink: null },
      ],
      NOW,
    );
    expect(n).toBe(2);
  });
});

describe("dayNFromJoinedAt", () => {
  it("is 1 on the join day, null for a missing or epoch join date", () => {
    expect(dayNFromJoinedAt(NOW, NOW)).toBe(1);
    expect(dayNFromJoinedAt(ago(9.5), NOW)).toBe(10);
    expect(dayNFromJoinedAt(null, NOW)).toBeNull();
    expect(dayNFromJoinedAt(new Date(0), NOW)).toBeNull();
    // A future join clamps to Day 1, never negative.
    expect(dayNFromJoinedAt(new Date(NOW.getTime() + DAY), NOW)).toBe(1);
  });
});

describe("loadCreatorNowFacts", () => {
  it("filters the check-in query to authorRole MEMBER (a LEADER note never counts)", async () => {
    await loadCreatorNowFacts({
      orgId: "org-1",
      creatorId: "c-1",
      membership: null,
      posts: [],
      now: NOW,
    });
    const arg = mocks.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      brandId: "org-1",
      creatorId: { in: ["c-1"] },
      authorRole: "MEMBER",
    });
    // Still the shared latest-per-creator recipe.
    expect(arg.distinct).toEqual(["creatorId"]);
  });

  it("reports lastCheckIn from the MEMBER entry; null when there is none", async () => {
    mocks.findMany.mockResolvedValue([
      { creatorId: "c-1", authorRole: "MEMBER", entryDate: new Date("2026-10-20T00:00:00.000Z"), body: "x" },
    ]);
    const withEntry = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c-1", membership: null, posts: [], now: NOW,
    });
    expect(withEntry.lastCheckIn).toBe("2026-10-20T00:00:00.000Z");

    mocks.findMany.mockResolvedValue([]);
    const none = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c-1", membership: null, posts: [], now: NOW,
    });
    expect(none.lastCheckIn).toBeNull();
  });

  it("roadmap is null when unpublished, a trimmed {done,total,overdue} when published", async () => {
    const off = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c", membership: null, posts: [], now: NOW,
    });
    expect(off.roadmap).toBeNull();

    mocks.roadmap.mockResolvedValue({ done: 2, total: 5, overdue: 1, steps: [{}], title: "t", pct: 40, memberName: "n" });
    const on = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c", membership: null, posts: [], now: NOW,
    });
    expect(on.roadmap).toEqual({ done: 2, total: 5, overdue: 1 });
    expect(mocks.roadmap).toHaveBeenCalledWith("o", "c", NOW);
  });

  it("projects status + tracker from the membership; empty tracker when no membership", async () => {
    const f = await loadCreatorNowFacts({
      orgId: "o",
      creatorId: "c",
      membership: {
        joinedAt: ago(0),
        status: { id: "s", label: "Active", color: "#fff" },
        trackerLight: "RED",
        trackerStartDate: new Date("2026-10-01T00:00:00.000Z"),
        trackerMilestone: "m",
        trackerNotes: "n",
        trackerPhase: { id: "p", label: "Ramp", sortOrder: 0 },
      },
      posts: [],
      now: NOW,
    });
    expect(f.status).toEqual({ id: "s", label: "Active", color: "#fff" });
    expect(f.tracker).toEqual({
      light: "RED",
      startDate: "2026-10-01T00:00:00.000Z",
      milestone: "m",
      notes: "n",
      phase: { id: "p", label: "Ramp", sortOrder: 0 },
    });
    expect(f.dayN).toBe(1);

    const empty = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c", membership: null, posts: [], now: NOW,
    });
    expect(empty.status).toBeNull();
    expect(empty.dayN).toBeNull();
    expect(empty.tracker).toEqual({
      light: null, startDate: null, milestone: null, notes: null, phase: null,
    });
  });
});

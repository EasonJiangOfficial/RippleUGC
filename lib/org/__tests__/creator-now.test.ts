/**
 * lib/org/creator-now.ts — the "now" facts on the creator-detail hero routes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  alerts: vi.fn(),
  roadmap: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    progressLogEntry: { findMany: mocks.findMany },
    creatorTrendAlert: { findMany: mocks.alerts },
  },
}));
vi.mock("@/lib/community/roadmap", () => ({
  getMemberRoadmapProgressForLeader: (...a: unknown[]) => mocks.roadmap(...a),
}));

import {
  countVideosInWindow,
  dayNFromJoinedAt,
  loadCreatorNowFacts,
} from "@/lib/org/creator-now";
import { daysSinceJoined } from "@/components/org/CreatorTracker";

const NOW = new Date("2026-10-23T12:00:00.000Z");
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
  mocks.alerts.mockResolvedValue([]);
  mocks.roadmap.mockResolvedValue(null);
});

describe("countVideosInWindow", () => {
  const v = { platform: "TIKTOK", permalinkUrl: null, mediaType: "VIDEO" };
  it("counts a cross-posted UnifiedVideo once and ignores posts older than 7 days", () => {
    const n = countVideosInWindow(
      [
        { ...v, id: "a", postedAt: ago(1), unifiedVideoLink: { unifiedVideoId: "u1" } },
        { ...v, id: "b", postedAt: ago(2), unifiedVideoLink: { unifiedVideoId: "u1" } },
        { ...v, id: "c", postedAt: ago(3), unifiedVideoLink: null },
        { ...v, id: "d", postedAt: ago(8), unifiedVideoLink: null },
        { ...v, id: "e", postedAt: null, unifiedVideoLink: null },
      ],
      NOW,
    );
    expect(n).toBe(2);
  });

  // The calendar's rule (listDoneVideos): videos only, cross-rail copies once.
  it("skips photos/carousels/unknown media and folds a cross-rail copy of the same clip", () => {
    const link = "https://www.instagram.com/reel/ABC/";
    const n = countVideosInWindow(
      [
        { ...v, id: "v1", postedAt: ago(1), unifiedVideoLink: null },
        { ...v, id: "v2", postedAt: ago(1), mediaType: "REELS", unifiedVideoLink: null },
        { ...v, id: "ph", postedAt: ago(1), mediaType: "IMAGE", unifiedVideoLink: null },
        { ...v, id: "ca", postedAt: ago(1), mediaType: "CAROUSEL_ALBUM", unifiedVideoLink: null },
        { ...v, id: "nu", postedAt: ago(1), mediaType: null, unifiedVideoLink: null },
        // One reel on two rails (two accounts), only one copy linked to a UnifiedVideo.
        { ...v, id: "r1", platform: "INSTAGRAM", permalinkUrl: link, mediaType: "REEL", postedAt: ago(2), unifiedVideoLink: { unifiedVideoId: "u9" } },
        { ...v, id: "r2", platform: "INSTAGRAM", permalinkUrl: "https://instagram.com/p/ABC", mediaType: "REEL", postedAt: ago(2), unifiedVideoLink: null },
      ],
      NOW,
    );
    expect(n).toBe(3);
  });
});

// 2026-10-23 ruling: "Day N" uses the roster's days convention (join day = 0),
// so the identity block and the roster's "days" column print the same figure.
describe("dayNFromJoinedAt", () => {
  it("is whole days since the join (0 on the join day), null for a missing or epoch join date", () => {
    expect(dayNFromJoinedAt(NOW, NOW)).toBe(0);
    expect(dayNFromJoinedAt(ago(9.5), NOW)).toBe(9);
    expect(dayNFromJoinedAt(null, NOW)).toBeNull();
    expect(dayNFromJoinedAt(new Date(0), NOW)).toBeNull();
    // A future join clamps to 0, never negative.
    expect(dayNFromJoinedAt(new Date(NOW.getTime() + DAY), NOW)).toBe(0);
  });

  it("matches the roster's daysSinceJoined for every case", () => {
    for (const d of [new Date(0), NOW, ago(0.4), ago(1), ago(9.5), ago(400), new Date(NOW.getTime() + DAY)]) {
      expect(dayNFromJoinedAt(d, NOW)).toBe(daysSinceJoined(d.toISOString(), NOW.getTime()));
    }
    expect(dayNFromJoinedAt(null, NOW)).toBe(daysSinceJoined(null, NOW.getTime()));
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
    expect(f.dayN).toBe(0);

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

describe("openAlerts", () => {
  it("reads up to 2 open (undismissed, 14-day window) alerts for THIS creator in THIS org, gated on the Alerts toggle", async () => {
    mocks.alerts.mockResolvedValue([
      { id: "a1", title: "Views dropped 40%" },
      { id: "a2", title: "No posts in 5 days" },
    ]);
    const f = await loadCreatorNowFacts({
      orgId: "org-1", creatorId: "c-1", membership: null, posts: [], now: NOW,
    });
    expect(f.openAlerts).toEqual([
      { id: "a1", title: "Views dropped 40%" },
      { id: "a2", title: "No posts in 5 days" },
    ]);
    const arg = mocks.alerts.mock.calls[0][0];
    expect(arg.where).toEqual({
      brandId: "org-1",
      creatorId: "c-1",
      dismissedAt: null,
      lastTriggeredAt: { gte: ago(14) },
      // Alerts off (Settings -> Features) -> the DB returns nothing.
      brand: { alertsEnabled: true },
    });
    expect(arg.take).toBe(2);
    expect(arg.orderBy).toEqual([{ lastTriggeredAt: "desc" }, { id: "asc" }]);
    expect(arg.select).toEqual({ id: true, title: true });
  });

  it("is an empty list when nothing is open (or Alerts is off)", async () => {
    const f = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c", membership: null, posts: [], now: NOW,
    });
    expect(f.openAlerts).toEqual([]);
  });
});

/**
 * lib/org/creator-now.ts — the "now" facts on the creator-detail hero routes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  alerts: vi.fn(),
  roadmap: vi.fn(),
  posted: vi.fn(),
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
vi.mock("@/lib/org/daily-target-calendar", () => ({
  loadPostedInLastDays: (...a: unknown[]) => mocks.posted(...a),
}));

import { dayNFromJoinedAt, loadCreatorNowFacts } from "@/lib/org/creator-now";
import { daysSinceJoined } from "@/components/org/CreatorTracker";

const NOW = new Date("2026-10-23T12:00:00.000Z");
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
  mocks.alerts.mockResolvedValue([]);
  mocks.roadmap.mockResolvedValue(null);
  mocks.posted.mockResolvedValue(0);
});

// Moved to the 2026-10-25 ruling (review leftover b): "n videos in 7d" is the
// daily target calendar's own counter, never a second count over the hero
// route's post list. The de-dupe cases this block used to pin (a cross-posted
// UnifiedVideo once, photos skipped, a cross-rail copy once) now live with
// that counter in lib/org/__tests__/daily-target-calendar.test.ts.
describe("videosLast7d", () => {
  it("is loadPostedInLastDays for THIS org (session kind) and creator, as of now", async () => {
    mocks.posted.mockResolvedValue(5);
    const f = await loadCreatorNowFacts({
      orgId: "org-b", orgKind: "BRAND", creatorId: "c-1", membership: null, now: NOW,
    });
    expect(f.videosLast7d).toBe(5);
    expect(mocks.posted).toHaveBeenCalledWith({ orgId: "org-b", orgKind: "BRAND" }, "c-1", NOW);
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
      orgKind: "COMMUNITY",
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
      orgId: "o", creatorId: "c-1", membership: null, orgKind: "COMMUNITY", now: NOW,
    });
    expect(withEntry.lastCheckIn).toBe("2026-10-20T00:00:00.000Z");

    mocks.findMany.mockResolvedValue([]);
    const none = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c-1", membership: null, orgKind: "COMMUNITY", now: NOW,
    });
    expect(none.lastCheckIn).toBeNull();
  });

  it("roadmap is null when unpublished, a trimmed {done,total,overdue} when published", async () => {
    const off = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c", membership: null, orgKind: "COMMUNITY", now: NOW,
    });
    expect(off.roadmap).toBeNull();

    mocks.roadmap.mockResolvedValue({ done: 2, total: 5, overdue: 1, steps: [{}], title: "t", pct: 40, memberName: "n" });
    const on = await loadCreatorNowFacts({
      orgId: "o", creatorId: "c", membership: null, orgKind: "COMMUNITY", now: NOW,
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
      orgKind: "COMMUNITY",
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
      orgId: "o", creatorId: "c", membership: null, orgKind: "COMMUNITY", now: NOW,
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
      orgId: "org-1", creatorId: "c-1", membership: null, orgKind: "COMMUNITY", now: NOW,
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
      orgId: "o", creatorId: "c", membership: null, orgKind: "COMMUNITY", now: NOW,
    });
    expect(f.openAlerts).toEqual([]);
  });
});

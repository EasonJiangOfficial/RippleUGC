import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetEditorDashboard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/dashboard", () => ({
  getEditorDashboard: (...args: unknown[]) => mockGetEditorDashboard(...args),
}));

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({ requireEditor: () => mockRequireEditor() }));

const mockGetEditorEarningsSeriesSince = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/earnings", () => ({
  getEditorEarningsSeriesSince: (...args: unknown[]) =>
    mockGetEditorEarningsSeriesSince(...args),
}));

// The release-rate card's source. Mocked at the module boundary like every other
// data dependency here: unmocked it reaches the REAL Prisma client, which in a
// unit run has no DATABASE_URL and fails the whole route with an initialization
// error rather than anything about the route's own logic.
const mockGetEditorReleaseStats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/editor-releases", () => ({
  getEditorReleaseStats: (...args: unknown[]) => mockGetEditorReleaseStats(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetEditorReleaseStats.mockResolvedValue({
    releases: 2,
    completions: 8,
    decided: 10,
    rate: 0.2,
    windowDays: 30,
  });
  mockRequireEditor.mockResolvedValue({
    userId: "ed1",
    creatorUserIds: ["cA"],
    hasOrgRelationship: true,
    error: null,
  });
  // ONE aggregation feeds the tile AND the chart, and its `totalCents` is by
  // construction the sum of its `points` — the fixture keeps that true so a
  // route that started reading them from two places would fail here.
  mockGetEditorEarningsSeriesSince.mockResolvedValue({
    totalCents: 3150,
    points: [
      { date: "2026-07-05", cents: 1000 },
      { date: "2026-07-06", cents: 2150 },
    ],
  });
  mockGetEditorDashboard.mockResolvedValue({
    period: "30d",
    overview: {
      videosEdited: 3,
      avgEditMs: 600_000,
      avgRevisionsPerVideo: 1.5,
      inEditingNow: 2,
      assignedStudents: 1,
    },
    trend: [
      { date: "2026-06-29", count: 10 },
      { date: "2026-06-30", count: 1 },
      { date: "2026-07-01", count: 1 },
      { date: "2026-07-02", count: 1 },
      { date: "2026-07-03", count: 1 },
      { date: "2026-07-04", count: 1 },
      { date: "2026-07-05", count: 1 },
      { date: "2026-07-06", count: 1 },
    ],
    byStudent: [
      {
        userId: "cA",
        name: "Alice",
        email: "alice@test.com",
        videosEdited: 3,
        avgEditMs: 600_000,
        inEditing: 2,
      },
    ],
    queueSnapshot: {
      NOT_STARTED: 1,
      IN_PROGRESS: 1,
    },
    editTimeDistribution: {
      buckets: [
        { label: "< 1h", count: 2 },
        { label: "1–2h", count: 1 },
        { label: "2–3h", count: 0 },
        { label: "3h+", count: 0 },
      ],
      sampleCount: 3,
    },
    revisionDistribution: {
      buckets: [
        { label: "No revisions", count: 1 },
        { label: "1 revision", count: 1 },
        { label: "2+ revisions", count: 1 },
      ],
      sampleCount: 3,
    },
    recentActivity: [
      {
        postId: "post-1",
        title: "Launch clip",
        studentName: "Alice",
        editDoneAt: new Date("2026-07-06T12:00:00.000Z"),
        campaignName: "Summer",
        thumbnailVideoId: "vid-1",
        thumbnailUrl: "https://cdn.example.com/thumbs/vid-1.jpg",
        editNetMs: 42 * 60_000,
        editBreakCount: 2,
        post: { id: "post-1", editorState: "DONE", video: { id: "vid-1" } },
      },
    ],
  });
});

describe("GET /api/editor/dashboard", () => {
  it("returns 403 when not an editor", async () => {
    mockRequireEditor.mockResolvedValue({
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await GET(new Request("http://localhost/api/editor/dashboard"));
    expect(res.status).toBe(403);
    expect(mockGetEditorDashboard).not.toHaveBeenCalled();
  });

  it("returns dashboard payload for the requested period", async () => {
    const res = await GET(
      new Request("http://localhost/api/editor/dashboard?period=7d"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.period).toBe("30d");
    expect(body.overview.videosEdited).toBe(3);
    expect(body.overview.avgRevisionsPerVideo).toBe(1.5);
    expect(body.overview.queueTotal).toBe(2);
    expect(body.overview.completedThisWeek).toBe(7);
    expect(body.byStudent[0]).toMatchObject({
      id: "cA",
      count: 3,
      href: "/editor/cA",
    });
    expect(body.queue).toEqual([
      { label: "Not started editing", count: 1, colorClass: "bg-slate-400" },
      { label: "Editing", count: 1, colorClass: "bg-indigo-500" },
    ]);
    // Req H: the activity row is enriched (subtitle, duration label, thumbnail,
    // click-to-open post) — not just message/timestamp.
    expect(body.activity[0]).toMatchObject({
      id: "post-1",
      message: "Alice finished Launch clip",
      timestamp: "2026-07-06T12:00:00.000Z",
      subtitle: "Summer · Alice",
      durationLabel: "took 42m · 2 breaks",
      thumbnailVideoId: "vid-1",
      thumbnailUrl: "https://cdn.example.com/thumbs/vid-1.jpg",
    });
    expect(body.activity[0].post.id).toBe("post-1");
    expect(body.hasOrgRelationship).toBe(true);
    expect(body.earnedCentsForPeriod).toBe(3150);
    // The tile's number IS the chart's total. Asserted as a relationship, not
    // as two independently-correct literals — two literals that agree today
    // are exactly how a chart and its tile drift apart later.
    expect(
      body.earningsSeries.reduce(
        (n: number, p: { cents: number }) => n + p.cents,
        0,
      ),
    ).toBe(body.earnedCentsForPeriod);
    // The release card's payload. `ratePct` is rounded ONCE, on the server, so
    // every surface prints the same integer instead of each rounding a float its
    // own way — and `windowDays` is the FIXED 30, not the 7d/90d selector, which
    // is what lets the card state its own window honestly.
    expect(body.releaseStats).toEqual({
      releases: 2,
      completions: 8,
      decided: 10,
      ratePct: 20,
      windowDays: 30,
    });
    // Distributions are passed through from the server-side bucketing, not
    // re-derived here (and never shipped as rows for the client to reduce).
    expect(body.editTimeDistribution.sampleCount).toBe(3);
    expect(body.editTimeDistribution.buckets.map((b: { count: number }) => b.count)).toEqual([
      2, 1, 0, 0,
    ]);
    expect(body.revisionDistribution.sampleCount).toBe(3);
    expect(mockGetEditorDashboard).toHaveBeenCalledWith(
      "ed1",
      ["cA"],
      expect.objectContaining({ period: "7d", since: expect.any(Date) }),
    );
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetVaDashboard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/dashboard", () => ({
  getVaDashboard: (...args: unknown[]) => mockGetVaDashboard(...args),
}));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireVa.mockResolvedValue({
    vaUserId: "va1",
    creatorIds: ["cA"],
    error: null,
  });
  mockGetVaDashboard.mockResolvedValue({
    period: "30d",
    overview: {
      warmupCompleted: 5,
      warmupTodayTotal: 4,
      warmupTodayDone: 2,
      assignedCreators: 1,
    },
    trend: [],
    byCreator: [
      {
        userId: "cA",
        name: "Alice",
        email: "alice@test.com",
        warmupsDone: 5,
        todayPending: 1,
      },
    ],
    todayQueue: { pending: 1, claimed: 1, total: 4 },
    upcomingPosts: 7,
    recentActivity: [
      {
        id: "task-1",
        status: "DONE",
        completedAt: new Date("2026-07-06T13:00:00.000Z"),
        creatorName: "Alice",
        platform: "INSTAGRAM",
        username: "alice",
      },
    ],
  });
});

describe("GET /api/va/dashboard", () => {
  it("returns 403 when not a VA", async () => {
    mockRequireVa.mockResolvedValue({
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET(new Request("http://localhost/api/va/dashboard"));
    expect(res.status).toBe(403);
    expect(mockGetVaDashboard).not.toHaveBeenCalled();
  });

  it("returns dashboard payload for the requested period", async () => {
    const res = await GET(
      new Request("http://localhost/api/va/dashboard?period=90d"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.overview.warmupCompleted).toBe(5);
    expect(body.overview.upcomingPosts).toBe(7);
    expect(body.overview.completionRate).toBe(0.5);
    expect(body.byCreator[0]).toMatchObject({
      id: "cA",
      count: 5,
      href: "/va/cA",
    });
    expect(body.todayQueue).toEqual([
      { label: "Pending", count: 1, colorClass: "bg-amber-500" },
      { label: "Claimed", count: 1, colorClass: "bg-indigo-500" },
      { label: "Done", count: 2, colorClass: "bg-emerald-500" },
    ]);
    expect(body.activity[0]).toEqual({
      id: "task-1",
      message: "Alice completed INSTAGRAM warmup for @alice",
      timestamp: "2026-07-06T13:00:00.000Z",
    });
    expect(mockGetVaDashboard).toHaveBeenCalledWith(
      "va1",
      ["cA"],
      expect.objectContaining({ period: "90d", since: expect.any(Date) }),
    );
  });
});

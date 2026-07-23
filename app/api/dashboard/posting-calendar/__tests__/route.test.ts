/**
 * Integration tests for GET /api/dashboard/posting-calendar — one MONTH of
 * the SIGNED-IN CREATOR's posting activity for the shared month-grid calendar
 * (the creator port of the brand/community posting-calendar routes).
 *
 * Pinned:
 *  - 401 propagates when there is no session (resolveActingUserId error); no
 *    DB read.
 *  - `month` is zod-validated BEFORE any data read — garbage → 400.
 *  - CREATOR scope (self): both PlatformPost reads (month bucket + first
 *    activity anchor) pin the acting user's own live accounts — never a
 *    campaign/brand pin.
 *  - View-as tenant scope: when impersonating, the account filter is ANDed
 *    with `connectedAccountScopeWhere(scopeOrgId, userId)` (F3-r4 parity
 *    with the sibling /api/dashboard routes).
 *  - Zero-seeded month: every day of the month present, count 0, stats zeroed
 *    when the creator has no posts; real posts bucket per UTC day.
 *
 * Only prisma + the acting-user resolver + the scope helper are mocked; the
 * REAL buildMonthCalendar/monthRangeUtc run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));

const mockConnectedAccountScopeWhere = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/session-scope", () => ({
  connectedAccountScopeWhere: (scopeOrgId: string, userId: string) =>
    mockConnectedAccountScopeWhere(scopeOrgId, userId),
}));

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/dashboard/posting-calendar/route";

function req(qs = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/dashboard/posting-calendar${qs}`,
  );
}

const selfActing = {
  actingUserId: "user-1",
  sessionUserId: "user-1",
  scopeOrgId: null,
  impersonating: false,
  leaderId: null,
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveActingUserId.mockResolvedValue(selfActing);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
});

describe("GET /api/dashboard/posting-calendar · auth + validation", () => {
  it("propagates the resolver's error and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      sessionUserId: null,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: unauthorized,
    });
    const res = await GET(req("?month=2026-06"));
    expect(res).toBe(unauthorized);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", ""],
    ["garbage", "?month=notamonth"],
    ["bad month index", "?month=2026-13"],
  ])("rejects a %s month with 400 before any data read", async (_l, qs) => {
    const res = await GET(req(qs));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });
});

describe("GET /api/dashboard/posting-calendar · creator scope", () => {
  it("both reads pin the acting user's own live accounts (no campaign/brand pin)", async () => {
    await GET(req("?month=2026-06"));

    const monthWhere =
      mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(monthWhere.connectedAccount).toEqual({
      userId: "user-1",
      disconnectedAt: null,
    });
    expect(monthWhere.postedAt.gte).toBeInstanceOf(Date);
    expect(monthWhere.postedAt.lte).toBeInstanceOf(Date);

    const firstWhere =
      mockPrisma.platformPost.findFirst.mock.calls[0][0].where;
    expect(firstWhere.connectedAccount).toEqual({
      userId: "user-1",
      disconnectedAt: null,
    });
    expect(mockConnectedAccountScopeWhere).not.toHaveBeenCalled();
  });

  it("under View-as, ANDs the tenant scope onto BOTH account filters (F3-r4 parity)", async () => {
    mockResolveActingUserId.mockResolvedValue({
      ...selfActing,
      scopeOrgId: "org-1",
      impersonating: true,
      leaderId: "leader-1",
    });
    const scopeCampaign = {
      OR: [
        { brandId: "org-1" },
        { brandId: null, masterCampaignId: { in: [] } },
      ],
    };
    mockConnectedAccountScopeWhere.mockResolvedValue({
      userId: "user-1",
      campaign: scopeCampaign,
    });

    await GET(req("?month=2026-06"));

    expect(mockConnectedAccountScopeWhere).toHaveBeenCalledWith(
      "org-1",
      "user-1",
    );
    for (const account of [
      mockPrisma.platformPost.findMany.mock.calls[0][0].where
        .connectedAccount,
      mockPrisma.platformPost.findFirst.mock.calls[0][0].where
        .connectedAccount,
    ]) {
      expect(account.userId).toBe("user-1");
      expect(account.campaign).toEqual(scopeCampaign);
    }
  });
});

describe("GET /api/dashboard/posting-calendar · month payload", () => {
  it("zero-seeds every day of an empty month (never a blank grid)", async () => {
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.month).toBe("2026-06");
    expect(body.days).toHaveLength(30);
    expect(body.days[0]).toEqual({ date: "2026-06-01", count: 0 });
    expect(body.firstActivityMonth).toBeNull();
    expect(body.stats).toMatchObject({ activeDays: 0, totalPosts: 0 });
  });

  it("buckets posts per UTC day and anchors firstActivityMonth to the earliest tracked post", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { postedAt: new Date("2026-06-05T10:00:00Z") },
      { postedAt: new Date("2026-06-05T23:30:00Z") },
      { postedAt: new Date("2026-06-20T01:00:00Z") },
    ]);
    mockPrisma.platformPost.findFirst.mockResolvedValue({
      postedAt: new Date("2025-11-02T00:00:00Z"),
    });

    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    const byDate = Object.fromEntries(
      body.days.map((d: { date: string; count: number }) => [d.date, d.count]),
    );
    expect(byDate["2026-06-05"]).toBe(2);
    expect(byDate["2026-06-20"]).toBe(1);
    expect(body.stats.totalPosts).toBe(3);
    expect(body.stats.activeDays).toBe(2);
    expect(body.firstActivityMonth).toBe("2025-11");
  });
});

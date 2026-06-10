/**
 * Integration tests for GET /api/community/posting-calendar — the community
 * port of the brand month-grid posting-calendar endpoint.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not a community leader; no DB read.
 *  - `month` is zod-validated: missing / garbage / out-of-range months → 400
 *    and NO PlatformPost read.
 *  - Zero-seeding: every day of the month is present (an empty month renders
 *    a full all-gray grid, never a blank), for empty communities AND quiet
 *    months.
 *  - Stats math: activeDays / totalPosts / peakDay, with UTC day bucketing.
 *  - COMMUNITY scope on BOTH queries: member accounts across ALL their
 *    campaigns — NO `campaign.brandId` pin (the brand route pins; this one
 *    must not).
 *  - `firstActivityMonth` comes from the earliest post EVER (no month filter).
 *
 * Only prisma + the leader guard are mocked; the real buildMonthCalendar
 * aggregation runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/community/posting-calendar/route";

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function req(qs = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/community/posting-calendar${qs}`,
  );
}

function post(iso: string) {
  return { postedAt: new Date(iso) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
});

describe("GET /api/community/posting-calendar · auth", () => {
  it("propagates the guard's error and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET(req("?month=2026-06"));
    expect(res).toBe(unauthorized);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/posting-calendar · month validation", () => {
  it.each([
    ["missing", ""],
    ["garbage", "?month=garbage"],
    ["month 13", "?month=2026-13"],
    ["unpadded month", "?month=2026-6"],
    ["full date, not a month", "?month=2026-06-01"],
  ])("rejects a %s month with 400 and no DB read", async (_label, qs) => {
    const res = await GET(req(qs));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/YYYY-MM/);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/posting-calendar · empty community", () => {
  it("returns a full zero-seeded month + null firstActivityMonth, no post query", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.days).toHaveLength(30); // June has 30 days — never blank
    expect(body.days[0]).toEqual({ date: "2026-06-01", count: 0 });
    expect(body.firstActivityMonth).toBeNull();
    expect(body.stats).toEqual({ activeDays: 0, totalPosts: 0, peakDay: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/posting-calendar · stats + zero-seeding", () => {
  it("computes activeDays / totalPosts / peakDay over UTC day buckets", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post("2026-06-08T01:00:00Z"),
      post("2026-06-08T12:00:00Z"),
      post("2026-06-08T20:00:00Z"),
      post("2026-06-09T09:00:00Z"),
      post("2026-06-10T18:00:00Z"),
    ]);
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.stats).toEqual({ activeDays: 3, totalPosts: 5, peakDay: 3 });
    expect(body.days).toHaveLength(30);
    const june8 = body.days.find(
      (d: { date: string }) => d.date === "2026-06-08",
    );
    expect(june8.count).toBe(3);
  });

  it("queries an inclusive UTC month window (1st 00:00 → last day 23:59:59.999)", async () => {
    await GET(req("?month=2026-06"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-06-30T23:59:59.999Z");
  });
});

describe("GET /api/community/posting-calendar · community scope", () => {
  it("reads member accounts across ALL campaigns — no brand pin (month read)", async () => {
    await GET(req("?month=2026-06"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    // The brand route pins `campaign: { brandId }`; the community lens MUST NOT.
    expect(where.connectedAccount.campaign).toBeUndefined();
  });

  it("pins the firstActivity read to the SAME community scope (no month filter)", async () => {
    await GET(req("?month=2026-06"));
    const args = mockPrisma.platformPost.findFirst.mock.calls[0][0];
    expect(args.where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(args.where.connectedAccount.campaign).toBeUndefined();
    expect(args.where).not.toHaveProperty("postedAt");
    expect(args.orderBy).toEqual({ postedAt: "asc" });
  });
});

describe("GET /api/community/posting-calendar · firstActivityMonth", () => {
  it("returns the earliest post's YYYY-MM for nav clamping", async () => {
    mockPrisma.platformPost.findFirst.mockResolvedValue(
      post("2025-03-17T08:00:00Z"),
    );
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.firstActivityMonth).toBe("2025-03");
  });
});

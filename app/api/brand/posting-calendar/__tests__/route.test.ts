/**
 * Integration tests for GET /api/brand/posting-calendar — the month-grid
 * posting-calendar endpoint behind the brand dashboard's month-by-month
 * history browser.
 *
 * Pinned:
 *   - 401/403 propagates when the caller is not an authenticated brand; a
 *     COMMUNITY org is rejected with 403 before any aggregation.
 *   - `month` is zod-validated: missing / garbage / out-of-range months → 400
 *     and NO PlatformPost read.
 *   - Zero-seeding: every day of the month is present (an empty month renders
 *     a full all-gray grid, never a blank), for empty brands AND quiet months.
 *   - Stats math: activeDays / totalPosts / peakDay, with UTC day bucketing
 *     (a 23:30Z post stays on its UTC day).
 *   - Every PlatformPost read is brand-scoped (`connectedAccount.campaign
 *     .brandId === brand.brandId`, `disconnectedAt: null`, member ids) — the
 *     #244 cross-brand leak guard, end-to-end, on BOTH queries.
 *   - `firstActivityMonth` comes from the earliest post EVER (no month
 *     filter), and is null when the org has no tracked posts.
 *
 * Only prisma + the brand guard are mocked; the real buildMonthCalendar
 * aggregation runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findUnique: vi.fn() },
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/brand/posting-calendar/route";

const BRAND = "brand-1";
const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/posting-calendar${qs}`);
}

function post(iso: string) {
  return { postedAt: new Date(iso) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
});

describe("GET /api/brand/posting-calendar · auth", () => {
  it("propagates the guard's 401 and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET(req("?month=2026-06"));
    expect(res).toBe(unauthorized);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 before any aggregation", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/community/i);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/posting-calendar · month validation", () => {
  it.each([
    ["missing", ""],
    ["garbage", "?month=garbage"],
    ["month 13", "?month=2026-13"],
    ["month 00", "?month=2026-00"],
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

  it("accepts a valid month (200)", async () => {
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.month).toBe("2026-06");
  });
});

describe("GET /api/brand/posting-calendar · empty brand", () => {
  it("returns a full zero-seeded month + null firstActivityMonth, no post query", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.days).toHaveLength(30); // June has 30 days — never blank
    expect(body.days[0]).toEqual({ date: "2026-06-01", count: 0 });
    expect(body.days[29]).toEqual({ date: "2026-06-30", count: 0 });
    expect(body.firstActivityMonth).toBeNull();
    expect(body.stats).toEqual({ activeDays: 0, totalPosts: 0, peakDay: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findFirst).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/posting-calendar · zero-seeding", () => {
  it("a month with no posts still returns every day, zeroed", async () => {
    const res = await GET(req("?month=2026-02"));
    const body = await res.json();
    expect(body.days).toHaveLength(28); // Feb 2026 — non-leap
    expect(
      body.days.every((d: { count: number }) => d.count === 0),
    ).toBe(true);
  });

  it("a leap-year February gets 29 zero-seeded days", async () => {
    const res = await GET(req("?month=2028-02"));
    const body = await res.json();
    expect(body.days).toHaveLength(29);
  });

  it("days between posts are present with count 0 (continuous grid)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post("2026-06-01T10:00:00Z"),
      post("2026-06-30T10:00:00Z"),
    ]);
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.days).toHaveLength(30);
    expect(body.days[0].count).toBe(1);
    expect(body.days[14]).toEqual({ date: "2026-06-15", count: 0 });
    expect(body.days[29].count).toBe(1);
  });
});

describe("GET /api/brand/posting-calendar · stats math", () => {
  it("computes activeDays / totalPosts / peakDay over UTC day buckets", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // June 8: 3 posts (peak), June 9: 1, June 10: 1 → 3 active days, 5 total.
      post("2026-06-08T01:00:00Z"),
      post("2026-06-08T12:00:00Z"),
      post("2026-06-08T20:00:00Z"),
      post("2026-06-09T09:00:00Z"),
      post("2026-06-10T18:00:00Z"),
    ]);
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.stats).toEqual({ activeDays: 3, totalPosts: 5, peakDay: 3 });
    const june8 = body.days.find(
      (d: { date: string }) => d.date === "2026-06-08",
    );
    expect(june8.count).toBe(3);
  });

  it("buckets a 23:30Z post on its UTC day (no local-clock drift)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post("2026-06-30T23:30:00Z"),
    ]);
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.days[29]).toEqual({ date: "2026-06-30", count: 1 });
    expect(body.stats.peakDay).toBe(1);
  });

  it("queries an inclusive UTC month window (1st 00:00 → last day 23:59:59.999)", async () => {
    await GET(req("?month=2026-06"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-06-30T23:59:59.999Z");
  });
});

describe("GET /api/brand/posting-calendar · brand scope (#244)", () => {
  it("pins the month read to this brand's campaign accounts", async () => {
    await GET(req("?month=2026-06"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
  });

  it("pins the firstActivity read to the SAME brand scope (no month filter)", async () => {
    await GET(req("?month=2026-06"));
    const args = mockPrisma.platformPost.findFirst.mock.calls[0][0];
    expect(args.where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(args.where.connectedAccount.disconnectedAt).toBeNull();
    expect(args.where.connectedAccount.campaign).toEqual({ brandId: BRAND });
    expect(args.where).not.toHaveProperty("postedAt");
    expect(args.orderBy).toEqual({ postedAt: "asc" });
  });
});

describe("GET /api/brand/posting-calendar · firstActivityMonth", () => {
  it("returns the earliest post's YYYY-MM for nav clamping", async () => {
    mockPrisma.platformPost.findFirst.mockResolvedValue(
      post("2025-03-17T08:00:00Z"),
    );
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.firstActivityMonth).toBe("2025-03");
  });

  it("is null when the org has no tracked posts at all", async () => {
    const res = await GET(req("?month=2026-06"));
    const body = await res.json();
    expect(body.firstActivityMonth).toBeNull();
  });
});

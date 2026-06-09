/**
 * Integration tests for GET/PUT /api/brand/monthly-downloads — the brand's
 * per-month downloads input behind the dashboard cost-per-download metric.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not an authenticated brand; a
 *    COMMUNITY org is rejected with 403 before any DB read/write.
 *  - GET returns ONLY this brand's rows (scoped on the session brandId) + the
 *    current UTC month — no cross-brand read.
 *  - PUT upserts on the session brandId; the request body NEVER carries a brandId,
 *    so a brand cannot write another brand's row (IDOR guard). The unique key
 *    always pins brandId = session brand.
 *  - Invalid/malformed body → 400 (no write).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  brandMonthlyDownloads: { findMany: vi.fn(), upsert: vi.fn() },
  // The GET route now also aggregates this brand's paid PER CALENDAR MONTH (the
  // cost-per-download numerator) — it reads campaigns + platform posts.
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PUT } from "@/app/api/brand/monthly-downloads/route";

const BRAND = "brand-1";
const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

function putReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/monthly-downloads", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMonthlyDownloads.findMany.mockResolvedValue([]);
  mockPrisma.brandMonthlyDownloads.upsert.mockResolvedValue({
    year: 2026,
    month: 6,
    downloads: 1000,
  });
  // Default: no paying campaigns / posts → paidByMonth is empty.
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
});

describe("GET · auth", () => {
  it("propagates the guard's 401 and never reads the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET();
    expect(res).toBe(unauthorized);
    expect(mockPrisma.brandMonthlyDownloads.findMany).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 before any read", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/community/i);
    expect(mockPrisma.brandMonthlyDownloads.findMany).not.toHaveBeenCalled();
  });
});

describe("GET · scoping", () => {
  it("reads ONLY this brand's rows (filtered on the session brandId)", async () => {
    mockPrisma.brandMonthlyDownloads.findMany.mockResolvedValue([
      { year: 2026, month: 6, downloads: 1000 },
    ]);
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    const where = mockPrisma.brandMonthlyDownloads.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ brandId: BRAND });
    expect(body.rows).toEqual([{ year: 2026, month: 6, downloads: 1000 }]);
    expect(body.current).toHaveProperty("year");
    expect(body.current).toHaveProperty("month");
  });
});

describe("GET · cost-per-download numerator (paidByMonth)", () => {
  it("scopes the paid aggregation to THIS brand's campaigns + posts (no cross-brand leak)", async () => {
    await GET();
    // Campaign config lookup is brand-scoped.
    const campWhere = mockPrisma.campaign.findMany.mock.calls[0][0].where;
    expect(campWhere.brandId).toBe(BRAND);
    // Post lookup is restricted to accounts on THIS brand's campaigns.
    const postWhere = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(postWhere.connectedAccount.campaign.brandId).toBe(BRAND);
    // Only currently-connected accounts contribute (mirrors the earnings trend).
    expect(postWhere.connectedAccount.disconnectedAt).toBeNull();
  });

  it("returns paid bucketed by the post's CALENDAR MONTH at the current campaign rate", async () => {
    // $150/video on acc-1. Two posts: one in June 2026, one in May 2026.
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        paymentPerVideo: 150,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-1" }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 1000,
        postedAt: new Date("2026-06-05T12:00:00Z"),
        connectedAccountId: "acc-1",
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      {
        viewCount: 2000,
        postedAt: new Date("2026-05-20T12:00:00Z"),
        connectedAccountId: "acc-1",
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);

    const byKey = Object.fromEntries(
      body.paidByMonth.map((r: { year: number; month: number; paid: number }) => [
        `${r.year}-${r.month}`,
        r.paid,
      ]),
    );
    // Each post pays $150, attributed to its own calendar month — NOT lumped
    // into a single trailing-day bucket.
    expect(byKey["2026-6"]).toBe(150);
    expect(byKey["2026-5"]).toBe(150);
  });

  it("period-coherence: the 30d numerator + denominator both cover the SAME calendar month (matches a case the old trailing-window code got wrong)", async () => {
    // The brand entered June downloads. A creator was PAID in June (a post on
    // June 5). The OLD tile divided trailing-30-DAY paid (which also swept in a
    // May 20 post — a DIFFERENT calendar month) by June-only downloads — an
    // incoherent ratio. The fix sums BOTH sides over the same month set, so the
    // 30d numerator = June paid ($150) ÷ June downloads (1000) = $0.15.
    mockPrisma.brandMonthlyDownloads.findMany.mockResolvedValue([
      { year: 2026, month: 6, downloads: 1000 },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        paymentPerVideo: 150,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-1" }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 1000,
        postedAt: new Date("2026-06-05T12:00:00Z"),
        connectedAccountId: "acc-1",
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
      // A post in the PRIOR calendar month — inside a trailing-30-day window but
      // OUTSIDE June. The old code wrongly added its pay to the June-only ratio.
      {
        viewCount: 5000,
        postedAt: new Date("2026-05-20T12:00:00Z"),
        connectedAccountId: "acc-1",
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        connectedAccount: { userId: "creator-a" },
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET();
    const body = await res.json();

    // The endpoint returns per-month paid; the tile sums the active window's
    // months. For 30d (June only) the numerator is the June bucket alone — the
    // May post's pay is correctly EXCLUDED (it belongs to the 90d span, not 30d).
    const june = body.paidByMonth.find(
      (r: { year: number; month: number }) => r.year === 2026 && r.month === 6,
    );
    const may = body.paidByMonth.find(
      (r: { year: number; month: number }) => r.year === 2026 && r.month === 5,
    );
    expect(june.paid).toBe(150); // 30d numerator — June only
    expect(may.paid).toBe(150); // lives in the 90d span, not the 30d one
    // June downloads (the denominator) is the entered 1000 → coherent $0.15.
    const june30Downloads = body.rows.find(
      (r: { year: number; month: number }) => r.year === 2026 && r.month === 6,
    ).downloads;
    expect(150 / june30Downloads).toBeCloseTo(0.15, 5);
  });
});

describe("PUT · auth + community", () => {
  it("propagates the guard's 401 and never writes", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await PUT(putReq({ year: 2026, month: 6, downloads: 1 }));
    expect(res).toBe(unauthorized);
    expect(mockPrisma.brandMonthlyDownloads.upsert).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 before any write", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await PUT(putReq({ year: 2026, month: 6, downloads: 1 }));
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMonthlyDownloads.upsert).not.toHaveBeenCalled();
  });
});

describe("PUT · IDOR guard", () => {
  it("upserts with the unique key pinned to the SESSION brandId, never the body", async () => {
    await PUT(putReq({ year: 2026, month: 6, downloads: 1500 }));
    const arg = mockPrisma.brandMonthlyDownloads.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({
      brandId_year_month: { brandId: BRAND, year: 2026, month: 6 },
    });
    expect(arg.create.brandId).toBe(BRAND);
    expect(arg.create.downloads).toBe(1500);
    expect(arg.update).toEqual({ downloads: 1500 });
  });

  it("IGNORES a spoofed brandId in the body — still scopes to the session brand", async () => {
    await PUT(
      putReq({
        brandId: "victim-brand",
        year: 2026,
        month: 6,
        downloads: 9,
      }),
    );
    const arg = mockPrisma.brandMonthlyDownloads.upsert.mock.calls[0][0];
    // The unique key + create brandId are the SESSION brand, NOT the spoofed one.
    expect(arg.where.brandId_year_month.brandId).toBe(BRAND);
    expect(arg.create.brandId).toBe(BRAND);
  });
});

describe("PUT · validation", () => {
  it("rejects a missing body (400, no write)", async () => {
    const res = await PUT(putReq({}));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMonthlyDownloads.upsert).not.toHaveBeenCalled();
  });

  it("rejects month out of 1–12 (400, no write)", async () => {
    const res = await PUT(putReq({ year: 2026, month: 13, downloads: 5 }));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMonthlyDownloads.upsert).not.toHaveBeenCalled();
  });

  it("rejects a negative downloads count (400, no write)", async () => {
    const res = await PUT(putReq({ year: 2026, month: 6, downloads: -1 }));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMonthlyDownloads.upsert).not.toHaveBeenCalled();
  });

  it("rejects a non-integer downloads count (400, no write)", async () => {
    const res = await PUT(putReq({ year: 2026, month: 6, downloads: 3.5 }));
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMonthlyDownloads.upsert).not.toHaveBeenCalled();
  });

  it("accepts a valid zero downloads (a real entered 0)", async () => {
    mockPrisma.brandMonthlyDownloads.upsert.mockResolvedValue({
      year: 2026,
      month: 6,
      downloads: 0,
    });
    const res = await PUT(putReq({ year: 2026, month: 6, downloads: 0 }));
    expect(res.status).toBe(200);
    const arg = mockPrisma.brandMonthlyDownloads.upsert.mock.calls[0][0];
    expect(arg.update).toEqual({ downloads: 0 });
  });
});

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

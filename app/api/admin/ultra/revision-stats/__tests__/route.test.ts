/**
 * GET /api/admin/ultra/revision-stats — admin "Revision iterations" rollup
 * (owner directive 2026-07-10; amended same day for a byCreator grouping).
 *
 * Grouping/exclusion math itself is unit-tested in
 * lib/ultra/__tests__/revision-stats.test.ts — this file covers the route's
 * OWN responsibilities: the admin gate, the query shape, name resolution, and
 * the empty state.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const postRevisionEventFindMany = vi.hoisted(() => vi.fn());
const userFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    postRevisionEvent: { findMany: (...a: unknown[]) => postRevisionEventFindMany(...a) },
    user: { findMany: (...a: unknown[]) => userFindMany(...a) },
  },
}));

import { GET } from "@/app/api/admin/ultra/revision-stats/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  postRevisionEventFindMany.mockResolvedValue([]);
  userFindMany.mockResolvedValue([]);
});

describe("GET /api/admin/ultra/revision-stats — authz gate", () => {
  it("non-admin → returns requireAdmin's error verbatim, touches no query", async () => {
    requireAdminMock.mockResolvedValue({
      error: NextResponse.json({ error: "Admin access required" }, { status: 403 }),
    });

    const res = await GET();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Admin access required" });
    expect(postRevisionEventFindMany).not.toHaveBeenCalled();
    expect(userFindMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/ultra/revision-stats — query shape & empty state", () => {
  it("filters to VA_BRAND/BRAND_DIRECT sources at the query level (defense in depth)", async () => {
    await GET();

    expect(postRevisionEventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { source: { in: ["VA_BRAND", "BRAND_DIRECT"] } },
      }),
    );
  });

  it("no events at all → { byBrand: [], byCreator: [] }, 200 (friendly empty state, not 500)", async () => {
    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ byBrand: [], byCreator: [] });
    // Short-circuits before resolving any names.
    expect(userFindMany).not.toHaveBeenCalled();
  });

  it("resolves brand + creator display names and shapes both rollups", async () => {
    postRevisionEventFindMany.mockResolvedValue([
      {
        brandId: "brand-1",
        scheduledPostId: "post-1",
        createdAt: new Date("2026-07-05T00:00:00Z"),
        scheduledPost: { userId: "creator-1" },
      },
    ]);
    userFindMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => {
      if (where.id.in.includes("brand-1")) {
        return Promise.resolve([{ id: "brand-1", brandName: "Acme", name: null, email: "b@acme.com" }]);
      }
      return Promise.resolve([{ id: "creator-1", name: "Alex", email: "alex@x.com" }]);
    });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.byBrand).toEqual([
      {
        id: "brand-1",
        name: "Acme",
        totalIterations: 1,
        distinctPosts: 1,
        avgIterationsPerPost: 1,
        lastIterationAt: "2026-07-05T00:00:00.000Z",
      },
    ]);
    expect(body.byCreator).toEqual([
      {
        id: "creator-1",
        name: "Alex",
        totalIterations: 1,
        distinctPosts: 1,
        avgIterationsPerPost: 1,
        lastIterationAt: "2026-07-05T00:00:00.000Z",
      },
    ]);
  });

  it("a null-brandId event still resolves the creator name and appears ONLY in byCreator", async () => {
    postRevisionEventFindMany.mockResolvedValue([
      {
        brandId: null,
        scheduledPostId: "post-4",
        createdAt: new Date("2026-07-05T00:00:00Z"),
        scheduledPost: { userId: "creator-4" },
      },
    ]);
    userFindMany.mockResolvedValue([{ id: "creator-4", name: "Dana", email: "d@x.com" }]);

    const res = await GET();
    const body = await res.json();

    expect(body.byBrand).toEqual([]);
    expect(body.byCreator).toHaveLength(1);
    expect(body.byCreator[0].id).toBe("creator-4");
    // The brand name lookup is never issued for an all-null-brandId event set.
    expect(userFindMany).toHaveBeenCalledTimes(1);
  });
});

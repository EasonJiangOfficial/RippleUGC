/**
 * GET /api/dashboard/views-by-campaign — the explicit `from`/`to` window
 * (page-level analytics range; the card's own 7d/30d/90d selector is gone).
 *
 * Pinned:
 *  - No params → the legacy trailing-30d behavior byte-identical: postedAt
 *    gte-only (open-ended through today) and a 31-row zero-filled grid.
 *  - `from`/`to` → the query carries BOTH bounds (date-only `to` inclusive of
 *    its whole UTC day) and the grid spans exactly the window's days.
 *  - Validation: invalid dates, `to` without `from`, `from` > `to` → 400.
 *  - Pathologically wide windows clamp to the most recent 366 grid days.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    platformPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/dashboard/views-by-campaign/route";

const NOW = new Date("2026-07-21T12:00:00.000Z");

function req(qs = "") {
  return new NextRequest(
    `http://localhost/api/dashboard/views-by-campaign${qs}`,
  );
}

function postWhere(): Record<string, any> {
  return mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: "user-1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.platformPost.findMany.mockResolvedValue([
    {
      viewCount: 100,
      postedAt: new Date("2026-01-15T10:00:00.000Z"),
      connectedAccount: {
        campaign: { id: "campA", name: "Camp A", color: "#111" },
      },
    },
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("views-by-campaign — validation", () => {
  it.each([
    "?from=junk",
    "?from=2026-01-01&to=junk",
    "?from=2026-02-01&to=2026-01-01",
    "?to=2026-01-31", // `to` requires `from` (unbounded-start grid)
  ])("%s → 400 before any query", async (qs) => {
    const res = await GET(req(qs));
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("views-by-campaign — legacy trailing range unchanged", () => {
  it("no params → gte-only postedAt from 30 days back and a 31-row grid", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(postWhere().postedAt).toEqual({
      gte: new Date("2026-06-21T00:00:00.000Z"),
    });
    const body = await res.json();
    expect(body.data).toHaveLength(31);
  });

  it("range=90 (the All-time mapping) → gte-only from 90 days back, 91 rows", async () => {
    const res = await GET(req("?range=90"));
    expect(postWhere().postedAt).toEqual({
      gte: new Date("2026-04-22T00:00:00.000Z"),
    });
    expect((await res.json()).data).toHaveLength(91);
  });
});

describe("views-by-campaign — explicit from/to window", () => {
  it("bounds the query on BOTH sides and grids exactly the window's days", async () => {
    const res = await GET(req("?from=2026-01-01&to=2026-01-31"));
    expect(res.status).toBe(200);
    expect(postWhere().postedAt).toEqual({
      gte: new Date("2026-01-01T00:00:00.000Z"),
      // Date-only `to` is inclusive of its whole UTC day.
      lte: new Date("2026-01-31T23:59:59.999Z"),
    });
    const body = await res.json();
    expect(body.data).toHaveLength(31); // Jan 1 … Jan 31 inclusive
    expect(body.data[0].date).toBe("Jan 1");
    expect(body.data[30].date).toBe("Jan 31");
    // The in-window post's views land on its day.
    expect(body.data[14].campA).toBe(100);
  });

  it("`to` defaults to now when only `from` is sent", async () => {
    const res = await GET(req("?from=2026-07-18"));
    expect(postWhere().postedAt).toEqual({
      gte: new Date("2026-07-18T00:00:00.000Z"),
      lte: NOW,
    });
    expect((await res.json()).data).toHaveLength(4); // Jul 18–21
  });

  it("clamps a pathologically wide window to the most recent 366 grid days", async () => {
    const res = await GET(req("?from=2016-01-01&to=2026-01-01"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(367); // clamped: 366 days back + the end day
    // Query start clamps WITH the grid so totals and rows agree
    // (2026-01-01 minus 366 days = 2024-12-31).
    expect(postWhere().postedAt.gte).toEqual(
      new Date("2024-12-31T00:00:00.000Z"),
    );
  });
});

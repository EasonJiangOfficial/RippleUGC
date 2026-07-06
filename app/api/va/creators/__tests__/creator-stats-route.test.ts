/**
 * Tests for GET /api/va/creators/[id]/stats — per-creator VA stats.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetVaCreatorStats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/creator-stats", () => ({
  getVaCreatorStats: (...args: unknown[]) => mockGetVaCreatorStats(...args),
}));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

import { GET } from "../[id]/stats/route";

function call(id: string) {
  return GET(new Request(`http://localhost/api/va/creators/${id}/stats`), {
    params: Promise.resolve({ id }),
  });
}

function vaOk(creatorIds: string[]) {
  return { vaUserId: "va1", brandId: "org1", creatorIds, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetVaCreatorStats.mockResolvedValue({
    warmupTodayDone: 2,
    warmupTodayTotal: 4,
    connectedAccounts: 3,
    upcomingPosts: 1,
  });
});

describe("GET /api/va/creators/[id]/stats — auth + IDOR", () => {
  it("non-VA session → requireVa error, no data read", async () => {
    mockRequireVa.mockResolvedValue({
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await call("cA");
    expect(res.status).toBe(403);
    expect(mockGetVaCreatorStats).not.toHaveBeenCalled();
  });

  it("id NOT in assignment scope → 404, no data read", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cB"]));

    const res = await call("cA");
    expect(res.status).toBe(404);
    expect(mockGetVaCreatorStats).not.toHaveBeenCalled();
  });
});

describe("GET /api/va/creators/[id]/stats — scoped read", () => {
  it("scopes to acting vaUserId + creator id", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));

    await call("cA");

    expect(mockGetVaCreatorStats).toHaveBeenCalledWith("va1", "cA");
  });

  it("returns stats without money fields", async () => {
    mockRequireVa.mockResolvedValue(vaOk(["cA"]));

    const res = await call("cA");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stats.warmupTodayDone).toBe(2);
    expect(JSON.stringify(body)).not.toMatch(/pay|earn|payout/i);
  });
});

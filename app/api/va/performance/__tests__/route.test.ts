import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockGetVaSelfPerformance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/analytics", () => ({
  getVaSelfPerformance: (...args: unknown[]) => mockGetVaSelfPerformance(...args),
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
  mockGetVaSelfPerformance.mockResolvedValue({
    warmupCompleted: 12,
    warmupTodayTotal: 3,
    warmupTodayDone: 1,
    assignedCreators: 1,
  });
});

describe("GET /api/va/performance", () => {
  it("returns 403 when not a VA", async () => {
    mockRequireVa.mockResolvedValue({
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET(new Request("http://localhost/api/va/performance"));
    expect(res.status).toBe(403);
    expect(mockGetVaSelfPerformance).not.toHaveBeenCalled();
  });

  it("returns self-scoped warmup performance", async () => {
    const res = await GET(new Request("http://localhost/api/va/performance?period=7d"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.period).toBe("7d");
    expect(body.performance.warmupCompleted).toBe(12);
    expect(mockGetVaSelfPerformance).toHaveBeenCalledWith(
      "va1",
      ["cA"],
      expect.objectContaining({ since: expect.any(Date) }),
    );
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

const mockGetVaSelfPerformance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/analytics", () => ({
  getVaSelfPerformance: (...args: unknown[]) => mockGetVaSelfPerformance(...args),
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetVaSelfPerformance.mockResolvedValue({
    warmupCompleted: 5,
    warmupTodayTotal: 2,
    warmupTodayDone: 1,
    assignedCreators: 2,
  });
});

describe("GET /api/va/performance", () => {
  it("passes guard error through without analytics read", async () => {
    mockRequireVa.mockResolvedValue({
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET(new Request("http://localhost/api/va/performance"));
    expect(res.status).toBe(403);
    expect(mockGetVaSelfPerformance).not.toHaveBeenCalled();
  });

  it("scopes analytics to the acting VA + assigned creators", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va1",
      creatorIds: ["cA"],
      error: null,
    });

    await GET(new Request("http://localhost/api/va/performance"));
    expect(mockGetVaSelfPerformance).toHaveBeenCalledWith(
      "va1",
      ["cA"],
      expect.objectContaining({ since: expect.any(Date) }),
    );
  });

  it("returns money-free performance payload", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va1",
      creatorIds: ["cA"],
      error: null,
    });

    const res = await GET(new Request("http://localhost/api/va/performance"));
    const body = await res.json();
    expect(body.performance.warmupCompleted).toBe(5);
    expect(JSON.stringify(body).toLowerCase()).not.toMatch(/pay|earn|payout/);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const FIXED_DAY = 20272;

const mockPrisma = vi.hoisted(() => ({
  warmupTask: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

vi.mock("@/lib/va/warmup-queue", () => ({
  warmupDayIndex: () => FIXED_DAY,
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireVa.mockResolvedValue({
    vaUserId: "va1",
    brandId: "org1",
    creatorIds: ["cA", "cB"],
    error: null,
  });
  mockPrisma.warmupTask.findMany.mockResolvedValue([]);
});

describe("GET /api/va/warmup", () => {
  it("returns requireVa's error without reading tasks", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      brandId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockPrisma.warmupTask.findMany).not.toHaveBeenCalled();
  });

  it("returns an empty task list for an unassigned VA without reading tasks", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: "va1",
      brandId: "org1",
      creatorIds: [],
      error: null,
    });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ day: FIXED_DAY, tasks: [] });
    expect(mockPrisma.warmupTask.findMany).not.toHaveBeenCalled();
  });

  it("queries today's tasks by acting VA and assigned creators", async () => {
    await GET();

    expect(mockPrisma.warmupTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          vaUserId: "va1",
          day: FIXED_DAY,
          creatorUserId: { in: ["cA", "cB"] },
        },
      }),
    );
  });
});

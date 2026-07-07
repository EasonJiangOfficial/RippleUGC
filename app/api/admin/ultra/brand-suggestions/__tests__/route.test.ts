import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const campaignFindManyMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindManyMock(...a) },
    user: { findMany: (...a: unknown[]) => userFindManyMock(...a) },
  },
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  campaignFindManyMock
    .mockResolvedValueOnce([{ name: "Glow Skincare UGC" }])
    .mockResolvedValueOnce([
      { brandId: "brand-1", name: "Glow Skincare Launch" },
    ]);
  userFindManyMock.mockResolvedValue([
    {
      id: "brand-1",
      email: "brand@test.com",
      brandName: "Glow Skincare",
    },
  ]);
});

describe("GET /api/admin/ultra/brand-suggestions", () => {
  it("returns ranked suggestions for creatorId", async () => {
    const req = new NextRequest(
      "http://localhost/api/admin/ultra/brand-suggestions?creatorId=creator-1",
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.suggestions[0].brandId).toBe("brand-1");
    expect(body.suggestions[0].score).toBeGreaterThan(0);
  });

  it("requires creatorId", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/admin/ultra/brand-suggestions"),
    );
    expect(res.status).toBe(400);
  });
});

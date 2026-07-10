import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const findManyAppMock = vi.hoisted(() => vi.fn());
const findManyAssignMock = vi.hoisted(() => vi.fn());
const findManyUltraMock = vi.hoisted(() => vi.fn());
const findManyBrandMock = vi.hoisted(() => vi.fn());
const findManyVaMembersMock = vi.hoisted(() => vi.fn());
const findManyVaProfileMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraApplication: { findMany: (...a: unknown[]) => findManyAppMock(...a) },
    vaAssignment: { findMany: (...a: unknown[]) => findManyAssignMock(...a) },
    brandTeamMember: { findMany: (...a: unknown[]) => findManyVaMembersMock(...a) },
    vaProfile: { findMany: (...a: unknown[]) => findManyVaProfileMock(...a) },
    user: {
      findMany: (...a: unknown[]) => {
        const where = (a[0] as { where?: { plan?: string } })?.where;
        if (where?.plan === "ULTRA") return findManyUltraMock(...a);
        return findManyBrandMock(...a);
      },
    },
  },
}));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  findManyAppMock.mockResolvedValue([]);
  findManyAssignMock.mockResolvedValue([
    { vaUserId: "va-1" },
    { vaUserId: "va-1" },
    { vaUserId: "va-2" },
  ]);
  findManyUltraMock.mockResolvedValue([]);
  findManyBrandMock.mockResolvedValue([]);
  findManyVaMembersMock.mockResolvedValue([
    { userId: "va-1" },
    { userId: "va-2" },
  ]);
  findManyVaProfileMock.mockResolvedValue([]);
});

describe("GET /api/admin/ultra/applications", () => {
  it("returns capacityRemaining as sum of open VA slots", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.capacityRemaining).toBe(3); // va-1:1 + va-2:2, both default cap 3
    expect(body.maxPerVa).toBe(3);
  });

  it("counts a RAISED per-VA cap toward capacityRemaining", async () => {
    // va-1 holds 2 assignments (cap 5 → 3 open); va-2 holds 1 (default cap 3 → 2).
    findManyAssignMock.mockResolvedValue([
      { vaUserId: "va-1" },
      { vaUserId: "va-1" },
      { vaUserId: "va-2" },
    ]);
    findManyVaProfileMock.mockResolvedValue([{ vaUserId: "va-1", maxCreators: 5 }]);
    const res = await GET();
    const body = await res.json();
    expect(body.capacityRemaining).toBe(5); // (5-2) + (3-1)
  });

  it("returns 403 when not admin", async () => {
    const { NextResponse } = await import("next/server");
    requireAdminMock.mockResolvedValueOnce({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
  });
});

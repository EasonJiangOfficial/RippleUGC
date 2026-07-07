import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const brandTeamFindManyMock = vi.hoisted(() => vi.fn());
const userFindManyMock = vi.hoisted(() => vi.fn());
const vaFindManyMock = vi.hoisted(() => vi.fn());
const vaFindUniqueMock = vi.hoisted(() => vi.fn());
const vaCountMock = vi.hoisted(() => vi.fn());
const vaCreateMock = vi.hoisted(() => vi.fn());
const vaDeleteMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: { findMany: (...a: unknown[]) => brandTeamFindManyMock(...a) },
    user: { findMany: (...a: unknown[]) => userFindManyMock(...a) },
    vaAssignment: {
      findMany: (...a: unknown[]) => vaFindManyMock(...a),
      findUnique: (...a: unknown[]) => vaFindUniqueMock(...a),
      count: (...a: unknown[]) => vaCountMock(...a),
      create: (...a: unknown[]) => vaCreateMock(...a),
      delete: (...a: unknown[]) => vaDeleteMock(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { GET, POST, DELETE } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  brandTeamFindManyMock.mockResolvedValue([]);
  userFindManyMock.mockResolvedValue([]);
  vaFindManyMock.mockResolvedValue([]);
});

describe("GET /api/admin/ultra/va-assignments", () => {
  it("returns vas, creators, and maxPerVa", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maxPerVa).toBe(3);
  });
});

describe("POST /api/admin/ultra/va-assignments", () => {
  it("creates assignment in serializable tx when under cap", async () => {
    transactionMock.mockImplementation(async (fn, _opts) => {
      const tx = {
        brandTeamMember: {
          findFirst: vi.fn().mockResolvedValue({ id: "seat-1" }),
        },
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: "creator-1",
            plan: "ULTRA",
            role: "CREATOR",
          }),
        },
        vaAssignment: {
          findUnique: vi.fn().mockResolvedValue(null),
          count: vi.fn().mockResolvedValue(1),
          create: vaCreateMock,
        },
      };
      await fn(tx);
    });

    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vaUserId: "va-1", creatorUserId: "creator-1" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(vaCreateMock).toHaveBeenCalled();
  });
});

describe("DELETE /api/admin/ultra/va-assignments", () => {
  it("deletes assignment by creatorUserId", async () => {
    vaFindUniqueMock.mockResolvedValue({ id: "assign-1" });
    const req = new NextRequest("http://localhost/api/admin/ultra/va-assignments", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creatorUserId: "creator-1" }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    expect(vaDeleteMock).toHaveBeenCalledWith({ where: { id: "assign-1" } });
  });
});

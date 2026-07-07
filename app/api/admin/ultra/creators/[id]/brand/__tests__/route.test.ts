import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
const userFindFirstMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  user: { update: vi.fn() },
  brandMembership: { upsert: vi.fn() },
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<void>) => fn(txMock)),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUniqueMock(...a),
      findFirst: (...a: unknown[]) => userFindFirstMock(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { PATCH } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  userFindUniqueMock.mockResolvedValue({
    id: "creator-1",
    plan: "ULTRA",
    role: "CREATOR",
  });
  userFindFirstMock.mockResolvedValue({ id: "brand-1" });
});

describe("PATCH /api/admin/ultra/creators/[id]/brand", () => {
  it("sets brandId and upserts BrandMembership", async () => {
    const req = new NextRequest(
      "http://localhost/api/admin/ultra/creators/creator-1/brand",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId: "brand-1" }),
      },
    );
    const res = await PATCH(req, { params: Promise.resolve({ id: "creator-1" }) });
    expect(res.status).toBe(200);
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: { brandId: "brand-1" },
    });
    expect(txMock.brandMembership.upsert).toHaveBeenCalled();
  });
});

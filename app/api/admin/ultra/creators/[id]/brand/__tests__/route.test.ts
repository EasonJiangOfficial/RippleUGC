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
  brandMembership: { upsert: vi.fn(), deleteMany: vi.fn() },
  vaAssignment: { deleteMany: vi.fn() },
  editorAssignment: { deleteMany: vi.fn() },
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
    $transaction: (fn: (tx: typeof txMock) => Promise<void>) =>
      transactionMock(fn),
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
    brandId: "brand-OLD",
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

  function makeReq(body: unknown) {
    return new NextRequest(
      "http://localhost/api/admin/ultra/creators/creator-1/brand",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  }
  const ctx = { params: Promise.resolve({ id: "creator-1" }) };

  it("MOVING orgs deletes the OLD-org membership + all VA/editor links so the old-org VA loses control — round-4 [5.1]", async () => {
    // creator.brandId is "brand-OLD"; reassigning to "brand-1" is a real move.
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // Stale BrandMembership rows for any OTHER org are purged (collapsing the
    // resolveVaCreatorIds double-scope that kept the old-org VA seeing C).
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1", brandId: { not: "brand-1" } },
    });
    // The VaAssignment (creatorUserId @unique) is cleared — old VA loses the
    // creator AND the new org is unblocked to assign a fresh VA.
    expect(txMock.vaAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    expect(txMock.editorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    // The NEW membership is still established.
    expect(txMock.brandMembership.upsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-1" } },
      create: { brandId: "brand-1", creatorId: "creator-1" },
      update: {},
    });
  });

  it("DETACH (brandId=null) purges EVERY membership + all VA/editor links, upserts nothing", async () => {
    const res = await PATCH(makeReq({ brandId: null }), ctx);
    expect(res.status).toBe(200);
    // No brandId filter → delete ALL of the creator's memberships.
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1" },
    });
    expect(txMock.vaAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    expect(txMock.editorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    expect(txMock.brandMembership.upsert).not.toHaveBeenCalled();
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: { brandId: null },
    });
  });

  it("NO-OP re-assign to the SAME org must NOT wipe the current org's legitimate VA/editor links", async () => {
    // brandId already equals creator.brandId → not a move → no destructive
    // cleanup (otherwise a harmless re-save would strip the working staffing).
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      plan: "ULTRA",
      role: "CREATOR",
      brandId: "brand-1",
    });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    expect(txMock.brandMembership.deleteMany).not.toHaveBeenCalled();
    expect(txMock.vaAssignment.deleteMany).not.toHaveBeenCalled();
    expect(txMock.editorAssignment.deleteMany).not.toHaveBeenCalled();
    // Idempotent upsert of the (unchanged) membership still runs.
    expect(txMock.brandMembership.upsert).toHaveBeenCalled();
  });
});

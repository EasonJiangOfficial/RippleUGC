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
  // (S1 a/b/c + A3) org-move pool + campaign + warmup teardown surfaces.
  editTask: { findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  scheduledPost: { updateMany: vi.fn() },
  campaign: { updateMany: vi.fn() },
  vaWarmupTask: { updateMany: vi.fn(), deleteMany: vi.fn() },
  warmupTask: { deleteMany: vi.fn() },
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
  // Teardown defaults: no open pool tasks, nothing to clear/cancel.
  txMock.editTask.findMany.mockResolvedValue([]);
  txMock.editTask.updateMany.mockResolvedValue({ count: 0 });
  txMock.editTask.deleteMany.mockResolvedValue({ count: 0 });
  txMock.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
  txMock.campaign.updateMany.mockResolvedValue({ count: 0 });
  txMock.vaWarmupTask.updateMany.mockResolvedValue({ count: 0 });
  txMock.vaWarmupTask.deleteMany.mockResolvedValue({ count: 0 });
  txMock.warmupTask.deleteMany.mockResolvedValue({ count: 0 });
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

    // (S1 a/b) The creator's OPEN pool tasks under every org EXCEPT the new one
    // are torn down (EditTask.brandId doesn't self-heal on a move) so the OLD-org
    // editors can neither list nor Uber-ACCEPT the moved creator's script.
    expect(txMock.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: "brand-1" }, status: "AVAILABLE" },
    });
    expect(txMock.editTask.findMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: "brand-1" }, status: "CLAIMED" },
      select: { id: true, scheduledPostId: true },
    });
    // (S1 c) The creator's OLD-org campaigns are unlinked (brandId cleared).
    expect(txMock.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: "creator-1", brandId: "brand-OLD" },
      data: { brandId: null },
    });
    // (A3) The old VA's pending per-post warmup for this creator is cancelled
    // (pure unassign — deleted, never transferred), and today/future daily rows.
    expect(txMock.vaWarmupTask.deleteMany).toHaveBeenCalledTimes(1);
    expect(txMock.vaWarmupTask.updateMany).not.toHaveBeenCalled();
    expect(txMock.warmupTask.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("MOVING a creator with a CLAIMED old-org task VOIDS it (→ DONE) + resets the post so a new org re-enters cleanly", async () => {
    txMock.editTask.findMany.mockResolvedValue([
      { id: "et-1", scheduledPostId: "post-1" },
    ]);
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // Void → DONE removes it from every editor queue.
    expect(txMock.editTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["et-1"] } },
      data: { status: "DONE" },
    });
    // The linked post's editor stamps are reset (acceptEditTask only re-stamps a
    // post whose editorState is NOT_STARTED).
    expect(txMock.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-1"] } },
      data: { editorState: "NOT_STARTED", editStartedAt: null, editedByUserId: null },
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
    // DETACH cleans ALL org-linked pool tasks: `{ not: null }` = every task with
    // a non-null brandId, matching the "purge every membership" detach semantics.
    expect(txMock.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: null }, status: "AVAILABLE" },
    });
    // The OLD org's campaigns are unlinked, and the warmup is cancelled.
    expect(txMock.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: "creator-1", brandId: "brand-OLD" },
      data: { brandId: null },
    });
    expect(txMock.vaWarmupTask.deleteMany).toHaveBeenCalledTimes(1);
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
    // No move → NO destructive pool/campaign/warmup teardown either.
    expect(txMock.editTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.editTask.findMany).not.toHaveBeenCalled();
    expect(txMock.campaign.updateMany).not.toHaveBeenCalled();
    expect(txMock.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.warmupTask.deleteMany).not.toHaveBeenCalled();
  });

  it("FIRST assignment (null → org) runs NO old-org teardown (no old org to tear down)", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      plan: "ULTRA",
      role: "CREATOR",
      brandId: null,
    });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // orgChanged is true (null → brand-1), so the membership/VA/editor delete
    // still runs (harmless no-op matches), but there is NO real old org — the
    // pool/campaign/warmup teardown is guarded on `creator.brandId` and skipped.
    expect(txMock.editTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.editTask.findMany).not.toHaveBeenCalled();
    expect(txMock.campaign.updateMany).not.toHaveBeenCalled();
    expect(txMock.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    // The new membership is still established.
    expect(txMock.brandMembership.upsert).toHaveBeenCalled();
  });
});

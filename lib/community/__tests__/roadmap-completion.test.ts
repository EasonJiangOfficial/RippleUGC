import { describe, it, expect, vi, beforeEach } from "vitest";

const { txMock, prismaMock } = vi.hoisted(() => {
  const txMock = {
    roadmapStep: { findUnique: vi.fn(), count: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn(), count: vi.fn() },
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    emailOutbox: { findUnique: vi.fn(), create: vi.fn() },
  };
  return {
    txMock,
    prismaMock: { $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)) },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { recordRoadmapCompletion } from "@/lib/community/roadmap-completion";

const NOW = new Date("2026-06-20T00:00:00.000Z");
const ISO = NOW.toISOString();

/** All messageKeys passed to emailOutbox.create, mapped to their recipient. */
function enqueued(): { key: string; to: string }[] {
  return txMock.emailOutbox.create.mock.calls.map((c) => ({
    key: c[0].data.messageKey as string,
    to: c[0].data.to as string,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  // Defaults: published roadmap, not yet completed, member + owner, no team opt-ins.
  txMock.roadmapStep.findUnique.mockResolvedValue({
    id: "step1",
    title: "Post your first video",
    roadmapId: "rm1",
    roadmap: { brandId: "brand1", published: true },
  });
  txMock.roadmapStepProgress.findUnique.mockResolvedValue(null); // not done
  txMock.roadmapStepProgress.upsert.mockResolvedValue({});
  txMock.roadmapStep.count.mockResolvedValue(3);
  txMock.roadmapStepProgress.count.mockResolvedValue(1); // 1 of 3 → not 100%
  txMock.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
    if (where.id === "member1") return Promise.resolve({ email: "Member@X.com", name: "Alice Lee" });
    if (where.id === "brand1") return Promise.resolve({ email: "owner@x.com", name: "Coach", brandName: "Cool Community" });
    return Promise.resolve(null);
  });
  txMock.brandTeamMember.findMany.mockResolvedValue([]); // no opted-in team members
  txMock.emailOutbox.findUnique.mockResolvedValue(null); // not deduped
  txMock.emailOutbox.create.mockResolvedValue({ id: "ob1" });
});

describe("recordRoadmapCompletion", () => {
  it("is a no-op (no write, no email) when already completed — WRITE-ONCE", async () => {
    txMock.roadmapStepProgress.findUnique.mockResolvedValue({ completedAt: new Date("2026-06-10") });
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: false, is100: false });
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
    expect(txMock.emailOutbox.create).not.toHaveBeenCalled();
  });

  it("is a no-op for an UNPUBLISHED roadmap", async () => {
    txMock.roadmapStep.findUnique.mockResolvedValue({
      id: "step1", title: "x", roadmapId: "rm1",
      roadmap: { brandId: "brand1", published: false },
    });
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r.newlyCompleted).toBe(false);
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
    expect(txMock.emailOutbox.create).not.toHaveBeenCalled();
  });

  it("on a NEW completion, sets completedAt and enqueues the client + owner per-step emails (recipient-suffixed keys)", async () => {
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: false });
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledOnce();

    const keys = enqueued();
    expect(keys).toHaveLength(2); // client + owner; no team opt-ins
    // recipient-suffixed (the outbox messageKey is globally unique) + normalized.
    expect(keys).toContainEqual({ key: `roadmap-step-done:step1:member1:${ISO}:member@x.com`, to: "Member@X.com" });
    expect(keys).toContainEqual({ key: `roadmap-step-done:step1:member1:${ISO}:owner@x.com`, to: "owner@x.com" });
  });

  it("on the LAST step, ALSO enqueues the 100% celebration (client + owner)", async () => {
    txMock.roadmapStepProgress.count.mockResolvedValue(3); // 3 of 3 → 100%
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: true });

    const keys = enqueued().map((k) => k.key);
    expect(keys).toContain(`roadmap-step-done:step1:member1:${ISO}:member@x.com`);
    expect(keys).toContain(`roadmap-step-done:step1:member1:${ISO}:owner@x.com`);
    expect(keys).toContain(`roadmap-complete:brand1:member1:${ISO}:member@x.com`);
    expect(keys).toContain(`roadmap-complete:brand1:member1:${ISO}:owner@x.com`);
    expect(keys).toHaveLength(4);
  });

  it("notifies opted-in team members too (owner always + roadmapAlertsEnabled team)", async () => {
    txMock.brandTeamMember.findMany.mockResolvedValue([
      { user: { email: "coach2@x.com" } },
    ]);
    await recordRoadmapCompletion("step1", "member1", NOW);
    const managers = enqueued().filter((k) => k.key.startsWith("roadmap-step-done") && k.to !== "Member@X.com");
    expect(managers.map((m) => m.to).sort()).toEqual(["coach2@x.com", "owner@x.com"]);
  });

  it("skips a manager email already enqueued (dedup on messageKey)", async () => {
    txMock.emailOutbox.findUnique.mockImplementation(({ where }: { where: { messageKey: string } }) =>
      Promise.resolve(where.messageKey.endsWith(":owner@x.com") ? { id: "existing" } : null),
    );
    await recordRoadmapCompletion("step1", "member1", NOW);
    // owner's row already existed → not re-created; only the client row is created.
    expect(enqueued().map((k) => k.to)).toEqual(["Member@X.com"]);
  });
});

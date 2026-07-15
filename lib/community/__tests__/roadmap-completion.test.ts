import { describe, it, expect, vi, beforeEach } from "vitest";

const { txMock, prismaMock } = vi.hoisted(() => {
  const txMock = {
    roadmapStep: { findUnique: vi.fn(), count: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn(), count: vi.fn() },
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    brandMembership: { updateMany: vi.fn() },
    emailOutbox: { createMany: vi.fn() },
  };
  return {
    txMock,
    prismaMock: { $transaction: vi.fn((cb: (tx: typeof txMock) => unknown) => cb(txMock)) },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { recordRoadmapCompletion } from "@/lib/community/roadmap-completion";

const NOW = new Date("2026-06-20T00:00:00.000Z");

/** All outbox rows inserted across every createMany call, as {key, to}. */
function enqueued(): { key: string; to: string }[] {
  return txMock.emailOutbox.createMany.mock.calls.flatMap((c) =>
    (c[0].data as { messageKey: string; to: string }[]).map((d) => ({ key: d.messageKey, to: d.to })),
  );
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
    // roadmapEnabled: true — Roadmap master toggle (Settings → Features) is
    // ON by default so every existing test keeps its current (emails-fire)
    // behavior; the dedicated describe block below flips it off.
    if (where.id === "brand1") return Promise.resolve({ email: "owner@x.com", name: "Coach", brandName: "Cool Community", roadmapEnabled: true });
    return Promise.resolve(null);
  });
  txMock.brandTeamMember.findMany.mockResolvedValue([]); // no opted-in team members
  txMock.brandMembership.updateMany.mockResolvedValue({ count: 0 });
  txMock.emailOutbox.createMany.mockResolvedValue({ count: 0 });
});

describe("recordRoadmapCompletion", () => {
  it("is a no-op (no write, no email) when already completed — WRITE-ONCE", async () => {
    txMock.roadmapStepProgress.findUnique.mockResolvedValue({ completedAt: new Date("2026-06-10") });
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: false, is100: false });
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
    expect(txMock.emailOutbox.createMany).not.toHaveBeenCalled();
  });

  it("clears the member's roadmapInactiveAlertedAt on any progress (sweep can re-alert later)", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand1", creatorId: "member1", roadmapInactiveAlertedAt: { not: null } },
      data: { roadmapInactiveAlertedAt: null },
    });
  });

  it("does NOT clear the inactive stamp on a write-once no-op (already completed)", async () => {
    txMock.roadmapStepProgress.findUnique.mockResolvedValue({ completedAt: new Date("2026-06-10") });
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("clears the inactive stamp even for a DRAFT roadmap (progress is progress)", async () => {
    txMock.roadmapStep.findUnique.mockResolvedValue({
      id: "step1", title: "x", roadmapId: "rm1",
      roadmap: { brandId: "brand1", published: false },
    });
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.brandMembership.updateMany).toHaveBeenCalledOnce();
  });

  it("on an UNPUBLISHED roadmap, still RECORDS progress (preserved for publish) but sends NO email", async () => {
    txMock.roadmapStep.findUnique.mockResolvedValue({
      id: "step1", title: "x", roadmapId: "rm1",
      roadmap: { brandId: "brand1", published: false },
    });
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: false });
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledOnce(); // progress preserved
    expect(txMock.emailOutbox.createMany).not.toHaveBeenCalled(); // but no emails for a draft
  });

  it("on a NEW completion, sets completedAt and enqueues the client + owner per-step emails (stable recipient-suffixed keys)", async () => {
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: false });
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledOnce();

    const keys = enqueued();
    expect(keys).toHaveLength(2); // client + owner; no team opt-ins
    // Stable (no completedAt iso) + recipient-suffixed (the outbox messageKey is
    // globally unique) + normalized → a recipient is notified at most once per step.
    expect(keys).toContainEqual({ key: `roadmap-step-done:step1:member1:member@x.com`, to: "Member@X.com" });
    expect(keys).toContainEqual({ key: `roadmap-step-done:step1:member1:owner@x.com`, to: "owner@x.com" });
  });

  it("inserts the outbox rows in ONE createMany with skipDuplicates (atomic, race-safe ON CONFLICT DO NOTHING)", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.emailOutbox.createMany).toHaveBeenCalledOnce();
    expect(txMock.emailOutbox.createMany.mock.calls[0][0]).toMatchObject({ skipDuplicates: true });
    // Done in the SAME transaction as the progress write — not a post-commit step.
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
  });

  it("on the LAST step, ALSO enqueues the 100% celebration (client + owner)", async () => {
    txMock.roadmapStepProgress.count.mockResolvedValue(3); // 3 of 3 → 100%
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: true });

    const keys = enqueued().map((k) => k.key);
    expect(keys).toContain(`roadmap-step-done:step1:member1:member@x.com`);
    expect(keys).toContain(`roadmap-step-done:step1:member1:owner@x.com`);
    expect(keys).toContain(`roadmap-complete:brand1:member1:member@x.com`);
    expect(keys).toContain(`roadmap-complete:brand1:member1:owner@x.com`);
    expect(keys).toHaveLength(4);
  });

  it("notifies opted-in team members too (owner always + roadmapAlertsEnabled team)", async () => {
    txMock.brandTeamMember.findMany.mockResolvedValue([
      { user: { email: "coach2@x.com", name: "Coach Two" } },
    ]);
    await recordRoadmapCompletion("step1", "member1", NOW);
    const managers = enqueued().filter((k) => k.key.startsWith("roadmap-step-done") && k.to !== "Member@X.com");
    expect(managers.map((m) => m.to).sort()).toEqual(["coach2@x.com", "owner@x.com"]);
  });

  it("dedups owner against an opted-in team member with the same email (one manager email)", async () => {
    txMock.brandTeamMember.findMany.mockResolvedValue([
      { user: { email: "Owner@X.com", name: "Coach" } }, // same person, different case
    ]);
    await recordRoadmapCompletion("step1", "member1", NOW);
    const managerKeys = enqueued()
      .filter((k) => k.key.startsWith("roadmap-step-done") && k.to !== "Member@X.com")
      .map((k) => k.key);
    expect(managerKeys).toEqual([`roadmap-step-done:step1:member1:owner@x.com`]); // deduped
  });

  it("a member who is also a manager gets the CLIENT copy, not a duplicate manager copy", async () => {
    // The completing member's email is also an opted-in team member.
    txMock.brandTeamMember.findMany.mockResolvedValue([
      { user: { email: "member@x.com", name: "Alice Lee" } },
    ]);
    await recordRoadmapCompletion("step1", "member1", NOW);
    // owner + member's two roles collapse: owner row + ONE member row (client wins).
    const rows = enqueued().filter((k) => k.key.startsWith("roadmap-step-done"));
    const memberRows = rows.filter((r) => r.key.endsWith(":member@x.com"));
    expect(memberRows).toHaveLength(1);
  });
});

describe("recordRoadmapCompletion — roadmapEnabled master toggle (Settings → Features)", () => {
  beforeEach(() => {
    // Same fixture as the top-level beforeEach, but the org's Roadmap
    // feature is OFF.
    txMock.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
      if (where.id === "member1") return Promise.resolve({ email: "Member@X.com", name: "Alice Lee" });
      if (where.id === "brand1") return Promise.resolve({ email: "owner@x.com", name: "Coach", brandName: "Cool Community", roadmapEnabled: false });
      return Promise.resolve(null);
    });
  });

  it("STILL records the RoadmapStepProgress write (reversible, no data loss) even though Roadmap is disabled", async () => {
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: false });
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledWith({
      where: { stepId_userId: { stepId: "step1", userId: "member1" } },
      update: { completedAt: NOW },
      create: { stepId: "step1", userId: "member1", completedAt: NOW },
    });
  });

  it("SUPPRESSES the notification/email side effects when roadmapEnabled is false, even on a published roadmap", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.emailOutbox.createMany).not.toHaveBeenCalled();
    expect(enqueued()).toHaveLength(0);
  });

  it("also suppresses the 100% celebration email when disabled", async () => {
    txMock.roadmapStepProgress.count.mockResolvedValue(3); // would be 100% if enabled
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: true, is100: false }); // is100 not even computed
    expect(txMock.emailOutbox.createMany).not.toHaveBeenCalled();
  });

  it("still clears roadmapInactiveAlertedAt (progress-driven, unrelated to the notify gate)", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand1", creatorId: "member1", roadmapInactiveAlertedAt: { not: null } },
      data: { roadmapInactiveAlertedAt: null },
    });
  });
});

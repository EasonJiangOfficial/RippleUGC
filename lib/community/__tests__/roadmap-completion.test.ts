import { describe, it, expect, vi, beforeEach } from "vitest";

const { txMock, prismaMock } = vi.hoisted(() => {
  const txMock = {
    roadmapStep: { findUnique: vi.fn(), count: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn(), count: vi.fn() },
    roadmapStepFieldResponse: { upsert: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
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

import { recordRoadmapCompletion, RoadmapFieldValidationError } from "@/lib/community/roadmap-completion";

const NOW = new Date("2026-06-20T00:00:00.000Z");

/** All outbox rows inserted across every createMany call, as {key, to}. */
function enqueued(): { key: string; to: string }[] {
  return txMock.emailOutbox.createMany.mock.calls.flatMap((c) =>
    (c[0].data as { messageKey: string; to: string }[]).map((d) => ({ key: d.messageKey, to: d.to })),
  );
}

/**
 * Only the AUTO-FILL mapping calls to `brandMembership.updateMany`
 * (portfolioUrl/phone) — filters out the UNCONDITIONAL
 * `roadmapInactiveAlertedAt` clear a few lines below the mapping loop in the
 * source, which also goes through `brandMembership.updateMany` and fires on
 * EVERY completion regardless of whether any field mapped. Without this
 * filter, "no mapping write happened" can't be expressed as "not called at
 * all" any more — updateMany is always called at least once.
 */
function mappingCalls() {
  return txMock.brandMembership.updateMany.mock.calls.filter(
    ([arg]) => "portfolioUrl" in arg.data || "phone" in arg.data,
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
    fields: [], // most tests have no input fields on the step
  });
  txMock.roadmapStepProgress.findUnique.mockResolvedValue(null); // not done
  txMock.roadmapStepProgress.upsert.mockResolvedValue({});
  txMock.roadmapStepFieldResponse.upsert.mockResolvedValue({});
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
  // brandMembership auto-fill (PORTFOLIO_URL/PHONE) now goes through
  // updateMany too, not update — see roadmap-completion.ts's comment on that
  // change (a Ripple editor has no BrandMembership row to `.update()`).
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
      fields: [],
    });
    await recordRoadmapCompletion("step1", "member1", NOW);
    expect(txMock.brandMembership.updateMany).toHaveBeenCalledOnce();
  });

  it("on an UNPUBLISHED roadmap, still RECORDS progress (preserved for publish) but sends NO email", async () => {
    txMock.roadmapStep.findUnique.mockResolvedValue({
      id: "step1", title: "x", roadmapId: "rm1",
      roadmap: { brandId: "brand1", published: false },
      fields: [],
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
      update: { completedAt: NOW, completedByUserId: null },
      create: { stepId: "step1", userId: "member1", completedAt: NOW, completedByUserId: null },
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

describe("recordRoadmapCompletion — step INPUT FIELDS (required-field gate + auto-fill mapping)", () => {
  const urlField = { id: "f1", type: "URL", required: true, mapping: "PORTFOLIO_URL" };
  const phoneField = { id: "f2", type: "PHONE", required: false, mapping: "PHONE" };
  const emailField = { id: "f3", type: "EMAIL", required: false, mapping: "NONE" };

  function stepWithFields(fields: typeof urlField[]) {
    txMock.roadmapStep.findUnique.mockResolvedValue({
      id: "step1",
      title: "Post your first video",
      roadmapId: "rm1",
      roadmap: { brandId: "brand1", published: true },
      fields,
    });
  }

  it("REQUIRED-FIELD GATE: rejects (RoadmapFieldValidationError) when a required field is missing — NO writes at all", async () => {
    stepWithFields([urlField]);
    await expect(recordRoadmapCompletion("step1", "member1", NOW, [])).rejects.toBeInstanceOf(
      RoadmapFieldValidationError,
    );
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
    expect(txMock.roadmapStepFieldResponse.upsert).not.toHaveBeenCalled();
    expect(mappingCalls()).toHaveLength(0);
  });

  it("REQUIRED-FIELD GATE: rejects when the required value is present but empty", async () => {
    stepWithFields([urlField]);
    await expect(
      recordRoadmapCompletion("step1", "member1", NOW, [{ fieldId: "f1", value: "   " }]),
    ).rejects.toBeInstanceOf(RoadmapFieldValidationError);
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("REQUIRED-FIELD GATE: rejects when the required value fails type validation (javascript: URL)", async () => {
    stepWithFields([urlField]);
    try {
      await recordRoadmapCompletion("step1", "member1", NOW, [
        { fieldId: "f1", value: "javascript:alert(1)" },
      ]);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(RoadmapFieldValidationError);
      expect((err as InstanceType<typeof RoadmapFieldValidationError>).fieldErrors).toEqual({
        f1: expect.any(String),
      });
    }
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
  });

  it("CROSS-TENANT / CROSS-STEP: a fieldId not belonging to THIS step is rejected — no writes", async () => {
    stepWithFields([urlField]);
    try {
      await recordRoadmapCompletion("step1", "member1", NOW, [
        { fieldId: "f1", value: "https://x.com/p" },
        { fieldId: "not-this-steps-field", value: "hax" },
      ]);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(RoadmapFieldValidationError);
      expect((err as InstanceType<typeof RoadmapFieldValidationError>).fieldErrors).toEqual({
        "not-this-steps-field": "Field does not belong to this step",
      });
    }
    expect(txMock.roadmapStepProgress.upsert).not.toHaveBeenCalled();
    expect(mappingCalls()).toHaveLength(0);
  });

  it("on success: writes the progress AND upserts the field response, keyed on [fieldId, userId] (idempotent)", async () => {
    stepWithFields([urlField]);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f1", value: "https://x.com/p" },
    ]);
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledOnce();
    expect(txMock.roadmapStepFieldResponse.upsert).toHaveBeenCalledWith({
      where: { fieldId_userId: { fieldId: "f1", userId: "member1" } },
      update: { value: "https://x.com/p" },
      create: { fieldId: "f1", userId: "member1", value: "https://x.com/p" },
    });
  });

  it("AUTO-FILL: PORTFOLIO_URL mapping writes exactly BrandMembership[brandId_creatorId] with the submitted value (OVERWRITE semantics)", async () => {
    stepWithFields([urlField]);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f1", value: "https://x.com/portfolio" },
    ]);
    expect(txMock.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand1", creatorId: "member1" },
      data: { portfolioUrl: "https://x.com/portfolio" },
    });
  });

  it("AUTO-FILL: PHONE mapping writes BrandMembership.phone the same way", async () => {
    stepWithFields([phoneField]);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f2", value: "+1 555 000 1234" },
    ]);
    expect(txMock.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand1", creatorId: "member1" },
      data: { phone: "+1 555 000 1234" },
    });
  });

  it("EMAIL field NEVER triggers ANY User update — mapping=NONE is collect-only, no write path exists for it", async () => {
    stepWithFields([emailField]);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f3", value: "creator@example.com" },
    ]);
    // The field response IS persisted...
    expect(txMock.roadmapStepFieldResponse.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { value: "creator@example.com" } }),
    );
    // ...but User.update / User.email is NEVER touched, by this or ANY other
    // field in this test file — the strongest form of the assertion.
    expect(txMock.user.update).not.toHaveBeenCalled();
    expect(mappingCalls()).toHaveLength(0);
  });

  it("an optional field with mapping=NONE writes NO BrandMembership update even when a value is submitted", async () => {
    stepWithFields([emailField]);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f3", value: "creator@example.com" },
    ]);
    expect(mappingCalls()).toHaveLength(0);
  });

  it("an optional field left BLANK is skipped entirely — no response write, no mapping write", async () => {
    stepWithFields([phoneField]); // optional, mapping=PHONE
    await recordRoadmapCompletion("step1", "member1", NOW, []);
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledOnce(); // completion still succeeds
    expect(txMock.roadmapStepFieldResponse.upsert).not.toHaveBeenCalled();
    expect(mappingCalls()).toHaveLength(0);
  });

  it("OVERWRITE semantics on RE-CHECK: uncheck (completedAt cleared) then re-check re-applies the mapping with the NEW value", async () => {
    stepWithFields([urlField]);
    // First completion.
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f1", value: "https://old.com/portfolio" },
    ]);
    expect(mappingCalls().at(-1)).toEqual([
      {
        where: { brandId: "brand1", creatorId: "member1" },
        data: { portfolioUrl: "https://old.com/portfolio" },
      },
    ]);

    // Simulate an uncheck: completedAt cleared, so the write-once guard lets
    // a second completion proceed.
    txMock.roadmapStepProgress.findUnique.mockResolvedValue(null);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f1", value: "https://new.com/portfolio" },
    ]);
    expect(mappingCalls().at(-1)).toEqual([
      {
        where: { brandId: "brand1", creatorId: "member1" },
        data: { portfolioUrl: "https://new.com/portfolio" },
      },
    ]);
  });

  it("WRITE-ONCE still applies to fields: a second completion call WHILE STILL COMPLETE is a total no-op (no response upsert, no mapping re-apply)", async () => {
    stepWithFields([urlField]);
    txMock.roadmapStepProgress.findUnique.mockResolvedValue({ completedAt: new Date("2026-06-10") });
    const r = await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f1", value: "https://new.com/portfolio" },
    ]);
    expect(r).toEqual({ newlyCompleted: false, is100: false });
    expect(txMock.roadmapStepFieldResponse.upsert).not.toHaveBeenCalled();
    expect(mappingCalls()).toHaveLength(0);
  });

  it("MUTATION-TARGET (auto-fill where-clause): updateMany's where clause is EXACTLY {brandId, creatorId} — a compound filter, not a unique-key update that would throw for a memberless row (e.g. a Ripple editor)", async () => {
    stepWithFields([urlField]);
    await recordRoadmapCompletion("step1", "member1", NOW, [
      { fieldId: "f1", value: "https://x.com/p" },
    ]);
    const call = mappingCalls()[0]![0];
    expect(call.where).toEqual({ brandId: "brand1", creatorId: "member1" });
    expect(call.where).not.toHaveProperty("brandId_creatorId");
  });

  it("EDITOR ROADMAP: a mapped field completes cleanly for a member with NO BrandMembership row at all (a Ripple editor on the platform org)", async () => {
    // A real BrandMembership .update() on a missing unique key throws P2025
    // and would 500 the whole completion — that's exactly the bug updateMany
    // was chosen to avoid. Simulate the real client's behavior for a filter
    // that matches zero rows: 0 rows affected, no throw.
    txMock.brandMembership.updateMany.mockResolvedValue({ count: 0 });
    stepWithFields([urlField]);
    const r = await recordRoadmapCompletion("step1", "editor-1", NOW, [
      { fieldId: "f1", value: "https://x.com/portfolio" },
    ]);
    expect(r.newlyCompleted).toBe(true);
    expect(mappingCalls()).toContainEqual([
      {
        where: { brandId: "brand1", creatorId: "editor-1" },
        data: { portfolioUrl: "https://x.com/portfolio" },
      },
    ]);
  });

  it("skipFieldGate: a leader can complete a required-field step without answers", async () => {
    stepWithFields([urlField]);
    const r = await recordRoadmapCompletion("step1", "member1", NOW, [], null, { skipFieldGate: true });
    expect(r).toEqual({ newlyCompleted: true, is100: false });
    expect(txMock.roadmapStepProgress.upsert).toHaveBeenCalledOnce();
    expect(txMock.roadmapStepFieldResponse.upsert).not.toHaveBeenCalled();
  });
});

// ─── Leader-driven completion must NOT masquerade as the member's own ───────
// (Codex stop-gate finding: "sends false completion emails" — the member and
// the team were told the CREATOR finished something they did not do.)
describe("leader-driven completion attribution — notifications must not lie about who acted", () => {
  beforeEach(() => {
    txMock.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
      if (where.id === "member1") return Promise.resolve({ email: "Member@X.com", name: "Alice Lee" });
      if (where.id === "brand1")
        return Promise.resolve({
          email: "owner@x.com",
          name: "Coach",
          brandName: "Cool Community",
          roadmapEnabled: true,
        });
      if (where.id === "leader-1") return Promise.resolve({ name: "Coach Sam" });
      return Promise.resolve(null);
    });
  });

  function outboxRowTo(to: string) {
    return txMock.emailOutbox.createMany.mock.calls
      .flatMap((c) => c[0].data as { to: string; subject: string; htmlBody: string }[])
      .find((r) => r.to === to);
  }

  it("does NOT send the member the self-congratulation copy when a LEADER completed the step, and names the leader instead", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW, [], "leader-1");
    const memberRow = outboxRowTo("Member@X.com");
    expect(memberRow).toBeDefined();
    // "Done: <title>" / "you just completed" is the SELF-completion copy —
    // must not appear when a leader did it.
    expect(memberRow!.subject).not.toMatch(/^Done:/);
    expect(memberRow!.htmlBody).not.toMatch(/you just completed/i);
    // Every template in this file greets by FIRST name (firstName()) — "Coach
    // Sam" → "Coach", same convention as memberName "Alice Lee" → "Alice".
    expect(memberRow!.htmlBody).toContain("Coach");
    expect(memberRow!.htmlBody).toContain("marked a step complete for you");
  });

  it("tells the TEAM who actually acted, not that the member self-completed", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW, [], "leader-1");
    const managerRow = outboxRowTo("owner@x.com");
    expect(managerRow).toBeDefined();
    expect(managerRow!.htmlBody).not.toMatch(/just completed a roadmap step/i);
    expect(managerRow!.htmlBody).toContain("marked a roadmap step complete for");
    expect(managerRow!.htmlBody).toContain("Coach"); // firstName("Coach Sam")
  });

  it("a genuine SELF-completion (completedByUserId omitted) is UNCHANGED — the self-congratulation copy still fires", async () => {
    await recordRoadmapCompletion("step1", "member1", NOW);
    const memberRow = outboxRowTo("Member@X.com");
    expect(memberRow!.subject).toBe("Done: Post your first video");
    expect(memberRow!.htmlBody).toMatch(/you just completed/i);
    const managerRow = outboxRowTo("owner@x.com");
    expect(managerRow!.htmlBody).toMatch(/just completed a roadmap step/i);
  });

});

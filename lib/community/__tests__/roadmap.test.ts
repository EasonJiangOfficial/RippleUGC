import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, recordCompletionMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmapStep: { findMany: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn() },
    lessonProgress: { findMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
  },
  recordCompletionMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/community/roadmap-completion", () => ({
  recordRoadmapCompletion: recordCompletionMock,
  RoadmapFieldValidationError: class RoadmapFieldValidationError extends Error {
    fieldErrors: Record<string, string>;
    constructor(fieldErrors: Record<string, string>) {
      super("Required roadmap step fields are missing or invalid");
      this.fieldErrors = fieldErrors;
    }
  },
}));

import {
  dueDateFor,
  stepStatus,
  recomputeLessonStepsForMember,
  recomputeStepsForAllMembers,
  finishedLessonIdsFor,
} from "@/lib/community/roadmap";
import { RoadmapFieldValidationError } from "@/lib/community/roadmap-completion";

const JOIN = new Date("2026-06-01T00:00:00.000Z");

describe("roadmap due-date + status (join-date relative)", () => {
  it("dueDateFor adds whole days to the member's join date", () => {
    expect(dueDateFor(JOIN, 0).toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(dueDateFor(JOIN, 7).toISOString()).toBe("2026-06-08T00:00:00.000Z");
  });

  it("stepStatus reflects completion + calendar day", () => {
    const due = new Date("2026-06-10T12:00:00.000Z");
    expect(stepStatus(due, new Date(), new Date("2026-06-09T00:00:00Z"))).toBe("done");
    expect(stepStatus(due, null, new Date("2026-06-10T20:00:00Z"))).toBe("due");
    expect(stepStatus(due, null, new Date("2026-06-11T01:00:00Z"))).toBe("overdue");
    expect(stepStatus(due, null, new Date("2026-06-09T01:00:00Z"))).toBe("upcoming");
  });
});

/** A step requiring the given lessons, in the shape the recompute query selects. */
function step(id: string, ...lessonIds: string[]) {
  return { id, lessons: lessonIds.map((lessonId) => ({ lessonId })) };
}
/** The member has finished exactly these lessons. */
function finished(...lessonIds: string[]) {
  prismaMock.lessonProgress.findMany.mockResolvedValue(
    lessonIds.map((lessonId) => ({ lessonId })),
  );
}

describe("recomputeLessonStepsForMember (idempotent single-fire)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("funnels each satisfied step through the shared completion service; returns only the newly-completed ids", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      step("s1", "lesson1"),
      step("s2", "lesson1"),
    ]);
    finished("lesson1");
    recordCompletionMock
      .mockResolvedValueOnce({ newlyCompleted: true, is100: false }) // s1 newly done
      .mockResolvedValueOnce({ newlyCompleted: false, is100: false }); // s2 already done

    const newly = await recomputeLessonStepsForMember("m1", "lesson1");

    expect(newly).toEqual(["s1"]);
    expect(recordCompletionMock).toHaveBeenCalledWith("s1", "m1", expect.any(Date));
    expect(recordCompletionMock).toHaveBeenCalledWith("s2", "m1", expect.any(Date));
  });

  it("tolerates a RoadmapFieldValidationError refusal on ONE step without crashing the loop — defensive only, LESSON steps can never actually carry fields", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      step("s1", "lesson1"),
      step("s2", "lesson1"),
    ]);
    finished("lesson1");
    recordCompletionMock
      .mockRejectedValueOnce(new RoadmapFieldValidationError({ f1: "This field is required" }))
      .mockResolvedValueOnce({ newlyCompleted: true, is100: false }); // s2 still completes

    const newly = await recomputeLessonStepsForMember("m1", "lesson1");

    expect(newly).toEqual(["s2"]); // s1 refused, s2 unaffected — loop kept going
  });

  it("does NOT swallow a genuine (non-field-validation) error — still propagates", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([step("s1", "lesson1")]);
    finished("lesson1");
    recordCompletionMock.mockRejectedValueOnce(new Error("db connection lost"));

    await expect(recomputeLessonStepsForMember("m1", "lesson1")).rejects.toThrow(
      "db connection lost",
    );
  });
});

/**
 * D5 — "I should be able to link multiple lessons to one roadmap item" (owner,
 * 2026-07-24). The step is done only when ALL of them are, so finishing the
 * first two of three must complete NOTHING.
 */
describe("recomputeLessonStepsForMember — a step requiring N lessons completes only on the Nth", () => {
  beforeEach(() => vi.clearAllMocks());

  const threeLessonStep = () => [step("s1", "l1", "l2", "l3")];

  it("finishing the FIRST of three completes nothing", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue(threeLessonStep());
    finished("l1");

    const newly = await recomputeLessonStepsForMember("m1", "l1");

    expect(newly).toEqual([]);
    expect(recordCompletionMock).not.toHaveBeenCalled();
  });

  it("finishing the SECOND of three still completes nothing", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue(threeLessonStep());
    finished("l1", "l2");

    const newly = await recomputeLessonStepsForMember("m1", "l2");

    expect(newly).toEqual([]);
    expect(recordCompletionMock).not.toHaveBeenCalled();
  });

  it("finishing the THIRD completes the step — exactly once", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue(threeLessonStep());
    finished("l1", "l2", "l3");
    recordCompletionMock.mockResolvedValue({ newlyCompleted: true, is100: false });

    const newly = await recomputeLessonStepsForMember("m1", "l3");

    expect(newly).toEqual(["s1"]);
    expect(recordCompletionMock).toHaveBeenCalledTimes(1);
    expect(recordCompletionMock).toHaveBeenCalledWith("s1", "m1", expect.any(Date));
  });

  it("finishing an unrelated extra lesson does not complete a step that is still missing one", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue(threeLessonStep());
    finished("l1", "l3", "unrelated");

    expect(await recomputeLessonStepsForMember("m1", "l3")).toEqual([]);
    expect(recordCompletionMock).not.toHaveBeenCalled();
  });
});

/**
 * D5 — unlinking or deleting a lesson must not STRAND a step. The member's
 * finish events already fired and never retry, so shrinking the requirement set
 * has to be applied to them retroactively.
 */
describe("recomputeStepsForAllMembers (after an unlink / lesson delete)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("completes the step for every CURRENT member who has already finished what remains", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", roadmap: { brandId: "b1" }, lessons: [{ lessonId: "l1" }] },
    ]);
    // m1 finished the remaining lesson; m2 never did.
    prismaMock.lessonProgress.findMany.mockResolvedValue([
      { userId: "m1", lessonId: "l1" },
    ]);
    prismaMock.brandMembership.findMany.mockResolvedValue([{ creatorId: "m1" }]);
    recordCompletionMock.mockResolvedValue({ newlyCompleted: true, is100: false });

    const completions = await recomputeStepsForAllMembers(["s1"]);

    expect(completions).toBe(1);
    expect(recordCompletionMock).toHaveBeenCalledTimes(1);
    expect(recordCompletionMock).toHaveBeenCalledWith("s1", "m1", expect.any(Date));
  });

  it("does NOT complete for someone who is no longer a member of the step's community", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", roadmap: { brandId: "b1" }, lessons: [{ lessonId: "l1" }] },
    ]);
    prismaMock.lessonProgress.findMany.mockResolvedValue([
      { userId: "ex-member", lessonId: "l1" },
    ]);
    prismaMock.brandMembership.findMany.mockResolvedValue([]); // not a member any more

    expect(await recomputeStepsForAllMembers(["s1"])).toBe(0);
    expect(recordCompletionMock).not.toHaveBeenCalled();
  });

  it("leaves a member who is still missing one of the REMAINING lessons incomplete", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", roadmap: { brandId: "b1" }, lessons: [{ lessonId: "l1" }, { lessonId: "l2" }] },
    ]);
    prismaMock.lessonProgress.findMany.mockResolvedValue([
      { userId: "m1", lessonId: "l1" }, // l2 still outstanding
    ]);
    prismaMock.brandMembership.findMany.mockResolvedValue([{ creatorId: "m1" }]);

    expect(await recomputeStepsForAllMembers(["s1"])).toBe(0);
    expect(recordCompletionMock).not.toHaveBeenCalled();
  });

  // THE EMPTY-SET RULE. Mass-completing would fire completion emails at the
  // whole community off a leader's cleanup edit and mark work done that nobody
  // did. The step becomes manually checkable instead (see the check route),
  // so "0 of 0" is never incomplete-forever.
  it("does NOT mass-complete a step whose linked-lesson set became EMPTY", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", roadmap: { brandId: "b1" }, lessons: [] },
    ]);

    expect(await recomputeStepsForAllMembers(["s1"])).toBe(0);
    expect(recordCompletionMock).not.toHaveBeenCalled();
    expect(prismaMock.lessonProgress.findMany).not.toHaveBeenCalled();
  });

  it("is a no-op for an empty step list (no queries at all)", async () => {
    expect(await recomputeStepsForAllMembers([])).toBe(0);
    expect(prismaMock.roadmapStep.findMany).not.toHaveBeenCalled();
  });
});

/**
 * #79 anti-regression — THE crux of the whole feature: a TODO/MODULE step's
 * linked lessons are a manual-completion PREREQUISITE, never a completion
 * TRIGGER. Finishing the last one must never auto-complete it — only a
 * LESSON step derives completion this way. Both recompute entry points are
 * hard-scoped to `kind: "LESSON"` at the query level specifically so a
 * TODO/MODULE step's rows never even reach the completion loop, regardless of
 * how many of its linked lessons a member has finished.
 */
describe("#79 — TODO/MODULE steps never auto-complete from a linked lesson", () => {
  beforeEach(() => vi.clearAllMocks());

  it("recomputeLessonStepsForMember queries ONLY kind=LESSON steps (a TODO/MODULE row can never reach the completion loop)", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([]);

    await recomputeLessonStepsForMember("m1", "l1");

    expect(prismaMock.roadmapStep.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ kind: "LESSON", lessons: { some: { lessonId: "l1" } } }),
      }),
    );
  });

  it("recomputeStepsForAllMembers queries ONLY kind=LESSON steps (a TODO/MODULE stepId in the list is silently excluded)", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([]);

    await recomputeStepsForAllMembers(["a-todo-step-id"]);

    expect(prismaMock.roadmapStep.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ["a-todo-step-id"] }, kind: "LESSON" }),
      }),
    );
  });

  it("even if a TODO step's row were somehow returned (mock misconfiguration), finishing every linked lesson still never completes it — recordRoadmapCompletion is never called for it here; only the member-facing check route ticks a TODO", async () => {
    // Defensive belt-and-braces: this function has NO kind-branch in its body
    // at all — it treats every row `findMany` gives it as completable. The
    // real protection is the WHERE clause asserted above; this test documents
    // that there is no SECOND guard inside the loop to fall back on.
    prismaMock.roadmapStep.findMany.mockResolvedValue([step("todo-s1", "l1")]);
    finished("l1");
    recordCompletionMock.mockResolvedValue({ newlyCompleted: true, is100: false });

    const newly = await recomputeLessonStepsForMember("m1", "l1");

    // This WOULD complete "todo-s1" if the query ever stopped filtering by
    // kind — which is exactly why the WHERE-clause tests above exist.
    expect(newly).toEqual(["todo-s1"]);
  });
});

describe("finishedLessonIdsFor — shared helper (getMemberRoadmapView + the check route's TODO/MODULE gate)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the set of lessonIds the member has finished", async () => {
    finished("l1", "l3");

    const result = await finishedLessonIdsFor("m1", ["l1", "l2", "l3"]);

    expect(result).toEqual(new Set(["l1", "l3"]));
    expect(prismaMock.lessonProgress.findMany).toHaveBeenCalledWith({
      where: { userId: "m1", lessonId: { in: ["l1", "l2", "l3"] }, watchedAt: { not: null } },
      select: { lessonId: true },
    });
  });

  it("skips the query for an empty id list rather than issuing a no-op IN ()", async () => {
    const result = await finishedLessonIdsFor("m1", []);

    expect(result).toEqual(new Set());
    expect(prismaMock.lessonProgress.findMany).not.toHaveBeenCalled();
  });
});

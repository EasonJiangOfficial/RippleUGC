import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, recordCompletionMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmapStep: { findMany: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn() },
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
  autoCompleteLessonStepsForMember,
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

describe("autoCompleteLessonStepsForMember (idempotent single-fire)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("funnels each linked step through the shared completion service; returns only the newly-completed ids", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);
    recordCompletionMock
      .mockResolvedValueOnce({ newlyCompleted: true, is100: false }) // s1 newly done
      .mockResolvedValueOnce({ newlyCompleted: false, is100: false }); // s2 already done

    const newly = await autoCompleteLessonStepsForMember("m1", "lesson1");

    expect(newly).toEqual(["s1"]);
    expect(recordCompletionMock).toHaveBeenCalledWith("s1", "m1", expect.any(Date));
    expect(recordCompletionMock).toHaveBeenCalledWith("s2", "m1", expect.any(Date));
  });

  it("tolerates a RoadmapFieldValidationError refusal on ONE step without crashing the loop — defensive only, LESSON steps can never actually carry fields", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);
    recordCompletionMock
      .mockRejectedValueOnce(new RoadmapFieldValidationError({ f1: "This field is required" }))
      .mockResolvedValueOnce({ newlyCompleted: true, is100: false }); // s2 still completes

    const newly = await autoCompleteLessonStepsForMember("m1", "lesson1");

    expect(newly).toEqual(["s2"]); // s1 refused, s2 unaffected — loop kept going
  });

  it("does NOT swallow a genuine (non-field-validation) error — still propagates", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([{ id: "s1" }]);
    recordCompletionMock.mockRejectedValueOnce(new Error("db connection lost"));

    await expect(autoCompleteLessonStepsForMember("m1", "lesson1")).rejects.toThrow(
      "db connection lost",
    );
  });
});

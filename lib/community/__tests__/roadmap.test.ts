import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmapStep: { findMany: vi.fn() },
    roadmapStepProgress: { findUnique: vi.fn(), upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  dueDateFor,
  stepStatus,
  weekIndexFor,
  autoCompleteLessonStepsForMember,
} from "@/lib/community/roadmap";

const JOIN = new Date("2026-06-01T00:00:00.000Z");

describe("roadmap due-date + status (join-date relative)", () => {
  it("dueDateFor adds whole days to the member's join date", () => {
    expect(dueDateFor(JOIN, 0).toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(dueDateFor(JOIN, 7).toISOString()).toBe("2026-06-08T00:00:00.000Z");
  });

  it("weekIndexFor groups day offsets into weeks", () => {
    expect(weekIndexFor(0)).toBe(1);
    expect(weekIndexFor(6)).toBe(1);
    expect(weekIndexFor(7)).toBe(2);
    expect(weekIndexFor(13)).toBe(2);
    expect(weekIndexFor(14)).toBe(3);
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

  it("completes not-yet-done linked steps once; skips already-completed", async () => {
    prismaMock.roadmapStep.findMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);
    prismaMock.roadmapStepProgress.findUnique
      .mockResolvedValueOnce(null) // s1 — not done
      .mockResolvedValueOnce({ completedAt: new Date() }); // s2 — already done
    prismaMock.roadmapStepProgress.upsert.mockResolvedValue({});

    const newly = await autoCompleteLessonStepsForMember("m1", "lesson1");

    expect(newly).toEqual(["s1"]);
    expect(prismaMock.roadmapStepProgress.upsert).toHaveBeenCalledTimes(1);
  });
});

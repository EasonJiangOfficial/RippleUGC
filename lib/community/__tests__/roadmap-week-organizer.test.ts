import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmap: { findUnique: vi.fn(), create: vi.fn() },
    roadmapStep: { findMany: vi.fn() },
    roadmapWeek: { findMany: vi.fn(), upsert: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  getMemberRoadmapView,
  setRoadmapWeekTitle,
} from "@/lib/community/roadmap";

const JOIN = new Date("2026-06-01T00:00:00.000Z");

beforeEach(() => vi.clearAllMocks());

describe("getMemberRoadmapView — week-aware due dates + week titles", () => {
  it("derives the due date from the WEEK + within-week day, and attaches the week title", async () => {
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "r1", title: "Onboarding", published: true });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      {
        id: "s1",
        kind: "TODO",
        title: "Post your first video",
        description: null,
        week: 2,
        startDayOffset: null, // single day
        dueDayOffset: 2, // Week 2, day 3
        progress: [],
        lesson: null,
      },
    ]);
    prismaMock.roadmapWeek.findMany.mockResolvedValue([
      { weekNumber: 2, title: "First posts" },
    ]);

    const view = await getMemberRoadmapView("b1", "m1", JOIN, JOIN);
    const step = view!.steps[0];
    expect(step.week).toBe(2);
    expect(step.weekTitle).toBe("First posts");
    // Week 2 day 3 = join + ((2-1)*7 + 2) = join + 9 days → 2026-06-10.
    expect(step.dueDate).toBe("2026-06-10T00:00:00.000Z");
    expect(step.startDate).toBeNull(); // single day → no separate start
  });

  it("emits a start date for a multi-day window within the week", async () => {
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "r1", title: "Onboarding", published: true });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      {
        id: "s1",
        kind: "TODO",
        title: "A",
        description: null,
        week: 2,
        startDayOffset: 0, // Week 2 day 1
        dueDayOffset: 2, // …through Week 2 day 3
        progress: [],
        lesson: null,
      },
    ]);
    prismaMock.roadmapWeek.findMany.mockResolvedValue([]);

    const view = await getMemberRoadmapView("b1", "m1", JOIN, JOIN);
    const step = view!.steps[0];
    expect(step.weekTitle).toBeNull(); // no custom title
    expect(step.startDate).toBe("2026-06-08T00:00:00.000Z"); // join + 7 (Week 2 day 1)
    expect(step.dueDate).toBe("2026-06-10T00:00:00.000Z"); // join + 9 (Week 2 day 3)
  });
});

describe("setRoadmapWeekTitle", () => {
  beforeEach(() => {
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "r1", brandId: "b1" });
  });

  it("upserts a trimmed title keyed on (roadmapId, weekNumber)", async () => {
    await setRoadmapWeekTitle("b1", 2, "  First posts  ");
    expect(prismaMock.roadmapWeek.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { roadmapId_weekNumber: { roadmapId: "r1", weekNumber: 2 } },
        update: { title: "First posts" },
        create: { roadmapId: "r1", weekNumber: 2, title: "First posts" },
      }),
    );
  });

  it("stores null for an empty/whitespace title (clears the label)", async () => {
    await setRoadmapWeekTitle("b1", 3, "   ");
    expect(prismaMock.roadmapWeek.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { title: null } }),
    );
  });
});

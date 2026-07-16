import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmap: { findUnique: vi.fn() },
    roadmapStep: { findMany: vi.fn() },
    roadmapWeek: { findMany: vi.fn() },
    roadmapStepProgress: { findMany: vi.fn() },
    brandMembership: { findFirst: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  getMemberRoadmapProgressForLeader,
  getCommunityRoadmapOverview,
  getMemberRoadmapSummaries,
} from "@/lib/community/roadmap";

const JOIN = new Date("2026-06-01T00:00:00.000Z");
const NOW = new Date("2026-07-21T00:00:00.000Z"); // JOIN + 50 days

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.roadmapWeek.findMany.mockResolvedValue([]); // no custom week titles
  // Roadmap master toggle (Settings → Features) is ON by default — every
  // existing test keeps its current (view-visible) behavior. Tests that also
  // use user.findUnique for the org's brandName/name (getMemberRoadmapSummaries)
  // override this with the SAME fixture object plus those fields, since both
  // reads hit this one mocked function.
  prismaMock.user.findUnique.mockResolvedValue({ roadmapEnabled: true });
});

describe("getMemberRoadmapProgressForLeader (IDOR-guarded single member)", () => {
  it("returns null when the user is NOT a member of this community (IDOR guard)", async () => {
    prismaMock.brandMembership.findFirst.mockResolvedValue(null);
    expect(await getMemberRoadmapProgressForLeader("b1", "stranger")).toBeNull();
    // Must not even look up the roadmap for a non-member.
    expect(prismaMock.roadmap.findUnique).not.toHaveBeenCalled();
  });

  it("computes done / overdue / pct against the member's own join date", async () => {
    prismaMock.brandMembership.findFirst.mockResolvedValue({
      joinedAt: JOIN,
      creator: { name: "Alice" },
    });
    prismaMock.roadmap.findUnique.mockResolvedValue({
      id: "r1",
      title: "Onboarding",
      published: true,
    });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", kind: "TODO", title: "A", description: null, week: 1, startDayOffset: null, dueDayOffset: 0, progress: [{ completedAt: new Date("2026-06-05") }], lesson: null, fields: [] },
      { id: "s2", kind: "TODO", title: "B", description: null, week: 1, startDayOffset: null, dueDayOffset: 2, progress: [], lesson: null, fields: [] }, // due JOIN+2 → overdue at NOW
      { id: "s3", kind: "TODO", title: "C", description: null, week: 15, startDayOffset: null, dueDayOffset: 0, progress: [], lesson: null, fields: [] }, // week 15 → due JOIN+98 → upcoming
    ]);

    const p = await getMemberRoadmapProgressForLeader("b1", "m1", NOW);
    expect(p?.memberName).toBe("Alice");
    expect(p?.total).toBe(3);
    expect(p?.done).toBe(1);
    expect(p?.overdue).toBe(1);
    expect(p?.pct).toBe(33);
  });

  it("returns null for an unpublished roadmap (member sees no draft)", async () => {
    prismaMock.brandMembership.findFirst.mockResolvedValue({ joinedAt: JOIN, creator: { name: "Alice" } });
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "r1", title: "Onboarding", published: false });
    expect(await getMemberRoadmapProgressForLeader("b1", "m1", NOW)).toBeNull();
  });
});

describe("getCommunityRoadmapOverview (aggregate + who's behind)", () => {
  function seedRoadmap(published: boolean) {
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "r1", title: "Onboarding", published });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", title: "A", kind: "TODO", week: 1, dueDayOffset: 0 },
      { id: "s2", title: "B", kind: "TODO", week: 1, dueDayOffset: 2 },
    ]);
    prismaMock.brandMembership.findMany.mockResolvedValue([
      { creatorId: "m1", joinedAt: JOIN, creator: { name: "Alice" } },
      { creatorId: "m2", joinedAt: JOIN, creator: { name: "Bob" } },
    ]);
  }

  it("returns null when the roadmap is unpublished", async () => {
    seedRoadmap(false);
    prismaMock.roadmapStepProgress.findMany.mockResolvedValue([]);
    expect(await getCommunityRoadmapOverview("b1", NOW)).toBeNull();
  });

  it("computes overall %, on-track vs behind, sorted by overdue", async () => {
    seedRoadmap(true);
    // Alice finished both; Bob finished neither (both his steps are overdue at NOW).
    prismaMock.roadmapStepProgress.findMany.mockResolvedValue([
      { stepId: "s1", userId: "m1", completedAt: new Date("2026-06-02") },
      { stepId: "s2", userId: "m1", completedAt: new Date("2026-06-03") },
    ]);

    const ov = await getCommunityRoadmapOverview("b1", NOW);
    expect(ov?.memberCount).toBe(2);
    expect(ov?.stepCount).toBe(2);
    expect(ov?.overallPct).toBe(50); // 2 done cells of 4
    expect(ov?.onTrack).toBe(1);
    expect(ov?.behindCount).toBe(1);
    expect(ov?.behind).toEqual([
      { memberId: "m2", name: "Bob", overdue: 2, pct: 0 },
    ]);
  });
});

describe("getMemberRoadmapSummaries (creator-dashboard card)", () => {
  it("returns [] when the creator is in no community", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([]);
    expect(await getMemberRoadmapSummaries("u1")).toEqual([]);
  });

  it("summarizes the member's roadmap: pct, next-up steps, and the trail", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([
      { brandId: "c1", joinedAt: JOIN },
    ]);
    // getMemberRoadmapView for c1:
    prismaMock.roadmap.findUnique.mockResolvedValue({ id: "r1", title: "Onboarding", published: true });
    prismaMock.roadmapStep.findMany.mockResolvedValue([
      { id: "s1", kind: "TODO", title: "A", description: null, week: 1, startDayOffset: null, dueDayOffset: 0, progress: [{ completedAt: new Date("2026-06-02") }], lesson: null, fields: [] },
      { id: "s2", kind: "TODO", title: "B", description: null, week: 1, startDayOffset: null, dueDayOffset: 2, progress: [], lesson: null, fields: [] }, // overdue at NOW
      { id: "s3", kind: "TODO", title: "C", description: null, week: 15, startDayOffset: null, dueDayOffset: 0, progress: [], lesson: null, fields: [] }, // upcoming
    ]);
    // Same mocked function serves BOTH this test's org-lookup call (my
    // roadmapEnabled gate, inside getMemberRoadmapView) AND the brandName
    // lookup below — one fixture with both sets of fields.
    prismaMock.user.findUnique.mockResolvedValue({
      brandName: "Cool Community",
      name: null,
      roadmapEnabled: true,
    });

    const [summary] = await getMemberRoadmapSummaries("u1", NOW);
    expect(summary.communityId).toBe("c1");
    expect(summary.communityName).toBe("Cool Community");
    expect(summary.total).toBe(3);
    expect(summary.done).toBe(1);
    expect(summary.pct).toBe(33);
    // Next up = the not-done steps (≤3), in order.
    expect(summary.nextSteps.map((s: { id: string }) => s.id)).toEqual(["s2", "s3"]);
    // Trail = one node per step, in order, with status + completion.
    expect(summary.trail).toEqual([
      { status: "done", completed: true },
      { status: "overdue", completed: false },
      { status: "upcoming", completed: false },
    ]);
  });
});

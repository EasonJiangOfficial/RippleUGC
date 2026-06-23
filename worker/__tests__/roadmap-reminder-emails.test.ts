import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, enqueueEmailMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmap: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    roadmapStepProgress: { findMany: vi.fn(), upsert: vi.fn() },
  },
  enqueueEmailMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: enqueueEmailMock }));

import { runRoadmapReminderEmails } from "@/worker/roadmap-reminder-emails";
import { buildMemberDueReminder, buildLeaderDigest } from "@/lib/email/roadmap";

const DAY = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");

describe("roadmap email templates", () => {
  it("member due reminder carries the step + community + a CTA", () => {
    const { subject, html } = buildMemberDueReminder({
      memberName: "Mia Park",
      stepTitle: "Post your first video",
      communityName: "Ripple Crew",
      dueDate: NOW,
    });
    expect(subject).toContain("Post your first video");
    expect(html).toContain("Ripple Crew");
    expect(html).toContain("Mia");
  });

  it("leader digest lists completions + overdue", () => {
    const { html } = buildLeaderDigest({
      leaderName: "Coach",
      communityName: "Ripple Crew",
      completions: [{ memberName: "Mia", stepTitle: "Intro" }],
      overdue: [{ memberName: "Jo", stepTitle: "Setup", dueDate: NOW }],
    });
    expect(html).toContain("Intro");
    expect(html).toContain("Setup");
  });
});

describe("runRoadmapReminderEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false });
    prismaMock.roadmap.findMany.mockResolvedValue([
      {
        brandId: "c1",
        steps: [
          { id: "sA", title: "A", week: 1, dueDayOffset: 0 }, // due on join day → overdue
          { id: "sB", title: "B", week: 1, dueDayOffset: 5 }, // due 5 days after join → today
        ],
      },
    ]);
    prismaMock.user.findUnique.mockResolvedValue({
      email: "leader@x.com",
      name: "Leader",
      brandName: "Comm",
    });
    prismaMock.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "m1",
        joinedAt: new Date(NOW.getTime() - 5 * DAY),
        creator: { email: "m@x.com", name: "Mia" },
      },
    ]);
    prismaMock.roadmapStepProgress.findMany.mockResolvedValue([]); // no progress yet
    prismaMock.roadmapStepProgress.upsert.mockResolvedValue({});
  });

  it("sends an overdue + a due email to the member and one leader digest", async () => {
    const summary = await runRoadmapReminderEmails(NOW);

    expect(summary).toEqual({ memberEmails: 2, leaderDigests: 1 });
    const keys = enqueueEmailMock.mock.calls.map((c) => c[0].messageKey);
    expect(keys).toContain("roadmap-overdue:sA:m1");
    expect(keys).toContain("roadmap-due:sB:m1");
    expect(keys).toContain("roadmap-digest:c1:2026-06-20");
    // Bookkeeping stamped so a re-run won't re-send.
    expect(prismaMock.roadmapStepProgress.upsert).toHaveBeenCalledTimes(2);
  });

  it("does not email for already-completed steps", async () => {
    prismaMock.roadmapStepProgress.findMany.mockResolvedValue([
      { stepId: "sA", userId: "m1", completedAt: new Date(NOW.getTime() - 1000), dueReminderSentAt: null, overdueSentAt: null },
      { stepId: "sB", userId: "m1", completedAt: new Date(NOW.getTime() - 1000), dueReminderSentAt: null, overdueSentAt: null },
    ]);
    const summary = await runRoadmapReminderEmails(NOW);
    expect(summary.memberEmails).toBe(0);
    // Both completed within the last day → leader digest with 2 completions.
    expect(summary.leaderDigests).toBe(1);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, enqueueEmailMock } = vi.hoisted(() => ({
  prismaMock: {
    roadmap: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    brandMembership: { findMany: vi.fn(), update: vi.fn() },
    roadmapStepProgress: { findMany: vi.fn(), upsert: vi.fn() },
  },
  enqueueEmailMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// Keep the real normaliseEmail (the manager resolver needs it) but stub enqueueEmail.
vi.mock("@/lib/email/outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox")>()),
  enqueueEmail: enqueueEmailMock,
}));

import { runRoadmapReminderEmails } from "@/worker/roadmap-reminder-emails";
import {
  buildMemberDueReminder,
  buildManagerOverdue,
  buildManagerInactive,
} from "@/lib/email/roadmap";

const DAY = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");

function keys(): string[] {
  return enqueueEmailMock.mock.calls.map((c) => c[0].messageKey as string);
}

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

  it("manager overdue greets the RECIPIENT (not the member) and names the late step", () => {
    const { subject, html } = buildManagerOverdue({
      recipientName: "Dana", // greeting uses the first word of the name
      memberName: "Jo Lin",
      stepTitle: "Setup",
      communityName: "Ripple Crew",
      dueDate: NOW,
    });
    expect(html).toContain("Hi Dana"); // recipient greeted (not the member)
    expect(html).toContain("Jo"); // member referenced
    expect(subject).toContain("Setup");
  });

  it("manager inactive states the day count + the member", () => {
    const { html } = buildManagerInactive({
      recipientName: "Coach",
      memberName: "Jo",
      communityName: "Ripple Crew",
      daysInactive: 9,
    });
    expect(html).toContain("Jo");
    expect(html).toContain("9 days");
  });
});

describe("runRoadmapReminderEmails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false });
    // Roadmap published 10d ago; member joined 5d ago with no progress.
    prismaMock.roadmap.findMany.mockResolvedValue([
      {
        brandId: "c1",
        publishedAt: new Date(NOW.getTime() - 10 * DAY),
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
    prismaMock.brandTeamMember.findMany.mockResolvedValue([]); // no opted-in team
    prismaMock.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "m1",
        joinedAt: new Date(NOW.getTime() - 5 * DAY),
        roadmapInactiveAlertedAt: null,
        creator: { email: "m@x.com", name: "Mia" },
      },
    ]);
    prismaMock.roadmapStepProgress.findMany.mockResolvedValue([]); // no progress yet
    prismaMock.roadmapStepProgress.upsert.mockResolvedValue({});
    prismaMock.brandMembership.update.mockResolvedValue({});
  });

  it("sends client overdue + due nudges (stamped so a re-run won't re-send)", async () => {
    const summary = await runRoadmapReminderEmails(NOW);
    expect(summary.memberEmails).toBe(2);
    expect(keys()).toContain("roadmap-overdue:sA:m1");
    expect(keys()).toContain("roadmap-due:sB:m1");
    expect(prismaMock.roadmapStepProgress.upsert).toHaveBeenCalledTimes(2);
  });

  it("alerts managers (owner) about the overdue step — own deterministic key, not the client stamp", async () => {
    await runRoadmapReminderEmails(NOW);
    expect(keys()).toContain("roadmap-mgr-overdue:sA:m1:leader@x.com");
    // sB is due TODAY (not yet overdue) → no manager overdue for it.
    expect(keys().some((k) => k.startsWith("roadmap-mgr-overdue:sB"))).toBe(false);
  });

  it("alerts managers about an inactive member and stamps roadmapInactiveAlertedAt AFTER the fan-out", async () => {
    const summary = await runRoadmapReminderEmails(NOW);
    const inactiveKey = keys().find((k) => k.startsWith("roadmap-inactive:c1:m1:"));
    expect(inactiveKey).toBeDefined();
    expect(inactiveKey).toMatch(/:leader@x\.com$/);
    expect(prismaMock.brandMembership.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: "c1", creatorId: "m1" } },
        data: { roadmapInactiveAlertedAt: NOW },
      }),
    );
    expect(summary.managerEmails).toBeGreaterThanOrEqual(2); // overdue + inactive
  });

  it("does NOT re-alert inactivity when roadmapInactiveAlertedAt is already set", async () => {
    prismaMock.brandMembership.findMany.mockResolvedValue([
      {
        creatorId: "m1",
        joinedAt: new Date(NOW.getTime() - 5 * DAY),
        roadmapInactiveAlertedAt: new Date(NOW.getTime() - DAY), // already alerted
        creator: { email: "m@x.com", name: "Mia" },
      },
    ]);
    await runRoadmapReminderEmails(NOW);
    expect(keys().some((k) => k.startsWith("roadmap-inactive:"))).toBe(false);
    expect(prismaMock.brandMembership.update).not.toHaveBeenCalled();
  });

  it("retro-spam suppression: a roadmap JUST published does not blast managers about pre-existing lateness", async () => {
    prismaMock.roadmap.findMany.mockResolvedValue([
      {
        brandId: "c1",
        publishedAt: NOW, // just published — everything before is historical
        steps: [{ id: "sA", title: "A", week: 1, dueDayOffset: 0 }],
      },
    ]);
    const summary = await runRoadmapReminderEmails(NOW);
    // Client still gets their nudge…
    expect(keys()).toContain("roadmap-overdue:sA:m1");
    // …but NO manager overdue (due < publishedAt) and NO inactive (clock starts at publish).
    expect(keys().some((k) => k.startsWith("roadmap-mgr-overdue:"))).toBe(false);
    expect(keys().some((k) => k.startsWith("roadmap-inactive:"))).toBe(false);
    expect(summary.managerEmails).toBe(0);
  });

  it("fans manager alerts out to opted-in team members too (owner + team), greeting each by their own name", async () => {
    prismaMock.brandTeamMember.findMany.mockResolvedValue([
      { user: { email: "coach2@x.com", name: "Coach Two" } },
    ]);
    await runRoadmapReminderEmails(NOW);
    expect(keys()).toContain("roadmap-mgr-overdue:sA:m1:leader@x.com");
    expect(keys()).toContain("roadmap-mgr-overdue:sA:m1:coach2@x.com");
  });

  it("does not email (client or manager) for already-completed steps; a fully-done member is not 'inactive'", async () => {
    prismaMock.roadmapStepProgress.findMany.mockResolvedValue([
      { stepId: "sA", userId: "m1", completedAt: new Date(NOW.getTime() - 1000), dueReminderSentAt: null, overdueSentAt: null },
      { stepId: "sB", userId: "m1", completedAt: new Date(NOW.getTime() - 1000), dueReminderSentAt: null, overdueSentAt: null },
    ]);
    const summary = await runRoadmapReminderEmails(NOW);
    expect(summary.memberEmails).toBe(0);
    expect(keys().some((k) => k.startsWith("roadmap-mgr-overdue:"))).toBe(false);
    // All steps done → hasPending false → no inactive alert.
    expect(keys().some((k) => k.startsWith("roadmap-inactive:"))).toBe(false);
    expect(summary.managerEmails).toBe(0);
  });
});

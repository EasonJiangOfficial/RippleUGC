/**
 * #8 — per-step "notify the whole team on completion".
 *
 * A step the leader flagged `notifyTeamOnComplete` notifies the FULL team (owner
 * + EVERY team member) on completion, even members who never opted into global
 * roadmap alerts. An unflagged step is unchanged (owner + opted-in only). The
 * recipient-suffixed messageKey dedupes a person in both sets → no double email.
 */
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
// Stub the email layer so the test doesn't pull in the AWS SES provider chain
// (not installed in the local mirror). normaliseEmail must still lowercase for
// the recipient-suffixed messageKey assertions.
vi.mock("@/lib/email/outbox", () => ({
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));
vi.mock("@/lib/email/roadmap", () => ({
  buildStepCompletedClient: () => ({ subject: "s", html: "h" }),
  buildStepCompletedManager: () => ({ subject: "s", html: "h" }),
  buildRoadmapCompletedClient: () => ({ subject: "s", html: "h" }),
  buildRoadmapCompletedManager: () => ({ subject: "s", html: "h" }),
}));

import { recordRoadmapCompletion } from "@/lib/community/roadmap-completion";

const NOW = new Date("2026-06-20T00:00:00.000Z");

function enqueued(): { key: string; to: string }[] {
  return txMock.emailOutbox.createMany.mock.calls.flatMap((c) =>
    (c[0].data as { messageKey: string; to: string }[]).map((d) => ({ key: d.messageKey, to: d.to })),
  );
}

/** Manager-side step-done recipients (everyone but the completing member). */
function managerRecipients(): string[] {
  return enqueued()
    .filter((k) => k.key.startsWith("roadmap-step-done") && k.to !== "Member@X.com")
    .map((k) => k.to)
    .sort();
}

// coach2 = NOT opted into global alerts; coach3 = opted in.
const OPTED_IN = [{ user: { email: "coach3@x.com", name: "Coach Three" } }];
const FULL_TEAM = [
  { user: { email: "coach2@x.com", name: "Coach Two" } },
  { user: { email: "coach3@x.com", name: "Coach Three" } },
];

function setStepFlag(notify: boolean) {
  txMock.roadmapStep.findUnique.mockResolvedValue({
    id: "step1",
    title: "Post your first video",
    roadmapId: "rm1",
    notifyTeamOnComplete: notify,
    roadmap: { brandId: "brand1", published: true },
    fields: [],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setStepFlag(false);
  txMock.roadmapStepProgress.findUnique.mockResolvedValue(null);
  txMock.roadmapStepProgress.upsert.mockResolvedValue({});
  txMock.roadmapStep.count.mockResolvedValue(3);
  txMock.roadmapStepProgress.count.mockResolvedValue(1); // not 100%
  txMock.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
    if (where.id === "member1") return Promise.resolve({ email: "Member@X.com", name: "Alice Lee" });
    if (where.id === "brand1") return Promise.resolve({ email: "owner@x.com", name: "Coach", brandName: "Cool Community", roadmapEnabled: true });
    return Promise.resolve(null);
  });
  // resolveRoadmapManagers filters roadmapAlertsEnabled:true; resolveRoadmapTeamMembers does not.
  txMock.brandTeamMember.findMany.mockImplementation(
    ({ where }: { where: { roadmapAlertsEnabled?: boolean } }) =>
      Promise.resolve(where?.roadmapAlertsEnabled === true ? OPTED_IN : FULL_TEAM),
  );
  txMock.brandMembership.updateMany.mockResolvedValue({ count: 0 });
  txMock.emailOutbox.createMany.mockResolvedValue({ count: 0 });
});

describe("recordRoadmapCompletion — per-step team notification (#8)", () => {
  it("UNFLAGGED step: only owner + opted-in managers (a non-opted-in member is NOT notified)", async () => {
    setStepFlag(false);
    await recordRoadmapCompletion("step1", "member1", NOW);
    // owner + coach3 (opted in). coach2 (not opted in) excluded.
    expect(managerRecipients()).toEqual(["coach3@x.com", "owner@x.com"]);
  });

  it("FLAGGED step: the WHOLE team is notified (incl. a member who never opted in)", async () => {
    setStepFlag(true);
    await recordRoadmapCompletion("step1", "member1", NOW);
    // owner + coach2 + coach3 — coach2 is now included BECAUSE the step is flagged.
    expect(managerRecipients()).toEqual(["coach2@x.com", "coach3@x.com", "owner@x.com"]);
  });

  it("FLAGGED step: the completing member still gets the CLIENT copy, not a manager copy", async () => {
    setStepFlag(true);
    // The completing member is ALSO a team member.
    txMock.brandTeamMember.findMany.mockImplementation(
      ({ where }: { where: { roadmapAlertsEnabled?: boolean } }) =>
        Promise.resolve(
          where?.roadmapAlertsEnabled === true
            ? []
            : [{ user: { email: "member@x.com", name: "Alice Lee" } }],
        ),
    );
    await recordRoadmapCompletion("step1", "member1", NOW);
    const memberRows = enqueued().filter(
      (k) => k.key.startsWith("roadmap-step-done") && k.key.endsWith(":member@x.com"),
    );
    expect(memberRows).toHaveLength(1); // client copy wins; no duplicate manager row
  });

  it("FLAGGED step: dedups a duplicate-cased owner in the full team (one owner email)", async () => {
    setStepFlag(true);
    txMock.brandTeamMember.findMany.mockImplementation(
      ({ where }: { where: { roadmapAlertsEnabled?: boolean } }) =>
        Promise.resolve(
          where?.roadmapAlertsEnabled === true
            ? []
            : [{ user: { email: "Owner@X.com", name: "Coach" } }], // same person as owner, diff case
        ),
    );
    await recordRoadmapCompletion("step1", "member1", NOW);
    const ownerRows = enqueued().filter((k) => k.key === "roadmap-step-done:step1:member1:owner@x.com");
    expect(ownerRows).toHaveLength(1);
  });

  it("FLAGGED step still write-once: a re-check of an already-done step sends nothing", async () => {
    setStepFlag(true);
    txMock.roadmapStepProgress.findUnique.mockResolvedValue({ completedAt: new Date("2026-06-10") });
    const r = await recordRoadmapCompletion("step1", "member1", NOW);
    expect(r).toEqual({ newlyCompleted: false, is100: false });
    expect(txMock.emailOutbox.createMany).not.toHaveBeenCalled();
  });
});

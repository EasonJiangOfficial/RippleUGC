import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, enqueueEmailMock } = vi.hoisted(() => ({
  prismaMock: {
    creatorTodo: { findMany: vi.fn(), update: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  enqueueEmailMock: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// Keep real normaliseEmail (the manager resolver needs it); stub enqueueEmail.
vi.mock("@/lib/email/outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox")>()),
  enqueueEmail: enqueueEmailMock,
}));

import { runCreatorTodoReminders } from "@/worker/creator-todo-reminders";

const DAY = 86_400_000;
const NOW = new Date("2026-06-20T12:00:00.000Z");
const keys = () => enqueueEmailMock.mock.calls.map((c) => c[0].messageKey as string);

beforeEach(() => {
  vi.clearAllMocks();
  enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false });
  prismaMock.creatorTodo.update.mockResolvedValue({});
  // Owner only; no opted-in team.
  prismaMock.user.findUnique.mockResolvedValue({ email: "owner@x.com", name: "Coach", brandName: "Comm" });
  prismaMock.brandTeamMember.findMany.mockResolvedValue([]);
  // m1 + m2 are members; m3 is NOT.
  prismaMock.brandMembership.findMany.mockResolvedValue([{ creatorId: "m1" }, { creatorId: "m2" }]);
  prismaMock.creatorTodo.findMany.mockResolvedValue([
    // due TODAY, not done → client due reminder; not overdue → no manager alert
    { id: "t1", brandId: "c1", creatorId: "m1", title: "Post a reel", dueDate: NOW, createdAt: new Date(NOW.getTime() - 5 * DAY), dueReminderSentAt: null, overdueSentAt: null, creator: { email: "m1@x.com", name: "Mia" } },
    // OVERDUE, created before due → client overdue + manager overdue
    { id: "t2", brandId: "c1", creatorId: "m1", title: "Edit bio", dueDate: new Date(NOW.getTime() - 3 * DAY), createdAt: new Date(NOW.getTime() - 10 * DAY), dueReminderSentAt: null, overdueSentAt: null, creator: { email: "m1@x.com", name: "Mia" } },
    // BACK-DATED (created today, due yesterday) → client overdue but NO manager retro-spam
    { id: "t3", brandId: "c1", creatorId: "m2", title: "Old task", dueDate: new Date(NOW.getTime() - 2 * DAY), createdAt: NOW, dueReminderSentAt: null, overdueSentAt: null, creator: { email: "m2@x.com", name: "Mo" } },
    // creator m3 is NOT a member → skipped entirely
    { id: "t4", brandId: "c1", creatorId: "m3", title: "Ghost", dueDate: new Date(NOW.getTime() - 4 * DAY), createdAt: new Date(NOW.getTime() - 9 * DAY), dueReminderSentAt: null, overdueSentAt: null, creator: { email: "m3@x.com", name: "Ghost" } },
  ]);
});

describe("runCreatorTodoReminders", () => {
  // Keys are suffixed with the to-do's dueDay (so moving a deadline re-fires the
  // reminder); assert by prefix rather than hard-coding the day integer.
  it("sends a client due reminder for a to-do due today (keyed by dueDay)", async () => {
    await runCreatorTodoReminders(NOW);
    expect(keys().some((k) => k.startsWith("creatortodo-due:t1:"))).toBe(true);
  });

  it("sends a client overdue nudge + a manager overdue alert (dueDay + recipient keyed)", async () => {
    await runCreatorTodoReminders(NOW);
    expect(keys().some((k) => k.startsWith("creatortodo-overdue:t2:"))).toBe(true);
    expect(
      keys().some(
        (k) => k.startsWith("creatortodo-mgr-overdue:t2:") && k.endsWith(":owner@x.com"),
      ),
    ).toBe(true);
  });

  it("suppresses the MANAGER alert for a back-dated to-do (due before it was created)", async () => {
    await runCreatorTodoReminders(NOW);
    expect(keys().some((k) => k.startsWith("creatortodo-overdue:t3:"))).toBe(true); // client still nudged
    expect(keys().some((k) => k.startsWith("creatortodo-mgr-overdue:t3"))).toBe(false);
  });

  it("skips to-dos whose creator is no longer a member of the community", async () => {
    await runCreatorTodoReminders(NOW);
    expect(keys().some((k) => k.includes("t4"))).toBe(false);
    expect(enqueueEmailMock.mock.calls.every((c) => c[0].to !== "m3@x.com")).toBe(true);
  });

  it("stamps the bookkeeping so a re-run won't re-send, and returns the counts", async () => {
    const summary = await runCreatorTodoReminders(NOW);
    // t1 due-stamp, t2 overdue-stamp, t3 overdue-stamp = 3 updates (t4 skipped).
    expect(prismaMock.creatorTodo.update).toHaveBeenCalledTimes(3);
    expect(summary.memberEmails).toBe(3); // t1 due + t2 overdue + t3 overdue
    expect(summary.managerEmails).toBe(1); // only t2
  });

  it("does not count deduped manager emails against the cap (idempotent re-run)", async () => {
    enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: true });
    const summary = await runCreatorTodoReminders(NOW);
    expect(summary.managerEmails).toBe(0); // all deduped → none counted
  });
});

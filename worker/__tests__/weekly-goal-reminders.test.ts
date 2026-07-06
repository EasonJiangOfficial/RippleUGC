import { describe, it, expect, vi, beforeEach } from "vitest";
const { prismaMock, enqueueEmailMock, notifyMock } = vi.hoisted(() => ({ prismaMock: { weeklyGoal: { findMany: vi.fn(), update: vi.fn() } }, enqueueEmailMock: vi.fn(), notifyMock: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/outbox", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/email/outbox")>()), enqueueEmail: enqueueEmailMock }));
vi.mock("@/lib/notification-service", () => ({ notifyWeeklyGoalReminder: notifyMock }));
import { runWeeklyGoalReminders } from "@/worker/weekly-goal-reminders";
const DAY = 86_400_000; const NOW = new Date("2026-06-22T12:00:00.000Z");
const keys = () => enqueueEmailMock.mock.calls.map((c) => c[0].messageKey as string);
beforeEach(() => { vi.clearAllMocks(); enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false }); notifyMock.mockResolvedValue({ ok: true, deduped: false }); prismaMock.weeklyGoal.update.mockResolvedValue({}); });
describe("runWeeklyGoalReminders", () => {
  it("sends due reminder on the goal due day", async () => {
    prismaMock.weeklyGoal.findMany.mockResolvedValue([{ id: "g1", creatorId: "m1", title: "Post 3x", dueDate: NOW, dueReminderSentAt: null, overdueSentAt: null, creator: { email: "m1@x.com", name: "Mia" } }]);
    expect((await runWeeklyGoalReminders(NOW)).memberEmails).toBe(1);
    expect(keys().some((k) => k.startsWith("weeklygoal-due:g1:"))).toBe(true);
  });
  it("sends overdue nudge after due day", async () => {
    prismaMock.weeklyGoal.findMany.mockResolvedValue([{ id: "g2", creatorId: "m1", title: "Film", dueDate: new Date(NOW.getTime() - 2 * DAY), dueReminderSentAt: null, overdueSentAt: null, creator: { email: "m1@x.com", name: "Mia" } }]);
    await runWeeklyGoalReminders(NOW);
    expect(keys().some((k) => k.startsWith("weeklygoal-overdue:g2:"))).toBe(true);
  });
});

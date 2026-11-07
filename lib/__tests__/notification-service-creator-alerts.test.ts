/**
 * Adversarial tests for creator-side alert helpers (#173).
 *
 * Covers roadmap/to-do inbox rows, campaign pay/retire fan-out, email pref
 * gating, dedupe keys, and MONEY-SAFETY: alert bodies must never carry dollar
 * amounts, CPM, view counts, or another creator's earnings.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const createMock = vi.hoisted(() => vi.fn());
const findNotificationMock = vi.hoisted(() => vi.fn());
const userMock = vi.hoisted(() => vi.fn());
const enqueueMock = vi.hoisted(() => vi.fn());
const autoPingMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    notification: { create: createMock, findUnique: findNotificationMock },
    user: { findUnique: userMock },
  },
}));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: enqueueMock,
}));

vi.mock("@/lib/alerts/auto-ping", () => ({
  autoPingCreatorAlert: autoPingMock,
  autoPingWin: vi.fn(),
}));

vi.mock("@/lib/alerts/alert-routing", () => ({
  creatorAlertTypeForNotification: (type: string) => {
    const map: Record<string, string> = {
      ROADMAP_STEP_DUE: "roadmap-due",
      ROADMAP_STEP_OVERDUE: "roadmap-overdue",
      TODO_DUE: "todo-due",
      TODO_OVERDUE: "todo-overdue",
      WEEKLY_GOAL_START: "weekly-goal-start",
      WEEKLY_GOAL_HALFWAY: "weekly-goal-halfway",
      WEEKLY_GOAL_DAY_BEFORE: "weekly-goal-day-before",
      CAMPAIGN_PAY_UPDATED: "campaign-pay-changed",
      CAMPAIGN_RETIRED: "campaign-retired",
    };
    return map[type] ?? null;
  },
}));

process.env.RESEND_API_KEY = "re_test";
process.env.NEXTAUTH_URL = "https://app.test.com";

import {
  notifyRoadmapStepReminder,
  notifyTodoReminder,
  notifyWeeklyGoalMilestone,
  notifyCampaignPayUpdated,
  notifyCampaignRetired,
} from "@/lib/notification-service";

/** Patterns that must NEVER appear in org-facing creator alert copy. */
const MONEY_LEAK = /\$\d|CPM|\bviews?\b.*\d|\d[\d,]*\s*views?|\bearnings?\s*[:=]\s*\$|\b\d+\.\d{2}\b/i;

function lastCreateData(): Record<string, unknown> {
  return createMock.mock.calls.at(-1)![0].data;
}

function allBodies(): string[] {
  return createMock.mock.calls.map((c) => c[0].data.body as string);
}

beforeEach(() => {
  vi.clearAllMocks();
  createMock.mockResolvedValue({ id: "notif-1" });
  findNotificationMock.mockResolvedValue(null);
  userMock.mockResolvedValue({ email: "creator@test.com" });
  enqueueMock.mockResolvedValue(undefined);
  autoPingMock.mockResolvedValue(undefined);
});

describe("notifyRoadmapStepReminder — inbox-only + scoped Discord", () => {
  it("writes inbox row with dedupeKey scoped to step+user; no email side-channel", async () => {
    await notifyRoadmapStepReminder({
      userId: "u1",
      stepId: "step-9",
      stepTitle: "Post 3 videos",
      overdue: false,
      orgId: "org-a",
    });

    const data = lastCreateData();
    expect(data.type).toBe("ROADMAP_STEP_DUE");
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(userMock).not.toHaveBeenCalled();
    expect(data.dedupeKey).toBe("roadmap-due:step-9:u1");
    expect(data.body).toContain("Post 3 videos");
    expect(data.body).not.toMatch(MONEY_LEAK);
    expect(autoPingMock).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: "u1", orgId: "org-a" }),
    );
  });

  it("overdue uses a distinct type + dedupeKey from due", async () => {
    await notifyRoadmapStepReminder({
      userId: "u1",
      stepId: "step-9",
      stepTitle: "Post 3 videos",
      overdue: true,
      orgId: "org-a",
    });
    expect(lastCreateData().type).toBe("ROADMAP_STEP_OVERDUE");
    expect(lastCreateData().dedupeKey).toBe("roadmap-overdue:step-9:u1");
  });
});

describe("notifyTodoReminder — dueDay in dedupeKey", () => {
  it("embeds dueDay so a moved deadline re-fires a fresh inbox row", async () => {
    await notifyTodoReminder({
      userId: "u2",
      todoId: "todo-1",
      dueDay: 19_900,
      title: "Reply to brand",
      overdue: false,
      orgId: "org-b",
    });

    expect(lastCreateData().dedupeKey).toBe("todo-due:todo-1:19900");
    expect(lastCreateData().body).toContain("Reply to brand");
    expect(lastCreateData().body).not.toMatch(MONEY_LEAK);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(userMock).not.toHaveBeenCalled();
  });

  it("overdue key is distinct and still money-free", async () => {
    await notifyTodoReminder({
      userId: "u2",
      todoId: "todo-1",
      dueDay: 19_900,
      title: "Reply to brand",
      overdue: true,
    });
    expect(lastCreateData().dedupeKey).toBe("todo-overdue:todo-1:19900");
    expect(lastCreateData().body).not.toMatch(MONEY_LEAK);
  });
});

describe("notifyWeeklyGoalMilestone", () => {
  const params = {
    userId: "student-1", goalId: "goal-1", title: "Post 3 videos",
    dueDate: new Date("2026-11-20T00:00:00Z"), orgId: "org-1",
    orgName: "Acme",
  };

  it.each([
    ["start", "WEEKLY_GOAL_START", "New goal from Acme", "“Post 3 videos”. Deadline: Fri, Nov 20. Mark it done on your dashboard when you hit it."],
    ["halfway", "WEEKLY_GOAL_HALFWAY", "Halfway to your goal deadline", "“Post 3 videos” is due Fri, Nov 20. You're halfway through the time you have."],
    ["day-before", "WEEKLY_GOAL_DAY_BEFORE", "Goal due tomorrow", "“Post 3 videos” is due tomorrow (Fri, Nov 20)."],
  ] as const)("%s writes exact UTC copy and pings only the scoped creator route without email", async (milestone, type, title, body) => {
    expect(await notifyWeeklyGoalMilestone({ ...params, milestone })).toEqual({ ok: true, notificationId: "notif-1" });
    expect(lastCreateData()).toEqual({
      userId: params.userId, type, title, body, linkUrl: "/dashboard",
      dedupeKey: `weeklygoal-${milestone}:goal-1:${Date.UTC(2026, 10, 20) / 86_400_000}`,
    });
    expect(autoPingMock).toHaveBeenCalledExactlyOnceWith({
      recipientUserId: params.userId, orgId: params.orgId,
      alertType: `weekly-goal-${milestone}`, title, body, linkUrl: "/dashboard",
    });
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(userMock).not.toHaveBeenCalled();
    expect(body).not.toContain("—");
  });

  it.each(["Acme", "User Generated Motion", "your team"])("names the assigning org in the start title: %s", async (orgName) => {
    await notifyWeeklyGoalMilestone({ ...params, milestone: "start", orgName });
    expect(lastCreateData().title).toBe(`New goal from ${orgName}`);
    expect(autoPingMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: `New goal from ${orgName}` }));
  });

  it("a repeated inbox key never pings Discord again", async () => {
    findNotificationMock.mockResolvedValue({ id: "existing" });
    expect(await notifyWeeklyGoalMilestone({ ...params, milestone: "start" })).toEqual({ ok: true, deduped: true });
    expect(createMock).not.toHaveBeenCalled();
    expect(autoPingMock).not.toHaveBeenCalled();
  });

  it("a moved deadline is a new milestone: the halfway ping sends again", async () => {
    const oldKey = `weeklygoal-halfway:goal-1:${Date.UTC(2026, 10, 8) / 86_400_000}`;
    findNotificationMock.mockImplementation(async ({ where }: { where: { dedupeKey: string } }) =>
      where.dedupeKey === oldKey ? { id: "existing" } : null);
    expect(await notifyWeeklyGoalMilestone({ ...params, milestone: "halfway", dueDate: new Date("2026-11-08T00:00:00Z") }))
      .toEqual({ ok: true, deduped: true });
    expect(autoPingMock).not.toHaveBeenCalled();
    expect(await notifyWeeklyGoalMilestone({ ...params, milestone: "halfway", dueDate: new Date("2026-11-22T00:00:00Z") }))
      .toEqual({ ok: true, notificationId: "notif-1" });
    expect(lastCreateData().dedupeKey).toBe(`weeklygoal-halfway:goal-1:${Date.UTC(2026, 10, 22) / 86_400_000}`);
    expect(autoPingMock).toHaveBeenCalledOnce();
  });

  it("a concurrent inbox dedupe collision never pings Discord", async () => {
    createMock.mockRejectedValue({ code: "P2002", meta: { target: ["dedupeKey"] } });
    expect(await notifyWeeklyGoalMilestone({ ...params, milestone: "halfway" })).toEqual({ ok: true, deduped: true });
    expect(autoPingMock).not.toHaveBeenCalled();
  });

  it("a failed inbox write never pings Discord", async () => {
    createMock.mockRejectedValue(new Error("DB blip"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await notifyWeeklyGoalMilestone({ ...params, milestone: "day-before" })).toEqual({ ok: false, error: "DB blip" });
      expect(autoPingMock).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe("notifyCampaignPayUpdated — fan-out + email pref + money-safety", () => {
  const fixedNow = new Date("2026-07-03T12:00:00.000Z");
  const dayBucket = Math.floor(fixedNow.getTime() / 86_400_000);

  it("always writes in-app rows; emails only when emailOnCampaignUpdates=true", async () => {
    createMock
      .mockResolvedValueOnce({ id: "notif-a" })
      .mockResolvedValueOnce({ id: "notif-b" });

    await notifyCampaignPayUpdated({
      recipients: [
        { userId: "creator-a", emailOnCampaignUpdates: true },
        { userId: "creator-b", emailOnCampaignUpdates: false },
      ],
      campaignId: "camp-1",
      campaignName: "Summer Drop",
      now: fixedNow,
      orgId: "brand-1",
    });

    expect(createMock).toHaveBeenCalledTimes(2);
    expect(createMock.mock.calls[0][0].data.userId).toBe("creator-a");
    expect(createMock.mock.calls[1][0].data.userId).toBe("creator-b");

    // skipEmail=false path looks up the user + enqueues once; skipEmail=true short-circuits.
    expect(userMock).toHaveBeenCalledOnce();
    expect(userMock).toHaveBeenCalledWith({
      where: { id: "creator-a" },
      select: { email: true },
    });
    expect(enqueueMock).toHaveBeenCalledOnce();
  });

  it("uses fixed template copy — never injects numeric pay terms", async () => {
    await notifyCampaignPayUpdated({
      recipients: [{ userId: "creator-a", emailOnCampaignUpdates: false }],
      campaignId: "camp-1",
      campaignName: "Summer Drop $500 CPM 1M views",
      now: fixedNow,
    });

    const body = lastCreateData().body as string;
    expect(body).toBe(
      'The pay terms for "Summer Drop $500 CPM 1M views" were updated. Open the UGC deal to review your earnings terms.',
    );
    expect(body).not.toMatch(/\$\d+\.\d{2}/);
    expect(body).not.toMatch(/\bCPM\s*[:=]\s*\d/i);
  });

  it("dedupeKey collapses to one alert per campaign/creator/day", async () => {
    await notifyCampaignPayUpdated({
      recipients: [{ userId: "creator-a", emailOnCampaignUpdates: false }],
      campaignId: "camp-1",
      campaignName: "Summer Drop",
      now: fixedNow,
    });
    expect(lastCreateData().dedupeKey).toBe(
      `campaign-pay:camp-1:creator-a:${dayBucket}`,
    );
  });

  it("continues fan-out when one recipient's DB write throws", async () => {
    createMock
      .mockRejectedValueOnce(new Error("DB blip"))
      .mockResolvedValueOnce({ id: "notif-2" });

    await expect(
      notifyCampaignPayUpdated({
        recipients: [
          { userId: "bad", emailOnCampaignUpdates: false },
          { userId: "good", emailOnCampaignUpdates: false },
        ],
        campaignId: "camp-1",
        campaignName: "Summer Drop",
        now: fixedNow,
      }),
    ).resolves.toBeUndefined();

    expect(createMock).toHaveBeenCalledTimes(2);
    expect(lastCreateData().userId).toBe("good");
  });

  it("never puts cross-creator earnings in any recipient body", async () => {
    await notifyCampaignPayUpdated({
      recipients: [
        { userId: "creator-a", emailOnCampaignUpdates: false },
        { userId: "creator-b", emailOnCampaignUpdates: false },
      ],
      campaignId: "camp-1",
      campaignName: "Acme",
      now: fixedNow,
    });

    for (const body of allBodies()) {
      expect(body).not.toMatch(MONEY_LEAK);
      expect(body).not.toContain("creator-b");
      expect(body).not.toContain("creator-a");
    }
  });
});

describe("notifyCampaignRetired — once-ever dedupe + money-safe copy", () => {
  it("uses a stable dedupeKey and respects emailOnCampaignUpdates", async () => {
    createMock
      .mockResolvedValueOnce({ id: "notif-a" })
      .mockResolvedValueOnce({ id: "notif-b" });

    await notifyCampaignRetired({
      recipients: [
        { userId: "creator-a", emailOnCampaignUpdates: true },
        { userId: "creator-b", emailOnCampaignUpdates: false },
      ],
      campaignId: "camp-9",
      campaignName: "Retired Promo",
      orgId: "brand-1",
    });

    expect(createMock).toHaveBeenCalledTimes(2);
    expect(createMock.mock.calls[0][0].data.dedupeKey).toBe(
      "campaign-retired:camp-9:creator-a",
    );
    expect(userMock).toHaveBeenCalledOnce();
    expect(enqueueMock).toHaveBeenCalledOnce();
  });

  it("reassures without leaking dollar amounts or view totals", async () => {
    await notifyCampaignRetired({
      recipients: [{ userId: "creator-a", emailOnCampaignUpdates: false }],
      campaignId: "camp-9",
      campaignName: "Retired Promo",
    });

    const body = lastCreateData().body as string;
    expect(body).toContain("Retired Promo");
    expect(body).toMatch(/earnings stay intact/i);
    expect(body).not.toMatch(MONEY_LEAK);
  });
});

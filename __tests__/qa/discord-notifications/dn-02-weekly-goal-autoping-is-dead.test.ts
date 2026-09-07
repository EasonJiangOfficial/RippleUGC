/**
 * discord-notifications-02 — the "ping weekly goals to Discord" toggle can
 * never fire. The leader turns it on and no member is ever pinged.
 *
 * `notifyWeeklyGoalReminder` (lib/notification-service.ts:496-505) takes no
 * `orgId` and calls `maybePingCreatorAlert` without one. `autoPingCreatorAlert`
 * opens with `if (!params.orgId) return 0;` — labelled "FAIL SAFE"
 * (lib/alerts/auto-ping.ts:263-265). So the ping is dropped before any routing
 * is read.
 *
 * Every sibling notifier threads it: `notifyRoadmapStepReminder` (:462),
 * `notifyTodoReminder` (:488), the campaign-change notifiers (:541, :570).
 * WEEKLY_GOAL_DUE and WEEKLY_GOAL_OVERDUE are routable types
 * (lib/alerts/alert-routing.ts:161-162 and NOTIFICATION_TYPE_TO_ALERT), so the
 * Alerts page renders an auto-ping toggle for them (buildRoutingMatrix walks
 * ROUTABLE_ALERT_TYPES) that is wired to nothing.
 *
 * It is a plumbing omission, not a design: `WeeklyGoal.brandId` exists and the
 * sweep already filters on it (worker/weekly-goal-reminders.ts:31-39), it is
 * simply never selected nor passed at :66 / :79. The to-do sweep passes
 * `orgId: brandId` at worker/creator-todo-reminders.ts:169.
 *
 * WHAT THE USER IS TOLD: nothing, on either side. The leader's Alerts page
 * shows the weekly-goal row with auto-ping ON. The creator gets the in-app row
 * and the e-mail, never the Discord ping. No error, no alert, no log line.
 *
 * This test drives BOTH sweeps against one org with identical routing, one
 * to-do and one weekly goal both due today, and counts the embeds that reach
 * the lane's Discord stub. The to-do lands. The weekly goal does not.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping — the sweeps are called directly with an injected
 * `now`, so no worker process is needed; no stub knobs):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-02-weekly-goal-autoping-is-dead.test.ts
 *
 * Invariant broken: a routable alert type whose auto-ping toggle the UI offers
 * must be able to fire.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { runWeeklyGoalReminders } from "@/worker/weekly-goal-reminders";
import { runCreatorTodoReminders } from "@/worker/creator-todo-reminders";

const ORG = "qa-dn02-org";
const CREATOR = "qa-dn02-creator";
const CHANNEL = "900000000000000002";
const STUB = process.env.QA_STUB_BASE ?? "http://localhost:4101";

/** Every Discord message POST the lane's stub has recorded, newest last. */
async function discordMessagePosts(): Promise<string[]> {
  const res = await fetch(`${STUB}/qa/recorded`);
  const json = (await res.json()) as {
    recorded: { method: string; path: string; body?: unknown }[];
  };
  return json.recorded
    .filter(
      (r) =>
        r.method === "POST" &&
        /^\/discord\/api\/v\d+\/channels\/[^/]+\/messages$/.test(r.path),
    )
    .map((r) => JSON.stringify(r.body));
}

async function wipe() {
  await prisma.weeklyGoal.deleteMany({ where: { creatorId: CREATOR } });
  await prisma.creatorTodo.deleteMany({ where: { creatorId: CREATOR } });
  await prisma.notification.deleteMany({ where: { userId: CREATOR } });
  await prisma.emailOutbox.deleteMany({ where: { to: "dn02@qa.local" } });
  await prisma.creatorApprovalChannel.deleteMany({
    where: { creatorUserId: CREATOR },
  });
  await prisma.brandMembership.deleteMany({ where: { brandId: ORG } });
  await prisma.campaignMessaging.deleteMany({
    where: { campaign: { brandId: ORG } },
  });
  await prisma.campaign.deleteMany({ where: { brandId: ORG } });
  await prisma.user.deleteMany({ where: { id: { in: [ORG, CREATOR] } } });
}

// Both sweeps bucket by UTC day (dayIndex = floor(ms / 86_400_000)); pick a
// fixed midday so "due today" is unambiguous and the test never straddles a
// real day boundary.
const NOW = new Date("2026-09-10T12:00:00.000Z");

beforeAll(async () => {
  await wipe();
  await prisma.user.createMany({
    data: [
      { id: ORG, email: "dn02-org@qa.local", name: "DN02 Community", orgType: "COMMUNITY" },
      { id: CREATOR, email: "dn02@qa.local", name: "DN02 Creator" },
    ],
  });
  const campaign = await prisma.campaign.create({
    data: { id: "qa-dn02-campaign", brandId: ORG, userId: ORG, name: "DN02 master" },
  });
  const routing = {
    "weekly-goal-due": { autoPing: true, target: "creators" },
    "todo-due": { autoPing: true, target: "creators" },
  };
  const messaging = await prisma.campaignMessaging.create({
    data: {
      campaignId: campaign.id,
      platform: "DISCORD",
      guildId: "800000000000000002",
      botAccessToken: encrypt("qa-dn02-bot-token"),
      alertRouting: routing,
    },
  });
  await prisma.creatorApprovalChannel.create({
    data: {
      campaignMessagingId: messaging.id,
      creatorUserId: CREATOR,
      channelId: CHANNEL,
    },
  });
  await prisma.brandMembership.create({
    data: { brandId: ORG, creatorId: CREATOR },
  });
  await prisma.creatorTodo.create({
    data: {
      id: "qa-dn02-todo",
      brandId: ORG,
      creatorId: CREATOR,
      title: "DN02 to-do",
      dueDate: NOW,
    },
  });
  await prisma.weeklyGoal.create({
    data: {
      id: "qa-dn02-goal",
      brandId: ORG,
      creatorId: CREATOR,
      title: "DN02 weekly goal",
      weekStartDate: new Date("2026-09-07T00:00:00.000Z"),
      dueDate: NOW,
    },
  });
});

afterAll(wipe);

describe("discord-notifications-02 — weekly-goal auto-ping is unreachable", () => {
  it("pings the identically-routed to-do and never the weekly goal", async () => {
    const before = await discordMessagePosts();

    await runCreatorTodoReminders(NOW);
    const afterTodo = await discordMessagePosts();

    await runWeeklyGoalReminders(NOW);
    const afterGoal = await discordMessagePosts();

    // Control: the sibling notifier, same org, same routing, same channel.
    expect(afterTodo.length - before.length).toBe(1);
    expect(afterTodo.at(-1)).toContain("DN02 to-do");

    // Both sweeps did their in-app work, so the difference is the ping alone.
    const rows = await prisma.notification.findMany({
      where: { userId: CREATOR },
      select: { type: true },
    });
    expect(rows.map((r) => r.type).sort()).toEqual(["TODO_DUE", "WEEKLY_GOAL_DUE"]);

    // The finding: the weekly goal's auto-ping is dropped by the missing orgId.
    expect(afterGoal.length - afterTodo.length).toBe(1);
  });
});

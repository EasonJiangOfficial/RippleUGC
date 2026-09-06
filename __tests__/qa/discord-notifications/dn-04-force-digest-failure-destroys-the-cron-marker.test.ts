/**
 * discord-notifications-04 — a FAILED "Send digest now" deletes the day's
 * idempotency marker, so the cron re-sends a digest the member already had.
 *
 * `runDailyDiscordDigest` claims the day before sending
 * (worker/daily-discord-digest.ts:159-180) and releases the claim if the send
 * throws (:186-192):
 *
 *     await prisma.brandMembership.updateMany({
 *       where: { brandId, creatorId: m.creatorId, discordDigestSentDay: todayDay },
 *       data: { discordDigestSentDay: null },
 *     });
 *
 * The release is unconditional on WHO stamped the marker. With `force: true`
 * the claim itself is unconditional too (:165-172 drops the once-a-day
 * precondition), so a manual re-send re-stamps a day the 08:00 cron already
 * owned — and then, on a Discord failure, nulls it.
 *
 * The marker is the ONLY per-day guard once the Redis cron lock has been
 * released (the docblock at :157-158 calls it "defense in depth"). Destroying
 * it puts the member back in the "never sent today" set, so the next tick — a
 * later manual run, a retry, or tomorrow's cron running against a stale `now` —
 * delivers today's digest a second time.
 *
 * WHAT THE USER IS TOLD: the leader sees `{"ok":true, sent:0, errors:1}` from
 * POST /api/brand/messaging/discord/send-digest-now (the route reports the
 * summary and only 500s if the whole sweep throws — the per-member catch at
 * :194-202 swallows this one), with no mention that anyone's marker was
 * cleared. The member is told nothing; they simply receive the same digest
 * twice.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping — the sweep is called directly with an injected
 * `now`):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   # step 2 below arms this lane's stub:
 *   curl -X POST -H 'content-type: application/json' \
 *     -d '{"discord":{"status":500}}' http://localhost:4101/qa/knobs
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-04-force-digest-failure-destroys-the-cron-marker.test.ts
 *
 * Invariant broken: one member, one digest, one day.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { runDailyDiscordDigest } from "@/worker/daily-discord-digest";

const ORG = "qa-dn04-org";
const CREATOR = "qa-dn04-creator";
const CHANNEL = "900000000000000041";
const STUB = process.env.QA_STUB_BASE ?? "http://localhost:4101";

/** dayIndex(now) — the same UTC bucket the digest uses. */
const NOW = new Date("2026-09-10T08:00:00.000Z");
const TODAY_DAY = Math.floor(NOW.getTime() / 86_400_000);

async function digestPostCount(): Promise<number> {
  const res = await fetch(`${STUB}/qa/recorded`);
  const json = (await res.json()) as { recorded: { method: string; path: string }[] };
  return json.recorded.filter(
    (r) =>
      r.method === "POST" &&
      r.path === `/discord/api/v10/channels/${CHANNEL}/messages`,
  ).length;
}

async function knob(body: unknown) {
  await fetch(`${STUB}/qa/knobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function wipe() {
  await prisma.weeklyGoal.deleteMany({ where: { creatorId: CREATOR } });
  await prisma.creatorViewSnapshot.deleteMany({ where: { creatorId: CREATOR } });
  await prisma.creatorApprovalChannel.deleteMany({ where: { creatorUserId: CREATOR } });
  await prisma.brandMembership.deleteMany({ where: { brandId: ORG } });
  await prisma.campaignMessaging.deleteMany({ where: { campaign: { brandId: ORG } } });
  await prisma.campaign.deleteMany({ where: { brandId: ORG } });
  await prisma.user.deleteMany({ where: { id: { in: [ORG, CREATOR] } } });
}

beforeAll(async () => {
  await wipe();
  await knob({ discord: { status: null } });
  await prisma.user.createMany({
    data: [
      { id: ORG, email: "dn04-org@qa.local", name: "DN04 Community", orgType: "COMMUNITY" },
      { id: CREATOR, email: "dn04@qa.local", name: "DN04 Creator" },
    ],
  });
  const campaign = await prisma.campaign.create({
    data: { id: "qa-dn04-campaign", brandId: ORG, userId: ORG, name: "DN04 master" },
  });
  const messaging = await prisma.campaignMessaging.create({
    data: {
      campaignId: campaign.id,
      platform: "DISCORD",
      guildId: "800000000000000041",
      botAccessToken: encrypt("qa-dn04-bot-token"),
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
    data: { brandId: ORG, creatorId: CREATOR, discordDigestEnabled: true },
  });
  // An open weekly goal is one of the five sections that make `hasContent`
  // true (lib/community/discord-digest.ts:442-447), so the cron has something
  // to send.
  await prisma.weeklyGoal.create({
    data: {
      id: "qa-dn04-goal",
      brandId: ORG,
      creatorId: CREATOR,
      title: "DN04 weekly goal",
      weekStartDate: new Date("2026-09-07T00:00:00.000Z"),
      dueDate: new Date("2026-09-13T00:00:00.000Z"),
    },
  });
});

afterAll(async () => {
  await knob({ discord: { status: null } });
  await wipe();
});

describe("discord-notifications-04 — a failed force-send clears the cron's marker", () => {
  it("delivers today's digest twice", async () => {
    const start = await digestPostCount();

    // 1. The 08:00 cron. One digest, marker stamped.
    const cron = await runDailyDiscordDigest(NOW);
    expect(cron.sent).toBe(1);
    expect(await digestPostCount()).toBe(start + 1);
    expect(
      (await prisma.brandMembership.findFirstOrThrow({
        where: { brandId: ORG, creatorId: CREATOR },
      })).discordDigestSentDay,
    ).toBe(TODAY_DAY);

    // 2. The leader clicks "Send digest now" and Discord answers 500.
    await knob({ discord: { status: 500 } });
    const manual = await runDailyDiscordDigest(NOW, { force: true, brandId: ORG });
    expect(manual.errors).toBe(1);
    expect(manual.sent).toBe(0);
    await knob({ discord: { status: null } });

    // 3. Any later tick on the SAME day. The member already has today's digest.
    const again = await runDailyDiscordDigest(NOW);

    expect(again.sent).toBe(0);
    expect(await digestPostCount()).toBe(start + 1);
  });
});

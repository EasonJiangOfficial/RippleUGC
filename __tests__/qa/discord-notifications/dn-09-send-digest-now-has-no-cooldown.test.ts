/**
 * discord-notifications-09 — a double-clicked "Send digest now" delivers the
 * whole roster the same digest twice, in the same second.
 *
 * `POST /api/brand/messaging/discord/send-digest-now` runs the entire sweep for
 * the caller's org inline, with `force: true`, and carries no rate limit, no
 * cooldown, and no idempotency key (app/api/brand/messaging/discord/
 * send-digest-now/route.ts:18-28). `force: true` is precisely what removes the
 * per-day `discordDigestSentDay` guard (worker/daily-discord-digest.ts:165-172),
 * so the ONLY thing standing between two POSTs and two fan-outs is the leader's
 * mouse.
 *
 * Two POSTs is not an exotic input: a double-click, a browser retry on a slow
 * response (the sweep runs inline and can take seconds for a large roster), or
 * two leaders of the same org clicking within a minute of each other.
 * `DIGEST_SENDS_PER_RUN_CAP` is 1000, so the blast radius is the roster.
 *
 * Every comparable action in this subsystem is bounded:
 *   - `/trending` takes a 300 s Redis NX cooldown per channel for a far smaller
 *     side effect (lib/discord/commands/handle.ts:656-666);
 *   - `POST /api/editor/withdrawals` is rate-limited 5/hour
 *     (app/api/editor/withdrawals/route.ts:58, :146-159);
 *   - the cron itself takes a Redis lock AND the per-day marker, described as
 *     "defense in depth" (worker/daily-discord-digest.ts:157-158).
 *
 * WHAT THE USER IS TOLD: the leader gets `{"ok":true,"sent":N,…}` twice and has
 * no way to know the second one duplicated the first. The members are told
 * nothing; they simply get the same embed twice.
 *
 * Repro (lane discord_notifications, db ripplev2_qa_discord_notifications,
 * WORKER_ROLES=housekeeping, no stub knobs — the route body is one call to
 * `runDailyDiscordDigest(new Date(), { force:true, brandId })`, driven here
 * directly so no brand session is needed):
 *   export QA_LANE=discord_notifications QA_PORT=3101 QA_STUB_PORT=4101
 *   scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts \
 *     __tests__/qa/discord-notifications/dn-09-send-digest-now-has-no-cooldown.test.ts
 *
 * Invariant broken: one member, one digest, one day — and the general rule this
 * subsystem otherwise follows, that a fan-out trigger a human can repeat is
 * bounded by something other than the human.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { runDailyDiscordDigest } from "@/worker/daily-discord-digest";

const ORG = "qa-dn09-org";
const MEMBERS = ["qa-dn09-m1", "qa-dn09-m2", "qa-dn09-m3"] as const;
const CHANNELS = ["900000000000009001", "900000000000009002", "900000000000009003"] as const;
const STUB = process.env.QA_STUB_BASE ?? "http://localhost:4101";
const NOW = new Date("2026-09-11T09:30:00.000Z");

async function digestPostCount(): Promise<number> {
  const res = await fetch(`${STUB}/qa/recorded`);
  const json = (await res.json()) as { recorded: { method: string; path: string }[] };
  return json.recorded.filter(
    (r) =>
      r.method === "POST" &&
      CHANNELS.some((c) => r.path === `/discord/api/v10/channels/${c}/messages`),
  ).length;
}

async function wipe() {
  await prisma.weeklyGoal.deleteMany({ where: { creatorId: { in: [...MEMBERS] } } });
  await prisma.creatorViewSnapshot.deleteMany({ where: { creatorId: { in: [...MEMBERS] } } });
  await prisma.creatorApprovalChannel.deleteMany({ where: { creatorUserId: { in: [...MEMBERS] } } });
  await prisma.brandMembership.deleteMany({ where: { brandId: ORG } });
  await prisma.campaignMessaging.deleteMany({ where: { campaign: { brandId: ORG } } });
  await prisma.campaign.deleteMany({ where: { brandId: ORG } });
  await prisma.user.deleteMany({ where: { id: { in: [ORG, ...MEMBERS] } } });
}

beforeAll(async () => {
  await wipe();
  await prisma.user.createMany({
    data: [
      { id: ORG, email: "dn09-org@qa.local", name: "DN09 Community", orgType: "COMMUNITY" },
      ...MEMBERS.map((id, i) => ({ id, email: `dn09-m${i}@qa.local`, name: `DN09 Member ${i}` })),
    ],
  });
  const campaign = await prisma.campaign.create({
    data: { id: "qa-dn09-campaign", brandId: ORG, userId: ORG, name: "DN09 master" },
  });
  const messaging = await prisma.campaignMessaging.create({
    data: {
      campaignId: campaign.id,
      platform: "DISCORD",
      guildId: "800000000000000091",
      botAccessToken: encrypt("qa-dn09-bot-token"),
    },
  });
  for (const [i, creatorUserId] of MEMBERS.entries()) {
    await prisma.creatorApprovalChannel.create({
      data: { campaignMessagingId: messaging.id, creatorUserId, channelId: CHANNELS[i] },
    });
    await prisma.brandMembership.create({
      data: { brandId: ORG, creatorId: creatorUserId, discordDigestEnabled: true },
    });
    await prisma.weeklyGoal.create({
      data: {
        brandId: ORG,
        creatorId: creatorUserId,
        title: `DN09 goal ${i}`,
        weekStartDate: new Date("2026-09-07T00:00:00.000Z"),
        dueDate: new Date("2026-09-13T00:00:00.000Z"),
      },
    });
  }
});

afterAll(wipe);

describe("discord-notifications-09 — the manual digest trigger", () => {
  it("is bounded by something other than how many times the leader clicks", async () => {
    // The route itself: no limiter of any kind between the session check and
    // the sweep.
    const route = readFileSync(
      path.join(process.cwd(), "app/api/brand/messaging/discord/send-digest-now/route.ts"),
      "utf8",
    );
    // Comments stripped — the docblock talks ABOUT idempotency it does not have.
    const code = route
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const limiter = /rateLimit|cooldown|withCronLock|setNX|acquireLock/i.test(code);

    const before = await digestPostCount();

    // A double-click: two POSTs in flight at once. The route body verbatim.
    await Promise.all([
      runDailyDiscordDigest(NOW, { force: true, brandId: ORG }),
      runDailyDiscordDigest(NOW, { force: true, brandId: ORG }),
    ]);

    const delivered = (await digestPostCount()) - before;

    expect({ delivered, roster: MEMBERS.length, routeHasLimiter: limiter }).toEqual({
      delivered: MEMBERS.length,
      roster: MEMBERS.length,
      routeHasLimiter: true,
    });
  });
});

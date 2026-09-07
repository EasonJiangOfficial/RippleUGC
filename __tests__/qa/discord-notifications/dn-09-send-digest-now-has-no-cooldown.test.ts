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
 *
 * ═══ RE-MEASURED 2026-09-06 — THE ROUTE HAS THE COOLDOWN; THIS TEST WAS NOT
 *     DRIVING THE ROUTE ══════════════════════════════════════════════════════
 *
 * `app/api/brand/messaging/discord/send-digest-now/route.ts` now takes
 * `checkRateLimit("send-digest-now:<brandId>", { maxRequests: 1, windowSec: 300,
 * failClosed: true })` before the sweep, keyed on the ORG (so two leaders of one
 * org share the budget — the thing protected is the roster's inbox, not a
 * session) and fail-closed (a Redis outage must not silently remove a ceiling on
 * externally-metered Discord calls).
 *
 * The source-scan half of this test already saw that and reported
 * `routeHasLimiter: true`. The behavioural half did not: it called
 * `runDailyDiscordDigest(…, { force: true })` twice directly, which is the
 * sweep, NOT the route — the comment "the route body verbatim" was true when it
 * was written and stopped being true when the limiter landed. Driving the sweep
 * to prove the route is unbounded proves nothing about the route; the sweep is
 * SUPPOSED to fan out when something asks it to.
 *
 * So it now drives the real exported `POST`, with only `requireBrandSession`
 * mocked (there is no brand session in a hunt process, and the session is not
 * what is under test). Two concurrent POSTs: one 200, one 429, and the roster
 * receives its digest ONCE. That is strictly stronger than the old form — it
 * exercises the limiter's atomicity under a genuine double-click rather than
 * grepping for the word — and it is still red on the defect, because a route
 * with no limiter answers 200 twice and delivers 2× the roster.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import IORedis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";

const ORG_ID = "qa-dn09-org";

// The only thing stubbed. `requireBrandSession` reads a NextAuth cookie that no
// hunt process has; every other line of the route — the limiter, its key, its
// window, its fail-closed flag and the sweep it guards — is the real one.
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: async () => ({
    userId: ORG_ID,
    brandId: ORG_ID,
    teamRole: "OWNER",
    error: null,
  }),
}));

const { POST } = await import(
  "@/app/api/brand/messaging/discord/send-digest-now/route"
);

const ORG = ORG_ID;
const MEMBERS = ["qa-dn09-m1", "qa-dn09-m2", "qa-dn09-m3"] as const;
const CHANNELS = ["900000000000009001", "900000000000009002", "900000000000009003"] as const;
const STUB = process.env.QA_STUB_BASE ?? "http://localhost:4101";

/**
 * The cooldown is 300 s and it lives in Redis, so a second run of this file
 * inside five minutes would be refused by the FIRST run's budget and would
 * report a false green (0 delivered, two 429s). Dropping the org's own key is
 * the setup step that makes the test say the same thing every time; it is
 * scoped to this org's key and touches nothing else in the lane.
 */
const COOLDOWN_KEY = `${getKeyPrefix()}rl:send-digest-now:${ORG_ID}`;
async function clearCooldown() {
  const redis = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
  });
  redis.on("error", () => {});
  try {
    await redis.connect();
    await redis.del(COOLDOWN_KEY);
  } finally {
    redis.disconnect();
  }
}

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
  await clearCooldown();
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
    // The route itself: a limiter must stand between the session check and the
    // sweep. Kept as a cheap structural canary alongside the behavioural proof —
    // it is what names the mechanism when the behaviour regresses.
    const route = readFileSync(
      path.join(process.cwd(), "app/api/brand/messaging/discord/send-digest-now/route.ts"),
      "utf8",
    );
    // Comments stripped — a docblock must not be able to talk its way to green.
    const code = route
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const limiter = /rateLimit|cooldown|withCronLock|setNX|acquireLock/i.test(code);

    const before = await digestPostCount();

    // A double-click: two POSTs to the REAL route, in flight at once.
    const [a, b] = await Promise.all([POST(), POST()]);
    const statuses = [a.status, b.status].sort();

    const delivered = (await digestPostCount()) - before;

    expect({ delivered, roster: MEMBERS.length, routeHasLimiter: limiter, statuses }).toEqual({
      delivered: MEMBERS.length,
      roster: MEMBERS.length,
      routeHasLimiter: true,
      // One click does the work; the second is refused, and told why.
      statuses: [200, 429],
    });
  });
});

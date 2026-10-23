/**
 * Community "Inspo channel", run for real on a QA Postgres lane
 * (handoffs/2026-10-22-community-discord-inspo-channel.md).
 *
 * The unit suites mock Prisma. These run the same code against the migrated
 * schema, so the database's OWN constraints answer:
 *   - one feed per org (the new @@unique([brandId])), Ripple's NULL feed exempt;
 *   - the sweep fans Ripple's drops out to a community, one row per
 *     (drop, channel), and a second sweep claims nothing (the real unique key);
 *   - a leader's re-save clears a Missing-permission stop and revives the
 *     refused delivery;
 *   - a re-save onto a NEW channel closes the deliveries already posted in the
 *     old one, in the same transaction, and leaves the never-posted ones;
 *   - the resume cron parks a switched-off community feed's rows but still
 *     re-enqueues Ripple's own (the real Prisma filter, not a mock's echo),
 *     Ripple's first;
 *   - a re-save revives only recent, channel-wide refusals;
 *   - a channel still named by another org's switched-off feed is released
 *     to the community whose server it is now; a live one is not;
 *   - two racing first saves both land, on ONE row;
 *   - disconnect switches the feed off.
 * Discord REST and the queue are mocked: nothing leaves the box.
 *
 *   scripts/qa/infra/createdb-lane.sh inspo_channel
 *   QA_LANE=inspo_channel QA_PORT=3100 scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/community-inspo-channel
 *   scripts/qa/infra/qa.sh tsx scripts/qa/infra/lane-db.mts drop inspo_channel
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  enqueueTrendDelivery: vi.fn(),
  select: vi.fn(),
  rest: {
    listGuildChannels: vi.fn(),
    fetchCurrentUser: vi.fn(),
    fetchGuildRoles: vi.fn(),
    fetchGuildMember: vi.fn(),
  },
}));
vi.mock("@/lib/queue", () => ({ enqueueTrendDelivery: h.enqueueTrendDelivery, enqueueTranscription: vi.fn() }));
vi.mock("@/lib/site-settings", () => ({ getTrendingDropsEnabled: () => Promise.resolve(true) }));
vi.mock("@/lib/discord/trending/select", () => ({ selectTrendingDropCandidatesForConfig: h.select }));
vi.mock("@/lib/discord/trending/formats-digest", () => ({ postFormatsDigest: () => Promise.resolve({ status: "empty" }) }));
vi.mock("@/lib/discord/rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/discord/rest")>()),
  ...h.rest,
}));
// The session guards are not under test here (the route suite covers them).
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader: vi.fn() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: vi.fn() }));

import { prisma as db } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { runTrendingDropResumeSweep, runTrendingDropSweep } from "@/worker/trending-drops";
import { saveInspoChannel } from "@/lib/community/inspo-channel";
import { removeDiscordConnection } from "@/lib/messaging/connect";
import { INSPO_REQUIRED_PERMISSIONS } from "@/lib/community/inspo-install";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.startsWith("/ripplev2_qa")) {
  throw Error("This suite writes and must run on a disposable local QA database");
}

const R = `ci01${Date.now().toString(36)}`;
const COMMUNITY = `${R}-community`;
const OTHER_ORG = `${R}-other`;
const RACER = `${R}-racer`;
const GUILD = "810000000000000001";
const RACER_GUILD = "810000000000000002";
const CHAN = `82${Date.now().toString().slice(-16)}`;
const CHAN_2 = `83${Date.now().toString().slice(-16)}`;
const PLATFORM_CHAN = `84${Date.now().toString().slice(-16)}`;
const CHAN_3 = `88${Date.now().toString().slice(-16)}`;
const RACER_CHAN = `89${Date.now().toString().slice(-16)}`;
const BOT = "850000000000000001";
const BOT_ROLE = "860000000000000001";
const NOW = new Date();
const DROPS = [
  { mediaIdentity: `TIKTOK:${R}-1`, sourceType: "TREND_VIDEO" as const, sourceId: `${R}-tv1`, postUrl: `https://x/${R}/1` },
  { mediaIdentity: `TIKTOK:${R}-2`, sourceType: "TREND_VIDEO" as const, sourceId: `${R}-tv2`, postUrl: `https://x/${R}/2` },
];

let platformFeedId = "";

async function wipe() {
  await db.discordTrendingFeedConfig.deleteMany({
    where: {
      OR: [
        { brandId: { in: [COMMUNITY, OTHER_ORG, RACER] } },
        { channelId: { in: [CHAN, CHAN_2, CHAN_3, RACER_CHAN, PLATFORM_CHAN] } },
      ],
    },
  });
  await db.campaignMessaging.deleteMany({ where: { campaign: { brandId: { in: [COMMUNITY, RACER] } } } });
  await db.campaign.deleteMany({ where: { brandId: { in: [COMMUNITY, RACER] } } });
  await db.user.deleteMany({ where: { id: { in: [COMMUNITY, OTHER_ORG, RACER] } } });
}

beforeAll(async () => {
  await wipe();
  await db.user.createMany({
    data: [
      { id: COMMUNITY, email: `${R}-c@qa.local`, name: "CI01 Community", role: "BRAND", orgType: "COMMUNITY" },
      { id: OTHER_ORG, email: `${R}-o@qa.local`, name: "CI01 Other", role: "BRAND", orgType: "COMMUNITY" },
      { id: RACER, email: `${R}-r@qa.local`, name: "CI01 Racer", role: "BRAND", orgType: "COMMUNITY" },
    ],
  });
  const racerCampaign = await db.campaign.create({
    data: { id: `${R}-racer-campaign`, brandId: RACER, userId: RACER, name: "CI01 racer master" },
  });
  await db.campaignMessaging.create({
    data: {
      campaignId: racerCampaign.id,
      platform: "DISCORD",
      guildId: RACER_GUILD,
      guildName: "CI01 Racer HQ",
      botAccessToken: encrypt("qa-ci01-racer-token"),
    },
  });
  const campaign = await db.campaign.create({
    data: { id: `${R}-campaign`, brandId: COMMUNITY, userId: COMMUNITY, name: "CI01 master" },
  });
  await db.campaignMessaging.create({
    data: {
      campaignId: campaign.id,
      platform: "DISCORD",
      guildId: GUILD,
      guildName: "CI01 HQ",
      botAccessToken: encrypt("qa-ci01-bot-token"),
    },
  });
  // Ripple's own feed for this suite. Other suites' platform feeds in the
  // lane are switched off for the sweep below and restored after.
  platformFeedId = (
    await db.discordTrendingFeedConfig.create({
      data: { brandId: null, channelId: PLATFORM_CHAN, enabled: true },
    })
  ).id;
});

afterAll(async () => {
  await wipe();
  await db.$disconnect();
});

beforeEach(() => {
  vi.clearAllMocks();
  h.rest.listGuildChannels.mockResolvedValue({
    ok: true,
    value: [
      { id: CHAN, name: "inspo", type: 0, permission_overwrites: [] },
      { id: CHAN_2, name: "inspo-2", type: 0, permission_overwrites: [] },
      { id: CHAN_3, name: "inspo-3", type: 0, permission_overwrites: [] },
      { id: RACER_CHAN, name: "racer", type: 0, permission_overwrites: [] },
    ],
  });
  h.rest.fetchCurrentUser.mockResolvedValue({ ok: true, value: { id: BOT } });
  h.rest.fetchGuildRoles.mockResolvedValue({
    ok: true,
    value: [
      { id: GUILD, name: "@everyone", position: 0, permissions: "0" },
      { id: BOT_ROLE, name: "Ripple", position: 1, permissions: INSPO_REQUIRED_PERMISSIONS.toString() },
    ],
  });
  h.rest.fetchGuildMember.mockResolvedValue({ ok: true, value: { roles: [BOT_ROLE] } });
});

describe("one feed per org — enforced by the database", () => {
  it("a second feed for the same org is refused (P2002); Ripple's brandId-NULL feeds are not", async () => {
    await db.discordTrendingFeedConfig.create({ data: { brandId: OTHER_ORG, channelId: `${CHAN}9` } });
    await expect(
      db.discordTrendingFeedConfig.create({ data: { brandId: OTHER_ORG, channelId: `${CHAN}8` } }),
    ).rejects.toMatchObject({ code: "P2002" });

    const extraPlatform = await db.discordTrendingFeedConfig.create({
      data: { brandId: null, channelId: `${CHAN}7` },
    });
    await db.discordTrendingFeedConfig.deleteMany({ where: { id: extraPlatform.id } });
    await db.discordTrendingFeedConfig.deleteMany({ where: { brandId: OTHER_ORG } });
  });
});

describe("the leader links a channel, the sweep fans Ripple's drops out", () => {
  it("links the channel on the community's own row, from its own server", async () => {
    const out = await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN, enabled: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.view).toMatchObject({ connected: true, guildName: "CI01 HQ", channelId: CHAN, enabled: true, status: "posting" });
    expect(h.rest.listGuildChannels).toHaveBeenCalledWith("qa-ci01-bot-token", GUILD);
    const row = await db.discordTrendingFeedConfig.findUnique({ where: { brandId: COMMUNITY } });
    expect(row).toMatchObject({ channelId: CHAN, channelName: "inspo", enabled: true, createdByUserId: COMMUNITY });
  });

  it("one row per (drop, channel); a second sweep claims nothing", async () => {
    // Only this suite's feeds take part; anything else live in the lane is parked.
    const parked = await db.discordTrendingFeedConfig.findMany({
      where: { enabled: true, id: { not: platformFeedId }, NOT: { brandId: COMMUNITY } },
      select: { id: true },
    });
    await db.discordTrendingFeedConfig.updateMany({ where: { id: { in: parked.map((p) => p.id) } }, data: { enabled: false } });
    try {
      h.select.mockResolvedValue(DROPS);
      await runTrendingDropSweep(NOW);

      const community = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
      const rows = await db.discordTrendDelivery.findMany({
        where: { feedConfigId: { in: [platformFeedId, community.id] } },
        orderBy: [{ feedConfigId: "asc" }, { mediaIdentity: "asc" }],
      });
      const byFeed = (id: string) => rows.filter((r) => r.feedConfigId === id).map((r) => r.mediaIdentity).sort();
      expect(byFeed(platformFeedId)).toEqual(DROPS.map((d) => d.mediaIdentity).sort());
      expect(byFeed(community.id)).toEqual(DROPS.map((d) => d.mediaIdentity).sort());
      expect(h.select).toHaveBeenCalledTimes(1); // Ripple's selection; the community mirrored it

      // Stamp a fresh day so both are due again: the ledger alone must refuse.
      await db.discordTrendingFeedConfig.updateMany({
        where: { id: { in: [platformFeedId, community.id] } },
        data: { lastDropDay: null },
      });
      h.enqueueTrendDelivery.mockClear();
      await runTrendingDropSweep(NOW);
      expect(h.enqueueTrendDelivery).not.toHaveBeenCalled();
      expect(await db.discordTrendDelivery.count({ where: { feedConfigId: community.id } })).toBe(2);
    } finally {
      await db.discordTrendingFeedConfig.updateMany({ where: { id: { in: parked.map((p) => p.id) } }, data: { enabled: true } });
    }
  });

  it("a re-save clears a Missing-permission stop and revives the refused delivery", async () => {
    const community = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
    const refused = await db.discordTrendDelivery.findFirstOrThrow({ where: { feedConfigId: community.id } });
    // What worker/trending-drops.ts writes on a 403 in this channel.
    await db.discordTrendDelivery.update({
      where: { id: refused.id },
      data: { status: "BLOCKED_PERMISSION", failedPhase: "EMBED", lastErrorKind: "forbidden", lastErrorCode: 403 },
    });
    await db.discordTrendingFeedConfig.update({
      where: { id: community.id },
      data: { blockedAt: NOW, blockedReason: "refused", blockedCode: 403 },
    });

    const out = await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN, enabled: undefined });
    expect(out.ok && out.revived).toBe(1);
    expect(await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { id: community.id } })).toMatchObject({
      blockedAt: null,
      blockedReason: null,
      blockedCode: null,
      enabled: true,
    });
    expect(await db.discordTrendDelivery.findUniqueOrThrow({ where: { id: refused.id } })).toMatchObject({
      status: "RETRYABLE",
      failedPhase: "EMBED",
      nextAttemptAt: null,
    });
    expect(h.enqueueTrendDelivery).toHaveBeenCalledWith(refused.id, { force: true });
  });

  it("a re-save onto a NEW channel closes what already posted in the old one; never-posted rows stay", async () => {
    const community = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
    const row = (mediaIdentity: string) => ({
      feedConfigId: community.id,
      mediaIdentity,
      sourceType: "TREND_VIDEO",
      sourceId: `${R}-x`,
      postUrl: `https://x/${R}/x`,
      trigger: "SCHEDULED",
      nonce: `${R}n`.slice(0, 16),
    });
    const posted = await db.discordTrendDelivery.create({
      data: { ...row(`TIKTOK:${R}-posted`), status: "EMBED_SENT", discordMessageId: "870000000000000001" },
    });
    const fresh = await db.discordTrendDelivery.create({ data: row(`TIKTOK:${R}-fresh`) });
    try {
      const out = await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN_2, enabled: undefined });
      expect(out.ok).toBe(true);
      expect(await db.discordTrendDelivery.findUniqueOrThrow({ where: { id: posted.id } })).toMatchObject({
        status: "FAILED_TERMINAL",
        lastErrorKind: "channel_changed",
        nextAttemptAt: null,
      });
      expect((await db.discordTrendDelivery.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("CLAIMED");
      expect((await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { id: community.id } })).channelId).toBe(CHAN_2);
    } finally {
      await db.discordTrendDelivery.deleteMany({ where: { id: { in: [posted.id, fresh.id] } } });
    }
  });

  it("the resume cron parks a switched-off community feed's rows, and still re-enqueues Ripple's own", async () => {
    const community = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
    const make = (feedConfigId: string, tag: string) =>
      db.discordTrendDelivery.create({
        data: {
          feedConfigId,
          mediaIdentity: `TIKTOK:${R}-${tag}`,
          sourceType: "TREND_VIDEO",
          sourceId: `${R}-${tag}`,
          postUrl: `https://x/${R}/${tag}`,
          trigger: "SCHEDULED",
          nonce: `${R}${tag}`.slice(0, 16),
          status: "RETRYABLE",
        },
      });
    const ripple = await make(platformFeedId, "resume-ripple");
    const parked = await make(community.id, "resume-community");
    await db.discordTrendingFeedConfig.updateMany({
      where: { id: { in: [platformFeedId, community.id] } },
      data: { enabled: false },
    });
    try {
      await runTrendingDropResumeSweep(new Date());
      const enqueued = h.enqueueTrendDelivery.mock.calls.map((c) => c[0]);
      expect(enqueued).toContain(ripple.id);
      expect(enqueued).not.toContain(parked.id);

      // Live again, and claimed EARLIER than Ripple's row: Ripple's still goes first.
      await db.discordTrendingFeedConfig.update({ where: { id: community.id }, data: { enabled: true } });
      await db.discordTrendDelivery.update({ where: { id: parked.id }, data: { claimedAt: new Date(Date.now() - 3_600_000) } });
      h.enqueueTrendDelivery.mockClear();
      await runTrendingDropResumeSweep(new Date());
      const order = h.enqueueTrendDelivery.mock.calls.map((c) => c[0]);
      expect(order.indexOf(ripple.id)).toBeGreaterThanOrEqual(0);
      expect(order.indexOf(parked.id)).toBeGreaterThan(order.indexOf(ripple.id));
    } finally {
      await db.discordTrendingFeedConfig.updateMany({
        where: { id: { in: [platformFeedId, community.id] } },
        data: { enabled: true },
      });
      await db.discordTrendDelivery.deleteMany({ where: { id: { in: [ripple.id, parked.id] } } });
    }
  });

  it("a re-save revives only recent, channel-wide refusals", async () => {
    const community = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
    const refusal = (tag: string, over: Record<string, unknown>) =>
      db.discordTrendDelivery.create({
        data: {
          feedConfigId: community.id,
          mediaIdentity: `TIKTOK:${R}-${tag}`,
          sourceType: "TREND_VIDEO",
          sourceId: `${R}-${tag}`,
          postUrl: `https://x/${R}/${tag}`,
          trigger: "SCHEDULED",
          nonce: `${R}${tag}`.slice(0, 16),
          status: "BLOCKED_PERMISSION",
          failedPhase: "EMBED",
          lastErrorKind: "forbidden",
          lastErrorCode: 403,
          ...over,
        },
      });
    const recent = await refusal("rv-recent", {});
    const stale = await refusal("rv-stale", { claimedAt: new Date(Date.now() - 10 * 86_400_000) });
    const threadGone = await refusal("rv-thread", {
      failedPhase: "THREAD",
      lastErrorKind: "not_found",
      lastErrorCode: 404,
      discordMessageId: "870000000000000009",
    });
    try {
      const out = await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN_2, enabled: undefined });
      expect(out.ok && out.revived).toBe(1);
      const status = async (id: string) => (await db.discordTrendDelivery.findUniqueOrThrow({ where: { id } })).status;
      expect(await status(recent.id)).toBe("RETRYABLE");
      expect(await status(stale.id)).toBe("BLOCKED_PERMISSION");
      expect(await status(threadGone.id)).toBe("BLOCKED_PERMISSION");
    } finally {
      await db.discordTrendDelivery.deleteMany({ where: { id: { in: [recent.id, stale.id, threadGone.id] } } });
    }
  });

  it("a channel still named by another org's switched-off feed is released to this community; a live one is not", async () => {
    // OTHER_ORG once posted into CHAN_3, then disconnected: its row keeps the channel id.
    const stale = await db.discordTrendingFeedConfig.create({
      data: { brandId: OTHER_ORG, channelId: CHAN_3, channelName: "inspo-3", enabled: false },
    });
    const out = await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN_3, enabled: undefined });
    expect(out.ok).toBe(true);
    expect(await db.discordTrendingFeedConfig.findUnique({ where: { id: stale.id } })).toBeNull();
    expect((await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } })).channelId).toBe(CHAN_3);

    // Back to CHAN_2, then a LIVE feed of another org on CHAN_3 keeps it.
    expect((await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN_2, enabled: undefined })).ok).toBe(true);
    const live = await db.discordTrendingFeedConfig.create({
      data: { brandId: OTHER_ORG, channelId: CHAN_3, channelName: "inspo-3", enabled: true },
    });
    try {
      const refused = await saveInspoChannel({ communityId: COMMUNITY, userId: COMMUNITY, channelId: CHAN_3, enabled: undefined });
      expect(refused).toEqual({ ok: false, status: 409, error: "That channel is already linked to another feed" });
      expect(await db.discordTrendingFeedConfig.findUnique({ where: { id: live.id } })).not.toBeNull();
      expect((await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } })).channelId).toBe(CHAN_2);
    } finally {
      await db.discordTrendingFeedConfig.deleteMany({ where: { id: live.id } });
    }
  });

  it("two racing first saves for one community both land, on ONE row", async () => {
    const results = await Promise.all([
      saveInspoChannel({ communityId: RACER, userId: RACER, channelId: RACER_CHAN, enabled: undefined }),
      saveInspoChannel({ communityId: RACER, userId: RACER, channelId: RACER_CHAN, enabled: undefined }),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(await db.discordTrendingFeedConfig.count({ where: { brandId: RACER } })).toBe(1);
  });

  it("disconnect removes the connection and switches the feed off, keeping its ledger", async () => {
    const before = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
    const { removed } = await removeDiscordConnection(COMMUNITY);
    expect(removed).toBe(true);
    expect(await db.campaignMessaging.count({ where: { campaign: { brandId: COMMUNITY } } })).toBe(0);
    const after = await db.discordTrendingFeedConfig.findUniqueOrThrow({ where: { brandId: COMMUNITY } });
    expect(after.enabled).toBe(false);
    expect(await db.discordTrendDelivery.count({ where: { feedConfigId: before.id } })).toBe(2);
  });
});

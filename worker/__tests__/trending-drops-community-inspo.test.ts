/**
 * worker/trending-drops.ts — community "Inspo channel" delivery
 * (handoffs/2026-10-22-community-discord-inspo-channel.md, D3).
 *
 *   - FAN-OUT: a community feed posts exactly the drops Ripple's own feed
 *     claimed today, one (feed, video) row each, and gets the formats digest;
 *     a BRAND org feed keeps its own selection.
 *   - IDEMPOTENT per (drop, channel): a second sweep claims nothing new.
 *   - ISOLATION: one community's failure never stops Ripple's feed or another
 *     community's.
 *   - STOP: a 403 in a community channel (a drop or its formats digest)
 *     blocks that feed (chip: Missing permission); a blocked or switched-off
 *     org feed sends nothing and is not re-enqueued; Ripple's own feed and
 *     BRAND org feeds keep their per-delivery behaviour.
 *   - CAP: the per-run cap bounds selection; a community's mirror is never
 *     cut by it, and a feed it cut short is not stamped as served.
 *   - RATE LIMITS: a 429 pauses its channel (or, when global, every channel)
 *     for retry_after, instead of walking every next job into the same limit,
 *     measured in REAL time (Date is faked here, and moved with `at()`).
 *   - RESUME: Ripple's own rows first, then org rows oldest claim first.
 *
 * Discord REST and every store are mocked; deliver.ts's state machine is real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  prisma: {
    discordTrendingFeedConfig: { findMany: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
    discordTrendDelivery: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), create: vi.fn(), delete: vi.fn() },
    trendVideo: { findUnique: vi.fn() },
    publicCreatorVideo: { findUnique: vi.fn() },
    user: { findMany: vi.fn(), findUnique: vi.fn() },
  },
  getTrendingDropsEnabled: vi.fn(),
  rest: {
    postChannelEmbed: vi.fn(),
    postChannelMessage: vi.fn(),
    createMessageThread: vi.fn(),
    postThreadMessage: vi.fn(),
    fetchChannelMessage: vi.fn(),
  },
  select: vi.fn(),
  enqueueTrendDelivery: vi.fn(),
  findCachedTranscript: vi.fn(),
  recordAlert: vi.fn(),
  postFormatsDigest: vi.fn(),
  getDiscordMembershipConfig: vi.fn(),
  resolveOrgDiscordConnection: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/site-settings", () => ({ getTrendingDropsEnabled: h.getTrendingDropsEnabled }));
vi.mock("@/lib/discord/rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/discord/rest")>()),
  ...h.rest,
}));
vi.mock("@/lib/messaging/http", () => ({ httpRequest: vi.fn() }));
vi.mock("@/lib/discord/trending/select", () => ({ selectTrendingDropCandidatesForConfig: h.select }));
vi.mock("@/lib/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queue")>()),
  enqueueTrendDelivery: h.enqueueTrendDelivery,
  enqueueTranscription: vi.fn(),
}));
vi.mock("@/lib/inspiration/transcript-lookup", () => ({ findCachedTranscript: h.findCachedTranscript }));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  currentAsrMinutesSpent: vi.fn().mockResolvedValue(0),
  resolvedDailyLimitMinutes: vi.fn().mockReturnValue(500),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: h.recordAlert }));
vi.mock("@/lib/discord/trending/formats-digest", () => ({ postFormatsDigest: h.postFormatsDigest }));
vi.mock("@/lib/discord/community-config", () => ({ getDiscordMembershipConfig: h.getDiscordMembershipConfig }));
vi.mock("@/lib/community/discord-digest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/community/discord-digest")>()),
  resolveOrgDiscordConnection: h.resolveOrgDiscordConnection,
}));

import {
  runTrendingDropSweep,
  runTrendingDropResumeSweep,
  processTrendDropJob,
  resetTrendDropRateLimits,
  TREND_DROP_ENQUEUES_PER_RUN_CAP,
} from "@/worker/trending-drops";
import { dayIndex } from "@/lib/community/discord-digest";
import { CHANNEL_REFUSED_BLOCK_REASON } from "@/lib/discord/trending/deliver";

const NOW = new Date("2026-10-22T15:00:00.000Z");
const TODAY_START = new Date(dayIndex(NOW) * 86_400_000);

/** Move the real clock (faked Date) to NOW + offset, and return that time. */
function at(offsetMs: number): Date {
  const d = new Date(NOW.getTime() + offsetMs);
  vi.setSystemTime(d);
  return d;
}

const PLATFORM = { id: "ripple", brandId: null, channelId: "ripple-chan", cadence: "DAILY", lastDropDay: 5, recencyDays: 14, maxPerDrop: 3, enabled: true, blockedAt: null };
const COMMUNITY_A = { id: "cfg-a", brandId: "community-a", channelId: "chan-a", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3, enabled: true, blockedAt: null };
const COMMUNITY_B = { id: "cfg-b", brandId: "community-b", channelId: "chan-b", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3, enabled: true, blockedAt: null };
const BRAND_ORG = { id: "cfg-brand", brandId: "brand-x", channelId: "chan-x", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3, enabled: true, blockedAt: null };

const DROPS = [
  { mediaIdentity: "TIKTOK:1", sourceType: "TREND_VIDEO", sourceId: "tv1", postUrl: "https://x/1" },
  { mediaIdentity: "TIKTOK:2", sourceType: "PUBLIC_CREATOR_VIDEO", sourceId: "pc2", postUrl: "https://x/2" },
];

/** A tiny ledger honouring @@unique([feedConfigId, mediaIdentity]). */
function fakeLedger() {
  const rows: Array<Record<string, unknown>> = [];
  h.prisma.discordTrendDelivery.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    if (rows.some((r) => r.feedConfigId === data.feedConfigId && r.mediaIdentity === data.mediaIdentity)) {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    }
    const row = { id: `del-${rows.length + 1}`, ...data };
    rows.push(row);
    return row;
  });
  // todaysPlatformDrops: what Ripple's own feed claimed today.
  h.prisma.discordTrendDelivery.findMany.mockImplementation(async () =>
    rows
      .filter((r) => r.feedConfigId === PLATFORM.id && r.trigger === "SCHEDULED")
      .map(({ mediaIdentity, sourceType, sourceId, postUrl }) => ({ mediaIdentity, sourceType, sourceId, postUrl })),
  );
  return rows;
}

function deliveryRow(config: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return {
    id: "d1",
    feedConfigId: config.id,
    status: "CLAIMED",
    failedPhase: null,
    discordMessageId: null,
    threadId: null,
    chunkCount: null,
    chunksSent: 0,
    attempts: 0,
    nextAttemptAt: null,
    lastErrorKind: null,
    lastErrorCode: null,
    lastErrorAt: null,
    claimedAt: NOW,
    completedAt: null,
    nonce: "nonce0000000000a",
    trigger: "SCHEDULED",
    postUrl: "https://x/1",
    sourceType: "TREND_VIDEO",
    sourceId: "tv1",
    mediaIdentity: "TIKTOK:1",
    config,
    ...over,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  resetTrendDropRateLimits();
  h.getTrendingDropsEnabled.mockResolvedValue(true);
  h.postFormatsDigest.mockResolvedValue({ status: "empty" });
  h.prisma.trendVideo.findUnique.mockResolvedValue(null);
  h.prisma.publicCreatorVideo.findUnique.mockResolvedValue(null);
  h.prisma.user.findMany.mockResolvedValue([{ id: "community-a" }, { id: "community-b" }]);
  h.prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
    orgType: where.id.startsWith("community") ? "COMMUNITY" : "BRAND",
  }));
  h.findCachedTranscript.mockResolvedValue(null);
  h.getDiscordMembershipConfig.mockReturnValue({ configured: true, value: { botToken: "ripple-tok", guildId: "ripple-guild" } });
  h.resolveOrgDiscordConnection.mockImplementation(async (orgId: string) => ({
    messagingId: `cm-${orgId}`,
    botToken: "org-tok",
    guildId: `guild-${orgId}`,
  }));
});

// ─── Fan-out ──────────────────────────────────────────────────────────────

describe("sweep fan-out to community channels", () => {
  it("each community feed claims exactly Ripple's drops, even when ordered before Ripple's feed", async () => {
    const rows = fakeLedger();
    // Fairness order puts the never-served communities first; Ripple's must still run first.
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([COMMUNITY_A, COMMUNITY_B, PLATFORM]);
    h.select.mockResolvedValue(DROPS);

    const summary = await runTrendingDropSweep(NOW);

    expect(h.select).toHaveBeenCalledTimes(1); // Ripple's selection only
    expect(h.select).toHaveBeenCalledWith(expect.objectContaining({ id: PLATFORM.id }));
    const byConfig = (id: string) => rows.filter((r) => r.feedConfigId === id).map((r) => r.mediaIdentity);
    expect(byConfig(PLATFORM.id)).toEqual(["TIKTOK:1", "TIKTOK:2"]);
    expect(byConfig(COMMUNITY_A.id)).toEqual(["TIKTOK:1", "TIKTOK:2"]);
    expect(byConfig(COMMUNITY_B.id)).toEqual(["TIKTOK:1", "TIKTOK:2"]);
    expect(rows.find((r) => r.feedConfigId === COMMUNITY_A.id && r.mediaIdentity === "TIKTOK:2")).toMatchObject({
      sourceType: "PUBLIC_CREATOR_VIDEO",
      sourceId: "pc2",
      trigger: "SCHEDULED",
    });
    expect(summary.claimed).toBe(6);
    expect(h.enqueueTrendDelivery).toHaveBeenCalledTimes(6);

    // The mirror reads Ripple's SCHEDULED claims from today only, once per sweep.
    expect(h.prisma.discordTrendDelivery.findMany).toHaveBeenCalledTimes(1);
    expect(h.prisma.discordTrendDelivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { trigger: "SCHEDULED", claimedAt: { gte: TODAY_START }, config: { brandId: null } },
      }),
    );
  });

  it("is idempotent per (drop, channel): a second sweep the same day claims nothing new", async () => {
    const rows = fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A]);
    h.select.mockResolvedValue(DROPS);
    await runTrendingDropSweep(NOW);
    h.enqueueTrendDelivery.mockClear();

    const again = await runTrendingDropSweep(NOW);
    expect(again.claimed).toBe(0);
    expect(h.enqueueTrendDelivery).not.toHaveBeenCalled();
    expect(rows).toHaveLength(4);
  });

  it("a BRAND org feed keeps its own selection; only COMMUNITY feeds mirror Ripple", async () => {
    fakeLedger();
    h.prisma.user.findMany.mockResolvedValue([]); // brand-x is not a community
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, BRAND_ORG]);
    h.select.mockResolvedValue(DROPS);
    await runTrendingDropSweep(NOW);
    expect(h.select).toHaveBeenCalledWith(expect.objectContaining({ id: BRAND_ORG.id }));
    expect(h.prisma.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["brand-x"] }, orgType: "COMMUNITY" },
      select: { id: true },
    });
  });

  it("a community feed gets the formats digest too, sent with its own server's token into its own channel", async () => {
    fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A]);
    h.select.mockResolvedValue([]);
    await runTrendingDropSweep(NOW);
    expect(h.postFormatsDigest).toHaveBeenCalledWith(
      expect.objectContaining({ feedConfigId: COMMUNITY_A.id, channelId: "chan-a", botToken: "org-tok" }),
    );
  });

  it("isolation: one community's claim blowing up never stops Ripple's feed or the next community", async () => {
    const rows = fakeLedger();
    const realCreate = h.prisma.discordTrendDelivery.create.getMockImplementation()!;
    h.prisma.discordTrendDelivery.create.mockImplementation(async (args: { data: Record<string, unknown> }) => {
      if (args.data.feedConfigId === COMMUNITY_A.id) throw new Error("db hiccup for A");
      return realCreate(args);
    });
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A, COMMUNITY_B]);
    h.select.mockResolvedValue(DROPS);

    const summary = await runTrendingDropSweep(NOW);
    expect(summary.errors).toBe(1);
    expect(rows.filter((r) => r.feedConfigId === PLATFORM.id)).toHaveLength(2);
    expect(rows.filter((r) => r.feedConfigId === COMMUNITY_B.id)).toHaveLength(2);
  });
});

// ─── The channel stop ─────────────────────────────────────────────────────

describe("a refused community channel stops until the leader re-saves", () => {
  it("a 403 on a community embed blocks THAT feed (blockedCode 403) and alerts once", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValue(deliveryRow(COMMUNITY_A));
    h.rest.postChannelEmbed.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "Missing Permissions" } });

    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    expect(h.prisma.discordTrendDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "BLOCKED_PERMISSION" }) }),
    );
    expect(h.prisma.discordTrendingFeedConfig.update).toHaveBeenCalledWith({
      where: { id: COMMUNITY_A.id },
      data: { blockedAt: NOW, blockedReason: CHANNEL_REFUSED_BLOCK_REASON, blockedCode: 403 },
    });
    expect(h.recordAlert).toHaveBeenCalledTimes(1);
  });

  it("a 403 on a missing thread permission blocks it the same way", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValue(
      deliveryRow(COMMUNITY_A, { status: "EMBED_SENT", discordMessageId: "m1", chunkCount: 1 }),
    );
    h.rest.createMessageThread.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "x" } });
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);
    expect(h.prisma.discordTrendingFeedConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: COMMUNITY_A.id }, data: expect.objectContaining({ blockedCode: 403 }) }),
    );
  });

  it("Ripple's own feed keeps its per-delivery block: no feed stop on a 403", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValue(deliveryRow(PLATFORM));
    h.rest.postChannelEmbed.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "x" } });
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);
    expect(h.prisma.discordTrendingFeedConfig.update).not.toHaveBeenCalled();
  });

  it.each([
    ["blocked", { ...COMMUNITY_A, blockedAt: NOW }],
    ["switched off / disconnected", { ...COMMUNITY_A, enabled: false }],
  ])("a %s feed sends nothing", async (_label, config) => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValue(deliveryRow(config));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);
    expect(h.rest.postChannelEmbed).not.toHaveBeenCalled();
    expect(h.resolveOrgDiscordConnection).not.toHaveBeenCalled();
    expect(h.prisma.discordTrendDelivery.update).not.toHaveBeenCalled();
  });

  it("the resume cron never re-enqueues rows of a switched-off or blocked ORG feed; Ripple's own rows still go", async () => {
    h.prisma.discordTrendDelivery.findMany.mockResolvedValue([]);
    await runTrendingDropResumeSweep(NOW);
    const wheres = h.prisma.discordTrendDelivery.findMany.mock.calls.map((c) => c[0].where.config);
    expect(wheres).toEqual([{ brandId: null }, { brandId: { not: null }, enabled: true, blockedAt: null }]);
  });

  it.each([
    ["switched off", { ...PLATFORM, enabled: false }],
    ["blocked", { ...PLATFORM, blockedAt: NOW }],
  ])("Ripple's own feed %s still sends an in-flight delivery, as it always did", async (_label, config) => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(config));
    h.rest.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "m1" } });
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);
    expect(h.rest.postChannelEmbed).toHaveBeenCalledWith("ripple-tok", "ripple-chan", expect.any(Object), expect.any(String), expect.any(Object));
  });

  it("a BRAND org feed keeps its per-delivery block on a 403: no channel stop", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(BRAND_ORG));
    h.rest.postChannelEmbed.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "x" } });
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);
    expect(h.prisma.discordTrendDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "BLOCKED_PERMISSION" }) }),
    );
    expect(h.prisma.discordTrendingFeedConfig.update).not.toHaveBeenCalled();
  });

  it("a blocked community does not hold up another community's delivery", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow({ ...COMMUNITY_A, blockedAt: NOW }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_B, { id: "d2" }));
    h.rest.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "m2" } });
    await processTrendDropJob({ kind: "deliver", deliveryId: "d2" }, NOW);
    expect(h.rest.postChannelEmbed).toHaveBeenCalledTimes(1);
    expect(h.rest.postChannelEmbed).toHaveBeenCalledWith("org-tok", "chan-b", expect.any(Object), "nonce0000000000a", { silent: false });
  });
});

// ─── The per-run cap ──────────────────────────────────────────────────────

describe("the per-run cap bounds selection, never the community mirror", () => {
  it("a community after the cap still gets the day's drops; a feed the cap cut short is not stamped", async () => {
    const rows = fakeLedger();
    h.prisma.user.findMany.mockResolvedValue([{ id: "community-a" }]);
    const flood = Array.from({ length: TREND_DROP_ENQUEUES_PER_RUN_CAP + 100 }, (_, i) => ({
      mediaIdentity: `TIKTOK:f${i}`,
      sourceType: "TREND_VIDEO",
      sourceId: `f${i}`,
      postUrl: `https://x/f${i}`,
    }));
    h.select.mockResolvedValueOnce(DROPS).mockResolvedValueOnce(flood);
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, BRAND_ORG, COMMUNITY_A]);

    const summary = await runTrendingDropSweep(NOW);

    const byConfig = (id: string) => rows.filter((r) => r.feedConfigId === id).length;
    expect(byConfig(PLATFORM.id)).toBe(2);
    expect(byConfig(BRAND_ORG.id)).toBe(TREND_DROP_ENQUEUES_PER_RUN_CAP - 2);
    expect(byConfig(COMMUNITY_A.id)).toBe(2);

    const stamped = h.prisma.discordTrendingFeedConfig.update.mock.calls
      .filter((c) => "lastDropDay" in c[0].data)
      .map((c) => c[0].where.id);
    expect(stamped).toEqual([PLATFORM.id, COMMUNITY_A.id]);
    expect(summary.skipped).toBe(1);
  });
});

// ─── The formats digest into a community channel ──────────────────────────

describe("the community formats digest honours the same stops", () => {
  const refused = (kind: string) => ({ status: "failed", errorKind: kind, failure: { kind, message: "x" } });

  it("a digest refused (403) in a community channel stops THAT feed; Ripple's own refusal does not", async () => {
    fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A]);
    h.select.mockResolvedValue([]);
    h.postFormatsDigest.mockResolvedValue(refused("forbidden"));

    await runTrendingDropSweep(NOW);

    const blocks = h.prisma.discordTrendingFeedConfig.update.mock.calls.filter((c) => "blockedAt" in c[0].data);
    expect(blocks).toEqual([
      [{ where: { id: COMMUNITY_A.id }, data: { blockedAt: NOW, blockedReason: CHANNEL_REFUSED_BLOCK_REASON, blockedCode: 403 } }],
    ]);
  });

  it("a community digest waits out a 429 pause on its channel", async () => {
    // A drop into chan-a just got a 429.
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_A, { id: "d0" }));
    h.rest.postChannelEmbed.mockResolvedValueOnce({
      ok: false,
      failure: { kind: "rate_limited", retryAfterMs: 60_000, global: false, message: "slow down" },
    });
    await processTrendDropJob({ kind: "deliver", deliveryId: "d0" }, NOW);

    fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A, COMMUNITY_B]);
    h.select.mockResolvedValue([]);
    await runTrendingDropSweep(at(1_000));

    const digestChannels = h.postFormatsDigest.mock.calls.map((c) => c[0].channelId);
    expect(digestChannels).toEqual(["ripple-chan", "chan-b"]);
  });

  it("a GLOBAL 429 on a digest pauses the trend-drop sends too", async () => {
    fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM]);
    h.select.mockResolvedValue([]);
    h.postFormatsDigest.mockResolvedValue({
      status: "failed",
      errorKind: "rate_limited",
      failure: { kind: "rate_limited", retryAfterMs: 5_000, global: true, message: "slow down" },
    });
    await runTrendingDropSweep(NOW);

    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_B, { id: "d9" }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d9" }, at(1_000));
    expect(h.rest.postChannelEmbed).not.toHaveBeenCalled();
  });
});

// ─── Rate limits across channels ──────────────────────────────────────────

describe("rate limits across channels", () => {
  const rateLimited = (global: boolean) => ({
    ok: false,
    failure: { kind: "rate_limited", retryAfterMs: 2_000, global, message: "slow down" },
  });

  it("a route 429 records retry_after on the row and pauses THAT channel only", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_A));
    h.rest.postChannelEmbed.mockResolvedValueOnce(rateLimited(false));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    const patch = h.prisma.discordTrendDelivery.update.mock.calls[0][0].data;
    expect(patch.status).toBe("RETRYABLE");
    expect(patch.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime() + 2_000);

    // Another drop for the SAME channel, inside the window: no Discord call, no attempt burnt.
    h.prisma.discordTrendDelivery.update.mockClear();
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_A, { id: "d2" }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d2" }, at(1_000));
    expect(h.rest.postChannelEmbed).toHaveBeenCalledTimes(1);
    expect(h.prisma.discordTrendDelivery.update).not.toHaveBeenCalled();

    // A DIFFERENT channel is not paused.
    h.rest.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "m3" } });
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_B, { id: "d3" }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d3" }, at(1_000));
    expect(h.rest.postChannelEmbed).toHaveBeenLastCalledWith("org-tok", "chan-b", expect.any(Object), expect.any(String), expect.any(Object));

    // Once retry_after has passed, the paused channel sends again.
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_A, { id: "d2" }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d2" }, at(2_500));
    expect(h.rest.postChannelEmbed).toHaveBeenLastCalledWith("org-tok", "chan-a", expect.any(Object), expect.any(String), expect.any(Object));
  });

  it("a GLOBAL 429 pauses every channel, Ripple's included, until retry_after", async () => {
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_A));
    h.rest.postChannelEmbed.mockResolvedValueOnce(rateLimited(true));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    for (const config of [COMMUNITY_B, PLATFORM]) {
      h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(config, { id: `d-${config.id}` }));
      await processTrendDropJob({ kind: "deliver", deliveryId: `d-${config.id}` }, at(1_000));
    }
    expect(h.rest.postChannelEmbed).toHaveBeenCalledTimes(1);

    h.rest.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "m9" } });
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(PLATFORM, { id: "d9" }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d9" }, at(2_500));
    expect(h.rest.postChannelEmbed).toHaveBeenCalledTimes(2);
  });

  it("a chunk 429 pauses the THREAD, not the parent channel", async () => {
    h.findCachedTranscript.mockResolvedValue({ transcript: "word ".repeat(50) });
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(
      deliveryRow(COMMUNITY_A, { status: "THREAD_CREATED", discordMessageId: "m1", threadId: "thread-1", chunkCount: 1 }),
    );
    h.rest.postThreadMessage.mockResolvedValueOnce(rateLimited(false));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    // The same thread, inside the window: no second chunk call.
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(
      deliveryRow(COMMUNITY_A, { id: "d1b", status: "THREAD_CREATED", discordMessageId: "m1", threadId: "thread-1", chunkCount: 1 }),
    );
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1b" }, at(1_000));
    expect(h.rest.postThreadMessage).toHaveBeenCalledTimes(1);

    // The parent channel is not paused.
    h.rest.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "m2" } });
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(COMMUNITY_A, { id: "d2" }));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d2" }, at(1_000));
    expect(h.rest.postChannelEmbed).toHaveBeenCalledWith("org-tok", "chan-a", expect.any(Object), expect.any(String), expect.any(Object));
  });
});

// ─── Review repairs ───────────────────────────────────────────────────────

describe("rate-limit pauses run on the real clock, not the sweep's start", () => {
  const globalLimit = { status: "failed", errorKind: "rate_limited", failure: { kind: "rate_limited", retryAfterMs: 5_000, global: true, message: "slow down" } };

  it("a global pause that ends DURING the sweep no longer skips the later community digests", async () => {
    fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A, COMMUNITY_B]);
    h.select.mockResolvedValue([]);
    h.postFormatsDigest.mockResolvedValueOnce(globalLimit).mockResolvedValue({ status: "empty" });
    // Each community's connection lookup takes 6 s of real time: the 5 s pause is over by then.
    h.resolveOrgDiscordConnection.mockImplementation(async (orgId: string) => {
      vi.setSystemTime(Date.now() + 6_000);
      return { messagingId: `cm-${orgId}`, botToken: "org-tok", guildId: `guild-${orgId}` };
    });

    await runTrendingDropSweep(NOW);

    expect(h.postFormatsDigest.mock.calls.map((c) => c[0].channelId)).toEqual(["ripple-chan", "chan-a", "chan-b"]);
  });

  it("a pause is stamped from the moment of the 429, not from a sweep that started long before", async () => {
    fakeLedger();
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM]);
    h.select.mockResolvedValue([]);
    h.postFormatsDigest.mockResolvedValue({
      status: "failed",
      errorKind: "rate_limited",
      failure: { kind: "rate_limited", retryAfterMs: 5_000, global: false, message: "slow down" },
    });
    at(60_000); // the sweep's `now` is a minute old when Ripple's digest gets the 429
    await runTrendingDropSweep(NOW);

    // Two seconds later, a drop into the same channel still waits.
    h.prisma.discordTrendDelivery.findUnique.mockResolvedValueOnce(deliveryRow(PLATFORM));
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, at(62_000));
    expect(h.rest.postChannelEmbed).not.toHaveBeenCalled();
  });
});

describe("a community mirrors only a Ripple run that finished", () => {
  it("Ripple's run failing part-way: no community claims a partial set, and none is stamped", async () => {
    const rows = fakeLedger();
    const realCreate = h.prisma.discordTrendDelivery.create.getMockImplementation()!;
    h.prisma.discordTrendDelivery.create.mockImplementation(async (args: { data: Record<string, unknown> }) => {
      if (args.data.feedConfigId === PLATFORM.id && args.data.mediaIdentity === "TIKTOK:2") throw new Error("db hiccup");
      return realCreate(args);
    });
    h.prisma.discordTrendingFeedConfig.findMany.mockResolvedValue([PLATFORM, COMMUNITY_A, COMMUNITY_B]);
    h.select.mockResolvedValue(DROPS);

    const summary = await runTrendingDropSweep(NOW);

    expect(rows.map((r) => `${r.feedConfigId}:${r.mediaIdentity}`)).toEqual([`${PLATFORM.id}:TIKTOK:1`]);
    const stamped = h.prisma.discordTrendingFeedConfig.update.mock.calls.filter((c) => "lastDropDay" in c[0].data);
    expect(stamped).toEqual([]);
    expect(h.postFormatsDigest).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ errors: 1, skipped: 2 });
  });
});

describe("the resume cron's order", () => {
  it("Ripple's own rows first, then org rows oldest claim first, inside one cap", async () => {
    h.prisma.discordTrendDelivery.findMany
      .mockResolvedValueOnce([{ id: "ripple-1" }])
      .mockResolvedValueOnce([{ id: "org-old" }, { id: "org-new" }]);
    const out = await runTrendingDropResumeSweep(NOW);

    const [ripple, orgs] = h.prisma.discordTrendDelivery.findMany.mock.calls.map((c) => c[0]);
    expect(ripple).toMatchObject({ orderBy: { claimedAt: "asc" }, take: TREND_DROP_ENQUEUES_PER_RUN_CAP });
    expect(orgs).toMatchObject({ orderBy: { claimedAt: "asc" }, take: TREND_DROP_ENQUEUES_PER_RUN_CAP - 1 });
    expect(h.enqueueTrendDelivery.mock.calls.map((c) => c[0])).toEqual(["ripple-1", "org-old", "org-new"]);
    expect(out).toEqual({ enqueued: 3 });
  });

  it("Ripple's rows filling the cap leave no slot to hand out", async () => {
    h.prisma.discordTrendDelivery.findMany.mockResolvedValueOnce(
      Array.from({ length: TREND_DROP_ENQUEUES_PER_RUN_CAP }, (_, i) => ({ id: `r${i}` })),
    );
    await runTrendingDropResumeSweep(NOW);
    expect(h.prisma.discordTrendDelivery.findMany).toHaveBeenCalledTimes(1);
  });
});

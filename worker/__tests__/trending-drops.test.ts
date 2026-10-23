/**
 * worker/trending-drops.ts (U7) — orchestration tests.
 *
 * Mocks prisma, the Discord REST transport, the kill switch, selection, the
 * queue producer, and the ASR budget peek — keeps `dayIndex`,
 * `claimTrendDelivery`, `nextAction`, and the other deliver.ts pure/DB-glue
 * functions REAL, so these tests exercise this module's ORCHESTRATION
 * (kill-switch gating, cadence, per-run cap, ordering, lastDropDay
 * ownership, resume-set membership, the manual-trigger flow) rather than
 * re-testing deliver.ts's own exhaustively-covered transition table.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, getTrendingDropsEnabledMock, restMocks, httpRequestMock, selectMock, enqueueTrendDeliveryMock, findCachedTranscriptMock, currentAsrMinutesSpentMock, resolvedDailyLimitMinutesMock, recordAlertMock, getDiscordMembershipConfigMock, resolveOrgDiscordConnectionMock } =
  vi.hoisted(() => ({
    prismaMock: {
      discordTrendingFeedConfig: { findMany: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
      discordTrendDelivery: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
        delete: vi.fn(),
      },
      trendVideo: { findUnique: vi.fn().mockResolvedValue(null) },
      publicCreatorVideo: { findUnique: vi.fn().mockResolvedValue(null) },
      // Which org feeds are COMMUNITY feeds (they mirror Ripple's drops).
      user: { findMany: vi.fn() },
    },
    getTrendingDropsEnabledMock: vi.fn(),
    restMocks: {
      postChannelEmbed: vi.fn(),
      postChannelMessage: vi.fn(),
      createMessageThread: vi.fn(),
      postThreadMessage: vi.fn(),
      fetchChannelMessage: vi.fn(),
    },
    httpRequestMock: vi.fn(),
    selectMock: vi.fn(),
    enqueueTrendDeliveryMock: vi.fn(),
    findCachedTranscriptMock: vi.fn(),
    currentAsrMinutesSpentMock: vi.fn(),
    resolvedDailyLimitMinutesMock: vi.fn(),
    recordAlertMock: vi.fn(),
    getDiscordMembershipConfigMock: vi.fn(),
    resolveOrgDiscordConnectionMock: vi.fn(),
  }));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/site-settings", () => ({ getTrendingDropsEnabled: getTrendingDropsEnabledMock }));
vi.mock("@/lib/discord/rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/discord/rest")>()),
  postChannelEmbed: restMocks.postChannelEmbed,
  postChannelMessage: restMocks.postChannelMessage,
  createMessageThread: restMocks.createMessageThread,
  postThreadMessage: restMocks.postThreadMessage,
  fetchChannelMessage: restMocks.fetchChannelMessage,
}));
vi.mock("@/lib/messaging/http", () => ({ httpRequest: httpRequestMock }));
vi.mock("@/lib/discord/trending/select", () => ({
  selectTrendingDropCandidatesForConfig: selectMock,
}));
vi.mock("@/lib/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/queue")>()),
  enqueueTrendDelivery: enqueueTrendDeliveryMock,
  enqueueTranscription: vi.fn(),
}));
vi.mock("@/lib/inspiration/transcript-lookup", () => ({
  findCachedTranscript: findCachedTranscriptMock,
}));
vi.mock("@/lib/inspiration/asr-budget", () => ({
  currentAsrMinutesSpent: currentAsrMinutesSpentMock,
  resolvedDailyLimitMinutes: resolvedDailyLimitMinutesMock,
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: recordAlertMock }));
const postFormatsDigestMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/discord/trending/formats-digest", () => ({ postFormatsDigest: postFormatsDigestMock }));
vi.mock("@/lib/discord/community-config", () => ({
  getDiscordMembershipConfig: getDiscordMembershipConfigMock,
}));
vi.mock("@/lib/community/discord-digest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/community/discord-digest")>()),
  resolveOrgDiscordConnection: resolveOrgDiscordConnectionMock,
}));

import {
  runTrendingDropSweep,
  runTrendingDropResumeSweep,
  processTrendDropJob,
  isConfigDue,
  toPhaseFailure,
  buildTrendDropEmbed,
  resetTrendDropRateLimits,
  TREND_DROP_ENQUEUES_PER_RUN_CAP,
} from "@/worker/trending-drops";
import { inspirationVideoUrl } from "@/lib/inspiration/deep-link";
import { dayIndex } from "@/lib/community/discord-digest";
import { claimTrendDelivery, MAX_PHASE_ATTEMPTS } from "@/lib/discord/trending/deliver";

const NOW = new Date("2026-08-15T15:00:00.000Z"); // a Saturday
const TODAY = dayIndex(NOW);

beforeEach(() => {
  vi.clearAllMocks();
  // The 429 pauses are module state: one test's rate limit must not pause the next.
  resetTrendDropRateLimits();
  prismaMock.user.findMany.mockResolvedValue([]);
  getTrendingDropsEnabledMock.mockResolvedValue(true);
  postFormatsDigestMock.mockResolvedValue({ status: "empty" });
  currentAsrMinutesSpentMock.mockResolvedValue(0);
  resolvedDailyLimitMinutesMock.mockReturnValue(500);
  getDiscordMembershipConfigMock.mockReturnValue({
    configured: true,
    value: { botToken: "bot-tok", guildId: "g1" },
  });
});

// ─── isConfigDue ────────────────────────────────────────────────────────

describe("isConfigDue", () => {
  it("DAILY: due when lastDropDay is null or before today", () => {
    expect(isConfigDue({ cadence: "DAILY", lastDropDay: null }, NOW, TODAY)).toBe(true);
    expect(isConfigDue({ cadence: "DAILY", lastDropDay: TODAY - 1 }, NOW, TODAY)).toBe(true);
    expect(isConfigDue({ cadence: "DAILY", lastDropDay: TODAY }, NOW, TODAY)).toBe(false);
  });

  it("WEEKLY: due only 7+ days after the last drop", () => {
    expect(isConfigDue({ cadence: "WEEKLY", lastDropDay: TODAY - 6 }, NOW, TODAY)).toBe(false);
    expect(isConfigDue({ cadence: "WEEKLY", lastDropDay: TODAY - 7 }, NOW, TODAY)).toBe(true);
  });

  it("WEEKDAYS: not due on a UTC Saturday/Sunday", () => {
    // NOW is a Saturday (2026-08-15).
    expect(isConfigDue({ cadence: "WEEKDAYS", lastDropDay: TODAY - 3 }, NOW, TODAY)).toBe(false);
    const monday = new Date("2026-08-17T15:00:00.000Z");
    expect(
      isConfigDue({ cadence: "WEEKDAYS", lastDropDay: dayIndex(monday) - 3 }, monday, dayIndex(monday)),
    ).toBe(true);
  });
});

// ─── toPhaseFailure — the ambiguous vs server_error disambiguation ───────

describe("toPhaseFailure", () => {
  it("maps a definite non-2xx status to server_error", () => {
    expect(toPhaseFailure({ kind: "unavailable", message: "x", status: 500 })).toEqual({
      kind: "server_error",
      code: 500,
    });
  });

  it("maps a statusless (network/timeout) unavailable to ambiguous", () => {
    expect(toPhaseFailure({ kind: "unavailable", message: "x" })).toEqual({ kind: "ambiguous" });
  });

  it("passes rate_limited's retryAfterMs through", () => {
    expect(
      toPhaseFailure({ kind: "rate_limited", retryAfterMs: 1234, global: false, message: "x" }),
    ).toEqual({ kind: "rate_limited", retryAfterMs: 1234 });
  });
});

// ─── runDeliveryLoop (via processTrendDropJob "deliver") ────────────────

describe("processTrendDropJob — deliver, kill switch", () => {
  it("kill switch OFF: zero Discord calls and zero DB reads of the delivery row", async () => {
    getTrendingDropsEnabledMock.mockResolvedValue(false);
    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    expect(prismaMock.discordTrendDelivery.findUnique).not.toHaveBeenCalled();
    expect(restMocks.postChannelEmbed).not.toHaveBeenCalled();
    expect(restMocks.createMessageThread).not.toHaveBeenCalled();
    expect(restMocks.postThreadMessage).not.toHaveBeenCalled();
    expect(restMocks.postChannelMessage).not.toHaveBeenCalled();
  });

  it("kill switch ON, CLAIMED row: sends the embed and advances to EMBED_SENT", async () => {
    const row = {
      id: "d1",
      feedConfigId: "cfg1",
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
      nonce: "abc123",
      postUrl: "https://instagram.com/p/xyz",
      sourceType: "TREND_VIDEO",
      sourceId: "tv1",
      config: { id: "cfg1", brandId: null, channelId: "chan1" },
    };
    prismaMock.discordTrendDelivery.findUnique.mockResolvedValue(row);
    restMocks.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "msg1" } });
    prismaMock.discordTrendingFeedConfig.findUnique.mockResolvedValue(null);

    // After the embed send, nextAction() will want to resolve the
    // transcript next; make that a miss so the loop stops cleanly there
    // (transcript-cache stays independently tested by select.test.ts /
    // deliver.test.ts — this test only proves the EMBED phase fired).
    findCachedTranscriptMock.mockResolvedValue(null);

    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    // A daily drop notifies as normal: only a backfill is sent silent.
    expect(restMocks.postChannelEmbed).toHaveBeenCalledWith("bot-tok", "chan1", expect.any(Object), "abc123", { silent: false });
    // The embed title and its "Open in Ripple" link land on the slide-out deep link.
    const sent = restMocks.postChannelEmbed.mock.calls[0][2];
    expect(sent.url).toBe(inspirationVideoUrl("tv1"));
    expect(sent.description).toContain(`[Open in Ripple →](${inspirationVideoUrl("tv1")})`);
    expect(prismaMock.discordTrendDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "d1" },
        data: expect.objectContaining({ status: "EMBED_SENT", discordMessageId: "msg1" }),
      }),
    );
  });

  it("a BACKFILL row sends its embed SILENT, so 500 backfilled videos push nothing to members' phones", async () => {
    const row = {
      id: "d1",
      feedConfigId: "cfg1",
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
      nonce: "abc123",
      trigger: "BACKFILL",
      postUrl: "https://instagram.com/p/xyz",
      sourceType: "TREND_VIDEO",
      sourceId: "tv1",
      config: { id: "cfg1", brandId: null, channelId: "chan1" },
    };
    prismaMock.discordTrendDelivery.findUnique.mockResolvedValue(row);
    restMocks.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "msg1" } });
    prismaMock.discordTrendingFeedConfig.findUnique.mockResolvedValue(null);

    // After the embed send, nextAction() will want to resolve the
    // transcript next; make that a miss so the loop stops cleanly there
    // (transcript-cache stays independently tested by select.test.ts /
    // deliver.test.ts — this test only proves the EMBED phase fired).
    findCachedTranscriptMock.mockResolvedValue(null);

    await processTrendDropJob({ kind: "deliver", deliveryId: "d1" }, NOW);

    expect(restMocks.postChannelEmbed).toHaveBeenCalledWith("bot-tok", "chan1", expect.any(Object), "abc123", { silent: true });
    // The embed title and its "Open in Ripple" link land on the slide-out deep link.
    const sent = restMocks.postChannelEmbed.mock.calls[0][2];
    expect(sent.url).toBe(inspirationVideoUrl("tv1"));
    expect(sent.description).toContain(`[Open in Ripple →](${inspirationVideoUrl("tv1")})`);
    expect(prismaMock.discordTrendDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "d1" },
        data: expect.objectContaining({ status: "EMBED_SENT", discordMessageId: "msg1" }),
      }),
    );
  });

  it("BACKFILL_NO_TRANSCRIPT row past its embed: completes with no transcript lookup and no ASR", async () => {
    const { enqueueTranscription } = await import("@/lib/queue");
    const row = {
      id: "d2",
      feedConfigId: "cfg1",
      status: "EMBED_SENT",
      failedPhase: null,
      discordMessageId: "msg1",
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
      nonce: "abc123",
      postUrl: "https://instagram.com/p/xyz",
      sourceType: "TREND_VIDEO",
      sourceId: "tv1",
      trigger: "BACKFILL_NO_TRANSCRIPT",
      config: { id: "cfg1", brandId: null, channelId: "chan1" },
    };
    prismaMock.discordTrendDelivery.findUnique.mockResolvedValue(row);

    await processTrendDropJob({ kind: "deliver", deliveryId: "d2" }, NOW);

    expect(findCachedTranscriptMock).not.toHaveBeenCalled();
    expect(enqueueTranscription).not.toHaveBeenCalled();
    expect(restMocks.createMessageThread).not.toHaveBeenCalled();
    expect(prismaMock.discordTrendDelivery.update).toHaveBeenCalledWith({
      where: { id: "d2" },
      data: expect.objectContaining({ status: "COMPLETE", chunkCount: 0, completedAt: NOW }),
    });
  });
});

// ─── runTrendingDropSweep — the ONLY lastDropDay writer ──────────────────

describe("runTrendingDropSweep", () => {
  it("stamps lastDropDay even when nothing is eligible (a quiet day is not a failure)", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    selectMock.mockResolvedValue([]);

    const summary = await runTrendingDropSweep(NOW);

    expect(prismaMock.discordTrendingFeedConfig.update).toHaveBeenCalledWith({
      where: { id: "cfg1" },
      data: { lastDropDay: TODAY, lastDropAt: NOW },
    });
    expect(summary).toEqual({ configsSwept: 1, configsDue: 1, claimed: 0, skipped: 0, errors: 0 });
  });

  it("claims candidates and enqueues one deliver job per claim", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    selectMock.mockResolvedValue([
      { mediaIdentity: "INSTAGRAM:a", sourceType: "TREND_VIDEO", sourceId: "tv1", postUrl: "https://x/a" },
      { mediaIdentity: "INSTAGRAM:b", sourceType: "TREND_VIDEO", sourceId: "tv2", postUrl: "https://x/b" },
    ]);
    prismaMock.discordTrendDelivery.create
      .mockResolvedValueOnce({ id: "del1" })
      .mockResolvedValueOnce({ id: "del2" });

    const summary = await runTrendingDropSweep(NOW);

    expect(enqueueTrendDeliveryMock).toHaveBeenCalledWith("del1");
    expect(enqueueTrendDeliveryMock).toHaveBeenCalledWith("del2");
    expect(summary.claimed).toBe(2);
  });

  it("orders the sweep least-recently-served first (nulls first)", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([]);
    await runTrendingDropSweep(NOW);
    expect(prismaMock.discordTrendingFeedConfig.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { enabled: true, blockedAt: null },
        orderBy: [{ lastDropDay: { sort: "asc", nulls: "first" } }],
      }),
    );
  });

  it("honours the per-run claim cap", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    const many = Array.from({ length: TREND_DROP_ENQUEUES_PER_RUN_CAP + 5 }, (_, i) => ({
      mediaIdentity: `INSTAGRAM:${i}`,
      sourceType: "TREND_VIDEO" as const,
      sourceId: `tv${i}`,
      postUrl: `https://x/${i}`,
    }));
    selectMock.mockResolvedValue(many);
    prismaMock.discordTrendDelivery.create.mockImplementation(({ data }: { data: { mediaIdentity: string } }) =>
      Promise.resolve({ id: data.mediaIdentity }),
    );

    const summary = await runTrendingDropSweep(NOW);
    expect(summary.claimed).toBe(TREND_DROP_ENQUEUES_PER_RUN_CAP);
    expect(enqueueTrendDeliveryMock).toHaveBeenCalledTimes(TREND_DROP_ENQUEUES_PER_RUN_CAP);
  });

  it("posts the formats digest after the platform drop, with the feed's channel and the platform token", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, channelId: "chan1", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    selectMock.mockResolvedValue([]);
    postFormatsDigestMock.mockResolvedValue({ status: "sent", formatIds: ["f1"], messageId: "m1" });

    const summary = await runTrendingDropSweep(NOW);

    expect(postFormatsDigestMock).toHaveBeenCalledWith({
      feedConfigId: "cfg1",
      channelId: "chan1",
      botToken: "bot-tok",
      maxPerDrop: 3,
      day: TODAY,
      now: NOW,
    });
    expect(summary.errors).toBe(0);
  });

  it("formats digest: skipped for org feeds and while the kill switch is off", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "org", brandId: "b1", channelId: "c", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    selectMock.mockResolvedValue([]);
    await runTrendingDropSweep(NOW);
    expect(postFormatsDigestMock).not.toHaveBeenCalled();

    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, channelId: "c", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    getTrendingDropsEnabledMock.mockResolvedValue(false);
    await runTrendingDropSweep(NOW);
    expect(postFormatsDigestMock).not.toHaveBeenCalled();
  });

  it("formats digest: skipped when the video drop failed, and its own throw is counted, not propagated", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, channelId: "c", cadence: "DAILY", lastDropDay: null, recencyDays: 14, maxPerDrop: 3 },
    ]);
    selectMock.mockRejectedValueOnce(new Error("feed down"));
    expect((await runTrendingDropSweep(NOW)).errors).toBe(1);
    expect(postFormatsDigestMock).not.toHaveBeenCalled();

    selectMock.mockResolvedValue([]);
    postFormatsDigestMock.mockRejectedValueOnce(new Error("db down"));
    const summary = await runTrendingDropSweep(NOW);
    expect(summary.errors).toBe(1);
    expect(prismaMock.discordTrendingFeedConfig.update).toHaveBeenCalled();
  });

  it("skips configs that are not due today", async () => {
    prismaMock.discordTrendingFeedConfig.findMany.mockResolvedValue([
      { id: "cfg1", brandId: null, cadence: "DAILY", lastDropDay: TODAY, recencyDays: 14, maxPerDrop: 3 },
    ]);
    const summary = await runTrendingDropSweep(NOW);
    expect(selectMock).not.toHaveBeenCalled();
    expect(prismaMock.discordTrendingFeedConfig.update).not.toHaveBeenCalled();
    expect(summary.configsDue).toBe(0);
  });
});

// ─── runTrendingDropResumeSweep — includes CLAIMED (deviation, flagged) ──

describe("runTrendingDropResumeSweep", () => {
  it("scans CLAIMED plus the plan's five statuses, and gates on nextAttemptAt", async () => {
    // Ripple's own rows, then the org feeds' rows (worker/trending-drops.ts).
    prismaMock.discordTrendDelivery.findMany
      .mockResolvedValueOnce([{ id: "d1" }])
      .mockResolvedValueOnce([{ id: "d2" }]);

    const summary = await runTrendingDropResumeSweep(NOW);

    expect(prismaMock.discordTrendDelivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: [
              "CLAIMED",
              "RETRYABLE",
              "AWAITING_TRANSCRIPT",
              "EMBED_SENT",
              "THREAD_CREATED",
              "UNKNOWN_SEND_RESULT",
            ],
          },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: NOW } }],
        }),
      }),
    );
    expect(enqueueTrendDeliveryMock).toHaveBeenCalledTimes(2);
    expect(summary).toEqual({ enqueued: 2 });
  });
});

// ─── manual-trigger — the /trending work + the 15-min follow-up seam ────

describe("processTrendDropJob — manual-trigger", () => {
  const baseData = {
    kind: "manual-trigger" as const,
    feedConfigId: "cfg1",
    interactionToken: "tok-abc",
    applicationId: "app1",
    requestedAt: NOW.toISOString(),
  };

  it("claims candidates, enqueues a deliver job per claim, and PATCHes a summary follow-up", async () => {
    prismaMock.discordTrendingFeedConfig.findUnique.mockResolvedValue({
      id: "cfg1",
      enabled: true,
      blockedAt: null,
      recencyDays: 14,
      maxPerDrop: 3,
    });
    selectMock.mockResolvedValue([
      { mediaIdentity: "INSTAGRAM:a", sourceType: "TREND_VIDEO", sourceId: "tv1", postUrl: "https://x/a" },
    ]);
    prismaMock.discordTrendDelivery.create.mockResolvedValue({ id: "del1" });
    httpRequestMock.mockResolvedValue(undefined);

    await processTrendDropJob(baseData, NOW);

    expect(enqueueTrendDeliveryMock).toHaveBeenCalledWith("del1");
    expect(httpRequestMock).toHaveBeenCalledWith(
      expect.stringContaining("/webhooks/app1/tok-abc/messages/@original"),
      expect.objectContaining({
        method: "PATCH",
        body: expect.stringContaining("Queued 1 trending video"),
      }),
    );
  });

  it("reports nothing new when selection is empty, without erroring", async () => {
    prismaMock.discordTrendingFeedConfig.findUnique.mockResolvedValue({
      id: "cfg1",
      enabled: true,
      blockedAt: null,
      recencyDays: 14,
      maxPerDrop: 3,
    });
    selectMock.mockResolvedValue([]);
    httpRequestMock.mockResolvedValue(undefined);

    await processTrendDropJob(baseData, NOW);

    expect(enqueueTrendDeliveryMock).not.toHaveBeenCalled();
    expect(httpRequestMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: expect.stringContaining("No new trending videos") }),
    );
  });

  it("skips the follow-up PATCH once the interaction token is past its safety window, and records it", async () => {
    prismaMock.discordTrendingFeedConfig.findUnique.mockResolvedValue({
      id: "cfg1",
      enabled: true,
      blockedAt: null,
      recencyDays: 14,
      maxPerDrop: 3,
    });
    selectMock.mockResolvedValue([]);

    const late = new Date(NOW.getTime() + 14 * 60_000 + 1000); // just past the 14-min safety line
    await processTrendDropJob(baseData, late);

    expect(httpRequestMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ code: "DISCORD_TREND_DROP_FOLLOWUP_EXPIRED" }),
    );
  });
});

// ─── Inventory-leak fix (codex stop-gate, 2026-08-14) ────────────────────
//
// `@@unique([feedConfigId, mediaIdentity])` makes a DiscordTrendDelivery
// row's mere EXISTENCE the "already handled" signal for selection
// (select.ts's findDeliveredMediaIdentitiesReal — same query shape asserted
// against directly below, since these tests mock select.ts's own producer
// function elsewhere in this file). A row that reaches FAILED_TERMINAL
// before ever posting an embed would otherwise hold that key FOREVER with
// no resume path — pure, invisible data loss. These tests use a STATEFUL
// fake table (not the usual one-shot mockResolvedValue) so create/update/
// delete/findMany all observe the SAME row across multiple
// processTrendDropJob ticks, exactly like the real database would.
describe("inventory-leak fix — FAILED_TERMINAL without a post releases the claim", () => {
  function fakeDeliveryTable(configId: string) {
    const table = new Map<string, Record<string, unknown>>();
    const CONFIG = { id: configId, brandId: null, channelId: "chan1" };

    prismaMock.discordTrendDelivery.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => {
        const dup = [...table.values()].some(
          (r) => r.feedConfigId === data.feedConfigId && r.mediaIdentity === data.mediaIdentity,
        );
        if (dup) {
          const err = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          throw err;
        }
        const row = {
          attempts: 0,
          chunksSent: 0,
          discordMessageId: null,
          threadId: null,
          chunkCount: null,
          failedPhase: null,
          lastErrorKind: null,
          lastErrorCode: null,
          lastErrorAt: null,
          completedAt: null,
          nextAttemptAt: null,
          claimedAt: NOW,
          id: `del-${table.size + 1}`,
          ...data,
        };
        table.set(row.id as string, row);
        return row;
      },
    );
    prismaMock.discordTrendDelivery.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        const row = table.get(where.id);
        return row ? { ...row, config: CONFIG } : null;
      },
    );
    prismaMock.discordTrendDelivery.update.mockImplementation(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = table.get(where.id);
        if (!row) throw new Error(`no row ${where.id}`);
        Object.assign(row, data);
        return row;
      },
    );
    prismaMock.discordTrendDelivery.delete.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        table.delete(where.id);
        return {};
      },
    );
    prismaMock.discordTrendDelivery.findMany.mockImplementation(
      async ({ where }: { where: { feedConfigId: string; mediaIdentity: { in: string[] } } }) =>
        [...table.values()].filter(
          (r) =>
            r.feedConfigId === where.feedConfigId &&
            where.mediaIdentity.in.includes(r.mediaIdentity as string),
        ),
    );
    return table;
  }

  it("an embed that never sends (repeated definite 5xx) deletes the row — the media is selectable again", async () => {
    const table = fakeDeliveryTable("cfg1");
    restMocks.postChannelEmbed.mockResolvedValue({
      ok: false,
      failure: { kind: "unavailable", message: "down", status: 500 },
    });

    const claim = await claimTrendDelivery(
      prismaMock as never,
      {
        feedConfigId: "cfg1",
        mediaIdentity: "INSTAGRAM:a",
        sourceType: "TREND_VIDEO",
        sourceId: "tv1",
        postUrl: "https://x/a",
        trigger: "SCHEDULED",
      },
      NOW,
    );
    if (!claim.claimed) throw new Error("claim unexpectedly refused");
    const deliveryId = claim.delivery.id as string;

    // Each tick's failure persists a RETRYABLE backoff and stops (§6.2:
    // "persist, do not sleep") — drive enough real ticks, each far enough
    // apart to clear the previous backoff+jitter, to exhaust the ceiling.
    let now = NOW;
    for (let i = 0; i <= MAX_PHASE_ATTEMPTS; i++) {
      await processTrendDropJob({ kind: "deliver", deliveryId }, now);
      now = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    }

    expect(table.has(deliveryId)).toBe(false);
    expect(recordAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ code: "DISCORD_TREND_DROP_EMBED_ABANDONED" }),
    );

    // THE real question (per the coordinator): can this media ever be
    // dropped again? Assert against the SAME query select.ts's
    // findDeliveredMediaIdentitiesReal issues to decide "already handled".
    const stillTreatedAsDelivered = await prismaMock.discordTrendDelivery.findMany({
      where: { feedConfigId: "cfg1", mediaIdentity: { in: ["INSTAGRAM:a"] } },
    });
    expect(stillTreatedAsDelivered).toEqual([]);
  });

  it("a plain 403 (BLOCKED_PERMISSION, not a 401) is NOT auto-released — it stays excluded until an explicit retry, and the SAME row recovers", async () => {
    const table = fakeDeliveryTable("cfg1");
    restMocks.postChannelEmbed.mockResolvedValue({
      ok: false,
      failure: { kind: "forbidden", message: "missing permission" },
    });

    const claim = await claimTrendDelivery(
      prismaMock as never,
      {
        feedConfigId: "cfg1",
        mediaIdentity: "INSTAGRAM:b",
        sourceType: "TREND_VIDEO",
        sourceId: "tv2",
        postUrl: "https://x/b",
        trigger: "SCHEDULED",
      },
      NOW,
    );
    if (!claim.claimed) throw new Error("claim unexpectedly refused");
    const deliveryId = claim.delivery.id as string;

    await processTrendDropJob({ kind: "deliver", deliveryId }, NOW);
    expect(table.get(deliveryId)?.status).toBe("BLOCKED_PERMISSION");

    // Correctly still excluded — deleting here would re-select this media on
    // the very next sweep and hit the SAME still-broken permission again,
    // exactly the every-tick retry noise BLOCKED_PERMISSION exists to avoid
    // (plan §4.2). It is preserved for an explicit admin "Retry now".
    const excludedWhileBlocked = await prismaMock.discordTrendDelivery.findMany({
      where: { feedConfigId: "cfg1", mediaIdentity: { in: ["INSTAGRAM:b"] } },
    });
    expect(excludedWhileBlocked).toHaveLength(1);

    // Simulate the U9 "Retry now" action (app/api/.../trending-feed/retry) —
    // flips status back to RETRYABLE, preserving failedPhase — then a fresh
    // attempt that now succeeds (the admin fixed the permission in Discord).
    await prismaMock.discordTrendDelivery.update({
      where: { id: deliveryId },
      data: { status: "RETRYABLE", nextAttemptAt: null },
    });
    restMocks.postChannelEmbed.mockResolvedValue({ ok: true, value: { id: "msg1" } });
    findCachedTranscriptMock.mockResolvedValue(null); // stop right after the embed for this test

    await processTrendDropJob({ kind: "deliver", deliveryId }, NOW);

    const finalRow = table.get(deliveryId);
    expect(finalRow?.status).not.toBe("FAILED_TERMINAL");
    expect(finalRow?.discordMessageId).toBe("msg1");
  });
});

// ─── buildTrendDropEmbed — the Ripple deep link ─────────────────────────

describe("buildTrendDropEmbed — links into the inspiration slide-out", () => {
  const item = {
    platform: "TIKTOK",
    creatorHandle: "maker",
    caption: "watch this",
    thumbnailUrl: "https://cdn.example/t.jpg",
    viewCount: 1000,
    likeCount: 10,
    commentCount: 1,
    postedAt: new Date("2026-08-14T00:00:00.000Z"),
  };
  const ripple = "https://www.rippleugc.com/inspiration?video=pcv9";
  const post = "https://www.tiktok.com/@maker/video/1";

  it("title url is the Ripple deep link; description has Open in Ripple AND the original post", () => {
    const e = buildTrendDropEmbed(item, post, ripple);
    expect(e.url).toBe(ripple);
    expect(e.description).toContain("watch this");
    expect(e.description).toContain(`[Open in Ripple →](${ripple})`);
    expect(e.description).toContain(`[Watch on TikTok](${post})`);
    expect(e.thumbnail).toEqual({ url: "https://cdn.example/t.jpg" });
  });

  it("still links both ways when the source row is gone (item null)", () => {
    const e = buildTrendDropEmbed(null, post, ripple);
    expect(e.url).toBe(ripple);
    expect(e.description).toContain(`[Open in Ripple →](${ripple})`);
    expect(e.description).toContain(`](${post})`);
  });
});

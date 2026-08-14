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
      discordTrendDelivery: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
      trendVideo: { findUnique: vi.fn().mockResolvedValue(null) },
      publicCreatorVideo: { findUnique: vi.fn().mockResolvedValue(null) },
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
  TREND_DROP_ENQUEUES_PER_RUN_CAP,
} from "@/worker/trending-drops";
import { dayIndex } from "@/lib/community/discord-digest";

const NOW = new Date("2026-08-15T15:00:00.000Z"); // a Saturday
const TODAY = dayIndex(NOW);

beforeEach(() => {
  vi.clearAllMocks();
  getTrendingDropsEnabledMock.mockResolvedValue(true);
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

    expect(restMocks.postChannelEmbed).toHaveBeenCalledWith("bot-tok", "chan1", expect.any(Object), "abc123");
    expect(prismaMock.discordTrendDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "d1" },
        data: expect.objectContaining({ status: "EMBED_SENT", discordMessageId: "msg1" }),
      }),
    );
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
    prismaMock.discordTrendDelivery.findMany.mockResolvedValue([{ id: "d1" }, { id: "d2" }]);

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

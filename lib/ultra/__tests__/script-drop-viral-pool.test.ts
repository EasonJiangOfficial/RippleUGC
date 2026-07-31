/**
 * lib/ultra/__tests__/script-drop-viral-pool.test.ts — Ultra viral-script P1,
 * §3.1 durable viral pool (fixes G1/G6).
 *
 * Covers the NEW three-tier cascade added to `processCampaign`:
 *   1. campaign-linked inspiration (existing)
 *   2. brand fallback (existing)
 *   3. NEW niche-matched viral pool — TrendVideo (nicheId) ∪ PublicCreatorVideo
 *      (via creator.popularNicheId), TrendingFormat-aware provenance stamped
 *      onto `ScheduledPost.trendingFormatId` when the video's enriched
 *      `format` label matches a currently-published TrendingFormat for the
 *      niche.
 *
 * Also pins: the planner-row `ScheduledPost.create()` write shape stays
 * byte-compatible (every pre-existing field unchanged) with exactly one
 * ADDITIVE field (`trendingFormatId`), and the "no pool at all" vs "pool
 * exhausted by dedupe" skip-email distinction (plan §7 CONCERNS).
 *
 * Prisma is mocked; rankInspirationVideos/selectFromTieredPools are REAL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  listSources: vi.fn(),
  linkReferenceVideo: vi.fn(),
  enqueueEmail: vi.fn(),
  recordAlert: vi.fn(),
  adminRecipients: vi.fn(),
}));

const prismaMock = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  scheduledPost: {
    count: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    findFirst: vi.fn(),
  },
  campaignRefreshLink: { findMany: vi.fn() },
  trendVideo: { findMany: vi.fn() },
  publicCreatorVideo: { findMany: vi.fn() },
  trendingFormatNiche: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSourcesFromTargets: (...a: unknown[]) => h.listSources(...a),
}));
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: (...a: unknown[]) => h.linkReferenceVideo(...a),
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => h.enqueueEmail(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));
vi.mock("@/lib/admin-recipients", () => ({
  adminRecipients: (...a: unknown[]) => h.adminRecipients(...a),
}));

import { runUltraScriptDrop } from "@/lib/ultra/script-drop";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const NOW = new Date("2026-07-13T07:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");

function emptyInspirationAndFallback() {
  h.listSources.mockResolvedValue([]);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
}

// Ultra viral-script P2 — this suite pins PRE-P2 (verbatim) behavior and
// must stay deterministic regardless of an ambient OPENAI_API_KEY in the
// shell env (script-drop.ts gates its LLM personalization on
// `hasOpenAIKey()`); see script-drop-llm-adaptation.test.ts for the P2 suite.
const originalOpenAiKey = process.env.OPENAI_API_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.OPENAI_API_KEY;
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.findMany.mockResolvedValue([]); // no dedupe exclusions
  prismaMock.scheduledPost.create.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.delete.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatNiche.findMany.mockResolvedValue([]);
  h.listSources.mockResolvedValue([]);
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
  h.adminRecipients.mockResolvedValue(["admin@example.com"]);
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
});

describe("runUltraScriptDrop — niche-matched viral pool, tier 3 (P1 §3.1, fixes G1/G6)", () => {
  it("falls through to the niche viral pool ONLY when tiers 1+2 can't fill the deficit", async () => {
    emptyInspirationAndFallback(); // tier 1 + tier 2 both empty
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "tv-1",
        caption: "trend caption",
        transcript: "trend script",
        viewCount: 20_000,
        postedAt: new Date("2026-07-12T00:00:00.000Z"),
        format: null,
      },
    ]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    // The tier-3 query was consulted with the campaign's niche.
    expect(prismaMock.trendVideo.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.trendVideo.findMany.mock.calls[0][0].where.nicheId).toBe("niche-1");
    // Linked as TREND_VIDEO (not hardcoded PUBLIC_CREATOR_VIDEO).
    expect(h.linkReferenceVideo).toHaveBeenCalledWith("post-1", "TREND_VIDEO", "tv-1", "u1");
  });

  it("does NOT query the niche pool when tier 1 alone already fills the deficit", async () => {
    h.listSources.mockResolvedValue([
      {
        videos: [
          {
            id: "v1",
            caption: "cap",
            transcript: "script",
            viewCount: 5000,
            postedAt: new Date("2026-07-01T00:00:00.000Z"),
          },
        ],
      },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    expect(prismaMock.trendVideo.findMany).not.toHaveBeenCalled();
    expect(prismaMock.publicCreatorVideo.findMany).not.toHaveBeenCalled();
  });

  it("does NOT query the niche pool when the campaign has no nicheId", async () => {
    emptyInspirationAndFallback();
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(0);
    expect(summary.skippedNoInspiration).toBe(1);
    expect(prismaMock.trendVideo.findMany).not.toHaveBeenCalled();
  });

  it("prefers the higher-trendScore niche-pool video (ordering assertion)", async () => {
    emptyInspirationAndFallback();
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);
    // "cold" has a much higher raw view count but is old (heavy recency
    // decay); "hot" is fresh with high velocity. trendScore = views/hour ×
    // recencyDecay, so "hot" must outrank "cold" here.
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "cold",
        caption: "cold cap",
        transcript: "cold script",
        viewCount: 5_000_000,
        postedAt: new Date("2026-01-01T00:00:00.000Z"),
        format: null,
      },
      {
        id: "hot",
        caption: "hot cap",
        transcript: "hot script",
        viewCount: 500_000,
        postedAt: new Date("2026-07-12T22:00:00.000Z"), // 9h before NOW
        format: null,
      },
    ]);

    await runUltraScriptDrop(NOW);

    expect(h.linkReferenceVideo).toHaveBeenCalledWith("post-1", "TREND_VIDEO", "hot", "u1");
  });

  it("draws from PublicCreatorVideo via the creator's popularNicheId, requiring a transcript", async () => {
    emptyInspirationAndFallback();
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      {
        id: "pcv-1",
        caption: "pcv caption",
        transcript: "pcv script",
        viewCount: 8000,
        postedAt: new Date("2026-07-12T00:00:00.000Z"),
        format: null,
      },
    ]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    expect(prismaMock.publicCreatorVideo.findMany.mock.calls[0][0].where).toMatchObject({
      creator: { popularNicheId: "niche-1" },
      transcript: { not: null },
    });
    expect(h.linkReferenceVideo).toHaveBeenCalledWith("post-1", "PUBLIC_CREATOR_VIDEO", "pcv-1", "u1");
  });

  it("stamps trendingFormatId when the video's `format` label matches a published TrendingFormat for the niche", async () => {
    emptyInspirationAndFallback();
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "tv-1",
        caption: "cap",
        transcript: "script",
        viewCount: 9000,
        postedAt: new Date("2026-07-12T00:00:00.000Z"),
        format: "  Street Interview  ", // whitespace/case should still match
      },
    ]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([
      { formatId: "format-abc", format: { name: "street interview" } },
    ]);

    await runUltraScriptDrop(NOW);

    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.trendingFormatId).toBe("format-abc");
  });

  it("leaves trendingFormatId null when the video's format label matches NO published TrendingFormat", async () => {
    emptyInspirationAndFallback();
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "tv-1",
        caption: "cap",
        transcript: "script",
        viewCount: 9000,
        postedAt: new Date("2026-07-12T00:00:00.000Z"),
        format: "some unrecognized format",
      },
    ]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([
      { formatId: "format-abc", format: { name: "street interview" } },
    ]);

    await runUltraScriptDrop(NOW);

    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.trendingFormatId).toBeNull();
  });

  it("tier-1/tier-2 picks NEVER get a trendingFormatId, even if the campaign has a nicheId", async () => {
    h.listSources.mockResolvedValue([
      {
        videos: [
          {
            id: "v1",
            caption: "cap",
            transcript: "script",
            viewCount: 5000,
            postedAt: new Date("2026-07-01T00:00:00.000Z"),
          },
        ],
      },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: "niche-1" },
        ],
      },
    ]);

    await runUltraScriptDrop(NOW);

    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.trendingFormatId).toBeNull();
  });
});

describe("runUltraScriptDrop — planner-row write shape stays byte-compatible (P1)", () => {
  it("ScheduledPost.create data carries every pre-existing field unchanged, plus exactly one additive field", async () => {
    h.listSources.mockResolvedValue([
      {
        videos: [
          {
            id: "v1",
            caption: "Buy now #ad deal",
            transcript: "Say hello and smile",
            viewCount: 1000,
            postedAt: new Date("2026-07-01T00:00:00.000Z"),
          },
        ],
      },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);

    await runUltraScriptDrop(NOW);

    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    // Ultra viral-script P2 adds exactly two more additive fields
    // (scriptModel/scriptGeneratedAt — null here, no OPENAI_API_KEY
    // configured for this suite) — same precedent as P1's trendingFormatId.
    expect(Object.keys(data).sort()).toEqual(
      [
        "id",
        "userId",
        "campaignId",
        "description",
        "script",
        "scheduledAt",
        "status",
        "creativePhase",
        "ultraScriptDroppedAt",
        "sortOrder",
        "trendingFormatId",
        "scriptModel",
        "scriptGeneratedAt",
      ].sort(),
    );
    expect(data.userId).toBe("u1");
    expect(data.campaignId).toBe("camp-A");
    expect(data.description).toBe("Buy now deal");
    expect(data.script).toBe("Say hello and smile");
    expect(data.status).toBe("SCHEDULED");
    expect(data.creativePhase).toBe("NOT_STARTED");
    expect(data.ultraScriptDroppedAt).toBe(NOW);
    expect(data.vaGridManaged).toBeUndefined();
    expect(data.trendingFormatId).toBeNull();
    expect(data.scriptModel).toBeNull();
    expect(data.scriptGeneratedAt).toBeNull();
  });
});

describe("runUltraScriptDrop — empty pool vs pool-exhausted skip semantics (plan §7 CONCERNS)", () => {
  it("'no-pool': zero candidates across every tier → generic no-inspiration copy", async () => {
    emptyInspirationAndFallback();
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.skippedNoInspiration).toBe(1);
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const { html } = h.enqueueEmail.mock.calls[0][0];
    expect(html).toContain("No inspiration videos");
    expect(html).not.toContain("already been used");
  });

  it("'pool-exhausted': candidates exist but the 90-day dedupe ate all of them → distinct copy", async () => {
    h.listSources.mockResolvedValue([
      {
        videos: [
          {
            id: "v1",
            caption: "cap",
            transcript: "script",
            viewCount: 1000,
            postedAt: new Date("2026-07-01T00:00:00.000Z"),
          },
        ],
      },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u1",
        email: "creator@example.com",
        ...ENTITLED_MANAGED_CREATOR,
        name: "Creator",
        campaigns: [
          { id: "camp-A", name: "Alpha", dailyVideos: 1, createdAt: PAST, brandId: null, nicheId: null },
        ],
      },
    ]);
    // v1 is the ONLY candidate and it was already used — pool existed, now exhausted.
    prismaMock.scheduledPost.findMany.mockResolvedValue([{ referenceVideoId: "v1" }]);

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.skippedNoInspiration).toBe(1);
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const { html } = h.enqueueEmail.mock.calls[0][0];
    expect(html).toContain("already been used");
  });
});

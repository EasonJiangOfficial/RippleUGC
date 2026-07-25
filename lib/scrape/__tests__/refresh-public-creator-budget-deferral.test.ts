/**
 * Tests for refreshPublicCreator's budget-exhaustion branch (inspiration-fix
 * FIX 3) — coverage round: this branch shipped with zero direct tests.
 *
 * `isBudgetExhaustedError` classifies a Looter2/tiktok-api23 daily-budget
 * gate throw, and refreshPublicCreator's catch block then branches on `tier`:
 *   - BULK (cron/rotation via scrapeQueue): silent deferral — `deferred:true`,
 *     NO scrapeError stamped (no red "Couldn't fetch" chip for a routine,
 *     cost-control defer), lastScrapedAt UNCHANGED (keeps oldest-first
 *     rotation priority so tomorrow's tick re-queues it first).
 *   - INTERACTIVE (user-triggered): a friendly INTERACTIVE_BUDGET_SCRAPE_ERROR
 *     message IS stamped, and lastScrapedAt DOES advance (stops the
 *     "Fetching videos…" spinner, preserves the 5-min re-scrape cache).
 * A REGRESSION GUARD proves a non-budget error still takes the ORIGINAL
 * failure path (raw message stamped, lastScrapedAt advances) regardless of
 * tier — the budget branch must never swallow a genuine failure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";
import { TikTokApi23BudgetExhaustedError } from "@/lib/scrape/tiktok-api23-budget";

const findUniqueMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() =>
  vi.fn<
    (args: {
      where: { id: string };
      data: { lastScrapedAt?: Date; scrapeError?: string | null };
    }) => Promise<Record<string, never>>
  >(async () => ({})),
);
const findManyVideos = vi.hoisted(() =>
  vi.fn<() => Promise<Array<{ platformVideoId: string }>>>(async () => []),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: updateMock,
    },
    publicCreatorVideo: {
      findMany: findManyVideos,
      upsert: vi.fn(async () => ({})),
    },
    // PFM-preferred probe (real pfm-preferred.ts module runs unmocked below)
    // — no connected account, so it always falls through to the scrape path.
    connectedAccount: { findFirst: vi.fn(async () => null) },
    platformPost: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  },
}));

const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrapeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: (...args: unknown[]) => tiktokScrapeMock(...args),
}));
// Profile-endpoint sync (followerCount/profilePicUrl) is a separate billed
// RapidAPI call — stub it out so this suite never reaches for a real network
// call (its own concern is budget deferral on the video-scrape path).
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));

vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
  // Keep the REAL pure helpers (thumbnailMirrorFields, isDurableThumbnailUrl)
  // and stub ONLY the network+S3 call, so the durable/ephemeral distinction
  // this suite relies on is computed by production code, not re-implemented
  // here. The stub reports every non-null url as successfully mirrored.
  const actual = await vi.importActual<
    typeof import("@/lib/inspiration/thumbnail-mirror")
  >("@/lib/inspiration/thumbnail-mirror");
  return {
    ...actual,
    mirrorThumbnails: async (
      items: ReadonlyArray<{ key: string; url: string | null }>,
    ) => items.map((it) => ({ url: it.url, durable: it.url != null })),
  };
});
vi.mock("@/lib/queue", () => ({
  popularCreatorEnrichQueue: { add: vi.fn(async () => ({ id: "job" })) },
}));
vi.mock("@/lib/inspiration/enrichment-batch-run", () => ({
  upsertEnrichmentBatch: vi.fn(async () => undefined),
}));

let refreshPublicCreator: typeof import("@/lib/scrape/refresh-public-creator").refreshPublicCreator;
let INTERACTIVE_BUDGET_SCRAPE_ERROR: string;

const IG_CREATOR = { id: "c-ig", platform: "INSTAGRAM", username: "ig-user" };
const TT_CREATOR = { id: "c-tt", platform: "TIKTOK", username: "tt-user" };

beforeEach(async () => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "test-key";
  findManyVideos.mockResolvedValue([]);
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
  INTERACTIVE_BUDGET_SCRAPE_ERROR = mod.INTERACTIVE_BUDGET_SCRAPE_ERROR;
});

describe("refreshPublicCreator — budget deferral, BULK tier", () => {
  it("Instagram: returns deferred:true, no error, NO scrapeError stamped, lastScrapedAt UNCHANGED", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 500, 500),
    );

    const result = await refreshPublicCreator("c-ig", "bulk");

    expect(result).toEqual({
      creatorId: "c-ig",
      username: "ig-user",
      platform: "INSTAGRAM",
      videosFound: 0,
      deferred: true,
    });
    expect(result.error).toBeUndefined();
    // The whole point of a silent bulk deferral — no DB write AT ALL, so the
    // creator keeps its oldest-first rotation priority for tomorrow's tick.
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("TikTok: returns deferred:true, no error, NO scrapeError stamped, lastScrapedAt UNCHANGED", async () => {
    findUniqueMock.mockResolvedValueOnce(TT_CREATOR);
    tiktokScrapeMock.mockRejectedValueOnce(
      new TikTokApi23BudgetExhaustedError("bulk", 300, 300),
    );

    const result = await refreshPublicCreator("c-tt", "bulk");

    expect(result).toEqual({
      creatorId: "c-tt",
      username: "tt-user",
      platform: "TIKTOK",
      videosFound: 0,
      deferred: true,
    });
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe("refreshPublicCreator — budget deferral, INTERACTIVE tier", () => {
  it("Instagram: stamps INTERACTIVE_BUDGET_SCRAPE_ERROR and DOES advance lastScrapedAt", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("interactive", 500, 500),
    );

    const result = await refreshPublicCreator("c-ig", "interactive");

    expect(result).toEqual({
      creatorId: "c-ig",
      username: "ig-user",
      platform: "INSTAGRAM",
      videosFound: 0,
      error: INTERACTIVE_BUDGET_SCRAPE_ERROR,
    });
    expect(result.deferred).toBeUndefined();
    expect(updateMock).toHaveBeenCalledTimes(1);
    const [call] = updateMock.mock.calls;
    expect(call[0]).toMatchObject({
      where: { id: "c-ig" },
      data: { scrapeError: INTERACTIVE_BUDGET_SCRAPE_ERROR },
    });
    // lastScrapedAt IS advanced (a real Date, not null/unset) — stops the
    // "Fetching videos…" spinner and preserves the 5-min re-scrape cache.
    expect(call[0].data.lastScrapedAt).toBeInstanceOf(Date);
  });

  it("defaults to 'interactive' when no tier is passed at all (the direct-API-route caller shape)", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("interactive", 500, 500),
    );

    const result = await refreshPublicCreator("c-ig");

    expect(result.deferred).toBeUndefined();
    expect(result.error).toBe(INTERACTIVE_BUDGET_SCRAPE_ERROR);
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it("TikTok: stamps the friendly message and advances lastScrapedAt", async () => {
    findUniqueMock.mockResolvedValueOnce(TT_CREATOR);
    tiktokScrapeMock.mockRejectedValueOnce(
      new TikTokApi23BudgetExhaustedError("interactive", 300, 300),
    );

    const result = await refreshPublicCreator("c-tt", "interactive");

    expect(result.error).toBe(INTERACTIVE_BUDGET_SCRAPE_ERROR);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-tt" },
      data: {
        lastScrapedAt: expect.any(Date),
        scrapeError: INTERACTIVE_BUDGET_SCRAPE_ERROR,
      },
    });
  });

  it("the friendly message never leaks the raw gate error text (honest but non-scary)", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    const raw = new Looter2BudgetExhaustedError("interactive", 499, 500);
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(raw);

    const result = await refreshPublicCreator("c-ig", "interactive");

    expect(result.error).not.toContain("Looter2");
    expect(result.error).not.toContain(raw.message);
    expect(result.error).toBe(INTERACTIVE_BUDGET_SCRAPE_ERROR);
  });
});

describe("refreshPublicCreator — REGRESSION GUARD: a non-budget error is NOT classified as a deferral", () => {
  it("bulk tier: a generic scrape failure still stamps scrapeError with its OWN message and advances lastScrapedAt (no silent swallow)", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(
      new Error("RapidAPI 500 — upstream error"),
    );

    const result = await refreshPublicCreator("c-ig", "bulk");

    expect(result.deferred).toBeUndefined();
    expect(result.error).toBe("RapidAPI 500 — upstream error");
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-ig" },
      data: {
        lastScrapedAt: expect.any(Date),
        scrapeError: "RapidAPI 500 — upstream error",
      },
    });
  });

  it("interactive tier: a generic scrape failure stamps its own raw message, not the budget-friendly one", async () => {
    findUniqueMock.mockResolvedValueOnce(TT_CREATOR);
    tiktokScrapeMock.mockRejectedValueOnce(new Error("network timeout"));

    const result = await refreshPublicCreator("c-tt", "interactive");

    expect(result.error).toBe("network timeout");
    expect(result.error).not.toBe(INTERACTIVE_BUDGET_SCRAPE_ERROR);
  });

  it("MUTATION SMOKE: an error merely NAMED like a budget error (wrong class) must NOT be classified as a deferral", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    class FakeBudgetExhaustedError extends Error {
      constructor() {
        super("Looter2 daily call budget exhausted for tier=bulk (spent=1, dailyLimit=1)");
        this.name = "Looter2BudgetExhaustedError";
      }
    }
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(new FakeBudgetExhaustedError());

    const result = await refreshPublicCreator("c-ig", "bulk");

    // `isBudgetExhaustedError` is an `instanceof` check, not a message/name
    // sniff — a look-alike error must fall through to the generic failure
    // path (stamped scrapeError), never a silent `deferred:true`.
    expect(result.deferred).toBeUndefined();
    expect(result.error).toBeDefined();
    expect(updateMock).toHaveBeenCalled();
  });
});

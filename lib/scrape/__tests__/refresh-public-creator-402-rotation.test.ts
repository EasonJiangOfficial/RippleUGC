/**
 * Regression coverage for the scrape-402 head-of-line starvation fix
 * (lib/scrape/refresh-public-creator.ts's `Looter2PaymentRequiredError`
 * branch).
 *
 * BEFORE the fix: a per-creator terminal HTTP 402 never stamped
 * `lastScrapedAt`. Combined with the rotation's
 * `orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } }` selection, a
 * creator that always fails with 402 sorted FIRST forever — re-consuming the
 * same rotation slot on every tick and starving every other creator
 * (including creators on an entirely different, separately-budgeted
 * platform) out of a turn. A production simulation found TikTok receiving
 * ZERO slots for 22 consecutive ticks for exactly this reason.
 *
 * AFTER the fix: the 402 branch stamps BOTH `lastScrapedAt` AND
 * `scrapeError` (`PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR`) before rethrowing
 * the typed error. `scrapeError` must be non-null here — a follow-up
 * verifier finding caught that `lastScrapedAt` set + `scrapeError` null is
 * exactly the state app/api/campaigns/[id]/inspiration/route.ts's
 * `needsScrape` check documents as impossible: a creator that 402'd (0
 * videos) and got added to a campaign during the outage would read as
 * "already scraped, no error" and never be retried. This is proven two ways
 * below:
 *   1. Direct unit test of `refreshPublicCreator`'s 402 branch.
 *   2. A rotation SIMULATION: N consecutive "pick the oldest, scrape it"
 *      cycles against an in-memory creator set where creator A always 402s —
 *      demonstrating directly that A does not monopolize every cycle.
 *
 * A companion REGRESSION GUARD proves the BULK-tier daily-budget-exhaustion
 * branch (a totally different code path, `isBudgetExhaustedError`) is
 * untouched by this fix — that branch intentionally does NOT stamp
 * lastScrapedAt, because it fires BEFORE any request goes out and blocks the
 * WHOLE tier uniformly, so leaving it unstamped is fair (see that branch's
 * own comment in refresh-public-creator.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Looter2PaymentRequiredError } from "@/lib/scrape/looter2";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";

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
vi.mock("@/lib/scrape/public-creator-profile-sync", () => ({
  syncPublicCreatorProfile: vi.fn(async () => null),
}));
vi.mock("@/lib/inspiration/thumbnail-mirror", async () => {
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
let PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR: string;

const IG_CREATOR = { id: "c-ig", platform: "INSTAGRAM", username: "ig-user" };
const TT_CREATOR = { id: "c-tt", platform: "TIKTOK", username: "tt-user" };

beforeEach(async () => {
  vi.clearAllMocks();
  process.env.RAPIDAPI_KEY = "test-key";
  findManyVideos.mockResolvedValue([]);
  const mod = await import("@/lib/scrape/refresh-public-creator");
  refreshPublicCreator = mod.refreshPublicCreator;
  PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR = mod.PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR;
});

describe("refreshPublicCreator — terminal HTTP 402 (Looter2PaymentRequiredError)", () => {
  it("stamps lastScrapedAt AND scrapeError (PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR), and still rethrows the typed error", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    const err402 = new Looter2PaymentRequiredError(
      "/user-feeds",
      "RapidAPI plan exhausted",
    );
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(err402);

    await expect(refreshPublicCreator("c-ig", "bulk")).rejects.toBe(err402);

    expect(updateMock).toHaveBeenCalledTimes(1);
    const [call] = updateMock.mock.calls;
    expect(call[0]).toEqual({
      where: { id: "c-ig" },
      data: {
        lastScrapedAt: expect.any(Date),
        scrapeError: PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR,
      },
    });
    // scrapeError MUST be non-null — app/api/campaigns/[id]/inspiration/
    // route.ts's `needsScrape` check treats lastScrapedAt-set +
    // scrapeError-null as "already scraped, healthy", so a 402 row that left
    // scrapeError null would never be retried once added to a campaign.
    expect(call[0].data.scrapeError).toBeTruthy();
  });

  it("still stamps lastScrapedAt and scrapeError even on the interactive tier (the branch does not depend on tier)", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    const err402 = new Looter2PaymentRequiredError("/user-feeds", "exhausted");
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(err402);

    await expect(refreshPublicCreator("c-ig", "interactive")).rejects.toBe(
      err402,
    );

    expect(PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR).toBeTruthy();
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "c-ig" },
      data: {
        lastScrapedAt: expect.any(Date),
        scrapeError: PROVIDER_PAYMENT_REQUIRED_SCRAPE_ERROR,
      },
    });
    const [call] = updateMock.mock.calls;
    expect(call[0].data.scrapeError).toBeTruthy();
  });

  it("a DB write failure while stamping lastScrapedAt is swallowed — the 402 still propagates", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    const err402 = new Looter2PaymentRequiredError("/user-feeds", "exhausted");
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(err402);
    updateMock.mockRejectedValueOnce(new Error("connection reset"));

    await expect(refreshPublicCreator("c-ig", "bulk")).rejects.toBe(err402);
  });
});

describe("refreshPublicCreator — REGRESSION GUARD: BULK budget-exhaustion is untouched", () => {
  it("still leaves lastScrapedAt UNSTAMPED for a tier-wide BULK budget block (distinct from the per-creator 402 fix)", async () => {
    findUniqueMock.mockResolvedValueOnce(IG_CREATOR);
    igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(
      new Looter2BudgetExhaustedError("bulk", 500, 500),
    );

    const result = await refreshPublicCreator("c-ig", "bulk");

    expect(result.deferred).toBe(true);
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe("rotation simulation — N consecutive selections do not starve on a persistently-402ing creator", () => {
  /**
   * Minimal in-memory model of the real selection query
   * (`orderBy: { lastScrapedAt: { sort: "asc", nulls: "first" } }, take: 1`)
   * used by refreshAllPublicCreators / the rotation tick. Picks the row with
   * the OLDEST lastScrapedAt, treating null as "oldest of all".
   */
  function pickOldest<T extends { id: string; lastScrapedAt: Date | null }>(
    rows: T[],
  ): T {
    return [...rows].sort((a, b) => {
      if (a.lastScrapedAt === null && b.lastScrapedAt === null) return 0;
      if (a.lastScrapedAt === null) return -1;
      if (b.lastScrapedAt === null) return 1;
      return a.lastScrapedAt.getTime() - b.lastScrapedAt.getTime();
    })[0];
  }

  it("a creator whose scrape always 402s rotates to the back after each attempt, letting a DIFFERENT platform's creator through", async () => {
    // rows[0] = the perpetually-402ing Instagram creator (starts as the only
    // never-scraped row — sorts first). rows[1] = a healthy TikTok creator
    // that has been scraped once already (a real, non-null lastScrapedAt).
    const rows: Array<{
      id: string;
      platform: "INSTAGRAM" | "TIKTOK";
      lastScrapedAt: Date | null;
    }> = [
      { id: "ig-402", platform: "INSTAGRAM", lastScrapedAt: null },
      {
        id: "tt-healthy",
        platform: "TIKTOK",
        lastScrapedAt: new Date(Date.now() - 60_000),
      },
    ];

    const picks: string[] = [];

    for (let tick = 0; tick < 5; tick++) {
      const picked = pickOldest(rows);
      picks.push(picked.id);

      findUniqueMock.mockResolvedValueOnce({
        id: picked.id,
        platform: picked.platform,
        username: picked.id,
      });

      if (picked.platform === "INSTAGRAM") {
        const err402 = new Looter2PaymentRequiredError(
          "/user-feeds",
          "still exhausted",
        );
        igCreatorPostsRapidWithCutoff.mockRejectedValueOnce(err402);
        // The fix: apply the SAME stamping the production update call would
        // do, directly to our in-memory row, so the next loop iteration's
        // pickOldest() sees the post-fix ordering.
        updateMock.mockImplementationOnce(async (args) => {
          const row = rows.find((r) => r.id === args.where.id);
          if (row) row.lastScrapedAt = args.data.lastScrapedAt as Date;
          return {};
        });
        await expect(refreshPublicCreator(picked.id, "bulk")).rejects.toThrow(
          Looter2PaymentRequiredError,
        );
      } else {
        tiktokScrapeMock.mockResolvedValueOnce([]);
        updateMock.mockImplementationOnce(async (args) => {
          const row = rows.find((r) => r.id === args.where.id);
          if (row) row.lastScrapedAt = args.data.lastScrapedAt as Date;
          return {};
        });
        await refreshPublicCreator(picked.id, "bulk");
      }
    }

    // The core assertion this task requires: N (5) consecutive selections do
    // NOT all return the same failing creator. Before the fix, `ig-402` would
    // never advance (stays null forever) and would be picked on EVERY tick.
    const ig402Picks = picks.filter((p) => p === "ig-402").length;
    expect(ig402Picks).toBeLessThan(picks.length);
    // Both creators get a turn — the healthy TikTok creator is not starved.
    expect(picks).toContain("tt-healthy");
    expect(new Set(picks).size).toBeGreaterThan(1);
  });
});

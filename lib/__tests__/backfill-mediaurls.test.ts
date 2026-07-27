/**
 * Tests for lib/inspiration/backfill-mediaurls.ts (post-mortem #2).
 *
 * The four-outcome decision matrix is the load-bearing logic — every
 * branch gets a dedicated test. We inject mock scrapers + a fake sleep so
 * the suite runs in milliseconds with zero RapidAPI traffic.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Prisma mock — hoisted so the import below resolves to it ──────────
const prismaMock = vi.hoisted(() => ({
  publicCreatorVideo: {
    findMany: vi.fn(),
    update: vi.fn(),
  },
  trendVideo: {
    findMany: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

// Scrape mocks live at the module-boundary so the suite never touches
// the real RapidAPI helpers. The injected `scrapers` option on
// runBackfill() bypasses these entirely — we still mock them as a
// belt-and-suspenders guard against an accidental import.
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramViaRapidApi: vi.fn(),
}));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: vi.fn(),
}));

import {
  runBackfill,
  isPermanentScrapeError,
  UNENRICHABLE_REASON,
} from "@/lib/inspiration/backfill-mediaurls";

// ─── Fixtures ──────────────────────────────────────────────────────────

interface FakePcvRow {
  id: string;
  platformVideoId: string;
  mediaUrl: string | null;
  unEnrichable: boolean;
  creator: { id: string; username: string; platform: string };
}

function pcv(overrides: Partial<FakePcvRow> = {}): FakePcvRow {
  return {
    id: "row-1",
    platformVideoId: "ig-vid-1",
    mediaUrl: null,
    unEnrichable: false,
    creator: { id: "c-1", username: "alice", platform: "INSTAGRAM" },
    ...overrides,
  };
}

const SILENT_LOGGER = { log: () => {}, warn: () => {} };
const NO_SLEEP = async () => {};

// ─── Tests ────────────────────────────────────────────────────────────

describe("runBackfill — PublicCreatorVideo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.publicCreatorVideo.update.mockResolvedValue({} as never);
  });

  it("fixes a row when the scrape returns a mediaUrl", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([pcv()] as never);
    const igScraper = vi.fn().mockResolvedValue([
      {
        platformVideoId: "ig-vid-1",
        mediaUrl: "https://cdn.example.com/v1.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(1);
    expect(summary.markedUnEnrichable).toBe(0);
    expect(summary.errors).toBe(0);
    expect(prismaMock.publicCreatorVideo.update).toHaveBeenCalledWith({
      where: { id: "row-1" },
      data: { mediaUrl: "https://cdn.example.com/v1.mp4" },
    });
  });

  it("marks unEnrichable=scrape-returned-no-media when scrape returns null mediaUrl", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([pcv()] as never);
    const igScraper = vi.fn().mockResolvedValue([
      {
        platformVideoId: "ig-vid-1",
        mediaUrl: null,
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(1);
    const updateCall = prismaMock.publicCreatorVideo.update.mock.calls[0][0];
    expect(updateCall.where).toEqual({ id: "row-1" });
    expect(updateCall.data).toMatchObject({
      unEnrichable: true,
      unEnrichableReason: UNENRICHABLE_REASON.NO_MEDIA,
      unEnrichableCheckedAt: expect.any(Date),
    });
  });

  it("marks unEnrichable=post-deleted-or-private when the scrape throws 404", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([pcv()] as never);
    const igScraper = vi
      .fn()
      .mockRejectedValue(new Error("Request failed with status 404"));

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(1);
    expect(summary.errors).toBe(0);
    const updateCall = prismaMock.publicCreatorVideo.update.mock.calls[0][0];
    expect(updateCall.data).toMatchObject({
      unEnrichable: true,
      unEnrichableReason: UNENRICHABLE_REASON.DELETED,
    });
  });

  it("leaves the row UNTOUCHED when the scrape throws a transient 5xx", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([pcv()] as never);
    const igScraper = vi
      .fn()
      .mockRejectedValue(new Error("Request failed with status 500"));

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(0);
    expect(summary.errors).toBe(1);
    // The transient case never writes — the row stays mediaUrl=null,
    // unEnrichable=false, and the next backfill run will retry it.
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("scrape-402 fix: leaves the row UNTOUCHED (never DELETED) when TikTok's scrape throws its 'All strategies failed' envelope over a 402", async () => {
    // This is the EXACT message shape scrapeTikTokInspiration
    // (lib/scrape/tiktok-inspiration.ts) throws when its sole strategy
    // (tiktok-api23) hits HTTP 402 — a healthy creator's account, our
    // RapidAPI plan is the problem. Before the fix, this matched the generic
    // "Could not scrape @/All strategies failed" permanent-failure pattern
    // and destroyed the row's enrichability forever.
    const row = pcv({
      creator: { id: "c-tt", username: "healthycreator", platform: "TIKTOK" },
    });
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([row] as never);
    const ttScraper = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "Could not scrape @healthycreator. All strategies failed: api23: HTTP 402 (payment required)",
        ),
      );

    const summary = await runBackfill({
      scrapers: { tiktok: ttScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(0);
    expect(summary.errors).toBe(1);
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("treats a row not in the feed as deleted-or-private", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([pcv()] as never);
    // Scraper returns a feed that doesn't include ig-vid-1 — the post
    // is gone from the creator's recent feed.
    const igScraper = vi.fn().mockResolvedValue([
      {
        platformVideoId: "ig-vid-OTHER",
        mediaUrl: "https://cdn.example.com/other.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(1);
    const updateCall = prismaMock.publicCreatorVideo.update.mock.calls[0][0];
    expect(updateCall.data).toMatchObject({
      unEnrichable: true,
      unEnrichableReason: UNENRICHABLE_REASON.DELETED,
    });
  });

  it("never re-scrapes a row that's already unEnrichable=true", async () => {
    // The WHERE clause should have filtered this out, but a concurrent
    // admin marking the row mid-loop could race us. We skip silently.
    const row = pcv({ unEnrichable: true });
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([row] as never);
    const igScraper = vi.fn();

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(igScraper).not.toHaveBeenCalled();
    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(0);
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("dry-run mode never writes to the DB", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv({ id: "fix-me", platformVideoId: "v1" }),
      pcv({ id: "kill-me", platformVideoId: "v2" }),
    ] as never);
    const igScraper = vi.fn().mockResolvedValue([
      {
        platformVideoId: "v1",
        mediaUrl: "https://cdn.example.com/v1.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
      {
        platformVideoId: "v2",
        mediaUrl: null,
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    const summary = await runBackfill({
      dryRun: true,
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    // Summary counts the decision, but no DB write happens.
    expect(summary.fixed).toBe(1);
    expect(summary.markedUnEnrichable).toBe(1);
    expect(summary.dryRun).toBe(true);
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });

  it("scrapes each creator's feed only once even with multiple candidate rows", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv({ id: "r1", platformVideoId: "v1" }),
      pcv({ id: "r2", platformVideoId: "v2" }),
      pcv({ id: "r3", platformVideoId: "v3" }),
    ] as never);
    const igScraper = vi.fn().mockResolvedValue([
      {
        platformVideoId: "v1",
        mediaUrl: "https://cdn.example.com/v1.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
      {
        platformVideoId: "v2",
        mediaUrl: "https://cdn.example.com/v2.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
      {
        platformVideoId: "v3",
        mediaUrl: "https://cdn.example.com/v3.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    const summary = await runBackfill({
      scrapers: { instagram: igScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(igScraper).toHaveBeenCalledTimes(1); // 1 feed scrape, not 3
    expect(summary.fixed).toBe(3);
  });

  it("skips unsupported platforms (YOUTUBE) without throwing", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([
      pcv({
        id: "yt-1",
        platformVideoId: "yt-vid",
        creator: { id: "c-yt", username: "tube", platform: "YOUTUBE" },
      }),
    ] as never);
    const igScraper = vi.fn();
    const ttScraper = vi.fn();

    const summary = await runBackfill({
      scrapers: { instagram: igScraper, tiktok: ttScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(igScraper).not.toHaveBeenCalled();
    expect(ttScraper).not.toHaveBeenCalled();
    expect(summary.fixed).toBe(0);
    expect(summary.markedUnEnrichable).toBe(0);
  });

  it("queries with mediaUrl: null AND unEnrichable: false", async () => {
    prismaMock.publicCreatorVideo.findMany.mockResolvedValue([] as never);

    await runBackfill({
      scrapers: { instagram: vi.fn() },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    const call = prismaMock.publicCreatorVideo.findMany.mock.calls[0][0];
    expect(call.where).toMatchObject({
      mediaUrl: null,
      unEnrichable: false,
    });
  });
});

describe("runBackfill — TrendVideo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.trendVideo.update.mockResolvedValue({} as never);
  });

  it("targets TrendVideo and the same outcome rules apply", async () => {
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "tv-1",
        platformVideoId: "tt-1",
        mediaUrl: null,
        unEnrichable: false,
        platform: "TIKTOK",
        creatorHandle: "bob",
      },
    ] as never);
    const ttScraper = vi.fn().mockResolvedValue([
      {
        platformVideoId: "tt-1",
        mediaUrl: "https://cdn.example.com/tt1.mp4",
        caption: "",
        thumbnailUrl: null,
        postUrl: "",
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        postedAt: new Date(),
      },
    ]);

    const summary = await runBackfill({
      table: "TrendVideo",
      scrapers: { tiktok: ttScraper },
      logger: SILENT_LOGGER,
      sleep: NO_SLEEP,
    });

    expect(summary.fixed).toBe(1);
    expect(prismaMock.trendVideo.update).toHaveBeenCalledWith({
      where: { id: "tv-1" },
      data: { mediaUrl: "https://cdn.example.com/tt1.mp4" },
    });
    // We never touch PublicCreatorVideo when the target table is TrendVideo.
    expect(prismaMock.publicCreatorVideo.update).not.toHaveBeenCalled();
  });
});

describe("isPermanentScrapeError", () => {
  it("identifies 404 as permanent", () => {
    expect(isPermanentScrapeError(new Error("status 404 not found"))).toBe(true);
  });

  it("identifies private-account messages as permanent", () => {
    expect(
      isPermanentScrapeError(new Error("This account is private")),
    ).toBe(true);
  });

  it("identifies TikTok 'all strategies failed' as permanent", () => {
    expect(
      isPermanentScrapeError(
        new Error("Could not scrape @gone. All strategies failed."),
      ),
    ).toBe(true);
  });

  it("treats 5xx as transient", () => {
    expect(isPermanentScrapeError(new Error("status 500"))).toBe(false);
    expect(isPermanentScrapeError(new Error("ECONNRESET"))).toBe(false);
    expect(isPermanentScrapeError(new Error("timeout"))).toBe(false);
  });

  // scrape-402 fix: a BILLING/QUOTA failure must never be classified
  // permanent, even when it arrives wrapped in the generic "Could not scrape
  // @... All strategies failed" envelope that DOES otherwise mean "the
  // account/post is gone". scrapeTikTokInspiration
  // (lib/scrape/tiktok-inspiration.ts) has exactly one strategy, so a 402 (or
  // a budget-exhausted gate) from that strategy is folded into that exact
  // envelope — without this guard, a billing outage gets misclassified as
  // "post-deleted-or-private" and destroys real data for a healthy creator.
  describe("billing/quota exclusion (scrape-402 fix)", () => {
    it("does NOT treat a TikTok 402 folded into 'All strategies failed' as permanent", () => {
      const err = new Error(
        "Could not scrape @healthycreator. All strategies failed: api23: HTTP 402 (payment required)",
      );
      expect(isPermanentScrapeError(err)).toBe(false);
    });

    it("does NOT treat an Instagram Looter2PaymentRequiredError-shaped message as permanent", () => {
      const err = new Error(
        "Looter2 /user-feeds payment required (HTTP 402) — the RapidAPI plan is exhausted or unpaid; retrying cannot help: quota exceeded",
      );
      expect(isPermanentScrapeError(err)).toBe(false);
    });

    it("does NOT treat a tiktok-api23 daily-budget-exhausted message (folded into the same envelope) as permanent", () => {
      const err = new Error(
        "Could not scrape @healthycreator. All strategies failed: api23: budget exhausted",
      );
      expect(isPermanentScrapeError(err)).toBe(false);
    });

    it("a bare typed statusCode=402 (no message text) is still recognized structurally", () => {
      class FakePaymentRequiredError extends Error {
        readonly statusCode = 402;
      }
      expect(isPermanentScrapeError(new FakePaymentRequiredError("x"))).toBe(
        false,
      );
    });

    it("a genuinely gone account WITHOUT any billing signal is still classified permanent (regression guard)", () => {
      const err = new Error(
        "Could not scrape @actuallygone. All strategies failed: api23: user does not exist",
      );
      expect(isPermanentScrapeError(err)).toBe(true);
    });
  });
});

/**
 * Guard test: refreshPublicCreator must NEVER fall through to
 * scrapeTikTokInspiration() on a YOUTUBE creator (codex-review-P1-v3).
 *
 * Background: the original implementation was `if INSTAGRAM { ... } else { TikTok }`,
 * which meant a YOUTUBE PublicCreator row would be silently scraped as TikTok.
 * The fix narrowed the else to an explicit `else if (TIKTOK)` and added an
 * explicit YOUTUBE branch that throws.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: findUniqueMock,
      update: vi.fn(),
    },
    publicCreatorVideo: {
      // refreshPublicCreator queries this to build the incremental-sync
      // known-ids set; the YOUTUBE guard runs BEFORE we touch the scraper,
      // but the findMany still executes so it needs a stub.
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
    },
    connectedAccount: { findFirst: vi.fn(async () => null) },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const igWeb = vi.hoisted(() => vi.fn());
const igRapid = vi.hoisted(() => vi.fn());
const igGraph = vi.hoisted(() => vi.fn());
const igCreatorPostsRapid = vi.hoisted(() => vi.fn());
const igCreatorPostsRapidWithCutoff = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", () => ({
  scrapeInstagramInspiration: igGraph,
  scrapeInstagramViaRapidApi: igRapid,
  scrapeInstagramViaWebApi: igWeb,
  fetchInstagramCreatorPostsViaRapidApi: igCreatorPostsRapid,
  fetchInstagramCreatorPostsViaRapidApiWithCutoff: igCreatorPostsRapidWithCutoff,
}));

const tiktokScrape = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/scrape/tiktok-inspiration", () => ({
  scrapeTikTokInspiration: tiktokScrape,
}));

import { refreshPublicCreator } from "@/lib/scrape/refresh-public-creator";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("refreshPublicCreator — platform guard", () => {
  it("returns an explicit error and does NOT call the TikTok scraper for a YOUTUBE creator", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-yt",
      platform: "YOUTUBE",
      username: "mkbhd",
      graphApiUnavailable: false,
    });

    const result = await refreshPublicCreator("c-yt");

    expect(result.error).toMatch(/not yet implemented|YOUTUBE/i);
    expect(tiktokScrape).not.toHaveBeenCalled();
    expect(igWeb).not.toHaveBeenCalled();
    expect(igRapid).not.toHaveBeenCalled();
    expect(igGraph).not.toHaveBeenCalled();
    expect(igCreatorPostsRapid).not.toHaveBeenCalled();
  });

  it("still routes TIKTOK to the TikTok scraper", async () => {
    findUniqueMock.mockResolvedValueOnce({
      id: "c-tt",
      platform: "TIKTOK",
      username: "khabylame",
      graphApiUnavailable: false,
    });

    await refreshPublicCreator("c-tt");
    expect(tiktokScrape).toHaveBeenCalledWith("khabylame");
  });
});

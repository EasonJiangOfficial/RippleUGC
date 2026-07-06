import { describe, it, expect } from "vitest";
import {
  normaliseCampaignVideos,
  isCampaignSourceScraping,
  buildCampaignAttachBody,
  type CampaignInspirationSourceWire,
} from "@/lib/inspiration/campaign-videos";

function vid(
  over: Partial<CampaignInspirationSourceWire["videos"][number]> & { id: string },
) {
  return {
    platformVideoId: `pv_${over.id}`,
    caption: "cap",
    thumbnailUrl: "https://t/x.jpg",
    postUrl: "https://www.tiktok.com/@a/video/1",
    viewCount: 100,
    likeCount: 10,
    commentCount: 1,
    postedAt: "2026-06-20T00:00:00.000Z",
    transcript: null,
    ...over,
  };
}

function source(
  over: Partial<CampaignInspirationSourceWire> & { id: string },
): CampaignInspirationSourceWire {
  return {
    platform: "TIKTOK",
    username: "acct",
    lastScrapedAt: "2026-06-20T00:00:00.000Z",
    scrapeError: null,
    publicCreatorId: "pc1",
    videos: [],
    ...over,
  };
}

describe("normaliseCampaignVideos", () => {
  it("returns [] for null / undefined / empty", () => {
    expect(normaliseCampaignVideos(null)).toEqual([]);
    expect(normaliseCampaignVideos(undefined)).toEqual([]);
    expect(normaliseCampaignVideos([])).toEqual([]);
    expect(normaliseCampaignVideos([source({ id: "s1", videos: [] })])).toEqual([]);
  });

  it("maps a video into a campaign card with source discriminator + fields", () => {
    const [card] = normaliseCampaignVideos([
      source({
        id: "s1",
        username: "creatorX",
        platform: "INSTAGRAM",
        videos: [vid({ id: "v1", caption: "hi", viewCount: 5000, likeCount: 250 })],
      }),
    ]);
    expect(card).toMatchObject({
      source: "campaign",
      id: "v1",
      sourceId: "s1",
      sourceUsername: "creatorX",
      platform: "INSTAGRAM",
      caption: "hi",
      viewCount: 5000,
      likeCount: 250,
      canAttach: true,
    });
    expect(card.postUrl).toBe("https://www.tiktok.com/@a/video/1");
  });

  it("dedupes the same video id across multiple sources (keeps first)", () => {
    const cards = normaliseCampaignVideos([
      source({ id: "s1", videos: [vid({ id: "dup", caption: "first" })] }),
      source({ id: "s2", videos: [vid({ id: "dup", caption: "second" }), vid({ id: "v2" })] }),
    ]);
    expect(cards.map((c) => c.id).sort()).toEqual(["dup", "v2"]);
    expect(cards.find((c) => c.id === "dup")?.caption).toBe("first");
    expect(cards.find((c) => c.id === "dup")?.sourceId).toBe("s1");
  });

  it("orders newest-first by postedAt, tie-broken by id", () => {
    const cards = normaliseCampaignVideos([
      source({
        id: "s1",
        videos: [
          vid({ id: "old", postedAt: "2026-01-01T00:00:00.000Z" }),
          vid({ id: "newB", postedAt: "2026-06-20T00:00:00.000Z" }),
          vid({ id: "newA", postedAt: "2026-06-20T00:00:00.000Z" }),
        ],
      }),
    ]);
    expect(cards.map((c) => c.id)).toEqual(["newA", "newB", "old"]);
  });

  it("hides attach + nulls postUrl when missing/blank; canAttach=false", () => {
    const cards = normaliseCampaignVideos([
      source({
        id: "s1",
        videos: [vid({ id: "noUrl", postUrl: null }), vid({ id: "blank", postUrl: "   " })],
      }),
    ]);
    for (const c of cards) {
      expect(c.postUrl).toBeNull();
      expect(c.canAttach).toBe(false);
    }
  });

  it("coerces bad/negative/non-finite counts to 0 and trims a blank transcript to null", () => {
    const [card] = normaliseCampaignVideos([
      source({
        id: "s1",
        videos: [
          vid({
            id: "v1",
            viewCount: -5 as unknown as number,
            likeCount: Number.NaN as unknown as number,
            transcript: "   ",
          }),
        ],
      }),
    ]);
    expect(card.viewCount).toBe(0);
    expect(card.likeCount).toBe(0);
    expect(card.transcript).toBeNull();
  });

  it("skips videos with no id (defensive)", () => {
    const cards = normaliseCampaignVideos([
      source({
        id: "s1",
        videos: [vid({ id: "" }), vid({ id: "ok" })],
      }),
    ]);
    expect(cards.map((c) => c.id)).toEqual(["ok"]);
  });

  it("stress: 600 videos across 6 sources with overlap dedupe without gaps", () => {
    const sources: CampaignInspirationSourceWire[] = [];
    for (let s = 0; s < 6; s++) {
      const videos = [];
      for (let i = 0; i < 100; i++) {
        // every source repeats the first 10 ids of source 0 → overlap
        const id = s > 0 && i < 10 ? `shared_${i}` : `s${s}_v${i}`;
        videos.push(vid({ id, postedAt: `2026-06-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z` }));
      }
      sources.push(source({ id: `s${s}`, videos }));
    }
    const cards = normaliseCampaignVideos(sources);
    const ids = cards.map((c) => c.id);
    // unique — no gaps, no dupes
    expect(new Set(ids).size).toBe(ids.length);
    // source 0 has 100 unique ids (no shared_*). Sources 1-5 each add 10 shared_*
    // (deduped to 10 total across them) + 90 own = 100 + 10 + 5*90 = 560.
    expect(cards.length).toBe(560);
    // sorted desc by postedAt
    for (let i = 1; i < cards.length; i++) {
      expect(cards[i - 1].postedAt >= cards[i].postedAt).toBe(true);
    }
  });
});

describe("isCampaignSourceScraping", () => {
  it("true only when no videos AND never scraped AND no error", () => {
    expect(isCampaignSourceScraping({ videos: [], lastScrapedAt: null, scrapeError: null })).toBe(true);
    expect(isCampaignSourceScraping({ videos: [], lastScrapedAt: "2026-06-20T00:00:00.000Z", scrapeError: null })).toBe(false);
    expect(isCampaignSourceScraping({ videos: [vid({ id: "v" })], lastScrapedAt: null, scrapeError: null })).toBe(false);
    expect(isCampaignSourceScraping({ videos: [], lastScrapedAt: null, scrapeError: "Rate limited" })).toBe(false);
    expect(isCampaignSourceScraping({ videos: [], lastScrapedAt: null, scrapeError: "Account private" })).toBe(false);
  });
});

describe("buildCampaignAttachBody", () => {
  it("builds strict { url } from postUrl", () => {
    expect(buildCampaignAttachBody({ postUrl: "https://www.tiktok.com/@a/video/1" })).toEqual({
      url: "https://www.tiktok.com/@a/video/1",
    });
  });
  it("returns null when there is no postUrl (cannot attach)", () => {
    expect(buildCampaignAttachBody({ postUrl: null })).toBeNull();
  });
});

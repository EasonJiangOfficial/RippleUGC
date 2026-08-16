import { describe, it, expect } from "vitest";
import { filterAndSortCampaignCards } from "@/lib/inspiration/campaign-video-grid";
import {
  normaliseCampaignVideos,
  type CampaignInspirationSourceWire,
} from "@/lib/inspiration/campaign-videos";

function vid(
  over: Partial<CampaignInspirationSourceWire["videos"][number]> & {
    id: string;
  },
) {
  return {
    platformVideoId: `pv_${over.id}`,
    caption: over.caption ?? over.id,
    thumbnailUrl: "https://t/x.jpg",
    postUrl: `https://www.tiktok.com/@a/video/${over.id}`,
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
    origin: "MANUAL",
    popularNicheId: "niche-a",
    videos: [],
    ...over,
  };
}

const SOURCES: CampaignInspirationSourceWire[] = [
  source({
    id: "src-alice",
    username: "alice",
    origin: "MANUAL",
    popularNicheId: "niche-a",
    videos: [
      vid({
        id: "alice-old-viral",
        caption: "alice viral",
        viewCount: 50_000,
        postedAt: "2026-01-01T00:00:00.000Z",
      }),
      vid({
        id: "alice-new",
        caption: "alice new",
        viewCount: 20,
        postedAt: "2026-08-01T00:00:00.000Z",
      }),
    ],
  }),
  source({
    id: "src-bob",
    username: "bob",
    origin: "CAMPAIGN",
    popularNicheId: "niche-a",
    videos: [
      vid({
        id: "bob-mid",
        caption: "bob mid",
        viewCount: 800,
        postedAt: "2026-06-01T00:00:00.000Z",
      }),
    ],
  }),
  source({
    id: "src-cara",
    username: "cara",
    origin: "CAMPAIGN",
    popularNicheId: "niche-b",
    videos: [
      vid({
        id: "cara-other",
        caption: "cara other",
        viewCount: 200,
        postedAt: "2026-07-01T00:00:00.000Z",
      }),
    ],
  }),
];

const CARDS = normaliseCampaignVideos(SOURCES);

describe("filterAndSortCampaignCards — This campaign path", () => {
  it("filter by creator keeps only that handle's videos", () => {
    const out = filterAndSortCampaignCards(
      SOURCES,
      CARDS,
      "alice",
      "recent",
      "niche-a",
    );
    expect(out.map((c) => c.id)).toEqual(["alice-new", "alice-old-viral"]);
  });

  it("sort Most Recent orders newest postedAt first", () => {
    const out = filterAndSortCampaignCards(
      SOURCES,
      CARDS,
      "all",
      "recent",
      "niche-a",
    );
    expect(out.map((c) => c.id)).toEqual([
      "alice-new",
      "cara-other",
      "bob-mid",
      "alice-old-viral",
    ]);
  });

  it("sort Most Viewed orders highest viewCount first", () => {
    const out = filterAndSortCampaignCards(
      SOURCES,
      CARDS,
      "all",
      "views",
      "niche-a",
    );
    expect(out.map((c) => c.id)).toEqual([
      "alice-old-viral",
      "bob-mid",
      "cara-other",
      "alice-new",
    ]);
  });

  it("Same campaign excludes manually added creators", () => {
    const out = filterAndSortCampaignCards(
      SOURCES,
      CARDS,
      "campaign",
      "recent",
      "niche-a",
    );
    expect(out.map((c) => c.sourceUsername).sort()).toEqual(["bob", "cara"]);
  });

  it("Same niche keeps only sources matching campaignNicheId", () => {
    const out = filterAndSortCampaignCards(
      SOURCES,
      CARDS,
      "niche",
      "recent",
      "niche-a",
    );
    expect(out.map((c) => c.sourceUsername).sort()).toEqual(["alice", "alice", "bob"]);
  });

  it("empty filter result is [] (caller shows the empty state)", () => {
    const out = filterAndSortCampaignCards(
      SOURCES,
      CARDS,
      "nobody",
      "views",
      "niche-a",
    );
    expect(out).toEqual([]);
  });
});

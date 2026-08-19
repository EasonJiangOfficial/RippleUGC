/**
 * Pure-logic tests for the Instagram + TikTok Apify mapping.
 *
 * The fixtures are the actors' OWN published output samples (apify/
 * instagram-scraper and clockworks/tiktok-scraper), so field names are not
 * guessed. No network, no Apify spend.
 */
import { describe, it, expect } from "vitest";
import {
  APIFY_INSTAGRAM_ACTOR_ID,
  APIFY_TIKTOK_ACTOR_ID,
  buildInstagramProfileUrl,
  extractInstagramShortcode,
  extractTikTokVideoId,
  instagramCandidateIds,
  mapInstagramMetrics,
  mapTikTokMetrics,
  normalizeHandle,
  tiktokCandidateIds,
} from "../social-posts";
import { buildMetricsUpdate, hasWritableMetrics } from "../metrics-update";

/** Verbatim shape from the apify/instagram-scraper README output sample. */
const IG_REEL = {
  id: "3913028191006298064",
  type: "Video",
  shortCode: "DZN3mhZBQ_Q",
  url: "https://www.instagram.com/p/DZN3mhZBQ_Q/",
  commentsCount: 92,
  likesCount: 11481,
  videoViewCount: 41365,
  videoPlayCount: 241820,
  ownerUsername: "nasawebb",
};

/** An IMAGE post: no view field at all. */
const IG_IMAGE = {
  id: "3923124318436838545",
  type: "Image",
  shortCode: "DZxvMgyH8yR",
  url: "https://www.instagram.com/p/DZxvMgyH8yR/",
  commentsCount: 110,
  likesCount: 55952,
};

/** Verbatim shape from the clockworks/tiktok-scraper README output sample. */
const TT_VIDEO = {
  id: "7535448384170331414",
  webVideoUrl: "https://www.tiktok.com/@shaiie_foeva/video/7535448384170331414",
  diggCount: 3951,
  shareCount: 38,
  playCount: 348100,
  commentCount: 111,
};

describe("actor ids", () => {
  it("are the verified live ids", () => {
    expect(APIFY_INSTAGRAM_ACTOR_ID).toBe("shu8hvrXbJbY3Eb9W");
    expect(APIFY_TIKTOK_ACTOR_ID).toBe("GdWCkxBtKWOsKjdch");
  });
});

describe("normalizeHandle / profile targets", () => {
  it("strips a leading @ and builds an IG profile url", () => {
    expect(normalizeHandle("@ripple.ugc")).toBe("ripple.ugc");
    expect(buildInstagramProfileUrl({ username: "@ripple.ugc" })).toBe(
      "https://www.instagram.com/ripple.ugc/",
    );
  });

  it("rejects display names, urls and empties rather than pasting them into a run", () => {
    for (const bad of [null, "", "   ", "Ripple UGC", "instagram.com/x", "a/b"]) {
      expect(normalizeHandle(bad)).toBeNull();
      expect(buildInstagramProfileUrl({ username: bad })).toBeNull();
    }
  });
});

describe("id extraction", () => {
  it("pulls IG shortcodes from p/ reel/ reels/ tv/ urls", () => {
    expect(
      extractInstagramShortcode("https://www.instagram.com/p/DZN3mhZBQ_Q/"),
    ).toBe("DZN3mhZBQ_Q");
    expect(
      extractInstagramShortcode("https://www.instagram.com/reel/AbC-1_2/?x=1"),
    ).toBe("AbC-1_2");
    expect(extractInstagramShortcode("https://example.com/p/DZN3mhZBQ_Q/")).toBeNull();
    expect(extractInstagramShortcode(null)).toBeNull();
  });

  it("pulls TikTok video ids", () => {
    expect(extractTikTokVideoId(TT_VIDEO.webVideoUrl)).toBe(
      "7535448384170331414",
    );
    expect(extractTikTokVideoId("https://www.tiktok.com/@a")).toBeNull();
    expect(extractTikTokVideoId("https://evil.com/video/123")).toBeNull();
  });

  it("offers both id-spaces for Instagram so either stored id matches", () => {
    expect(instagramCandidateIds(IG_REEL).sort()).toEqual(
      ["3913028191006298064", "DZN3mhZBQ_Q"].sort(),
    );
    expect(tiktokCandidateIds(TT_VIDEO)).toEqual(["7535448384170331414"]);
  });

  it("returns no candidates for an item with no usable id", () => {
    expect(instagramCandidateIds({})).toEqual([]);
    expect(tiktokCandidateIds({ id: "not-numeric" })).toEqual([]);
  });
});

describe("metric mapping", () => {
  it("prefers plays over the legacy 3-second view count", () => {
    expect(mapInstagramMetrics(IG_REEL)).toMatchObject({
      viewCount: 241820,
      likeCount: 11481,
      commentCount: 92,
    });
  });

  it("falls through to videoViewCount when plays is 0 or absent", () => {
    expect(
      mapInstagramMetrics({ ...IG_REEL, videoPlayCount: 0 }).viewCount,
    ).toBe(41365);
    expect(
      mapInstagramMetrics({ ...IG_REEL, videoPlayCount: null, videoViewCount: null })
        .viewCount,
    ).toBeUndefined();
  });

  it("leaves views UNKNOWN (not 0) for an image post", () => {
    const m = mapInstagramMetrics(IG_IMAGE);
    expect(m.viewCount).toBeUndefined();
    expect(m.likeCount).toBe(55952);
  });

  it("never reports a share count for Instagram (the actor has none)", () => {
    expect(mapInstagramMetrics(IG_REEL).shareCount).toBeUndefined();
  });

  it("maps TikTok playCount/diggCount onto views/likes", () => {
    expect(mapTikTokMetrics(TT_VIDEO)).toMatchObject({
      viewCount: 348100,
      likeCount: 3951,
      commentCount: 111,
      shareCount: 38,
    });
  });

  it("treats junk values as unknown", () => {
    const m = mapTikTokMetrics({
      id: "1",
      playCount: -5,
      diggCount: Number.NaN,
      commentCount: "12" as unknown as number,
      shareCount: Infinity,
    });
    expect(m.viewCount).toBeUndefined();
    expect(m.likeCount).toBeUndefined();
    expect(m.commentCount).toBeUndefined();
    expect(m.shareCount).toBeUndefined();
  });
});

describe("no-overwrite write guard (the money rail)", () => {
  it("writes only the fields it actually has, and stamps viewsSyncedAt with views", () => {
    const now = new Date("2026-08-19T00:00:00.000Z");
    const update = buildMetricsUpdate(mapInstagramMetrics(IG_REEL), now);
    expect(update).toEqual({
      viewCount: 241820,
      likeCount: 11481,
      commentCount: 92,
      viewsSyncedAt: now,
    });
  });

  it("omits views entirely for a partial item, leaving the stored value alone", () => {
    const update = buildMetricsUpdate(mapInstagramMetrics(IG_IMAGE));
    expect("viewCount" in update).toBe(false);
    expect("viewsSyncedAt" in update).toBe(false);
    expect(update.likeCount).toBe(55952);
  });

  it("NEVER emits a zero for any metric", () => {
    const zeroed = {
      id: "7",
      webVideoUrl: "https://www.tiktok.com/@a/video/7",
      playCount: 0,
      diggCount: 0,
      commentCount: 0,
      shareCount: 0,
    };
    const update = buildMetricsUpdate(mapTikTokMetrics(zeroed));
    expect(update).toEqual({});
    expect(hasWritableMetrics(update)).toBe(false);
    expect(Object.values(update)).not.toContain(0);
  });
});

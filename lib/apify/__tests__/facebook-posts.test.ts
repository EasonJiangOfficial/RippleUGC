/**
 * Pure-logic tests for the Apify facebook-posts-scraper mapping.
 *
 * The happy-path assertions run against a REAL actor response captured by a
 * single live probe (fixtures/facebook-posts-scraper.sample.json, BBC Earth
 * page, 2026-07-17). Negatives are hand-built variants of that shape:
 * missing/zero/negative/string viewsCount, photo posts, sparse siblings, opaque
 * ids. Ratio: ≥2 negative/adversarial cases per happy-path case.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  apifyItemCandidateIds,
  buildFacebookMetricsUpdate,
  buildFacebookCrawlUrl,
  extractFacebookPostId,
  hasWritableMetrics,
  mapApifyPostMetrics,
  type ApifyFacebookPost,
} from "../facebook-posts";

const fixture: ApifyFacebookPost[] = JSON.parse(
  readFileSync(
    join(__dirname, "fixtures", "facebook-posts-scraper.sample.json"),
    "utf8",
  ),
);

describe("real-probe fixture", () => {
  it("captured 5 reel items, all with a numeric viewsCount", () => {
    expect(fixture).toHaveLength(5);
    for (const item of fixture) {
      expect(typeof item.viewsCount).toBe("number");
      expect(item.viewsCount as number).toBeGreaterThan(0);
    }
  });

  it("maps the first real item onto PlatformPost columns exactly", () => {
    const m = mapApifyPostMetrics(fixture[0]);
    // Verbatim values from the live probe — if the field names drift, this fails.
    expect(m.viewCount).toBe(153894);
    expect(m.likeCount).toBe(1790);
    expect(m.commentCount).toBe(13);
    expect(m.shareCount).toBe(23);
    // postId + the /reel/ slug id (they differ) are both match candidates.
    expect(m.candidateIds).toContain("1599909428159513"); // postId / /posts/ id
    expect(m.candidateIds).toContain("1037896558834513"); // /reel/ slug id
  });

  it("maps the highest-view real item exactly", () => {
    const m = mapApifyPostMetrics(fixture[4]);
    expect(m.viewCount).toBe(761797);
    expect(m.likeCount).toBe(11982);
    expect(m.commentCount).toBe(101);
    expect(m.shareCount).toBe(528);
  });

  it("every fixture item produces at least one match candidate + a writable update", () => {
    for (const item of fixture) {
      const m = mapApifyPostMetrics(item);
      expect(m.candidateIds.length).toBeGreaterThan(0);
      const update = buildFacebookMetricsUpdate(m, new Date("2026-07-17T00:00:00Z"));
      expect(hasWritableMetrics(update)).toBe(true);
      expect(update.viewCount).toBe(item.viewsCount);
      expect(update.viewsSyncedAt).toEqual(new Date("2026-07-17T00:00:00Z"));
    }
  });
});

describe("mapApifyPostMetrics — negatives / adversarial", () => {
  const base = fixture[0];

  it("photo post (no viewsCount key) → viewCount undefined, not 0", () => {
    const photo: ApifyFacebookPost = { ...base };
    delete (photo as Record<string, unknown>).viewsCount;
    delete (photo as Record<string, unknown>).videoPostViewCount;
    const m = mapApifyPostMetrics(photo);
    expect(m.viewCount).toBeUndefined();
  });

  it("viewsCount null falls back to videoPostViewCount", () => {
    const m = mapApifyPostMetrics({ ...base, viewsCount: null, videoPostViewCount: 42 });
    expect(m.viewCount).toBe(42);
  });

  it("both view fields null → viewCount undefined", () => {
    const m = mapApifyPostMetrics({ ...base, viewsCount: null, videoPostViewCount: null });
    expect(m.viewCount).toBeUndefined();
  });

  // fixture[0] carries a positive `videoPostViewCount` fallback. To isolate a
  // garbage PRIMARY's rejection (no valid fallback to fall through to under the
  // first-positive rule), strip the fallback for these cases.
  const noFallback = (viewsCount: unknown): ApifyFacebookPost => {
    const item: ApifyFacebookPost = { ...base, viewsCount: viewsCount as number };
    delete (item as Record<string, unknown>).videoPostViewCount;
    return item;
  };

  it("negative viewsCount is rejected (untrusted input)", () => {
    expect(mapApifyPostMetrics(noFallback(-5)).viewCount).toBeUndefined();
  });

  it("string viewsCount is rejected (untrusted input)", () => {
    expect(mapApifyPostMetrics(noFallback("123")).viewCount).toBeUndefined();
  });

  it("NaN/Infinity view counts are rejected", () => {
    expect(mapApifyPostMetrics(noFallback(NaN)).viewCount).toBeUndefined();
    expect(mapApifyPostMetrics(noFallback(Infinity)).viewCount).toBeUndefined();
  });

  it("a garbage/zero primary falls THROUGH to a positive videoPostViewCount (first-positive)", () => {
    // First-positive semantics: skip a non-positive/garbage primary and use the
    // next positive source — not `??`, which would keep the garbage/zero.
    expect(mapApifyPostMetrics({ ...base, viewsCount: -5, videoPostViewCount: 88 }).viewCount).toBe(88);
    expect(mapApifyPostMetrics({ ...base, viewsCount: NaN, videoPostViewCount: 88 }).viewCount).toBe(88);
    expect(mapApifyPostMetrics({ ...base, viewsCount: 0, videoPostViewCount: 88 }).viewCount).toBe(88);
  });

  it("truncates a fractional view count", () => {
    expect(mapApifyPostMetrics({ ...base, viewsCount: 100.9 }).viewCount).toBe(100);
  });

  it("a present zero like count maps through as 0 but is NEVER written (zero-clobber guard)", () => {
    // FLIPPED (r2 P1): the mapper still records the raw value, but the WRITER
    // must never persist a 0 engagement count — it would clobber a real value
    // written by the other FB writer (PFM feed sync) with 0.
    const item: ApifyFacebookPost = { ...base, likes: 0, viewsCount: 500 };
    delete (item as Record<string, unknown>).comments;
    const m = mapApifyPostMetrics(item);
    expect(m.likeCount).toBe(0); // mapper: raw value preserved
    expect(m.commentCount).toBeUndefined(); // absent stays undefined
    const update = buildFacebookMetricsUpdate(m);
    expect(update.likeCount).toBeUndefined(); // writer: the 0 is dropped
    expect(update.commentCount).toBeUndefined();
  });

  it("(c) zeros for engagement over real values are absent from the update payload", () => {
    // Real views, but engagement all zero → only viewCount is written; the
    // zero like/comment/share never touch the row (no-clobber of a real value).
    const m = mapApifyPostMetrics({
      ...base,
      viewsCount: 500,
      likes: 0,
      comments: 0,
      shares: 0,
    });
    const update = buildFacebookMetricsUpdate(m);
    expect(update.viewCount).toBe(500);
    expect(update.likeCount).toBeUndefined();
    expect(update.commentCount).toBeUndefined();
    expect(update.shareCount).toBeUndefined();
  });

  it("(d) first-positive view: viewsCount 0 falls through to videoPostViewCount 42", () => {
    // `??` would keep the 0 and drop the real 42 — first-positive must ingest 42.
    const m = mapApifyPostMetrics({
      ...base,
      viewsCount: 0,
      videoPostViewCount: 42,
    });
    expect(m.viewCount).toBe(42);
    const update = buildFacebookMetricsUpdate(m);
    expect(update.viewCount).toBe(42);
    expect(update.viewsSyncedAt).toBeDefined();
  });

  it("non-numeric postId is not a candidate id", () => {
    const m = mapApifyPostMetrics({
      url: null,
      topLevelUrl: null,
      postId: "pfbid0xyz",
    });
    expect(m.candidateIds).toEqual([]);
  });
});

describe("buildFacebookMetricsUpdate — no-overwrite guard", () => {
  it("zero views are NOT written (never clobber a real value with 0)", () => {
    const update = buildFacebookMetricsUpdate({ candidateIds: ["1"], viewCount: 0 });
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
  });

  it("undefined views omit viewCount AND leave viewsSyncedAt unstamped", () => {
    const update = buildFacebookMetricsUpdate({
      candidateIds: ["1"],
      likeCount: 5,
    });
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
    expect(update.likeCount).toBe(5);
  });

  it("all-unknown metrics → empty update, hasWritableMetrics false", () => {
    const update = buildFacebookMetricsUpdate({ candidateIds: ["1"] });
    expect(update).toEqual({});
    expect(hasWritableMetrics(update)).toBe(false);
  });

  it("stamps viewsSyncedAt with the provided clock only when views are written", () => {
    const now = new Date("2020-01-02T03:04:05Z");
    const update = buildFacebookMetricsUpdate(
      { candidateIds: ["1"], viewCount: 10, likeCount: 2, commentCount: 3, shareCount: 4 },
      now,
    );
    expect(update).toEqual({
      viewCount: 10,
      likeCount: 2,
      commentCount: 3,
      shareCount: 4,
      viewsSyncedAt: now,
    });
  });
});

describe("extractFacebookPostId", () => {
  it.each([
    ["https://www.facebook.com/reel/1037896558834513/", "1037896558834513"],
    ["https://www.facebook.com/100044214140223/posts/1599909428159513", "1599909428159513"],
    ["https://www.facebook.com/watch/?v=1234567890", "1234567890"],
    ["https://www.facebook.com/page/videos/987654321", "987654321"],
    ["https://www.facebook.com/permalink/555/", "555"],
  ])("extracts %s → %s", (url, expected) => {
    expect(extractFacebookPostId(url)).toBe(expected);
  });

  it.each([
    ["https://www.facebook.com/BBCEarth/posts/pfbid02opaqueSlug"],
    ["https://example.com/reel/123"],
    ["not a url"],
    [""],
    [null],
    [undefined],
  ])("returns null for un-parseable input %s", (url) => {
    expect(extractFacebookPostId(url as unknown as string)).toBeNull();
  });
});

describe("apifyItemCandidateIds", () => {
  it("dedupes when postId equals the /posts/ id, keeps the distinct /reel/ id", () => {
    const ids = apifyItemCandidateIds(fixture[0]);
    expect(ids).toContain("1599909428159513");
    expect(ids).toContain("1037896558834513");
    // No duplicate of the postId even though it appears in postId AND topLevelUrl.
    expect(ids.filter((x) => x === "1599909428159513")).toHaveLength(1);
  });
});

describe("buildFacebookCrawlUrl", () => {
  it("prefers fbPageId", () => {
    expect(
      buildFacebookCrawlUrl({ fbPageId: "111", platformUserId: "222", username: "x" }),
    ).toBe("https://www.facebook.com/111");
  });

  it("falls back to platformUserId when fbPageId is null", () => {
    expect(
      buildFacebookCrawlUrl({ fbPageId: null, platformUserId: "222", username: "x" }),
    ).toBe("https://www.facebook.com/222");
  });

  it("falls back to a plausible username handle, stripping a leading @", () => {
    expect(
      buildFacebookCrawlUrl({ fbPageId: null, platformUserId: null, username: "@BBCEarth" }),
    ).toBe("https://www.facebook.com/BBCEarth");
  });

  it("rejects an implausible username (spaces) rather than build a broken url", () => {
    expect(
      buildFacebookCrawlUrl({ fbPageId: null, platformUserId: null, username: "BBC Earth" }),
    ).toBeNull();
  });

  it("returns null when no identifier is usable", () => {
    expect(
      buildFacebookCrawlUrl({ fbPageId: "  ", platformUserId: null, username: null }),
    ).toBeNull();
  });
});

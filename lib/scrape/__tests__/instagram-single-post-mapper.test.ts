/**
 * Regression test for `fetchInstagramPostViaRapidApi`'s (lib/scrape/instagram-inspiration.ts)
 * thumbnail field mapper.
 *
 * Context: the inspiration thumbnail-heal scraper fallback
 * (lib/inspiration/heal-thumbnail.ts's `recoverFreshInstagramUrlViaScraper`)
 * depends on this exact function to recover a fresh Instagram thumbnail URL.
 * A prior diagnosis flagged a possible `thumbnail_src` vs `thumbnail_url` key
 * mismatch as a candidate root cause — investigation found the mapper (see
 * the `thumbnailUrl` derivation below `fetchLooter2Post`'s call) already
 * handles this correctly: it falls back through `display_url` →
 * `thumbnail_url` → `image_versions2.candidates[0].url` → `thumbnail` →
 * `thumbnail_src`, in that priority order (added in commit 97efc5703,
 * 2026-05-23, predating this diagnosis). No fix was needed. This file locks
 * that behavior in with an explicit regression test, per the requirement
 * that every gotcha considered during the scraper-fallback work gets a test
 * that would fail if the mapper regressed — there was previously no direct
 * test of `fetchInstagramPostViaRapidApi`'s mapper against a realistic
 * looter2 `GraphVideo`-shaped payload for this specific field.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchLooter2PostMock = vi.fn();

vi.mock("@/lib/scrape/looter2", () => ({
  fetchLooter2Post: (...args: unknown[]) => fetchLooter2PostMock(...args),
  fetchLooter2Reels: vi.fn(),
  fetchLooter2UserFeed: vi.fn(),
  resolveInstagramUserId: vi.fn(),
  isUserNotFoundMessage: vi.fn(() => false),
  Looter2RateLimitError: class extends Error {},
}));

beforeEach(() => {
  process.env.RAPIDAPI_KEY = "test-key";
});

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.RAPIDAPI_KEY;
});

const IG_URL = "https://www.instagram.com/p/ABC123/";

describe("fetchInstagramPostViaRapidApi — thumbnail field mapper", () => {
  it("falls back to thumbnail_src when display_url/thumbnail_url/image_versions2/thumbnail are all absent", async () => {
    // A realistic looter2 GraphVideo payload shape where the ONLY
    // thumbnail-bearing field present is thumbnail_src — the legacy V1 API
    // key some IG media nodes still return instead of the GraphQL fields.
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "111222333",
      shortcode: "ABC123",
      thumbnail_src: "https://scontent.cdninstagram.com/thumb_src_only.jpg",
      video_play_count: 500,
      edge_media_preview_like: { count: 42 },
      edge_media_to_parent_comment: { count: 3 },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL, { tier: "bulk" });

    expect(result).not.toBeNull();
    expect(result?.thumbnailUrl).toBe(
      "https://scontent.cdninstagram.com/thumb_src_only.jpg",
    );
    expect(result?.platformVideoId).toBe("111222333");
  });

  it("prefers thumbnail_url over thumbnail_src when both are present (priority order)", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "444555666",
      thumbnail_url: "https://scontent.cdninstagram.com/thumb_url_wins.jpg",
      thumbnail_src: "https://scontent.cdninstagram.com/thumb_src_loses.jpg",
      view_count: 10,
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL, { tier: "bulk" });

    expect(result?.thumbnailUrl).toBe(
      "https://scontent.cdninstagram.com/thumb_url_wins.jpg",
    );
  });

  it("prefers display_url over thumbnail_src when both are present (priority order)", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "777888999",
      display_url: "https://scontent.cdninstagram.com/display_url_wins.jpg",
      thumbnail_src: "https://scontent.cdninstagram.com/thumb_src_loses.jpg",
      like_count: 1,
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL, { tier: "bulk" });

    expect(result?.thumbnailUrl).toBe(
      "https://scontent.cdninstagram.com/display_url_wins.jpg",
    );
  });

  it("returns a null thumbnailUrl (not a bail) when no thumbnail field is present at all but other signals exist", async () => {
    // No thumbnail_src either — confirms the field is genuinely optional and
    // its absence alone doesn't cause a bail as long as another usable
    // signal (here: a strong numeric id) is present.
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "000111222",
      video_play_count: 7,
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL, { tier: "bulk" });

    expect(result).not.toBeNull();
    expect(result?.thumbnailUrl).toBeNull();
  });
});

describe("extractLooter2Owner / fetchInstagramPostViaRapidApi — owner mapping (2026-07-26)", () => {
  // Verified live against https://www.instagram.com/reel/DZMQVoIOQl9/:
  // owner.username = "aymaranursingstudent", full_name = "Aymara the nursing
  // student", id = "16320616845", profile_pic_url present,
  // edge_followed_by.count = null (so this must never surface a follower
  // count from this endpoint).
  it("maps a full owner object into result.owner", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "3912574031218936189",
      display_url: "https://cdn/x.jpg",
      owner: {
        username: "aymaranursingstudent",
        full_name: "Aymara the nursing student",
        id: "16320616845",
        profile_pic_url: "https://cdn.instagram.com/pic.jpg",
        is_private: false,
        is_verified: false,
        edge_followed_by: { count: null },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result?.owner).toEqual({
      username: "aymaranursingstudent",
      fullName: "Aymara the nursing student",
      profilePicUrl: "https://cdn.instagram.com/pic.jpg",
      platformUserId: "16320616845",
    });
  });

  it("accepts a numeric owner.id and coerces it to a string", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "1",
      display_url: "https://cdn/x.jpg",
      owner: { username: "natgeo", id: 787132 },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result?.owner).toEqual({
      username: "natgeo",
      fullName: null,
      profilePicUrl: null,
      platformUserId: "787132",
    });
  });

  it("returns owner: null when the payload has no owner field", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "2",
      display_url: "https://cdn/x.jpg",
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result?.owner).toBeNull();
  });

  it("treats a blank/whitespace owner.username as absent (owner: null)", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "3",
      display_url: "https://cdn/x.jpg",
      owner: { username: "   ", full_name: "Someone" },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result?.owner).toBeNull();
  });

  it("treats a non-object owner (e.g. a string or array) as absent (owner: null)", async () => {
    fetchLooter2PostMock.mockResolvedValueOnce({
      pk: "4",
      display_url: "https://cdn/x.jpg",
      owner: "not-an-object",
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result?.owner).toBeNull();
  });
});

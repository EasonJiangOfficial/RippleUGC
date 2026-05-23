/**
 * Tests for `fetchInstagramCreatorPostsViaRapidApi` — the RapidAPI
 * (instagram-scraper-stable-api) helper used to refresh a creator's
 * recent posts/reels.
 *
 * Exercises the happy path, the missing-key fallback path, and a network
 * error path. The underlying axios call is mocked so the tests run
 * hermetically (no network).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
      post: (...args: unknown[]) => mockAxiosPost(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

beforeEach(() => {
  mockAxiosPost.mockReset();
  mockAxiosGet.mockReset();
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

async function importHelper() {
  vi.resetModules();
  return import("@/lib/scrape/instagram-inspiration");
}

describe("fetchInstagramCreatorPostsViaRapidApi", () => {
  it("returns a normalized video list when RapidAPI returns a posts payload", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          {
            pk: "111",
            code: "ABC",
            media_type: 2,
            caption: { text: "first reel" },
            play_count: 1234,
            like_count: 56,
            comment_count: 7,
            taken_at: 1_700_000_000, // seconds
            image_versions2: {
              candidates: [{ url: "https://cdn/example1.jpg" }],
            },
            video_versions: [{ url: "https://cdn/example1.mp4" }],
          },
          // Non-video item must be filtered out.
          {
            pk: "222",
            code: "DEF",
            media_type: 1, // image
            caption: { text: "ignored" },
            like_count: 10,
          },
          {
            pk: "333",
            code: "GHI",
            media_type: 2,
            caption: "second reel",
            play_count: 8,
            like_count: 0,
            comment_count: 0,
            taken_at: 1_700_000_100,
          },
        ],
      },
    });

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("someuser", 50);

    expect(videos).toHaveLength(2);

    // Verify first video is fully mapped.
    expect(videos[0]).toMatchObject({
      platformVideoId: "111",
      caption: "first reel",
      thumbnailUrl: "https://cdn/example1.jpg",
      mediaUrl: "https://cdn/example1.mp4",
      postUrl: "https://www.instagram.com/reel/ABC/",
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
    });
    expect(videos[0].postedAt.getTime()).toBe(1_700_000_000 * 1000);

    // String caption path also works.
    expect(videos[1].caption).toBe("second reel");

    // Verify the request shape matches the stable-api contract.
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockAxiosPost.mock.calls[0];
    expect(url).toBe(
      "https://instagram-scraper-stable-api.p.rapidapi.com/get_ig_user_posts.php",
    );
    expect(String(body)).toContain("username_or_url=someuser");
    expect(String(body)).toContain("amount=50");
    expect((config as { headers: Record<string, string> }).headers["X-RapidAPI-Key"]).toBe(
      "test-key",
    );
    expect(
      (config as { headers: Record<string, string> }).headers["X-RapidAPI-Host"],
    ).toBe("instagram-scraper-stable-api.p.rapidapi.com");
  });

  it("throws when RAPIDAPI_KEY is not configured so the caller can fall back", async () => {
    // Explicit guard: ensure key is unset.
    delete process.env.RAPIDAPI_KEY;

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("anyuser"),
    ).rejects.toThrow(/RAPIDAPI_KEY/);

    expect(mockAxiosPost).not.toHaveBeenCalled();
  });

  it("propagates network errors so the caller can retry / fall back", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    mockAxiosPost.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("netfail"),
    ).rejects.toThrow(/ETIMEDOUT/);
  });

  it("returns an empty list when RapidAPI returns 0 posts", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    mockAxiosPost.mockResolvedValueOnce({ data: { posts: [] } });

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("empty-user");
    expect(videos).toEqual([]);
  });

  it("skips posts with no usable platformVideoId so they don't collide on the unique constraint", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          // No pk, no id — must be filtered out (would collide as empty string).
          {
            code: "ZZZ",
            media_type: 2,
            caption: { text: "orphan" },
          },
          // Valid row.
          {
            pk: "999",
            code: "WWW",
            media_type: 2,
            caption: { text: "good" },
            taken_at: 1_700_000_000,
          },
        ],
      },
    });

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("u");
    expect(videos).toHaveLength(1);
    expect(videos[0].platformVideoId).toBe("999");
  });

  it("handles taken_at_timestamp (GraphQL shape) and millisecond-scale timestamps", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosPost.mockResolvedValueOnce({
      data: {
        posts: [
          // Seconds-scale taken_at_timestamp (GraphQL shape).
          {
            pk: "1",
            code: "S",
            media_type: 2,
            taken_at_timestamp: 1_700_000_000,
          },
          // Millisecond-scale (>10^12) — must not be multiplied again.
          {
            pk: "2",
            code: "M",
            media_type: 2,
            taken_at: 1_700_000_000_000,
          },
        ],
      },
    });

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("u");
    expect(videos[0].postedAt.getTime()).toBe(1_700_000_000 * 1000);
    expect(videos[1].postedAt.getTime()).toBe(1_700_000_000_000);
  });

  it("delegates to scrapeInstagramViaRapidApi (same backing endpoint)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    mockAxiosPost.mockResolvedValue({ data: { posts: [] } });

    const { fetchInstagramCreatorPostsViaRapidApi, scrapeInstagramViaRapidApi } =
      await importHelper();

    await fetchInstagramCreatorPostsViaRapidApi("alias-user", 25);
    await scrapeInstagramViaRapidApi("alias-user", 25);

    expect(mockAxiosPost).toHaveBeenCalledTimes(2);
    // Same URL + same form body → same upstream call.
    expect(mockAxiosPost.mock.calls[0][0]).toBe(mockAxiosPost.mock.calls[1][0]);
    expect(String(mockAxiosPost.mock.calls[0][1])).toBe(
      String(mockAxiosPost.mock.calls[1][1]),
    );
  });
});

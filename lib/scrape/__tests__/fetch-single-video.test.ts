/**
 * Tests for the single-video metadata fetcher, focused on the Instagram
 * RapidAPI routing added by the example-video Instagram fix.
 *
 * RapidAPI is exercised by mocking axios; yt-dlp is mocked at the
 * `child_process.execFile` level (the same way the production code calls
 * it). The TikTok path is verified to remain on the existing oEmbed +
 * yt-dlp chain (RapidAPI is never invoked).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockExecFile = vi.fn();
const mockFetch = vi.fn();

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

vi.mock("child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));

// Stub global fetch (oEmbed path uses it).
beforeEach(() => {
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockAxiosGet.mockReset();
  mockAxiosPost.mockReset();
  mockExecFile.mockReset();
  mockFetch.mockReset();
  delete process.env.RAPIDAPI_KEY;
});

// Lazy import — the module reads process.env at call time, but we want a
// fresh module per test to avoid stale state from prior describe blocks.
async function importFetchSingleVideo() {
  // Reset module cache so the per-test env mutations are picked up
  // consistently. (Mocks above persist across resetModules.)
  vi.resetModules();
  return import("@/lib/scrape/fetch-single-video");
}

describe("fetchSingleVideo — Instagram via RapidAPI", () => {
  const IG_URL = "https://www.instagram.com/reel/ABC123/";

  it("routes IG URLs through RapidAPI when RAPIDAPI_KEY is set and maps the response", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      data: {
        pk: "987654321",
        shortcode: "ABC123",
        edge_media_to_caption: {
          edges: [{ node: { text: "test caption" } }],
        },
        display_url: "https://cdn.instagram.com/thumb.jpg",
        video_play_count: 12345,
        edge_media_preview_like: { count: 678 },
        edge_media_preview_comment: { count: 90 },
        taken_at_timestamp: 1_700_000_000,
        owner: { username: "creator_handle" },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("987654321");
    expect(meta.caption).toBe("test caption");
    expect(meta.thumbnailUrl).toBe("https://cdn.instagram.com/thumb.jpg");
    expect(meta.viewCount).toBe(12345);
    expect(meta.likeCount).toBe(678);
    expect(meta.commentCount).toBe(90);
    expect(meta.postedAt).toEqual(new Date(1_700_000_000 * 1000));

    // RapidAPI should be the only network call — no oEmbed, no yt-dlp.
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockAxiosGet.mock.calls[0];
    expect(url).toContain("instagram-scraper-stable-api.p.rapidapi.com");
    expect(url).toContain("get_media_data.php");
    expect((config as { params: Record<string, unknown> }).params.reel_post_code_or_url).toBe(IG_URL);
    expect((config as { params: Record<string, unknown> }).params.type).toBe("reel");
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("falls back to oEmbed → yt-dlp when RapidAPI returns an error payload", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({
      data: { error: "media not found" },
    });

    // IG oEmbed is skipped internally; the fallback calls yt-dlp directly.
    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "ytdlp_id",
          title: "ytdlp caption",
          thumbnail: "https://cdn/ytdlp_thumb.jpg",
          view_count: 100,
          like_count: 10,
          comment_count: 5,
          timestamp: 1_700_000_001,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("ytdlp_id");
    expect(meta.caption).toBe("ytdlp caption");
    expect(meta.thumbnailUrl).toBe("https://cdn/ytdlp_thumb.jpg");
    expect(meta.viewCount).toBe(100);

    // Sanity: yt-dlp was invoked AND a fallback log line was emitted.
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const fallbackLogged = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("falling back to oembed/yt-dlp"),
      ),
    );
    expect(fallbackLogged).toBe(true);

    warnSpy.mockRestore();
  });

  it("falls back to oEmbed → yt-dlp when RapidAPI throws and logs the fallback", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Simulate a network/HTTP error: axios rejects.
    mockAxiosGet.mockRejectedValueOnce(new Error("ECONNRESET"));

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "ytdlp_id2",
          title: "fallback caption",
          thumbnail: "https://cdn/fallback.jpg",
          view_count: 50,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("ytdlp_id2");
    expect(meta.caption).toBe("fallback caption");
    expect(meta.viewCount).toBe(50);

    // Both the RapidAPI failure log AND the fallback path should appear.
    const sawRapidApiFailure = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) => typeof a === "string" && a.includes("RapidAPI request failed"),
      ),
    );
    expect(sawRapidApiFailure).toBe(true);

    warnSpy.mockRestore();
  });

  it("uses oEmbed → yt-dlp directly when RAPIDAPI_KEY is missing and logs the reason", async () => {
    // No RAPIDAPI_KEY set in env.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "no_key_id",
          title: "no key caption",
          view_count: 7,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("no_key_id");
    expect(meta.caption).toBe("no key caption");

    // RapidAPI must NOT have been invoked.
    expect(mockAxiosGet).not.toHaveBeenCalled();
    // The "no key" reason should appear in logs.
    const sawNoKeyLog = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) => typeof a === "string" && a.includes("RAPIDAPI_KEY not configured"),
      ),
    );
    expect(sawNoKeyLog).toBe(true);

    warnSpy.mockRestore();
  });
});

describe("fetchSingleVideo — Instagram /p/ URL and timestamp edge cases", () => {
  it("sends type=post for /p/ URLs (regular feed posts) so the API doesn't reject them as non-reels", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const PHOTO_URL = "https://www.instagram.com/p/XYZ999/";

    mockAxiosGet.mockResolvedValueOnce({
      data: {
        pk: "5555",
        edge_media_to_caption: { edges: [{ node: { text: "post caption" } }] },
        display_url: "https://cdn/post_thumb.jpg",
        video_play_count: 0,
        edge_media_preview_like: { count: 1 },
        edge_media_preview_comment: { count: 0 },
        taken_at_timestamp: 1_700_000_010,
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(PHOTO_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("5555");
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [, config] = mockAxiosGet.mock.calls[0];
    expect((config as { params: Record<string, unknown> }).params.type).toBe("post");
    expect((config as { params: Record<string, unknown> }).params.reel_post_code_or_url).toBe(PHOTO_URL);
  });

  it("handles a millisecond-scale taken_at_timestamp by detecting the scale", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const IG_URL = "https://www.instagram.com/reel/MS_TS/";

    // 13-digit number → already milliseconds.
    const msTimestamp = 1_700_000_000_000;
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        pk: "ms_test",
        display_url: "https://cdn/ms.jpg",
        taken_at_timestamp: msTimestamp,
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.postedAt).toEqual(new Date(msTimestamp));
  });

  it("falls back to yt-dlp when RapidAPI returns only malformed counts and no identifiable fields", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const IG_URL = "https://www.instagram.com/reel/NAN_COUNTS/";

    // Garbage counts + no id/caption/thumb/date — should be treated as
    // "no usable fields" and fall through to yt-dlp, NOT returned as a
    // bogus all-zero success.
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        video_play_count: "N/A",
        like_count: "N/A",
        comment_count: "N/A",
      },
    });

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "ytdlp_after_nan",
          title: "rescued by yt-dlp",
          view_count: 11,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.platformVideoId).toBe("ytdlp_after_nan");
    expect(meta.caption).toBe("rescued by yt-dlp");
    expect(meta.viewCount).toBe(11);
    // Confirms the helper actually rejected the malformed payload.
    const fallbackLogged = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("no usable fields"),
      ),
    );
    expect(fallbackLogged).toBe(true);
    warnSpy.mockRestore();
  });

  it("returns postedAt=null when the RapidAPI taken_at is bogus (string garbage / NaN)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const IG_URL = "https://www.instagram.com/reel/BAD_TS/";

    mockAxiosGet.mockResolvedValueOnce({
      data: {
        pk: "bad_ts",
        display_url: "https://cdn/bad_ts.jpg",
        taken_at_timestamp: "not-a-number",
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.postedAt).toBeNull();
    expect(meta.platformVideoId).toBe("bad_ts");
  });
});

describe("fetchSingleVideo — TikTok path unchanged", () => {
  const TT_URL = "https://www.tiktok.com/@user/video/7123456789012345678";

  it("uses oEmbed + yt-dlp for TikTok URLs and never calls RapidAPI", async () => {
    process.env.RAPIDAPI_KEY = "test-key"; // Even with a key, TikTok must skip RapidAPI.

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "tt caption",
          thumbnail_url: "https://cdn/tt_thumb.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "tt_id",
          title: "tt full caption",
          thumbnail: "https://cdn/tt_full_thumb.jpg",
          view_count: 999,
          like_count: 100,
          comment_count: 10,
          timestamp: 1_700_000_002,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(TT_URL);

    expect(meta.platform).toBe("TIKTOK");
    expect(meta.platformVideoId).toBe("tt_id");
    expect(meta.viewCount).toBe(999);
    // RapidAPI must NEVER be called on the TikTok path.
    expect(mockAxiosGet).not.toHaveBeenCalled();
    // oEmbed (fetch) was called once for TikTok.
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });
});

describe("parseVideoUrl", () => {
  it("rejects unrecognized URLs through the public fetchSingleVideo entrypoint", async () => {
    const { fetchSingleVideo } = await importFetchSingleVideo();
    await expect(fetchSingleVideo("https://example.com/not-a-video")).rejects.toThrow(
      /Unrecognized video URL/,
    );
  });
});

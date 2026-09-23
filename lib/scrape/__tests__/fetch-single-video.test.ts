/**
 * Tests for the single-video metadata fetcher, focused on the Instagram
 * RapidAPI routing added by the example-video Instagram fix.
 *
 * Migration note (May 2026)
 * ─────────────────────────
 * The IG path now calls looter2's `GET /post?url=…` instead of the
 * legacy `instagram-scraper-stable-api/get_media_data.php`. The response
 * payload is wrapped under `body` (looter2 envelope); the
 * `fetchLooter2Post` helper strips it and hands the media node to the
 * mapper. Test fixtures below build the envelope so the wire-contract is
 * checked end-to-end.
 *
 * yt-dlp is mocked at the `child_process.execFile` level. As of 2026-07-25
 * (owner ruling — no TikTok code path may touch yt-dlp/a proxy), TikTok
 * routes through tiktok-api23 RapidAPI first, oEmbed-only as its fallback —
 * `mockExecFile` must NEVER be called for a TikTok URL, in any combination.
 * YouTube keeps the oEmbed + yt-dlp chain, but (independent-review defect 3
 * fix) yt-dlp is now gated by `canSpawnYtDlp()` the same way Instagram's
 * last resort is — never spawned when `process.env.VERCEL` is set.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockAxiosPost = vi.fn();
const mockExecFile = vi.fn();
const mockFetch = vi.fn();
// Overridable per-test so the budget-exhaustion tests (defect 4) can make
// the looter2 daily-budget gate (lib/scrape/looter2-budget.ts) see a spend
// over its threshold. Every other test relies on the default (null → "no
// spend recorded") set below and re-armed in afterEach.
const mockRedisGet = vi.fn<() => Promise<string | null>>(async () => null);
const mockRedisSet = vi.fn<() => Promise<string | null>>(async () => "OK");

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

// looter2 calls Prisma when resolving handle → user_id; the /post helper
// does not, but the import graph still pulls in lib/prisma. Stub it so
// importing the module doesn't try to connect to a real DB.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

vi.mock("child_process", () => ({
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));

// The looter2 daily-budget gate (lib/scrape/looter2-budget.ts) reads today's
// spend from Redis before every request. Pin Redis to "no spend recorded" so
// these tests stay deterministic regardless of any local Redis state.
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: () => mockRedisGet(),
    set: () => mockRedisSet(),
    incrby: async () => 1,
    expire: async () => 1,
  }),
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
  mockRedisGet.mockReset();
  mockRedisGet.mockImplementation(async () => null);
  mockRedisSet.mockReset();
  mockRedisSet.mockImplementation(async () => "OK");
  delete process.env.RAPIDAPI_KEY;
  delete process.env.VERCEL;
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT;
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT;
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

    // Looter2 /post envelope: { status, body: <media node> }
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "987654321",
          shortcode: "ABC123",
          edge_media_to_caption: {
            edges: [{ node: { text: "test caption" } }],
          },
          display_url: "https://cdn.instagram.com/thumb.jpg",
          video_play_count: 12345,
          edge_media_preview_like: { count: 678 },
          edge_media_to_parent_comment: { count: 90 },
          taken_at_timestamp: 1_700_000_000,
          owner: { username: "creator_handle" },
        },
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
    // The payload's `owner` is mapped into `author` — this is what lets
    // resolvePublicCreatorVideoFromUrl create the pasted reference's
    // PublicCreator under the REAL handle instead of a synthetic one.
    expect(meta.author).toEqual({
      username: "creator_handle",
      displayName: null,
      profilePicUrl: null,
      platformUserId: null,
    });

    // RapidAPI should be the only network call — no oEmbed, no yt-dlp.
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockAxiosGet.mock.calls[0];
    expect(url).toBe("https://instagram-looter2.p.rapidapi.com/post");
    expect((config as { params: Record<string, unknown> }).params.url).toBe(IG_URL);
    expect((config as { headers: Record<string, string> }).headers["x-rapidapi-host"]).toBe(
      "instagram-looter2.p.rapidapi.com",
    );
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("maps a full owner (username + full_name + profile_pic_url + id) into author", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "987654321",
          display_url: "https://cdn.instagram.com/thumb.jpg",
          owner: {
            username: "aymaranursingstudent",
            full_name: "Aymara the nursing student",
            id: "16320616845",
            profile_pic_url: "https://cdn.instagram.com/pic.jpg",
            is_private: false,
            is_verified: false,
            edge_followed_by: { count: null },
          },
        },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.author).toEqual({
      username: "aymaranursingstudent",
      displayName: "Aymara the nursing student",
      profilePicUrl: "https://cdn.instagram.com/pic.jpg",
      platformUserId: "16320616845",
    });
  });

  it("returns author: null when the payload has no owner field at all", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: { pk: "111", display_url: "https://cdn/x.jpg" },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.author).toBeNull();
  });

  it("treats a blank/whitespace owner.username as absent (author: null)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "222",
          display_url: "https://cdn/y.jpg",
          owner: { username: "   ", full_name: "Someone" },
        },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.author).toBeNull();
  });

  it("falls back to oEmbed → yt-dlp when RapidAPI returns an error payload", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Error returned in the envelope (looter2 surfaces these as top-level `error`).
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: false, error: "media not found" },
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
    // Neither oEmbed nor yt-dlp carries author identity.
    expect(meta.author).toBeNull();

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

  it("falls back to oEmbed → yt-dlp when looter2 returns an empty body envelope", async () => {
    // Distinct from the error-payload case above: looter2 sometimes
    // returns `{status: true, body: null}` for media it can't read
    // (rate-limited, age-gated, deleted). The mapper must treat that
    // the same as a network failure.
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: true, body: null },
    });

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "ytdlp_rescue",
          title: "rescued",
          thumbnail: "https://cdn/x.jpg",
          view_count: 50,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);
    expect(meta.platformVideoId).toBe("ytdlp_rescue");
    expect(meta.viewCount).toBe(50);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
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

    // Both the looter2 failure log AND the fallback path should appear.
    const sawRapidApiFailure = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          // looter2.ts emits `[Looter2 /post] request failed (...)`.
          // The IG Single wrapper also surfaces the fallback log via
          // `falling back to oembed/yt-dlp`.
          (a.includes("[Looter2 /post] request failed") ||
            a.includes("falling back to oembed/yt-dlp")),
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

// ─── Vercel serverless: never spawn yt-dlp for Instagram ─────────────────────
// Owner-facing failure was:
//   "Could not fetch Instagram video metadata (rapidapi returned no data
//    and yt-dlp/oembed failed: yt-dlp error: spawn yt-dlp ENOENT)"
// because the paste-link attach route runs on Vercel (no yt-dlp binary) and
// fell through to execFile("yt-dlp") after RapidAPI returned empty.
describe("fetchSingleVideo — Instagram on Vercel (no yt-dlp binary)", () => {
  const IG_URL = "https://www.instagram.com/reel/ABC123/";

  it("does not spawn yt-dlp when RapidAPI returns empty, and throws a clear error (no ENOENT)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    process.env.VERCEL = "1";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: true, body: null },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    let thrown: Error | null = null;
    try {
      await fetchSingleVideo(IG_URL);
    } catch (err) {
      thrown = err instanceof Error ? err : new Error(String(err));
    }

    expect(thrown).not.toBeNull();
    expect(thrown!.message).toMatch(/RapidAPI returned no usable data/);
    expect(thrown!.message).not.toMatch(/ENOENT|yt-dlp/);
    expect(mockExecFile).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it("does not spawn yt-dlp when RAPIDAPI_KEY is missing on Vercel", async () => {
    process.env.VERCEL = "1";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { fetchSingleVideo } = await importFetchSingleVideo();
    await expect(fetchSingleVideo(IG_URL)).rejects.toThrow(
      /RAPIDAPI_KEY is not configured/,
    );
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(mockAxiosGet).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it("still succeeds via RapidAPI on Vercel when looter2 returns usable fields", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    process.env.VERCEL = "1";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "999",
          display_url: "https://cdn/ok.jpg",
          edge_media_to_caption: {
            edges: [{ node: { text: "works on vercel" } }],
          },
        },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("999");
    expect(meta.caption).toBe("works on vercel");
    expect(mockExecFile).not.toHaveBeenCalled();
  });
});

// ─── Defect 4 (independent review): budget exhaustion must not always throw ─
// fetchInstagramPostViaRapidApi's call chain (fetchLooter2Post →
// classifyLooter2PostFetch → looter2RequestHeaders → ensureLooter2Budget,
// lib/scrape/looter2-budget.ts) throws the typed Looter2BudgetExhaustedError
// UN-WRAPPED, before looter2's axios.get() ever fires, once today's spend
// hits the tier's ceiling. fetchInstagramSingleVideo's catch used to wrap
// this into a plain Error and throw unconditionally, which killed the
// working oEmbed/yt-dlp fallback on the Railway worker / local the moment
// the RapidAPI daily budget was hit. Fixed: fall through to that fallback
// when yt-dlp CAN run (not Vercel); rethrow the ORIGINAL typed error (not a
// generic wrapped Error) only when it truly can't (Vercel), so a caller can
// still `instanceof`-check budget exhaustion apart from a real failure.
describe("fetchSingleVideo — Instagram RapidAPI budget exhaustion (defect 4)", () => {
  const IG_URL = "https://www.instagram.com/reel/BUDGET1/";

  it("falls through to yt-dlp when the daily budget is exhausted and yt-dlp CAN run (not Vercel)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    // Comfortably over any plausible daily limit (hard fallback is
    // 7,500/day) so the gate reads as closed regardless of any
    // RAPIDAPI_INSTAGRAM_LOOTER2_*_LIMIT set in the ambient environment.
    mockRedisGet.mockImplementation(async () => "999999999");
    // Prevent the fire-and-forget budget-exhausted alert from claiming the
    // Redis dedupe key and lazy-importing lib/email/admin-alerts (a real
    // send path this test must not touch) — see alertBudgetExhausted's
    // `redis.set(...)` NX claim in looter2-budget.ts.
    mockRedisSet.mockImplementation(async () => null);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockExecFile.mockImplementation((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "yt999",
          title: "fallback via yt-dlp",
          view_count: 42,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    // The RapidAPI HTTP call is never reached — the budget gate throws
    // inside looter2RequestHeaders, BEFORE looter2's axios.get() fires.
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.caption).toBe("fallback via yt-dlp");
    expect(meta.viewCount).toBe(42);

    const fallbackLogged = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("budget exhausted") &&
          a.includes("falling back to oembed/yt-dlp"),
      ),
    );
    expect(fallbackLogged).toBe(true);

    warnSpy.mockRestore();
  });

  it("rejects with the typed Looter2BudgetExhaustedError itself (not a generic Error) when yt-dlp can't run (Vercel)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    process.env.VERCEL = "1";
    mockRedisGet.mockImplementation(async () => "999999999");
    mockRedisSet.mockImplementation(async () => null);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { fetchSingleVideo } = await importFetchSingleVideo();
    // Fetched from the SAME fresh module graph fetchSingleVideo was just
    // loaded from (no intervening vi.resetModules() in between) — needed so
    // `instanceof` below sees the identical class identity the thrown
    // error's prototype actually has (a top-of-file static import would
    // instead bind to the pre-reset module instance and always mismatch).
    const { Looter2BudgetExhaustedError: FreshLooter2BudgetExhaustedError } =
      await import("@/lib/scrape/looter2-budget");

    let thrown: unknown = null;
    try {
      await fetchSingleVideo(IG_URL);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(FreshLooter2BudgetExhaustedError);
    expect((thrown as Error).message).toMatch(
      /Looter2 daily call budget exhausted/,
    );
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(mockAxiosGet).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });
});

describe("fetchSingleVideo — Instagram /p/ URL and timestamp edge cases", () => {
  it("passes the full IG /p/ URL straight through to looter2's /post endpoint", async () => {
    // Looter2's /post only takes `url=<full-url>` — there's no `type`
    // param distinction between reel and post like the legacy
    // stable-api had. The helper still infers the type internally
    // (used only when reconstructing a URL from a bare shortcode) but
    // does NOT send it on the wire. This test pins that.
    process.env.RAPIDAPI_KEY = "test-key";
    const PHOTO_URL = "https://www.instagram.com/p/XYZ999/";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "5555",
          edge_media_to_caption: { edges: [{ node: { text: "post caption" } }] },
          display_url: "https://cdn/post_thumb.jpg",
          video_play_count: 0,
          edge_media_preview_like: { count: 1 },
          edge_media_to_parent_comment: { count: 0 },
          taken_at_timestamp: 1_700_000_010,
        },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(PHOTO_URL);

    expect(meta.platform).toBe("INSTAGRAM");
    expect(meta.platformVideoId).toBe("5555");
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [url, config] = mockAxiosGet.mock.calls[0];
    expect(url).toBe("https://instagram-looter2.p.rapidapi.com/post");
    expect((config as { params: Record<string, unknown> }).params.url).toBe(PHOTO_URL);
  });

  it("handles a millisecond-scale taken_at_timestamp by detecting the scale", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const IG_URL = "https://www.instagram.com/reel/MS_TS/";

    // 13-digit number → already milliseconds.
    const msTimestamp = 1_700_000_000_000;
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "ms_test",
          display_url: "https://cdn/ms.jpg",
          taken_at_timestamp: msTimestamp,
        },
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
      status: 200,
      data: {
        status: true,
        body: {
          video_play_count: "N/A",
          like_count: "N/A",
          comment_count: "N/A",
        },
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
      status: 200,
      data: {
        status: true,
        body: {
          pk: "bad_ts",
          display_url: "https://cdn/bad_ts.jpg",
          taken_at_timestamp: "not-a-number",
        },
      },
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(IG_URL);

    expect(meta.postedAt).toBeNull();
    // "bad_ts" → "bad": every IG id now goes through `igMediaIdOf`, which
    // strips the `_<ownerId>` suffix so one post keys identically whichever
    // endpoint returned it. The underscore in this fixture's synthetic id is
    // incidental — the subject of this test is the bogus-timestamp handling
    // asserted above.
    expect(meta.platformVideoId).toBe("bad");
  });
});

describe("fetchSingleVideo — TikTok via RapidAPI, oEmbed-only fallback, NEVER yt-dlp", () => {
  const TT_URL = "https://www.tiktok.com/@user/video/7123456789012345678";

  it("routes TikTok URLs through tiktok-api23 RapidAPI and maps the response", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      data: {
        itemInfo: {
          itemStruct: {
            id: "7123456789012345678",
            desc: "tt caption",
            author: { uniqueId: "user" },
            video: { cover: "https://p16-sign.tiktokcdn-us.com/cover.jpeg" },
            stats: { playCount: 999, diggCount: 100, commentCount: 10 },
            createTime: 1_700_000_002,
          },
        },
      },
      headers: {},
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(TT_URL);

    expect(meta.platform).toBe("TIKTOK");
    expect(meta.platformVideoId).toBe("7123456789012345678");
    expect(meta.caption).toBe("tt caption");
    expect(meta.viewCount).toBe(999);
    expect(meta.likeCount).toBe(100);
    expect(meta.commentCount).toBe(10);
    expect(meta.postedAt).toEqual(new Date(1_700_000_002 * 1000));
    // Author comes from the PERMALINK's `@handle`, not the API's `author`
    // object (which only carries a display name — see fetch-single-video.ts's
    // fetchTikTokSingleVideo doc comment).
    expect(meta.author).toEqual({
      username: "user",
      displayName: null,
      profilePicUrl: null,
      platformUserId: null,
    });

    // RapidAPI is the ONE network call — no oEmbed, and (the load-bearing
    // property) no yt-dlp.
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    const [url] = mockAxiosGet.mock.calls[0];
    expect(String(url)).toContain("tiktok-api23");
    expect(String(url)).toContain("/api/post/detail");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("still populates author from the permalink on the oEmbed fallback path", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({ data: {}, headers: {} });
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ title: "oembed caption" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(TT_URL);

    expect(meta.author).toEqual({
      username: "user",
      displayName: null,
      profilePicUrl: null,
      platformUserId: null,
    });
  });

  it("returns author: null for a short link with no @handle in the URL", async () => {
    // Short links (vm./vt.tiktok.com) carry no @handle at all — parseVideoUrl
    // returns a null platformVideoId for these, so RapidAPI is skipped
    // entirely and oEmbed is the only path; extractTikTokHandle has nothing
    // to extract either way.
    const SHORT_URL = "https://vm.tiktok.com/ZMabc123/";
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ title: "short link caption" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(SHORT_URL);

    expect(meta.author).toBeNull();
  });

  it("recovers a short-link video id from TikTok's oEmbed markup", async () => {
    const shortUrl = "https://vm.tiktok.com/ZMabc123/";
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      title: "short link caption",
      html: '<blockquote class="tiktok-embed" cite="https://www.tiktok.com/@creator/video/6718335390845095173" data-video-id="6718335390845095173"></blockquote>',
    }), { status: 200 }));

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(shortUrl);

    expect(meta.platformVideoId).toBe("6718335390845095173");
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("falls back to oEmbed (NEVER yt-dlp) when the RapidAPI result is empty", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({ data: {}, headers: {} });
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "oembed caption",
          thumbnail_url: "https://cdn/oembed_thumb.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(TT_URL);

    expect(meta.platform).toBe("TIKTOK");
    // oEmbed carries no id — the parsed url's own id is used.
    expect(meta.platformVideoId).toBe("7123456789012345678");
    expect(meta.caption).toBe("oembed caption");
    expect(meta.thumbnailUrl).toBe("https://cdn/oembed_thumb.jpg");
    // oEmbed-only means no counts and no postedAt — an accepted ceiling now
    // that there is no second engine behind it.
    expect(meta.viewCount).toBe(0);
    expect(meta.postedAt).toBeNull();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockExecFile).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("falls back to oEmbed (NEVER yt-dlp) when the RapidAPI call throws", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockRejectedValueOnce(new Error("ECONNRESET"));
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ title: "rescued by oembed" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(TT_URL);

    expect(meta.caption).toBe("rescued by oembed");
    expect(mockExecFile).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("uses oEmbed-only (NEVER RapidAPI or yt-dlp) when RAPIDAPI_KEY is unset", async () => {
    // No RAPIDAPI_KEY set in env.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "no key caption",
          thumbnail_url: "https://cdn/no_key_thumb.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(TT_URL);

    expect(meta.platform).toBe("TIKTOK");
    expect(meta.caption).toBe("no key caption");
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(mockExecFile).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("throws an honest error (NEVER falls through to yt-dlp) when BOTH RapidAPI and oEmbed fail", async () => {
    // This is the load-bearing regression guard: TikTok's fallback chain
    // ends at oEmbed. There must be no third rung that spawns yt-dlp, no
    // matter how badly both of the first two fail.
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockRejectedValueOnce(new Error("rapidapi down"));
    mockFetch.mockResolvedValueOnce(new Response("not found", { status: 404 }));

    const { fetchSingleVideo } = await importFetchSingleVideo();
    await expect(fetchSingleVideo(TT_URL)).rejects.toThrow(
      /Could not fetch TikTok video metadata/,
    );
    expect(mockExecFile).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("never invokes the yt-dlp runner for a TikTok URL, in any RapidAPI/oEmbed combination", async () => {
    // The single assertion the coordinator asked for by name: no matter how
    // fetchSingleVideo resolves a TikTok URL, execFile (the yt-dlp seam) is
    // never called. Exercises the RapidAPI-success path.
    process.env.RAPIDAPI_KEY = "test-key";
    mockAxiosGet.mockResolvedValueOnce({
      data: {
        itemInfo: {
          itemStruct: {
            id: "7123456789012345678",
            author: { uniqueId: "user" },
            stats: {},
            createTime: 0,
          },
        },
      },
      headers: {},
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    await fetchSingleVideo(TT_URL);

    expect(mockExecFile).not.toHaveBeenCalled();
  });
});

// ─── Defect 3 (independent review): YouTube must respect canSpawnYtDlp() too ─
// #1156 fixed Instagram-only Vercel yt-dlp spawning (`spawn yt-dlp ENOENT`),
// but fetchSingleVideo's YouTube branch called fetchViaYtDlp unconditionally
// — a paste-link attach for a YouTube URL on Vercel hit the identical
// ENOENT failure mode. Fixed by gating it behind the same canSpawnYtDlp()
// check, with an error message that tells "yt-dlp isn't available on this
// runtime" (Vercel) apart from "yt-dlp ran and failed" (Railway/local).
describe("fetchSingleVideo — YouTube (defect 3: yt-dlp gated by canSpawnYtDlp)", () => {
  const YT_URL = "https://www.youtube.com/watch?v=abc123XYZ";

  it("does not spawn yt-dlp on Vercel, and still returns metadata via oEmbed", async () => {
    process.env.VERCEL = "1";

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: "youtube oembed caption",
          thumbnail_url: "https://cdn.youtube.com/thumb.jpg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(YT_URL);

    expect(meta.platform).toBe("YOUTUBE");
    expect(meta.caption).toBe("youtube oembed caption");
    expect(meta.thumbnailUrl).toBe("https://cdn.youtube.com/thumb.jpg");
    // Neither counts nor postedAt survive oEmbed-only — that's the accepted
    // degraded ceiling on Vercel (no yt-dlp binary there).
    expect(meta.viewCount).toBe(0);
    expect(meta.postedAt).toBeNull();

    expect(mockExecFile).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [oembedUrl] = mockFetch.mock.calls[0];
    expect(String(oembedUrl)).toContain("youtube.com/oembed");
  });

  it("throws an actionable 'yt-dlp isn't available on this runtime' error on Vercel when oEmbed also returns nothing (no ENOENT spawn)", async () => {
    process.env.VERCEL = "1";

    mockFetch.mockResolvedValueOnce(new Response("not found", { status: 404 }));

    const { fetchSingleVideo } = await importFetchSingleVideo();
    let thrown: Error | null = null;
    try {
      await fetchSingleVideo(YT_URL);
    } catch (err) {
      thrown = err instanceof Error ? err : new Error(String(err));
    }

    expect(thrown).not.toBeNull();
    expect(thrown!.message).toMatch(/yt-dlp isn't available on this runtime/);
    expect(thrown!.message).not.toMatch(/ENOENT/);
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("still uses yt-dlp for full metadata (counts + postedAt) when NOT on Vercel — regression guard", async () => {
    // No process.env.VERCEL set — canSpawnYtDlp() must stay true here so
    // this existing, working fallback isn't accidentally broken by the gate.
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ title: "oembed-only caption" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    mockExecFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(
        null,
        JSON.stringify({
          id: "yt_full_id",
          title: "yt-dlp caption",
          thumbnail: "https://cdn.youtube.com/ytdlp_thumb.jpg",
          view_count: 5000,
          like_count: 400,
          comment_count: 30,
          timestamp: 1_700_000_002,
        }),
        "",
      );
    });

    const { fetchSingleVideo } = await importFetchSingleVideo();
    const meta = await fetchSingleVideo(YT_URL);

    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expect(meta.platform).toBe("YOUTUBE");
    expect(meta.platformVideoId).toBe("yt_full_id");
    // yt-dlp's fields win over oEmbed's when both resolve (existing ??
    // precedence in fetchSingleVideo's YouTube return block).
    expect(meta.caption).toBe("yt-dlp caption");
    expect(meta.viewCount).toBe(5000);
    expect(meta.likeCount).toBe(400);
    expect(meta.commentCount).toBe(30);
    expect(meta.postedAt).toEqual(new Date(1_700_000_002 * 1000));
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

// ─── Loosened "no usable fields" guard + diagnostic logging ─────────────────
// These tests pin the regression fix for the user-reported failure mode:
//   "Could not fetch Instagram video metadata (rapidapi returned no data
//    and yt-dlp/oembed failed: yt-dlp error: spawn yt-dlp ENOENT)"
// for three real IG reels. The old guard required EVERY signal to be falsy,
// so a payload with thumbnail + play_count but no caption / like count was
// wrongly rejected. The fix accepts any single useful signal.
describe("fetchInstagramPostViaRapidApi — loosened guard for reels", () => {
  const IG_URL = "https://www.instagram.com/reel/DRfFHShEbOr/";

  it("returns a result when only a thumbnail is present (caption + counts empty)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    // Minimum useful payload: only display_url is present. Pre-fix this
    // would have been rejected by the all-falsy guard.
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          display_url: "https://cdn.instagram.com/thumb-only.jpg",
        },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );

    const result = await fetchInstagramPostViaRapidApi(IG_URL);
    expect(result).not.toBeNull();
    expect(result?.thumbnailUrl).toBe("https://cdn.instagram.com/thumb-only.jpg");
    expect(result?.viewCount).toBe(0);
    expect(result?.likeCount).toBe(0);
    expect(result?.commentCount).toBe(0);
  });

  it("returns a result when only a play count is present (no caption, no thumb)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          video_play_count: 50_000,
        },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );

    const result = await fetchInstagramPostViaRapidApi(IG_URL);
    expect(result).not.toBeNull();
    expect(result?.viewCount).toBe(50_000);
  });

  it("maps a realistic reel payload (id + thumb + counts + ts) with all fields", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "3654783891234567890",
          code: "DRfFHShEbOr",
          media_type: 2, // 2 = video/reel
          product_type: "clips",
          image_versions2: {
            candidates: [{ url: "https://cdn.instagram.com/reel-thumb.jpg" }],
          },
          video_play_count: 1_234_567,
          like_count: 45_678,
          comment_count: 234,
          caption: { text: "real reel caption" },
          taken_at: 1_700_000_000,
        },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );

    const result = await fetchInstagramPostViaRapidApi(IG_URL);
    expect(result).not.toBeNull();
    expect(result?.platformVideoId).toBe("3654783891234567890");
    expect(result?.thumbnailUrl).toBe("https://cdn.instagram.com/reel-thumb.jpg");
    expect(result?.caption).toBe("real reel caption");
    expect(result?.viewCount).toBe(1_234_567);
    expect(result?.likeCount).toBe(45_678);
    expect(result?.commentCount).toBe(234);
    expect(result?.postedAt).toEqual(new Date(1_700_000_000 * 1000));
  });

  it("maps the GraphQL response shape (edge_media_to_parent_comment + video_view_count)", async () => {
    // Some looter2 deployments return /post in the GraphQL shape (with
    // edge_ wrappers) instead of the V1 shape. This pins the mapper's
    // GraphQL-aware fallback fields. Regression guard for the prior
    // stable-api mapper that read `edge_media_to_comment` (V1 alias)
    // and silently zeroed real comment counts on GraphQL responses.
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          id: "1234567890_42",
          shortcode: "GRAPHQL_REEL",
          // No `pk` field: the GraphQL response uses `id` instead.
          // No `play_count`: the GraphQL response uses `video_view_count`.
          // No `comment_count`: the GraphQL response wraps it in
          // `edge_media_to_parent_comment.count`.
          display_url: "https://cdn/gql.jpg",
          video_view_count: 88_888,
          edge_media_preview_like: { count: 4_321 },
          edge_media_to_parent_comment: { count: 567 },
          edge_media_to_caption: { edges: [{ node: { text: "gql caption" } }] },
          taken_at_timestamp: 1_700_000_500,
        },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);
    expect(result).not.toBeNull();
    // Was "1234567890_42" before the id-precision fix. The GraphQL /post shape
    // carries `id` WITH the `_<ownerId>` suffix while the V1 /user-feeds shape
    // carries a bare `pk` — so the same post arrived under two different
    // platformVideoIds depending on which endpoint fetched it, and the
    // `@@unique([creatorId, platformVideoId])` key could not collapse them.
    // `igMediaIdOf` now strips the suffix on BOTH paths (the feed/reels merge
    // key already did — see its comment in instagram-inspiration.ts), so one
    // post is one id. This assertion pins the suffix-free form deliberately.
    expect(result?.platformVideoId).toBe("1234567890");
    expect(result?.caption).toBe("gql caption");
    expect(result?.thumbnailUrl).toBe("https://cdn/gql.jpg");
    expect(result?.viewCount).toBe(88_888);
    expect(result?.likeCount).toBe(4_321);
    expect(result?.commentCount).toBe(567);
    expect(result?.postedAt).toEqual(new Date(1_700_000_500 * 1000));
  });

  it("logs the RapidAPI response status and top-level keys at INFO for diagnostics", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          pk: "42",
          display_url: "https://cdn/x.jpg",
          media_type: 2,
        },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    await fetchInstagramPostViaRapidApi(IG_URL);

    // At least one log call should contain status=200 + the top-level keys.
    const diagnosticLog = logSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          a.includes("RapidAPI response status=200") &&
          a.includes("topLevelKeys="),
      ),
    );
    expect(diagnosticLog).toBe(true);
    logSpy.mockRestore();
  });

  it("logs WARN with the missing-key reason when RAPIDAPI_KEY is unset", async () => {
    // No RAPIDAPI_KEY set in env.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Reset modules so the helper picks up the absent env var fresh.
    vi.resetModules();
    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result).toBeNull();
    const missingKeyLog = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) => typeof a === "string" && a.includes("RAPIDAPI_KEY not set"),
      ),
    );
    expect(missingKeyLog).toBe(true);
    expect(mockAxiosGet).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("logs WARN with `bail=no-usable-fields` when the payload is truly empty", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        body: {
          // No id, no thumb, no counts, no caption, no timestamp.
          random_field: "ignored",
        },
      },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result).toBeNull();
    const bailLog = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" && a.includes("bail=no-usable-fields"),
      ),
    );
    expect(bailLog).toBe(true);
    warnSpy.mockRestore();
  });

  it("bails when ONLY the shortcode/code echo is present (no strong id, no metadata)", async () => {
    // Defense against the API echoing back the shortcode we sent in. A
    // bare `code` / `shortcode` proves nothing — without pk/id/thumb/counts
    // we should fall back to yt-dlp instead of returning all-zeros.
    process.env.RAPIDAPI_KEY = "test-key";

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: true, body: { code: "DRfFHShEbOr" } },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result).toBeNull();
  });

  it("logs WARN with `bail=error-payload` when the API returns a structured error", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: false, error: "media not found" },
    });

    const { fetchInstagramPostViaRapidApi } = await import(
      "@/lib/scrape/instagram-inspiration"
    );
    const result = await fetchInstagramPostViaRapidApi(IG_URL);

    expect(result).toBeNull();
    // Any of the three bail tags counts — the helper has multiple
    // layers (status: false envelope check, error-envelope tag, per-
    // body error-payload guard), each catching a slightly different
    // failure mode. We accept whichever fires first so the assertion
    // is robust to future layer-ordering changes.
    const bailLog = warnSpy.mock.calls.some((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          (a.includes("bail=error-payload") ||
            a.includes("bail=error-envelope") ||
            a.includes("bail=status-false")),
      ),
    );
    expect(bailLog).toBe(true);
    warnSpy.mockRestore();
  });
});

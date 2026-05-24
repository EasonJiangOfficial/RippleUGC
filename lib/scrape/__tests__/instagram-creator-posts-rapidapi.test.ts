/**
 * Tests for `fetchInstagramCreatorPostsViaRapidApi` — the RapidAPI
 * (instagram-looter2) helper used to refresh a creator's recent
 * posts/reels.
 *
 * Migration note (May 2026)
 * ─────────────────────────
 * This used to test the `instagram-scraper-stable-api` POST
 * `/get_ig_user_posts.php` shape. Looter2 replaces it with:
 *   1. GET /id?username=<handle>          → numeric IG user_id
 *   2. GET /user-feeds?id=<userId>        → V1-shape `body.items` list
 *
 * The handle→id step is DB-cached on PublicCreator.igUserId — so a
 * "warm" creator skips step 1. These tests exercise both the cold and
 * warm paths and pin the wire-shape expected by the helper.
 *
 * Exercises:
 *   - Happy path with handle→id resolution (cold) + feed mapping.
 *   - Warm path (cached igUserId skips the /id call entirely).
 *   - Missing-RAPIDAPI_KEY fallback.
 *   - Network error propagation.
 *   - Stale-cached-id self-heal (looter2 reports "user not found" →
 *     re-resolve once + retry the same page).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Typed mocks — vi.fn<…>() lets us pass `arg: unknown` through the
// Prisma method wrappers below without TS2554 widening errors.
const mockAxiosGet = vi.fn<(...args: unknown[]) => unknown>();
const mockAxiosPost = vi.fn<(...args: unknown[]) => unknown>();

// Prisma mocks — looter2.ts:resolveInstagramUserId reads PublicCreator
// for the cache hit and writes back on miss.
const mockFindUnique = vi.fn<(arg?: unknown) => unknown>();
const mockUpdateMany = vi.fn<(arg?: unknown) => unknown>(async () => ({ count: 1 }));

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

// Inline arrow wrappers (instead of `(...args: unknown[]) =>
// mockFindUnique(...args)`) — the latter widens the call signature
// and trips `TS2556: A spread argument must either have a tuple type
// or be passed to a rest parameter` against Prisma's generated method
// types. Wrapping per-method preserves the natural inference path.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: (arg: unknown) => mockFindUnique(arg),
      updateMany: (arg: unknown) => mockUpdateMany(arg),
    },
  },
}));

beforeEach(() => {
  mockAxiosGet.mockReset();
  mockAxiosPost.mockReset();
  mockFindUnique.mockReset();
  mockUpdateMany.mockReset();
  mockUpdateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
});

async function importHelper() {
  vi.resetModules();
  return import("@/lib/scrape/instagram-inspiration");
}

// ─── Builders for looter2 wire shapes ────────────────────────────────────────

/**
 * Build a looter2 GET /id response. Numeric `id` mirrors the live API
 * (the docs return it as a number; we coerce to string in the resolver).
 */
function idResponse(userId: number | string, username = "someuser") {
  return {
    data: {
      status: true,
      body: { id: userId, username },
    },
  };
}

/**
 * Build a looter2 GET /user-feeds response. Items use IG's V1 shape —
 * pk + code + media_type + caption.text + play_count + image_versions2.
 */
function feedResponse(
  items: Array<Record<string, unknown>>,
  opts: { nextMaxId?: string | null; moreAvailable?: boolean } = {},
) {
  return {
    data: {
      status: true,
      body: {
        items,
        next_max_id: opts.nextMaxId ?? null,
        more_available: opts.moreAvailable ?? false,
      },
    },
  };
}

function videoItem(pk: string, opts: Partial<Record<string, unknown>> = {}) {
  return {
    pk,
    code: `c-${pk}`,
    media_type: 2,
    caption: { text: `caption-${pk}` },
    play_count: 1234,
    like_count: 56,
    comment_count: 7,
    taken_at: 1_700_000_000,
    image_versions2: { candidates: [{ url: `https://cdn/${pk}.jpg` }] },
    video_versions: [{ url: `https://cdn/${pk}.mp4` }],
    ...opts,
  };
}

describe("fetchInstagramCreatorPostsViaRapidApi (looter2)", () => {
  it("resolves handle → user_id (cold cache) then fetches the feed and maps items", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    // Cold cache — no row yet, so resolver hits looter2 /id.
    mockFindUnique.mockResolvedValueOnce(null);
    mockAxiosGet
      .mockResolvedValueOnce(idResponse(987654321, "someuser"))
      .mockResolvedValueOnce(feedResponse([videoItem("111"), videoItem("333", { caption: "second reel", play_count: 8, like_count: 0, comment_count: 0, taken_at: 1_700_000_100 })]));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("someuser", 50);

    expect(videos).toHaveLength(2);
    expect(videos[0]).toMatchObject({
      platformVideoId: "111",
      caption: "caption-111",
      thumbnailUrl: "https://cdn/111.jpg",
      mediaUrl: "https://cdn/111.mp4",
      postUrl: "https://www.instagram.com/reel/c-111/",
      viewCount: 1234,
      likeCount: 56,
      commentCount: 7,
    });
    expect(videos[0].postedAt.getTime()).toBe(1_700_000_000 * 1000);
    expect(videos[1].caption).toBe("second reel");

    // Verify wire shape: /id first, then /user-feeds.
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);
    const [idUrl, idCfg] = mockAxiosGet.mock.calls[0];
    expect(idUrl).toBe("https://instagram-looter2.p.rapidapi.com/id");
    expect((idCfg as { params: Record<string, unknown> }).params.username).toBe("someuser");
    expect((idCfg as { headers: Record<string, string> }).headers["x-rapidapi-host"]).toBe(
      "instagram-looter2.p.rapidapi.com",
    );
    expect((idCfg as { headers: Record<string, string> }).headers["x-rapidapi-key"]).toBe(
      "test-key",
    );

    const [feedUrl, feedCfg] = mockAxiosGet.mock.calls[1];
    expect(feedUrl).toBe("https://instagram-looter2.p.rapidapi.com/user-feeds");
    expect((feedCfg as { params: Record<string, unknown> }).params.id).toBe("987654321");
    expect((feedCfg as { params: Record<string, unknown> }).params.count).toBe(50);

    // Cache backfill should have been attempted exactly once.
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("skips the /id call entirely when PublicCreator.igUserId is cached (warm path)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    // Warm cache — resolver returns immediately, no /id network call.
    mockFindUnique.mockResolvedValueOnce({
      id: "creator-row-id",
      igUserId: "555",
    });
    mockAxiosGet.mockResolvedValueOnce(feedResponse([videoItem("a"), videoItem("b")]));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("warmuser");

    expect(videos).toHaveLength(2);
    // Exactly ONE network call — /user-feeds — confirming /id was skipped.
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(mockAxiosGet.mock.calls[0][0]).toBe(
      "https://instagram-looter2.p.rapidapi.com/user-feeds",
    );
    expect(
      (mockAxiosGet.mock.calls[0][1] as { params: Record<string, unknown> }).params.id,
    ).toBe("555");
    // No cache backfill needed on warm path.
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("throws when RAPIDAPI_KEY is not configured so the caller can fall back", async () => {
    delete process.env.RAPIDAPI_KEY;

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("anyuser"),
    ).rejects.toThrow(/RAPIDAPI_KEY/);

    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("propagates network errors from /user-feeds so the caller can retry / fall back", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockFindUnique.mockResolvedValueOnce({ id: "x", igUserId: "777" });
    mockAxiosGet.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("netfail"),
    ).rejects.toThrow(/ETIMEDOUT/);
  });

  it("returns an empty list when looter2 returns 0 items", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce({ id: "x", igUserId: "1" });
    mockAxiosGet.mockResolvedValueOnce(feedResponse([]));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("empty-user");
    expect(videos).toEqual([]);
  });

  it("skips posts with no usable platformVideoId so they don't collide on the unique constraint", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockFindUnique.mockResolvedValueOnce({ id: "x", igUserId: "1" });
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        // No pk, no id — must be filtered out.
        { code: "ZZZ", media_type: 2, caption: { text: "orphan" } },
        videoItem("999", { code: "WWW", caption: { text: "good" }, taken_at: 1_700_000_000 }),
      ]),
    );

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("u");
    expect(videos).toHaveLength(1);
    expect(videos[0].platformVideoId).toBe("999");
  });

  it("handles taken_at_timestamp (GraphQL shape) and millisecond-scale timestamps", async () => {
    process.env.RAPIDAPI_KEY = "test-key";

    mockFindUnique.mockResolvedValueOnce({ id: "x", igUserId: "1" });
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        // Seconds-scale taken_at_timestamp (GraphQL shape).
        { pk: "1", code: "S", media_type: 2, taken_at_timestamp: 1_700_000_000 },
        // Millisecond-scale (>10^12) — must not be multiplied again.
        { pk: "2", code: "M", media_type: 2, taken_at: 1_700_000_000_000 },
      ]),
    );

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("u");
    expect(videos[0].postedAt.getTime()).toBe(1_700_000_000 * 1000);
    expect(videos[1].postedAt.getTime()).toBe(1_700_000_000_000);
  });

  it("delegates to scrapeInstagramViaRapidApi (same backing endpoint)", async () => {
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValue({ id: "x", igUserId: "1" });
    mockAxiosGet.mockResolvedValue(feedResponse([]));

    const { fetchInstagramCreatorPostsViaRapidApi, scrapeInstagramViaRapidApi } =
      await importHelper();

    await fetchInstagramCreatorPostsViaRapidApi("alias-user", 25);
    await scrapeInstagramViaRapidApi("alias-user", 25);

    // 2 calls per invocation when warm path (skip /id) — total 2.
    // 4 calls when both go through cold path. Either way both helpers use
    // the same downstream /user-feeds call.
    const feedCalls = mockAxiosGet.mock.calls.filter(
      (c) => (c[0] as string).endsWith("/user-feeds"),
    );
    expect(feedCalls.length).toBe(2);
    expect(
      (feedCalls[0][1] as { params: { id: string } }).params.id,
    ).toBe((feedCalls[1][1] as { params: { id: string } }).params.id);
  });

  it("maps video_view_count as a fallback when play_count is absent", async () => {
    // Some looter2 deployments return `video_view_count` (the legacy IGTV
    // field) but not `play_count`. Regression guard for that.
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce({ id: "x", igUserId: "1" });
    mockAxiosGet.mockResolvedValueOnce(
      feedResponse([
        // play_count absent, video_view_count present.
        {
          pk: "p1",
          code: "c1",
          media_type: 2,
          taken_at: 1_700_000_000,
          video_view_count: 9999,
        },
      ]),
    );

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("u");
    expect(videos[0].viewCount).toBe(9999);
  });

  it("rejects (does NOT cache) when /id echoes a different username (handle-recycling guard)", async () => {
    // Codex P1-2 regression guard: if looter2 returns an id paired
    // with a DIFFERENT username than the handle we asked for, the
    // resolver must refuse to cache or return that id — otherwise we
    // could silently swap a creator's content under the same row.
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce(null); // cold cache
    mockAxiosGet.mockResolvedValueOnce(idResponse(99999, "different_account"));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("expected_handle"),
    ).rejects.toThrow(/username mismatch/);

    // CRITICAL: must NOT have written the wrong id to the cache.
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects non-numeric user_ids in /id response (cache-poison guard)", async () => {
    // Codex P1-1: any non-digit response (sentinel string, hash,
    // etc.) must be rejected so we never cache garbage.
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce(null);
    mockAxiosGet.mockResolvedValueOnce({
      data: { status: true, body: { id: "N/A", username: "u" } },
    });

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("u"),
    ).rejects.toThrow(/no numeric user_id/);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["0", "literal zero"],
    ["000123", "leading-zero string"],
    ["12.5", "decimal"],
    ["1e5", "scientific notation"],
    ["+12", "signed positive"],
    ["-12", "signed negative"],
    ["abc", "non-digit"],
  ])("rejects bogus user_id %j (%s) so the cache is never poisoned (Codex round-2 P2)", async (bogusId) => {
    // IG user_ids are strictly positive integers with no leading
    // zeros. Accepting any of these would let a sentinel value poison
    // the cache. (Whitespace-padded numeric strings like " 12 " ARE
    // accepted — the resolver trims first; that's intentional.)
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce(null);
    mockAxiosGet.mockResolvedValueOnce({
      data: { status: true, body: { id: bogusId, username: "u" } },
    });

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await expect(
      fetchInstagramCreatorPostsViaRapidApi("u"),
    ).rejects.toThrow(/no numeric user_id/);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("accepts mixed-case echoed username from /id (case-insensitive match)", async () => {
    // IG normalizes usernames to lower-case server-side, but provider
    // responses occasionally echo the original casing (e.g. "InstagramUser").
    // The resolver's username-match check must be case-insensitive.
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce(null);
    mockAxiosGet
      .mockResolvedValueOnce({
        data: {
          status: true,
          body: { id: 123, username: "MyHandle" }, // mixed case
        },
      })
      .mockResolvedValueOnce(feedResponse([videoItem("v1")]));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    // Caller passes lower-case (the helper lowercases internally too).
    const videos = await fetchInstagramCreatorPostsViaRapidApi("myhandle");
    expect(videos).toHaveLength(1);
    // Cache was written despite the casing difference.
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("queries Prisma with the user-supplied (original-case) handle, not lower-cased", async () => {
    // The project's other PublicCreator writers store username as
    // passed at upsert time — lib/brand-inspiration.ts and
    // lib/inspiration/popular-creators.ts both omit toLowerCase().
    // The resolver must use the SAME casing for findUnique +
    // updateMany so it doesn't silently MISS rows that were created
    // with mixed-case handles. Lower-casing here would have caused a
    // ~2x quota burn for every refresh of a mixed-case creator.
    process.env.RAPIDAPI_KEY = "test-key";
    mockFindUnique.mockResolvedValueOnce(null);
    mockAxiosGet
      .mockResolvedValueOnce(idResponse(42, "mixedcasehandle"))
      .mockResolvedValueOnce(feedResponse([videoItem("v1")]));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    await fetchInstagramCreatorPostsViaRapidApi("MixedCaseHandle");

    // findUnique was called with the ORIGINAL casing.
    expect(mockFindUnique).toHaveBeenCalledTimes(1);
    const findArg = mockFindUnique.mock.calls[0]?.[0] as
      | { where: { platform_username: { username: string } } }
      | undefined;
    expect(findArg?.where.platform_username.username).toBe("MixedCaseHandle");

    // updateMany also uses the original casing.
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    const updArg = mockUpdateMany.mock.calls[0]?.[0] as
      | { where: { username: string } }
      | undefined;
    expect(updArg?.where.username).toBe("MixedCaseHandle");
  });

  it("re-resolves the user_id once on 'user not found' (stale cache self-heal)", async () => {
    // Cached id is stale (e.g., handle was re-registered to a different IG
    // user). Looter2 reports "user not found". Resolver re-fires once and
    // the retry succeeds.
    process.env.RAPIDAPI_KEY = "test-key";

    // Warm cache returns the stale id.
    mockFindUnique
      .mockResolvedValueOnce({ id: "row", igUserId: "STALE_ID" }) // initial cache hit
      .mockResolvedValueOnce(null); // forceRefresh path bypasses cache

    mockAxiosGet
      // First /user-feeds attempt fails with "user not found".
      .mockRejectedValueOnce(
        Object.assign(new Error("user not found"), { isAxiosError: false }),
      )
      // /id re-resolution returns a fresh id — echoed username MUST
      // match the handle (the resolver now rejects mismatched usernames
      // per codex P1-2). Default fixture's "someuser" wouldn't match.
      .mockResolvedValueOnce(idResponse(11111, "recycled-handle"))
      // Retry /user-feeds succeeds.
      .mockResolvedValueOnce(feedResponse([videoItem("v1")]));

    const { fetchInstagramCreatorPostsViaRapidApi } = await importHelper();
    const videos = await fetchInstagramCreatorPostsViaRapidApi("recycled-handle");

    expect(videos).toHaveLength(1);
    // 3 GETs in total: stale feed (fail) + /id + fresh feed.
    expect(mockAxiosGet).toHaveBeenCalledTimes(3);
    // Second feed call uses the FRESH id, not the stale one.
    const feedCalls = mockAxiosGet.mock.calls.filter(
      (c) => (c[0] as string).endsWith("/user-feeds"),
    );
    expect(feedCalls.length).toBe(2);
    expect((feedCalls[1][1] as { params: { id: string } }).params.id).toBe(
      "11111",
    );
  });
});

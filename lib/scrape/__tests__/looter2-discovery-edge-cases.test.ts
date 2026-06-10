/**
 * Edge-case + adversarial tests for the Instagram Looter2 discovery helpers
 * (lib/scrape/looter2-discovery.ts) — searchUsers, searchHashtags,
 * fetchTagFeed, fetchMusicFeed.
 *
 * These helpers are "best effort": they must NEVER throw on a bad/missing key,
 * a network failure, a `status:false` payload, or a malformed body — they
 * return [] / null so the (future) discovery worker treats it as "no results"
 * rather than crashing. They also have to tolerate several wire shapes the
 * upstream RapidAPI provider returns (flat vs. nested under `data`/`body`,
 * wrapped vs. unwrapped user/hashtag objects).
 *
 * No DB and no network: axios is mocked, proxy is stubbed, RAPIDAPI_KEY is
 * controlled per-test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: { ...actual.default, get: mockAxiosGet },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/scrape/proxy", () => ({ getProxyConfig: () => ({}) }));

// The looter2 daily-budget gate (lib/scrape/looter2-budget.ts) reads today's
// spend from Redis before every request. Pin Redis to "no spend recorded" so
// these tests stay deterministic regardless of any local Redis state.
vi.mock("@/lib/redis-pubsub", () => ({
  getPublisher: () => ({
    get: async () => null,
    set: async () => "OK",
    incrby: async () => 1,
    expire: async () => 1,
  }),
}));

import {
  searchUsers,
  searchHashtags,
  fetchTagFeed,
  fetchMusicFeed,
} from "@/lib/scrape/looter2-discovery";

beforeEach(() => {
  process.env.RAPIDAPI_KEY = "test-key";
  mockAxiosGet.mockReset();
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  vi.restoreAllMocks();
});

/** Helper: make axios resolve with a `{ data }` envelope (axios response). */
const resolves = (data: unknown) => mockAxiosGet.mockResolvedValue({ data });

// ─── missing key / network / status:false ────────────────────────────────────

describe("graceful degradation (no key / network failure / status:false)", () => {
  it("searchUsers returns [] and does NOT call axios when RAPIDAPI_KEY is unset", async () => {
    delete process.env.RAPIDAPI_KEY;
    const out = await searchUsers("anything");
    expect(out).toEqual([]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("fetchMusicFeed returns null when RAPIDAPI_KEY is unset", async () => {
    delete process.env.RAPIDAPI_KEY;
    expect(await fetchMusicFeed("123")).toBeNull();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("searchUsers swallows a network rejection → []", async () => {
    mockAxiosGet.mockRejectedValue(new Error("ECONNRESET"));
    expect(await searchUsers("q")).toEqual([]);
  });

  it("fetchTagFeed swallows a network rejection → []", async () => {
    mockAxiosGet.mockRejectedValue(new Error("timeout"));
    expect(await fetchTagFeed("food")).toEqual([]);
  });

  it("fetchMusicFeed swallows a network rejection → null", async () => {
    mockAxiosGet.mockRejectedValue(new Error("down"));
    expect(await fetchMusicFeed("abc")).toBeNull();
  });

  it("treats an upstream status:false body as empty (not an error)", async () => {
    resolves({ status: false, users: [{ user: { pk: "1", username: "x" } }] });
    expect(await searchUsers("q")).toEqual([]);

    resolves({ status: false, hashtags: [{ name: "food" }] });
    expect(await searchHashtags("food")).toEqual([]);

    resolves({ status: false, data: { hashtag: {} } });
    expect(await fetchTagFeed("food")).toEqual([]);

    resolves({ status: false, foo: 1 });
    expect(await fetchMusicFeed("id")).toBeNull();
  });
});

// ─── searchUsers — wire-shape tolerance + field validation ───────────────────

describe("searchUsers — payload shapes + bad rows", () => {
  it("parses the live FLAT shape { users: [{ position, user }] }", async () => {
    resolves({
      status: true,
      users: [
        {
          position: 0,
          user: {
            pk: 12345,
            username: "alice",
            full_name: "Alice A",
            is_verified: true,
            profile_pic_url: "https://pic/a.jpg",
          },
        },
      ],
    });
    const out = await searchUsers("alice");
    expect(out).toEqual([
      {
        pk: "12345", // numeric pk coerced to string
        username: "alice",
        fullName: "Alice A",
        isVerified: true,
        profilePicUrl: "https://pic/a.jpg",
      },
    ]);
  });

  it("parses the legacy nested shape { body: { users: [...] } }", async () => {
    resolves({
      body: { users: [{ user: { pk: "9", username: "bob" } }] },
    });
    const out = await searchUsers("bob");
    expect(out).toHaveLength(1);
    expect(out[0].username).toBe("bob");
    // Missing optional fields default to null/false.
    expect(out[0].fullName).toBeNull();
    expect(out[0].isVerified).toBe(false);
    expect(out[0].profilePicUrl).toBeNull();
  });

  it("accepts an unwrapped user (fields at the entry top level, no `user` key)", async () => {
    resolves({ status: true, users: [{ pk: "7", username: "carol" }] });
    const out = await searchUsers("carol");
    expect(out).toHaveLength(1);
    expect(out[0].pk).toBe("7");
  });

  it("falls back to `id` when `pk` is absent", async () => {
    resolves({ status: true, users: [{ user: { id: 555, username: "dan" } }] });
    const out = await searchUsers("dan");
    expect(out[0].pk).toBe("555");
  });

  it("drops rows missing a pk/id OR a username, keeps the valid ones", async () => {
    resolves({
      status: true,
      users: [
        { user: { username: "no-pk" } }, // no pk/id → dropped
        { user: { pk: "1" } }, // no username → dropped
        { user: { pk: "2", username: "good" } }, // kept
        { user: null }, // null user → dropped (no throw)
        "not-an-object", // garbage entry → dropped
      ],
    });
    const out = await searchUsers("q");
    expect(out.map((u) => u.username)).toEqual(["good"]);
  });

  it("returns [] when `users` is not an array", async () => {
    resolves({ status: true, users: "oops" });
    expect(await searchUsers("q")).toEqual([]);
  });

  it("returns [] for a totally empty/undefined body", async () => {
    resolves(undefined);
    expect(await searchUsers("q")).toEqual([]);
  });
});

// ─── searchHashtags — media-count parsing + multi-shape ──────────────────────

describe("searchHashtags — media_count parsing across shapes", () => {
  it("reads media_count as a number", async () => {
    resolves({ status: true, hashtags: [{ id: "h1", name: "food", media_count: 4200 }] });
    const out = await searchHashtags("food");
    expect(out).toEqual([{ id: "h1", name: "food", mediaCount: 4200 }]);
  });

  it("parses a numeric STRING media_count, else null for non-numeric", async () => {
    resolves({
      status: true,
      hashtags: [
        { name: "a", media_count: "1000" }, // numeric string → 1000
        { name: "b", media_count: "1,000" }, // has comma → not /^\d+$/ → null
        { name: "c", media_count: "abc" }, // garbage → null
        { name: "d" }, // absent → null
      ],
    });
    const out = await searchHashtags("x");
    expect(out.find((h) => h.name === "a")?.mediaCount).toBe(1000);
    expect(out.find((h) => h.name === "b")?.mediaCount).toBeNull();
    expect(out.find((h) => h.name === "c")?.mediaCount).toBeNull();
    expect(out.find((h) => h.name === "d")?.mediaCount).toBeNull();
  });

  it("falls back to edge_hashtag_to_media_count when media_count is absent", async () => {
    resolves({
      status: true,
      hashtags: [{ name: "fit", edge_hashtag_to_media_count: 99 }],
    });
    const out = await searchHashtags("fit");
    expect(out[0].mediaCount).toBe(99);
  });

  it("supports the alt nested shape { data: { hashtags: [...] } }", async () => {
    resolves({ status: true, data: { hashtags: [{ name: "travel" }] } });
    const out = await searchHashtags("travel");
    expect(out.map((h) => h.name)).toEqual(["travel"]);
  });

  it("drops hashtags with no name and coerces a numeric id to string", async () => {
    resolves({
      status: true,
      hashtags: [
        { id: 42, name: "named" }, // numeric id → "42"
        { id: "x" }, // no name → dropped
        {}, // empty → dropped
      ],
    });
    const out = await searchHashtags("q");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: "42", name: "named" });
  });

  it("returns [] when the hashtags list is absent entirely", async () => {
    resolves({ status: true });
    expect(await searchHashtags("q")).toEqual([]);
  });
});

// ─── fetchTagFeed — dedup, view/like/comment parsing, taken_at epoch ─────────

describe("fetchTagFeed — node mapping + dedup", () => {
  const baseNode = (over: Record<string, unknown>) => ({
    node: {
      id: "ID",
      shortcode: "SC",
      is_video: true,
      ...over,
    },
  });

  it("returns [] for a blank/`#`-only hashtag without hitting the network", async () => {
    expect(await fetchTagFeed("   ")).toEqual([]);
    expect(await fetchTagFeed("#")).toEqual([]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("strips a leading '#' before querying", async () => {
    resolves({ status: true, data: { hashtag: {} } });
    await fetchTagFeed("#food");
    const params = (mockAxiosGet.mock.calls[0][1] as { params: { query: string } })
      .params;
    expect(params.query).toBe("food");
  });

  it("returns [] when the hashtag block is missing", async () => {
    resolves({ status: true, data: {} });
    expect(await fetchTagFeed("food")).toEqual([]);
  });

  it("maps a recent-media node with all metrics + caption + epoch postedAt", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [
              baseNode({
                id: "111",
                shortcode: "ABC",
                video_view_count: 5000,
                edge_liked_by: { count: 300 },
                edge_media_to_comment: { count: 12 },
                taken_at_timestamp: 1_700_000_000, // seconds → ms
                display_url: "https://disp/111.jpg",
                owner: { username: "creator1" },
                edge_media_to_caption: {
                  edges: [{ node: { text: "hello world" } }],
                },
              }),
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      platformVideoId: "111",
      shortcode: "ABC",
      isVideo: true,
      caption: "hello world",
      viewCount: 5000,
      likeCount: 300,
      commentCount: 12,
      ownerUsername: "creator1",
    });
    // taken_at_timestamp is seconds → Date(ms).
    expect(out[0].postedAt?.getTime()).toBe(1_700_000_000 * 1000);
  });

  it("treats taken_at_timestamp of 0 / negative / missing as null postedAt", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [
              baseNode({ id: "a", shortcode: "A", taken_at_timestamp: 0 }),
              baseNode({ id: "b", shortcode: "B", taken_at_timestamp: -5 }),
              baseNode({ id: "c", shortcode: "C" }), // absent
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out.every((m) => m.postedAt === null)).toBe(true);
  });

  it("clamps negative / non-finite / non-number view/like/comment counts to 0", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [
              baseNode({
                id: "x",
                shortcode: "X",
                video_view_count: -10, // negative → 0
                edge_liked_by: { count: "300" }, // string → not a number → 0
                edge_media_to_comment: { count: Number.NaN }, // NaN → 0
              }),
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out[0]).toMatchObject({ viewCount: 0, likeCount: 0, commentCount: 0 });
  });

  it("falls back to edge_media_preview_like.count when edge_liked_by is absent", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [
              baseNode({
                id: "x",
                shortcode: "X",
                edge_media_preview_like: { count: 77 },
              }),
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out[0].likeCount).toBe(77);
  });

  it("prefers thumbnail_src over display_url, else falls back to display_url", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [
              baseNode({
                id: "1",
                shortcode: "S1",
                thumbnail_src: "https://thumb.jpg",
                display_url: "https://disp.jpg",
              }),
              baseNode({
                id: "2",
                shortcode: "S2",
                display_url: "https://only-disp.jpg",
              }),
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out.find((m) => m.shortcode === "S1")?.thumbnailUrl).toBe(
      "https://thumb.jpg",
    );
    expect(out.find((m) => m.shortcode === "S2")?.thumbnailUrl).toBe(
      "https://only-disp.jpg",
    );
  });

  it("drops nodes missing an id or a shortcode", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [
              { node: { shortcode: "noid" } }, // no id
              { node: { id: "x" } }, // no shortcode
              { node: null }, // null node
              {}, // no node
              baseNode({ id: "good", shortcode: "GOOD" }),
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out.map((m) => m.shortcode)).toEqual(["GOOD"]);
  });

  it("dedupes by shortcode across top-posts + recent (top wins, appears once)", async () => {
    resolves({
      status: true,
      data: {
        hashtag: {
          edge_hashtag_to_top_posts: {
            edges: [
              baseNode({ id: "top1", shortcode: "DUP", video_view_count: 999 }),
              baseNode({ id: "top2", shortcode: "TOPONLY" }),
            ],
          },
          edge_hashtag_to_media: {
            edges: [
              baseNode({ id: "rec1", shortcode: "DUP", video_view_count: 1 }),
              baseNode({ id: "rec2", shortcode: "RECONLY" }),
            ],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    // DUP appears once; the merge iterates [...top, ...recent] so the TOP copy
    // (the higher-traction one, id=top1) is the one retained.
    const dup = out.filter((m) => m.shortcode === "DUP");
    expect(dup).toHaveLength(1);
    expect(dup[0].platformVideoId).toBe("top1");
    expect(dup[0].viewCount).toBe(999);
    // All four distinct shortcodes are present, no dup.
    expect(new Set(out.map((m) => m.shortcode))).toEqual(
      new Set(["DUP", "TOPONLY", "RECONLY"]),
    );
    expect(out).toHaveLength(3);
  });

  it("supports the legacy { body: { hashtag } } wrapper", async () => {
    resolves({
      body: {
        hashtag: {
          edge_hashtag_to_media: {
            edges: [baseNode({ id: "z", shortcode: "Z" })],
          },
        },
      },
    });
    const out = await fetchTagFeed("food");
    expect(out.map((m) => m.shortcode)).toEqual(["Z"]);
  });

  it("returns [] when an edges container is not an array", async () => {
    resolves({
      status: true,
      data: { hashtag: { edge_hashtag_to_media: { edges: "nope" } } },
    });
    expect(await fetchTagFeed("food")).toEqual([]);
  });
});

// ─── fetchMusicFeed — passthrough ─────────────────────────────────────────────

describe("fetchMusicFeed — raw passthrough", () => {
  it("returns the raw payload as-is on success", async () => {
    const payload = { status: true, items: [{ id: "m1" }], attempts: 2 };
    resolves(payload);
    const out = await fetchMusicFeed("track-1");
    expect(out).toEqual(payload);
  });

  it("returns null for a blank id without hitting the network", async () => {
    expect(await fetchMusicFeed("   ")).toBeNull();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("trims the id before sending it as the `id` param", async () => {
    resolves({ status: true, attempts: 1 });
    await fetchMusicFeed("  abc123  ");
    const params = (mockAxiosGet.mock.calls[0][1] as { params: { id: string } })
      .params;
    expect(params.id).toBe("abc123");
  });
});

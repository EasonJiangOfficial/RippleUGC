/**
 * OUTSTAND provider — unit tests over a mocked HTTP layer.
 *
 * The REAL-API evidence (live key, api.outstand.so, 2026-08-19) is recorded in
 * the header block of lib/providers/outstand.ts and is deliberately NOT
 * re-asserted here: these tests pin OUR behaviour, the header pins THEIRS.
 *
 * Coverage: platform mapping, the >30-day schedule case, partial per-account
 * failure, a 401 from Outstand, an already-public media url, and syncPosts
 * reading statuses back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();
const mockAxiosDelete = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();
const mockAppendViewSnapshot = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
      get: (...args: unknown[]) => mockAxiosGet(...args),
      delete: (...args: unknown[]) => mockAxiosDelete(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/analytics/view-snapshots", () => ({
  appendViewSnapshot: (...args: unknown[]) => mockAppendViewSnapshot(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      updateMany: (...args: unknown[]) => mockPlatformPostUpdateMany(...args),
    },
    connectedAccount: { findUnique: async () => ({ campaign: null }) },
  },
}));

import {
  outstandProvider,
  syncOutstandPosts,
  REFRESH_WINDOW_DAYS,
  outstandNetwork,
  filenameFromUrl,
  buildCreatePostBody,
  selectAccountResult,
  readPublishStatus,
  outstandErrorMessage,
  unwrapPost,
  unwrapPostList,
  MAX_SCHEDULE_DAYS,
  publishOutstandPost,
  getOutstandPostAnalytics,
  mapOutstandAnalytics,
  MAX_ANALYTICS_CALLS_PER_SYNC,
} from "../outstand";
import { resolveNonAdminProvider, getProvider } from "../registry";
import { isProviderName } from "../types";

const ORIGINAL_ENV = process.env;

function makeAccount(over: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "ca_1",
    userId: "u_1",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig_1",
    username: "rippletest",
    provider: "OUTSTAND",
    providerAccountId: "sa_outstand_1",
    ...over,
  } as unknown as ConnectedAccount;
}

/** An axios-shaped error, so isAxiosError() and the error flattener both fire. */
function axiosErr(status: number, data: unknown) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data, headers: {} },
    config: {},
    toJSON: () => ({}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env = {
    ...ORIGINAL_ENV,
    OUTSTAND_API_KEY: "test-key",
    OUTSTAND_API_BASE: "https://api.outstand.so/v1",
  };
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
  vi.useRealTimers();
});

// ─── Platform mapping ────────────────────────────────────────────────────────

describe("platform mapping", () => {
  it("maps every Ripple platform to Outstand's network slug", () => {
    expect(outstandNetwork("INSTAGRAM")).toBe("instagram");
    expect(outstandNetwork("TIKTOK")).toBe("tiktok");
    expect(outstandNetwork("YOUTUBE")).toBe("youtube");
    expect(outstandNetwork("FACEBOOK")).toBe("facebook");
  });

  it("throws on an unsupported platform rather than guessing", () => {
    expect(() =>
      outstandNetwork("SNAPCHAT" as unknown as Parameters<typeof outstandNetwork>[0]),
    ).toThrow(/does not support platform/);
  });

  it("supportsPlatform covers the four networks we publish to", () => {
    for (const p of ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const) {
      expect(outstandProvider.supportsPlatform(p)).toBe(true);
    }
  });

  it("is registered and reachable through the registry without deleting PFM", async () => {
    expect(isProviderName("OUTSTAND")).toBe(true);
    expect(isProviderName("POST_FOR_ME")).toBe(true);
    expect(isProviderName("NOT_A_PROVIDER")).toBe(false);

    process.env.NON_ADMIN_PROVIDER = "OUTSTAND";
    expect(resolveNonAdminProvider()).toBe("OUTSTAND");
    delete process.env.NON_ADMIN_PROVIDER;
    // The default is unchanged — this is a swap we can flip, not a deletion.
    expect(resolveNonAdminProvider()).toBe("POST_FOR_ME");

    expect((await getProvider("OUTSTAND")).name).toBe("OUTSTAND");
    expect((await getProvider("POST_FOR_ME")).name).toBe("POST_FOR_ME");
  });
});

// ─── Media: an already-public URL is passed straight through ─────────────────

describe("media url", () => {
  it("passes Ripple's own CDN url through and never uses the upload handshake", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        success: true,
        post: {
          id: "post_1",
          socialAccounts: [
            {
              id: "sa_outstand_1",
              network: "instagram",
              status: "published",
              platformPostId: "ig_media_1",
            },
          ],
        },
      },
    });

    const result = await publishOutstandPost(makeAccount(), {
      videoUrl: "https://media.rippleugc.com/videos/abc123.mp4",
      caption: "hello",
    });

    expect(result).toEqual({
      platformPostId: "ig_media_1",
      providerPostId: "post_1",
    });
    // Exactly ONE POST — no /media/upload, no /media/{id}/confirm.
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [url, body] = mockAxiosPost.mock.calls[0];
    expect(url).toBe("https://api.outstand.so/v1/posts");
    expect(body.containers[0].media[0].url).toBe(
      "https://media.rippleugc.com/videos/abc123.mp4",
    );
    // filename is REQUIRED by the live schema — derived from the url.
    expect(body.containers[0].media[0].filename).toBe("abc123.mp4");
    expect(body.accounts).toEqual(["sa_outstand_1"]);
    // Publish-now: Ripple's own scheduler already waited.
    expect(body.scheduledAt).toBeUndefined();
  });

  it("derives a usable filename from awkward urls", () => {
    expect(filenameFromUrl("https://media.rippleugc.com/a/b/clip.mov")).toBe("clip.mov");
    expect(filenameFromUrl("https://media.rippleugc.com/a/clip.mp4?sig=xyz")).toBe("clip.mp4");
    expect(filenameFromUrl("https://media.rippleugc.com/")).toBe("video.mp4");
    expect(filenameFromUrl("not a url at all")).toBe("not a url at all");
  });
});

// ─── The >30-day case ────────────────────────────────────────────────────────

describe("schedule window", () => {
  const base = {
    accounts: ["sa_1"],
    caption: "c",
    videoUrl: "https://media.rippleugc.com/v.mp4",
  };
  const NOW = Date.parse("2026-08-19T00:00:00Z");

  it("accepts a schedule inside the 30-day window", () => {
    const body = buildCreatePostBody({
      ...base,
      scheduledAt: new Date(NOW + 29 * 864e5),
      now: () => NOW,
    });
    expect(body.scheduledAt).toBe(new Date(NOW + 29 * 864e5).toISOString());
  });

  it("accepts exactly 30 days out (the boundary is inclusive)", () => {
    expect(() =>
      buildCreatePostBody({
        ...base,
        scheduledAt: new Date(NOW + MAX_SCHEDULE_DAYS * 864e5),
        now: () => NOW,
      }),
    ).not.toThrow();
  });

  it("REFUSES a schedule beyond 30 days instead of silently truncating it", () => {
    expect(() =>
      buildCreatePostBody({
        ...base,
        scheduledAt: new Date(NOW + 90 * 864e5),
        now: () => NOW,
      }),
    ).toThrow(/at most 30 days out/);
  });

  it("publish() never delegates scheduling, so a far-future post cannot hit the cap", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { post: { id: "p", socialAccounts: [{ id: "sa_outstand_1", status: "published", platformPostId: "x" }] } },
    });
    await publishOutstandPost(makeAccount(), {
      videoUrl: "https://media.rippleugc.com/v.mp4",
      caption: "c",
    });
    expect(mockAxiosPost.mock.calls[0][1]).not.toHaveProperty("scheduledAt");
  });

  it("refuses a post with no accounts", () => {
    expect(() => buildCreatePostBody({ ...base, accounts: [] })).toThrow(
      /at least one account/,
    );
  });
});

// ─── Partial per-account failure ─────────────────────────────────────────────

describe("partial per-account failure", () => {
  const post = {
    id: "post_multi",
    socialAccounts: [
      { id: "sa_ok", network: "tiktok", username: "ok", status: "published", platformPostId: "tt_1" },
      { id: "sa_bad", network: "instagram", username: "bad", status: "failed", error: "Media rejected by Instagram" },
      { id: "sa_wait", network: "youtube", username: "wait", status: "pending" },
    ],
  };

  it("reduces a fanned-out post to THIS account's row only", () => {
    expect(selectAccountResult(post, { providerAccountId: "sa_ok" })?.platformPostId).toBe("tt_1");
    expect(selectAccountResult(post, { providerAccountId: "sa_bad" })?.error).toBe(
      "Media rejected by Instagram",
    );
  });

  it("maps each account's status onto that target independently", () => {
    expect(readPublishStatus(post, { providerAccountId: "sa_ok" })).toEqual({
      status: "published",
      platformPostId: "tt_1",
    });
    expect(readPublishStatus(post, { providerAccountId: "sa_bad" })).toEqual({
      status: "failed",
      error: "Media rejected by Instagram",
    });
    expect(readPublishStatus(post, { providerAccountId: "sa_wait" })).toEqual({
      status: "pending",
    });
  });

  it("one account failing never leaks onto a sibling account's outcome", () => {
    // The failed IG row must not turn the TikTok row's result into a failure.
    expect(readPublishStatus(post, { providerAccountId: "sa_ok" }).status).toBe("published");
  });

  it("falls back to username, then to the lone row, when no account id is returned", () => {
    const noIds = {
      id: "p",
      socialAccounts: [
        { network: "instagram", username: "RippleTest", status: "published", platformPostId: "ig_9" },
        { network: "tiktok", username: "other", status: "failed", error: "nope" },
      ],
    };
    expect(selectAccountResult(noIds, { providerAccountId: "sa_x", username: "rippletest" })?.platformPostId).toBe("ig_9");
    const single = { id: "p", socialAccounts: [{ status: "published", platformPostId: "solo" }] };
    expect(selectAccountResult(single, { providerAccountId: "sa_x" })?.platformPostId).toBe("solo");
    // Ambiguous: several rows, none matchable → pending, never a wrong guess.
    expect(selectAccountResult(noIds, { providerAccountId: "sa_x", username: "nobody" })).toBeNull();
  });

  it("never claims a lone row that names a DIFFERENT account", () => {
    const other = {
      id: "p",
      socialAccounts: [
        { id: "sa_someone_else", status: "published", platformPostId: "ig_999" },
      ],
    };
    expect(selectAccountResult(other, { providerAccountId: "sa_outstand_1" })).toBeNull();
    const otherName = {
      id: "p",
      socialAccounts: [{ username: "someoneelse", status: "published", platformPostId: "ig_999" }],
    };
    expect(
      selectAccountResult(otherName, { providerAccountId: "sa_x", username: "rippletest" }),
    ).toBeNull();
  });

  it("publish() throws with the provider's own reason when our account failed", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        post: {
          id: "post_1",
          socialAccounts: [
            { id: "sa_outstand_1", status: "failed", error: "Caption too long" },
          ],
        },
      },
    });
    await expect(
      publishOutstandPost(makeAccount(), {
        videoUrl: "https://media.rippleugc.com/v.mp4",
        caption: "c",
      }),
    ).rejects.toThrow(/OUTSTAND publish failed: Caption too long/);
  });

  it("treats a deleted (cancelled) row as a failure, not as still pending", () => {
    expect(
      readPublishStatus(
        { id: "p", socialAccounts: [{ id: "sa_1", status: "deleted" }] },
        { providerAccountId: "sa_1" },
      ).status,
    ).toBe("failed");
  });
});

// ─── 401 from Outstand ───────────────────────────────────────────────────────

describe("401 handling", () => {
  it("surfaces Outstand's auth-error envelope (which has no `success` key)", async () => {
    mockAxiosPost.mockRejectedValue(
      axiosErr(401, { error: "Invalid API key", details: "Invalid API key." }),
    );
    await expect(
      publishOutstandPost(makeAccount(), {
        videoUrl: "https://media.rippleugc.com/v.mp4",
        caption: "c",
      }),
    ).rejects.toThrow(/OUTSTAND create post 401: Invalid API key \(Invalid API key\.\)/);
  });

  it("does NOT retry a 401 — only a 429 retries the non-idempotent create", async () => {
    mockAxiosPost.mockRejectedValue(axiosErr(401, { error: "Invalid API key" }));
    await expect(
      publishOutstandPost(makeAccount(), {
        videoUrl: "https://media.rippleugc.com/v.mp4",
        caption: "c",
      }),
    ).rejects.toThrow(/401/);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("throws a clear error when the API key is missing entirely", async () => {
    delete process.env.OUTSTAND_API_KEY;
    await expect(
      publishOutstandPost(makeAccount(), {
        videoUrl: "https://media.rippleugc.com/v.mp4",
        caption: "c",
      }),
    ).rejects.toThrow(/OUTSTAND_API_KEY is missing/);
  });

  it("flattens all three observed error envelopes", () => {
    expect(outstandErrorMessage({ success: false, error: "No social accounts found" })).toBe(
      "No social accounts found",
    );
    expect(outstandErrorMessage({ error: "Invalid API key", details: "Invalid API key." })).toBe(
      "Invalid API key (Invalid API key.)",
    );
    expect(
      outstandErrorMessage({
        success: false,
        error: [
          { code: "invalid_type", path: ["containers", 0, "media", 0, "filename"], message: "Required" },
          { code: "too_small", path: ["accounts"], message: "At least one account is required." },
        ],
      }),
    ).toBe(
      "containers.0.media.0.filename: Required; accounts: At least one account is required.",
    );
  });
});

// ─── Envelope tolerance ──────────────────────────────────────────────────────

describe("response envelopes", () => {
  it("unwraps a post from `post`, `data`, or the bare body", () => {
    expect(unwrapPost({ post: { id: "a" } })?.id).toBe("a");
    expect(unwrapPost({ success: true, data: { id: "b" } })?.id).toBe("b");
    expect(unwrapPost({ id: "c" })?.id).toBe("c");
    expect(unwrapPost({ success: true })).toBeNull();
  });

  it("unwraps a LIST from `posts` or `data` (the live API returns both)", () => {
    expect(unwrapPostList({ success: true, posts: [{ id: "a" }], data: [{ id: "a" }] })).toHaveLength(1);
    expect(unwrapPostList({ success: true, data: [{ id: "a" }, { id: "b" }] })).toHaveLength(2);
    expect(unwrapPostList({ success: true, posts: [], data: [] })).toEqual([]);
  });

  it("fails loudly when the create response carries no post id", async () => {
    mockAxiosPost.mockResolvedValue({ data: { success: true } });
    await expect(
      publishOutstandPost(makeAccount(), {
        videoUrl: "https://media.rippleugc.com/v.mp4",
        caption: "c",
      }),
    ).rejects.toThrow(/returned no post id/);
  });
});

// ─── syncPosts ───────────────────────────────────────────────────────────────

describe("syncPosts", () => {
  it("reads statuses back and upserts only the PUBLISHED posts", async () => {
    mockAxiosGet.mockResolvedValue({
      data: {
        success: true,
        posts: [
          {
            id: "post_a",
            content: "first caption",
            socialAccounts: [
              {
                id: "sa_outstand_1",
                network: "instagram",
                status: "published",
                platformPostId: "ig_100",
                publishedAt: "2026-08-01T10:00:00Z",
              },
            ],
          },
          {
            id: "post_b",
            content: "still waiting",
            socialAccounts: [{ id: "sa_outstand_1", status: "pending" }],
          },
          {
            id: "post_c",
            content: "rejected",
            socialAccounts: [{ id: "sa_outstand_1", status: "failed", error: "nope" }],
          },
          {
            id: "post_d",
            content: "someone else's account",
            socialAccounts: [
              { id: "sa_other", status: "published", platformPostId: "ig_999" },
            ],
          },
        ],
        pagination: { limit: 100, offset: 0, total: 4, count: 4 },
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp_1" });

    const result = await syncOutstandPosts(makeAccount(), { recentDays: null });

    expect(result).toEqual({ synced: 1, errors: 0 });
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
    const arg = mockPlatformPostUpsert.mock.calls[0][0];
    expect(arg.where.connectedAccountId_platformPostId).toEqual({
      connectedAccountId: "ca_1",
      platformPostId: "ig_100",
    });
    expect(arg.create.caption).toBe("first caption");
    expect(arg.create.mediaType).toBe("REEL");
    expect(arg.create.postedAt).toEqual(new Date("2026-08-01T10:00:00Z"));
    // The identity upsert never carries metric columns — those go through the
    // guarded updateMany — so it can never claim a fresh view sync nor write a
    // zero over a count another ingest path produced.
    expect(arg.create.viewsSyncedAt).toBeUndefined();
    expect(arg.update).not.toHaveProperty("viewCount");
    expect(arg.update).not.toHaveProperty("viewsSyncedAt");
    // Paged read is scoped to this account and inside the verified 1..100 limit.
    expect(mockAxiosGet.mock.calls[0][1].params).toMatchObject({
      social_account_id: "sa_outstand_1",
      limit: 100,
      offset: 0,
    });
  });

  it("uses VIDEO mediaType for TikTok and YouTube", async () => {
    mockAxiosGet.mockResolvedValue({
      data: {
        posts: [
          {
            id: "p",
            content: "c",
            socialAccounts: [
              { id: "sa_outstand_1", status: "published", platformPostId: "tt_1" },
            ],
          },
        ],
      },
    });
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp" });
    await syncOutstandPosts(makeAccount({ platform: "TIKTOK" }), { recentDays: null });
    expect(mockPlatformPostUpsert.mock.calls[0][0].create.mediaType).toBe("VIDEO");
  });

  it("skips an account with no providerAccountId instead of throwing", async () => {
    const r = await syncOutstandPosts(makeAccount({ providerAccountId: null }), { recentDays: null });
    expect(r).toEqual({ synced: 0, errors: 0 });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("reports an error count rather than throwing when the list call 401s", async () => {
    mockAxiosGet.mockRejectedValue(axiosErr(401, { error: "Invalid API key" }));
    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });
    expect(r).toEqual({ synced: 0, errors: 1 });
    expect(mockPlatformPostUpsert).not.toHaveBeenCalled();
  });

  it("counts a per-row DB failure as an error and keeps going", async () => {
    mockAxiosGet.mockResolvedValue({
      data: {
        posts: [
          { id: "p1", content: "a", socialAccounts: [{ id: "sa_outstand_1", status: "published", platformPostId: "x1" }] },
          { id: "p2", content: "b", socialAccounts: [{ id: "sa_outstand_1", status: "published", platformPostId: "x2" }] },
        ],
      },
    });
    mockPlatformPostUpsert
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce({ id: "pp" });
    expect(await syncOutstandPosts(makeAccount(), { recentDays: null })).toEqual({ synced: 1, errors: 1 });
  });
});

// ─── Auth redirect is another lane's ─────────────────────────────────────────

describe("buildAuthRedirectUrl", () => {
  it("names the gap instead of returning a plausible wrong url", async () => {
    await expect(
      outstandProvider.buildAuthRedirectUrl({
        userId: "u",
        platform: "INSTAGRAM",
        returnUrl: "/accounts",
      }),
    ).rejects.toThrow(/not implemented in the provider module/);
  });
});

// ─── Per-post analytics ──────────────────────────────────────────────────────
//
// THE PROPERTY UNDER TEST, and the only one that really matters: a metric
// column is written ONLY when Outstand actually returned a usable positive
// number for it. PlatformPost.viewCount is `Int @default(0)` with no null
// state and lib/campaign-earnings.ts sums it, so a fabricated 0 silently
// prices a view-paid creator's video at $0. A stale real number is
// recoverable; a fabricated zero is not.
//
// ⚠ The live 200 body is UNOBSERVED (zero posts exist for this org), so the
// payloads below are modelled on the ONE Outstand metrics response we did
// observe — GET /social-accounts/{id}/metrics, which nests the counters under
// `data.engagement` as { views, likes, comments, shares, saves, reach, ... }.
// Both that nested shape and a flat one are exercised.

describe("mapOutstandAnalytics", () => {
  it("reads the nested data.engagement shape the live account route uses", () => {
    expect(
      mapOutstandAnalytics({
        success: true,
        data: {
          engagement: { views: 331965, likes: 12170, comments: 541, shares: 15109 },
        },
      }),
    ).toEqual({
      candidateIds: [],
      viewCount: 331965,
      likeCount: 12170,
      commentCount: 541,
      shareCount: 15109,
    });
  });

  it("reads a flat shape too", () => {
    const m = mapOutstandAnalytics({ views: 10, likes: 2, comments: 1, shares: 3 });
    expect(m.viewCount).toBe(10);
    expect(m.shareCount).toBe(3);
  });

  it("maps viewCount from `views`, NOT from reach or impressions", () => {
    // On the live account `views` (331965) and `reach` (206148) are distinct
    // fields. Our writers store PLAYS semantics (IG Graph `views`, TikTok
    // `playCount`), so `reach`/`impressions` must never stand in for views —
    // they would redefine what 263 view-priced campaigns pay per view.
    const m = mapOutstandAnalytics({
      data: { engagement: { views: 100, reach: 80, impressions: 500, plays: 999 } },
    });
    expect(m.viewCount).toBe(100);
  });

  it("leaves viewCount UNKNOWN when only reach/impressions are present", () => {
    const m = mapOutstandAnalytics({ data: { engagement: { reach: 80, impressions: 500 } } });
    expect(m.viewCount).toBeUndefined();
  });

  it("treats null, NaN, negative and non-numeric readings as unknown", () => {
    const m = mapOutstandAnalytics({
      data: { engagement: { views: null, likes: NaN, comments: -5, shares: "12" } },
    });
    expect(m.viewCount).toBeUndefined();
    expect(m.likeCount).toBeUndefined();
    expect(m.commentCount).toBeUndefined();
    expect(m.shareCount).toBeUndefined();
  });

  it("refuses the whole payload when it carries a metrics_error", () => {
    expect(
      mapOutstandAnalytics({
        data: { metrics_error: "METRICS_UNAVAILABLE", engagement: { views: 0, likes: 0 } },
      }),
    ).toEqual({ candidateIds: [] });
  });

  it("refuses an error envelope", () => {
    expect(
      mapOutstandAnalytics({ success: false, error: "Post not found" }),
    ).toEqual({ candidateIds: [] });
  });

  it("keeps a partial payload partial", () => {
    const m = mapOutstandAnalytics({ data: { engagement: { views: 500 } } });
    expect(m.viewCount).toBe(500);
    expect(m.likeCount).toBeUndefined();
    expect(m.commentCount).toBeUndefined();
  });
});

describe("getOutstandPostAnalytics", () => {
  it("calls /posts/{id}/analytics on the /v1 base without double-appending v1", async () => {
    mockAxiosGet.mockResolvedValue({ data: { success: true, data: { views: 5 } } });
    await getOutstandPostAnalytics("post_a");
    expect(mockAxiosGet.mock.calls[0][0]).toBe(
      "https://api.outstand.so/v1/posts/post_a/analytics",
    );
    expect(mockAxiosGet.mock.calls[0][0]).not.toContain("/v1/v1/");
  });

  it("returns null on the live 404 'Post not found' rather than throwing", async () => {
    // Verified live 2026-08-19: a well-formed unknown id answers 404 JSON
    // {"success":false,"error":"Post not found"}.
    mockAxiosGet.mockRejectedValue(
      axiosErr(404, { success: false, error: "Post not found" }),
    );
    expect(await getOutstandPostAnalytics("aaaaa")).toBeNull();
  });

  it("throws on a 500 so the caller can treat it as transient, not as 'no data'", async () => {
    mockAxiosGet.mockRejectedValue(
      axiosErr(500, { success: false, error: "Internal server error" }),
    );
    await expect(getOutstandPostAnalytics("fake123")).rejects.toThrow(/500/);
  });
});

describe("syncPosts — metric writes", () => {
  /** Route GETs: the post list, then per-post analytics. */
  function mockFeed(posts: unknown[], analyticsByPostId: Record<string, unknown>) {
    mockAxiosGet.mockImplementation(
      async (url: string, cfg?: { params?: { limit?: number; offset?: number } }) => {
        const m = /\/posts\/([^/]+)\/analytics$/.exec(url);
        if (m) {
          const entry = analyticsByPostId[m[1]];
          if (entry instanceof Error) throw entry;
          return { data: entry };
        }
        // Honour limit/offset so the paged walker terminates like the real API.
        const limit = cfg?.params?.limit ?? 100;
        const offset = cfg?.params?.offset ?? 0;
        const page = posts.slice(offset, offset + limit);
        return {
          data: { success: true, posts: page, pagination: { total: posts.length } },
        };
      },
    );
  }

  /** Distinct post ids the analytics route was asked about (pfmRequest retries). */
  function analyticsPostIds(): string[] {
    const ids = new Set<string>();
    for (const c of mockAxiosGet.mock.calls) {
      const m = /\/posts\/([^/]+)\/analytics$/.exec(String(c[0]));
      if (m) ids.add(m[1]);
    }
    return [...ids];
  }
  const publishedPost = (id: string, platformPostId: string) => ({
    id,
    content: `caption ${id}`,
    socialAccounts: [
      {
        id: "sa_outstand_1",
        status: "published",
        platformPostId,
        publishedAt: "2026-08-01T10:00:00Z",
      },
    ],
  });

  beforeEach(() => {
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp_1" });
    mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("writes real counts through the guarded updateMany", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { views: 4200, likes: 310, comments: 12 } } } },
    );

    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });

    expect(r).toEqual({ synced: 1, errors: 0 });
    expect(mockPlatformPostUpdateMany).toHaveBeenCalledTimes(1);
    const call = mockPlatformPostUpdateMany.mock.calls[0][0];
    expect(call.data).toMatchObject({ viewCount: 4200, likeCount: 310, commentCount: 12 });
    expect(call.data.viewsSyncedAt).toBeInstanceOf(Date);
    // The pay-relevant guards are re-asserted at WRITE time, so a concurrent
    // freeze / earnings-exclude / mark-irrelevant wins the race.
    expect(call.where).toEqual({
      id: "pp_1",
      viewsFrozen: false,
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
    });
    expect(mockAppendViewSnapshot).toHaveBeenCalledWith("pp_1", {
      views: 4200,
      likes: 310,
      comments: 12,
    });
  });

  it("a NULL metric writes nothing at all", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { views: null, likes: null, comments: null } } } },
    );
    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });
    expect(r).toEqual({ synced: 1, errors: 0 });
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
    expect(mockAppendViewSnapshot).not.toHaveBeenCalled();
  });

  it("a metrics_error writes nothing, even when numbers sit beside it", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      {
        post_a: {
          success: true,
          data: { metrics_error: "METRICS_UNAVAILABLE", engagement: { views: 0, likes: 0, comments: 0 } },
        },
      },
    );
    await syncOutstandPosts(makeAccount(), { recentDays: null });
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
  });

  it("a ZERO from the API never reaches a metric column", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { views: 0, likes: 0, comments: 0, shares: 0 } } } },
    );
    await syncOutstandPosts(makeAccount(), { recentDays: null });
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
    // And the identity upsert must not smuggle one in either.
    const created = mockPlatformPostUpsert.mock.calls[0][0].create;
    expect(created).not.toHaveProperty("viewCount");
    expect(created).not.toHaveProperty("viewsSyncedAt");
  });

  it("a PARTIAL response writes only the fields that really arrived", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { views: 900, likes: 0, comments: null } } } },
    );
    await syncOutstandPosts(makeAccount(), { recentDays: null });
    const data = mockPlatformPostUpdateMany.mock.calls[0][0].data;
    expect(data.viewCount).toBe(900);
    expect(data).not.toHaveProperty("likeCount");
    expect(data).not.toHaveProperty("commentCount");
    expect(data).not.toHaveProperty("shareCount");
  });

  it("does not stamp viewsSyncedAt when only likes arrived", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { likes: 7 } } } },
    );
    await syncOutstandPosts(makeAccount(), { recentDays: null });
    const data = mockPlatformPostUpdateMany.mock.calls[0][0].data;
    expect(data.likeCount).toBe(7);
    expect(data).not.toHaveProperty("viewsSyncedAt");
    expect(mockAppendViewSnapshot).not.toHaveBeenCalled();
  });

  it("a 404 'Post not found' leaves stored metrics alone and still syncs the row", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: axiosErr(404, { success: false, error: "Post not found" }) },
    );
    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });
    expect(r).toEqual({ synced: 1, errors: 0 });
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
  });

  it("a 500 does NOT mass-fail the run — every row still syncs, no metric is written", async () => {
    const posts = Array.from({ length: 12 }, (_, i) => publishedPost(`post_${i}`, `ig_${i}`));
    const analytics: Record<string, unknown> = {};
    for (const p of posts) {
      analytics[p.id] = axiosErr(500, { success: false, error: "Internal server error" });
    }
    mockFeed(posts, analytics);

    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });

    // Every row settled; a provider outage is not a sync failure.
    expect(r).toEqual({ synced: 12, errors: 0 });
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(12);
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalled();
    // Outage breaker: after 5 consecutive thrown reads we stop asking about the
    // remaining posts instead of hammering a sick API for all 12. (Counted as
    // DISTINCT post ids — pfmRequest retries each read internally.)
    expect(analyticsPostIds().length).toBe(5);
  });

  it("bounds the analytics fan-out and logs what it skipped", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const n = MAX_ANALYTICS_CALLS_PER_SYNC + 3;
    const posts = Array.from({ length: n }, (_, i) => ({
      ...publishedPost(`post_${i}`, `ig_${i}`),
      socialAccounts: [
        {
          id: "sa_outstand_1",
          status: "published",
          platformPostId: `ig_${i}`,
          // Ascending time, so post_0 is the OLDEST and must be the one dropped.
          publishedAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString(),
        },
      ],
    }));
    mockFeed(posts, {});

    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });

    // Every post still syncs; only the analytics calls are capped.
    expect(r.synced).toBe(n);
    const asked = analyticsPostIds();
    expect(asked.length).toBe(MAX_ANALYTICS_CALLS_PER_SYNC);
    // Newest first: the newest post got a call, the oldest did not.
    expect(asked).toContain(`post_${n - 1}`);
    expect(asked).not.toContain("post_0");
    expect(log.mock.calls.flat().join(" ")).toMatch(/analytics capped at/);
    log.mockRestore();
  });

  it("skips the metric write entirely when a row is frozen or excluded (count 0)", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { views: 4200 } } } },
    );
    mockPlatformPostUpdateMany.mockResolvedValue({ count: 0 });
    await syncOutstandPosts(makeAccount(), { recentDays: null });
    // The guarded WHERE matched nothing, so no view-history heartbeat either.
    expect(mockAppendViewSnapshot).not.toHaveBeenCalled();
  });

  it("seeds milestoneEmailedViews at the tier the post is already at", async () => {
    mockFeed(
      [publishedPost("post_a", "ig_100")],
      { post_a: { success: true, data: { engagement: { views: 250_000 } } } },
    );
    await syncOutstandPosts(makeAccount(), { recentDays: null });
    const created = mockPlatformPostUpsert.mock.calls[0][0].create;
    expect(created.milestoneEmailedViews).toBeGreaterThan(0);
  });
});

// ─── The 14-day refresh bound ────────────────────────────────────────────────

/**
 * Owner, 2026-08-20: connect imports "all posts ever", and "for refreshing
 * views and stuff it would just do in the last 14 days".
 *
 * The rule that makes this safe: the bound decides what is RE-FETCHED, never
 * what exists. `syncPosts` only ever upserts and nothing reconciles by absence,
 * so an older post keeps its row and its last real view count — which matters
 * because 263 live campaigns price on views and `PlatformPost.viewCount` is
 * `Int @default(0)` with no null state.
 */
describe("syncPosts — the 14-day refresh window", () => {
  const NOW = new Date("2026-08-20T12:00:00.000Z");

  /** One recent post and one three months old, both published. */
  function twoPostFeed() {
    return {
      data: {
        success: true,
        posts: [
          {
            id: "post_recent",
            content: "still moving",
            socialAccounts: [
              {
                id: "sa_outstand_1",
                network: "instagram",
                status: "published",
                platformPostId: "ig_recent",
                publishedAt: "2026-08-18T10:00:00Z",
              },
            ],
          },
          {
            id: "post_old",
            content: "settled long ago",
            socialAccounts: [
              {
                id: "sa_outstand_1",
                network: "instagram",
                status: "published",
                platformPostId: "ig_old",
                publishedAt: "2026-05-18T10:00:00Z",
              },
            ],
          },
        ],
        pagination: { limit: 100, offset: 0, total: 2, count: 2 },
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mockPlatformPostUpsert.mockResolvedValue({ id: "pp" });
  });
  afterEach(() => vi.useRealTimers());

  it("re-fetches only the last 14 days by default (the recurring refresh)", async () => {
    mockAxiosGet.mockResolvedValue(twoPostFeed());

    const r = await syncOutstandPosts(makeAccount());

    expect(r.synced).toBe(1);
    expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(1);
    expect(
      mockPlatformPostUpsert.mock.calls[0][0].where
        .connectedAccountId_platformPostId.platformPostId,
    ).toBe("ig_recent");
  });

  it("LEAVES the older post's row and metrics completely untouched", async () => {
    mockAxiosGet.mockResolvedValue(twoPostFeed());

    await syncOutstandPosts(makeAccount());

    // Not "written with a zero", not deleted, not marked stale — simply never
    // addressed. Bounding a re-fetch must never be able to move a stored count.
    const touched = mockPlatformPostUpsert.mock.calls.map(
      (c) => c[0].where.connectedAccountId_platformPostId.platformPostId,
    );
    expect(touched).not.toContain("ig_old");
    expect(mockPlatformPostUpdateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ platformPostId: "ig_old" }),
      }),
    );
  });

  it("recentDays: null takes the WHOLE back catalogue (connect + import)", async () => {
    mockAxiosGet.mockResolvedValue(twoPostFeed());

    const r = await syncOutstandPosts(makeAccount(), { recentDays: null });

    expect(r.synced).toBe(2);
  });

  it("the default really is 14 days", () => {
    expect(REFRESH_WINDOW_DAYS).toBe(14);
  });
});

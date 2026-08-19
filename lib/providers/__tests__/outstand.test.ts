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

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
    },
    connectedAccount: { findUnique: async () => ({ campaign: null }) },
  },
}));

import {
  outstandProvider,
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

    const result = await outstandProvider.syncPosts(makeAccount());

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
    // Outstand exposes no per-post metrics — never claim a fresh view sync,
    // and never write a zero over a count another ingest path produced.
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
    await outstandProvider.syncPosts(makeAccount({ platform: "TIKTOK" }));
    expect(mockPlatformPostUpsert.mock.calls[0][0].create.mediaType).toBe("VIDEO");
  });

  it("skips an account with no providerAccountId instead of throwing", async () => {
    const r = await outstandProvider.syncPosts(makeAccount({ providerAccountId: null }));
    expect(r).toEqual({ synced: 0, errors: 0 });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("reports an error count rather than throwing when the list call 401s", async () => {
    mockAxiosGet.mockRejectedValue(axiosErr(401, { error: "Invalid API key" }));
    const r = await outstandProvider.syncPosts(makeAccount());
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
    expect(await outstandProvider.syncPosts(makeAccount())).toEqual({ synced: 1, errors: 1 });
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

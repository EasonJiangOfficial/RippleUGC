/**
 * Edge-case tests for lib/providers/index.ts — the publish/sync entry points
 * that pick a provider off `account.provider`. These exported helpers
 * (getProviderForAccount, publishForAccount, syncPostsForAccount) and the
 * REAL castProviderName fail-closed guard had no dedicated test — the only
 * existing coverage re-implements a *copy* of castProviderName inline.
 *
 * Focus (adversarial):
 *   - Fail CLOSED: an unknown/corrupt provider value MUST throw (never silently
 *     default to META_DIRECT), with a "reconnect" message (cross-feature P1-1).
 *   - Each known provider value resolves to the right concrete provider.
 *   - publishForAccount / syncPostsForAccount delegate to the resolved
 *     provider's publish / syncPosts with the exact account + options.
 *
 * The concrete provider modules are mocked so the registry's dynamic
 * imports resolve without pulling axios / Prisma / sync modules.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// These exercise publish ROUTING, so they must opt past the real-publish kill
// switch (lib/publish-kill-switch.ts), which blocks outside production by
// design. Opting in here is deliberate and scoped to this file: it asserts
// which PROVIDER gets called, and every provider is mocked, so nothing leaves
// the process.
beforeEach(() => {
  vi.stubEnv("ALLOW_REAL_PUBLISH", "true");
});
import type { ConnectedAccount } from "@prisma/client";

const mockMetaPublish = vi.fn();
const mockMetaSync = vi.fn();
const mockTikTokPublish = vi.fn();
const mockTikTokSync = vi.fn();
const mockYouTubePublish = vi.fn();
const mockYouTubeSync = vi.fn();
const mockPfmPublish = vi.fn();
const mockPfmSync = vi.fn();
const mockManualRefresh = vi.fn();

vi.mock("@/lib/sync/manual-account-refresh", () => ({
  refreshManualAccount: (...a: unknown[]) => mockManualRefresh(...a),
}));

vi.mock("../meta-direct", () => ({
  metaDirectProvider: {
    name: "META_DIRECT",
    supportsPlatform: (p: string) => p === "INSTAGRAM",
    buildAuthRedirectUrl: vi.fn(),
    publish: (...a: unknown[]) => mockMetaPublish(...a),
    syncPosts: (...a: unknown[]) => mockMetaSync(...a),
  },
}));

vi.mock("../tiktok-direct", () => ({
  tiktokDirectProvider: {
    name: "TIKTOK_DIRECT",
    supportsPlatform: (p: string) => p === "TIKTOK",
    buildAuthRedirectUrl: vi.fn(),
    publish: (...a: unknown[]) => mockTikTokPublish(...a),
    syncPosts: (...a: unknown[]) => mockTikTokSync(...a),
  },
}));

vi.mock("../youtube-direct", () => ({
  youtubeDirectProvider: {
    name: "YOUTUBE_DIRECT",
    supportsPlatform: (p: string) => p === "YOUTUBE",
    buildAuthRedirectUrl: vi.fn(),
    publish: (...a: unknown[]) => mockYouTubePublish(...a),
    syncPosts: (...a: unknown[]) => mockYouTubeSync(...a),
  },
}));

vi.mock("../post-for-me", () => ({
  postForMeProvider: {
    name: "POST_FOR_ME",
    supportsPlatform: () => true,
    buildAuthRedirectUrl: vi.fn(),
    publish: (...a: unknown[]) => mockPfmPublish(...a),
    syncPosts: (...a: unknown[]) => mockPfmSync(...a),
  },
}));

import {
  getProviderForAccount,
  publishForAccount,
  syncPostsForAccount,
} from "../index";

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-xyz",
    userId: "user-1",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "plat-1",
    username: "u",
    accessToken: "enc",
    refreshToken: null,
    tokenExpiresAt: null,
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageId: null,
    fbPageName: null,
    pageAccessToken: null,
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    proxyUrl: null,
    fingerprintSeed: null,
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    provider: "POST_FOR_ME",
    providerAccountId: "sa_1",
    ...overrides,
  } as ConnectedAccount;
}

describe("getProviderForAccount — provider resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["META_DIRECT", "INSTAGRAM", "META_DIRECT"],
    ["TIKTOK_DIRECT", "TIKTOK", "TIKTOK_DIRECT"],
    ["YOUTUBE_DIRECT", "YOUTUBE", "YOUTUBE_DIRECT"],
    ["POST_FOR_ME", "FACEBOOK", "POST_FOR_ME"],
  ] as const)(
    "resolves %s + %s to %s",
    async (provider, platform, expected) => {
      const p = await getProviderForAccount(makeAccount({ provider, platform }));
      expect(p.name).toBe(expected);
    },
  );

  it.each(["FACEBOOK", "TIKTOK"] as const)(
    "refuses a %s account assigned META_DIRECT",
    async (platform) => {
      await expect(
        getProviderForAccount(
          makeAccount({ provider: "META_DIRECT", platform, id: "acc-mismatch" }),
        ),
      ).rejects.toThrow(
        /Account acc-mismatch: PROVIDER_PLATFORM_MISMATCH: provider META_DIRECT cannot serve platform/,
      );
      expect(mockMetaPublish).not.toHaveBeenCalled();
      expect(mockMetaSync).not.toHaveBeenCalled();
    },
  );

  it("throws a retired-provider error for OUTSTAND, never falling back to POST_FOR_ME", async () => {
    // OUTSTAND stays a valid ProviderName because stored rows still carry it.
    // The throw is the whole point: posting through the cancelled subscription
    // would 402, and a silent fallback would publish from the wrong account.
    await expect(
      getProviderForAccount(makeAccount({ provider: "OUTSTAND" })),
    ).rejects.toThrow(/OUTSTAND is retired/);
    expect(mockPfmPublish).not.toHaveBeenCalled();
    expect(mockMetaPublish).not.toHaveBeenCalled();
  });
});

describe("castProviderName — fail CLOSED on unknown providers (cross-feature P1-1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    "LEGACY_GARBAGE",
    "meta_direct", // wrong case — enum is upper-case
    "POSTFORME", // missing underscore
    "",
    "INSTAGRAM", // a platform, not a provider
  ])("throws (never defaults) for unrecognized provider value %p", async (bad) => {
    await expect(
      getProviderForAccount(makeAccount({ provider: bad as ConnectedAccount["provider"] })),
    ).rejects.toThrow(/unrecognized provider/);
  });

  it("error message includes the account id + a reconnect hint", async () => {
    await expect(
      getProviderForAccount(makeAccount({ id: "acc-bad-99", provider: "WAT" as ConnectedAccount["provider"] })),
    ).rejects.toThrow(/acc-bad-99.*reconnect/i);
  });

  it("does NOT silently route a corrupt provider to META_DIRECT", async () => {
    // The pre-P1-1 bug defaulted unknown providers to META_DIRECT, which
    // would publish a non-reviewer through an unapproved Meta app.
    await getProviderForAccount(
      makeAccount({ provider: "BROKEN" as ConnectedAccount["provider"] }),
    ).catch(() => undefined);
    expect(mockMetaPublish).not.toHaveBeenCalled();
  });

  it("a null provider value also fails closed", async () => {
    await expect(
      getProviderForAccount(makeAccount({ provider: null as unknown as ConnectedAccount["provider"] })),
    ).rejects.toThrow(/unrecognized provider/);
  });
});

describe("syncPostsForAccount — interactive dispatcher", () => {
  it("routes an explicitly manual refresh through the exact-account seam", async () => {
    const account = makeAccount();
    const manualContext = { pfmSyncs: new Map() };
    mockManualRefresh.mockResolvedValue({ synced: 7, errors: 1, source: "public" });

    const result = await syncPostsForAccount(account, {
      viewFreezeDays: 14,
      manualContext,
    });

    expect(result).toEqual({ synced: 7, errors: 1 });
    expect(mockManualRefresh).toHaveBeenCalledWith(account, {
      context: manualContext,
      viewFreezeDays: 14,
    });
    expect(mockPfmSync).not.toHaveBeenCalled();
  });
});

describe("publishForAccount — delegates to the resolved provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards the exact account + options to the provider's publish", async () => {
    mockPfmPublish.mockResolvedValue({ platformPostId: "pp_1", providerPostId: "sp_1" });
    const account = makeAccount({ provider: "POST_FOR_ME" });
    const options = { videoUrl: "https://x/v.mp4", caption: "hi", idempotencyKey: "pt_42" };
    const r = await publishForAccount(account, options);

    expect(r).toEqual({ platformPostId: "pp_1", providerPostId: "sp_1" });
    expect(mockPfmPublish).toHaveBeenCalledTimes(1);
    expect(mockPfmPublish).toHaveBeenCalledWith(account, options);
  });

  it("routes a FACEBOOK account (provider POST_FOR_ME) to the PFM provider — the worker's FB publish path", async () => {
    // The publish worker is platform-generic: a FACEBOOK PostTarget reaches
    // publishForAccount with no facebook-specific options (FB needs none,
    // like Instagram) and must dispatch to POST_FOR_ME off account.provider.
    mockPfmPublish.mockResolvedValue({ platformPostId: "fb_vid_9", providerPostId: "sp_9" });
    const account = makeAccount({
      provider: "POST_FOR_ME",
      platform: "FACEBOOK",
      providerAccountId: "sa_fb_9",
    });
    const options = { videoUrl: "https://x/v.mp4", caption: "fb", idempotencyKey: "pt_fb_1" };

    const r = await publishForAccount(account, options);

    expect(r).toEqual({ platformPostId: "fb_vid_9", providerPostId: "sp_9" });
    expect(mockPfmPublish).toHaveBeenCalledWith(account, options);
    // Never leaks to a direct provider — FACEBOOK_DIRECT doesn't exist (Phase 2).
    expect(mockMetaPublish).not.toHaveBeenCalled();
    expect(mockTikTokPublish).not.toHaveBeenCalled();
    expect(mockYouTubePublish).not.toHaveBeenCalled();
  });

  it("routes a TIKTOK_DIRECT account to the TikTok provider only", async () => {
    mockTikTokPublish.mockResolvedValue({ platformPostId: "tt_1" });
    await publishForAccount(makeAccount({ provider: "TIKTOK_DIRECT", platform: "TIKTOK" }), {
      videoUrl: "x",
      caption: "c",
      tiktok: {
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: true,
        allowStitch: true,
        isBrandOrganic: false,
        isBrandedContent: false,
      },
    });
    expect(mockTikTokPublish).toHaveBeenCalledTimes(1);
    expect(mockMetaPublish).not.toHaveBeenCalled();
    expect(mockPfmPublish).not.toHaveBeenCalled();
  });

  it("propagates a provider publish rejection to the caller", async () => {
    mockMetaPublish.mockRejectedValue(new Error("IG container EXPIRED"));
    await expect(
      publishForAccount(makeAccount({ provider: "META_DIRECT", platform: "INSTAGRAM" }), {
        videoUrl: "x",
        caption: "c",
      }),
    ).rejects.toThrow(/IG container EXPIRED/);
  });

  it("refuses to publish a FACEBOOK account assigned META_DIRECT", async () => {
    await expect(
      publishForAccount(
        makeAccount({
          provider: "META_DIRECT",
          platform: "FACEBOOK",
          id: "acc-fb-meta",
        }),
        { videoUrl: "x", caption: "c" },
      ),
    ).rejects.toThrow(/PROVIDER_PLATFORM_MISMATCH/);
    expect(mockMetaPublish).not.toHaveBeenCalled();
  });

  it("a corrupt provider never reaches publish — throws at resolution", async () => {
    await expect(
      publishForAccount(makeAccount({ provider: "ZZZ" as ConnectedAccount["provider"] }), {
        videoUrl: "x",
        caption: "c",
      }),
    ).rejects.toThrow(/unrecognized provider/);
    expect(mockPfmPublish).not.toHaveBeenCalled();
  });
});

describe("syncPostsForAccount — delegates to the resolved provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards options (viewFreezeDays + force) to the provider's syncPosts", async () => {
    mockYouTubeSync.mockResolvedValue({ synced: 7, errors: 1 });
    const account = makeAccount({ provider: "YOUTUBE_DIRECT", platform: "YOUTUBE" });
    const r = await syncPostsForAccount(account, { viewFreezeDays: 21, force: true });
    expect(r).toEqual({ synced: 7, errors: 1 });
    expect(mockYouTubeSync).toHaveBeenCalledWith(account, { viewFreezeDays: 21, force: true });
  });

  it("defaults options to an empty object when omitted", async () => {
    mockPfmSync.mockResolvedValue({ synced: 0, errors: 0 });
    const account = makeAccount({ provider: "POST_FOR_ME" });
    await syncPostsForAccount(account);
    expect(mockPfmSync).toHaveBeenCalledWith(account, {});
  });

  it("refuses to sync a TIKTOK account assigned META_DIRECT", async () => {
    await expect(
      syncPostsForAccount(
        makeAccount({
          provider: "META_DIRECT",
          platform: "TIKTOK",
          id: "acc-tt-meta",
        }),
      ),
    ).rejects.toThrow(/PROVIDER_PLATFORM_MISMATCH/);
    expect(mockMetaSync).not.toHaveBeenCalled();
  });

  it("a corrupt provider never reaches syncPosts — throws at resolution", async () => {
    await expect(
      syncPostsForAccount(makeAccount({ provider: "GARBAGE" as ConnectedAccount["provider"] })),
    ).rejects.toThrow(/unrecognized provider/);
    expect(mockPfmSync).not.toHaveBeenCalled();
  });
});

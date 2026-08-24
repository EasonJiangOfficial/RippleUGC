/**
 * Tests for META_DIRECT + TIKTOK_DIRECT providers — thin wrappers around
 * existing publishToInstagram / syncInstagramPosts / publishToTikTok /
 * syncTikTokPosts. We don't re-test those internals here (they're covered
 * in lib/posting/__tests__ + lib/sync/__tests__). We test:
 *   - supportsPlatform exactness (provider can't cross-publish)
 *   - buildAuthRedirectUrl: URL shape + env-var error paths
 *   - publish + syncPosts call through with decrypted token
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockPublishToInstagram = vi.fn();
const mockPublishToTikTok = vi.fn();
const mockSyncInstagram = vi.fn();
const mockSyncTikTok = vi.fn();
const mockDecrypt = vi.fn();
const mockStoreOAuthNonce = vi.fn();
const mockStorePkceVerifier = vi.fn();

vi.mock("@/lib/encrypt", () => ({
  decrypt: (...args: unknown[]) => mockDecrypt(...args),
}));

vi.mock("@/lib/oauth-state", () => ({
  storeOAuthNonce: (...args: unknown[]) => mockStoreOAuthNonce(...args),
  storePkceVerifier: (...args: unknown[]) => mockStorePkceVerifier(...args),
}));

vi.mock("@/lib/posting/instagram", () => ({
  publishToInstagram: (...args: unknown[]) => mockPublishToInstagram(...args),
}));

vi.mock("@/lib/posting/tiktok", () => ({
  publishToTikTok: (...args: unknown[]) => mockPublishToTikTok(...args),
}));

vi.mock("@/lib/sync/instagram-sync", () => ({
  syncInstagramPosts: (...args: unknown[]) => mockSyncInstagram(...args),
}));

vi.mock("@/lib/sync/tiktok-sync", () => ({
  syncTikTokPosts: (...args: unknown[]) => mockSyncTikTok(...args),
}));

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user-123",
    username: "alice",
    accessToken: "encrypted-token",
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
    provider: "META_DIRECT",
    providerAccountId: null,
    ...overrides,
  } as ConnectedAccount;
}

describe("metaDirectProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
    process.env.INSTAGRAM_APP_ID = "1234567890123456";
    process.env.NEXTAUTH_URL = "https://app.example.com";
    mockDecrypt.mockReturnValue("plain-token");
    mockStoreOAuthNonce.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("supports INSTAGRAM only", async () => {
    const { metaDirectProvider } = await import("../meta-direct");
    expect(metaDirectProvider.supportsPlatform("INSTAGRAM")).toBe(true);
    expect(metaDirectProvider.supportsPlatform("TIKTOK")).toBe(false);
    expect(metaDirectProvider.supportsPlatform("YOUTUBE")).toBe(false);
    expect(metaDirectProvider.supportsPlatform("FACEBOOK")).toBe(false);
  });

  it("buildAuthRedirectUrl returns instagram.com authorize URL with required scopes", async () => {
    const { metaDirectProvider } = await import("../meta-direct");
    const url = await metaDirectProvider.buildAuthRedirectUrl({
      userId: "u",
      platform: "INSTAGRAM",
      campaignId: null,
      returnUrl: "/accounts",
    });
    expect(url).toContain("https://www.instagram.com/oauth/authorize?");
    expect(url).toContain("client_id=1234567890123456");
    expect(url).toContain("scope=instagram_business_basic%2Cinstagram_business_content_publish%2Cinstagram_business_manage_insights");
    expect(url).toContain("response_type=code");
  });

  it("buildAuthRedirectUrl throws if INSTAGRAM_APP_ID is missing/malformed", async () => {
    delete process.env.INSTAGRAM_APP_ID;
    const { metaDirectProvider } = await import("../meta-direct");
    await expect(
      metaDirectProvider.buildAuthRedirectUrl({
        userId: "u",
        platform: "INSTAGRAM",
        campaignId: null,
        returnUrl: "/accounts",
      }),
    ).rejects.toThrow(/INSTAGRAM_APP_ID is missing or malformed/);
  });

  it("buildAuthRedirectUrl throws when called with TIKTOK", async () => {
    const { metaDirectProvider } = await import("../meta-direct");
    await expect(
      metaDirectProvider.buildAuthRedirectUrl({
        userId: "u",
        platform: "TIKTOK",
        campaignId: null,
        returnUrl: "/accounts",
      }),
    ).rejects.toThrow(/META_DIRECT only supports INSTAGRAM/);
  });

  it("publish decrypts the token before calling publishToInstagram", async () => {
    mockPublishToInstagram.mockResolvedValue({ platformPostId: "ig_x" });
    const { metaDirectProvider } = await import("../meta-direct");
    const r = await metaDirectProvider.publish(makeAccount(), {
      videoUrl: "https://x/v.mp4",
      caption: "hi",
    });
    expect(r.platformPostId).toBe("ig_x");
    expect(mockDecrypt).toHaveBeenCalledWith("encrypted-token");
    expect(mockPublishToInstagram).toHaveBeenCalledWith(
      "ig-user-123",
      "plain-token",
      "https://x/v.mp4",
      "hi",
    );
  });

  it("publish throws when called on a TIKTOK account", async () => {
    const { metaDirectProvider } = await import("../meta-direct");
    await expect(
      metaDirectProvider.publish(makeAccount({ platform: "TIKTOK" }), {
        videoUrl: "x",
        caption: "y",
      }),
    ).rejects.toThrow(/can only publish to INSTAGRAM/);
  });

  it("syncPosts passes through viewFreezeDays + force options", async () => {
    mockSyncInstagram.mockResolvedValue({ synced: 5, errors: 0 });
    const { metaDirectProvider } = await import("../meta-direct");
    const r = await metaDirectProvider.syncPosts(makeAccount(), {
      viewFreezeDays: 14,
      force: true,
    });
    expect(r).toEqual({ synced: 5, errors: 0 });
    expect(mockSyncInstagram).toHaveBeenCalledWith(
      "acc-001",
      "ig-user-123",
      "plain-token",
      { viewFreezeDays: 14, force: true },
    );
  });
});

describe("tiktokDirectProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
    process.env.TIKTOK_CLIENT_KEY = "tt_client_key_abc";
    process.env.NEXTAUTH_URL = "https://app.example.com";
    mockDecrypt.mockReturnValue("plain-token");
    mockStoreOAuthNonce.mockResolvedValue(undefined);
    mockStorePkceVerifier.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("supports TIKTOK only", async () => {
    const { tiktokDirectProvider } = await import("../tiktok-direct");
    expect(tiktokDirectProvider.supportsPlatform("TIKTOK")).toBe(true);
    expect(tiktokDirectProvider.supportsPlatform("INSTAGRAM")).toBe(false);
  });

  it("buildAuthRedirectUrl returns tiktok.com authorize URL with PKCE", async () => {
    const { tiktokDirectProvider } = await import("../tiktok-direct");
    const url = await tiktokDirectProvider.buildAuthRedirectUrl({
      userId: "u",
      platform: "TIKTOK",
      campaignId: null,
      returnUrl: "/accounts",
    });
    expect(url).toContain("https://www.tiktok.com/v2/auth/authorize/?");
    expect(url).toContain("client_key=tt_client_key_abc");
    expect(url).toContain("code_challenge=");
    expect(url).toContain("code_challenge_method=S256");
    expect(mockStorePkceVerifier).toHaveBeenCalledTimes(1);
  });

  it("publish forwards all CSG fields verbatim to publishToTikTok", async () => {
    mockPublishToTikTok.mockResolvedValue({ platformPostId: "tt_x" });
    const { tiktokDirectProvider } = await import("../tiktok-direct");
    await tiktokDirectProvider.publish(makeAccount({ platform: "TIKTOK" }), {
      videoUrl: "https://x/v.mp4",
      caption: "hi",
      tiktok: {
        privacyLevel: "PUBLIC_TO_EVERYONE",
        allowComment: true,
        allowDuet: false,
        allowStitch: true,
        isBrandOrganic: false,
        isBrandedContent: true,
      },
    });
    const args = mockPublishToTikTok.mock.calls[0];
    expect(args[3]).toEqual({
      privacyLevel: "PUBLIC_TO_EVERYONE",
      allowComment: true,
      allowDuet: false,
      allowStitch: true,
      isBrandOrganic: false,
      isBrandedContent: true,
    });
  });

  it("publish throws when options.tiktok is missing", async () => {
    const { tiktokDirectProvider } = await import("../tiktok-direct");
    await expect(
      tiktokDirectProvider.publish(makeAccount({ platform: "TIKTOK" }), {
        videoUrl: "x",
        caption: "y",
      }),
    ).rejects.toThrow(/requires options.tiktok/);
  });
});

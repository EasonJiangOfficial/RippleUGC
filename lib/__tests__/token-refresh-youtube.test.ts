/**
 * Tests for lib/token-refresh.ts — YouTube-specific token refresh logic.
 *
 * Tests:
 *   1. refreshYouTubeToken: POSTs to oauth2.googleapis.com/token with grant_type=refresh_token.
 *   2. refreshYouTubeToken: updates accessToken, tokenExpiresAt in DB.
 *   3. refreshYouTubeToken: preserves existing refreshToken when Google omits it from response.
 *   4. refreshYouTubeToken: updates refreshToken when Google does return a new one.
 *   5. refreshYouTubeToken: throws when account has no refreshToken.
 *   6. refreshAccountToken: dispatches to refreshYouTubeToken for YOUTUBE platform.
 *   7. refreshAccountToken: dispatches to refreshTikTokToken for TIKTOK platform.
 *   8. refreshAccountToken: dispatches to refreshInstagramToken for INSTAGRAM platform.
 *
 * Uses vi.mock for axios, lib/prisma, lib/encrypt to avoid real network/DB calls.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

// ─── Mock dependencies ────────────────────────────────────────────────────────

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      post: vi.fn(),
      get: vi.fn(),
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      update: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: vi.fn((val: string) => `enc:${val}`),
  decrypt: vi.fn((val: string) => val.replace("enc:", "")),
}));

vi.mock("@/lib/notifications", () => ({
  sendTokenExpiryEmail: vi.fn().mockResolvedValue(undefined),
}));

import axios from "axios";
import { prisma } from "@/lib/prisma";
import {
  refreshYouTubeToken,
  refreshAccountToken,
  ensureFreshAccountToken,
} from "@/lib/token-refresh";

const mockPost = vi.mocked(axios.post);
const mockUpdate = vi.mocked(prisma.connectedAccount.update);
const mockFindUnique = vi.mocked(prisma.connectedAccount.findUnique);

// ─── Factory helpers ──────────────────────────────────────────────────────────

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-yt-001",
    userId: "user-001",
    platform: "YOUTUBE",
    platformUserId: "UC_abc123",
    username: "MyYouTubeChannel",
    accessToken: "enc:old-access-token",
    refreshToken: "enc:old-refresh-token",
    tokenExpiresAt: new Date(Date.now() + 3600 * 1000),
    disconnectedAt: null,
    provider: "META_DIRECT",
    providerAccountId: null,
    boostedFacebookCrosspost: null,
    boostedFacebookScrapeUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    campaignId: null,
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
    proxyUrl: null,
    fingerprintSeed: null,
    needsReauthAt: null,
    syncOkAt: null,
    syncErrorAt: null,
    syncErrorKind: null,
    syncFailingSince: null,
    syncFailCount: 0,
    providerPlatformSlug: null,
    boostedScanCompletedAt: null,
    boostedFacebookSyncState: null,
    boostedFeedSyncState: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  // These suites assert the SUCCESS paths of the refresh helpers, which now
  // preflight their OAuth client credentials and refuse to call the provider
  // when they are missing/blank (lib/oauth/credential-guard.ts). A configured
  // service is the correct baseline here; the preflight's own missing /
  // empty / whitespace cases are pinned in token-refresh-config-guard.test.ts.
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-google-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-google-client-secret");
  vi.stubEnv("TIKTOK_CLIENT_KEY", "test-tiktok-client-key");
  vi.stubEnv("TIKTOK_CLIENT_SECRET", "test-tiktok-client-secret");
});

// ─── refreshYouTubeToken ──────────────────────────────────────────────────────

describe("refreshYouTubeToken()", () => {
  it("POSTs to oauth2.googleapis.com/token", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "new-access", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    const [url] = mockPost.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
  });

  it("sends grant_type=refresh_token in the POST body", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "new-access", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    const [, body] = mockPost.mock.calls[0];
    const bodyStr = body instanceof URLSearchParams ? body.toString() : String(body);
    expect(bodyStr).toContain("grant_type=refresh_token");
  });

  it("updates accessToken in the database", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "fresh-access", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    const updateCall = mockUpdate.mock.calls[0][0];
    expect(updateCall.data.accessToken).toBe("enc:fresh-access");
  });

  it("updates tokenExpiresAt approximately now + expires_in seconds", async () => {
    const before = Date.now();
    mockPost.mockResolvedValueOnce({
      data: { access_token: "fresh-access", expires_in: 7200 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    const after = Date.now();
    const { tokenExpiresAt } = mockUpdate.mock.calls[0][0].data as { tokenExpiresAt: Date };
    expect(tokenExpiresAt.getTime()).toBeGreaterThanOrEqual(before + 7200 * 1000 - 200);
    expect(tokenExpiresAt.getTime()).toBeLessThanOrEqual(after + 7200 * 1000 + 200);
  });

  it("preserves existing refreshToken when Google omits it from response", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "fresh-access", expires_in: 3600 },
      // No refresh_token in response
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    const updateData = mockUpdate.mock.calls[0][0].data as Record<string, unknown>;
    // refreshToken should NOT be in the update payload (preserves DB value)
    expect("refreshToken" in updateData).toBe(false);
  });

  it("updates refreshToken when Google does return a new one", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "fresh-access", refresh_token: "new-refresh", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    await refreshYouTubeToken(makeAccount());

    const updateData = mockUpdate.mock.calls[0][0].data as Record<string, unknown>;
    expect(updateData.refreshToken).toBe("enc:new-refresh");
  });

  it("throws when account has no refreshToken", async () => {
    const account = makeAccount({ refreshToken: null });

    await expect(refreshYouTubeToken(account)).rejects.toThrow(/No refresh token/);
    expect(mockPost).not.toHaveBeenCalled();
  });
});

// ─── refreshAccountToken — dispatcher ─────────────────────────────────────────

describe("refreshAccountToken() — platform dispatcher", () => {
  it("calls refreshYouTubeToken for YOUTUBE platform", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "yt-fresh", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    const account = makeAccount({ platform: "YOUTUBE" });
    await refreshAccountToken(account);

    const [url] = mockPost.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
  });

  it("calls TikTok token URL for TIKTOK platform", async () => {
    mockPost.mockResolvedValueOnce({
      data: { access_token: "tt-fresh", refresh_token: "tt-new-refresh", expires_in: 86400 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    const account = makeAccount({
      platform: "TIKTOK",
      refreshToken: "enc:tiktok-old-refresh",
    });
    await refreshAccountToken(account);

    const [url] = mockPost.mock.calls[0];
    expect(url).toBe("https://open.tiktokapis.com/v2/oauth/token/");
  });

  it("calls graph.instagram.com refresh URL for INSTAGRAM platform", async () => {
    const mockGet = vi.mocked(axios.get);
    mockGet.mockResolvedValueOnce({
      data: { access_token: "ig-fresh", expires_in: 5184000 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);

    const account = makeAccount({
      platform: "INSTAGRAM",
      accessToken: "enc:ig-old-access",
      refreshToken: null, // IG Login refresh uses access-token rotation, not refresh tokens
    });
    await refreshAccountToken(account);

    const [url, opts] = mockGet.mock.calls[0] as [
      string,
      { params: Record<string, string> },
    ];
    expect(url).toContain("graph.instagram.com");
    expect(url).toContain("refresh_access_token");
    expect(opts.params.grant_type).toBe("ig_refresh_token");
  });
});

// ─── ensureFreshAccountToken ──────────────────────────────────────────────────

describe("ensureFreshAccountToken()", () => {
  it("passes a POST_FOR_ME account straight through (PFM refreshes upstream)", async () => {
    const account = makeAccount({
      provider: "POST_FOR_ME",
      tokenExpiresAt: null,
    });

    const out = await ensureFreshAccountToken(account);

    expect(out).toBe(account);
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it("returns the account unchanged when the token is still fresh", async () => {
    const account = makeAccount({
      provider: "YOUTUBE_DIRECT",
      tokenExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
    });

    const out = await ensureFreshAccountToken(account);

    expect(out).toBe(account);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("refreshes an EXPIRED direct token and returns the re-read row", async () => {
    const stale = makeAccount({
      provider: "YOUTUBE_DIRECT",
      tokenExpiresAt: new Date(Date.now() - 60 * 1000),
    });
    const reread = makeAccount({
      provider: "YOUTUBE_DIRECT",
      accessToken: "enc:brand-new",
    });
    mockPost.mockResolvedValueOnce({
      data: { access_token: "brand-new", expires_in: 3600 },
    });
    mockUpdate.mockResolvedValueOnce({} as ConnectedAccount);
    mockFindUnique.mockResolvedValueOnce(reread);

    const out = await ensureFreshAccountToken(stale);

    expect(mockPost).toHaveBeenCalledTimes(1); // Google token endpoint hit
    expect(out).toBe(reread);
    // The input row is never mutated.
    expect(stale.accessToken).toBe("enc:old-access-token");
  });

  it("propagates a refresh failure so callers can surface reconnect", async () => {
    const stale = makeAccount({
      provider: "YOUTUBE_DIRECT",
      tokenExpiresAt: new Date(Date.now() - 60 * 1000),
    });
    mockPost.mockRejectedValueOnce(new Error("invalid_grant"));

    await expect(ensureFreshAccountToken(stale)).rejects.toThrow(
      "invalid_grant",
    );
  });
});

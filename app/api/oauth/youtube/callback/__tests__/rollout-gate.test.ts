/**
 * GET /api/oauth/youtube/callback under YOUTUBE_DIRECT_ROLLOUT.
 *
 *   off   → a non-reviewer is refused BEFORE the token exchange (unchanged).
 *   quota → a non-reviewer completes the direct connect, and the row is written
 *           through the in-place converter with the channel id Google returned.
 *   The converter's own refusal (channel live on another user) surfaces as the
 *   same `account_in_use` error the pre-check uses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, after: () => {} };
});

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  save: vi.fn(),
  axiosPost: vi.fn(),
  axiosGet: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/oauth-state", () => ({ verifyOAuthNonce: async () => true }));
vi.mock("@/lib/oauth-connect-start", () => ({ consumeConnectStart: async () => {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: { brandMembership: { findMany: async () => [] }, campaign: { findFirst: async () => null } },
}));
vi.mock("@/lib/sync/youtube-sync", () => ({ syncYouTubePosts: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  matchJobId: (id: string) => `match-user-${id}-${Math.floor(Date.now() / 60_000)}`,
  matchQueue: { add: vi.fn() },
}));
vi.mock("@/lib/matching/migrate-links", () => ({ migrateLinksAfterReconnect: vi.fn() }));
vi.mock("@/lib/brand-inspiration", () => ({
  syncBrandInspirationForCreator: vi.fn(),
  syncAllGroupInspirationsForCreator: vi.fn(),
}));
vi.mock("@/lib/inspiration/connected-account-popular-sync", () => ({
  reconcileConnectedAccountsIntoPopularCreators: vi.fn(async () => {}),
}));
vi.mock("@/lib/connected-account/claim-guard", () => ({ findConflictingClaim: vi.fn(async () => null) }));
vi.mock("@/lib/connected-account/trial-fingerprint", () => ({
  recordFingerprintAndEnforce: vi.fn(async () => ({ recycled: false })),
}));
vi.mock("@/lib/connected-account/youtube-direct-connect", () => ({
  saveYouTubeDirectConnection: (...a: unknown[]) => mocks.save(...a),
}));
vi.mock("@/lib/alerts/wrappers", () => ({ withRouteAlerts: (_c: unknown, h: unknown) => h }));
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...a: unknown[]) => mocks.axiosPost(...a),
      get: (...a: unknown[]) => mocks.axiosGet(...a),
    },
  };
});

import { GET } from "@/app/api/oauth/youtube/callback/route";

const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";
const req = () =>
  new NextRequest("https://app.example.com/api/oauth/youtube/callback?code=c&state=n");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
  vi.stubEnv("GOOGLE_CLIENT_ID", "gid");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "gsecret");
  mocks.requireSession.mockResolvedValue({
    session: { user: { id: "user-1", email: null, adminRole: "USER" } },
    userId: "user-1",
    error: null,
  });
  mocks.axiosPost.mockResolvedValue({
    data: { access_token: "ya29.a", refresh_token: "1//r", expires_in: 3600 },
  });
  mocks.axiosGet.mockResolvedValue({ data: { items: [{ id: CHANNEL, snippet: { title: "My Channel" } }] } });
  mocks.save.mockResolvedValue({
    ok: true,
    account: { id: "ca_pfm_yt", platform: "YOUTUBE" },
    convertedFrom: "POST_FOR_ME",
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("YouTube direct callback and the rollout switch", () => {
  it("off: a non-reviewer is refused before any token exchange", async () => {
    const body = await (await GET(req())).text();
    expect(body).toContain("error=provider_mismatch");
    expect(mocks.axiosPost).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("quota: a non-reviewer completes the connect through the in-place converter", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
    const body = await (await GET(req())).text();
    expect(body).toContain("success=youtube");
    expect(mocks.save).toHaveBeenCalledWith({
      userId: "user-1",
      channelId: CHANNEL,
      username: "My Channel",
      accessToken: "ya29.a",
      refreshToken: "1//r",
      expiresIn: 3600,
      campaignId: null,
    });
  });

  it("quota: the converter's in-transaction refusal is account_in_use", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
    mocks.save.mockResolvedValue({ ok: false, reason: "account_in_use" });
    const body = await (await GET(req())).text();
    expect(body).toContain("error=account_in_use");
    expect(body).not.toContain("success=youtube");
  });

  it("the Google authorize URL keeps prompt=select_account consent (start route)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/api/oauth/youtube/route.ts", "utf8");
    expect(src).toContain('prompt: "select_account consent"');
  });
});

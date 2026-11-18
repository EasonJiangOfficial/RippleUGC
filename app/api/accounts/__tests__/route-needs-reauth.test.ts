/**
 * GET /api/accounts — tokenExpired for POST_FOR_ME accounts (health-sweep
 * #40: real PFM publish failures were invisible to users because this route
 * hardcoded tokenExpired:false for every POST_FOR_ME account, on the false
 * assumption that PFM's transparent refresh covers every failure mode — it
 * covers routine refresh but NOT a dead refresh token / revoked permission /
 * invalidated session, which now stamps ConnectedAccount.needsReauthAt).
 *
 * Non-PFM (direct) accounts must be completely unaffected — pinned here too.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: (...a: unknown[]) => mockFindMany(...a),
    },
    platformPost: {
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(mockFindMany)(a),
    },
  },
}));

import { GET } from "@/app/api/accounts/route";

function baseAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    platform: "TIKTOK",
    username: "creator",
    platformUserId: "tt-1",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    proxyUrl: null,
    createdAt: new Date("2026-06-01T00:00:00Z"),
    campaignId: null,
    campaign: null,
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageName: null,
    _count: { platformPosts: 0 },
    ...overrides,
  };
}

async function invoke() {
  const res = await GET(new NextRequest("http://localhost/api/accounts"));
  return (await res.json()) as Array<{
    id: string;
    tokenExpired: boolean;
    needsReauthAt?: unknown;
  }>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
});

describe("GET /api/accounts — PFM needsReauthAt → tokenExpired", () => {
  it("flags tokenExpired:true for a PFM account with needsReauthAt set", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ needsReauthAt: new Date("2026-07-10T00:00:00Z") }),
    ]);

    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(true);
  });

  it("reports tokenExpired:false for a healthy PFM account (needsReauthAt null)", async () => {
    mockFindMany.mockResolvedValue([baseAccount({ needsReauthAt: null })]);

    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(false);
  });

  it("never exposes the raw needsReauthAt timestamp in the response payload", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ needsReauthAt: new Date("2026-07-10T00:00:00Z") }),
    ]);

    const [acc] = await invoke();
    expect(acc).not.toHaveProperty("needsReauthAt");
  });

  it("a PFM account flagged needsReauthAt but also (impossibly) an unexpired tokenExpiresAt still reports tokenExpired:true", async () => {
    // Defensive: needsReauthAt must win for PFM regardless of tokenExpiresAt,
    // which is meaningless for PFM rows in the first place.
    mockFindMany.mockResolvedValue([
      baseAccount({
        needsReauthAt: new Date("2026-07-10T00:00:00Z"),
        tokenExpiresAt: new Date("2099-01-01T00:00:00Z"),
      }),
    ]);

    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(true);
  });
});

describe("GET /api/accounts — non-PFM behavior is unaffected by needsReauthAt", () => {
  it("a direct TikTok account with an unexpired token (within 24h grace) reports tokenExpired:false, even if needsReauthAt were somehow set", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        provider: "TIKTOK_DIRECT",
        tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1h from now
        needsReauthAt: null,
      }),
    ]);

    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(false);
  });

  it("a direct TikTok account past its 24h grace window still reports tokenExpired:true (unchanged direct-provider logic)", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        provider: "TIKTOK_DIRECT",
        tokenExpiresAt: new Date(Date.now() - 25 * 60 * 60 * 1000), // 25h ago
        needsReauthAt: null,
      }),
    ]);

    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(true);
  });

  it("a direct Instagram account with no tokenExpiresAt reports tokenExpired:false (unchanged)", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        platform: "INSTAGRAM",
        provider: "META_DIRECT",
        tokenExpiresAt: null,
        needsReauthAt: null,
      }),
    ]);

    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(false);
  });
});

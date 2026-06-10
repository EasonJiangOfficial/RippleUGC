/**
 * GET /api/accounts — the "N posts" number (mediaCount) must be
 * platform-true wherever upstream provides it, and fall back to the synced
 * PlatformPost count otherwise.
 *
 * Context (the "YouTube shows 0 posts" report): Instagram populates
 * mediaCount via the profile sync and TikTok via its OAuth callback, but
 * YouTube only gets it from the channels.list statistics fetch added to
 * syncYouTubePosts. Until that lands (and always for PFM accounts, whose
 * upstream has no media count), the route's `mediaCount ?? count` fallback
 * is what the UI shows — so both halves are pinned here.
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
  },
}));

import { GET } from "@/app/api/accounts/route";

function baseAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    platform: "YOUTUBE",
    username: "mychannel",
    platformUserId: "UC123",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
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
  return (await res.json()) as Array<{ id: string; mediaCount: number }>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
});

describe("GET /api/accounts — mediaCount", () => {
  it("prefers the platform-true mediaCount when populated (YT channel stats)", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ mediaCount: 52, _count: { platformPosts: 3 } }),
    ]);

    const [acc] = await invoke();
    expect(acc.mediaCount).toBe(52);
  });

  it("falls back to the synced PlatformPost count when mediaCount is null", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ mediaCount: null, _count: { platformPosts: 51 } }),
    ]);

    const [acc] = await invoke();
    expect(acc.mediaCount).toBe(51);
  });

  it("keeps a platform-true 0 (empty channel) rather than treating it as missing", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ mediaCount: 0, _count: { platformPosts: 7 } }),
    ]);

    const [acc] = await invoke();
    // `??` only falls through on null/undefined — an honest 0 must survive.
    expect(acc.mediaCount).toBe(0);
  });
});

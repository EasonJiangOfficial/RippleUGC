/**
 * GET /api/accounts — a tracking-only row (provider PUBLIC_HANDLE, added by
 * username) is flagged `trackingOnly`, is not `partnerManaged`, and never
 * reads as expired. When the same handle also has a login row, the card is
 * the login row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";

const mockFindMany = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "student", error: null }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: (...a: unknown[]) => mockFindMany(...a) },
    platformPost: {
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(mockFindMany)(a),
    },
  },
}));

import { GET } from "@/app/api/accounts/route";

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-handle",
    userId: "student",
    platform: "INSTAGRAM",
    username: "maya.posts",
    platformUserId: "handle:maya.posts",
    provider: PUBLIC_HANDLE_PROVIDER,
    providerPlatformSlug: null,
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    proxyUrl: null,
    createdAt: new Date("2026-11-01T00:00:00Z"),
    campaignId: "deal-1",
    campaign: { id: "deal-1", name: "Glow", color: null },
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageName: null,
    _count: { platformPosts: 4 },
    ...overrides,
  };
}

async function invoke() {
  const res = await GET(new NextRequest("http://localhost/api/accounts"));
  return (await res.json()) as Array<Record<string, unknown>>;
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/accounts — tracking-only rows", () => {
  it("flags trackingOnly, not partnerManaged, never expired", async () => {
    mockFindMany.mockResolvedValue([
      account({ needsReauthAt: new Date("2026-10-01T00:00:00Z") }),
    ]);
    const [acc] = await invoke();
    expect(acc.trackingOnly).toBe(true);
    expect(acc.partnerManaged).toBe(false);
    expect(acc.tokenExpired).toBe(false);
    expect(acc.tokenExpiresInDays).toBeNull();
    expect(acc.accessToken).toBeUndefined();
  });

  it("a login row is trackingOnly:false", async () => {
    mockFindMany.mockResolvedValue([
      account({ id: "acc-login", provider: "META_DIRECT", platformUserId: "ig-1" }),
    ]);
    const [acc] = await invoke();
    expect(acc.trackingOnly).toBe(false);
  });

  it("the same handle on a login row and a tracking row is ONE card: the login row", async () => {
    // Ids chosen so the id tie-break alone would pick the tracking row.
    mockFindMany.mockResolvedValue([
      account({ id: "a-handle", _count: { platformPosts: 4 } }),
      account({
        id: "z-login",
        provider: "META_DIRECT",
        platformUserId: "ig-1",
        username: "Maya.Posts",
        _count: { platformPosts: 2 },
      }),
    ]);
    const cards = await invoke();
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe("z-login");
    expect(cards[0].trackingOnly).toBe(false);
    // The roll-up still spans both rows.
    expect(cards[0].mediaCount).toBe(6);
  });
});

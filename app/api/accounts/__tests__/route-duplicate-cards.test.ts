/**
 * GET /api/accounts — two live ConnectedAccount rows for the same platform
 * + handle (Outstand + Post for Me) must render as ONE card, and that card
 * must be the usable credential. The composer selects against this list.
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
    platform: "INSTAGRAM",
    username: "quadtradewayz",
    platformUserId: "ig-1",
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
    provider: string;
    username: string;
    tokenExpired: boolean;
  }>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
});

describe("GET /api/accounts — duplicate live rows collapse to one card", () => {
  it("does not return two cards for the same platform + handle", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        id: "outstand",
        provider: "OUTSTAND",
        platformUserId: "out-1",
      }),
      baseAccount({
        id: "pfm",
        provider: "POST_FOR_ME",
        platformUserId: "pfm-1",
      }),
    ]);

    const accounts = await invoke();
    expect(accounts).toHaveLength(1);
  });

  it("keeps the usable Post for Me credential, not the retired Outstand row", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        id: "outstand",
        provider: "OUTSTAND",
        platformUserId: "out-1",
      }),
      baseAccount({
        id: "pfm",
        provider: "POST_FOR_ME",
        platformUserId: "pfm-1",
      }),
    ]);

    const [acc] = await invoke();
    expect(acc.id).toBe("pfm");
    expect(acc.provider).toBe("POST_FOR_ME");
    expect(acc.tokenExpired).toBe(false);
  });

  it("still keeps distinct handles as separate cards", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ id: "a", username: "alice" }),
      baseAccount({ id: "b", username: "bob" }),
    ]);

    const accounts = await invoke();
    expect(accounts.map((a) => a.id).sort()).toEqual(["a", "b"]);
  });
});

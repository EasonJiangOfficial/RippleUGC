/**
 * GET /api/accounts — partnerManaged is the CREATOR-FACING display flag for
 * a boosted handle (provider === "PARTNER"). accessToken is forbidden in the
 * select and the body: it is the safety predicate, not the display one
 * (docs/design/boosted-account-linking-plan.md §6).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS } from "@/lib/connected-account/forbidden-response-fields";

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
    username: "ripple_ig",
    platformUserId: "partner:ripple_ig",
    provider: "PARTNER",
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    proxyUrl: null,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    campaignId: "camp-boosted",
    campaign: { id: "camp-boosted", name: "Boosted", color: null },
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
  return (await res.json()) as Array<Record<string, unknown>>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
});

describe("GET /api/accounts — partnerManaged display flag", () => {
  it("marks provider PARTNER as partnerManaged:true", async () => {
    mockFindMany.mockResolvedValue([baseAccount()]);
    const [acc] = await invoke();
    expect(acc.partnerManaged).toBe(true);
    expect(acc.provider).toBe("PARTNER");
  });

  it("marks an OAuth POST_FOR_ME row as partnerManaged:false", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        provider: "POST_FOR_ME",
        platformUserId: "ig-oauth-1",
      }),
    ]);
    const [acc] = await invoke();
    expect(acc.partnerManaged).toBe(false);
  });

  it("marks a direct META row as partnerManaged:false", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        provider: "META_DIRECT",
        platformUserId: "ig-direct-1",
      }),
    ]);
    const [acc] = await invoke();
    expect(acc.partnerManaged).toBe(false);
  });

  it("never expires a PARTNER row — no token, no reconnect", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({
        needsReauthAt: new Date("2026-08-01T00:00:00Z"),
        tokenExpiresAt: new Date("2020-01-01T00:00:00Z"),
      }),
    ]);
    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(false);
    expect(acc.tokenExpiresInDays).toBeNull();
  });

  it("never selects accessToken — display uses provider, not the token", async () => {
    mockFindMany.mockResolvedValue([baseAccount()]);
    await invoke();
    const select = (mockFindMany.mock.calls[0][0] as { select: Record<string, unknown> })
      .select;
    expect(select.accessToken).toBeUndefined();
    expect(select.provider).toBe(true);
    expect(CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS).toContain("accessToken");
  });
});

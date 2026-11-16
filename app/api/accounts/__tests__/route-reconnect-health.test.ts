/**
 * GET /api/accounts — `tokenExpired` is the ONE reason a connection is shown
 * as needing a reconnect.
 *
 * There used to be a second field, `needsProviderReconnect`, meaning "stored
 * against an aggregator other than the one NON_ADMIN_PROVIDER names". #1396
 * made that predicate symmetric, which made it fire for every OUTSTAND row on
 * production — ten accounts that publish perfectly well, about to be told
 * their connections "cannot post any more". Publishing routes per-row on
 * ConnectedAccount.provider, never on the env var, so provider mismatch is
 * NOT breakage and the field is gone.
 *
 * These tests pin the replacement rule in both directions and, above all, that
 * NON_ADMIN_PROVIDER no longer changes any account's reported health.
 *
 * Mirrors the mocking shape of route-needs-reauth.test.ts in this directory.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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

const ENV = "NON_ADMIN_PROVIDER";
let originalEnv: string | undefined;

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
    provider: string;
    tokenExpired: boolean;
  }>;
}

beforeEach(() => {
  vi.clearAllMocks();
  originalEnv = process.env[ENV];
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
});

afterEach(() => {
  if (originalEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = originalEnv;
});

describe("GET /api/accounts — health does NOT depend on NON_ADMIN_PROVIDER", () => {
  for (const active of [undefined, "POST_FOR_ME", "OUTSTAND"]) {
    /**
     * OUTSTAND IS RETIRED (2026-08-20). This case used to expect `false`: an
     * unflagged OUTSTAND row was "healthy until proven otherwise". We no
     * longer publish through Outstand and its code is being removed, so the
     * row is dead and its owner needs to reconnect. What the ENV VAR cannot
     * do is still the point of this loop — the answer is `true` for all three
     * settings, decided by the stored provider, never by NON_ADMIN_PROVIDER.
     */
    it(`a retired OUTSTAND account is flagged with NON_ADMIN_PROVIDER=${active ?? "unset"}`, async () => {
      if (active === undefined) delete process.env[ENV];
      else process.env[ENV] = active;
      mockFindMany.mockResolvedValue([
        baseAccount({ provider: "OUTSTAND", needsReauthAt: null }),
      ]);
      const [acc] = await invoke();
      expect(acc.tokenExpired).toBe(true);
    });

    it(`a healthy POST_FOR_ME account is healthy with NON_ADMIN_PROVIDER=${active ?? "unset"}`, async () => {
      if (active === undefined) delete process.env[ENV];
      else process.env[ENV] = active;
      mockFindMany.mockResolvedValue([
        baseAccount({ provider: "POST_FOR_ME", needsReauthAt: null }),
      ]);
      const [acc] = await invoke();
      expect(acc.tokenExpired).toBe(false);
    });
  }

  it("never sends the retired needsProviderReconnect field", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({ id: "a1", provider: "OUTSTAND", username: "one" }),
      baseAccount({ id: "a2", provider: "POST_FOR_ME", username: "two" }),
    ]);
    for (const acc of await invoke()) {
      expect(acc).not.toHaveProperty("needsProviderReconnect");
    }
  });
});

describe("GET /api/accounts — an OBSERVED credential failure does flag it", () => {
  const dead = new Date("2026-08-19T00:00:00Z");

  it("flags a dead OUTSTAND account", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({ provider: "OUTSTAND", needsReauthAt: dead }),
    ]);
    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(true);
  });

  it("flags a dead POST_FOR_ME account", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({ provider: "POST_FOR_ME", needsReauthAt: dead }),
    ]);
    const [acc] = await invoke();
    expect(acc.tokenExpired).toBe(true);
  });

  it("decides per account, not per request", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({
        id: "dead",
        username: "deadacct",
        provider: "POST_FOR_ME",
        needsReauthAt: dead,
      }),
      baseAccount({
        id: "live",
        username: "liveacct",
        provider: "POST_FOR_ME",
        needsReauthAt: null,
      }),
    ]);
    const accounts = await invoke();
    expect(
      Object.fromEntries(accounts.map((a) => [a.id, a.tokenExpired])),
    ).toEqual({ dead: true, live: false });
  });

  /**
   * The creator-facing shape of the retirement: a user holding one OUTSTAND
   * row and one healthy POST_FOR_ME row gets exactly one flagged account, so
   * the banner names the right connection and the healthy one stays
   * selectable in the composer.
   */
  it("flags the retired row and leaves the live one alone in the same response", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({
        id: "outstand",
        username: "retired",
        provider: "OUTSTAND",
        needsReauthAt: null,
      }),
      baseAccount({
        id: "pfm",
        username: "live",
        provider: "POST_FOR_ME",
        needsReauthAt: null,
      }),
    ]);
    const accounts = await invoke();
    expect(
      Object.fromEntries(accounts.map((a) => [a.id, a.tokenExpired])),
    ).toEqual({ outstand: true, pfm: false });
  });

  it("leaves direct-provider accounts on their own expiry rule", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({ id: "a1", provider: "META_DIRECT" }),
      baseAccount({ id: "a2", provider: "TIKTOK_DIRECT" }),
      baseAccount({ id: "a3", provider: "YOUTUBE_DIRECT" }),
    ]);
    const accounts = await invoke();
    expect(accounts.every((a) => a.tokenExpired === false)).toBe(true);
  });
});

/**
 * GET /api/accounts — the `needsProviderReconnect` field that drives the
 * Post for Me -> Outstand "reconnect your accounts" notice.
 *
 * The load-bearing case is the first one: with `NON_ADMIN_PROVIDER` unset
 * (today's production state) EVERY account reports false, so the shell banner,
 * the accounts page and the campaign cards all stay silent. The field arms
 * itself only when the provider flips.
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
    needsProviderReconnect: boolean;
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

describe("GET /api/accounts — needsProviderReconnect before the cutover", () => {
  it("is false for every account when NON_ADMIN_PROVIDER is unset", async () => {
    delete process.env[ENV];
    mockFindMany.mockResolvedValue([
      baseAccount({ id: "a1", provider: "POST_FOR_ME" }),
      baseAccount({ id: "a2", provider: "META_DIRECT" }),
    ]);

    const accounts = await invoke();
    expect(accounts.map((a) => a.needsProviderReconnect)).toEqual([
      false,
      false,
    ]);
  });

  it("is false when NON_ADMIN_PROVIDER is explicitly POST_FOR_ME", async () => {
    process.env[ENV] = "POST_FOR_ME";
    mockFindMany.mockResolvedValue([baseAccount({ provider: "POST_FOR_ME" })]);

    const [acc] = await invoke();
    expect(acc.needsProviderReconnect).toBe(false);
  });
});

describe("GET /api/accounts — needsProviderReconnect after the cutover", () => {
  beforeEach(() => {
    process.env[ENV] = "OUTSTAND";
  });

  it("flags an account still stored against POST_FOR_ME", async () => {
    mockFindMany.mockResolvedValue([baseAccount({ provider: "POST_FOR_ME" })]);

    const [acc] = await invoke();
    expect(acc.needsProviderReconnect).toBe(true);
  });

  it("does not flag an account the creator has already reconnected", async () => {
    mockFindMany.mockResolvedValue([baseAccount({ provider: "OUTSTAND" })]);

    const [acc] = await invoke();
    expect(acc.needsProviderReconnect).toBe(false);
  });

  it("does not flag a reviewer's direct-provider account", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ id: "a1", provider: "META_DIRECT" }),
      baseAccount({ id: "a2", provider: "TIKTOK_DIRECT" }),
      baseAccount({ id: "a3", provider: "YOUTUBE_DIRECT" }),
    ]);

    const accounts = await invoke();
    expect(accounts.every((a) => a.needsProviderReconnect === false)).toBe(true);
  });

  it("decides per account, not per request", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ id: "stale", provider: "POST_FOR_ME" }),
      baseAccount({ id: "fresh", provider: "OUTSTAND" }),
    ]);

    const accounts = await invoke();
    expect(
      Object.fromEntries(
        accounts.map((a) => [a.id, a.needsProviderReconnect]),
      ),
    ).toEqual({ stale: true, fresh: false });
  });

  it("leaves tokenExpired untouched — the two reasons stay independent", async () => {
    mockFindMany.mockResolvedValue([
      baseAccount({ provider: "POST_FOR_ME", needsReauthAt: null }),
    ]);

    const [acc] = (await invoke()) as unknown as Array<{
      tokenExpired: boolean;
      needsProviderReconnect: boolean;
    }>;
    expect(acc.tokenExpired).toBe(false);
    expect(acc.needsProviderReconnect).toBe(true);
  });
});

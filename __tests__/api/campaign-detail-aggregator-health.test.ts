/**
 * GET /api/campaigns/[id] — the campaign detail cards must agree with
 * /api/accounts about which connections are dead.
 *
 * This route is the one that feeds the composer's target list, so an OUTSTAND
 * row served as `tokenExpired: false, needsProviderReconnect: false` is
 * precisely what kept a dead connection selectable. The two surfaces read the
 * same predicates (lib/accounts/token-expired.ts,
 * lib/accounts/provider-cutover.ts) — this file pins that they cannot drift.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const campaignFindFirstMock = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: vi.fn(async () => ({
    actingUserId: "creator-1",
    impersonating: false,
    scopeOrgId: null,
    error: null,
  })),
}));
vi.mock("@/lib/community/session-scope", () => ({
  sessionControlsCampaign: vi.fn(async () => true),
  connectedAccountScopeWhere: vi.fn(async () => ({})),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn(async () => null),
}));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findFirst: (args: unknown) => campaignFindFirstMock(args),
      findUnique: vi.fn(async () => null),
    },
    scheduledPost: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
    },
  },
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const ENV = "NON_ADMIN_PROVIDER";
const original = process.env[ENV];

const NOW = new Date();
const HOUR = 60 * 60 * 1000;

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: "acct-1",
    platform: "INSTAGRAM",
    username: "creator",
    platformUserId: "ig-1",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    createdAt: NOW,
    ...overrides,
  };
}

async function getAccounts(accounts: ReturnType<typeof account>[]) {
  campaignFindFirstMock.mockResolvedValue({
    id: "camp-1",
    userId: "creator-1",
    brandId: null,
    masterCampaignId: null,
    isMaster: false,
    name: "Campaign",
    logo: null,
    brand: null,
    paymentPerVideo: null,
    cpmRate: null,
    budgetCap: null,
    connectedAccounts: accounts,
    _count: { scheduledPosts: 0, connectedAccounts: accounts.length },
  });
  const res = await GET(
    new NextRequest("http://localhost/api/campaigns/camp-1"),
    { params: Promise.resolve({ id: "camp-1" }) },
  );
  const body = (await res.json()) as {
    connectedAccounts: Record<string, unknown>[];
  };
  return Object.fromEntries(
    body.connectedAccounts.map((a) => [a.id as string, a]),
  );
}

beforeEach(() => {
  campaignFindFirstMock.mockReset();
  process.env[ENV] = "POST_FOR_ME";
});

afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

describe("campaign detail — account health, NON_ADMIN_PROVIDER=POST_FOR_ME", () => {
  it("leaves healthy POST_FOR_ME rows unflagged (the 503-account guard)", async () => {
    const byId = await getAccounts([
      account({ id: "pfm-healthy", provider: "POST_FOR_ME" }),
    ]);
    expect(byId["pfm-healthy"].tokenExpired).toBe(false);
    expect(byId["pfm-healthy"].needsProviderReconnect).toBe(false);
  });

  it("reports a dead OUTSTAND row and asks for a reconnect", async () => {
    const byId = await getAccounts([
      account({
        id: "outstand-dead",
        provider: "OUTSTAND",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
      account({ id: "outstand-live", provider: "OUTSTAND" }),
    ]);
    expect(byId["outstand-dead"].tokenExpired).toBe(true);
    expect(byId["outstand-dead"].needsProviderReconnect).toBe(true);
    // Live but on a retired aggregator: credentials fine, still not publishable.
    expect(byId["outstand-live"].tokenExpired).toBe(false);
    expect(byId["outstand-live"].needsProviderReconnect).toBe(true);
  });

  it("never serializes the raw needsReauthAt timestamp", async () => {
    const byId = await getAccounts([
      account({
        id: "outstand-dead",
        provider: "OUTSTAND",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
    ]);
    expect("needsReauthAt" in byId["outstand-dead"]).toBe(false);
  });
});

describe("campaign detail — the mirror case, NON_ADMIN_PROVIDER=OUTSTAND", () => {
  beforeEach(() => {
    process.env[ENV] = "OUTSTAND";
  });

  it("flips which aggregator is asked to reconnect", async () => {
    const byId = await getAccounts([
      account({ id: "pfm", provider: "POST_FOR_ME" }),
      account({ id: "outstand", provider: "OUTSTAND" }),
    ]);
    expect(byId["pfm"].needsProviderReconnect).toBe(true);
    expect(byId["outstand"].needsProviderReconnect).toBe(false);
  });
});

describe("campaign detail — direct providers", () => {
  it("keeps real-expiry semantics and is never asked to reconnect", async () => {
    const byId = await getAccounts([
      account({
        id: "meta-expired",
        provider: "META_DIRECT",
        tokenExpiresAt: new Date(NOW.getTime() - HOUR),
      }),
      account({
        id: "meta-live",
        provider: "META_DIRECT",
        tokenExpiresAt: new Date(NOW.getTime() + 30 * 24 * HOUR),
      }),
    ]);
    expect(byId["meta-expired"].tokenExpired).toBe(true);
    expect(byId["meta-expired"].needsProviderReconnect).toBe(false);
    expect(byId["meta-live"].tokenExpired).toBe(false);
    expect(byId["meta-live"].needsProviderReconnect).toBe(false);
  });
});

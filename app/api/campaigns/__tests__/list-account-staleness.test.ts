/**
 * GET /api/campaigns is the composer's ONLY source of publishing targets, so
 * it has to tell the composer which of them can actually publish.
 *
 * It used to hand over `tokenExpiresAt` and nothing else. That column is NULL
 * on every aggregator row, so the composer's "expired tokens can't publish"
 * filter excluded nothing at all. `tokenExpired` is computed here,
 * server-side, from the raw needsReauthAt the client never sees.
 *
 * It also used to send `needsProviderReconnect` ("stored against a non-default
 * aggregator"), which made HEALTHY accounts unselectable purely because of an
 * env var. Removed 2026-08-20 — publishing routes per-row on
 * ConnectedAccount.provider, so those rows publish fine.
 *
 * Mocks lifted from list-logo.test.ts in this directory.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const campaignFindManyMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "user-1", error: null }),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(),
  incrementCampaignUsage: vi.fn(),
}));
vi.mock("@/lib/guards", () => ({ requireNonEmptyString: vi.fn() }));
vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: async () => null,
}));
vi.mock("@/lib/prisma", () => ({
  // swelloAccountMapping: the capability loaders query it for PARTNER rows (none mapped here).
  prisma: { campaign: { findMany: (a: unknown) => campaignFindManyMock(a) }, swelloAccountMapping: { findMany: async () => [] } },
}));

import { GET } from "../route";

const ENV = "NON_ADMIN_PROVIDER";
let originalEnv: string | undefined;

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "creator",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    needsReauthAt: null,
    ...overrides,
  };
}

function campaignWith(accounts: unknown[]) {
  return {
    id: "c-1",
    name: "Glow",
    color: null,
    logo: null,
    paymentPerVideo: null,
    connectedAccounts: accounts,
    brand: null,
  };
}

async function invoke() {
  const res = await GET(
    new NextRequest("http://localhost/api/campaigns", { method: "GET" }),
  );
  return (await res.json()) as Array<{
    connectedAccounts: Array<{
      id: string;
      tokenExpired: boolean;
      needsReauthAt?: unknown;
    }>;
  }>;
}
it.each([true, false])("fills the deal's Facebook default %s on partner Instagram rows only, without selecting credentials", async deal => {
  campaignFindManyMock.mockResolvedValue([{ ...campaignWith([
    account({ id: "ig-partner", provider: "PARTNER" }),
    account({ id: "ig-direct", provider: "META_DIRECT" }),
    account({ id: "tt-partner", platform: "TIKTOK", provider: "PARTNER" }),
  ]), boostedFacebookCrosspost: deal }]);
  const [campaign] = await invoke();
  expect(campaign.connectedAccounts.map(a => [a.id, (a as { boostedFacebookCrosspost?: unknown }).boostedFacebookCrosspost])).toEqual([
    ["ig-partner", deal], ["ig-direct", null], ["tt-partner", null],
  ]);
  const select = campaignFindManyMock.mock.calls[0][0].include.connectedAccounts.select;
  // The retired per-account column is no longer read; the deal row is the source of truth.
  expect(select.boostedFacebookCrosspost).toBeUndefined();
  expect(select.accessToken).toBeUndefined();
  expect(select.refreshToken).toBeUndefined();
});

beforeEach(() => {
  vi.clearAllMocks();
  originalEnv = process.env[ENV];
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: "user-1",
    error: null,
  });
});

afterEach(() => {
  if (originalEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = originalEnv;
});

describe("GET /api/campaigns — staleness the composer can filter on", () => {
  it("leaves a HEALTHY account on the LIVE aggregator selectable", async () => {
    // The #1396 regression, narrowed: flagging must never be decided by
    // NON_ADMIN_PROVIDER. A healthy POST_FOR_ME row stays selectable whatever
    // the env var says. (The OUTSTAND half of this case moved below — that
    // provider is now retired, so its rows ARE flagged, by the stored
    // provider and still not by the env var.)
    process.env[ENV] = "OUTSTAND";
    campaignFindManyMock.mockResolvedValue([
      campaignWith([
        account({ id: "pfm", provider: "POST_FOR_ME", needsReauthAt: null }),
      ]),
    ]);
    const [c] = await invoke();
    const byId = Object.fromEntries(c.connectedAccounts.map((a) => [a.id, a]));
    expect(byId.pfm.tokenExpired).toBe(false);
  });

  it("flags a RETIRED-provider account even with no observed failure", async () => {
    process.env[ENV] = "POST_FOR_ME";
    campaignFindManyMock.mockResolvedValue([
      campaignWith([
        account({ id: "outstand", provider: "OUTSTAND", needsReauthAt: null }),
        account({ id: "pfm", provider: "POST_FOR_ME", needsReauthAt: null }),
      ]),
    ]);
    const [c] = await invoke();
    const byId = Object.fromEntries(c.connectedAccounts.map((a) => [a.id, a]));
    expect(byId.outstand.tokenExpired).toBe(true);
    expect(byId.pfm.tokenExpired).toBe(false);
  });

  it("flags a DEAD account on either aggregator", async () => {
    delete process.env[ENV];
    campaignFindManyMock.mockResolvedValue([
      campaignWith([
        account({
          id: "outstand",
          provider: "OUTSTAND",
          needsReauthAt: new Date("2026-08-01"),
        }),
        account({
          id: "pfm",
          provider: "POST_FOR_ME",
          needsReauthAt: new Date("2026-08-01"),
        }),
      ]),
    ]);
    const [c] = await invoke();
    const byId = Object.fromEntries(c.connectedAccounts.map((a) => [a.id, a]));
    expect(byId.outstand.tokenExpired).toBe(true);
    expect(byId.pfm.tokenExpired).toBe(true);
  });

  it("never sends the retired needsProviderReconnect field", async () => {
    delete process.env[ENV];
    campaignFindManyMock.mockResolvedValue([
      campaignWith([account({ id: "a1" }), account({ id: "a2" })]),
    ]);
    const [c] = await invoke();
    for (const a of c.connectedAccounts) {
      expect(a).not.toHaveProperty("needsProviderReconnect");
    }
  });

  it("reports a dead Post for Me credential through tokenExpired", async () => {
    delete process.env[ENV];
    campaignFindManyMock.mockResolvedValue([
      campaignWith([
        account({ id: "dead", needsReauthAt: new Date("2026-08-01") }),
        account({ id: "live" }),
      ]),
    ]);
    const [c] = await invoke();
    const byId = Object.fromEntries(c.connectedAccounts.map((a) => [a.id, a]));
    expect(byId.dead.tokenExpired).toBe(true);
    expect(byId.live.tokenExpired).toBe(false);
  });

  it("does not leak the raw needsReauthAt timestamp to the client", async () => {
    delete process.env[ENV];
    campaignFindManyMock.mockResolvedValue([
      campaignWith([account({ needsReauthAt: new Date("2026-08-01") })]),
    ]);
    const [c] = await invoke();
    expect(c.connectedAccounts[0]).not.toHaveProperty("needsReauthAt");
  });

  it("selects needsReauthAt so tokenExpired is computable at all", async () => {
    delete process.env[ENV];
    campaignFindManyMock.mockResolvedValue([campaignWith([])]);
    await invoke();
    const arg = campaignFindManyMock.mock.calls[0][0];
    expect(arg.include.connectedAccounts.select.needsReauthAt).toBe(true);
  });
});

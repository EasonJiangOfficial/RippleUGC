/**
 * GET /api/campaigns is the composer's ONLY source of publishing targets, so
 * it has to tell the composer which of them can actually publish.
 *
 * It used to hand over `tokenExpiresAt` and nothing else. That column is NULL
 * on every Post for Me row, so the composer's "expired tokens can't publish"
 * filter excluded nothing at all. Both real staleness signals are computed
 * here, server-side, because the cutover reads NON_ADMIN_PROVIDER — env the
 * browser cannot see.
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
  prisma: { campaign: { findMany: (a: unknown) => campaignFindManyMock(a) } },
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
      needsProviderReconnect: boolean;
      needsReauthAt?: unknown;
    }>;
  }>;
}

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
  it("flags a Post for Me row once the cutover is active, NULL expiry and all", async () => {
    process.env[ENV] = "OUTSTAND";
    campaignFindManyMock.mockResolvedValue([
      campaignWith([
        account({ id: "dead", provider: "POST_FOR_ME" }),
        account({ id: "live", provider: "OUTSTAND" }),
      ]),
    ]);
    const [c] = await invoke();
    const byId = Object.fromEntries(c.connectedAccounts.map((a) => [a.id, a]));
    expect(byId.dead.needsProviderReconnect).toBe(true);
    expect(byId.live.needsProviderReconnect).toBe(false);
  });

  it("flags nothing before the cutover — today's production state", async () => {
    delete process.env[ENV];
    campaignFindManyMock.mockResolvedValue([
      campaignWith([account({ id: "a1" }), account({ id: "a2" })]),
    ]);
    const [c] = await invoke();
    expect(
      c.connectedAccounts.every((a) => a.needsProviderReconnect === false),
    ).toBe(true);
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

/**
 * GET /api/accounts — account health must be SYMMETRIC across both aggregators.
 *
 * The unit tests under lib/accounts/__tests__ pin the two predicates. This file
 * pins the WIRE, which is where the defect was actually visible: production
 * flipped `NON_ADMIN_PROVIDER` to Outstand and back to Post for Me, leaving 9
 * rows stored against OUTSTAND. The route served those rows as
 * `tokenExpired: false, needsProviderReconnect: false` — a green badge on a
 * dead connection that stayed selectable in the composer and failed only at
 * publish time.
 *
 * Cases that matter, worst-first:
 *   1. The 503 healthy POST_FOR_ME rows are NEVER told to reconnect. Flagging
 *      them would be a far bigger outage than the blind spot being closed.
 *   2. A dead OUTSTAND row (needsReauthAt stamped by the Outstand
 *      `account.token_expired` webhook) reports tokenExpired.
 *   3. A live OUTSTAND row is credential-HEALTHY yet still needs a reconnect,
 *      because it is stored against a retired aggregator. Two independent
 *      reasons an account cannot publish; the wire carries both.
 *   4. Flipping the env flips which aggregator is stale, in both directions.
 *   5. Direct-provider rows are untouched by the aggregator switch, and the raw
 *      `needsReauthAt` timestamp never reaches the client.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const findManyMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: vi.fn(async () => ({
    actingUserId: "creator-1",
    impersonating: false,
    scopeOrgId: null,
    error: null,
  })),
}));
vi.mock("@/lib/community/session-scope", () => ({
  connectedAccountScopeWhere: vi.fn(async () => ({})),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: (args: unknown) => findManyMock(args) },
  },
}));

import { GET } from "@/app/api/accounts/route";

const ENV = "NON_ADMIN_PROVIDER";
const original = process.env[ENV];

const NOW = new Date();
const HOUR = 60 * 60 * 1000;

/** A ConnectedAccount row shaped like the route's `select`. */
function row(overrides: Record<string, unknown> = {}) {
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
    proxyUrl: null,
    createdAt: NOW,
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

async function getAccounts(rows: ReturnType<typeof row>[]) {
  findManyMock.mockResolvedValue(rows);
  const res = await GET(new NextRequest("http://localhost/api/accounts"));
  return (await res.json()) as Record<string, unknown>[];
}

beforeEach(() => {
  findManyMock.mockReset();
  process.env[ENV] = "POST_FOR_ME";
});

afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

describe("NON_ADMIN_PROVIDER=POST_FOR_ME (today's production state)", () => {
  // THE REGRESSION GUARD — 503 live accounts sit on this branch.
  it("leaves healthy POST_FOR_ME rows unflagged and selectable", async () => {
    const [a] = await getAccounts([row({ provider: "POST_FOR_ME" })]);
    expect(a.tokenExpired).toBe(false);
    expect(a.needsProviderReconnect).toBe(false);
  });

  it("reports a dead OUTSTAND row as tokenExpired (the blind spot)", async () => {
    const [a] = await getAccounts([
      row({
        id: "outstand-dead",
        provider: "OUTSTAND",
        // The Outstand `account.token_expired` webhook stamps this; nothing
        // read it while the branch was keyed off `=== "POST_FOR_ME"`.
        needsReauthAt: new Date(NOW.getTime() - HOUR),
        tokenExpiresAt: null,
      }),
    ]);
    expect(a.tokenExpired).toBe(true);
  });

  it("keeps a live OUTSTAND row credential-healthy but marks it for reconnect", async () => {
    const [a] = await getAccounts([
      row({ id: "outstand-live", provider: "OUTSTAND" }),
    ]);
    expect(a.tokenExpired).toBe(false);
    expect(a.needsProviderReconnect).toBe(true);
  });

  it("does not resurrect the meaningless expiry column for an OUTSTAND row", async () => {
    // OUTSTAND writes tokenExpiresAt: null at connect time, exactly like PFM,
    // so a stale value on that column must not decide credential health.
    const [a] = await getAccounts([
      row({
        provider: "OUTSTAND",
        tokenExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
        needsReauthAt: null,
      }),
    ]);
    expect(a.tokenExpired).toBe(false);
  });

  it("separates the two aggregators inside ONE list response", async () => {
    const accounts = await getAccounts([
      row({ id: "pfm-healthy", provider: "POST_FOR_ME" }),
      row({
        id: "pfm-dead",
        provider: "POST_FOR_ME",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
      row({ id: "outstand-live", provider: "OUTSTAND" }),
      row({
        id: "outstand-dead",
        provider: "OUTSTAND",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
    ]);
    const byId = Object.fromEntries(accounts.map((a) => [a.id as string, a]));

    expect(byId["pfm-healthy"].tokenExpired).toBe(false);
    expect(byId["pfm-healthy"].needsProviderReconnect).toBe(false);
    expect(byId["pfm-dead"].tokenExpired).toBe(true);
    expect(byId["pfm-dead"].needsProviderReconnect).toBe(false);
    expect(byId["outstand-live"].tokenExpired).toBe(false);
    expect(byId["outstand-live"].needsProviderReconnect).toBe(true);
    expect(byId["outstand-dead"].tokenExpired).toBe(true);
    expect(byId["outstand-dead"].needsProviderReconnect).toBe(true);
  });
});

describe("the mirror case — NON_ADMIN_PROVIDER=OUTSTAND", () => {
  beforeEach(() => {
    process.env[ENV] = "OUTSTAND";
  });

  it("flips which aggregator is asked to reconnect", async () => {
    const accounts = await getAccounts([
      row({ id: "pfm", provider: "POST_FOR_ME" }),
      row({ id: "outstand", provider: "OUTSTAND" }),
    ]);
    const byId = Object.fromEntries(accounts.map((a) => [a.id as string, a]));
    expect(byId["pfm"].needsProviderReconnect).toBe(true);
    expect(byId["outstand"].needsProviderReconnect).toBe(false);
  });

  it("still reads needsReauthAt for BOTH aggregators", async () => {
    const accounts = await getAccounts([
      row({
        id: "pfm",
        provider: "POST_FOR_ME",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
      row({
        id: "outstand",
        provider: "OUTSTAND",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
    ]);
    for (const a of accounts) expect(a.tokenExpired).toBe(true);
  });
});

describe("direct providers are untouched by the aggregator switch", () => {
  it("keeps real-expiry semantics and never asks them to reconnect", async () => {
    const accounts = await getAccounts([
      row({
        id: "meta-expired",
        provider: "META_DIRECT",
        tokenExpiresAt: new Date(NOW.getTime() - HOUR),
      }),
      row({
        id: "meta-live",
        provider: "META_DIRECT",
        tokenExpiresAt: new Date(NOW.getTime() + 30 * 24 * HOUR),
      }),
      row({
        id: "tiktok-in-grace",
        provider: "TIKTOK_DIRECT",
        platform: "TIKTOK",
        // Inside the 24h grace window (one refresh cycle).
        tokenExpiresAt: new Date(NOW.getTime() - HOUR),
      }),
    ]);
    const byId = Object.fromEntries(accounts.map((a) => [a.id as string, a]));
    expect(byId["meta-expired"].tokenExpired).toBe(true);
    expect(byId["meta-live"].tokenExpired).toBe(false);
    expect(byId["tiktok-in-grace"].tokenExpired).toBe(false);
    for (const a of accounts) expect(a.needsProviderReconnect).toBe(false);
  });

  it("does not flag a row whose provider column is null", async () => {
    const [a] = await getAccounts([row({ provider: null })]);
    expect(a.needsProviderReconnect).toBe(false);
    expect(a.tokenExpired).toBe(false);
  });
});

describe("response contract", () => {
  it("never serializes the raw needsReauthAt timestamp for an OUTSTAND row", async () => {
    const [a] = await getAccounts([
      row({
        provider: "OUTSTAND",
        needsReauthAt: new Date(NOW.getTime() - HOUR),
      }),
    ]);
    expect(a.tokenExpired).toBe(true);
    expect("needsReauthAt" in a).toBe(false);
  });
});

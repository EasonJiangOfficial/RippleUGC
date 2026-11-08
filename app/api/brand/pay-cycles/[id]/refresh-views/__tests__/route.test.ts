/**
 * POST /api/brand/pay-cycles/[id]/refresh-views — brand-triggered, per-account
 * view refresh so a brand can pull current views right before snapshotting.
 *
 * Covers: 400 (missing accountId), 404 (foreign cycle), 404 + ACCOUNT_NOT_FOUND
 * (cross-tenant / disconnected account — NO sync fired), the BRAND-WIDE lens
 * (a replica-campaign account of the brand passes the guard — the old
 * `campaignId === payCycle.campaignId` guard could NEVER match because cycles
 * mint on the brand-owned MASTER campaign while accounts attach to creator-
 * owned REPLICAS, so the button 404'd 100% of the time in prod), happy path
 * (sync + freshest viewsSyncedAt returned), the 5/hour rate-limit gate, and
 * the error taxonomy (PFM 429 → 429 PROVIDER_RATE_LIMITED with Retry-After
 * passthrough; other sync errors → 500 SYNC_FAILED).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  prisma: {
    payCycle: { findUnique: vi.fn() },
    connectedAccount: { findFirst: vi.fn() },
    platformPost: { aggregate: vi.fn() },
  },
  syncPostsForAccount: vi.fn(),
  checkRateLimit: vi.fn(),
  ensureFreshAccountToken: vi.fn(),
}));

vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: mocks.requireBrandSession }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: mocks.syncPostsForAccount }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: mocks.ensureFreshAccountToken }));

import { POST } from "../route";

const BRAND_ID = "brand-1";
const CYCLE_ID = "cycle-1";
const CAMPAIGN_ID = "camp-1";
const ACCOUNT_ID = "acc-1";
const SYNCED_AT = new Date("2026-07-10T15:00:00.000Z");

function req(body?: unknown) {
  return new NextRequest(
    `http://localhost/api/brand/pay-cycles/${CYCLE_ID}/refresh-views`,
    {
      method: "POST",
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    },
  );
}
function params(id = CYCLE_ID) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({ brandId: BRAND_ID, error: null });
  mocks.prisma.payCycle.findUnique.mockResolvedValue({
    brandId: BRAND_ID,
    campaignId: CAMPAIGN_ID,
  });
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue({
    id: ACCOUNT_ID,
    userId: "creator-1",
    provider: "POST_FOR_ME",
    platform: "INSTAGRAM",
  });
  mocks.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 4, retryAfterSec: 0 });
  mocks.ensureFreshAccountToken.mockImplementation(async (a: unknown) => a);
  mocks.syncPostsForAccount.mockResolvedValue({ synced: 7, errors: 0 });
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _max: { viewsSyncedAt: SYNCED_AT },
  });
});

describe("POST refresh-views — validation & authz", () => {
  it("401 when unauthenticated (requireBrandSession error passthrough)", async () => {
    const err = new Response("nope", { status: 401 });
    mocks.requireBrandSession.mockResolvedValue({ brandId: null, error: err });
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(401);
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
  });

  it("400 when accountId is missing", async () => {
    const res = await POST(req({}), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.connectedAccount.findFirst).not.toHaveBeenCalled();
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
  });

  it("404 for a foreign/unknown cycle — no sync", async () => {
    mocks.prisma.payCycle.findUnique.mockResolvedValue({ brandId: "brand-2" });
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(404);
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
  });

  it("404 ACCOUNT_NOT_FOUND for a cross-tenant / out-of-lens account and fires NO sync", async () => {
    // The lens query returns nothing for another brand's / a personal account.
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await POST(req({ accountId: "foreign-acc" }), params());
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("ACCOUNT_NOT_FOUND");
    // The lens is enforced in the query, scoped BRAND-WIDE exactly like the
    // roster route that supplied the id (`campaign: { brandId }`), never to the
    // cycle's own campaignId (cycles mint on the master campaign; accounts
    // attach to replicas — a campaignId equality guard can never match).
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "foreign-acc",
          campaign: { brandId: BRAND_ID },
          disconnectedAt: null,
        },
      }),
    );
    expect(mocks.ensureFreshAccountToken).not.toHaveBeenCalled();
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
  });

  it("404 ACCOUNT_NOT_FOUND for a disconnected account (disconnectedAt: null is part of the lens) — no sync", async () => {
    // A soft-disconnected account is excluded by the query's
    // `disconnectedAt: null` clause → findFirst returns nothing → 404.
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await POST(req({ accountId: "disconnected-acc" }), params());
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("ACCOUNT_NOT_FOUND");
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ disconnectedAt: null }),
      }),
    );
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
  });

  it("PASSES the guard for an account on a creator-owned REPLICA campaign of the brand (the real prod shape)", async () => {
    // Root-cause regression (#773 → 100% 404s in prod): the roster lists
    // accounts brand-wide (`campaign: { brandId }`), but the old guard
    // required `campaignId === payCycle.campaignId`. Cycles mint ONLY on the
    // brand-owned MASTER campaign while creator accounts attach ONLY to
    // creator-owned REPLICA campaigns, so the two could never be equal and
    // every roster-supplied id 404'd. The widened brand-lens guard must let
    // a replica-campaign account through to the sync.
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue({
      id: ACCOUNT_ID,
      userId: "creator-1",
      campaignId: "replica-camp-9", // ≠ CAMPAIGN_ID (the cycle's master campaign)
      provider: "POST_FOR_ME",
      platform: "INSTAGRAM",
    });
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: ACCOUNT_ID,
          campaign: { brandId: BRAND_ID },
          disconnectedAt: null,
        },
      }),
    );
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(1);
    expect((await res.json()).updatedPosts).toBe(7);
  });
});

describe("POST refresh-views — rate limit & happy path", () => {
  it("429 when the per-account limit is exceeded, and does NOT sync", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 1800 });
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("1800");
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
    // Keyed per account, 5/hour, and FAIL-CLOSED (Security #3): a Redis outage
    // denies rather than allowing unbounded paid provider spend.
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      `brand-refresh-views:${ACCOUNT_ID}`,
      { maxRequests: 5, windowSec: 3600, failClosed: true },
    );
  });

  it("in-lens account: refreshes token, syncs ONE account, returns updatedPosts + viewsSyncedAt", async () => {
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(200);
    expect(mocks.ensureFreshAccountToken).toHaveBeenCalledTimes(1);
    expect(mocks.syncPostsForAccount).toHaveBeenCalledTimes(1);
    // Close-time sync can still backfill older posts in the pay cycle.
    expect(mocks.syncPostsForAccount.mock.calls[0][1]).not.toHaveProperty("orgRefreshAt");
    expect(mocks.syncPostsForAccount.mock.calls[0][1]).not.toHaveProperty("postedSince");
    // Freshest stamp scoped to THIS account only.
    expect(mocks.prisma.platformPost.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { connectedAccountId: ACCOUNT_ID },
        _max: { viewsSyncedAt: true },
      }),
    );
    const body = await res.json();
    expect(body.updatedPosts).toBe(7);
    expect(body.viewsSyncedAt).toBe(SYNCED_AT.toISOString());
  });

  it("returns null viewsSyncedAt when the account has no stamped posts yet", async () => {
    mocks.prisma.platformPost.aggregate.mockResolvedValue({ _max: { viewsSyncedAt: null } });
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    const body = await res.json();
    expect(body.viewsSyncedAt).toBeNull();
    expect(body.updatedPosts).toBe(7);
  });

  it("500 SYNC_FAILED (not a crash) when the provider sync throws a non-429", async () => {
    mocks.syncPostsForAccount.mockRejectedValue(new Error("provider down"));
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("SYNC_FAILED");
  });
});

describe("POST refresh-views — provider rate-limit taxonomy", () => {
  /** A real-shaped axios error (isAxiosError must accept it — the route runs
   * the REAL isPfm429, not a mock). */
  function axios429(retryAfter?: string) {
    return Object.assign(new Error("HTTP 429"), {
      isAxiosError: true as const,
      name: "AxiosError",
      response: {
        status: 429,
        headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
        data: {},
      },
      toJSON: () => ({}),
    });
  }

  it("429 PROVIDER_RATE_LIMITED when the sync dies on a PFM 429 — machine-readable, not a generic 500", async () => {
    mocks.syncPostsForAccount.mockRejectedValue(axios429());
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.code).toBe("PROVIDER_RATE_LIMITED");
    expect(typeof body.error).toBe("string");
    // No upstream Retry-After → none fabricated.
    expect(res.headers.get("Retry-After")).toBeNull();
  });

  it("passes the upstream Retry-After through (delta-seconds) when PFM supplied one", async () => {
    mocks.syncPostsForAccount.mockRejectedValue(axios429("17"));
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("PROVIDER_RATE_LIMITED");
    expect(res.headers.get("Retry-After")).toBe("17");
  });

  it("a non-axios 429-ish error is NOT misclassified as provider rate-limiting", async () => {
    mocks.syncPostsForAccount.mockRejectedValue(new Error("429 somewhere in text"));
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("SYNC_FAILED");
  });
});

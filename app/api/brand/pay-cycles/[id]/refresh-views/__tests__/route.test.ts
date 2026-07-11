/**
 * POST /api/brand/pay-cycles/[id]/refresh-views — brand-triggered, per-account
 * view refresh so a brand can pull current views right before snapshotting.
 *
 * Covers: 400 (missing accountId), 404 (foreign cycle), 404 (cross-tenant /
 * out-of-lens account — NO sync fired), happy path (sync + freshest
 * viewsSyncedAt returned), and the 5/hour rate-limit gate.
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

  it("404 for a cross-tenant / out-of-lens account and fires NO sync", async () => {
    // The lens query returns nothing for another brand's / a personal account.
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await POST(req({ accountId: "foreign-acc" }), params());
    expect(res.status).toBe(404);
    // The lens is enforced in the query and scoped to the CYCLE's own campaign
    // (not brand-wide): campaignId === the path cycle's campaign, connected.
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "foreign-acc",
          campaignId: CAMPAIGN_ID,
          disconnectedAt: null,
        },
      }),
    );
    expect(mocks.ensureFreshAccountToken).not.toHaveBeenCalled();
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
  });

  it("404 for an account on a DIFFERENT campaign of the SAME brand (Security #4 — cycle-campaign scope)", async () => {
    // The cycle belongs to camp-1; an account that lives on camp-2 (same brand)
    // must not be refreshable through THIS cycle's route. The scoped lens query
    // returns nothing for it → 404, no sync.
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await POST(req({ accountId: "other-campaign-acc" }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "other-campaign-acc",
          campaignId: CAMPAIGN_ID,
          disconnectedAt: null,
        },
      }),
    );
    expect(mocks.syncPostsForAccount).not.toHaveBeenCalled();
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

  it("500 (not a crash) when the provider sync throws", async () => {
    mocks.syncPostsForAccount.mockRejectedValue(new Error("provider down"));
    const res = await POST(req({ accountId: ACCOUNT_ID }), params());
    expect(res.status).toBe(500);
  });
});

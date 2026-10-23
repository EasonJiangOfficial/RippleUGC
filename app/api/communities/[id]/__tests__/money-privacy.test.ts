/**
 * Money-privacy tests for the MEMBER-FACING community route GET /api/communities/[id].
 *
 * The member-facing path must NEVER expose money: no earnings, no payouts, no
 * pay-rate snapshots, no `Payment`/`Decimal` reads. This is the hard boundary
 * that separates the leader dashboard (which DOES surface read-only earnings
 * METRICS — see app/api/community/dashboard) from what a peer creator can see.
 *
 * These tests run the REAL member-facing aggregation (`../aggregate`:
 * `aggregateMembers`, `buildLeaderboard`, `getCommunityMemberIds`) so the
 * privacy guarantee is exercised end-to-end, not just type-checked. Only the
 * `@/lib/community` barrel (auth/acting-user/constants the route imports) and
 * prisma are mocked. We deliberately seed pay-snapshot columns on the underlying
 * PlatformPost rows and assert NONE of them surface in the response, AND that no
 * money-reading prisma model is ever touched on this path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock the @/lib/community barrel the route imports from ───────────────────
// (resolveActingUserId + COMMUNITY_ORG_TYPE). The real `../aggregate` is NOT
// mocked — it reads through the mocked prisma below.
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
  COMMUNITY_ORG_TYPE: "COMMUNITY",
}));

// ── Mock Prisma. `payment` is present so we can ASSERT it is never read on the
//    member-facing path (a money leak would have to touch it). ────────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn(), findUnique: vi.fn() },
  user: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  // The member rollup aggregates IN POSTGRES now (one row per member) rather
  // than loading every ScheduledPost + its targets. `scheduledPost.findMany`
  // stays above so the tests can assert it is no longer reached.
  $queryRaw: vi.fn(),
  campaign: { findMany: vi.fn(), findUnique: vi.fn() },
  platformPost: { findMany: vi.fn() },
  postTarget: { findMany: vi.fn() },
  payment: { groupBy: vi.fn(), findMany: vi.fn(), aggregate: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/communities/[id]/route";

// ─────────────────────────────── helpers ──────────────────────────────────

const CAMPAIGN_ID = "community-campaign-1";
const COMMUNITY_ID = "community-1";
const CALLER_ID = "caller-creator";

function req(window?: string): NextRequest {
  const qs = window ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/communities/${CAMPAIGN_ID}${qs}`);
}

function ctx() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

/** Money key names that must NEVER appear anywhere in the serialized response. */
const MONEY_KEYS = [
  "totalEarnings",
  "earnings",
  "earningsAccrued",
  "pay",
  "paymentPerVideo",
  "paymentPerVideoSnapshot",
  "payout",
  "payouts",
  "amount",
  "amountPaid",
  "revenue",
  "balance",
];

/** Recursively assert no money-shaped key exists anywhere in a JSON value. */
function assertNoMoneyKeys(value: unknown, path = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoMoneyKeys(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      for (const money of MONEY_KEYS) {
        expect(
          lower.includes(money.toLowerCase()),
          `money-shaped key "${key}" leaked at ${path}`,
        ).toBe(false);
      }
      assertNoMoneyKeys(v, `${path}.${key}`);
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();

  // Caller is an authenticated, non-impersonating creator.
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: CALLER_ID,
    impersonating: false,
    error: null,
  });

  // The clicked campaign resolves to a COMMUNITY org.
  mockPrisma.campaign.findUnique.mockResolvedValue({
    brandId: COMMUNITY_ID,
    brand: {
      id: COMMUNITY_ID,
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
      name: null,
    },
  });

  // Caller is a member of the community.
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });

  // Community members (the caller + two peers).
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: CALLER_ID },
    { creatorId: "peer-a" },
    { creatorId: "peer-b" },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: CALLER_ID, name: "Caller", image: null },
    { id: "peer-a", name: "Peer A", image: null },
    { id: "peer-b", name: "Peer B", image: null },
  ]);

  // Published activity, already grouped by member — the same numbers the old
  // row-loading fixture produced (1 video / 8,000 views and 1 / 2,000).
  // Postgres returns COUNT/SUM as bigint, so the fake does too.
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.$queryRaw.mockResolvedValue([
    { userId: "peer-a", videoCount: BigInt(1), totalViews: BigInt(8_000) },
    { userId: "peer-b", videoCount: BigInt(1), totalViews: BigInt(2_000) },
  ]);

  // Campaigns/brands per member.
  mockPrisma.campaign.findMany.mockResolvedValue([
    {
      userId: "peer-a",
      name: "Summer Drop",
      brandId: "brand-x",
      brand: { brandName: "BrandX" },
    },
  ]);

  // PlatformPost rows DO carry pay-snapshot columns in the DB — the member path
  // must simply never read or surface them. (Most member-path queries don't
  // select these, but seed them so a regression that started reading them would
  // still be caught by assertNoMoneyKeys.)
  mockPrisma.platformPost.findMany.mockResolvedValue([
    {
      viewCount: 8_000,
      paymentPerVideoSnapshot: 500,
      connectedAccount: { userId: "peer-a" },
      unifiedVideoLink: null,
    },
  ]);
});

describe("GET /api/communities/[id] · money privacy", () => {
  it("returns 200 with peer + leaderboard data but ZERO money keys", async () => {
    const res = await GET(req(), ctx());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.communityName).toBe("Creator Catalyst");
    // Real aggregation ran — peers/leaderboard are populated.
    expect(body.members.length).toBeGreaterThan(0);
    expect(body.leaderboard.length).toBeGreaterThan(0);

    // The hard boundary: nothing money-shaped anywhere in the payload.
    assertNoMoneyKeys(body);
  });

  it("each member row carries only the money-free CommunityMemberRow fields", async () => {
    const res = await GET(req(), ctx());
    const body = await res.json();

    const allowed = new Set([
      "creatorId",
      "name",
      "image",
      "totalViews",
      "videoCount",
      "brandCount",
      "brands",
      "campaigns",
      "campaignCount",
    ]);
    for (const member of body.members) {
      for (const key of Object.keys(member)) {
        expect(allowed.has(key), `unexpected member field "${key}"`).toBe(true);
      }
      expect(member).not.toHaveProperty("totalEarnings");
    }
    // Leaderboard entries are likewise money-free.
    for (const entry of body.leaderboard) {
      expect(entry).not.toHaveProperty("earnings");
      expect(entry).not.toHaveProperty("totalEarnings");
    }
  });

  it("never reads the Payment model on the member-facing path", async () => {
    await GET(req(), ctx());

    expect(mockPrisma.payment.groupBy).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.aggregate).not.toHaveBeenCalled();
  });

  it("never reads pay-snapshot columns: no platformPost query selects earnings fields", async () => {
    await GET(req(), ctx());

    // Whatever PlatformPost reads the member path makes, none may select the
    // pay-rate snapshot columns (that would be the seam a money leak slips
    // through). The member aggregation reads views via ScheduledPost targets and
    // does not select pay snapshots.
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const select = call[0]?.select ?? {};
      expect(select).not.toHaveProperty("paymentPerVideoSnapshot");
      expect(select).not.toHaveProperty("basePayMinViewsSnapshot");
      expect(select).not.toHaveProperty("viewBonusesSnapshot");
    }
  });

  it("excludes the caller from the peer list (privacy of self-view aside)", async () => {
    const res = await GET(req(), ctx());
    const body = await res.json();
    expect(
      body.members.some((m: { creatorId: string }) => m.creatorId === CALLER_ID),
    ).toBe(false);
    // Money-free even in the windowed leaderboard path.
    const windowed = await GET(req("7d"), ctx());
    assertNoMoneyKeys(await windowed.json());
  });

  it("propagates a 403 when the caller is not a member (no money probing)", async () => {
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(req(), ctx());
    expect(res.status).toBe(403);
    expect(mockPrisma.payment.groupBy).not.toHaveBeenCalled();
  });

  it("404s a non-community campaign without reading members or money", async () => {
    mockPrisma.campaign.findUnique.mockResolvedValue({
      brandId: "brand-x",
      brand: { id: "brand-x", orgType: "BRAND", brandName: "BrandX", name: null },
    });
    const res = await GET(req(), ctx());
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.groupBy).not.toHaveBeenCalled();
  });
});

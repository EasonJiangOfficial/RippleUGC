/**
 * GET /api/dashboard — `recentPosts` must not carry the raw review-link token.
 *
 * Same defect class as the planner list (see
 * app/api/posts/__tests__/review-link-token-leak.test.ts): the recent-posts
 * fetch uses `include:` — the FULL ScheduledPost row — and the mapper returns
 * `{ ...post }`, so `reviewPublicId` rides along. Inert while the column was
 * null everywhere; a live capability broadcast now that attach auto-mints.
 *
 * This endpoint is loaded on every dashboard visit and, like the planner list,
 * runs under `resolveActingUserId` — so an org leader "viewing as" member M
 * receives M's live approve-capable tokens, a party the token model never
 * intended to hand a capability to.
 *
 * Prisma is mocked; the assertion is the SERIALIZED response, taken from the
 * real route handler.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  getSiteSettings: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mocks.getSiteSettings(),
}));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/matching/hash", () => ({ generateHashes: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (k: string) => `https://public/${k}` }));
vi.mock("@/lib/refresh-cap", () => ({ claimDailyRefresh: vi.fn() }));

import { GET } from "@/app/api/dashboard/route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const ORG_A = "brand-A";
const LIVE_TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

function req() {
  return new NextRequest("http://localhost/api/dashboard");
}

/** A recent-post row as `include:` (no `select`) returns it — link columns and all. */
function recentRowWithLiveLink() {
  return {
    id: "sp-A",
    userId: MEMBER,
    campaignId: "campA",
    status: "PENDING_APPROVAL",
    videoId: "vid-1",
    autoFeedbackOverride: null,
    reviewPublicId: LIVE_TOKEN,
    reviewLinkCreatedAt: new Date("2026-07-20T00:00:00.000Z"),
    reviewLinkExpiresAt: new Date("2026-08-20T00:00:00.000Z"),
    reviewLinkRevokedAt: null,
    reviewLinkVideoId: "vid-1",
    campaign: { id: "campA", name: "Brand A Program", color: "#111" },
    video: { id: "vid-1", filename: "cut.mp4", thumbnailPath: "t.jpg" },
    targets: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: LEADER, error: null });
  mocks.getSiteSettings.mockResolvedValue({
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 0,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "FREE",
    adminRole: null,
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([recentRowWithLiveLink()]);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 0, likeCount: 0, commentCount: 0 },
    _count: 0,
  });
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/dashboard — recentPosts never serializes the raw token", () => {
  it("strips the bearer token on a SELF session", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recentPosts: Array<Record<string, unknown>>;
    };

    expect(body.recentPosts).toHaveLength(1);
    expect(body.recentPosts[0].id).toBe("sp-A");
    expect(body.recentPosts[0].reviewPublicId).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain(LIVE_TOKEN);
  });

  it("strips the bearer token under VIEW-AS, and blanks every raw link column by key", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: LEADER,
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });
    // Under impersonation the route resolves the in-scope campaign id set;
    // campA belongs to the bound org, so the row stays visible and the token
    // strip — not the tenant filter — is what this asserts. The three campaign
    // queries are distinguished by their `select` exactly as the existing
    // impersonation-scope suite does, so the route runs its real code path
    // instead of 500ing on a shape mismatch.
    mocks.prisma.campaign.findMany.mockImplementation(
      (args: { where?: { id?: { in?: string[] } }; select?: Record<string, unknown> }) => {
        const sel = args?.select ?? {};
        if ("paymentPerVideo" in sel) return Promise.resolve([]);
        if ("connectedAccounts" in sel) return Promise.resolve([]);
        const inIds = args?.where?.id?.in;
        const tenantRows = [
          { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
        ];
        return Promise.resolve(
          inIds ? tenantRows.filter((c) => inIds.includes(c.id)) : tenantRows,
        );
      },
    );

    const res = await GET(req());
    const body = (await res.json()) as {
      recentPosts: Array<Record<string, unknown>>;
    };

    expect(body.recentPosts).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain(LIVE_TOKEN);
    for (const key of [
      "reviewPublicId",
      "reviewLinkCreatedAt",
      "reviewLinkExpiresAt",
      "reviewLinkRevokedAt",
      "reviewLinkVideoId",
    ]) {
      expect(Object.keys(body.recentPosts[0])).not.toContain(key);
    }
  });
});

/**
 * GET /api/accounts — impersonated reads must use the creator id, not the leader.
 *
 * Community View-as lands on /dashboard. The accounts list (and the grey
 * "Connect Instagram" empty state) previously queried requireSession().userId
 * (the leader). This pins the acting id + community personal-account admit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  connectedAccountScopeWhere: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/community/session-scope", () => ({
  connectedAccountScopeWhere: (org: string, user: string) =>
    mocks.connectedAccountScopeWhere(org, user),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: (...a: unknown[]) => mocks.findMany(...a),
    },
    platformPost: {
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(mocks.findMany)(a),
    },
  },
}));

import { GET } from "@/app/api/accounts/route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const COMMUNITY = "community-1";

function req() {
  return new NextRequest("http://localhost/api/accounts");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: LEADER, error: null });
  mocks.findMany.mockResolvedValue([]);
  mocks.connectedAccountScopeWhere.mockResolvedValue({
    userId: MEMBER,
    OR: [{ campaignId: null }],
  });
});

describe("GET /api/accounts — impersonation uses the creator id", () => {
  it("queries the impersonated creator, never the leader", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: LEADER,
      scopeOrgId: COMMUNITY,
      impersonating: true,
      error: null,
    });
    mocks.findMany.mockResolvedValue([
      {
        id: "acc-ig",
        platform: "INSTAGRAM",
        username: "spencer",
        platformUserId: "ig-1",
        provider: "POST_FOR_ME",
        tokenExpiresAt: null,
        needsReauthAt: null,
        cookieLinkedAt: null,
        cookieExpiresAt: null,
        autoWarmup: false,
        proxyUrl: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        campaignId: null,
        campaign: null,
        displayName: "Spencer",
        profilePictureUrl: null,
        followersCount: 10,
        followsCount: 1,
        mediaCount: 4,
        biography: null,
        website: null,
        profileSyncedAt: null,
        fbPageName: null,
        _count: { platformPosts: 4 },
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].username).toBe("spencer");

    expect(mocks.resolveActingUserId).toHaveBeenCalledWith(LEADER);
    expect(mocks.connectedAccountScopeWhere).toHaveBeenCalledWith(
      COMMUNITY,
      MEMBER,
    );
    const where = mocks.findMany.mock.calls[0][0].where;
    expect(where.userId).toBe(MEMBER);
    expect(where.userId).not.toBe(LEADER);
  });

  it("self-session stays on the session user and skips tenant scope", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    await GET(req());
    expect(mocks.connectedAccountScopeWhere).not.toHaveBeenCalled();
    expect(mocks.findMany.mock.calls[0][0].where.userId).toBe(MEMBER);
  });
});

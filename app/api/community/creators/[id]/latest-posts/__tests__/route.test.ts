/**
 * Tests for GET /api/community/creators/[id]/latest-posts — the per-member
 * "Latest posts" block on the community leader's creator-detail page.
 *
 * Covers:
 *  - 401/403 propagates from requireCommunityLeader without any roster/
 *    aggregate call.
 *  - 403 (IDOR guard) when the requested creator is not a CURRENT member of
 *    THIS leader's community — no aggregate call, no existence leak.
 *  - the aggregate is scoped to exactly ONE member (memberIds === [id]) with
 *    NO scopeBrandId and NO accountWhere (community lens — every account
 *    across all the member's campaigns, mirroring GET
 *    /api/community/creators/[id]'s own connectedAccount scope).
 *  - pagination (offset/limit) parses + clamps identically to the sibling
 *    /api/community/latest-posts route.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

const mockGetCommunityMemberIds = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/community/dashboard/aggregate", () => ({
  getCommunityMemberIds: (id: string) => mockGetCommunityMemberIds(id),
}));

const mockAggregateLatestPosts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/dashboard/latest-posts", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/community/dashboard/latest-posts")
  >("@/lib/community/dashboard/latest-posts");
  return {
    ...actual,
    aggregateLatestPosts: mockAggregateLatestPosts,
  };
});

import { GET } from "@/app/api/community/creators/[id]/latest-posts/route";

const COMMUNITY_ID = "community-1";
const CREATOR_ID = "member-1";

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function req(query = "") {
  return new NextRequest(
    `http://localhost/api/community/creators/${CREATOR_ID}/latest-posts${query}`,
  );
}

const leaderOk = {
  userId: COMMUNITY_ID,
  communityId: COMMUNITY_ID,
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  opportunitiesEnabled: false,
  error: null,
};

const emptyPage = { posts: [], nextOffset: null, total: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  mockGetCommunityMemberIds.mockResolvedValue([CREATOR_ID]);
  mockAggregateLatestPosts.mockResolvedValue(emptyPage);
});

describe("GET /api/community/creators/[id]/latest-posts · auth", () => {
  it("propagates the guard's error and never touches the roster/aggregate", async () => {
    const forbidden = new Response(JSON.stringify({ error: "x" }), {
      status: 403,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      opportunitiesEnabled: false,
      error: forbidden,
    });
    const res = await GET(req(), params());
    expect(res).toBe(forbidden);
    expect(mockGetCommunityMemberIds).not.toHaveBeenCalled();
    expect(mockAggregateLatestPosts).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators/[id]/latest-posts · tenancy (403, IDOR)", () => {
  it("403s when the creator is not a member of the leader's community — no aggregate call, no leak", async () => {
    mockGetCommunityMemberIds.mockResolvedValue(["someone-else"]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/not a member/i);
    expect(mockAggregateLatestPosts).not.toHaveBeenCalled();
  });

  it("resolves the roster for THIS leader's community", async () => {
    await GET(req(), params());
    expect(mockGetCommunityMemberIds).toHaveBeenCalledWith(COMMUNITY_ID);
  });
});

describe("GET /api/community/creators/[id]/latest-posts · scope", () => {
  it("scopes the aggregate to exactly ONE member, never the whole roster", async () => {
    await GET(req(), params());
    expect(mockAggregateLatestPosts).toHaveBeenCalledTimes(1);
    const [memberIds] = mockAggregateLatestPosts.mock.calls[0];
    expect(memberIds).toEqual([CREATOR_ID]);
  });

  it("passes NO scopeBrandId and the shared community accountWhere (no campaign predicate)", async () => {
    await GET(req(), params());
    const call = mockAggregateLatestPosts.mock.calls[0];
    expect(call[2]).toBeUndefined();
    // Community lens spans every campaign AND accounts with none — the SAME
    // shared builder GET /api/community/creators/[id] uses, so the feed can
    // never disagree with the stat strip above it.
    expect(call[3]).toEqual({
      userId: CREATOR_ID,
      disconnectedAt: null,
    });
  });

  it("returns the aggregate's page verbatim", async () => {
    const page = { posts: [{ postId: "p1" }], nextOffset: 5, total: 6 };
    mockAggregateLatestPosts.mockResolvedValue(page);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body).toEqual(page);
  });
});

describe("GET /api/community/creators/[id]/latest-posts · pagination", () => {
  it("forwards offset/limit through to the aggregate query", async () => {
    await GET(req("?offset=10&limit=5"), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query).toEqual({ offset: 10, limit: 5 });
  });

  it("negative/NaN offset clamps to 0; bad limit falls back to the default (10)", async () => {
    await GET(req("?offset=-5&limit=abc"), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query).toEqual({ offset: 0, limit: 10 });
  });

  it("clamps an over-large limit to the max (48)", async () => {
    await GET(req("?limit=9999"), params());
    const [, query] = mockAggregateLatestPosts.mock.calls[0];
    expect(query.limit).toBe(48);
  });
});

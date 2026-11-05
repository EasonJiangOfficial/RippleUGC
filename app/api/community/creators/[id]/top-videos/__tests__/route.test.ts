/**
 * Tests for GET /api/community/creators/[id]/top-videos — the per-member
 * "Top videos" card on the community leader's creator-detail page.
 *
 * Covers:
 *  - 401/403 propagates from requireCommunityLeader without any roster/
 *    aggregate call.
 *  - 403 (IDOR guard) when the requested creator is not a CURRENT member of
 *    THIS leader's community — no aggregate call, no existence leak.
 *  - the aggregate is scoped to exactly ONE member with the SHARED community
 *    display lens (orgVisibleAccountWhere), which — unlike a bare
 *    `campaignId: { not: null }` predicate — must NOT exclude the member's
 *    unattached accounts. Its twin, latest-posts, uses the same lens; a
 *    member whose only account has no campaign must still see their videos.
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

const mockResolveCreatorTimeZone = vi.hoisted(() => vi.fn());
vi.mock("@/lib/org/daily-target-calendar", () => ({
  resolveCreatorTimeZone: mockResolveCreatorTimeZone,
}));

const mockAggregateTopVideos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/dashboard/content", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/community/dashboard/content")
  >("@/lib/community/dashboard/content");
  return {
    ...actual,
    aggregateTopVideos: mockAggregateTopVideos,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: vi.fn().mockResolvedValue({
        name: "Creator One",
        email: "creator@example.com",
      }),
    },
  },
}));

import { GET } from "@/app/api/community/creators/[id]/top-videos/route";

const COMMUNITY_ID = "community-1";
const CREATOR_ID = "member-1";

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function req(query = "") {
  return new NextRequest(
    `http://localhost/api/community/creators/${CREATOR_ID}/top-videos${query}`,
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

const emptyPage = { videos: [], nextOffset: null, total: 0, range: "all" };

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveCreatorTimeZone.mockResolvedValue("America/Toronto");
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  mockGetCommunityMemberIds.mockResolvedValue([CREATOR_ID]);
  mockAggregateTopVideos.mockResolvedValue(emptyPage);
});

describe("GET /api/community/creators/[id]/top-videos · auth", () => {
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
    expect(mockAggregateTopVideos).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators/[id]/top-videos · tenancy (403, IDOR)", () => {
  it("403s when the creator is not a member of the leader's community", async () => {
    mockGetCommunityMemberIds.mockResolvedValue(["someone-else"]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/not a member/i);
    expect(mockAggregateTopVideos).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators/[id]/top-videos · scope", () => {
  it("passes the shared community display lens — NOT a bare campaignId-not-null filter", async () => {
    await GET(req(), params());
    expect(mockAggregateTopVideos).toHaveBeenCalledTimes(1);
    const call = mockAggregateTopVideos.mock.calls[0];
    // 5th positional arg is accountWhere.
    const accountWhere = call[4];
    expect(accountWhere).toEqual({
      userId: CREATOR_ID,
      disconnectedAt: null,
    });
    // Regression guard for the #1155-class bug: a member with ONE unattached
    // (campaignId: null) account must still get their videos. The old
    // `{ campaignId: { not: null } }` predicate would fail this because
    // Prisma's `not: null` on a nullable column excludes NULL rows too.
    expect(accountWhere).not.toEqual(
      expect.objectContaining({ campaignId: { not: null } }),
    );
  });

  it("scopes the aggregate to exactly ONE member, never the whole roster", async () => {
    await GET(req(), params());
    const [memberIds] = mockAggregateTopVideos.mock.calls[0];
    expect(memberIds).toEqual([CREATOR_ID]);
  });

  // MOVED to the 2026-10-28 ruling (one block per video): the deal filter
  // runs over whole VIDEOS after grouping (any member copy on the deal counts), so `campaignId` rides the query and the lens stays the
  // unnarrowed community lens. Was: `{ AND: [lens, { campaignId }] }`, which
  // dropped a video's copies on other accounts from its totals.
  it("campaignId rides the query; the community lens is unchanged", async () => {
    await GET(req("?campaignId=camp-1"), params());
    const [, , query, , accountWhere] = mockAggregateTopVideos.mock.calls[0];
    expect(query).toMatchObject({ campaignId: "camp-1", perCreator: true });
    expect(accountWhere).toEqual({ userId: CREATOR_ID, disconnectedAt: null });
  });
});

describe("GET /api/community/creators/[id]/top-videos · contract D", () => {
  it("accepts the extended sort keys and falls back to views on junk", async () => {
    for (const sort of ["recent", "likes", "comments", "shares", "saves"]) {
      mockAggregateTopVideos.mockClear();
      await GET(req(`?sort=${sort}`), params());
      expect(mockAggregateTopVideos.mock.calls[0][2].sort).toBe(sort);
    }
    mockAggregateTopVideos.mockClear();
    await GET(req("?sort=garbage"), params());
    expect(mockAggregateTopVideos.mock.calls[0][2].sort).toBe("views");
  });

  it("drops creatorEmail from every row and never resolves the email", async () => {
    mockAggregateTopVideos.mockResolvedValue({
      ...emptyPage,
      videos: [{ postId: "p1", creatorEmail: "creator@example.com" }],
    });
    const body = await (await GET(req(), params())).json();
    expect(body.videos[0]).toEqual({ postId: "p1" });
    expect("creatorEmail" in body.videos[0]).toBe(false);
    expect(mockAggregateTopVideos.mock.calls[0][1]).toEqual([
      { creatorId: CREATOR_ID, name: "Creator One" },
    ]);
  });
});


it("passes the creator's resolved zone for local-day ranges", async () => {
  await GET(req("?range=week"), params());
  expect(mockResolveCreatorTimeZone).toHaveBeenCalledWith(CREATOR_ID);
  expect(mockAggregateTopVideos.mock.calls[0][2]).toMatchObject({
    range: "week", perCreator: true, timeZone: "America/Toronto",
  });
});

it("400s an impossible custom day instead of rolling it into March", async () => {
  const res = await GET(req("?range=custom&start=2026-02-30&end=2026-03-05"), params());
  expect(res.status).toBe(400);
  expect(mockAggregateTopVideos).not.toHaveBeenCalled();
  const ok = await GET(req("?range=custom&start=2026-02-28&end=2026-03-05"), params());
  expect(ok.status).toBe(200);
});

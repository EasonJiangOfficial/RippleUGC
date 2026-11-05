/**
 * GET /api/brand/creators/[id]/top-videos — the brand twin of the per-creator
 * Videos card read.
 *
 * 2026-10-28 ruling (one block per video): `campaignId` rides the query, so
 * the deal filter runs over whole videos after grouping; the brand DISPLAY
 * lens (#244/#1178) is passed unnarrowed, and brand-marked-irrelevant posts
 * stay hidden through `hideMarkedIrrelevant`, never through `scopeBrandId`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockResolveCreatorTimeZone = vi.hoisted(() => vi.fn());
vi.mock("@/lib/org/daily-target-calendar", () => ({
  resolveCreatorTimeZone: mockResolveCreatorTimeZone,
}));

const mockAggregateTopVideos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/dashboard/content", async () => {
  const actual = await vi.importActual<typeof import("@/lib/community/dashboard/content")>(
    "@/lib/community/dashboard/content",
  );
  return { ...actual, aggregateTopVideos: mockAggregateTopVideos };
});

const mockMembership = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { brandMembership: { findUnique: (...a: unknown[]) => mockMembership(...a) } },
}));

import { GET } from "@/app/api/brand/creators/[id]/top-videos/route";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const LENS = {
  userId: CREATOR_ID,
  disconnectedAt: null,
  OR: [{ campaign: { brandId: BRAND_ID } }, { campaignId: null }, { campaign: { brandId: null } }],
};

const req = (query = "") =>
  new NextRequest(`http://localhost/api/brand/creators/${CREATOR_ID}/top-videos${query}`);
const params = () => ({ params: Promise.resolve({ id: CREATOR_ID }) });

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveCreatorTimeZone.mockResolvedValue("America/Toronto");
  mockRequireBrandSession.mockResolvedValue({ brandId: BRAND_ID, userId: BRAND_ID, error: null });
  mockMembership.mockResolvedValue({ id: "m1", creator: { name: "Ana", email: "ana@example.com" } });
  mockAggregateTopVideos.mockResolvedValue({ videos: [], nextOffset: null, total: 0, range: "all" });
});

describe("GET /api/brand/creators/[id]/top-videos", () => {
  it("403s a creator who is not a member, without reading videos", async () => {
    mockMembership.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(403);
    expect(mockAggregateTopVideos).not.toHaveBeenCalled();
  });

  it("campaignId rides the query; the brand display lens is unchanged", async () => {
    await GET(req("?campaignId=camp-1&sort=likes"), params());
    const [memberIds, , query, scopeBrandId, accountWhere, hideMarkedIrrelevant] =
      mockAggregateTopVideos.mock.calls[0];
    expect(memberIds).toEqual([CREATOR_ID]);
    expect(query).toMatchObject({ campaignId: "camp-1", perCreator: true, sort: "likes" });
    expect(scopeBrandId).toBeUndefined();
    expect(accountWhere).toEqual(LENS);
    expect(hideMarkedIrrelevant).toBe(true);
  });

  it("no campaignId: the query carries none", async () => {
    await GET(req(), params());
    expect(mockAggregateTopVideos.mock.calls[0][2].campaignId).toBeUndefined();
    expect(mockAggregateTopVideos.mock.calls[0][4]).toEqual(LENS);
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

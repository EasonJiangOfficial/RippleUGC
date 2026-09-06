/**
 * Route tests for GET /api/inspiration/video/[id]/insights — auth gating,
 * source validation, and translating lib/inspiration/video-insights.ts's
 * result into the right HTTP response. getVideoInsights itself is mocked
 * here — its own field-mapping rules are covered by
 * lib/inspiration/__tests__/video-insights.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * ⬅️ THE GATE IS NO LONGER `requireInspirationUser` (QA ts-08). The audience is
 * PRO/MAX **OR** an EDITOR seat, because the edge exempts this GET from the
 * editor confinement and a plan-only gate then 403'd the very seat it exempted.
 * So the mocks below are the two halves the route now composes — the session
 * and the plan row — rather than one plan guard. The seat half is driven in
 * __tests__/qa/tenancy-and-security/ts-08b-insights-admits-editor-seat.test.ts.
 */
const { requireGateMock, findUserMock, holdsSeatMock, getVideoInsightsMock } =
  vi.hoisted(() => ({
    requireGateMock: vi.fn(),
    findUserMock: vi.fn(),
    holdsSeatMock: vi.fn(),
    getVideoInsightsMock: vi.fn(),
  }));

vi.mock("@/lib/session", () => ({ requireSession: requireGateMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => findUserMock(...a) } },
}));
vi.mock("@/lib/editor/auth", () => ({
  userHoldsEditorSeat: (...a: unknown[]) => holdsSeatMock(...a),
}));
vi.mock("@/lib/inspiration/video-insights", () => ({
  getVideoInsights: getVideoInsightsMock,
}));

import { GET } from "@/app/api/inspiration/video/[id]/insights/route";

function makeReq(id: string, qs: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/inspiration/video/${id}/insights?${qs}`,
  );
}
function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireGateMock.mockResolvedValue({ userId: "u1", error: null });
  // An entitled (PRO) account, so these tests keep testing input/dispatch.
  findUserMock.mockResolvedValue({
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    scheduledPosts: [],
  });
  holdsSeatMock.mockResolvedValue(false);
});

describe("GET /api/inspiration/video/[id]/insights — auth + input gating", () => {
  it("returns the session error unmodified when not authed", async () => {
    const NextResponse = (await import("next/server")).NextResponse;
    const authError = NextResponse.json({ error: "unauthorized" }, { status: 401 });
    requireGateMock.mockResolvedValue({ userId: null, error: authError });
    const res = await GET(
      makeReq("v1", "source=PUBLIC_CREATOR_VIDEO"),
      ctx("v1"),
    );
    expect(res.status).toBe(401);
    expect(getVideoInsightsMock).not.toHaveBeenCalled();
  });

  it("400s on a missing source", async () => {
    const res = await GET(makeReq("v1", ""), ctx("v1"));
    expect(res.status).toBe(400);
    expect(getVideoInsightsMock).not.toHaveBeenCalled();
  });

  it("400s on a garbage source string", async () => {
    const res = await GET(makeReq("v1", "source=NOT_A_REAL_SOURCE"), ctx("v1"));
    expect(res.status).toBe(400);
    expect(getVideoInsightsMock).not.toHaveBeenCalled();
  });

  it("404s when getVideoInsights returns null", async () => {
    getVideoInsightsMock.mockResolvedValue(null);
    const res = await GET(
      makeReq("missing", "source=PUBLIC_CREATOR_VIDEO"),
      ctx("missing"),
    );
    expect(res.status).toBe(404);
  });
});

describe("GET /api/inspiration/video/[id]/insights — happy path", () => {
  it("passes id and source through to getVideoInsights and returns its result as JSON", async () => {
    const insights = {
      viewCount: 1000,
      likeCount: null,
      commentCount: null,
      viewsPerHour: null,
      engagementRate: null,
      rank: null,
      caption: null,
      hashtags: [],
      postedAt: null,
      creatorHandle: null,
      followerCount: null,
      transcript: null,
    };
    getVideoInsightsMock.mockResolvedValue(insights);

    const res = await GET(
      makeReq("v1", "source=PUBLIC_CREATOR_VIDEO"),
      ctx("v1"),
    );
    expect(res.status).toBe(200);
    expect(getVideoInsightsMock).toHaveBeenCalledWith(
      "v1",
      "PUBLIC_CREATOR_VIDEO",
    );
    const body = await res.json();
    expect(body).toEqual(insights);
  });

  it("dispatches TRENDING_FORMAT_EXAMPLE through correctly", async () => {
    getVideoInsightsMock.mockResolvedValue({
      viewCount: 1,
      likeCount: null,
      commentCount: null,
      viewsPerHour: null,
      engagementRate: null,
      rank: null,
      caption: null,
      hashtags: [],
      postedAt: null,
      creatorHandle: null,
      followerCount: null,
      transcript: null,
    });
    await GET(makeReq("fx1", "source=TRENDING_FORMAT_EXAMPLE"), ctx("fx1"));
    expect(getVideoInsightsMock).toHaveBeenCalledWith(
      "fx1",
      "TRENDING_FORMAT_EXAMPLE",
    );
  });

  it("dispatches TREND_VIDEO through correctly — the source AddToPlannerSlideout's Trending Now items use", async () => {
    getVideoInsightsMock.mockResolvedValue({
      viewCount: 1,
      likeCount: null,
      commentCount: null,
      viewsPerHour: null,
      engagementRate: null,
      rank: null,
      caption: null,
      hashtags: [],
      postedAt: null,
      creatorHandle: null,
      followerCount: null,
      transcript: null,
    });
    const res = await GET(makeReq("t1", "source=TREND_VIDEO"), ctx("t1"));
    expect(res.status).toBe(200);
    expect(getVideoInsightsMock).toHaveBeenCalledWith("t1", "TREND_VIDEO");
  });
});

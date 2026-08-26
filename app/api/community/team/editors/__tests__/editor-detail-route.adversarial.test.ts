/**
 * ADVERSARIAL tests for GET /api/community/team/editors/[editorId] — the req G
 * community-side editor drill-down (per-post completed list + overview average).
 *
 * Pins the AUTHZ ladder (three independent gates, each must fail closed) and the
 * money-free contract of the passed-through detail payload:
 *   1. requireCommunityLeader error → passes straight through, NO org read.
 *   2. authed but NOT owner/manager (canManageTeamInvites false) → 403.
 *   3. editor not in THIS org (getOrgEditorDetail null) → 404.
 *   4. success → { period, ...detail } and the detail is scoped to communityId.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
const mockCanManage = vi.hoisted(() => vi.fn());
const mockGetOrgEditorDetail = vi.hoisted(() => vi.fn());
const mockParsePeriod = vi.hoisted(() => vi.fn());
const mockRefuseHiddenNavFeature = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));
vi.mock("@/lib/team/invite-link-http", () => ({
  canManageTeamInvites: (...a: unknown[]) => mockCanManage(...a),
}));
vi.mock("@/lib/editor/leader-overview", () => ({
  getOrgEditorDetail: (...a: unknown[]) => mockGetOrgEditorDetail(...a),
}));
vi.mock("@/lib/workspace/period", () => ({
  parseWorkspacePeriod: (...a: unknown[]) => mockParsePeriod(...a),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: (...a: unknown[]) => mockRefuseHiddenNavFeature(...a),
}));

import { GET } from "@/app/api/community/team/editors/[editorId]/route";

const params = { params: Promise.resolve({ editorId: "ed-9" }) };
function get(): NextRequest {
  return new NextRequest(
    "http://localhost/api/community/team/editors/ed-9?period=30d",
  );
}

const SINCE = new Date("2026-06-06T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue({
    userId: "leader-1",
    communityId: "org-42",
    error: null,
  });
  mockCanManage.mockResolvedValue(true);
  mockRefuseHiddenNavFeature.mockResolvedValue(null);
  mockParsePeriod.mockReturnValue({ since: SINCE, period: "30d" });
  mockGetOrgEditorDetail.mockResolvedValue({
    editor: { userId: "ed-9", name: "Ed", email: "ed@x.com", image: null, videosEdited: 2, avgEditMs: 20 * 60_000, assignedStudents: 3, inEditingNow: 1 },
    students: [],
    completedPosts: [
      { id: "p1", editNetMs: 30 * 60_000, editBreakCount: 1, editDoneAt: "2026-07-01T00:00:00.000Z", editRevisionCount: 0, campaign: null, studentName: "S", video: null, post: { id: "p1", video: { url: null } } },
    ],
  });
});

it("passes the guard error through and never reads the org", async () => {
  const unauth = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  mockRequireCommunityLeader.mockResolvedValue({
    userId: null,
    communityId: null,
    error: unauth,
  });
  const res = await GET(get(), params);
  expect(res).toBe(unauth);
  expect(mockGetOrgEditorDetail).not.toHaveBeenCalled();
});

it("a non-manager community member is 403'd and never reads the drill-down", async () => {
  mockCanManage.mockResolvedValue(false);
  const res = await GET(get(), params);
  expect(res.status).toBe(403);
  expect(mockGetOrgEditorDetail).not.toHaveBeenCalled();
});

it("an editor not in THIS org → 404 (org isolation)", async () => {
  mockGetOrgEditorDetail.mockResolvedValue(null);
  const res = await GET(get(), params);
  expect(res.status).toBe(404);
});

it("scopes the drill-down to the caller's communityId + parsed period, and returns { period, ...detail }", async () => {
  const res = await GET(get(), params);
  expect(res.status).toBe(200);
  // MUST scope to the acting org — never the editorId-supplied or a foreign org.
  expect(mockGetOrgEditorDetail).toHaveBeenCalledWith("org-42", "ed-9", { since: SINCE });
  const body = await res.json();
  expect(body.period).toBe("30d");
  expect(body.completedPosts).toHaveLength(1);
  expect(body.completedPosts[0].editNetMs).toBe(30 * 60_000);
  // Money-free: no raw asset URL, no pay fields anywhere in the payload.
  expect(body.completedPosts[0].post.video.url).toBeNull();
  expect(JSON.stringify(body).toLowerCase()).not.toMatch(/payout|earn|"pay"|revenue/);
});

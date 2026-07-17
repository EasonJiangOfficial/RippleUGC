/**
 * J3-2 tests for GET /api/community/courses/lessons/[id]/play — the cross-
 * community lesson-EXISTENCE oracle.
 *
 * DEFECT: the route reads the lesson row (getLessonForPlayback) and 404s
 * "Lesson not found" for a missing/unpublished lesson BEFORE requireCommunityMember
 * runs. requireCommunityMember, when an impersonating leader of A probes a lesson
 * published in community B, reconciles and returns 404 "Community not found". The
 * two DISTINCT 404 bodies let an impersonating leader enumerate which opaque
 * lesson ids are published in OTHER communities. The fix collapses the reconcile
 * 404 into the SAME lesson-not-found body so existence cannot be inferred.
 *
 * Only the GET play route is impersonation-reachable — the sibling progress/check
 * routes are POST and blocked by the middleware mutation guard during
 * impersonation, so this oracle only ever surfaces here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockGetLessonForPlayback = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/courses", () => ({
  getLessonForPlayback: (...a: unknown[]) => mockGetLessonForPlayback(...a),
}));

const mockRequireCommunityMember = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/member-access", () => ({
  requireCommunityMember: (...a: unknown[]) => mockRequireCommunityMember(...a),
}));

const mockCreateSignedDownloadUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: (...a: unknown[]) => mockCreateSignedDownloadUrl(...a),
}));

import { GET } from "@/app/api/community/courses/lessons/[id]/play/route";

const LESSON_ID = "lesson-x";

function req() {
  return new NextRequest(
    `http://localhost/api/community/courses/lessons/${LESSON_ID}/play`,
  );
}
function ctx() {
  return { params: Promise.resolve({ id: LESSON_ID }) };
}

/** A real, published VIDEO lesson owned by community B. */
function publishedLessonInB() {
  return {
    contentType: "VIDEO",
    videoPath: "communities/B/lesson-x.mp4",
    pdfPath: null,
    durationSec: 120,
    module: { course: { brandId: "community-b", published: true } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateSignedDownloadUrl.mockResolvedValue("https://signed.example/lesson-x");
});

describe("GET .../lessons/[id]/play · cross-community existence oracle (J3-2)", () => {
  it("returns the SAME 404 body for an impersonating leader probing a published lesson in ANOTHER community as for a non-existent lesson", async () => {
    // Case 1: lesson EXISTS + published in community B; the member guard
    // reconciles the impersonation mismatch → 404 "Community not found".
    mockGetLessonForPlayback.mockResolvedValue(publishedLessonInB());
    mockRequireCommunityMember.mockResolvedValue({
      memberId: null,
      joinedAt: null,
      error: NextResponse.json({ error: "Community not found" }, { status: 404 }),
    });
    const existsRes = await GET(req(), ctx());
    const existsBody = await existsRes.json();

    // Case 2: lesson does NOT exist — the pre-guard read-check 404s first.
    mockGetLessonForPlayback.mockResolvedValue(null);
    const missingRes = await GET(req(), ctx());
    const missingBody = await missingRes.json();

    // Indistinguishable: same status AND same body.
    expect(existsRes.status).toBe(404);
    expect(missingRes.status).toBe(404);
    expect(existsBody).toEqual({ error: "Lesson not found" });
    expect(missingBody).toEqual(existsBody);

    // No signed URL is ever minted on a 404 path.
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("does NOT clobber the legitimate non-member 403 signal (only the reconcile 404 is remapped)", async () => {
    mockGetLessonForPlayback.mockResolvedValue(publishedLessonInB());
    mockRequireCommunityMember.mockResolvedValue({
      memberId: null,
      joinedAt: null,
      error: NextResponse.json(
        { error: "You are not a member of this community" },
        { status: 403 },
      ),
    });
    const res = await GET(req(), ctx());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body).toEqual({ error: "You are not a member of this community" });
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("serves a signed URL to a real member of the lesson's community (happy path)", async () => {
    mockGetLessonForPlayback.mockResolvedValue(publishedLessonInB());
    mockRequireCommunityMember.mockResolvedValue({
      memberId: "member-m",
      joinedAt: new Date(),
      error: null,
    });
    const res = await GET(req(), ctx());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      url: "https://signed.example/lesson-x",
      contentType: "VIDEO",
    });
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "communities/B/lesson-x.mp4",
    );
  });
});

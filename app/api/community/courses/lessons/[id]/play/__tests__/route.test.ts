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
vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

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

/** A real, published video lesson owned by community B. */
function publishedLessonInB() {
  return {
    videoPath: "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000001.mp4",
    pdfPath: null,
    textContent: null,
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
      asset: "video",
    });
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000001.mp4",
    );
  });
});

/**
 * Multi-format addendum (owner 2026-07-24): a lesson can hold a video AND a PDF
 * simultaneously, so "the lesson's asset" is no longer a single thing. `?asset=`
 * picks; omitting it keeps the historical video-first behaviour.
 */
describe("GET .../lessons/[id]/play · ?asset selects between coexisting formats", () => {
  function videoAndPdfLesson() {
    return {
      videoPath: "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000001.mp4",
      pdfPath: "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000002.pdf",
      textContent: "also has text",
      durationSec: 120,
      module: { course: { brandId: "community-b", published: true } },
    };
  }

  beforeEach(() => {
    mockGetLessonForPlayback.mockResolvedValue(videoAndPdfLesson());
    mockRequireCommunityMember.mockResolvedValue({
      memberId: "member-m",
      joinedAt: new Date(),
      error: null,
    });
  });

  function reqWith(asset?: string) {
    const url = new URL(
      `http://localhost/api/community/courses/lessons/${LESSON_ID}/play`,
    );
    if (asset) url.searchParams.set("asset", asset);
    return new NextRequest(url);
  }

  it("asset=pdf signs the PDF, NOT the video (the pre-2026-07-24 lesson-keyed signing handed back the video here)", async () => {
    mockCreateSignedDownloadUrl.mockResolvedValue("https://signed.example/x.pdf");
    const res = await GET(reqWith("pdf"), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://signed.example/x.pdf", asset: "pdf" });
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith("community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000002.pdf");
  });

  it("asset=video signs the video", async () => {
    const res = await GET(reqWith("video"), ctx());
    expect(await res.json()).toEqual({
      url: "https://signed.example/lesson-x",
      asset: "video",
    });
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith("community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000001.mp4");
  });

  it("omitting asset prefers the video (unchanged default for un-updated callers)", async () => {
    const res = await GET(reqWith(), ctx());
    expect(await res.json()).toEqual({
      url: "https://signed.example/lesson-x",
      asset: "video",
    });
  });

  it("falls back to the PDF when the lesson has no video at all", async () => {
    mockGetLessonForPlayback.mockResolvedValue({
      ...videoAndPdfLesson(),
      videoPath: null,
    });
    mockCreateSignedDownloadUrl.mockResolvedValue("https://signed.example/x.pdf");
    const res = await GET(reqWith(), ctx());
    expect(await res.json()).toEqual({ url: "https://signed.example/x.pdf", asset: "pdf" });
  });

  it("404s when the REQUESTED asset is absent, even though the other one exists (no cross-format leak)", async () => {
    mockGetLessonForPlayback.mockResolvedValue({
      ...videoAndPdfLesson(),
      pdfPath: null,
    });
    const res = await GET(reqWith("pdf"), ctx());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Lesson not found" });
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

/**
 * Server-side transcoding (2026-08-02). Lesson videos used to be served RAW —
 * the owner's own lessons were 2.55 GB, 3600x2026 @ 120fps, and EVERY student
 * paid that in egress on every view. A worker now produces a web rendition
 * (1080p/30fps/H.264/AAC/+faststart) and this route serves it.
 *
 * The fallback is the part that must never regress: a lesson whose transcode is
 * in flight, was skipped, failed, or predates the feature has no rendition and
 * MUST still play from its original. A lesson that plays nothing is worse than
 * one that plays a big file.
 */
describe("GET .../lessons/[id]/play · serves the transcoded rendition, falls back to the original", () => {
  function reqWith(asset?: string) {
    const url = new URL(
      `http://localhost/api/community/courses/lessons/${LESSON_ID}/play`,
    );
    if (asset) url.searchParams.set("asset", asset);
    return new NextRequest(url);
  }

  function lessonWith(videoRenditionPath: string | null | undefined) {
    return {
      videoPath: "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.mp4",
      videoRenditionPath,
      pdfPath: "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000004.pdf",
      textContent: null,
      durationSec: 600,
      module: { course: { brandId: "community-b", published: true } },
    };
  }

  beforeEach(() => {
    mockRequireCommunityMember.mockResolvedValue({
      memberId: "member-m",
      joinedAt: new Date(),
      error: null,
    });
    mockCreateSignedDownloadUrl.mockResolvedValue("https://signed.example/x");
  });

  it("signs the RENDITION, not the 2.55 GB original, once one exists", async () => {
    mockGetLessonForPlayback.mockResolvedValue(
      lessonWith("community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.web.mp4"),
    );
    const res = await GET(reqWith("video"), ctx());
    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.web.mp4",
    );
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalledWith(
      "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.mp4",
    );
  });

  it("keeps the response SHAPE unchanged so every existing client is untouched", async () => {
    mockGetLessonForPlayback.mockResolvedValue(
      lessonWith("community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.web.mp4"),
    );
    const res = await GET(reqWith("video"), ctx());
    expect(await res.json()).toEqual({
      url: "https://signed.example/x",
      asset: "video",
    });
  });

  it("serves the ORIGINAL while the transcode is still in flight", async () => {
    mockGetLessonForPlayback.mockResolvedValue(lessonWith(null));
    const res = await GET(reqWith("video"), ctx());
    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.mp4",
    );
  });

  it("serves the ORIGINAL for a lesson that predates the transcoder (column absent)", async () => {
    mockGetLessonForPlayback.mockResolvedValue(lessonWith(undefined));
    const res = await GET(reqWith("video"), ctx());
    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.mp4",
    );
  });

  it("a rendition never leaks into the PDF slot", async () => {
    mockGetLessonForPlayback.mockResolvedValue(
      lessonWith("community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000003.web.mp4"),
    );
    const res = await GET(reqWith("pdf"), ctx());
    expect(res.status).toBe(200);
    expect(mockCreateSignedDownloadUrl).toHaveBeenCalledWith(
      "community-courses/community-b/lesson-x/00000000-0000-4000-8000-000000000004.pdf",
    );
  });

  it("still 404s a video-less lesson — a rendition cannot conjure an asset", async () => {
    mockGetLessonForPlayback.mockResolvedValue({
      ...lessonWith(null),
      videoPath: null,
    });
    const res = await GET(reqWith("video"), ctx());
    expect(res.status).toBe(404);
    expect(mockCreateSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

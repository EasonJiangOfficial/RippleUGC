/**
 * HIGH 1 — the id routes gated on the WRONG nav key.
 *
 * GET /api/community/courses?kind= already picks its key with
 * navFeatureKeyForCourseKind. Every id route hard-coded "course", which broke
 * BOTH directions at once:
 *
 *   - HIDE BYPASSED: with "recorded-calls" switched off the list 404s, but
 *     PATCH / upload-url / play on a recorded-calls row still answered 200.
 *   - WRONG FEATURE CLOSED: with "course" switched off every recorded-calls id
 *     route 404'd `course_hidden`, so a leader could not upload, edit, publish
 *     or delete a recorded call at all. That is a lockout with no other write
 *     path.
 *
 * Plus GET /api/community/member/recorded-calls never called the master gate,
 * while /member/course did.
 *
 * These tests drive the REAL key-selection logic: the guard mock 404s only for
 * the keys in `hidden`, so a route that passes the wrong key fails visibly.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  hidden,
  requireLeaderMock,
  requireMemberMock,
  findOwnedCourseMock,
  findOwnedLessonMock,
  getLessonForPlaybackMock,
  getPublishedCoursesForMemberMock,
  prismaMock,
  createSignedUploadUrlMock,
  createSignedDownloadUrlMock,
} = vi.hoisted(() => ({
  hidden: new Set<string>(),
  requireLeaderMock: vi.fn(),
  requireMemberMock: vi.fn(),
  findOwnedCourseMock: vi.fn(),
  findOwnedLessonMock: vi.fn(),
  getLessonForPlaybackMock: vi.fn(),
  getPublishedCoursesForMemberMock: vi.fn(),
  prismaMock: { course: { update: vi.fn(), delete: vi.fn() } },
  createSignedUploadUrlMock: vi.fn(),
  createSignedDownloadUrlMock: vi.fn(),
}));

// The REAL toggle semantics, minus the prisma read: 404 `<key>_hidden` for a
// switched-off key, null for anything else. That is what makes this suite a
// test of WHICH KEY each route asks about.
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn(async (_org: string, _viewer: string, key: string) =>
    hidden.has(key)
      ? NextResponse.json({ error: `${key}_hidden` }, { status: 404 })
      : null,
  ),
  isNavFeatureVisible: vi.fn(async (_o: string, _v: string, key: string) => !hidden.has(key)),
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/community/member-access", () => ({ requireCommunityMember: requireMemberMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: createSignedUploadUrlMock,
  createSignedDownloadUrl: createSignedDownloadUrlMock,
}));
vi.mock("@/lib/community/courses", () => ({
  findOwnedCourse: findOwnedCourseMock,
  findOwnedLesson: findOwnedLessonMock,
  getLessonForPlayback: getLessonForPlaybackMock,
  getPublishedCoursesForMember: getPublishedCoursesForMemberMock,
}));

import { PATCH as patchCourse, DELETE as deleteCourse } from "@/app/api/community/courses/[id]/route";
import { POST as uploadUrl } from "@/app/api/community/courses/lessons/[id]/upload-url/route";
import { GET as playLesson } from "@/app/api/community/courses/lessons/[id]/play/route";
import { GET as memberRecordedCalls } from "@/app/api/community/member/recorded-calls/route";

const ORG = "comm-1";

function jsonReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/x", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function lessonOfKind(kind: "COURSE" | "RECORDED_CALLS") {
  return {
    id: "l1",
    videoPath: null,
    pdfPath: null,
    textContent: null,
    _count: { orgResources: 0 },
    module: { course: { kind } },
  };
}
function playbackLessonOfKind(kind: "COURSE" | "RECORDED_CALLS") {
  return {
    videoPath: `community-courses/${ORG}/l1/11111111-1111-4111-8111-111111111111.mp4`,
    pdfPath: null,
    transcodedPath: null,
    transcodeStatus: null,
    module: { course: { brandId: ORG, published: true, kind } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hidden.clear();
  requireLeaderMock.mockResolvedValue({ orgId: ORG, userId: "leader-1", error: null });
  requireMemberMock.mockResolvedValue({ memberId: "member-1", error: null });
  prismaMock.course.update.mockResolvedValue({ id: "c1" });
  prismaMock.course.delete.mockResolvedValue({ id: "c1" });
  createSignedUploadUrlMock.mockResolvedValue("https://signed.example/upload");
  createSignedDownloadUrlMock.mockResolvedValue("https://signed.example/play");
  getPublishedCoursesForMemberMock.mockResolvedValue([]);
});

describe("HIGH 1 — hiding Recorded calls actually closes the recorded-calls id routes", () => {
  beforeEach(() => hidden.add("recorded-calls"));

  it("PATCH a recorded-calls course → 404, and nothing is written", async () => {
    findOwnedCourseMock.mockResolvedValue({ id: "c1", kind: "RECORDED_CALLS" });
    const res = await patchCourse(jsonReq({ published: true }), ctx("c1"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "recorded-calls_hidden" });
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("DELETE a recorded-calls course → 404, and nothing is deleted", async () => {
    findOwnedCourseMock.mockResolvedValue({ id: "c1", kind: "RECORDED_CALLS" });
    const res = await deleteCourse(jsonReq({}), ctx("c1"));
    expect(res.status).toBe(404);
    expect(prismaMock.course.delete).not.toHaveBeenCalled();
  });

  it("upload-url on a recorded-calls lesson → 404, and no URL is signed", async () => {
    findOwnedLessonMock.mockResolvedValue(lessonOfKind("RECORDED_CALLS"));
    const res = await uploadUrl(jsonReq({ contentType: "video/mp4" }), ctx("l1"));
    expect(res.status).toBe(404);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("play a recorded-calls lesson → 404, and no URL is signed", async () => {
    getLessonForPlaybackMock.mockResolvedValue(playbackLessonOfKind("RECORDED_CALLS"));
    const res = await playLesson(new NextRequest("http://localhost/x"), ctx("l1"));
    expect(res.status).toBe(404);
    expect(createSignedDownloadUrlMock).not.toHaveBeenCalled();
  });

  it("member recorded-calls list → 404 (the master gate was missing entirely)", async () => {
    const res = await memberRecordedCalls(
      new NextRequest(`http://localhost/x?communityId=${ORG}`),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "recorded-calls_hidden" });
    expect(getPublishedCoursesForMemberMock).not.toHaveBeenCalled();
  });
});

describe("HIGH 1 — hiding Course does NOT close Recorded calls (the lockout)", () => {
  beforeEach(() => hidden.add("course"));

  it("PATCH a recorded-calls course still succeeds", async () => {
    findOwnedCourseMock.mockResolvedValue({ id: "c1", kind: "RECORDED_CALLS" });
    const res = await patchCourse(jsonReq({ published: true }), ctx("c1"));
    expect(res.status).toBe(200);
    expect(prismaMock.course.update).toHaveBeenCalled();
  });

  it("upload-url on a recorded-calls lesson still signs a URL", async () => {
    findOwnedLessonMock.mockResolvedValue(lessonOfKind("RECORDED_CALLS"));
    const res = await uploadUrl(jsonReq({ contentType: "video/mp4" }), ctx("l1"));
    expect(res.status).toBe(200);
    expect(createSignedUploadUrlMock).toHaveBeenCalled();
  });

  it("playing a recorded-calls lesson still works for a member", async () => {
    getLessonForPlaybackMock.mockResolvedValue(playbackLessonOfKind("RECORDED_CALLS"));
    const res = await playLesson(new NextRequest("http://localhost/x"), ctx("l1"));
    expect(res.status).toBe(200);
  });

  it("but a real Course row IS closed by the same toggle", async () => {
    findOwnedCourseMock.mockResolvedValue({ id: "c1", kind: "COURSE" });
    const res = await patchCourse(jsonReq({ published: true }), ctx("c1"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "course_hidden" });
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("and a real Course lesson upload IS closed by the same toggle", async () => {
    findOwnedLessonMock.mockResolvedValue(lessonOfKind("COURSE"));
    const res = await uploadUrl(jsonReq({ contentType: "video/mp4" }), ctx("l1"));
    expect(res.status).toBe(404);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });
});

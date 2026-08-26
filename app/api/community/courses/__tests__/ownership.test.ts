/**
 * Security tests for the community course backend: a leader may only touch their
 * OWN community's content (cross-community access is 404'd), and lesson uploads
 * are restricted to video/* content types.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  requireLeaderMock,
  findOwnedCourseMock,
  findOwnedLessonMock,
  prismaMock,
  createSignedUploadUrlMock,
} = vi.hoisted(() => ({
  requireLeaderMock: vi.fn(),
  findOwnedCourseMock: vi.fn(),
  findOwnedLessonMock: vi.fn(),
  prismaMock: { course: { update: vi.fn() } },
  createSignedUploadUrlMock: vi.fn(),
}));

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/storage", () => ({ createSignedUploadUrl: createSignedUploadUrlMock }));
vi.mock("@/lib/community/courses", () => ({
  findOwnedCourse: findOwnedCourseMock,
  findOwnedLesson: findOwnedLessonMock,
}));

import { PATCH as patchCourse } from "@/app/api/community/courses/[id]/route";
import { POST as uploadUrl } from "@/app/api/community/courses/lessons/[id]/upload-url/route";

function jsonReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/x", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireLeaderMock.mockResolvedValue({ orgId: "comm-1", error: null });
  createSignedUploadUrlMock.mockResolvedValue("https://signed.example/upload");
});

describe("community courses — ownership + upload guards", () => {
  it("PATCH course → 404 when the course is not owned by this community", async () => {
    findOwnedCourseMock.mockResolvedValue(null);
    const res = await patchCourse(jsonReq({ title: "x" }), {
      params: Promise.resolve({ id: "other-community-course" }),
    });
    expect(res.status).toBe(404);
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("PATCH course → updates when owned", async () => {
    findOwnedCourseMock.mockResolvedValue({ id: "c1", kind: "COURSE" });
    prismaMock.course.update.mockResolvedValue({ id: "c1", title: "x" });
    const res = await patchCourse(jsonReq({ title: "x" }), {
      params: Promise.resolve({ id: "c1" }),
    });
    expect(res.status).toBe(200);
    expect(prismaMock.course.update).toHaveBeenCalled();
  });

  it("upload-url → 400 on a non-video content type", async () => {
    findOwnedLessonMock.mockResolvedValue({
      id: "l1",
      videoPath: null,
      module: { course: { kind: "COURSE" } },
    });
    const res = await uploadUrl(jsonReq({ contentType: "image/png" }), {
      params: Promise.resolve({ id: "l1" }),
    });
    expect(res.status).toBe(400);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });

  it("upload-url → signed URL + namespaced videoPath when owned + video/*", async () => {
    findOwnedLessonMock.mockResolvedValue({
      id: "l1",
      videoPath: null,
      module: { course: { kind: "COURSE" } },
    });
    const res = await uploadUrl(jsonReq({ contentType: "video/mp4" }), {
      params: Promise.resolve({ id: "l1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.uploadUrl).toBe("https://signed.example/upload");
    expect(body.videoPath).toMatch(/^community-courses\/comm-1\/l1\//);
  });

  it("upload-url → 404 when the lesson is not owned", async () => {
    findOwnedLessonMock.mockResolvedValue(null);
    const res = await uploadUrl(jsonReq({ contentType: "video/mp4" }), {
      params: Promise.resolve({ id: "nope" }),
    });
    expect(res.status).toBe(404);
  });
});

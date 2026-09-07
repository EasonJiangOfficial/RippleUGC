/**
 * A CONFINED STAFF seat (VA / EDITOR / HEAD_EDITOR) may not rewrite or destroy
 * a course.
 *
 * THE ATTACK: a self-serve editor applicant is granted `BrandTeamMember(role =
 * "EDITOR")` on the RIPPLE PLATFORM org on approval. `/api/community/courses`
 * is on STAFF_ORG_CONTENT_API_PREFIXES, so the edge lets them through, and
 * `requireOrgLeader({ allowStaff: true })` falls back to
 * `requireOrgStaffSession()` and hands back `{ orgId: <the platform org>,
 * teamRole: "STAFF" }`. `findOwnedCourse` then PASSES, because the training
 * course rows really do belong to that org. Before the fix nothing read
 * `teamRole`, so `DELETE /api/community/courses/<id>` reached
 * `prisma.course.delete` and cascaded the whole curriculum, and PATCH could
 * retitle or unpublish it.
 *
 * These tests are written so the ownership lookup SUCCEEDS — the vulnerability
 * is not a scoping bug, it is a missing verb check on a correctly scoped row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { requireLeaderMock, findOwnedCourseMock, prismaMock } = vi.hoisted(
  () => ({
    requireLeaderMock: vi.fn(),
    findOwnedCourseMock: vi.fn(),
    prismaMock: { course: { update: vi.fn(), delete: vi.fn() } },
  }),
);

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only — the visibility toggle is a different gate (and fails OPEN),
  // covered by lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/community/courses", () => ({
  findOwnedCourse: findOwnedCourseMock,
}));

import {
  PATCH as patchCourse,
  DELETE as deleteCourse,
} from "@/app/api/community/courses/[id]/route";

/** The seat `requireOrgStaffSession` really returns for a pool editor. */
const STAFF_SEAT = {
  orgId: "ripple-platform-org",
  userId: "editor-applicant-1",
  teamRole: "STAFF",
  error: null,
};

const OWNER_SEAT = {
  orgId: "ripple-platform-org",
  userId: "org-owner-1",
  teamRole: "OWNER",
  error: null,
};

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/courses/course-1", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function deleteReq(): NextRequest {
  return new NextRequest("http://localhost/api/community/courses/course-1", {
    method: "DELETE",
  });
}

const params = { params: Promise.resolve({ id: "course-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  // The row genuinely belongs to the org the staff seat resolved to.
  findOwnedCourseMock.mockResolvedValue({ id: "course-1", kind: "COURSE" });
  prismaMock.course.update.mockResolvedValue({ id: "course-1" });
  prismaMock.course.delete.mockResolvedValue({ id: "course-1" });
});

describe("community courses [id] — confined staff seats cannot mutate", () => {
  it("DELETE by a STAFF seat → 403, and prisma.course.delete never runs", async () => {
    requireLeaderMock.mockResolvedValue(STAFF_SEAT);
    const res = await deleteCourse(deleteReq(), params);
    expect(res.status).toBe(403);
    expect(prismaMock.course.delete).not.toHaveBeenCalled();
  });

  it("PATCH by a STAFF seat → 403, and prisma.course.update never runs", async () => {
    requireLeaderMock.mockResolvedValue(STAFF_SEAT);
    const res = await patchCourse(patchReq({ title: "owned by me now" }), params);
    expect(res.status).toBe(403);
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("PATCH { published: false } by a STAFF seat → 403 (cannot unpublish a curriculum)", async () => {
    requireLeaderMock.mockResolvedValue(STAFF_SEAT);
    const res = await patchCourse(patchReq({ published: false }), params);
    expect(res.status).toBe(403);
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("refuses BEFORE the ownership lookup, so a staff seat cannot probe course ids", async () => {
    requireLeaderMock.mockResolvedValue(STAFF_SEAT);
    await deleteCourse(deleteReq(), params);
    expect(findOwnedCourseMock).not.toHaveBeenCalled();
  });

  it("an OWNER seat is unaffected — PATCH and DELETE still work", async () => {
    requireLeaderMock.mockResolvedValue(OWNER_SEAT);
    expect((await patchCourse(patchReq({ title: "ok" }), params)).status).toBe(200);
    expect(prismaMock.course.update).toHaveBeenCalled();
    expect((await deleteCourse(deleteReq(), params)).status).toBe(200);
    expect(prismaMock.course.delete).toHaveBeenCalled();
  });
});

/**
 * The ONE new server surface behind "upload media straight onto a roadmap step".
 *
 * Three things it must get right, and each has a way to be quietly wrong:
 *
 *  1. IT IS ADMIN-ONLY. It writes PLATFORM-WIDE content into Ripple's own org.
 *     `requireOrgLeader()` would have been the convenient guard (every other
 *     lesson route uses it) and every real community leader passes it — so the
 *     guard is `requireAdmin()`, matching the tab's other write.
 *  2. IT REUSES THE CONTAINER. A step should not mint a fresh course and module
 *     every time an admin attaches a file; the second call must land in the
 *     same module as the first.
 *  3. THE CONTAINER STAYS UNPUBLISHED. `resolveCreatorStepMedia` never looks at
 *     `published`, so leaving it false keeps roadmap material out of the course
 *     a member works through while staying fully functional on the roadmap.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const { requireAdminMock, platformOrgMock, prismaMock, nextSortOrderMock } = vi.hoisted(() => ({
  requireAdminMock: vi.fn(),
  platformOrgMock: vi.fn(),
  prismaMock: {
    course: { findFirst: vi.fn(), create: vi.fn() },
    courseModule: { findFirst: vi.fn(), create: vi.fn() },
    lesson: { create: vi.fn() },
  },
  nextSortOrderMock: vi.fn(),
}));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: requireAdminMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/platform-org", () => ({ getOrCreatePlatformOrg: platformOrgMock }));
vi.mock("@/lib/community/courses", () => ({ nextLessonSortOrder: nextSortOrderMock }));

import { POST } from "@/app/api/admin/creator-roadmap/material/route";
import {
  ROADMAP_MATERIAL_COURSE_TITLE,
  ROADMAP_MATERIAL_MODULE_TITLE,
} from "@/lib/creator/onboarding-roadmap-overrides";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/creator-roadmap/material", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  platformOrgMock.mockResolvedValue({ id: "ripple-org", isPlatformOrg: true });
  nextSortOrderMock.mockResolvedValue(3);
  prismaMock.lesson.create.mockResolvedValue({ id: "lesson-new" });
});

describe("POST /api/admin/creator-roadmap/material", () => {
  it("refuses anyone who is not a platform admin", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await POST(req({ title: "Connect your accounts" }));

    expect(res.status).toBe(403);
    // Nothing was resolved, nothing was written — the guard is the first thing
    // that runs, not a check bolted on after the org was already touched.
    expect(platformOrgMock).not.toHaveBeenCalled();
    expect(prismaMock.lesson.create).not.toHaveBeenCalled();
  });

  it("creates an UNPUBLISHED container in the platform org on the first call", async () => {
    prismaMock.course.findFirst.mockResolvedValue(null);
    prismaMock.course.create.mockResolvedValue({ id: "course-1" });
    prismaMock.courseModule.findFirst.mockResolvedValue(null);
    prismaMock.courseModule.create.mockResolvedValue({ id: "module-1" });

    const res = await POST(req({ title: "Connect your accounts" }));

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ lessonId: "lesson-new" });
    expect(prismaMock.course.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          brandId: "ripple-org",
          title: ROADMAP_MATERIAL_COURSE_TITLE,
          // Roadmap material is not a course anybody works through.
          published: false,
        },
      }),
    );
    expect(prismaMock.courseModule.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { courseId: "course-1", title: ROADMAP_MATERIAL_MODULE_TITLE },
      }),
    );
    expect(prismaMock.lesson.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { moduleId: "module-1", title: "Connect your accounts", sortOrder: 3 },
      }),
    );
  });

  it("reuses the container it already made, instead of one course per upload", async () => {
    prismaMock.course.findFirst.mockResolvedValue({ id: "course-1" });
    prismaMock.courseModule.findFirst.mockResolvedValue({ id: "module-1" });

    const res = await POST(req({ title: "Publish your first video" }));

    expect(res.status).toBe(201);
    expect(prismaMock.course.create).not.toHaveBeenCalled();
    expect(prismaMock.courseModule.create).not.toHaveBeenCalled();
    expect(prismaMock.lesson.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ moduleId: "module-1" }),
      }),
    );
  });

  it("refuses a request with no title rather than minting a nameless lesson", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(prismaMock.lesson.create).not.toHaveBeenCalled();
  });
});

/**
 * "Repurpose that for Ripple onboarding" is one column write, and every way it
 * can be quietly wrong is about WHO may do it and WHAT a second click does.
 *
 *  1. ADMIN ONLY. It moves a course out of a customer org's library. The guard
 *     has to be the first thing that runs, before the platform org is even
 *     resolved, so a refusal cannot leave a half-done side effect behind.
 *  2. IT MOVES INTO THE PLATFORM ORG AND STAYS UNPUBLISHED. Roadmap material is
 *     not a course a member works through, and `resolveCreatorStepMedia` scopes
 *     by the platform org — the move IS what makes the lessons attachable.
 *  3. A SECOND CLICK DOES NOT RE-RENAME. The title stays editable in the course
 *     builder afterwards, which is only true if adopting an already-adopted
 *     course leaves the title alone.
 *  4. THE ORIGIN ORG'S LIBRARY FILES DO NOT TRAVEL. `LessonOrgResource` points
 *     at an `OrgResource` with its own brandId and its own S3 key, and
 *     `resolveCreatorStepMedia` signs those into every creator's roadmap with
 *     no brand check. If the move leaves them attached, adopting a customer's
 *     course hands every creator a signed URL for that customer's private PDF.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireAdminMock, platformOrgMock, prismaMock } = vi.hoisted(() => ({
  requireAdminMock: vi.fn(),
  platformOrgMock: vi.fn(),
  prismaMock: {
    course: { findUnique: vi.fn(), update: vi.fn() },
    lessonOrgResource: { deleteMany: vi.fn() },
    // The route sends the detach and the move as ONE array transaction. The
    // mocked members resolve eagerly, so awaiting them all is a faithful stand-in.
    $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
  },
}));

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: requireAdminMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/platform-org", () => ({ getOrCreatePlatformOrg: platformOrgMock }));

import { POST } from "@/app/api/admin/creator-roadmap/adopt-course/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/creator-roadmap/adopt-course", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  platformOrgMock.mockResolvedValue({ id: "ripple-org", isPlatformOrg: true });
  prismaMock.lessonOrgResource.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.course.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "course-1",
    published: false,
    ...data,
  }));
});

describe("POST /api/admin/creator-roadmap/adopt-course", () => {
  it("refuses anyone who is not a platform admin, before touching anything", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await POST(req({ courseId: "course-1" }));

    expect(res.status).toBe(403);
    expect(prismaMock.course.findUnique).not.toHaveBeenCalled();
    expect(platformOrgMock).not.toHaveBeenCalled();
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("moves the course into the platform org, renames it, and keeps it unpublished", async () => {
    prismaMock.course.findUnique.mockResolvedValue({
      id: "course-1",
      brandId: "customer-org",
      title: "Feature Build Out for Organizations",
    });

    const res = await POST(req({ courseId: "course-1" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ alreadyAdopted: false });
    expect(prismaMock.course.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "course-1" },
        data: { brandId: "ripple-org", title: "Ripple onboarding", published: false },
      }),
    );
  });

  it("keeps a title the caller passes instead of the default name", async () => {
    prismaMock.course.findUnique.mockResolvedValue({
      id: "course-1",
      brandId: "customer-org",
      title: "Feature Build Out for Organizations",
    });

    await POST(req({ courseId: "course-1", title: "Ripple onboarding 2026" }));

    expect(prismaMock.course.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: "Ripple onboarding 2026" }),
      }),
    );
  });

  it("a second adopt is a no-op on the title, so an edit made afterwards survives", async () => {
    // The state after a first adopt PLUS someone renaming it in the course
    // builder. A blind re-rename here is exactly the silent edit-loss this
    // guards, and a double-click is enough to trigger it.
    prismaMock.course.findUnique.mockResolvedValue({
      id: "course-1",
      brandId: "ripple-org",
      title: "Ripple onboarding, 2026 cut",
    });

    const res = await POST(req({ courseId: "course-1" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ alreadyAdopted: true });
    expect(prismaMock.course.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          brandId: "ripple-org",
          title: "Ripple onboarding, 2026 cut",
          published: false,
        },
      }),
    );
  });

  it("detaches the origin org's library files in the same write as the move", async () => {
    prismaMock.course.findUnique.mockResolvedValue({
      id: "course-1",
      brandId: "customer-org",
      title: "Jomar Presentations",
    });
    prismaMock.lessonOrgResource.deleteMany.mockResolvedValue({ count: 2 });

    const res = await POST(req({ courseId: "course-1" }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ detachedForeignResources: 2 });
    // Scoped to THIS course's lessons, and only resources belonging to another
    // org — Ripple's own attachments survive, which is what keeps a re-adopt
    // a no-op.
    expect(prismaMock.lessonOrgResource.deleteMany).toHaveBeenCalledWith({
      where: {
        lesson: { module: { courseId: "course-1" } },
        resource: { brandId: { not: "ripple-org" } },
      },
    });
    // ONE transaction: the course is never in the platform org with a foreign
    // file still attached, not even for the width of a request.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.$transaction.mock.calls[0]![0]).toHaveLength(2);
  });

  it("404s an unknown course rather than creating one", async () => {
    prismaMock.course.findUnique.mockResolvedValue(null);
    const res = await POST(req({ courseId: "nope" }));
    expect(res.status).toBe(404);
    expect(prismaMock.course.update).not.toHaveBeenCalled();
    expect(prismaMock.lessonOrgResource.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses a request with no course id", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(prismaMock.course.findUnique).not.toHaveBeenCalled();
  });
});

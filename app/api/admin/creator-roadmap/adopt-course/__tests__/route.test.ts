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
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireAdminMock, platformOrgMock, prismaMock } = vi.hoisted(() => ({
  requireAdminMock: vi.fn(),
  platformOrgMock: vi.fn(),
  prismaMock: { course: { findUnique: vi.fn(), update: vi.fn() } },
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

  it("404s an unknown course rather than creating one", async () => {
    prismaMock.course.findUnique.mockResolvedValue(null);
    const res = await POST(req({ courseId: "nope" }));
    expect(res.status).toBe(404);
    expect(prismaMock.course.update).not.toHaveBeenCalled();
  });

  it("refuses a request with no course id", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(prismaMock.course.findUnique).not.toHaveBeenCalled();
  });
});

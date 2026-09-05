/**
 * `GET /api/community/courses?scope=all` — the ONE cross-tenant read in a file
 * whose whole job is to be `brandId`-scoped.
 *
 * It exists because adopting a course into the platform org (owner: *"There are
 * already courses, like the course 'Feature Build Out for Organizations'.
 * Repurpose that for Ripple onboarding in general."*) means first SEEING a
 * course that is not yours. Two things it must never become:
 *
 *  1. A WAY AROUND `requireOrgLeader`. A leader who adds `?scope=all` must get
 *     the admin guard's refusal, not every other org's library. The branch runs
 *     BEFORE `requireOrgLeader` precisely so it cannot be reached by holding an
 *     org seat, and this pins that it refuses rather than falls through.
 *  2. A SILENT DEFAULT. Without the parameter the route must behave exactly as
 *     it did — org-scoped, no admin check, no cross-org query.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireLeaderMock, requireAdminMock, getCoursesForLeaderMock, prismaMock } = vi.hoisted(
  () => ({
    requireLeaderMock: vi.fn(),
    requireAdminMock: vi.fn(),
    getCoursesForLeaderMock: vi.fn(),
    prismaMock: {
      course: { findMany: vi.fn() },
      user: { findMany: vi.fn() },
    },
  }),
);

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: requireLeaderMock }));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: requireAdminMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/community/courses", () => ({
  getCoursesForLeader: getCoursesForLeaderMock,
  nextLessonSortOrder: vi.fn(),
}));
vi.mock("@/lib/org/nav-feature-guard", () => ({ refuseHiddenNavFeature: vi.fn(async () => null) }));
vi.mock("@/lib/org/staff-write-guard", () => ({ refusePlatformStaffWrite: vi.fn(() => null) }));

import { GET } from "@/app/api/community/courses/route";

const req = (url: string) => new NextRequest(url);

beforeEach(() => {
  vi.clearAllMocks();
  requireLeaderMock.mockResolvedValue({ orgId: "org-1", userId: "user-1", error: null });
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  getCoursesForLeaderMock.mockResolvedValue([]);
});

describe("GET /api/community/courses?scope=all", () => {
  it("refuses a non-admin, and never reaches the cross-org query", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const res = await GET(req("http://localhost/api/community/courses?scope=all"));

    expect(res.status).toBe(403);
    expect(prismaMock.course.findMany).not.toHaveBeenCalled();
    // It must NOT quietly fall through to the org-scoped listing either: a
    // refused admin gets a refusal, not a smaller answer.
    expect(getCoursesForLeaderMock).not.toHaveBeenCalled();
  });

  it("returns every org's courses, each labelled with its library", async () => {
    prismaMock.course.findMany.mockResolvedValue([
      { brandId: "ripple-org" },
      { brandId: "acme-org" },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "ripple-org", name: "Ripple", email: "p@r.internal", isPlatformOrg: true },
      { id: "acme-org", name: "Acme Corp", email: "a@acme.test", isPlatformOrg: false },
    ]);
    getCoursesForLeaderMock.mockImplementation(async (brandId: string) => [
      { id: `course-${brandId}`, title: `Course of ${brandId}`, modules: [] },
    ]);

    const res = await GET(req("http://localhost/api/community/courses?scope=all"));
    const body = (await res.json()) as {
      courses: { id: string; orgName: string; isPlatformOrg: boolean }[];
    };

    expect(res.status).toBe(200);
    expect(body.courses).toHaveLength(2);
    expect(body.courses).toEqual([
      expect.objectContaining({ id: "course-ripple-org", orgName: "Ripple", isPlatformOrg: true }),
      expect.objectContaining({ id: "course-acme-org", orgName: "Acme Corp", isPlatformOrg: false }),
    ]);
  });

  it("without the parameter it is the org-scoped route it always was", async () => {
    const res = await GET(req("http://localhost/api/community/courses"));

    expect(res.status).toBe(200);
    expect(requireAdminMock).not.toHaveBeenCalled();
    expect(prismaMock.course.findMany).not.toHaveBeenCalled();
    expect(getCoursesForLeaderMock).toHaveBeenCalledWith("org-1", "COURSE");
  });
});

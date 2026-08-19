/**
 * HTTP boundary for the two course reorder routes:
 *   PUT /api/community/courses/modules/reorder
 *   PUT /api/community/courses/lessons/reorder
 *
 * `lib/community/__tests__/course-reorder.test.ts` covers the ordering
 * ALGORITHM; this covers what only the routes own — AUTHORISATION, the request
 * schema, and the exact status of each rejection. The authorisation cases are
 * the point: reordering is a write, and it must be gated by the same guard
 * every other module/lesson mutation uses, not a new weaker one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireOrgLeader: vi.fn(),
  findOwnedCourse: vi.fn(),
  findOwnedModule: vi.fn(),
  reorderCourseModules: vi.fn(),
  reorderModuleLessons: vi.fn(),
}));

vi.mock("@/lib/org/nav-feature-guard", () => ({
  // Wiring only: this suite is not about the Team-members visibility toggles,
  // and the real guard reads prisma. The gate itself is covered by
  // lib/org/__tests__/nav-feature-guard.test.ts.
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
  isNavFeatureVisible: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/community/auth", () => ({ requireOrgLeader: mocks.requireOrgLeader }));
vi.mock("@/lib/community/courses", () => ({
  findOwnedCourse: mocks.findOwnedCourse,
  findOwnedModule: mocks.findOwnedModule,
  reorderCourseModules: mocks.reorderCourseModules,
  reorderModuleLessons: mocks.reorderModuleLessons,
}));

import { PUT as PUT_MODULES } from "@/app/api/community/courses/modules/reorder/route";
import { PUT as PUT_LESSONS } from "@/app/api/community/courses/lessons/reorder/route";

function req(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const modReq = (b: unknown) => req("/api/community/courses/modules/reorder", b);
const lesReq = (b: unknown) => req("/api/community/courses/lessons/reorder", b);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgLeader.mockResolvedValue({ orgId: "org-1", error: null });
  mocks.findOwnedCourse.mockResolvedValue({ id: "course-1", kind: "COURSE" });
  mocks.findOwnedModule.mockResolvedValue({
    id: "mod-1",
    courseId: "course-1",
    course: { kind: "COURSE" },
  });
  mocks.reorderCourseModules.mockResolvedValue({ ok: true });
  mocks.reorderModuleLessons.mockResolvedValue({ ok: true });
});

describe("authorisation — only someone who may edit the course may reorder it", () => {
  it("modules: passes through the leader guard's rejection and never reorders", async () => {
    mocks.requireOrgLeader.mockResolvedValue({
      orgId: null,
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await PUT_MODULES(modReq({ courseId: "c1", moduleIds: ["a"] }));

    expect(res.status).toBe(401);
    expect(mocks.reorderCourseModules).not.toHaveBeenCalled();
  });

  it("lessons: passes through the leader guard's rejection and never reorders", async () => {
    mocks.requireOrgLeader.mockResolvedValue({
      orgId: null,
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await PUT_LESSONS(lesReq({ moduleId: "m1", lessonIds: ["a"] }));

    expect(res.status).toBe(401);
    expect(mocks.reorderModuleLessons).not.toHaveBeenCalled();
  });

  it("modules: 404s a course belonging to ANOTHER community, and writes nothing", async () => {
    mocks.findOwnedCourse.mockResolvedValue(null); // not owned by org-1

    const res = await PUT_MODULES(modReq({ courseId: "other-orgs-course", moduleIds: ["a"] }));

    expect(res.status).toBe(404);
    expect(mocks.reorderCourseModules).not.toHaveBeenCalled();
  });

  it("lessons: 404s a module belonging to ANOTHER community, and writes nothing", async () => {
    mocks.findOwnedModule.mockResolvedValue(null);

    const res = await PUT_LESSONS(lesReq({ moduleId: "other-orgs-module", lessonIds: ["a"] }));

    expect(res.status).toBe(404);
    expect(mocks.reorderModuleLessons).not.toHaveBeenCalled();
  });

  it("scopes the ownership check to the ACTING org, never to anything in the body", async () => {
    await PUT_MODULES(modReq({ courseId: "course-1", moduleIds: ["a"] }));
    expect(mocks.findOwnedCourse).toHaveBeenCalledWith("org-1", "course-1");

    await PUT_LESSONS(lesReq({ moduleId: "mod-1", lessonIds: ["a"] }));
    expect(mocks.findOwnedModule).toHaveBeenCalledWith("org-1", "mod-1");
  });

  it("checks ownership BEFORE touching the database", async () => {
    // Ordering matters: an unowned id must never reach a write path at all.
    mocks.findOwnedCourse.mockResolvedValue(null);
    await PUT_MODULES(modReq({ courseId: "x", moduleIds: ["a", "b"] }));
    expect(mocks.findOwnedCourse).toHaveBeenCalled();
    expect(mocks.reorderCourseModules).not.toHaveBeenCalled();
  });
});

describe("request schema", () => {
  it.each([
    ["missing courseId", { moduleIds: ["a"] }],
    ["missing moduleIds", { courseId: "c1" }],
    ["empty moduleIds", { courseId: "c1", moduleIds: [] }],
    ["non-string ids", { courseId: "c1", moduleIds: [1, 2] }],
  ])("modules: 400s on %s", async (_label, body) => {
    const res = await PUT_MODULES(modReq(body));
    expect(res.status).toBe(400);
    expect(mocks.reorderCourseModules).not.toHaveBeenCalled();
  });

  it.each([
    ["missing moduleId", { lessonIds: ["a"] }],
    ["empty lessonIds", { moduleId: "m1", lessonIds: [] }],
  ])("lessons: 400s on %s", async (_label, body) => {
    const res = await PUT_LESSONS(lesReq(body));
    expect(res.status).toBe(400);
    expect(mocks.reorderModuleLessons).not.toHaveBeenCalled();
  });

  it("400s on a malformed body rather than throwing", async () => {
    const bad = new NextRequest("http://localhost/api/community/courses/modules/reorder", {
      method: "PUT",
      body: "not json",
      headers: { "Content-Type": "application/json" },
    });
    expect((await PUT_MODULES(bad)).status).toBe(400);
  });

  it("caps the payload so one reorder can't blow the transaction timeout", async () => {
    const tooMany = Array.from({ length: 501 }, (_, i) => `m${i}`);
    const res = await PUT_MODULES(modReq({ courseId: "c1", moduleIds: tooMany }));
    expect(res.status).toBe(400);
    expect(mocks.reorderCourseModules).not.toHaveBeenCalled();
  });
});

describe("a stale view is a 409 the leader can act on, never a 500", () => {
  it("modules: incomplete_order → 409 carrying the reason", async () => {
    mocks.reorderCourseModules.mockResolvedValue({
      ok: false,
      reason: "incomplete_order",
      expected: 3,
      received: 2,
    });

    const res = await PUT_MODULES(modReq({ courseId: "c1", moduleIds: ["a", "b"] }));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("incomplete_order");
    expect(body.expected).toBe(3);
    expect(body.error).toMatch(/reload/i);
  });

  it("lessons: stale_order → 409, not a 500", async () => {
    mocks.reorderModuleLessons.mockResolvedValue({
      ok: false,
      reason: "stale_order",
      expected: 2,
      received: 2,
    });

    const res = await PUT_LESSONS(lesReq({ moduleId: "m1", lessonIds: ["a", "b"] }));

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("stale_order");
  });
});

describe("the happy path", () => {
  it("modules: forwards the exact submitted order to the data layer", async () => {
    const res = await PUT_MODULES(modReq({ courseId: "course-1", moduleIds: ["c", "a", "b"] }));
    expect(res.status).toBe(200);
    expect(mocks.reorderCourseModules).toHaveBeenCalledWith("course-1", ["c", "a", "b"]);
  });

  it("lessons: forwards the exact submitted order to the data layer", async () => {
    const res = await PUT_LESSONS(lesReq({ moduleId: "mod-1", lessonIds: ["l2", "l1"] }));
    expect(res.status).toBe(200);
    expect(mocks.reorderModuleLessons).toHaveBeenCalledWith("mod-1", ["l2", "l1"]);
  });
});

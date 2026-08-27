/**
 * Access tests for the RIPPLE EDITOR-TRAINING COURSE (owner, 2026-08-14).
 *
 * The course is an ordinary `Course` row whose `brandId` is THE PLATFORM ORG,
 * so there is no new course system and no schema change. Everything that could
 * go wrong is therefore an AUTHORIZATION question, and this file pins all of it:
 *
 *   1. an ADMIN may mutate it (and writes it to the platform org, not elsewhere);
 *   2. a non-admin EDITOR may NOT mutate it;
 *   3. an approved, active editor may READ it;
 *   4. a random creator may NOT read it;
 *   5. it cannot leak INTO a customer org (a customer leader's reads/writes stay
 *      keyed to their own org id);
 *   6. a customer org's course cannot leak OUT to editors (the editor admission
 *      is inert for every org id that is not the platform org, and is opt-in per
 *      call site).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireOrgSessionMock,
  requireOrgStaffSessionMock,
  requireAdminMock,
  getOrCreatePlatformOrgMock,
  resolveActingUserIdMock,
  resolveStudentViewMock,
  isPlatformCourseOrgMock,
  approvedEditorSinceMock,
  prismaMock,
  adminPlatformScopeHeaderState,
} = vi.hoisted(() => ({
  requireOrgSessionMock: vi.fn(),
  requireOrgStaffSessionMock: vi.fn(),
  requireAdminMock: vi.fn(),
  getOrCreatePlatformOrgMock: vi.fn(),
  resolveActingUserIdMock: vi.fn(),
  resolveStudentViewMock: vi.fn(),
  isPlatformCourseOrgMock: vi.fn(),
  approvedEditorSinceMock: vi.fn(),
  prismaMock: {
    user: { findUnique: vi.fn(), findFirst: vi.fn() },
    course: { create: vi.fn(), findMany: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    // ⬅️ `findUnique` added with production's staff fallback: requireOrgLeader
    // ({ allowStaff: true }) re-checks the seat through requireOrgStaffSession,
    // which reads this. Absent, every POST 500'd on "not a function".
    brandTeamMember: { findMany: vi.fn(), findUnique: vi.fn() },
  },
  // The ADMIN panel's Editor Course tab signal (lib/community/admin-platform-scope.ts).
  // Defaults to absent, matching what a real request without it does (headers()
  // outside a request scope throws, which requireOrgLeader treats as "no signal").
  adminPlatformScopeHeaderState: { value: null as string | null },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: requireAdminMock }));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: getOrCreatePlatformOrgMock,
}));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: resolveActingUserIdMock,
}));
vi.mock("@/lib/community/student-view", () => ({
  resolveStudentView: resolveStudentViewMock,
}));
vi.mock("@/lib/editor/course-access", () => ({
  isPlatformCourseOrg: isPlatformCourseOrgMock,
  approvedEditorSince: approvedEditorSinceMock,
}));
// requireOrgSession is what refuses staff-only seats; stubbed here so each test
// states the session it is describing. Its own EDITOR refusal is asserted
// separately below against the REAL module.
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: requireOrgSessionMock,
  // The staff fallback the content guard opts into (owner, 2026-08-19): a
  // VA / EDITOR / HEAD_EDITOR seat may read AND add the org's Resources and
  // Recorded calls. Only reached after requireOrgSession has already 403'd,
  // so the default refusal below preserves every existing case.
  requireOrgStaffSession: requireOrgStaffSessionMock,
}));
vi.mock("next/headers", () => ({
  headers: () => ({
    get: (key: string) =>
      key === "x-admin-platform-scope" ? adminPlatformScopeHeaderState.value : null,
  }),
}));

import { requireOrgLeader } from "@/lib/community/auth";
import { requireCommunityMember } from "@/lib/community/member-access";
import { GET as listCourses, POST as createCourse } from "@/app/api/community/courses/route";

const PLATFORM_ORG = "platform-org-id";
const CUSTOMER_ORG = "customer-org-id";

/** A `requireOrgSession` refusal — what an admin, an editor, and a creator all get. */
function noOrgSession() {
  return {
    userId: null,
    brandId: null,
    teamRole: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  };
}

function jsonReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/courses", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  adminPlatformScopeHeaderState.value = null;
  requireAdminMock.mockResolvedValue({ userId: null, error: NextResponse.json({}, { status: 403 }) });
  // The staff fallback REFUSES by default, so every case below reaches its
  // existing verdict through the path it always did. A case that wants the
  // staff arm overrides it explicitly.
  requireOrgStaffSessionMock.mockResolvedValue({
    orgId: null,
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });
  getOrCreatePlatformOrgMock.mockResolvedValue({ id: PLATFORM_ORG, isPlatformOrg: true });
  prismaMock.user.findUnique.mockResolvedValue({
    orgType: "BRAND",
    brandName: "Ripple",
    roadmapEnabled: false,
  });
  prismaMock.course.findMany.mockResolvedValue([]);
  resolveStudentViewMock.mockResolvedValue({ active: false });
});

/* ── 1 + 5. ADMIN MUTATION, PINNED TO THE PLATFORM ORG ──────────────────── */

describe("admin manages the editor course", () => {
  it("an admin with no org session resolves THE PLATFORM ORG", async () => {
    requireOrgSessionMock.mockResolvedValue(noOrgSession());
    requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });

    const leader = await requireOrgLeader();
    expect(leader.error).toBeNull();
    expect(leader.orgId).toBe(PLATFORM_ORG);
  });

  it("POST /api/community/courses as an admin creates the course ON the platform org", async () => {
    requireOrgSessionMock.mockResolvedValue(noOrgSession());
    requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
    prismaMock.course.create.mockResolvedValue({ id: "c1" });

    const res = await createCourse(jsonReq({ title: "Editing UGC 101" }));
    expect(res.status).toBe(201);
    expect(prismaMock.course.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ brandId: PLATFORM_ORG }),
      }),
    );
  });

  it("a real org leader is UNAFFECTED off the admin surface — still their own org, never the platform org", async () => {
    requireOrgSessionMock.mockResolvedValue({
      userId: "owner-1",
      brandId: CUSTOMER_ORG,
      teamRole: "OWNER",
      error: null,
    });
    // Even if this session ALSO belongs to an admin, WITHOUT the admin-tab
    // signal the platform branch is unreachable: it only runs after
    // requireOrgSession has already refused, or the header is present.
    requireAdminMock.mockResolvedValue({ userId: "owner-1", error: null });

    const leader = await requireOrgLeader();
    expect(leader.orgId).toBe(CUSTOMER_ORG);
    expect(getOrCreatePlatformOrgMock).not.toHaveBeenCalled();
  });

  /**
   * THE OWNER-REPORTED BUG, reproduced end-to-end through the real route: an
   * admin's OWN account also leads a real community org ("UGM" in the report)
   * — role=BRAND on that very account, or a BrandTeamMember seat — so
   * requireOrgSession succeeds and the old platform-org fallback (which only
   * ran on a REFUSAL) never fired. The admin tabs now send
   * ADMIN_PLATFORM_SCOPE_HEADER; requireOrgLeader must resolve the platform
   * org DESPITE requireOrgSession also succeeding.
   */
  it("ADMIN PLATFORM SCOPE header: an admin whose own account ALSO leads a real org still gets the PLATFORM org", async () => {
    adminPlatformScopeHeaderState.value = "1";
    requireAdminMock.mockResolvedValue({ userId: "owner-1", error: null });
    // The admin's own account resolves a REAL org here — exactly the UGM case.
    requireOrgSessionMock.mockResolvedValue({
      userId: "owner-1",
      brandId: CUSTOMER_ORG,
      teamRole: "OWNER",
      error: null,
    });

    const leader = await requireOrgLeader();
    expect(leader.error).toBeNull();
    expect(leader.orgId).toBe(PLATFORM_ORG);
    expect(leader.orgId).not.toBe(CUSTOMER_ORG);
    // Resolved via the platform-admin path, never fell through to the
    // customer org's session.
    expect(requireOrgSessionMock).not.toHaveBeenCalled();
  });

  it("ADMIN PLATFORM SCOPE header + POST: the course is created ON the platform org, not the admin's own led org", async () => {
    adminPlatformScopeHeaderState.value = "1";
    requireAdminMock.mockResolvedValue({ userId: "owner-1", error: null });
    requireOrgSessionMock.mockResolvedValue({
      userId: "owner-1",
      brandId: CUSTOMER_ORG,
      teamRole: "OWNER",
      error: null,
    });
    prismaMock.course.create.mockResolvedValue({ id: "c1" });

    const res = await createCourse(jsonReq({ title: "Editing UGC 101" }));
    expect(res.status).toBe(201);
    expect(prismaMock.course.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ brandId: PLATFORM_ORG }),
      }),
    );
  });

  it("the header is INERT for a non-admin — a real leader who is not an admin is unaffected even with the header set", async () => {
    adminPlatformScopeHeaderState.value = "1";
    // requireAdmin refuses (the beforeEach default) — this is a real leader,
    // not an admin, so the header must buy them nothing.
    requireOrgSessionMock.mockResolvedValue({
      userId: "leader-1",
      brandId: CUSTOMER_ORG,
      teamRole: "OWNER",
      error: null,
    });

    const leader = await requireOrgLeader();
    expect(leader.orgId).toBe(CUSTOMER_ORG);
    expect(getOrCreatePlatformOrgMock).not.toHaveBeenCalled();
  });

  it("a customer leader's course LIST is keyed to their own org id (no platform rows)", async () => {
    requireOrgSessionMock.mockResolvedValue({
      userId: "owner-1",
      brandId: CUSTOMER_ORG,
      teamRole: "OWNER",
      error: null,
    });
    // GET reads `?kind=` off the request (production), so it takes one.
    await listCourses(
      new NextRequest("http://localhost/api/community/courses"),
    );
    // The `kind` discriminator is production's — Recorded calls is a Course
    // twin with its own nav row, so the list is keyed on both. Still spelled
    // as the EXACT where, not an objectContaining, so a widened clause (an OR
    // that also admits platform rows) still fails this.
    expect(prismaMock.course.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: CUSTOMER_ORG, kind: "COURSE" },
      }),
    );
  });
});

/* ── 2. A NON-ADMIN EDITOR MAY NOT MUTATE ───────────────────────────────── */

describe("a non-admin editor cannot mutate the editor course", () => {
  it("no org session + not an admin → the original refusal stands", async () => {
    requireOrgSessionMock.mockResolvedValue(noOrgSession());
    // requireAdmin refuses (the beforeEach default) — this IS an editor.
    const leader = await requireOrgLeader();
    expect(leader.error).not.toBeNull();
    expect(leader.error!.status).toBe(403);
    expect(leader.orgId).toBeNull();
  });

  it("POST /api/community/courses as a non-admin editor → 403, nothing written", async () => {
    requireOrgSessionMock.mockResolvedValue(noOrgSession());
    const res = await createCourse(jsonReq({ title: "hijack" }));
    expect(res.status).toBe(403);
    expect(prismaMock.course.create).not.toHaveBeenCalled();
  });

  it("requireOrgSession never admits an EDITOR/HEAD_EDITOR seat in the first place", async () => {
    // The REAL module, not the stub — this is the fact the case above rests on.
    vi.doUnmock("@/lib/brand-auth");
    vi.resetModules();
    vi.doMock("next-auth", () => ({
      getServerSession: vi.fn().mockResolvedValue({ user: { id: "editor-1", role: "CREATOR" } }),
    }));
    vi.doMock("@/lib/admin/effective-user", () => ({
      resolveEffectiveSession: vi.fn(async (s: unknown) => ({ session: s })),
    }));
    prismaMock.brandTeamMember.findMany.mockResolvedValue([]);

    const { requireOrgSession } = await import("@/lib/brand-auth");
    const result = await requireOrgSession();

    const where = prismaMock.brandTeamMember.findMany.mock.calls[0]![0].where;
    expect(where.role.in).toEqual(["OWNER", "MANAGER"]);
    expect(where.role.in).not.toContain("EDITOR");
    expect(where.role.in).not.toContain("HEAD_EDITOR");
    expect(result.error!.status).toBe(403);

    vi.resetModules();
  });
});

/* ── 3, 4, 6. THE LEARNER SIDE ──────────────────────────────────────────── */

describe("who may READ the editor course", () => {
  beforeEach(() => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: "editor-1",
      sessionUserId: "editor-1",
      impersonating: false,
      leaderId: null,
      error: null,
    });
    // Never a BrandMembership — an editor is not a community member.
    prismaMock.brandMembership.findUnique.mockResolvedValue(null);
  });

  it("an approved, active editor is admitted to the PLATFORM org's course", async () => {
    isPlatformCourseOrgMock.mockResolvedValue(true);
    approvedEditorSinceMock.mockResolvedValue(new Date("2026-08-01"));

    const res = await requireCommunityMember(PLATFORM_ORG, {
      allowPlatformEditor: true,
    });
    expect(res.error).toBeNull();
    // Progress is keyed on the editor's OWN id, so their progress is their own.
    expect(res.memberId).toBe("editor-1");
  });

  it("a pending applicant or revoked editor is refused (403)", async () => {
    isPlatformCourseOrgMock.mockResolvedValue(true);
    approvedEditorSinceMock.mockResolvedValue(null);

    const res = await requireCommunityMember(PLATFORM_ORG, {
      allowPlatformEditor: true,
    });
    expect(res.error).not.toBeNull();
    expect(res.error!.status).toBe(403);
    expect(res.memberId).toBeNull();
  });

  it("a random creator (no editor profile, no membership) is refused (403)", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: "creator-9",
      sessionUserId: "creator-9",
      impersonating: false,
      leaderId: null,
      error: null,
    });
    isPlatformCourseOrgMock.mockResolvedValue(true);
    approvedEditorSinceMock.mockResolvedValue(null);

    const res = await requireCommunityMember(PLATFORM_ORG, {
      allowPlatformEditor: true,
    });
    expect(res.error!.status).toBe(403);
  });

  it("NO LEAK OUT: an approved editor is still refused a CUSTOMER org's course", async () => {
    isPlatformCourseOrgMock.mockResolvedValue(false);
    approvedEditorSinceMock.mockResolvedValue(new Date("2026-08-01"));

    const res = await requireCommunityMember(CUSTOMER_ORG, {
      allowPlatformEditor: true,
    });
    expect(res.error!.status).toBe(403);
    // The editor predicate is never even consulted for a non-platform org.
    expect(approvedEditorSinceMock).not.toHaveBeenCalled();
  });

  it("the admission is OPT-IN: without the flag, even an approved editor is refused", async () => {
    isPlatformCourseOrgMock.mockResolvedValue(true);
    approvedEditorSinceMock.mockResolvedValue(new Date("2026-08-01"));

    const res = await requireCommunityMember(PLATFORM_ORG);
    expect(res.error!.status).toBe(403);
    expect(isPlatformCourseOrgMock).not.toHaveBeenCalled();
  });

  it("an impersonated 'view as' bound to another org is 404'd before any editor check", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: "member-3",
      sessionUserId: "leader-1",
      impersonating: true,
      leaderId: CUSTOMER_ORG,
      error: null,
    });
    const res = await requireCommunityMember(PLATFORM_ORG, {
      allowPlatformEditor: true,
    });
    expect(res.error!.status).toBe(404);
    expect(isPlatformCourseOrgMock).not.toHaveBeenCalled();
  });
});

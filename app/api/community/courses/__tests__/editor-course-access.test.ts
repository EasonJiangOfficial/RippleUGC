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
  requireAdminMock,
  getOrCreatePlatformOrgMock,
  resolveActingUserIdMock,
  resolveStudentViewMock,
  isPlatformCourseOrgMock,
  approvedEditorSinceMock,
  prismaMock,
} = vi.hoisted(() => ({
  requireOrgSessionMock: vi.fn(),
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
    brandTeamMember: { findMany: vi.fn() },
  },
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
  requireAdminMock.mockResolvedValue({ userId: null, error: NextResponse.json({}, { status: 403 }) });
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

  it("a real org leader is UNAFFECTED — still their own org, never the platform org", async () => {
    requireOrgSessionMock.mockResolvedValue({
      userId: "owner-1",
      brandId: CUSTOMER_ORG,
      teamRole: "OWNER",
      error: null,
    });
    // Even if this session ALSO belonged to an admin, the platform branch is
    // unreachable: it only runs after requireOrgSession has already refused.
    requireAdminMock.mockResolvedValue({ userId: "owner-1", error: null });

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
    await listCourses();
    expect(prismaMock.course.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: CUSTOMER_ORG } }),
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

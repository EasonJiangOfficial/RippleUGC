/**
 * POST /api/community/[communityId]/student-view — start a "Student view".
 * POST /api/community/student-view/exit                — end it.
 *
 * Security matrix: no-nesting (admin act-as / View-as / role-preview), the
 * SELF-SCOPING refusal (you may only preview a community you own or staff —
 * a stranger's community is a 404, never an existence oracle), the audit row +
 * signed cookie on the happy path, and a clean exit that clears the cookie and
 * closes only the CALLER's own row. jose signs live with a test NEXTAUTH_SECRET.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env.NEXTAUTH_SECRET = "test-secret-for-student-view-route";

const mockGuardAdmin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdmin(),
}));

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
  communityStudentViewSession: { create: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockCookieStore = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mockCookieStore.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

import { NextRequest } from "next/server";
import { POST as START } from "@/app/api/community/[communityId]/student-view/route";
import { POST as EXIT } from "@/app/api/community/student-view/exit/route";
import {
  STUDENT_VIEW_COOKIE,
  signStudentViewToken,
  verifyStudentViewToken,
} from "@/lib/community/student-view-cookie";

const MY_COMMUNITY = "community-mine";
const OTHER_COMMUNITY = "community-theirs";
const ME = "user-me";
const PREVIEW_ID = "preview-1";

function start(
  communityId: string,
  opts: { cookie?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  return START(
    new NextRequest(`http://localhost/api/community/${communityId}/student-view`, {
      method: "POST",
      headers,
    }),
    { params: Promise.resolve({ communityId }) },
  );
}

/** The caller is a signed-in user who OWNS MY_COMMUNITY via an OWNER seat. */
function seedOwnerOfMine() {
  mockRequireSession.mockResolvedValue({ userId: ME, error: null });
  mockPrisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
  });
  mockPrisma.brandTeamMember.findUnique.mockImplementation(
    async (args: { where: { brandId_userId: { brandId: string } } }) =>
      args.where.brandId_userId.brandId === MY_COMMUNITY
        ? { role: "OWNER" }
        : null,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCookieStore.clear();
  mockGuardAdmin.mockResolvedValue(null);
  mockPrisma.communityStudentViewSession.create.mockResolvedValue({
    id: PREVIEW_ID,
  });
  mockPrisma.communityStudentViewSession.updateMany.mockResolvedValue({
    count: 0,
  });
  seedOwnerOfMine();
});

describe("POST /api/community/[communityId]/student-view — entering", () => {
  it("mints an audit row + signed httpOnly cookie for a community the caller OWNS", async () => {
    const res = await start(MY_COMMUNITY);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      relation: "OWNER",
      redirect: `/community-view/${MY_COMMUNITY}`,
    });

    expect(mockPrisma.communityStudentViewSession.create).toHaveBeenCalledWith({
      data: {
        communityId: MY_COMMUNITY,
        viewerUserId: ME,
        relation: "OWNER",
      },
      select: { id: true },
    });

    const setCookie = res.cookies.get(STUDENT_VIEW_COOKIE);
    expect(setCookie?.httpOnly).toBe(true);
    const claim = await verifyStudentViewToken(setCookie?.value);
    expect(claim).toMatchObject({
      previewId: PREVIEW_ID,
      communityId: MY_COMMUNITY,
      viewerUserId: ME,
      relation: "OWNER",
    });
  });

  it("mints for a STAFF seat too (capability is own-or-staff; the sidebar just doesn't surface it)", async () => {
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue({ role: "MANAGER" });
    const res = await start(MY_COMMUNITY);
    expect(res.status).toBe(200);
    expect((await res.json()).relation).toBe("STAFF");
  });

  it("ends any earlier live preview first, scoped to the CALLER (one live preview per viewer)", async () => {
    await start(MY_COMMUNITY);
    expect(
      mockPrisma.communityStudentViewSession.updateMany,
    ).toHaveBeenCalledWith({
      where: { viewerUserId: ME, endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
  });

  // ── The mandatory self-scoping test ──────────────────────────────────────
  it("REFUSES a community the caller neither owns nor staffs — 404, no audit row, no cookie", async () => {
    // The caller holds no seat on OTHER_COMMUNITY (seeded impl returns null).
    const res = await start(OTHER_COMMUNITY);
    expect(res.status).toBe(404);
    expect(mockPrisma.communityStudentViewSession.create).not.toHaveBeenCalled();
    expect(res.cookies.get(STUDENT_VIEW_COOKIE)).toBeUndefined();
  });

  it("gives a STRANGER the same 404 as a non-existent community (never an existence oracle)", async () => {
    mockPrisma.brandTeamMember.findUnique.mockResolvedValue(null);
    const real = await start(MY_COMMUNITY);
    mockPrisma.user.findUnique.mockResolvedValue(null);
    const missing = await start("does-not-exist");
    expect(real.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await real.json()).toEqual(await missing.json());
  });

  it("refuses a BRAND org (only COMMUNITY orgs have a member surface to preview)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "BRAND",
    });
    expect((await start(MY_COMMUNITY)).status).toBe(404);
  });

  it("401s an unauthenticated caller before any DB write", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });
    const res = await start(MY_COMMUNITY);
    expect(res.status).toBe(401);
    expect(mockPrisma.communityStudentViewSession.create).not.toHaveBeenCalled();
  });

  it("NO NESTING: refuses under a live leader 'View as'", async () => {
    const res = await start(MY_COMMUNITY, { cookie: "rc_impersonate=live" });
    expect(res.status).toBe(403);
    expect(mockPrisma.communityStudentViewSession.create).not.toHaveBeenCalled();
  });

  it("NO NESTING: refuses under a live 'Preview as a role' (two stacked read-only banners would be ambiguous)", async () => {
    const res = await start(MY_COMMUNITY, { cookie: "rc_preview_role=live" });
    expect(res.status).toBe(403);
    expect(mockPrisma.communityStudentViewSession.create).not.toHaveBeenCalled();
  });

  it("NO NESTING: yields to the admin act-as guard", async () => {
    mockGuardAdmin.mockResolvedValue(
      new Response(JSON.stringify({ error: "blocked" }), { status: 403 }),
    );
    const res = await start(MY_COMMUNITY);
    expect(res.status).toBe(403);
    expect(mockPrisma.communityStudentViewSession.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/community/student-view/exit — leaving", () => {
  beforeEach(async () => {
    mockRequireSession.mockResolvedValue({ userId: ME, error: null });
    mockCookieStore.set(
      STUDENT_VIEW_COOKIE,
      await signStudentViewToken({
        previewId: PREVIEW_ID,
        communityId: MY_COMMUNITY,
        viewerUserId: ME,
        relation: "OWNER",
      }),
    );
  });

  it("closes the caller's OWN live audit row and clears the cookie", async () => {
    const res = await EXIT(new NextRequest("http://localhost/api/community/student-view/exit", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(
      mockPrisma.communityStudentViewSession.updateMany,
    ).toHaveBeenCalledWith({
      where: { id: PREVIEW_ID, viewerUserId: ME, endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
    const cleared = res.cookies.get(STUDENT_VIEW_COOKIE);
    expect(cleared?.value).toBe("");
    expect(cleared?.maxAge).toBe(0);
  });

  it("cannot end SOMEONE ELSE's preview — the update is scoped to the live session user", async () => {
    mockRequireSession.mockResolvedValue({ userId: "someone-else", error: null });
    await EXIT(new NextRequest("http://localhost/api/community/student-view/exit", { method: "POST" }));
    expect(
      mockPrisma.communityStudentViewSession.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ viewerUserId: "someone-else" }),
      }),
    );
  });

  it("401s an anonymous caller", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
      }),
    });
    expect((await EXIT(new NextRequest("http://localhost/api/community/student-view/exit", { method: "POST" }))).status).toBe(401);
  });

  it("still clears the cookie when the audit update throws (the cookie clear is authoritative)", async () => {
    mockPrisma.communityStudentViewSession.updateMany.mockRejectedValue(
      new Error("db down"),
    );
    const res = await EXIT(new NextRequest("http://localhost/api/community/student-view/exit", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(res.cookies.get(STUDENT_VIEW_COOKIE)?.maxAge).toBe(0);
  });
});

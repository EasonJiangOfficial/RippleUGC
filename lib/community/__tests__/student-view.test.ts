/**
 * lib/community/__tests__/student-view.test.ts — the "Student view" enforcement
 * chokepoint.
 *
 * This preview is the ONE exception to *"a leader hitting a member route as
 * themselves is NOT a member of their own community"*, so every invariant that
 * keeps it narrow is pinned here:
 *
 *  - SELF-SCOPED: the returned member id is always the VIEWER's own.
 *  - COMMUNITY-BOUND: a cookie minted for community A never unlocks B.
 *  - VIEWER-BOUND: a cookie replayed in another user's browser is inert.
 *  - LIVE STANDING: losing the seat mid-session kills the preview.
 *  - LIVE AUDIT ROW: ending the row server-side revokes the preview.
 *  - NO NESTING: an active View-as / admin act-as makes the preview yield.
 *  - FAIL-CLOSED: any DB error resolves to "not previewing".
 *
 * prisma + next/headers are mocked (repo convention).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandTeamMember: { findUnique: vi.fn() },
    communityStudentViewSession: { findFirst: vi.fn() },
  },
  cookieStore: new Map<string, string>(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mocks.cookieStore.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

import {
  resolveCommunityRelation,
  resolveStudentView,
} from "@/lib/community/student-view";
import {
  STUDENT_VIEW_COOKIE,
  signStudentViewToken,
} from "@/lib/community/student-view-cookie";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

const COMMUNITY_A = "community-a";
const COMMUNITY_B = "community-b";
const OWNER = "owner-1";
const OUTSIDER = "outsider-1";
const PREVIEW_ID = "preview-1";
const STARTED_AT = new Date("2026-07-24T00:00:00Z");

/** A live community org row. */
function communityOrg() {
  return { role: "BRAND", orgType: "COMMUNITY" };
}

async function seedCookie(claim: {
  previewId?: string;
  communityId?: string;
  viewerUserId?: string;
  relation?: "OWNER" | "STAFF";
}) {
  const token = await signStudentViewToken({
    previewId: claim.previewId ?? PREVIEW_ID,
    communityId: claim.communityId ?? COMMUNITY_A,
    viewerUserId: claim.viewerUserId ?? OWNER,
    relation: claim.relation ?? "OWNER",
  });
  mocks.cookieStore.set(STUDENT_VIEW_COOKIE, token);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookieStore.clear();
  process.env.NEXTAUTH_SECRET = "test-secret-for-student-view";
  // Default happy path: a real community, the viewer holds an OWNER seat, and
  // the audit row is live.
  mocks.prisma.user.findUnique.mockResolvedValue(communityOrg());
  mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({ role: "OWNER" });
  mocks.prisma.communityStudentViewSession.findFirst.mockResolvedValue({
    startedAt: STARTED_AT,
  });
});

describe("resolveCommunityRelation — who may preview at all", () => {
  it("returns OWNER for the community org account logged in as ITSELF (it holds no team seat for itself)", async () => {
    const relation = await resolveCommunityRelation(COMMUNITY_A, COMMUNITY_A);
    expect(relation).toBe("OWNER");
    // Resolved without needing a seat row at all.
    expect(mocks.prisma.brandTeamMember.findUnique).not.toHaveBeenCalled();
  });

  it("returns OWNER for an OWNER team seat", async () => {
    expect(await resolveCommunityRelation(COMMUNITY_A, OWNER)).toBe("OWNER");
  });

  it.each(["MANAGER", "HEAD_EDITOR", "EDITOR", "VA"])(
    "returns STAFF for a %s seat",
    async (role) => {
      mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({ role });
      expect(await resolveCommunityRelation(COMMUNITY_A, OWNER)).toBe("STAFF");
    },
  );

  it("returns null for a user with NO seat (an outsider may never preview)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);
    expect(await resolveCommunityRelation(COMMUNITY_A, OUTSIDER)).toBeNull();
  });

  it("returns null for a BRAND org (not a community) — never an existence oracle for non-community rows", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "BRAND",
    });
    expect(await resolveCommunityRelation(COMMUNITY_A, OWNER)).toBeNull();
    expect(mocks.prisma.brandTeamMember.findUnique).not.toHaveBeenCalled();
  });

  it("returns null for a missing org row", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    expect(await resolveCommunityRelation(COMMUNITY_A, OWNER)).toBeNull();
  });

  it("returns null when the id belongs to a plain (non-BRAND) user", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR",
      orgType: "COMMUNITY",
    });
    expect(await resolveCommunityRelation(COMMUNITY_A, OWNER)).toBeNull();
  });
});

describe("resolveStudentView — the happy path", () => {
  it("activates for the owner of the bound community and returns the VIEWER's own id", async () => {
    await seedCookie({});
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(true);
    if (!state.active) return;
    expect(state.viewerUserId).toBe(OWNER);
    expect(state.communityId).toBe(COMMUNITY_A);
    expect(state.relation).toBe("OWNER");
  });

  it("anchors joinedAt to the preview's OWN start time (a brand-new student's day 1)", async () => {
    await seedCookie({});
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active && state.joinedAt).toEqual(STARTED_AT);
  });

  it("reports the LIVE standing, not the standing minted into the cookie", async () => {
    // Cookie says OWNER; the seat has since been downgraded to MANAGER.
    await seedCookie({ relation: "OWNER" });
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      role: "MANAGER",
    });
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active && state.relation).toBe("STAFF");
  });
});

describe("resolveStudentView — the boundaries", () => {
  it("is inert with no cookie at all (off-preview behavior is unchanged)", async () => {
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
    expect(
      mocks.prisma.communityStudentViewSession.findFirst,
    ).not.toHaveBeenCalled();
  });

  it("COMMUNITY-BOUND: a cookie minted for A does NOT unlock community B", async () => {
    await seedCookie({ communityId: COMMUNITY_A });
    const state = await resolveStudentView(COMMUNITY_B, OWNER);
    expect(state.active).toBe(false);
    expect(
      mocks.prisma.communityStudentViewSession.findFirst,
    ).not.toHaveBeenCalled();
  });

  it("VIEWER-BOUND: the owner's cookie is inert in a DIFFERENT user's session (stolen/replayed cookie)", async () => {
    await seedCookie({ viewerUserId: OWNER });
    const state = await resolveStudentView(COMMUNITY_A, OUTSIDER);
    expect(state.active).toBe(false);
    expect(
      mocks.prisma.communityStudentViewSession.findFirst,
    ).not.toHaveBeenCalled();
  });

  it("LIVE STANDING: a viewer whose seat was REMOVED mid-preview loses it immediately", async () => {
    await seedCookie({});
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });

  it("LIVE AUDIT ROW: an ended (revoked) session stops the preview even with a valid cookie", async () => {
    await seedCookie({});
    mocks.prisma.communityStudentViewSession.findFirst.mockResolvedValue(null);
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });

  it("scopes the audit lookup to the community AND the viewer AND endedAt: null", async () => {
    await seedCookie({});
    await resolveStudentView(COMMUNITY_A, OWNER);
    expect(
      mocks.prisma.communityStudentViewSession.findFirst,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: PREVIEW_ID,
          communityId: COMMUNITY_A,
          viewerUserId: OWNER,
          endedAt: null,
        },
      }),
    );
  });

  it("NO NESTING: yields entirely while a leader 'View as' cookie is present", async () => {
    await seedCookie({});
    mocks.cookieStore.set(IMPERSONATION_COOKIE, "some-view-as-token");
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });

  it("NO NESTING: yields entirely while an admin 'Log in as' cookie is present", async () => {
    await seedCookie({});
    mocks.cookieStore.set(ADMIN_IMPERSONATION_COOKIE, "some-admin-token");
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });

  it("is inert with no session user (an anonymous caller can never hold a preview)", async () => {
    await seedCookie({});
    expect((await resolveStudentView(COMMUNITY_A, null)).active).toBe(false);
    expect((await resolveStudentView(COMMUNITY_A, undefined)).active).toBe(false);
  });

  it("rejects a tampered / garbage cookie value", async () => {
    mocks.cookieStore.set(STUDENT_VIEW_COOKIE, "not-a-jwt");
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });

  it("rejects a token signed for a DIFFERENT audience (a replayed preview-role / view-as token)", async () => {
    const { SignJWT } = await import("jose");
    const foreign = await new SignJWT({
      previewId: PREVIEW_ID,
      communityId: COMMUNITY_A,
      viewerUserId: OWNER,
      relation: "OWNER",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("rippleugc:preview-role")
      .setIssuedAt()
      .setExpirationTime("30m")
      .sign(new TextEncoder().encode(process.env.NEXTAUTH_SECRET!));
    mocks.cookieStore.set(STUDENT_VIEW_COOKIE, foreign);
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });

  it("FAIL-CLOSED: a DB error resolves to 'not previewing', never to an active preview", async () => {
    await seedCookie({});
    mocks.prisma.communityStudentViewSession.findFirst.mockRejectedValue(
      new Error("db down"),
    );
    const state = await resolveStudentView(COMMUNITY_A, OWNER);
    expect(state.active).toBe(false);
  });
});

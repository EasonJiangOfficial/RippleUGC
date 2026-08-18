/**
 * Tenancy contract for `requireEditor` (lib/editor/auth.ts) — the SINGLE
 * chokepoint every /api/editor/* route and the /editor page authorise through.
 *
 * The property under test: an editor may NEVER see or act on a creator from an
 * org other than the ONE org their acting seat resolves to. Two mechanisms
 * carry that, and each is pinned here because losing either is silent:
 *
 *   1. SEAT RESOLUTION picks exactly ONE org (a real org seat beats the
 *      platform pool; among equals the OLDEST wins). A multi-seat editor
 *      therefore acts as one org at a time — never the union.
 *   2. The assignment read is DOUBLE-SCOPED: `brandId` AND the student is
 *      STILL a `BrandMembership` creator of that same org. So neither a
 *      cross-org row nor a STALE row for a departed creator can widen
 *      `creatorUserIds`.
 *
 * These are guard tests, not behaviour changes — they fail if the scoping is
 * ever loosened.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockResolveEffectiveSession = vi.hoisted(() => vi.fn());
const mockTeamMemberFindFirst = vi.hoisted(() => vi.fn());
const mockAssignmentFindMany = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/admin/effective-user", () => ({
  resolveEffectiveSession: (...args: unknown[]) =>
    mockResolveEffectiveSession(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findFirst: (...args: unknown[]) => mockTeamMemberFindFirst(...args),
    },
    editorAssignment: {
      findMany: (...args: unknown[]) => mockAssignmentFindMany(...args),
    },
  },
}));

import { requireEditor, requireHeadEditor } from "@/lib/editor/auth";

const EDITOR = "editor-1";
const ORG_A = "org-a";
const ORG_B = "org-b";
const PLATFORM = "org-platform";

/** Sign the acting editor in. */
function signedIn(userId: string = EDITOR) {
  mockGetServerSession.mockResolvedValue({ user: { id: userId } });
  mockResolveEffectiveSession.mockResolvedValue({
    session: { user: { id: userId } },
  });
}

describe("requireEditor — seat resolution picks exactly ONE org", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("prefers a REAL org seat over the platform-pool seat, regardless of age", async () => {
    // First query is the real-org lookup (brand.isPlatformOrg false).
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "EDITOR",
    });

    const result = await requireEditor();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe(ORG_A);
    expect(result.hasOrgRelationship).toBe(true);
    // The real-org query must actually filter on isPlatformOrg: false —
    // without it the oldest-seat rule resolves the platform org forever.
    const where = mockTeamMemberFindFirst.mock.calls[0][0].where;
    expect(where.brand).toEqual({ isPlatformOrg: false });
    expect(where.role.in).toEqual(
      expect.arrayContaining(["EDITOR", "HEAD_EDITOR"]),
    );
    // A real seat was found, so the platform fallback must not have run.
    expect(mockTeamMemberFindFirst).toHaveBeenCalledTimes(1);
  });

  it("falls back to the platform seat and reports hasOrgRelationship false", async () => {
    mockTeamMemberFindFirst
      .mockResolvedValueOnce(null) // no real org seat
      .mockResolvedValueOnce({ brandId: PLATFORM, role: "EDITOR" });

    const result = await requireEditor();

    expect(result.brandId).toBe(PLATFORM);
    expect(result.hasOrgRelationship).toBe(false);
  });

  it("resolves the OLDEST seat deterministically (invitedAt asc, then id)", async () => {
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "EDITOR",
    });
    await requireEditor();
    expect(mockTeamMemberFindFirst.mock.calls[0][0].orderBy).toEqual([
      { invitedAt: "asc" },
      { id: "asc" },
    ]);
  });

  it("a TWO-SEAT editor acts as ONE org — the other org's students never appear", async () => {
    // Seats in BOTH org A and org B; resolution returns A only.
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "EDITOR",
    });
    // The DB returns only rows matching the where — model that faithfully by
    // asserting on the filter rather than hand-feeding cross-org rows.
    mockAssignmentFindMany.mockResolvedValue([{ creatorUserId: "creator-a1" }]);

    const result = await requireEditor();

    expect(result.brandId).toBe(ORG_A);
    expect(result.creatorUserIds).toEqual(["creator-a1"]);
    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    // Bound to the acting editor AND the ONE resolved org — never ORG_B.
    expect(where.editorUserId).toBe(EDITOR);
    expect(where.brandId).toBe(ORG_A);
    expect(where.brandId).not.toBe(ORG_B);
  });
});

describe("requireEditor — the assignment read is DOUBLE-scoped", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "EDITOR",
    });
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("requires the student to STILL be a member of the acting org", async () => {
    await requireEditor();
    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    // The second scope. A stale EditorAssignment for a creator who left the
    // org cannot widen creatorUserIds while this clause stands.
    expect(where.creator).toEqual({
      creatorMemberships: { some: { brandId: ORG_A } },
    });
  });

  it("uses the SAME brandId for the row scope and the membership scope", async () => {
    await requireEditor();
    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    expect(where.creator.creatorMemberships.some.brandId).toBe(where.brandId);
  });
});

describe("requireEditor — fails closed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("401s when unauthenticated", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const result = await requireEditor();
    expect(result.error?.status).toBe(401);
    expect(result.brandId).toBeNull();
  });

  it("401s when the session carries no user id", async () => {
    mockGetServerSession.mockResolvedValue({ user: {} });
    mockResolveEffectiveSession.mockResolvedValue({ session: { user: {} } });
    const result = await requireEditor();
    expect(result.error?.status).toBe(401);
  });

  it("403s an authenticated user holding NO editor seat anywhere", async () => {
    signedIn();
    mockTeamMemberFindFirst.mockResolvedValue(null);
    const result = await requireEditor();
    expect(result.error?.status).toBe(403);
    expect(result.creatorUserIds).toBeNull();
  });

  it("403s (never opens up) when the seat lookup throws", async () => {
    signedIn();
    mockTeamMemberFindFirst.mockRejectedValue(new Error("db down"));
    const result = await requireEditor();
    expect(result.error?.status).toBe(403);
  });

  it("yields NO students (not all of them) when the assignment read throws", async () => {
    signedIn();
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "EDITOR",
    });
    mockAssignmentFindMany.mockRejectedValue(new Error("db down"));
    const result = await requireEditor();
    expect(result.error).toBeNull();
    expect(result.creatorUserIds).toEqual([]);
  });
});

describe("requireHeadEditor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    mockAssignmentFindMany.mockResolvedValue([]);
  });

  it("admits a HEAD_EDITOR seat", async () => {
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "HEAD_EDITOR",
    });
    const result = await requireHeadEditor();
    expect(result.error).toBeNull();
    expect(result.isHeadEditor).toBe(true);
  });

  it("403s a plain EDITOR seat", async () => {
    mockTeamMemberFindFirst.mockResolvedValueOnce({
      brandId: ORG_A,
      role: "EDITOR",
    });
    const result = await requireHeadEditor();
    expect(result.error?.status).toBe(403);
  });

  it("propagates the 401 from an unauthenticated caller", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const result = await requireHeadEditor();
    expect(result.error?.status).toBe(401);
  });
});

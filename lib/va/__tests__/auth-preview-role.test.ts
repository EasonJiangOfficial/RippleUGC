/**
 * `requireVa` under a live "Preview as a team-member role" session — an org
 * owner opening one of their VA seats' actual workspace.
 *
 * ⚠️ THE ORG IS PINNED TO THE COOKIE'S ORG, NOT RE-DERIVED.
 * The ordinary path calls `resolveVaCreatorIds`, which picks the VA's OLDEST VA
 * membership. For a VA who staffs two orgs that could resolve an org the
 * previewing owner has NO authority over — a cross-tenant leak reached through
 * a legitimate preview. The preview branch therefore queries `preview.orgId`
 * directly and keeps the DOUBLE scope (assigned to this VA AND still a member
 * of THIS org) against that one org.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockResolveEffectiveSession = vi.hoisted(() => vi.fn());
const mockTeamMemberFindFirst = vi.hoisted(() => vi.fn());
const mockVaAssignmentFindMany = vi.hoisted(() => vi.fn());
const mockResolvePreview = vi.hoisted(() => vi.fn());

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
    vaAssignment: {
      findMany: (...args: unknown[]) => mockVaAssignmentFindMany(...args),
    },
  },
}));
vi.mock("@/lib/org/preview-role-session", () => ({
  resolveLivePreviewRole: (...args: unknown[]) => mockResolvePreview(...args),
}));

import { requireVa } from "@/lib/va/auth";

const OWNER = "org-a";
const ORG_A = "org-a";
const ORG_B = "org-b";
const TARGET_VA = "va-1";

function signedIn(userId: string) {
  mockGetServerSession.mockResolvedValue({ user: { id: userId } });
  mockResolveEffectiveSession.mockResolvedValue({
    session: { user: { id: userId } },
  });
}

function livePreview() {
  mockResolvePreview.mockResolvedValue({
    previewId: "prev-1",
    orgId: ORG_A,
    orgKind: "brand",
    role: "VA",
    targetUserId: TARGET_VA,
    readOnly: true,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mockVaAssignmentFindMany.mockResolvedValue([]);
});

describe("requireVa under a seat preview", () => {
  it("acts as the previewed VA, on the previewed org", async () => {
    signedIn(OWNER);
    livePreview();
    mockVaAssignmentFindMany.mockResolvedValue([
      { creatorUserId: "creator-1" },
    ]);

    const res = await requireVa();

    expect(res.error).toBeNull();
    expect(res.vaUserId).toBe(TARGET_VA);
    expect(res.brandId).toBe(ORG_A);
    expect(res.creatorIds).toEqual(["creator-1"]);
  });

  it("CROSS-ORG: the org comes from the COOKIE, never from the VA's oldest seat", async () => {
    signedIn(OWNER);
    livePreview();
    // A stale/other-org membership must not be consulted at all.
    mockTeamMemberFindFirst.mockResolvedValue({ brandId: ORG_B });

    const res = await requireVa();

    expect(res.brandId).toBe(ORG_A);
    expect(mockTeamMemberFindFirst).not.toHaveBeenCalled();
    const where = mockVaAssignmentFindMany.mock.calls[0][0].where;
    expect(where.vaUserId).toBe(TARGET_VA);
    // DOUBLE scope preserved against the previewed org.
    expect(where.creator.creatorMemberships.some.brandId).toBe(ORG_A);
    expect(JSON.stringify(where)).not.toContain(ORG_B);
  });

  it("OFF-PREVIEW: with no preview, resolution is the ordinary VA path", async () => {
    signedIn("real-va");
    mockResolvePreview.mockResolvedValue(null);
    mockTeamMemberFindFirst.mockResolvedValue({ brandId: ORG_B });

    const res = await requireVa();

    expect(res.vaUserId).toBe("real-va");
    expect(res.brandId).toBe(ORG_B);
  });

  it("OFF-PREVIEW: a non-VA is still 403'd", async () => {
    signedIn("nobody");
    mockResolvePreview.mockResolvedValue(null);
    mockTeamMemberFindFirst.mockResolvedValue(null);

    const res = await requireVa();

    expect(res.error?.status).toBe(403);
  });

  it("an anonymous request never reaches the preview resolver", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const res = await requireVa();

    expect(res.error?.status).toBe(401);
    expect(mockResolvePreview).not.toHaveBeenCalled();
  });
});

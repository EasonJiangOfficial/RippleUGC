/**
 * `requireEditor` under a live "Preview as a team-member role" session — an org
 * owner opening one of their EDITOR/HEAD_EDITOR seats' actual workspace.
 *
 * ⚠️ THE PROPERTY THAT MATTERS IS THE NARROWING, NOT THE ACCESS.
 * The ordinary editor path is deliberately MULTI-SEAT: a real editor's
 * `brandIds` is every org they staff and `creatorUserIds` is the union across
 * all of them (see auth-tenancy.test.ts). A PREVIEW must never inherit that.
 * Org A's owner has authority over org A and nothing else, so previewing an
 * editor who also staffs org B must expose org A's seat only. These tests fail
 * if the preview is ever widened to the target's other seats.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockResolveEffectiveSession = vi.hoisted(() => vi.fn());
const mockTeamMemberFindMany = vi.hoisted(() => vi.fn());
const mockAssignmentFindMany = vi.hoisted(() => vi.fn());
const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockEditorProfileFindUnique = vi.hoisted(() => vi.fn());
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
      findMany: (...args: unknown[]) => mockTeamMemberFindMany(...args),
    },
    editorAssignment: {
      findMany: (...args: unknown[]) => mockAssignmentFindMany(...args),
    },
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    editorProfile: {
      findUnique: (...args: unknown[]) => mockEditorProfileFindUnique(...args),
    },
  },
}));
vi.mock("@/lib/org/preview-role-session", () => ({
  resolveLivePreviewRole: (...args: unknown[]) => mockResolvePreview(...args),
}));

import { requireEditor } from "@/lib/editor/auth";

const OWNER = "org-a"; // the org's own login
const ORG_A = "org-a";
const ORG_B = "org-b";
const TARGET_EDITOR = "editor-1";

function signedIn(userId: string) {
  mockGetServerSession.mockResolvedValue({ user: { id: userId } });
  mockResolveEffectiveSession.mockResolvedValue({
    session: { user: { id: userId } },
  });
}

function livePreview(role: "EDITOR" | "HEAD_EDITOR" = "EDITOR") {
  mockResolvePreview.mockResolvedValue({
    previewId: "prev-1",
    orgId: ORG_A,
    orgKind: "brand",
    role,
    targetUserId: TARGET_EDITOR,
    readOnly: true,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mockUserFindUnique.mockResolvedValue({ isPlatformOrg: false });
  mockAssignmentFindMany.mockResolvedValue([]);
  mockEditorProfileFindUnique.mockResolvedValue(null);
});

describe("requireEditor under a seat preview", () => {
  it("acts as the previewed editor, scoped to the previewed org ONLY", async () => {
    signedIn(OWNER);
    livePreview();
    mockAssignmentFindMany.mockResolvedValue([
      { creatorUserId: "creator-1" },
      { creatorUserId: "creator-2" },
    ]);

    const res = await requireEditor();

    expect(res.error).toBeNull();
    expect(res.userId).toBe(TARGET_EDITOR);
    expect(res.brandId).toBe(ORG_A);
    // SINGLE org — never the target's full multi-seat list.
    expect(res.brandIds).toEqual([ORG_A]);
    expect(res.creatorUserIds).toEqual(["creator-1", "creator-2"]);
    expect(res.hasOrgRelationship).toBe(true);
  });

  it("CROSS-ORG: the assignment read is DOUBLE-scoped to the previewed org", async () => {
    signedIn(OWNER);
    livePreview();
    await requireEditor();

    const where = mockAssignmentFindMany.mock.calls[0][0].where;
    expect(where.editorUserId).toBe(TARGET_EDITOR);
    // Both halves name ORG_A: the assignment is in ORG_A **and** the creator is
    // still a member of ORG_A. A creator reachable only through the target's
    // ORG_B seat can never satisfy this.
    expect(where.brandId).toBe(ORG_A);
    expect(where.creator.creatorMemberships.some.brandId).toBe(ORG_A);
    expect(JSON.stringify(where)).not.toContain(ORG_B);
    // The preview replaces seat resolution entirely — the viewer's own seats
    // are never queried, so an owner who also holds an editor seat elsewhere
    // cannot blend it in.
    expect(mockTeamMemberFindMany).not.toHaveBeenCalled();
  });

  it("a HEAD_EDITOR preview grants head-editor powers on that ONE org", async () => {
    signedIn(OWNER);
    livePreview("HEAD_EDITOR");

    const res = await requireEditor();

    expect(res.isHeadEditor).toBe(true);
    expect(res.headEditorBrandIds).toEqual([ORG_A]);
  });

  it("an EDITOR preview never grants head-editor powers", async () => {
    signedIn(OWNER);
    livePreview("EDITOR");

    const res = await requireEditor();

    expect(res.isHeadEditor).toBe(false);
    expect(res.headEditorBrandIds).toEqual([]);
  });

  it("the previewed editor's ONBOARDING gate does not block the owner", async () => {
    // The owner is not the person onboarding; 403-ing them here would make the
    // preview look broken for exactly the newest editors it is most used on.
    signedIn(OWNER);
    livePreview();

    const res = await requireEditor();

    expect(res.error).toBeNull();
    expect(mockEditorProfileFindUnique).not.toHaveBeenCalled();
  });

  it("OFF-PREVIEW: with no preview, resolution is the ordinary seat path", async () => {
    signedIn("real-editor");
    mockResolvePreview.mockResolvedValue(null);
    mockTeamMemberFindMany.mockResolvedValue([
      { brandId: ORG_B, role: "EDITOR", brand: { isPlatformOrg: false } },
    ]);

    const res = await requireEditor();

    expect(res.userId).toBe("real-editor");
    expect(res.brandIds).toEqual([ORG_B]);
  });

  it("OFF-PREVIEW: a non-editor is still 403'd", async () => {
    signedIn("nobody");
    mockResolvePreview.mockResolvedValue(null);
    mockTeamMemberFindMany.mockResolvedValue([]);

    const res = await requireEditor();

    expect(res.error?.status).toBe(403);
  });

  it("an anonymous request never reaches the preview resolver", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const res = await requireEditor();

    expect(res.error?.status).toBe(401);
    expect(mockResolvePreview).not.toHaveBeenCalled();
  });
});

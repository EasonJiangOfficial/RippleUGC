/**
 * `requireEditor` under a live read-only "View as" (rc_impersonate) session — an
 * org leader viewing one of their own members who holds an editor seat.
 *
 * ⚠️ THE PROPERTY THAT MATTERS IS THE FENCE, NOT THE ACCESS.
 * A real editor's seat resolution is deliberately MULTI-ORG: `brandIds` is
 * every org they staff and `creatorUserIds` is the union across all of them
 * (auth-tenancy.test.ts pins that). A "View as" preview must never inherit it.
 * Org A's leader has authority over org A and nothing else, so viewing a member
 * who ALSO staffs org B must expose the org A seat only — the member's org B
 * seat, org B assignments and org B students stay unreachable.
 *
 * These are the CROSS-ORG NEGATIVE CONTROLS for the editor surface newly opened
 * by the "see everything inside the org" change. They fail if the fence is ever
 * dropped, widened, or moved somewhere a later edit can forget it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
const mockResolveEffectiveSession = vi.hoisted(() => vi.fn());
const mockTeamMemberFindMany = vi.hoisted(() => vi.fn());
const mockAssignmentFindMany = vi.hoisted(() => vi.fn());
const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockEditorProfileFindUnique = vi.hoisted(() => vi.fn());
const mockResolvePreview = vi.hoisted(() => vi.fn());
const mockResolveActingUserId = vi.hoisted(() => vi.fn());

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
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));

import { requireEditor } from "@/lib/editor/auth";

const LEADER = "org-a"; // an org login: userId === orgId
const ORG_A = "org-a";
const ORG_B = "org-b";
const MEMBER = "member-1";

function signedIn(userId: string) {
  mockGetServerSession.mockResolvedValue({ user: { id: userId } });
  mockResolveEffectiveSession.mockResolvedValue({
    session: { user: { id: userId } },
  });
}

/** A live rc_impersonate cookie bound to ORG_A, previewing MEMBER. */
function viewingAs(actingUserId = MEMBER, scopeOrgId: string | null = ORG_A) {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId,
    sessionUserId: LEADER,
    scopeOrgId,
    impersonating: true,
    leaderId: scopeOrgId,
    error: null,
  });
}

/** No impersonation cookie — the resolver acts as the session user. */
function notViewingAs(userId: string) {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: userId,
    sessionUserId: userId,
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: null,
  });
}

/** The member's seats as the DB would answer for the given `where`. */
function seatsFencedTo(rows: Array<{ brandId: string; role: string }>) {
  mockTeamMemberFindMany.mockImplementation(
    async (args: { where: { brandId?: string } }) => {
      const fence = args.where.brandId;
      return rows
        .filter((r) => !fence || r.brandId === fence)
        .map((r) => ({ ...r, brand: { isPlatformOrg: false } }));
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mockUserFindUnique.mockResolvedValue({ isPlatformOrg: false });
  mockAssignmentFindMany.mockResolvedValue([]);
  mockEditorProfileFindUnique.mockResolvedValue(null);
  mockResolvePreview.mockResolvedValue(null);
});

describe("requireEditor under a read-only 'View as' preview", () => {
  it("acts as the PREVIEWED MEMBER, never as the leader", async () => {
    signedIn(LEADER);
    viewingAs();
    seatsFencedTo([{ brandId: ORG_A, role: "EDITOR" }]);

    const res = await requireEditor();

    expect(res.error).toBeNull();
    // The leader carries no editor identity anywhere in the result.
    expect(res.userId).toBe(MEMBER);
    expect(res.brandId).toBe(ORG_A);
    expect(res.brandIds).toEqual([ORG_A]);
  });

  it("CROSS-ORG: a member who ALSO staffs org B is exposed for org A ONLY", async () => {
    signedIn(LEADER);
    viewingAs();
    // The member genuinely holds BOTH seats. Their own session would see both.
    seatsFencedTo([
      { brandId: ORG_A, role: "EDITOR" },
      { brandId: ORG_B, role: "HEAD_EDITOR" },
    ]);

    const res = await requireEditor();

    expect(res.error).toBeNull();
    // The seat query itself carries the fence — there is no second place to
    // forget it, because brandIds/headEditorBrandIds/assignments all derive
    // from this one read.
    expect(mockTeamMemberFindMany.mock.calls[0][0].where.brandId).toBe(ORG_A);
    expect(res.brandIds).toEqual([ORG_A]);
    // Org B's HEAD_EDITOR seat is dropped, so the preview cannot borrow head
    // editor powers from an org the leader has no authority over.
    expect(res.headEditorBrandIds).toEqual([]);
    expect(res.isHeadEditor).toBe(false);
    // And nothing downstream names org B.
    const assignmentWhere = mockAssignmentFindMany.mock.calls[0][0].where;
    expect(assignmentWhere.editorUserId).toBe(MEMBER);
    expect(JSON.stringify(assignmentWhere)).not.toContain(ORG_B);
  });

  it("CROSS-ORG: a member whose ONLY editor seat is in org B is refused (403)", async () => {
    signedIn(LEADER);
    viewingAs();
    seatsFencedTo([{ brandId: ORG_B, role: "EDITOR" }]);

    const res = await requireEditor();

    // The fence leaves an empty seat list, and an empty seat list is a 403 —
    // the preview cannot open an editor workspace the member holds elsewhere.
    expect(res.error?.status).toBe(403);
  });

  it("a member with NO editor seat at all is refused (403)", async () => {
    signedIn(LEADER);
    viewingAs();
    seatsFencedTo([]);

    const res = await requireEditor();
    expect(res.error?.status).toBe(403);
  });

  it("fails CLOSED when the preview has no bound org: acts as the leader, not the member", async () => {
    signedIn(LEADER);
    viewingAs(MEMBER, null); // impersonating with scopeOrgId null
    seatsFencedTo([{ brandId: ORG_A, role: "EDITOR" }]);

    await requireEditor();

    // No acting-id swap and no fence — an unbound cookie can never widen scope
    // to the member. The query runs for the LEADER's own (nonexistent) seats.
    expect(mockTeamMemberFindMany.mock.calls[0][0].where.userId).toBe(LEADER);
    expect(mockTeamMemberFindMany.mock.calls[0][0].where.brandId).toBeUndefined();
  });

  it("a real editor's own multi-seat resolution is UNCHANGED (no fence)", async () => {
    signedIn(MEMBER);
    notViewingAs(MEMBER);
    seatsFencedTo([
      { brandId: ORG_A, role: "EDITOR" },
      { brandId: ORG_B, role: "HEAD_EDITOR" },
    ]);

    const res = await requireEditor();

    expect(res.error).toBeNull();
    expect(mockTeamMemberFindMany.mock.calls[0][0].where.brandId).toBeUndefined();
    expect(res.brandIds).toEqual([ORG_A, ORG_B]);
    expect(res.isHeadEditor).toBe(true);
  });

  it("a seat preview (rc_preview_role) is NOT consulted while viewing as a member", async () => {
    signedIn(LEADER);
    viewingAs();
    seatsFencedTo([{ brandId: ORG_A, role: "EDITOR" }]);

    await requireEditor();

    // The two mechanisms must not compose: a leader's own seat preview cannot
    // be blended into a member preview to reach a third scope.
    expect(mockResolvePreview).not.toHaveBeenCalled();
  });
});

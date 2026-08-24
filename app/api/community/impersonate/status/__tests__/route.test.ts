/**
 * GET /api/community/impersonate/status — the ONE endpoint that tells the
 * client who a read-only "View as" preview is acting as.
 *
 * It grew two fields so the sidebar can show a leader everything their member
 * sees INSIDE the org: `orgId` (the single org the cookie is bound to) and
 * `editorRole` (that member's editor seat IN THAT ORG, or null).
 *
 * ⚠️ `editorRole` is the field to guard. It is a FACT ABOUT ONE ORG, and the
 * whole point of these tests is that it can never become "any seat anywhere":
 * a member who staffs org B must read as `editorRole: null` to org A's leader,
 * because the Sidebar offers the editing workspace off the back of it. The
 * server-side fence in `requireEditor` is tested separately
 * (lib/editor/__tests__/auth-view-as-member.test.ts); this pins that the
 * CLIENT is never even told about the other org.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
const mockRequireBrandSession = vi.hoisted(() => vi.fn());
const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockTeamMemberFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: (...args: unknown[]) => mockRequireBrandSession(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    brandTeamMember: {
      findFirst: (...args: unknown[]) => mockTeamMemberFindFirst(...args),
    },
  },
}));

import { GET } from "@/app/api/community/impersonate/status/route";

const ORG_A = "org-a";
const ORG_B = "org-b";
const MEMBER = "member-1";
const LEADER = "org-a";

function viewingAs(scopeOrgId: string | null = ORG_A) {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    scopeOrgId,
    impersonating: true,
    leaderId: scopeOrgId,
    error: null,
  });
}

/** The member's seats as the DB would answer for the given `where`. */
function seatsFencedTo(rows: Array<{ brandId: string; role: string }>) {
  mockTeamMemberFindFirst.mockImplementation(
    async (args: { where: { brandId?: string } }) => {
      const fence = args.where.brandId;
      const hit = rows.find((r) => !fence || r.brandId === fence);
      return hit ? { role: hit.role } : null;
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mockRequireBrandSession.mockResolvedValue({ brandId: ORG_A, error: null });
  mockUserFindUnique.mockResolvedValue({ name: "Mem Ber", image: null, orgType: "COMMUNITY" });
  mockTeamMemberFindFirst.mockResolvedValue(null);
});

describe("GET /api/community/impersonate/status", () => {
  it("reports nothing at all when no preview is live", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: LEADER,
      sessionUserId: LEADER,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: null,
    });

    const body = await (await GET()).json();

    expect(body.impersonating).toBe(false);
    expect(body.orgId).toBeNull();
    expect(body.editorRole).toBeNull();
    // No seat lookup happens for a session that is not previewing anyone.
    expect(mockTeamMemberFindFirst).not.toHaveBeenCalled();
  });

  it("reports the bound org and the member's seat inside it", async () => {
    viewingAs();
    seatsFencedTo([{ brandId: ORG_A, role: "HEAD_EDITOR" }]);

    const body = await (await GET()).json();

    expect(body.impersonating).toBe(true);
    expect(body.creatorId).toBe(MEMBER);
    expect(body.orgId).toBe(ORG_A);
    expect(body.editorRole).toBe("HEAD_EDITOR");
  });

  it("CROSS-ORG: a seat the member holds in ANOTHER org is never reported", async () => {
    viewingAs();
    seatsFencedTo([{ brandId: ORG_B, role: "HEAD_EDITOR" }]);

    const body = await (await GET()).json();

    // The query is fenced to the bound org...
    expect(mockTeamMemberFindFirst.mock.calls[0][0].where.brandId).toBe(ORG_A);
    // ...so org A's leader is told this member is not an editor here, and the
    // sidebar therefore never offers the editing workspace.
    expect(body.editorRole).toBeNull();
    expect(body.orgId).toBe(ORG_A);
    expect(JSON.stringify(body)).not.toContain(ORG_B);
  });

  it("CROSS-ORG: the member's org A seat is reported even though they also hold org B", async () => {
    viewingAs();
    seatsFencedTo([
      { brandId: ORG_B, role: "HEAD_EDITOR" },
      { brandId: ORG_A, role: "EDITOR" },
    ]);

    const body = await (await GET()).json();

    // The org A seat, at the org A role — never upgraded by the org B one.
    expect(body.editorRole).toBe("EDITOR");
  });

  it("fails CLOSED with no bound org: no seat query, no editorRole", async () => {
    viewingAs(null);
    seatsFencedTo([{ brandId: ORG_A, role: "EDITOR" }]);

    const body = await (await GET()).json();

    expect(mockTeamMemberFindFirst).not.toHaveBeenCalled();
    expect(body.editorRole).toBeNull();
    expect(body.orgId).toBeNull();
  });

  it("ignores a role that is not an editor seat (a non-staff role can never become one)", async () => {
    viewingAs();
    mockTeamMemberFindFirst.mockResolvedValue({ role: "OWNER" });

    const body = await (await GET()).json();

    expect(body.editorRole).toBeNull();
  });
});

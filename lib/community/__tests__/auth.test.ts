/**
 * Unit tests for lib/community/auth.ts — requireCommunityLeader.
 *
 * A community leader = an authenticated org-session user (owner OR
 * BrandTeamMember) whose org `orgType === "COMMUNITY"`. The org is resolved
 * via `requireOrgSession("COMMUNITY")` — for team members this considers
 * ONLY memberships of COMMUNITY orgs, so a user who is ALSO on a brand team
 * still resolves their community org here (Bugbot: the old delegation to
 * requireBrandSession's single arbitrary row could pick the brand
 * membership and 403 every community API). The org sub-type is then
 * re-verified from the DB (the token may be stale). Mirrors the vi.hoisted
 * + vi.mock pattern used across the suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
    // Used by the REAL canManageTeamInvites raw-role helper (requireOrgManager).
    brandTeamMember: {
      findFirst: vi.fn(),
    },
  },
  requireOrgSession: vi.fn(),
  // requireOrgLeader now consults this AFTER requireOrgSession has refused, to
  // resolve THE PLATFORM ORG for a platform admin (the editor-training course).
  // Defaults to "not an admin" in beforeEach, so every case below describes the
  // same behaviour it always did.
  requireAdmin: vi.fn(),
  getOrCreatePlatformOrg: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: mocks.getOrCreatePlatformOrg,
}));
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));
// Keep the REAL invite-link-http (so canManageTeamInvites runs for real), but
// stub its data-layer dependency so the module loads without heavy imports.
vi.mock("@/lib/team/invite-link", () => ({
  createOrRotateTeamInvite: vi.fn(),
  listTeamInvites: vi.fn(),
  revokeTeamInvite: vi.fn(),
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import {
  requireCommunityLeader,
  requireOrgLeader,
  requireOrgManager,
} from "@/lib/community/auth";

function seedOrgSession(
  brandId = "comm-1",
  userId = "comm-1",
  teamRole: "OWNER" | "MANAGER" = "OWNER",
) {
  mocks.requireOrgSession.mockResolvedValue({
    userId,
    brandId,
    teamRole,
    error: null,
  });
}

describe("lib/community/auth — requireCommunityLeader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves the org with the COMMUNITY kind filter (multi-org members get THEIR community org)", async () => {
    // The org-kind filter is the multi-org fix: a member on BOTH a brand and
    // a community team must resolve the community membership here, never the
    // arbitrary first row.
    seedOrgSession("comm-1", "dual-coach", "MANAGER");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireCommunityLeader();

    expect(mocks.requireOrgSession).toHaveBeenCalledWith("COMMUNITY");
    expect(result.error).toBeNull();
    expect(result.communityId).toBe("comm-1");
    expect(result.userId).toBe("dual-coach");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("allows a COMMUNITY-org brand owner and returns the resolved leader", async () => {
    seedOrgSession("comm-1", "comm-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireCommunityLeader();

    expect(result.error).toBeNull();
    expect(result).toMatchObject({
      userId: "comm-1",
      communityId: "comm-1",
      communityName: "Creator Catalyst",
      teamRole: "OWNER",
    });
    // Org sub-type re-verified from the DB against the resolved org id. Also
    // selects the Opportunities master toggle (Lane A extension) AND role (CX-6
    // fail-safe recheck).
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "comm-1" },
      select: { role: true, orgType: true, brandName: true, opportunitiesEnabled: true },
    });
  });

  it("allows a COMMUNITY-org team member (MANAGER) acting for the org", async () => {
    seedOrgSession("comm-1", "mgr-user", "MANAGER");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireCommunityLeader();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("mgr-user");
    expect(result.communityId).toBe("comm-1");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("propagates the 401 for an unauthenticated user (no DB lookup)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const result = await requireCommunityLeader();

    expect(result.userId).toBeNull();
    expect(result.communityId).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(401);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("propagates the 403 for a user with no COMMUNITY membership (e.g. brand-only coach)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const result = await requireCommunityLeader();

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });

  it("rejects a brand whose org is NOT a COMMUNITY (403 community required)", async () => {
    seedOrgSession("brand-1", "brand-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "BRAND",
      brandName: "Acme",
    });

    const result = await requireCommunityLeader();

    expect(result.userId).toBeNull();
    expect(result.communityId).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
    const body = await result.error!.json();
    expect(body).toEqual({ error: "Community access required" });
  });

  it("rejects when the org row is missing (orgType undefined → 403)", async () => {
    seedOrgSession("ghost", "ghost");
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const result = await requireCommunityLeader();

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });

  // T8 (CJ-2 / codex CX-6): the fail-safe DB role recheck. A stale BRAND session
  // resolving to a `role != BRAND, orgType = COMMUNITY` row must be rejected —
  // GET read surfaces gate on this guard alone (mutation locks recheck later).
  it("T8: rejects an inconsistent role=CREATOR, orgType=COMMUNITY row (403, role recheck)", async () => {
    seedOrgSession("comm-stale", "comm-stale");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "CREATOR", // DB truth diverged from the (stale) BRAND token
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
      opportunitiesEnabled: true,
    });

    const result = await requireCommunityLeader();

    expect(result.userId).toBeNull();
    expect(result.communityId).toBeNull();
    expect(result.error!.status).toBe(403);
    expect(await result.error!.json()).toEqual({ error: "Community access required" });
  });

  it("T8: a real BRAND + COMMUNITY leader still passes (no regression) and carries the flag", async () => {
    seedOrgSession("comm-legit", "comm-legit");
    mocks.prisma.user.findUnique.mockResolvedValue({
      role: "BRAND",
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
      opportunitiesEnabled: true,
    });

    const result = await requireCommunityLeader();

    expect(result.error).toBeNull();
    expect(result.communityId).toBe("comm-legit");
    expect(result.opportunitiesEnabled).toBe(true);
  });
});

describe("lib/community/auth — requireOrgLeader (shared Course/Roadmap guard)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Not an admin unless a case says so — the platform-org fallback stays off.
    mocks.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    mocks.getOrCreatePlatformOrg.mockResolvedValue({ id: "platform-org", isPlatformOrg: true });
  });

  it("resolves the org WITHOUT an org-kind filter (brand-preferred, mirrors home workspace)", async () => {
    seedOrgSession("org-1", "owner-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "BRAND",
      brandName: "Acme",
    });

    const result = await requireOrgLeader();

    // No orgKind argument — admits a brand OR a community org alike.
    expect(mocks.requireOrgSession).toHaveBeenCalledWith();
    expect(result.error).toBeNull();
    expect(result).toMatchObject({
      userId: "owner-1",
      orgId: "org-1",
      orgName: "Acme",
      orgType: "BRAND",
      teamRole: "OWNER",
    });
  });

  it("ADMITS a standard BRAND org (does NOT require orgType === COMMUNITY)", async () => {
    seedOrgSession("brand-1", "brand-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "BRAND",
      brandName: "Acme",
    });

    const result = await requireOrgLeader();

    expect(result.error).toBeNull();
    expect(result.orgId).toBe("brand-1");
    expect(result.orgType).toBe("BRAND");
  });

  it("ADMITS a COMMUNITY org too (shared surface)", async () => {
    seedOrgSession("comm-1", "comm-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireOrgLeader();

    expect(result.error).toBeNull();
    expect(result.orgId).toBe("comm-1");
    expect(result.orgType).toBe("COMMUNITY");
  });

  it("propagates the 401/403 from requireOrgSession (no DB lookup)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const result = await requireOrgLeader();

    expect(result.orgId).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(401);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("defaults orgType to BRAND when the org row is missing (never rejects on sub-type)", async () => {
    seedOrgSession("org-x", "org-x");
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const result = await requireOrgLeader();

    expect(result.error).toBeNull();
    expect(result.orgId).toBe("org-x");
    expect(result.orgType).toBe("BRAND");
    expect(result.orgName).toBeNull();
  });

  it("fails CLOSED on roadmapEnabled (not open) when the org row is missing — fix round 1 optional item", async () => {
    seedOrgSession("org-x", "org-x");
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const result = await requireOrgLeader();

    expect(result.error).toBeNull();
    expect(result.roadmapEnabled).toBe(false);
  });
});

/**
 * requireOrgManager — the STRICTER raw-role guard behind the brand team's
 * staff-management routes (editor + VA overview/detail, VA shift editor). It
 * re-checks the acting user's TRUE BrandTeamMember.role via the REAL
 * canManageTeamInvites, so a VA or EDITOR — which requireOrgSession collapses to
 * teamRole "MANAGER" — is DENIED (the collapse-bypass this closes), while a true
 * OWNER/MANAGER and the org-account owner are admitted.
 *
 * TOMBSTONE (2026-08-08): the guard was introduced for the warmup add-on
 * checkout, the warmup-QA GET/verdict and the bot-toggle. Those four routes were
 * deleted with the in-app warmup product; the guard itself is not warmup-specific
 * and stays on its six surviving call sites.
 */
describe("lib/community/auth — requireOrgManager (raw-role staff-management guard)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    // Default org row so requireOrgLeader resolves; role decision is separate.
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });
  });

  it("ADMITS the org ACCOUNT owner (userId === orgId) without a membership lookup", async () => {
    seedOrgSession("org-1", "org-1", "OWNER");
    const result = await requireOrgManager();
    expect(result.error).toBeNull();
    expect(result.orgId).toBe("org-1");
    // canManageTeamInvites short-circuits on userId===orgId — no role query.
    expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });

  it("ADMITS a true OWNER membership", async () => {
    seedOrgSession("org-1", "u-owner", "OWNER");
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role: "OWNER" });
    const result = await requireOrgManager();
    expect(result.error).toBeNull();
    expect(result.orgId).toBe("org-1");
  });

  it("ADMITS a true MANAGER membership", async () => {
    seedOrgSession("org-1", "u-mgr", "MANAGER");
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role: "MANAGER" });
    const result = await requireOrgManager();
    expect(result.error).toBeNull();
    expect(result.orgId).toBe("org-1");
  });

  it.each(["VA", "EDITOR"])(
    "DENIES a raw %s with 403 (session teamRole collapsed them to MANAGER)",
    async (role) => {
      // requireOrgSession collapses VA/EDITOR → "MANAGER" — the bypass we close.
      seedOrgSession("org-1", "u-staff", "MANAGER");
      mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role });
      const result = await requireOrgManager();
      expect(result.orgId).toBeNull();
      expect(result.error).not.toBeNull();
      expect(result.error!.status).toBe(403);
      expect((await result.error!.json()).error).toMatch(/owner or manager/i);
    },
  );

  it("DENIES a non-member (no BrandTeamMember row) with 403", async () => {
    seedOrgSession("org-1", "stranger", "MANAGER");
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
    const result = await requireOrgManager();
    expect(result.error!.status).toBe(403);
  });

  it("propagates the upstream 401 (no role lookup, no leak)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const result = await requireOrgManager();
    expect(result.error!.status).toBe(401);
    expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });
});

/**
 * Tests for GET /api/creator/programs.
 *
 * The route unions THREE sources into one list, each row tagged with how the
 * caller is attached to it (`relation`):
 *   - BrandMembership            -> "MEMBER" (a community they JOINED)
 *   - BrandTeamMember role OWNER -> "OWNER"  (a community they CREATED)
 *   - BrandTeamMember other role -> "STAFF"  (one they merely help run)
 *   - the caller's OWN community org row -> "OWNER" (org account logged in as
 *     itself; it holds no team seat for itself)
 *
 * The union exists because ownership and membership live in DIFFERENT tables: a
 * community founder has NO BrandMembership row in their own community, so the
 * old membership-only query structurally could not see the community they
 * created.
 *
 * Auth goes through the SAME impersonation-aware resolver the creator-todos
 * summary route uses (lib/community/acting-user), so admin "Log in as" is
 * transparently handled there.
 *
 * A live read-only "View as" session runs the SAME union for the previewed
 * member and then FENCES the result to `scopeOrgId` — the ONE org the cookie is
 * bound to. It used to hard-code an empty list, which is exactly why a leader
 * previewing their own member saw no Creator Catalyst surface at all. The
 * CROSS-ORG negative controls below are what make the widening safe: a member's
 * rows for a SECOND org must never reach the leader of the first.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/creator/programs/route";

function seedActing(overrides: Partial<{
  actingUserId: string;
  sessionUserId: string;
  scopeOrgId: string | null;
  impersonating: boolean;
}> = {}) {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: "creator-1",
    sessionUserId: "creator-1",
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: null,
    ...overrides,
  });
}

function seedUnauthorized() {
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: null,
    sessionUserId: null,
    scopeOrgId: null,
    impersonating: false,
    leaderId: null,
    error: new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
    }),
  });
}

/** A community org row as the route selects it. */
function org(id: string, brandName: string | null, orgType = "COMMUNITY") {
  return {
    id,
    name: "Leader Name",
    brandName,
    orgType,
    roadmapEnabled: true,
    opportunitiesEnabled: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  // Default: the caller is a plain creator, not a community org account.
  mocks.prisma.user.findUnique.mockResolvedValue({
    ...org("creator-1", null, "BRAND"),
    role: "CREATOR",
  });
});

describe("GET /api/creator/programs — auth", () => {
  it("returns the resolver's error for an unauthenticated caller; no DB read", async () => {
    seedUnauthorized();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.brandTeamMember.findMany).not.toHaveBeenCalled();
  });

  it("fails CLOSED: a 'View as' session with NO bound org gets an empty list and never queries the DB", async () => {
    seedActing({
      impersonating: true,
      actingUserId: "impersonated-creator",
      scopeOrgId: null,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).programs).toEqual([]);
    expect(mocks.prisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.brandTeamMember.findMany).not.toHaveBeenCalled();
  });
});

/**
 * CROSS-ORG NEGATIVE CONTROLS for the surface this change newly exposes.
 *
 * The rule is "everything inside the org, nothing across orgs". A previewed
 * member may legitimately belong to several communities; the leader of ONE of
 * them must see that one row and no other, even though the member's own session
 * would see them all.
 */
describe("GET /api/creator/programs — 'View as' is fenced to the bound org", () => {
  it("serves the PREVIEWED MEMBER's row for the bound org", async () => {
    seedActing({
      impersonating: true,
      actingUserId: "impersonated-creator",
      scopeOrgId: "community-1",
    });
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("community-1", "Creator Catalyst") },
    ]);

    const res = await GET();
    const { programs } = await res.json();

    // The query runs for the MEMBER, not the leader — that swap is the fix.
    expect(mocks.prisma.brandMembership.findMany.mock.calls[0][0].where)
      .toEqual({ creatorId: "impersonated-creator" });
    expect(programs.map((p: { id: string }) => p.id)).toEqual(["community-1"]);
    expect(programs[0].relation).toBe("MEMBER");
  });

  it("CROSS-ORG: drops the member's rows for every OTHER org they belong to", async () => {
    seedActing({
      impersonating: true,
      actingUserId: "impersonated-creator",
      scopeOrgId: "community-1",
    });
    // The member genuinely belongs to both. Their own session sees both.
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("community-1", "Creator Catalyst") },
      { brand: org("community-2", "Someone Else's Program") },
    ]);

    const { programs } = await (await GET()).json();

    expect(programs.map((p: { id: string }) => p.id)).toEqual(["community-1"]);
    expect(JSON.stringify(programs)).not.toContain("community-2");
    expect(JSON.stringify(programs)).not.toContain("Someone Else's Program");
  });

  it("CROSS-ORG: the fence applies to the OWNER/STAFF branch of the union too", async () => {
    seedActing({
      impersonating: true,
      actingUserId: "impersonated-creator",
      scopeOrgId: "community-1",
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "OWNER", brand: org("community-2", "Their Own Community") },
      { role: "MANAGER", brand: org("community-3", "One They Staff") },
    ]);

    const { programs } = await (await GET()).json();

    // No branch of the union can escape the fence — it lands on the merged
    // result, not on one query.
    expect(programs).toEqual([]);
  });

  it("CROSS-ORG: the member's OWN org row is dropped when it is not the bound org", async () => {
    seedActing({
      impersonating: true,
      actingUserId: "impersonated-creator",
      scopeOrgId: "community-1",
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...org("community-9", "Their Own Org"),
      role: "BRAND",
    });

    const { programs } = await (await GET()).json();
    expect(programs).toEqual([]);
  });

  it("a NON-preview session keeps its full multi-org list (no fence)", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("community-1", "One") },
      { brand: org("community-2", "Two") },
    ]);

    const { programs } = await (await GET()).json();
    expect(programs.map((p: { id: string }) => p.id)).toEqual([
      "community-1",
      "community-2",
    ]);
  });
});

describe("GET /api/creator/programs — memberships (relation: MEMBER)", () => {
  it("returns an empty list for a creator with no attachments at all (fail-silent empty)", async () => {
    seedActing();
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).programs).toEqual([]);
  });

  it("maps each membership's org to a MEMBER row", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "community-1",
          name: "Leader Name",
          brandName: "Creator Catalyst",
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: false,
        },
      },
      {
        brand: {
          id: "brand-1",
          name: "Owner Name",
          brandName: "Axle",
          orgType: "BRAND",
          roadmapEnabled: false,
          opportunitiesEnabled: true,
        },
      },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const { programs } = await res.json();
    expect(programs).toEqual([
      {
        id: "community-1",
        name: "Creator Catalyst",
        orgType: "COMMUNITY",
        roadmapEnabled: true,
        opportunitiesEnabled: false,
        // Per-block member visibility (owner, 2026-08-08). The row now also
        // reports the RESOLVED Course-block state so the sidebar's `?tab=course`
        // deep link can disappear with the tab. Neither seeded org hides
        // anything, so it is true — today's behaviour, preserved by default.
        courseEnabled: true,
        // Recorded calls is a Course twin with its own master block; neither
        // seeded org hides it, so it reports true for the same reason.
        recordedCallsEnabled: true,
        dashboardEnabled: true,
        resourcesEnabled: true,
        // Org-wide To-Dos + Weekly Goals master toggle (owner, 2026-08-09).
        // Neither seeded org sets the column, and the route FAILS OPEN on an
        // absent value, so both rows report true — which is also the requested
        // default ("by default it should be on").
        todosAndWeeklyGoalsEnabled: true,
        showMemberDashboardRoadmap: true,
        showMemberDashboardTodos: true,
        relation: "MEMBER",
        relations: ["MEMBER"],
      },
      {
        id: "brand-1",
        name: "Axle",
        orgType: "BRAND",
        roadmapEnabled: false,
        opportunitiesEnabled: true,
        courseEnabled: true,
        recordedCallsEnabled: true,
        dashboardEnabled: true,
        resourcesEnabled: true,
        todosAndWeeklyGoalsEnabled: true,
        showMemberDashboardRoadmap: true,
        showMemberDashboardTodos: true,
        relation: "MEMBER",
        relations: ["MEMBER"],
      },
    ]);
  });

  // ── Org-wide To-Dos + Weekly Goals master toggle (owner, 2026-08-09) ─────
  it("reports todosAndWeeklyGoalsEnabled=false when the org switched the feature off", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "community-1",
          name: "Leader Name",
          brandName: "Creator Catalyst",
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: false,
          todosAndWeeklyGoalsEnabled: false,
        },
      },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0].todosAndWeeklyGoalsEnabled).toBe(false);
    // Scoped: the other gates this row carries are untouched.
    expect(programs[0].roadmapEnabled).toBe(true);
    expect(programs[0].courseEnabled).toBe(true);
  });

  // ── Per-block member visibility (owner, 2026-08-08) ──────────────────────
  it("reports courseEnabled=false when the org hid the Course block", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "community-1",
          name: "Leader Name",
          brandName: "Creator Catalyst",
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: false,
          hiddenMemberBlocks: ["course"],
          showMemberCommunityAnalytics: true,
        },
      },
    ]);
    const { programs } = await (await GET()).json();
    expect(programs[0].courseEnabled).toBe(false);
  });

  it("never ships the raw hidden-block array (only the resolved boolean)", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "community-1",
          name: "Leader Name",
          brandName: "Creator Catalyst",
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: false,
          hiddenMemberBlocks: ["course", "leaderboard"],
          showMemberCommunityAnalytics: false,
        },
      },
    ]);
    const body = await (await GET()).json();
    const serialized = JSON.stringify(body);
    expect(serialized.includes("hiddenMemberBlocks")).toBe(false);
    expect(serialized.includes("leaderboard")).toBe(false);
    expect(body.programs[0].courseEnabled).toBe(false);
  });

  it("a PAYLOAD-only block never gates the Course deep link", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "community-1",
          name: "Leader Name",
          brandName: "Creator Catalyst",
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: false,
          hiddenMemberBlocks: ["leaderboard"],
          showMemberCommunityAnalytics: true,
        },
      },
    ]);
    const { programs } = await (await GET()).json();
    expect(programs[0].courseEnabled).toBe(true);
  });

  it("queries by the RESOLVED acting user id, not a raw session id (impersonation-aware)", async () => {
    seedActing({ actingUserId: "resolved-creator" });
    await GET();
    expect(mocks.prisma.brandMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { creatorId: "resolved-creator" } }),
    );
    expect(mocks.prisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "resolved-creator", brand: { orgType: "COMMUNITY" } },
      }),
    );
  });

  it("falls back to the org's `name` then a generic label when brandName is null", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      {
        brand: {
          id: "org-1",
          name: null,
          brandName: null,
          orgType: "COMMUNITY",
          roadmapEnabled: true,
          opportunitiesEnabled: true,
        },
      },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(typeof programs[0].name).toBe("string");
    expect(programs[0].name.length).toBeGreaterThan(0);
  });
});

describe("GET /api/creator/programs — ownership + staff (the reported bug)", () => {
  it("returns a community the caller OWNS via an OWNER team seat, which has NO BrandMembership row", async () => {
    seedActing();
    // The founder's own community: zero membership rows, one OWNER seat. This
    // is the exact production shape that made the community invisible before.
    mocks.prisma.brandMembership.findMany.mockResolvedValue([]);
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "OWNER", brand: org("community-own", "My Community") },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0]).toMatchObject({
      id: "community-own",
      name: "My Community",
      relation: "OWNER",
    });
  });

  it("tags a NON-owner team seat as STAFF (MANAGER / HEAD_EDITOR / EDITOR / VA)", async () => {
    seedActing();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "MANAGER", brand: org("community-a", "A") },
      { role: "HEAD_EDITOR", brand: org("community-b", "B") },
      { role: "EDITOR", brand: org("community-c", "C") },
      { role: "VA", brand: org("community-d", "D") },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(programs.map((p: { relation: string }) => p.relation)).toEqual([
      "STAFF",
      "STAFF",
      "STAFF",
      "STAFF",
    ]);
  });

  it("returns owned, staffed AND joined rows together, each with its own discriminator", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("joined-1", "Joined") },
    ]);
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "OWNER", brand: org("owned-1", "Owned") },
      { role: "MANAGER", brand: org("staffed-1", "Staffed") },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    const byId = Object.fromEntries(
      programs.map((p: { id: string; relation: string }) => [p.id, p.relation]),
    );
    expect(byId).toEqual({
      "joined-1": "MEMBER",
      "owned-1": "OWNER",
      "staffed-1": "STAFF",
    });
  });

  it("treats a COMMUNITY ORG ACCOUNT logged in as itself as the OWNER of its own community (no team seat exists for itself)", async () => {
    seedActing({ actingUserId: "community-org", sessionUserId: "community-org" });
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...org("community-org", "My Community"),
      role: "BRAND",
    });
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0]).toMatchObject({
      id: "community-org",
      relation: "OWNER",
    });
  });

  it("reports BOTH relations when the caller OWNS a community AND is a student in it", async () => {
    seedActing();
    // Ownership and membership live in different tables, so both are true at
    // once. The route used to keep only the higher-ranked one, which is how the
    // owner lost their leader view ("if im an owner and student I should be
    // able to see both views").
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("both-1", "Creator Catalyst") },
    ]);
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "OWNER", brand: org("both-1", "Creator Catalyst") },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0].relations).toEqual(["MEMBER", "OWNER"]);
    // `relation` stays the highest-ranked one, so an older client is unchanged.
    expect(programs[0].relation).toBe("MEMBER");
  });

  it("reports BOTH relations when the caller is a TEAM MEMBER of a community AND a student in it", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("both-2", "User Generated Motion") },
    ]);
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "EDITOR", brand: org("both-2", "User Generated Motion") },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0].relations).toEqual(["MEMBER", "STAFF"]);
    expect(programs[0].relation).toBe("MEMBER");
  });

  it("reports OWNER once, not twice, when the org account holds an OWNER seat for itself too", async () => {
    seedActing({ actingUserId: "community-org", sessionUserId: "community-org" });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "OWNER", brand: org("community-org", "My Community") },
    ]);
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...org("community-org", "My Community"),
      role: "BRAND",
    });
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0].relations).toEqual(["OWNER"]);
  });

  it("does NOT treat a plain creator's own user row as a program (role/orgType must both match)", async () => {
    seedActing();
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...org("creator-1", "Not an org", "COMMUNITY"),
      role: "CREATOR", // role gate: not a BRAND org account
    });
    const res = await GET();
    expect((await res.json()).programs).toEqual([]);
  });

  it("does NOT treat a BRAND org account's own row as a program (orgType must be COMMUNITY)", async () => {
    seedActing({ actingUserId: "brand-org" });
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...org("brand-org", "Axle", "BRAND"),
      role: "BRAND",
    });
    const res = await GET();
    expect((await res.json()).programs).toEqual([]);
  });

  it("deduplicates an org reachable BOTH ways, keeping the most direct relation (MEMBER over OWNER)", async () => {
    seedActing();
    mocks.prisma.brandMembership.findMany.mockResolvedValue([
      { brand: org("dual-1", "Dual") },
    ]);
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "OWNER", brand: org("dual-1", "Dual") },
    ]);
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0].relation).toBe("MEMBER");
  });

  it("deduplicates OWNER over STAFF when both a seat and the org's own row resolve", async () => {
    seedActing({ actingUserId: "community-org" });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { role: "MANAGER", brand: org("community-org", "Mine") },
    ]);
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...org("community-org", "Mine"),
      role: "BRAND",
    });
    const res = await GET();
    const { programs } = await res.json();
    expect(programs).toHaveLength(1);
    expect(programs[0].relation).toBe("OWNER");
  });

  it("scopes the ownership branch to COMMUNITY orgs — a brand-org seat is never surfaced (no member surface to link to)", async () => {
    seedActing();
    await GET();
    expect(mocks.prisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brand: { orgType: "COMMUNITY" } }),
      }),
    );
  });
});

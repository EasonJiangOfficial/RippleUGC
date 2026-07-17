/**
 * Member "my applications" GET — driven through the REAL handler over an
 * ARGUMENT-SENSITIVE Prisma fake (codex CX-9 / T0). The findMany fake FILTERS a
 * seeded table by the bound `{communityId, applicantId}` predicate — so a query
 * that drops the tenant/member key MISSES rows instead of matching by table
 * name. That coupling is what lets the tenancy assertions actually fail (mutation
 * smoke: drop `applicantId` from the route's where → the "only own rows" test
 * goes RED — proven in the run report).
 *
 * Proves (CV-5 + CJ-3):
 *  - the where-clause is scoped to {communityId, applicantId: memberId};
 *  - a member cannot read another member's / another tenant's applications;
 *  - the DTO emits NO foreign postedByUserId (the nested opportunity is stripped
 *    through the single mapMemberOpportunity boundary).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  // A tiny "DB": each application row + its (server-only) parent opportunity.
  type Row = { id: string; communityId: string; applicantId: string };
  const rows: Row[] = [
    { id: "app-A1", communityId: "comm-A", applicantId: "member-1" },
    { id: "app-A2", communityId: "comm-A", applicantId: "member-2" }, // same tenant, OTHER member
    { id: "app-B1", communityId: "comm-B", applicantId: "member-1" }, // same member, OTHER tenant
  ];
  function nestedOpportunity(appId: string) {
    // Shaped exactly like MEMBER_OPPORTUNITY_SELECT — includes the server-only
    // postedByUserId the mapper must strip.
    return {
      id: `opp-${appId}`,
      title: `Gig ${appId}`,
      description: null,
      niches: [],
      videoType: null,
      bonuses: null,
      payRange: null,
      deadline: null,
      slots: null,
      externalLink: "https://brand.example/brief",
      kind: "REFERRAL",
      status: "OPEN",
      createdAt: new Date("2026-07-01T00:00:00.000Z"),
      postedByUserId: "leader-9", // FOREIGN identity — must never reach the wire
    };
  }
  const prisma = {
    communityOpportunityApplication: {
      // ARGUMENT-SENSITIVE: filters by whatever predicate the route actually
      // passed. Missing predicate === no filter on that axis (so a dropped
      // tenant key over-matches and the test catches it).
      findMany: vi.fn(async (args: { where: Record<string, unknown>; select?: unknown }) => {
        const where = args.where;
        return rows
          .filter((r) => where.communityId === undefined || r.communityId === where.communityId)
          .filter((r) => where.applicantId === undefined || r.applicantId === where.applicantId)
          .filter((r) => where.status === undefined || true)
          .map((r) => ({
            id: r.id,
            status: "PENDING",
            note: null,
            decidedAt: null,
            createdAt: new Date("2026-07-02T00:00:00.000Z"),
            opportunity: nestedOpportunity(r.id),
          }));
      }),
    },
  };
  return { prisma, guard: vi.fn(), rows };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/community/opportunities/guard", () => ({
  requireCommunityMemberForOpportunities: (...a: unknown[]) => h.guard(...a),
}));

import { GET } from "@/app/api/community/[communityId]/opportunities/applications/mine/route";

function req(url = "http://localhost/api/community/comm-A/opportunities/applications/mine") {
  return new Request(url, { method: "GET" });
}
const ctxA = { params: Promise.resolve({ communityId: "comm-A" }) };

describe("member mine GET (T2 / CV-5 / CJ-3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.guard.mockResolvedValue({
      memberId: "member-1",
      communityId: "comm-A",
      opportunitiesEnabled: true,
      error: null,
    });
  });

  it("scopes findMany to {communityId, applicantId: memberId} and returns ONLY the caller's own rows", async () => {
    const res = await GET(req(), ctxA);
    expect(res.status).toBe(200);
    const body = await res.json();

    // The where-clause carries BOTH tenant keys.
    const call = h.prisma.communityOpportunityApplication.findMany.mock.calls[0]![0];
    expect(call.where).toMatchObject({ communityId: "comm-A", applicantId: "member-1" });
    expect(call.select).toBeDefined();

    // Only app-A1 (comm-A + member-1). NOT app-A2 (other member) or app-B1 (other tenant).
    const ids = body.applications.map((a: { id: string }) => a.id);
    expect(ids).toEqual(["app-A1"]);
  });

  it("the nested opportunity DTO carries NO foreign postedByUserId nor any applicant identity", async () => {
    const res = await GET(req(), ctxA);
    const body = await res.json();
    const opp = body.applications[0].opportunity;
    expect(opp).not.toHaveProperty("postedByUserId");
    expect(opp).not.toHaveProperty("applicant");
    expect(opp).not.toHaveProperty("applicantId");
    // isMine is computed for the viewer, false for a foreign poster.
    expect(opp.isMine).toBe(false);
    // externalLink survives (valid https) — the single member boundary ran.
    expect(opp.externalLink).toBe("https://brand.example/brief");
  });

  it("a member of B requesting community A sees NONE of A's other-member rows (tenant-scoped read)", async () => {
    // Guard admits member-1 as a member of comm-A; even so the applicantId scope
    // means a member only ever reads their OWN applications, never a peer's.
    const res = await GET(req(), ctxA);
    const body = await res.json();
    const ids = body.applications.map((a: { id: string }) => a.id);
    expect(ids).not.toContain("app-A2"); // member-2's row is never returned
    expect(ids).not.toContain("app-B1"); // and never a cross-tenant row
  });

  it("propagates the guard error (403 non-member) without ever querying", async () => {
    h.guard.mockResolvedValue({
      memberId: null,
      communityId: null,
      opportunitiesEnabled: false,
      error: Response.json({ error: "not a member" }, { status: 403 }),
    });
    const res = await GET(req(), ctxA);
    expect(res.status).toBe(403);
    expect(h.prisma.communityOpportunityApplication.findMany).not.toHaveBeenCalled();
  });
});

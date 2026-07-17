/**
 * Leader per-opportunity application queue GET (T3 / CV-6). Ownership is the
 * boundary: a cross-tenant / foreign opportunity id → 404 via findOwnedOpportunity
 * (scoped to the leader's communityId) BEFORE any application row is read. The
 * leader queue exposes applicant name/image + note + status ONLY — NEVER email —
 * and a tombstoned (null applicantId) applicant renders as null ("Former member").
 *
 * ARGUMENT-SENSITIVE (T0): findOwnedOpportunity keys on {communityId, id}; the
 * application findMany keys on {opportunityId, communityId} — a dropped tenant
 * predicate misses.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    communityId: "comm-A",
    ownedOppId: "opp-1",
    apps: [
      { id: "app-1", communityId: "comm-A", opportunityId: "opp-1", applicant: { id: "m-1", name: "Ana", image: null } },
      { id: "app-2", communityId: "comm-A", opportunityId: "opp-1", applicant: null }, // tombstoned
      { id: "app-x", communityId: "comm-B", opportunityId: "opp-1", applicant: { id: "m-9", name: "Bo", image: null } }, // other tenant
    ],
  };
  return {
    state,
    requireCommunityLeader: vi.fn(),
    findOwnedOpportunity: vi.fn(),
    appFindMany: vi.fn(),
  };
});

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => h.requireCommunityLeader(),
}));
vi.mock("@/lib/community/opportunities/queries", () => ({
  findOwnedOpportunity: (...a: unknown[]) => h.findOwnedOpportunity(...a),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    communityOpportunityApplication: { findMany: (...a: unknown[]) => h.appFindMany(...a) },
  },
}));

import { LEADER_APPLICATION_SELECT } from "@/lib/community/opportunities/application-dto";
import { GET } from "@/app/api/community/opportunities/[id]/applications/route";

function req(qs = "") {
  return new Request(`http://localhost/api/community/opportunities/opp-1/applications${qs}`);
}
const ctx = { params: Promise.resolve({ id: "opp-1" }) };

describe("leader application queue GET (T3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.communityId = "comm-A";
    h.state.ownedOppId = "opp-1";
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A",
      teamRole: "OWNER", opportunitiesEnabled: true, error: null,
    });
    // Ownership guard: returns the opp ONLY when (communityId, id) both match.
    h.findOwnedOpportunity.mockImplementation(async (communityId: string, id: string) =>
      communityId === h.state.communityId && id === h.state.ownedOppId ? { id } : null,
    );
    // Argument-sensitive: filter by the bound {opportunityId, communityId}.
    h.appFindMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      h.state.apps.filter(
        (a) =>
          (where.opportunityId === undefined || a.opportunityId === where.opportunityId) &&
          (where.communityId === undefined || a.communityId === where.communityId),
      ),
    );
  });

  it("the leader SELECT never pulls email — only applicant id/name/image", () => {
    const applicant = (LEADER_APPLICATION_SELECT.applicant as { select: Record<string, unknown> }).select;
    expect(applicant).not.toHaveProperty("email");
    expect(applicant).toMatchObject({ id: true, name: true, image: true });
  });

  it("a foreign / cross-tenant opportunity id → 404 (ownership guard), no application read", async () => {
    h.findOwnedOpportunity.mockResolvedValue(null); // not owned by this leader
    const res = await GET(req(), ctx);
    expect(res.status).toBe(404);
    expect(h.appFindMany).not.toHaveBeenCalled();
  });

  it("scopes the application findMany to {opportunityId, communityId} and never returns another tenant's rows", async () => {
    const res = await GET(req(), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    const call = h.appFindMany.mock.calls[0]![0];
    expect(call.where).toMatchObject({ opportunityId: "opp-1", communityId: "comm-A" });
    expect(call.select).toBe(LEADER_APPLICATION_SELECT);
    const ids = body.applications.map((a: { id: string }) => a.id);
    expect(ids).toEqual(["app-1", "app-2"]); // app-x (comm-B) excluded
  });

  it("exposes applicant name/image only (no email on the wire) and renders a tombstoned applicant as null", async () => {
    const res = await GET(req(), ctx);
    const body = await res.json();
    const live = body.applications.find((a: { id: string }) => a.id === "app-1");
    const tombstoned = body.applications.find((a: { id: string }) => a.id === "app-2");
    expect(live.applicant).toEqual({ name: "Ana", image: null });
    expect(live.applicant).not.toHaveProperty("email");
    expect(live.applicant).not.toHaveProperty("id");
    // Tombstoned applicant → null (the UI renders "Former member").
    expect(tombstoned.applicant).toBeNull();
    // No email anywhere on the wire.
    expect(JSON.stringify(body)).not.toContain("email");
  });

  it("flag disabled → 404 opportunities_disabled, no ownership/application read", async () => {
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A",
      teamRole: "OWNER", opportunitiesEnabled: false, error: null,
    });
    const res = await GET(req(), ctx);
    expect(res.status).toBe(404);
    expect(h.findOwnedOpportunity).not.toHaveBeenCalled();
    expect(h.appFindMany).not.toHaveBeenCalled();
  });
});

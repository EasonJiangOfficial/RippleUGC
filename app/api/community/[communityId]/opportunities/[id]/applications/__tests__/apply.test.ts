/**
 * Member apply route — eligibility re-checked under the opportunity lock; P2002
 * → 409 already_applied; closed/expired/full → 409. Real handler over mock Prisma.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    community: { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true } as Record<string, unknown> | null,
    membership: { creatorId: "member-1" } as { creatorId: string } | null,
    opportunity: {
      id: "opp-1", status: "OPEN", deadline: null as Date | null, slots: 2 as number | null, closeReason: null, postedByUserId: "leader-1",
    } as Record<string, unknown> | null,
    acceptedCount: 0,
    createResult: { id: "app-new", status: "PENDING", createdAt: new Date() } as unknown,
    createThrows: null as unknown,
  };
  const prisma: Record<string, unknown> = {
    // ARGUMENT-SENSITIVE (J2-6): the lock SELECTs FAIL CLOSED unless the bound
    // tenant/member/opportunity values match — dropping communityId/memberId/
    // opportunityId from a production lock query interpolates the wrong value here
    // and MISSES (returns nothing), so a leaked tenant predicate goes RED rather
    // than matching by table name. Bound values: communityId=comm-A,
    // memberId=member-1, opportunityId=opp-1.
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
      const sql = strings.join("?");
      // Slot-truth count (J2-2): membership-JOINed COUNT over ACCEPTED apps. Check
      // this BEFORE the plain-table branches so its FROM
      // "CommunityOpportunityApplication" is not misread as an opportunity lock.
      if (sql.includes("COUNT(") && sql.includes('JOIN "BrandMembership"')) {
        return [{ count: BigInt(state.acceptedCount) }];
      }
      if (sql.includes('FROM "User"')) {
        // lockCommunityRow: WHERE "id" = $1 FOR SHARE
        return state.community && vals[0] === "comm-A" ? [state.community] : [];
      }
      if (sql.includes('FROM "BrandMembership"')) {
        // lockMembershipRow: WHERE "brandId" = $1 AND "creatorId" = $2 FOR UPDATE
        return state.membership && vals[0] === "comm-A" && vals[1] === "member-1"
          ? [state.membership]
          : [];
      }
      if (sql.includes('FROM "CommunityOpportunity"')) {
        // lockOpportunityRow: WHERE "id" = $1 AND "communityId" = $2 FOR UPDATE
        return state.opportunity && vals[0] === "opp-1" && vals[1] === "comm-A"
          ? [state.opportunity]
          : [];
      }
      return [];
    }),
    communityOpportunityApplication: {
      create: vi.fn(async () => {
        if (state.createThrows) throw state.createThrows;
        return state.createResult;
      }),
    },
  };
  prisma.$transaction = vi.fn(async (cb: (tx: unknown) => unknown) => cb(prisma));
  return { state, prisma, guard: vi.fn(), checkRateLimit: vi.fn() };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/community/opportunities/guard", () => ({
  requireCommunityMemberForOpportunities: (...a: unknown[]) => h.guard(...a),
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => h.checkRateLimit(...a) }));

import { POST } from "@/app/api/community/[communityId]/opportunities/[id]/applications/route";

const ctx = { params: Promise.resolve({ communityId: "comm-A", id: "opp-1" }) };
function req(body: unknown = {}) {
  return new Request("http://localhost/api/community/comm-A/opportunities/opp-1/applications", {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });
}

describe("member apply POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
    h.state.membership = { creatorId: "member-1" };
    h.state.opportunity = { id: "opp-1", status: "OPEN", deadline: null, slots: 2, closeReason: null, postedByUserId: "leader-1" };
    h.state.acceptedCount = 0;
    h.state.createThrows = null;
    h.state.createResult = { id: "app-new", status: "PENDING", createdAt: new Date() };
    h.guard.mockResolvedValue({ memberId: "member-1", communityId: "comm-A", opportunitiesEnabled: true, error: null });
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  });

  it("applies to an OPEN unexpired opportunity with room → 201, bound communityId from path", async () => {
    const res = await POST(req({ note: "hi" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.application).toMatchObject({ id: "app-new", status: "PENDING" });
    const createArgs = (h.prisma.communityOpportunityApplication as { create: ReturnType<typeof vi.fn> }).create.mock.calls[0][0];
    expect(createArgs.data).toMatchObject({
      opportunityId: "opp-1", communityId: "comm-A", applicantId: "member-1", status: "PENDING",
    });
  });

  it("double-submit (P2002) → 409 already_applied", async () => {
    h.state.createThrows = Object.assign(new Error("unique"), { code: "P2002" });
    const res = await POST(req(), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("already_applied");
  });

  it("parent not OPEN → 409 already_closed", async () => {
    h.state.opportunity = { id: "opp-1", status: "CLOSED", deadline: null, slots: 2, closeReason: "MANUAL", postedByUserId: "leader-1" };
    const res = await POST(req(), ctx);
    expect((await res.json()).error).toBe("already_closed");
    expect(res.status).toBe(409);
  });

  it("expired deadline → 409 deadline_passed", async () => {
    h.state.opportunity = { id: "opp-1", status: "OPEN", deadline: new Date("2020-01-01"), slots: 2, closeReason: null, postedByUserId: "leader-1" };
    const res = await POST(req(), ctx);
    expect((await res.json()).error).toBe("deadline_passed");
  });

  it("full (acceptedCount ≥ slots) → 409 slots_full, no insert", async () => {
    h.state.acceptedCount = 2;
    const res = await POST(req(), ctx);
    expect((await res.json()).error).toBe("slots_full");
    expect((h.prisma.communityOpportunityApplication as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
  });

  it("removed member (membership lock misses) → 403 not_a_member", async () => {
    h.state.membership = null;
    const res = await POST(req(), ctx);
    expect(res.status).toBe(403);
  });
});

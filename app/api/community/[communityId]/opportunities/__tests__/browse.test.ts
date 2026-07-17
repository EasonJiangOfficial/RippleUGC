/**
 * Member browse route — driven through the REAL handler over a mock Prisma.
 *
 * Proves verifier C1: the member wire NEVER carries a foreign postedByUserId
 * (even though MEMBER_OPPORTUNITY_SELECT selects it server-side to derive
 * isMine). Also: path-bound tenancy (the guard's error is propagated; the
 * findMany is scoped to the PATH communityId + the OPEN/own-referral visibility),
 * and strict query parsing (kind=DROP / bad cursor → 400).
 *
 * Mutation-smoke anchor: making the member DTO emit postedByUserId turns the
 * privacy assertion RED.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  guard: vi.fn(),
  findMany: vi.fn(),
  appFindMany: vi.fn(),
  groupBy: vi.fn(),
}));

vi.mock("@/lib/community/opportunities/guard", () => ({
  requireCommunityMemberForOpportunities: (...a: unknown[]) => h.guard(...a),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    communityOpportunity: { findMany: (...a: unknown[]) => h.findMany(...a) },
    communityOpportunityApplication: {
      findMany: (...a: unknown[]) => h.appFindMany(...a),
      groupBy: (...a: unknown[]) => h.groupBy(...a),
    },
  },
}));

import { NextResponse } from "next/server";
import { GET } from "@/app/api/community/[communityId]/opportunities/route";

function req(qs = "") {
  return new Request(`http://localhost/api/community/comm-B/opportunities${qs}`);
}
const ctx = { params: Promise.resolve({ communityId: "comm-B" }) };

const ok = { memberId: "viewer-1", communityId: "comm-B", opportunitiesEnabled: true, error: null };

function row(over: Record<string, unknown> = {}) {
  return {
    id: "opp-1", title: "Beauty UGC", description: null, niches: ["beauty"],
    videoType: null, bonuses: null, payRange: null, deadline: null, slots: null,
    externalLink: null, kind: "OPPORTUNITY", status: "OPEN",
    createdAt: new Date("2026-06-01"), postedByUserId: "SOMEONE-ELSE", ...over,
  };
}

describe("member browse GET", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.guard.mockResolvedValue(ok);
    h.appFindMany.mockResolvedValue([]);
    h.groupBy.mockResolvedValue([]);
  });

  it("C1: the wire NEVER contains a foreign postedByUserId; isMine is derived", async () => {
    h.findMany.mockResolvedValue([row({ postedByUserId: "SOMEONE-ELSE" })]);
    const res = await GET(req(), ctx);
    const body = await res.json();
    expect(res.status).toBe(200);
    const o = body.opportunities[0];
    expect(o).not.toHaveProperty("postedByUserId");
    expect(o.isMine).toBe(false);
    // Nothing in the serialized wire mentions the poster id.
    expect(JSON.stringify(body)).not.toContain("SOMEONE-ELSE");
  });

  it("own referral → isMine true, still no postedByUserId key", async () => {
    h.findMany.mockResolvedValue([row({ postedByUserId: "viewer-1", status: "PENDING" })]);
    const res = await GET(req(), ctx);
    const body = await res.json();
    const o = body.opportunities[0];
    expect(o).not.toHaveProperty("postedByUserId");
    expect(o.isMine).toBe(true);
  });

  it("scopes findMany to the PATH communityId + OPEN/own-referral visibility", async () => {
    h.findMany.mockResolvedValue([]);
    await GET(req(), ctx);
    expect(h.guard).toHaveBeenCalledWith("comm-B");
    const arg = h.findMany.mock.calls[0][0];
    expect(arg.where.communityId).toBe("comm-B");
    // The visibility OR is present (OPEN+unexpired OR own PENDING/REJECTED).
    const vis = arg.where.AND[0];
    expect(vis.OR).toHaveLength(2);
    expect(vis.OR[1]).toMatchObject({ postedByUserId: "viewer-1" });
  });

  it("propagates the guard error (path-bound tenancy: member of B denied on A)", async () => {
    h.guard.mockResolvedValue({
      memberId: null, communityId: null, opportunitiesEnabled: false,
      error: NextResponse.json({ error: "You are not a member of this community" }, { status: 403 }),
    });
    const res = await GET(
      new Request("http://localhost/api/community/comm-A/opportunities"),
      { params: Promise.resolve({ communityId: "comm-A" }) },
    );
    expect(res.status).toBe(403);
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it("kind=DROP → 400 invalid_query", async () => {
    const res = await GET(req("?kind=DROP"), ctx);
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_query");
  });

  it("malformed cursor → 400 invalid_query", async () => {
    const res = await GET(req("?cursor=%%%not-base64%%%"), ctx);
    expect(res.status).toBe(400);
  });
});

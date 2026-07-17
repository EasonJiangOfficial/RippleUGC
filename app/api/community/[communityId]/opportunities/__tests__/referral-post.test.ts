/**
 * Member referral POST (T1 / CV-4) — the MODERATION GATE. A member share is
 * ALWAYS persisted as kind=REFERRAL + status=PENDING no matter what the client
 * body claims (kind=OPPORTUNITY / status=OPEN are ignored, server hard-set,
 * §3.3¹). Driven through the REAL handler over an ARGUMENT-SENSITIVE Prisma fake
 * (T0): the membership FOR UPDATE lock KEYS ON {communityId, memberId}, so a
 * removed member (lock misses) → 403.
 *
 * Mutation smoke: replace the hard-set kind:"REFERRAL"/status:"PENDING" with the
 * client value → the moderation-gate assertion goes RED (proven in the report).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    communityId: "comm-A",
    memberId: "member-1",
    community: { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true } as Record<string, unknown> | null,
    membershipPresent: true,
  };
  const prisma: Record<string, unknown> = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "User"')) {
        return values[0] === state.communityId && state.community ? [state.community] : [];
      }
      if (sql.includes('FROM "BrandMembership"')) {
        // values[0] = communityId (brandId), values[1] = memberId (creatorId)
        return state.membershipPresent &&
          values[0] === state.communityId &&
          values[1] === state.memberId
          ? [{ creatorId: state.memberId }]
          : [];
      }
      return [];
    }),
    communityOpportunity: {
      // Echo the persisted data back in MEMBER_OPPORTUNITY_SELECT shape.
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "opp-new",
        title: data.title ?? "Referral",
        description: data.description ?? null,
        niches: data.niches ?? [],
        videoType: data.videoType ?? null,
        bonuses: data.bonuses ?? null,
        payRange: data.payRange ?? null,
        deadline: data.deadline ?? null,
        slots: data.slots ?? null,
        externalLink: data.externalLink ?? null,
        kind: data.kind,
        status: data.status,
        createdAt: new Date("2026-07-01"),
        postedByUserId: data.postedByUserId,
      })),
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

import { NextResponse } from "next/server";
import { POST } from "@/app/api/community/[communityId]/opportunities/route";

const ctx = { params: Promise.resolve({ communityId: "comm-A" }) };
function req(body: unknown) {
  return new Request("http://localhost/api/community/comm-A/opportunities", {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });
}

describe("member referral POST (T1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.communityId = "comm-A";
    h.state.memberId = "member-1";
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
    h.state.membershipPresent = true;
    h.guard.mockResolvedValue({ memberId: "member-1", communityId: "comm-A", opportunitiesEnabled: true, error: null });
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  });

  it("MODERATION GATE: a client kind=OPPORTUNITY/status=OPEN body still persists kind=REFERRAL + status=PENDING", async () => {
    const res = await POST(req({ title: "My gig", kind: "OPPORTUNITY", status: "OPEN" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(201);

    const createArgs = (h.prisma.communityOpportunity as { create: ReturnType<typeof vi.fn> }).create.mock.calls[0][0];
    // Server hard-set — the client's kind/status are ignored.
    expect(createArgs.data.kind).toBe("REFERRAL");
    expect(createArgs.data.status).toBe("PENDING");
    expect(createArgs.data.communityId).toBe("comm-A");
    expect(createArgs.data.postedByUserId).toBe("member-1");
    // And the wire echoes REFERRAL/PENDING, never OPEN.
    expect(body.opportunity.kind).toBe("REFERRAL");
    expect(body.opportunity.status).toBe("PENDING");
  });

  it("a REMOVED member (membership FOR UPDATE lock misses) → 403 not_a_member, no create", async () => {
    h.state.membershipPresent = false;
    const res = await POST(req({ title: "My gig" }), ctx);
    expect(res.status).toBe(403);
    expect((h.prisma.communityOpportunity as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
  });

  it("a wrong-tenant / disabled community (lock re-read fails the flag) → 404 opportunities_disabled, no create", async () => {
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: false };
    const res = await POST(req({ title: "My gig" }), ctx);
    expect(res.status).toBe(404);
    expect((h.prisma.communityOpportunity as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
  });

  it("propagates the guard rejection (non-member / flag-off pre-check) without touching the DB", async () => {
    h.guard.mockResolvedValue({
      memberId: null, communityId: null, opportunitiesEnabled: false,
      error: NextResponse.json({ error: "You are not a member of this community" }, { status: 403 }),
    });
    const res = await POST(req({ title: "My gig" }), ctx);
    expect(res.status).toBe(403);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("an invalid body (missing title) → 400 invalid_body, no create", async () => {
    const res = await POST(req({ description: "no title" }), ctx);
    expect(res.status).toBe(400);
    expect((h.prisma.communityOpportunity as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
  });
});

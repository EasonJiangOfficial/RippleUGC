/**
 * Leader accept/decline decision route — driven through the REAL handler over a
 * mock Prisma (repo convention; real 2-connection concurrency is DEFERRED,
 * documented CONCERN plan §11).
 *
 * Proves verifier C2 + the binding contract:
 *  - ACCEPT counts accepted INSIDE the opportunity FOR UPDATE tx (count issued on
 *    the tx client) → over-cap → 409 slots_full; the fill auto-closes FULL.
 *  - the application is bound to {appId, opportunityId, communityId} (can't reach
 *    opp-X's app via opp-Y).
 *  - decisionVersion++ on a real transition; same-state → 200 no-op (no bump).
 *  - DECLINED→ACCEPTED against a CLOSED parent → 409.
 *
 * Mutation-smoke anchors: dropping the slots re-check (over-cap test RED),
 * narrowing the findFirst scope to {id} (binding test RED).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    community: { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true } as
      | { role: string; orgType: string; opportunitiesEnabled: boolean }
      | null,
    opportunity: {
      id: "opp-1",
      status: "OPEN",
      deadline: null as Date | null,
      slots: 3 as number | null,
      closeReason: null as string | null,
      postedByUserId: "leader-1",
    } as Record<string, unknown> | null,
    app: {
      id: "app-1",
      status: "PENDING",
      applicantId: "member-9",
    } as { id: string; status: string; applicantId: string | null } | null,
    acceptedCount: 0,
    title: "Beauty UGC",
  };

  const prisma: Record<string, unknown> = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "User"')) return state.community ? [state.community] : [];
      if (sql.includes('FROM "CommunityOpportunity"'))
        return state.opportunity ? [state.opportunity] : [];
      return [];
    }),
    communityOpportunity: {
      findUnique: vi.fn(async () => ({ title: state.title })),
      update: vi.fn(async () => ({})),
    },
    communityOpportunityApplication: {
      findFirst: vi.fn(async () => state.app),
      count: vi.fn(async () => state.acceptedCount),
      update: vi.fn(async () => ({
        decisionVersion: 1,
        applicantId: state.app?.applicantId ?? null,
      })),
    },
  };
  prisma.$transaction = vi.fn(
    async (cb: (tx: unknown) => unknown) => cb(prisma),
  );

  return {
    state,
    prisma,
    requireCommunityLeader: vi.fn(),
    checkRateLimit: vi.fn(),
    createInAppNotification: vi.fn(),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => h.requireCommunityLeader(),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => h.checkRateLimit(...a),
}));
vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: (...a: unknown[]) => h.createInAppNotification(...a),
}));

import { PATCH } from "@/app/api/community/opportunities/[id]/applications/[appId]/route";

function req(body: unknown) {
  return new Request("http://localhost/api/community/opportunities/opp-1/applications/app-1", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
const ctx = { params: Promise.resolve({ id: "opp-1", appId: "app-1" }) };

describe("PATCH decision route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
    h.state.opportunity = {
      id: "opp-1", status: "OPEN", deadline: null, slots: 3, closeReason: null, postedByUserId: "leader-1",
    };
    h.state.app = { id: "app-1", status: "PENDING", applicantId: "member-9" };
    h.state.acceptedCount = 0;
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A",
      teamRole: "OWNER", opportunitiesEnabled: true, error: null,
    });
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
    h.createInAppNotification.mockResolvedValue({ ok: true });
  });

  it("accepts a PENDING app: counts on the TX client, bumps decisionVersion, notifies", async () => {
    h.state.acceptedCount = 1; // room (slots 3)
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);

    // C2: the accepted-count was derived on the transaction client.
    const countMock = (h.prisma.communityOpportunityApplication as { count: ReturnType<typeof vi.fn> }).count;
    expect(countMock).toHaveBeenCalledWith({
      where: { opportunityId: "opp-1", status: "ACCEPTED" },
    });
    const updMock = (h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update;
    expect(updMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "app-1" },
        data: expect.objectContaining({
          status: "ACCEPTED",
          decidedByUserId: "leader-1",
          decisionVersion: { increment: 1 },
        }),
      }),
    );
    // Did NOT fill the last slot → no auto-close.
    expect((h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect(h.createInAppNotification).toHaveBeenCalledTimes(1);
  });

  it("accept filling the last slot auto-closes the parent FULL", async () => {
    h.state.opportunity = { id: "opp-1", status: "OPEN", deadline: null, slots: 3, closeReason: null, postedByUserId: "leader-1" };
    h.state.acceptedCount = 2; // +1 === slots
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect((h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "opp-1" },
        data: expect.objectContaining({ status: "CLOSED", closeReason: "FULL" }),
      }),
    );
    expect(body.opportunityStatus).toBe("CLOSED");
  });

  it("accepting the (slots+1)th → 409 slots_full, no write", async () => {
    h.state.acceptedCount = 3; // already full (slots 3)
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("slots_full");
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
  });

  it("binds the application to {appId, opportunityId, communityId}", async () => {
    h.state.app = null; // mismatched parent/tenant → findFirst misses
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(404);
    const ff = (h.prisma.communityOpportunityApplication as { findFirst: ReturnType<typeof vi.fn> }).findFirst;
    expect(ff).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "app-1", opportunityId: "opp-1", communityId: "comm-A" },
      }),
    );
  });

  it("DECLINED→ACCEPTED against a CLOSED parent → 409 invalid_transition", async () => {
    h.state.opportunity = { id: "opp-1", status: "CLOSED", deadline: null, slots: 3, closeReason: "MANUAL", postedByUserId: "leader-1" };
    h.state.app = { id: "app-1", status: "DECLINED", applicantId: "member-9" };
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("invalid_transition");
  });

  it("same-state ACCEPTED→ACCEPTED is a 200 no-op (no update, no notify, no bump)", async () => {
    h.state.app = { id: "app-1", status: "ACCEPTED", applicantId: "member-9" };
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect(h.createInAppNotification).not.toHaveBeenCalled();
  });

  it("per-app reversal limit → 429 too_many_reversals", async () => {
    h.checkRateLimit.mockImplementation(async (key: string) =>
      key.startsWith("app-reversal:")
        ? { allowed: false, remaining: 0, retryAfterSec: 60 }
        : { allowed: true, remaining: 9, retryAfterSec: 0 },
    );
    const res = await PATCH(req({ status: "DECLINED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(429);
    expect(body.error).toBe("too_many_reversals");
  });
});

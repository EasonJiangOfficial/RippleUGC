/**
 * Leader Opportunities board — create POST + list/counts GET (T4 / CV-7). Driven
 * through the REAL handler over a mock Prisma.
 *
 *  - POST: forces status=OPEN + openedAt=now, stamps postedByUserId=leader.userId,
 *    and calls fanOutOpportunityOpen AFTER the tx commits with posterId=leader.userId.
 *  - GET: maps the status groupBy → {open,pending,closed,rejected} counts,
 *    including a status with ZERO rows (→ 0, never undefined).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    communityId: "comm-A",
    community: { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true } as Record<string, unknown> | null,
    grouped: [] as Array<{ status: string; _count: { _all: number } }>,
  };
  function leaderRow(over: Record<string, unknown> = {}) {
    return {
      id: "opp-new", communityId: "comm-A", postedByUserId: "leader-1", title: "Gig",
      description: null, niches: [], videoType: null, bonuses: null, payRange: null,
      deadline: null, slots: null, externalLink: null, kind: "OPPORTUNITY",
      status: "OPEN", closeReason: null, openedAt: new Date("2026-07-01"),
      moderatedAt: null, moderatedByUserId: null, closedAt: null,
      createdAt: new Date("2026-07-01"), updatedAt: new Date("2026-07-01"),
      _count: { applications: 0 }, ...over,
    };
  }
  const prisma: Record<string, unknown> = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "User"')) {
        return values[0] === state.communityId && state.community ? [state.community] : [];
      }
      return [];
    }),
    communityOpportunity: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) =>
        leaderRow({ status: data.status, openedAt: data.openedAt, postedByUserId: data.postedByUserId, kind: data.kind, title: data.title }),
      ),
      // ARGUMENT-SENSITIVE (J2-6): the leader board is tenant-scoped by
      // `where.communityId`. FAIL CLOSED unless the bound communityId matches —
      // dropping the tenant predicate from the production query returns nothing
      // (the list/counts tests go RED) instead of leaking every tenant's board.
      findMany: vi.fn(async ({ where }: { where?: { communityId?: string } }) =>
        where?.communityId === state.communityId ? [leaderRow()] : [],
      ),
      groupBy: vi.fn(async ({ where }: { where?: { communityId?: string } }) =>
        where?.communityId === state.communityId ? state.grouped : [],
      ),
    },
  };
  prisma.$transaction = vi.fn(async (cb: (tx: unknown) => unknown) => cb(prisma));
  return { state, prisma, requireCommunityLeader: vi.fn(), checkRateLimit: vi.fn(), fanOut: vi.fn() };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader: () => h.requireCommunityLeader() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => h.checkRateLimit(...a) }));
vi.mock("@/lib/community/opportunities/notifications", () => ({
  fanOutOpportunityOpen: (...a: unknown[]) => h.fanOut(...a),
}));

import { GET, POST } from "@/app/api/community/opportunities/route";

function postReq(body: unknown) {
  return new Request("http://localhost/api/community/opportunities", {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });
}
function getReq(qs = "") {
  return new Request(`http://localhost/api/community/opportunities${qs}`);
}

describe("leader board POST + GET (T4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.communityId = "comm-A";
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
    h.state.grouped = [];
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A",
      teamRole: "OWNER", opportunitiesEnabled: true, error: null,
    });
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
    h.fanOut.mockResolvedValue({ dispatched: true });
  });

  it("POST creates status=OPEN + openedAt, stamps posterId=leader, and fans out AFTER commit", async () => {
    const res = await POST(postReq({ title: "New gig" }));
    const body = await res.json();
    expect(res.status).toBe(201);

    const createArgs = (h.prisma.communityOpportunity as { create: ReturnType<typeof vi.fn> }).create.mock.calls[0][0];
    expect(createArgs.data.status).toBe("OPEN");
    expect(createArgs.data.openedAt).toBeInstanceOf(Date);
    expect(createArgs.data.postedByUserId).toBe("leader-1");
    expect(createArgs.data.communityId).toBe("comm-A");
    expect(createArgs.data.kind).toBe("OPPORTUNITY"); // default when unspecified

    // Fan-out fired once, AFTER the tx, with posterId = the leader.
    expect(h.fanOut).toHaveBeenCalledTimes(1);
    expect(h.fanOut).toHaveBeenCalledWith(
      expect.objectContaining({ communityId: "comm-A", posterId: "leader-1", opportunityId: "opp-new" }),
    );
    expect(body.opportunity.status).toBe("OPEN");
  });

  it("POST with the transaction committing BEFORE fan-out (fan-out is post-commit best-effort)", async () => {
    // Assert ordering: $transaction resolves before fanOut is invoked.
    const order: string[] = [];
    (h.prisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation(async (cb: (tx: unknown) => unknown) => {
      const r = await cb(h.prisma);
      order.push("tx-commit");
      return r;
    });
    h.fanOut.mockImplementation(async () => { order.push("fanout"); return {}; });
    await POST(postReq({ title: "X" }));
    expect(order).toEqual(["tx-commit", "fanout"]);
  });

  it("POST rejected 429 when the rate limit denies (no create, no fan-out)", async () => {
    h.checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 30 });
    const res = await POST(postReq({ title: "X" }));
    expect(res.status).toBe(429);
    expect((h.prisma.communityOpportunity as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
    expect(h.fanOut).not.toHaveBeenCalled();
  });

  it("J2-6: the board list AND counts are BOTH scoped by the leader's communityId (tenant predicate present)", async () => {
    h.state.grouped = [{ status: "OPEN", _count: { _all: 1 } }];
    await GET(getReq());
    // Assert the PRODUCTION query carries the tenant predicate — dropping it (an
    // IDOR that leaks every tenant's board) makes communityId undefined → RED,
    // and the argument-sensitive fakes above return nothing.
    const findManyWhere = (h.prisma.communityOpportunity as { findMany: ReturnType<typeof vi.fn> }).findMany.mock.calls[0][0].where;
    const groupByWhere = (h.prisma.communityOpportunity as { groupBy: ReturnType<typeof vi.fn> }).groupBy.mock.calls[0][0].where;
    expect(findManyWhere.communityId).toBe("comm-A");
    expect(groupByWhere.communityId).toBe("comm-A");
  });

  it("GET maps the status groupBy → {open,pending,closed,rejected}, a zero-row status is 0", async () => {
    h.state.grouped = [
      { status: "OPEN", _count: { _all: 3 } },
      { status: "PENDING", _count: { _all: 1 } },
      { status: "CLOSED", _count: { _all: 2 } },
      // REJECTED omitted → must surface as 0, never undefined.
    ];
    const res = await GET(getReq());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.counts).toEqual({ open: 3, pending: 1, closed: 2, rejected: 0 });
  });

  it("GET/POST 404 when the Opportunities flag is off", async () => {
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A",
      teamRole: "OWNER", opportunitiesEnabled: false, error: null,
    });
    expect((await GET(getReq())).status).toBe(404);
    expect((await POST(postReq({ title: "X" }))).status).toBe(404);
  });
});

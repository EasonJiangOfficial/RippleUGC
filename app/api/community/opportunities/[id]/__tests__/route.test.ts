/**
 * Leader [id] route — DELETE-vs-applications (409 preserves Applied history) and
 * PATCH reopen/no-op/disabled, driven through the REAL handler over mock Prisma.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    community: { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true } as Record<string, unknown> | null,
    opportunity: {
      id: "opp-1", status: "CLOSED", deadline: null, slots: null, closeReason: "MANUAL", postedByUserId: "leader-1",
    } as Record<string, unknown> | null,
    openedAt: new Date("2026-01-01") as Date | null,
    acceptedCount: 0,
    applicationCount: 0,
  };
  const leaderSelectRow = () => ({
    id: "opp-1", communityId: "comm-A", postedByUserId: "leader-1", title: "Gig",
    description: null, niches: [], videoType: null, bonuses: null, payRange: null,
    deadline: null, slots: state.opportunity?.slots ?? null, externalLink: null,
    kind: "OPPORTUNITY", status: "OPEN", closeReason: null, openedAt: state.openedAt,
    moderatedAt: null, moderatedByUserId: null, closedAt: null,
    createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-02"),
    _count: { applications: 0 },
  });
  const prisma: Record<string, unknown> = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "User"')) return state.community ? [state.community] : [];
      if (sql.includes('FROM "CommunityOpportunity"')) return state.opportunity ? [state.opportunity] : [];
      return [];
    }),
    communityOpportunity: {
      findUnique: vi.fn(async () => ({ openedAt: state.openedAt })),
      findFirst: vi.fn(async () => leaderSelectRow()),
      update: vi.fn(async () => leaderSelectRow()),
      delete: vi.fn(async () => ({})),
    },
    communityOpportunityApplication: {
      count: vi.fn(async () => state.applicationCount),
    },
  };
  prisma.$transaction = vi.fn(async (cb: (tx: unknown) => unknown) => cb(prisma));
  return { state, prisma, requireCommunityLeader: vi.fn(), checkRateLimit: vi.fn(), leaderSelectRow };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader: () => h.requireCommunityLeader() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => h.checkRateLimit(...a) }));
vi.mock("@/lib/community/opportunities/notifications", () => ({ fanOutOpportunityOpen: vi.fn(async () => ({})) }));

import { PATCH, DELETE } from "@/app/api/community/opportunities/[id]/route";

const ctx = { params: Promise.resolve({ id: "opp-1" }) };
function patchReq(body: unknown) {
  return new Request("http://localhost/api/community/opportunities/opp-1", {
    method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  });
}

describe("leader [id] route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
    h.state.opportunity = { id: "opp-1", status: "CLOSED", deadline: null, slots: null, closeReason: "MANUAL", postedByUserId: "leader-1" };
    h.state.openedAt = new Date("2026-01-01");
    h.state.applicationCount = 0;
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A", teamRole: "OWNER", opportunitiesEnabled: true, error: null,
    });
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  });

  it("DELETE with applications present → 409 has_applications, no delete", async () => {
    h.state.applicationCount = 3;
    const res = await DELETE(new Request("http://localhost", { method: "DELETE" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("has_applications");
    expect((h.prisma.communityOpportunity as { delete: ReturnType<typeof vi.fn> }).delete).not.toHaveBeenCalled();
  });

  it("DELETE with no applications → 200 ok, deletes", async () => {
    h.state.applicationCount = 0;
    const res = await DELETE(new Request("http://localhost", { method: "DELETE" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect((h.prisma.communityOpportunity as { delete: ReturnType<typeof vi.fn> }).delete).toHaveBeenCalled();
  });

  it("PATCH reopen (explicit status:OPEN) on a CLOSED row updates status + clears closeReason", async () => {
    const res = await PATCH(patchReq({ status: "OPEN" }), ctx);
    expect(res.status).toBe(200);
    const upd = (h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update;
    expect(upd).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "OPEN", closeReason: null, closedAt: null }) }),
    );
  });

  it("PATCH slots-only on a CLOSED row never reopens it (no status write)", async () => {
    const res = await PATCH(patchReq({ slots: 9 }), ctx);
    expect(res.status).toBe(200);
    const upd = (h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update;
    const data = upd.mock.calls[0][0].data;
    expect(data.slots).toBe(9);
    expect(data.status).toBeUndefined();
  });

  it("T7: reopening an EXPIRED CLOSED row (no new deadline) → 409 deadline_passed, NO fan-out", async () => {
    // Locked opportunity carries a past deadline; a bare status:OPEN reopen must
    // be rejected and fan-out must NOT fire.
    h.state.opportunity = {
      id: "opp-1", status: "CLOSED", deadline: new Date("2020-01-01T00:00:00.000Z"),
      slots: null, closeReason: "MANUAL", postedByUserId: "leader-1",
    };
    const { fanOutOpportunityOpen } = await import("@/lib/community/opportunities/notifications");
    const res = await PATCH(patchReq({ status: "OPEN" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("deadline_passed");
    expect(fanOutOpportunityOpen).not.toHaveBeenCalled();
    expect((h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
  });

  it("T7: combined {deadline: future, status: OPEN} un-expires and reopens (200)", async () => {
    h.state.opportunity = {
      id: "opp-1", status: "CLOSED", deadline: new Date("2020-01-01T00:00:00.000Z"),
      slots: null, closeReason: "MANUAL", postedByUserId: "leader-1",
    };
    const res = await PATCH(patchReq({ status: "OPEN", deadline: "2099-01-01" }), ctx);
    expect(res.status).toBe(200);
    const upd = (h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update;
    expect(upd).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "OPEN", deadline: expect.any(Date) }) }),
    );
  });

  it("PATCH with the flag disabled → 404", async () => {
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A", teamRole: "OWNER", opportunitiesEnabled: false, error: null,
    });
    const res = await PATCH(patchReq({ status: "OPEN" }), ctx);
    expect(res.status).toBe(404);
  });
});

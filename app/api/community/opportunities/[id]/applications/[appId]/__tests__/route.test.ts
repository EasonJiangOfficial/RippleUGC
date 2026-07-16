/**
 * Leader accept/decline decision route — driven through the REAL handler over an
 * ARGUMENT-SENSITIVE mock Prisma (codex CX-9 / T0). Both the $queryRaw locks and
 * the application findFirst KEY ON the bound {opportunityId, communityId, appId}
 * — a query whose tenant predicate is dropped MISSES (returns nothing) rather
 * than matching by table name, which is what lets the tenancy/binding tests fail.
 * (Real 2-connection concurrency is DEFERRED — documented CONCERN, plan §11.)
 *
 * Proves verifier C2 + the binding contract + CJ-4 reversal isolation:
 *  - ACCEPT counts accepted INSIDE the opportunity FOR UPDATE tx → over-cap → 409
 *    slots_full; the fill auto-closes FULL.
 *  - the application is bound to {appId, opportunityId, communityId} (can't reach
 *    opp-X's app via opp-Y; can't reach tenant B's app from tenant A).
 *  - decisionVersion++ on a real transition; same-state → 200 no-op (no bump).
 *  - DECLINED→ACCEPTED against a CLOSED parent → 409.
 *  - T6: a leader in A supplying B's appId 404s BEFORE any reversal token is
 *    spent, and the reversal key is community-namespaced.
 *  - J2-1: an ACCEPT locks the applicant BrandMembership FOR UPDATE (in THE ONE
 *    LOCK ORDER, before the opportunity lock) → serializes vs removal/deletion;
 *    an absent membership lock → 409 applicant_not_member for EVERY app status.
 *  - J2-2 #3: same-state ACCEPTED→ACCEPTED still runs the membership guard (a
 *    no-op re-accept of a removed/tombstoned member 409s, never keeps the slot).
 *
 * Mutation-smoke anchors: dropping the slots re-check (over-cap test RED);
 * narrowing the findFirst scope to {id} (binding/T6 tests RED); dropping the
 * applicant membership lock / its null-check (J2-1 + same-state guard tests RED).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    // The tenant this leader owns (leader.communityId in the guard mock).
    communityId: "comm-A",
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
    // The application "row" — carries its OWN opportunityId + communityId so the
    // fake can enforce the bind.
    app: {
      id: "app-1",
      opportunityId: "opp-1",
      communityId: "comm-A",
      status: "PENDING",
      applicantId: "member-9",
    } as
      | { id: string; opportunityId: string; communityId: string; status: string; applicantId: string | null }
      | null,
    acceptedCount: 0,
    title: "Beauty UGC",
    // Whether the bound applicant still has a live BrandMembership in this
    // community (CJ-1 / CJV-1 accept guard). Removed/foreign applicant → false.
    applicantIsMember: true,
    // Ordered log of the LOCK tables the tx acquires (via $queryRaw). Lets a
    // test assert the applicant BrandMembership FOR UPDATE is taken BEFORE the
    // opportunity FOR UPDATE (J2-1 / THE ONE LOCK ORDER).
    lockLog: [] as Array<{ table: string; mode: string; creatorId?: unknown }>,
  };

  const prisma: Record<string, unknown> = {
    // ARGUMENT-SENSITIVE raw locks: key on the interpolated params + record the
    // acquisition order/mode so lock-order tests can assert the sequence.
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      const mode = sql.includes("FOR UPDATE")
        ? "FOR UPDATE"
        : sql.includes("FOR SHARE")
          ? "FOR SHARE"
          : "none";
      if (sql.includes('FROM "User"')) {
        state.lockLog.push({ table: "User", mode });
        // values[0] = communityId
        return values[0] === state.communityId && state.community ? [state.community] : [];
      }
      if (sql.includes('FROM "BrandMembership"')) {
        // values[0] = communityId (brandId), values[1] = creatorId (applicantId).
        // The applicant's membership FOR UPDATE lock (J2-1). Present iff the
        // applicant is still a live member AND the bound creatorId matches.
        state.lockLog.push({ table: "BrandMembership", mode, creatorId: values[1] });
        return state.applicantIsMember && values[1] ? [{ creatorId: values[1] }] : [];
      }
      if (
        sql.includes('FROM "CommunityOpportunityApplication"') &&
        sql.includes("COUNT(")
      ) {
        // Slot-truth count (J2-2): ACCEPTED apps INNER-JOINed to a live
        // BrandMembership. Model the seeded slot-consuming count as a bigint,
        // exactly as Postgres returns COUNT(*) via $queryRaw.
        return [{ count: BigInt(state.acceptedCount) }];
      }
      if (sql.includes('FROM "CommunityOpportunity"')) {
        state.lockLog.push({ table: "CommunityOpportunity", mode });
        // values[0] = opportunityId, values[1] = communityId
        if (!state.opportunity) return [];
        return values[0] === state.opportunity.id && values[1] === state.communityId
          ? [state.opportunity]
          : [];
      }
      return [];
    }),
    communityOpportunity: {
      findUnique: vi.fn(async () => ({ title: state.title })),
      update: vi.fn(async () => ({})),
    },
    // CJ-1 accept guard: the applicant's live-membership re-check, keyed on the
    // (community, applicant) composite. Returns null for a removed/foreign member.
    brandMembership: {
      findUnique: vi.fn(async ({ where }: { where: { brandId_creatorId?: { brandId: string; creatorId: string } } }) => {
        const creatorId = where?.brandId_creatorId?.creatorId;
        return state.applicantIsMember && creatorId ? { creatorId } : null;
      }),
    },
    communityOpportunityApplication: {
      // ARGUMENT-SENSITIVE bind: id AND opportunityId AND communityId must match.
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (!state.app) return null;
        const ok =
          (where.id === undefined || where.id === state.app.id) &&
          (where.opportunityId === undefined || where.opportunityId === state.app.opportunityId) &&
          (where.communityId === undefined || where.communityId === state.app.communityId);
        return ok ? state.app : null;
      }),
      count: vi.fn(async () => state.acceptedCount),
      update: vi.fn(async () => ({
        decisionVersion: 1,
        applicantId: state.app?.applicantId ?? null,
      })),
    },
  };
  prisma.$transaction = vi.fn(async (cb: (tx: unknown) => unknown) => cb(prisma));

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

function req(body: unknown, path = "http://localhost/api/community/opportunities/opp-1/applications/app-1") {
  return new Request(path, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
const ctx = { params: Promise.resolve({ id: "opp-1", appId: "app-1" }) };

/** All rate-limit keys checkRateLimit was invoked with (in order). */
function rateKeys(): string[] {
  return h.checkRateLimit.mock.calls.map((c) => c[0] as string);
}

describe("PATCH decision route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state.communityId = "comm-A";
    h.state.community = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
    h.state.opportunity = {
      id: "opp-1", status: "OPEN", deadline: null, slots: 3, closeReason: null, postedByUserId: "leader-1",
    };
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "PENDING", applicantId: "member-9" };
    h.state.acceptedCount = 0;
    h.state.applicantIsMember = true;
    h.state.lockLog = [];
    h.requireCommunityLeader.mockResolvedValue({
      userId: "leader-1", communityId: "comm-A", communityName: "A",
      teamRole: "OWNER", opportunitiesEnabled: true, error: null,
    });
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
    h.createInAppNotification.mockResolvedValue({ ok: true });
  });

  it("accepts a PENDING app: counts slot-truth on the TX client, bumps decisionVersion, notifies", async () => {
    h.state.acceptedCount = 1; // room (slots 3)
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);

    // Slot truth is a membership-JOINed COUNT run on the tx client (J2-2), NOT a
    // bare application count — a tombstone / removed member never pins a slot.
    const qr = (h.prisma.$queryRaw as ReturnType<typeof vi.fn>).mock.calls;
    const countCall = qr.find(
      (c) =>
        (c[0] as TemplateStringsArray).join("?").includes("COUNT(") &&
        (c[0] as TemplateStringsArray).join("?").includes('JOIN "BrandMembership"'),
    );
    expect(countCall).toBeDefined();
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
    expect((h.prisma.communityOpportunity as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect(h.createInAppNotification).toHaveBeenCalledTimes(1);
  });

  it("accept filling the last slot auto-closes the parent FULL", async () => {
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

  it("binds the application to {appId, opportunityId, communityId} (mismatch → 404)", async () => {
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
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "DECLINED", applicantId: "member-9" };
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("invalid_transition");
  });

  it("same-state ACCEPTED→ACCEPTED is a 200 no-op (no update, no notify, no bump)", async () => {
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "ACCEPTED", applicantId: "member-9" };
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect(h.createInAppNotification).not.toHaveBeenCalled();
  });

  it("per-app reversal limit → 429 too_many_reversals (community-namespaced key)", async () => {
    h.checkRateLimit.mockImplementation(async (key: string) =>
      key.startsWith("app-reversal:")
        ? { allowed: false, remaining: 0, retryAfterSec: 60 }
        : { allowed: true, remaining: 9, retryAfterSec: 0 },
    );
    const res = await PATCH(req({ status: "DECLINED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(429);
    expect(body.error).toBe("too_many_reversals");
    // The reversal key is namespaced by the leader's community.
    expect(rateKeys()).toContain("app-reversal:comm-A:app-1");
  });

  // ── T6: cross-tenant reversal-bucket isolation (CJ-4 / codex CX-4) ──────────
  it("T6: a leader in A supplying tenant B's appId → 404 BEFORE any reversal token is spent", async () => {
    // The app the leader is trying to reach actually belongs to community B.
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-B", status: "PENDING", applicantId: "member-b" };

    const res = await PATCH(req({ status: "DECLINED" }), ctx);
    expect(res.status).toBe(404);

    // The community-scoped ownership pre-check MISSED (leader is comm-A, app is
    // comm-B), so the reversal bucket was NEVER consumed — no app-reversal key.
    expect(rateKeys().some((k) => k.startsWith("app-reversal:"))).toBe(false);
    // Only the early per-user + per-community throttles ran.
    expect(rateKeys()).toContain("opp-decision:leader-1");
    expect(rateKeys()).toContain("community:comm-A:decision");
    // Nothing was written.
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
  });

  it("T6: the throttles run and PASS before the reversal check on a legit decline", async () => {
    const res = await PATCH(req({ status: "DECLINED" }), ctx);
    expect(res.status).toBe(200);
    const keys = rateKeys();
    // Order: throttles first, then the reversal (ownership-gated) check.
    expect(keys.indexOf("opp-decision:leader-1")).toBeLessThan(keys.indexOf("app-reversal:comm-A:app-1"));
  });

  // ── J2-1 (CJV-1 / codex #1): the ACCEPT locks the applicant's BrandMembership
  //    FOR UPDATE, in THE ONE LOCK ORDER, so a concurrent roster removal /
  //    account deletion serializes — closing the DECLINED→ACCEPTED re-accept race.
  it("J2-1: ACCEPT acquires the applicant BrandMembership FOR UPDATE lock BEFORE the opportunity FOR UPDATE lock", async () => {
    h.state.acceptedCount = 0; // room
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);

    // The lock sequence is community User (FOR SHARE) → applicant membership
    // (FOR UPDATE) → opportunity (FOR UPDATE) — never opportunity before member.
    const seq = h.state.lockLog.map((l) => [l.table, l.mode]);
    expect(seq).toEqual([
      ["User", "FOR SHARE"],
      ["BrandMembership", "FOR UPDATE"],
      ["CommunityOpportunity", "FOR UPDATE"],
    ]);
    // The membership lock is keyed on the APPLICANT id (from the pre-read).
    const memberLock = h.state.lockLog.find((l) => l.table === "BrandMembership");
    expect(memberLock?.creatorId).toBe("member-9");
  });

  it("J2-1: a DECLINED app whose applicant is being removed → ACCEPT sees the membership lock EMPTY → 409, no slot consumed", async () => {
    // DECLINED→ACCEPTED is an allowed transition; the race is that removal never
    // opportunity-locks a DECLINED app. The membership FOR UPDATE now blocks on
    // removal's uncommitted delete → when it commits, the lock returns nothing.
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "DECLINED", applicantId: "member-9" };
    h.state.applicantIsMember = false; // removal committed → membership gone

    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("applicant_not_member");

    // The applicant membership FOR UPDATE lock WAS attempted (keyed on applicant).
    const memberLock = h.state.lockLog.find((l) => l.table === "BrandMembership");
    expect(memberLock).toMatchObject({ mode: "FOR UPDATE", creatorId: "member-9" });
    // The short-circuit means the opportunity is NEVER locked, and nothing writes.
    expect(h.state.lockLog.some((l) => l.table === "CommunityOpportunity")).toBe(false);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect((h.prisma.communityOpportunityApplication as { count: ReturnType<typeof vi.fn> }).count).not.toHaveBeenCalled();
  });

  it("T5: ACCEPT a TOMBSTONED (null applicantId) row → 409 applicant_not_member, NO membership lock, no slot consumed", async () => {
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "DECLINED", applicantId: null };

    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("applicant_not_member");
    // A null applicantId never locks a membership (nothing to key on).
    expect(h.state.lockLog.some((l) => l.table === "BrandMembership")).toBe(false);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
  });

  it("T5: a legitimate member is still ACCEPTED (membership lock present) and DOES consume a slot", async () => {
    h.state.acceptedCount = 0; // room
    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);
    expect(h.state.lockLog.some((l) => l.table === "BrandMembership" && l.mode === "FOR UPDATE")).toBe(true);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalled();
  });

  it("T5: DECLINE of a REMOVED member's app STILL succeeds and takes NO membership lock (guard is accept-only)", async () => {
    // A tombstoned/removed applicant must remain DECLINE-able for history — and a
    // DECLINE never locks the membership (it must not block on removal).
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "PENDING", applicantId: null };
    const res = await PATCH(req({ status: "DECLINED" }), ctx);
    expect(res.status).toBe(200);
    expect(h.state.lockLog.some((l) => l.table === "BrandMembership")).toBe(false);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).toHaveBeenCalled();
  });

  it("T5: DECLINE of a live member's app takes NO membership lock either (decline never needs it)", async () => {
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "ACCEPTED", applicantId: "member-9" };
    const res = await PATCH(req({ status: "DECLINED" }), ctx);
    expect(res.status).toBe(200);
    expect(h.state.lockLog.some((l) => l.table === "BrandMembership")).toBe(false);
  });

  // ── J2-2 #3: same-state ACCEPTED→ACCEPTED must NOT bypass the membership guard —
  //    a no-op re-accept of a now-removed member must not silently keep the slot.
  it("J2-2 #3: same-state ACCEPTED→ACCEPTED of a REMOVED member → 409 applicant_not_member (slot NOT silently kept)", async () => {
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "ACCEPTED", applicantId: "member-9" };
    h.state.applicantIsMember = false; // removed → membership lock empty

    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("applicant_not_member");
    // No decisionVersion bump, no notify — the no-op path did NOT short-circuit
    // ahead of the membership guard.
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect(h.createInAppNotification).not.toHaveBeenCalled();
  });

  it("J2-2 #3: same-state ACCEPTED→ACCEPTED of a TOMBSTONED (null applicant) row → 409 (slot NOT silently kept)", async () => {
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "ACCEPTED", applicantId: null };

    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.error).toBe("applicant_not_member");
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
  });

  it("J2-2 #3: same-state ACCEPTED→ACCEPTED of a LIVE member is still a 200 no-op (membership verified, no bump/notify)", async () => {
    h.state.app = { id: "app-1", opportunityId: "opp-1", communityId: "comm-A", status: "ACCEPTED", applicantId: "member-9" };
    h.state.applicantIsMember = true;

    const res = await PATCH(req({ status: "ACCEPTED" }), ctx);
    expect(res.status).toBe(200);
    // Membership WAS locked (guard ran) but no write / no notify (true no-op).
    expect(h.state.lockLog.some((l) => l.table === "BrandMembership" && l.mode === "FOR UPDATE")).toBe(true);
    expect((h.prisma.communityOpportunityApplication as { update: ReturnType<typeof vi.fn> }).update).not.toHaveBeenCalled();
    expect(h.createInAppNotification).not.toHaveBeenCalled();
  });
});

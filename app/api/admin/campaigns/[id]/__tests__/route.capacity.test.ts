/**
 * app/api/admin/campaigns/[id]/__tests__/route.capacity.test.ts
 *
 * ADVERSARIAL coverage for HOOK 2 of the Inc-5 VA capacity guard: the
 * `PATCH /api/admin/campaigns/[id]` dailyVideos / postIntervalMin edit path.
 *
 * These tests exercise the ROUTE wiring (not the pure guard — that's unit-tested
 * in lib/ultra/__tests__/va-capacity.test.ts). We prove:
 *   - a within-capacity edit COMMITS (campaign.update called with the new value),
 *   - a dailyVideos raise that overflows the VA shift is REJECTED 409 with the
 *     over-time message and NEVER writes,
 *   - a phase-infeasible result is REJECTED 409 with the phase message,
 *   - the shared `capacityGuard` from @/lib/va/schedule is the DECIDER (the route
 *     obeys its return, it is not a local reimplementation),
 *   - the guard uses the NEW (override) dailyVideos, not the stored one,
 *   - a master edit guards EVERY affected VA (master→replica fan-out),
 *   - an edit to a non-VA-managed creator is NOT blocked and never invokes the guard,
 *   - non-admins are rejected before any DB read.
 *
 * The guard is spied via a PARTIAL mock of @/lib/va/schedule so the real math
 * still runs by default (real accept/reject numbers) while we can (a) assert it
 * was called and (b) force its return to prove the route follows the guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

// ── admin auth ───────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// ── prisma (smart, discriminates by where/select shape) ──────────────────────
const p = vi.hoisted(() => ({
  campaignFindUnique: vi.fn(),
  campaignFindMany: vi.fn(),
  campaignFindFirst: vi.fn(),
  campaignUpdate: vi.fn(),
  campaignUpdateMany: vi.fn(),
  nicheFindUnique: vi.fn(),
  vaAssignmentFindMany: vi.fn(),
  vaProfileFindUnique: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findUnique: (...a: unknown[]) => p.campaignFindUnique(...a),
      findMany: (...a: unknown[]) => p.campaignFindMany(...a),
      findFirst: (...a: unknown[]) => p.campaignFindFirst(...a),
      update: (...a: unknown[]) => p.campaignUpdate(...a),
      updateMany: (...a: unknown[]) => p.campaignUpdateMany(...a),
    },
    niche: { findUnique: (...a: unknown[]) => p.nicheFindUnique(...a) },
    vaAssignment: { findMany: (...a: unknown[]) => p.vaAssignmentFindMany(...a) },
    vaProfile: { findUnique: (...a: unknown[]) => p.vaProfileFindUnique(...a) },
  },
}));

// Silence side-effect-only collaborators (they import prisma / email transports).
vi.mock("@/lib/notification-service", () => ({
  notifyCampaignPayUpdated: vi.fn().mockResolvedValue(undefined),
  notifyCampaignRetired: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: vi.fn().mockResolvedValue(undefined),
}));

// PARTIAL mock — keep the REAL scheduler math, wrap capacityGuard in a spy that
// delegates to the real implementation so we can assert it decides.
vi.mock("@/lib/va/schedule", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/va/schedule")>();
  return {
    ...actual,
    capacityGuard: vi.fn(
      (...a: Parameters<typeof actual.capacityGuard>) =>
        actual.capacityGuard(...a),
    ),
  };
});

import { PATCH } from "../route";
import { capacityGuard } from "@/lib/va/schedule";
// The REAL math from the un-mocked source module — used to re-arm the spy's
// delegating implementation each test (so a leaked mockReturnValueOnce can never
// poison a later test).
import { capacityGuard as realCapacityGuard } from "@/lib/va/schedule/capacity";

const guardSpy = capacityGuard as unknown as ReturnType<typeof vi.fn>;

// ── shared fixtures / state ──────────────────────────────────────────────────
// 09:00–11:00 = 120 usable minutes; each warmup costs VA_MIN_GAP (15) min.
const SHORT_SHIFT = {
  timezone: "America/Los_Angeles",
  workingHours: { start: "09:00", end: "11:00" },
};
const LONG_SHIFT = {
  timezone: "America/Los_Angeles",
  workingHours: { start: "06:00", end: "22:00" }, // 960 usable min
};

interface State {
  target: Record<string, unknown> | null;
  // The mock HONESTLY evaluates the route's schedulable predicate against these
  // fields so a reverted predicate is caught (mutation anchor):
  //   NEW: `managed` (is the owner on the VA-managed roster; the route filters
  //        user.managedByVa isNot null). Undefined ⇒ treated as managed.
  //        (Spec Q17: this used to be `plan` == ULTRA. Membership replaced the
  //        plan because the plan is gone; the predicate's ROLE is unchanged.)
  //   OLD: `brandId` + `orgType` (brand-sponsored: brandId set + non-COMMUNITY).
  affected: Array<{
    id: string;
    userId: string;
    dailyVideos: number;
    postIntervalMin: number | null;
    managed?: boolean;
    brandId?: string | null;
    orgType?: string;
  }>;
  vaRows: Array<{ vaUserId: string }>;
  managedByVa: Record<string, Array<{ creatorUserId: string }>>;
  profileByVa: Record<string, unknown>;
  rosterByCreator: Record<string, Array<{ id: string; userId: string; dailyVideos: number; postIntervalMin: number | null }>>;
}
let state: State;

beforeEach(() => {
  vi.clearAllMocks();
  // Re-arm the guard spy to delegate to the real math AND drop any queued
  // mockReturnValueOnce from a prior test (clearAllMocks does not clear the queue).
  guardSpy.mockReset();
  guardSpy.mockImplementation((...a: unknown[]) =>
    (realCapacityGuard as (...x: unknown[]) => unknown)(...a),
  );
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  state = {
    target: null,
    affected: [],
    vaRows: [],
    managedByVa: {},
    profileByVa: {},
    rosterByCreator: {},
  };

  p.campaignFindUnique.mockImplementation(() => Promise.resolve(state.target));
  p.nicheFindUnique.mockResolvedValue({ id: "niche-1" });
  p.campaignUpdate.mockResolvedValue({});
  p.campaignUpdateMany.mockResolvedValue({ count: 0 });

  // campaign.findMany: roster-load vs affected-campaigns query. BOTH now carry a
  // `brand` filter (the affected query gained the schedulable predicate), so we
  // discriminate on `dailyVideos` in the where — only loadVaRosterCampaignSlots
  // filters on `dailyVideos: { gt: 0 }`.
  p.campaignFindMany.mockImplementation((args: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
    const where = args?.where ?? {};
    if ("dailyVideos" in where) {
      // loadVaRosterCampaignSlots — filter the roster by the requested creators.
      const inList = (where.userId as { in?: string[] } | undefined)?.in ?? [];
      const rows = inList.flatMap((cid) => state.rosterByCreator[cid] ?? []);
      return Promise.resolve(rows);
    }
    // Affected-campaigns guard query. HONESTLY evaluate the schedulable predicate
    // the route emits so a reverted predicate is caught (mutation anchor):
    //   NEW: user.managedByVa isNot null
    //   OLD: brandId != null && brand.orgType != COMMUNITY
    const managedReq =
      (where.user as { managedByVa?: { isNot?: null } } | undefined)?.managedByVa;
    // `brandId` is a bare string in the master branch (scope filter, not a
    // predicate); the OLD non-master predicate is `{ not: null }`. Only the latter
    // is a schedulable filter, so evaluate it only when it's that object shape.
    const brandIdCond = where.brandId;
    const brandIdNotNull =
      typeof brandIdCond === "object" &&
      brandIdCond !== null &&
      "not" in brandIdCond &&
      (brandIdCond as { not?: null }).not === null;
    const notOrg = (where.brand as { orgType?: { not?: string } } | undefined)?.orgType?.not;
    const rows = state.affected.filter((r) => {
      // NEW membership predicate — an omitted `managed` means "on the roster".
      if (managedReq !== undefined && (r.managed ?? true) !== true) return false;
      // OLD brand-sponsored predicate (present only if the route predicate reverts).
      if (brandIdNotNull && (r.brandId ?? null) === null) return false;
      if (notOrg !== undefined && (r.orgType ?? null) === notOrg) return false;
      return true;
    });
    return Promise.resolve(rows);
  });

  // vaAssignment.findMany: {vaUserId} (checkVaCapacity roster) vs {creatorUserId:{in}} (route).
  p.vaAssignmentFindMany.mockImplementation((args: { where?: Record<string, unknown> }) => {
    const where = args?.where ?? {};
    if (typeof where.vaUserId === "string") {
      return Promise.resolve(state.managedByVa[where.vaUserId] ?? []);
    }
    return Promise.resolve(state.vaRows);
  });

  p.vaProfileFindUnique.mockImplementation((args: { where: { vaUserId: string } }) =>
    Promise.resolve(state.profileByVa[args.where.vaUserId] ?? null),
  );
});

function patch(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/admin/campaigns/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

// A brand-linked CREATOR replica (userId != brandId, not a master) — the row that
// actually sits in a VA roster.
function creatorReplica(overrides: Record<string, unknown> = {}) {
  return {
    id: "camp_r",
    userId: "creator_r",
    brandId: "brand_X",
    isMaster: false,
    name: "Replica Campaign",
    viewBonuses: null,
    cpmRate: null,
    cpmTiers: null,
    ...overrides,
  };
}

// Wire a single VA (va1) managing creator_r with one roster campaign at 2 videos.
function wireSingleVa(shift: unknown = SHORT_SHIFT, storedDaily = 2) {
  state.target = creatorReplica();
  state.affected = [{ id: "camp_r", userId: "creator_r", dailyVideos: storedDaily, postIntervalMin: 120 }];
  state.vaRows = [{ vaUserId: "va1" }];
  state.managedByVa = { va1: [{ creatorUserId: "creator_r" }] };
  state.profileByVa = { va1: shift };
  state.rosterByCreator = {
    creator_r: [{ id: "camp_r", userId: "creator_r", dailyVideos: storedDaily, postIntervalMin: 120 }],
  };
}

describe("PATCH campaigns capacity guard — accept path", () => {
  it("commits a within-capacity dailyVideos raise (guard ok) and writes the new value", async () => {
    wireSingleVa(SHORT_SHIFT); // 120 usable, roster stored at 2 videos
    // 6 videos × 15 = 90 min ≤ 120 usable → fits.
    const res = await PATCH(patch("camp_r", { dailyVideos: 6 }), params("camp_r"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    // The shared guard decided, and the write carried the edited value.
    expect(guardSpy).toHaveBeenCalledTimes(1);
    expect(p.campaignUpdate).toHaveBeenCalledWith({
      where: { id: "camp_r" },
      data: expect.objectContaining({ dailyVideos: 6 }),
    });
  });
});

describe("PATCH campaigns capacity guard — over-time rejection", () => {
  it("rejects a dailyVideos raise that overflows usable shift minutes (409, no write)", async () => {
    wireSingleVa(SHORT_SHIFT); // 120 usable
    // 10 videos × 15 = 150 min > 120 usable → over capacity.
    const res = await PATCH(patch("camp_r", { dailyVideos: 10 }), params("camp_r"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("over shift capacity");
    // Real math ran and produced the numbers the message quotes.
    expect(body.error).toContain("150");
    expect(body.error).toContain("120");
    expect(guardSpy).toHaveBeenCalledTimes(1);
    // CRITICAL: the edit must NOT be persisted when the guard rejects.
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });

  it("uses the NEW override dailyVideos, not the stored value (stored fits, edit does not)", async () => {
    // Stored 2 videos would pass on its own; only the edited 12 overflows.
    wireSingleVa(SHORT_SHIFT, /* storedDaily */ 2);
    const res = await PATCH(patch("camp_r", { dailyVideos: 12 }), params("camp_r"));
    expect(res.status).toBe(409); // 12×15=180 > 120 → proves override applied
    expect(p.campaignUpdate).not.toHaveBeenCalled();
    // The slot handed to the guard must carry dailyVideos: 12 (the override).
    const slots = guardSpy.mock.calls[0][1] as Array<{ campaignId: string; dailyVideos: number }>;
    const edited = slots.find((s) => s.campaignId === "camp_r");
    expect(edited?.dailyVideos).toBe(12);
  });
});

describe("PATCH campaigns capacity guard — phase rejection", () => {
  it("rejects a phase-infeasible result with the phase message (409, no write)", async () => {
    // Long shift so TIME never binds; force the shared guard to report a
    // phase-infeasible verdict for the interval edit and assert the route
    // surfaces the phase message and does not write.
    wireSingleVa(LONG_SHIFT);
    guardSpy.mockReturnValueOnce({
      ok: false,
      timeFeasible: true,
      phaseFeasible: false,
      usableMinutes: 960,
      requiredMinutes: 30,
    });
    const res = await PATCH(patch("camp_r", { postIntervalMin: 30 }), params("camp_r"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("phase-infeasible");
    expect(body.error).not.toContain("over shift capacity");
    expect(guardSpy).toHaveBeenCalledTimes(1);
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH campaigns capacity guard — capacityGuard is the decider", () => {
  it("commits when the guard says ok even though the real math would reject (roster overflows)", async () => {
    // 50 videos on a 120-min shift → real math rejects (50×15=750 > 120). Force
    // the SHARED guard to return ok:true and assert the route obeys it (proves the
    // route does not run its own capacity computation). 50 is the schema max, so
    // this stays a VALID payload — the guard, not zod, is what would otherwise gate.
    wireSingleVa(SHORT_SHIFT);
    guardSpy.mockReturnValueOnce({
      ok: true,
      timeFeasible: true,
      phaseFeasible: true,
      usableMinutes: 120,
      requiredMinutes: 750,
    });
    const res = await PATCH(patch("camp_r", { dailyVideos: 50 }), params("camp_r"));
    expect(res.status).toBe(200);
    expect(p.campaignUpdate).toHaveBeenCalledWith({
      where: { id: "camp_r" },
      data: expect.objectContaining({ dailyVideos: 50 }),
    });
  });

  it("rejects when the guard says NOT ok even though a local reimpl would accept (tiny roster)", async () => {
    // 1 video on a 120-min shift trivially fits; force the guard to reject and
    // assert the route follows the guard, not its own judgement.
    wireSingleVa(SHORT_SHIFT);
    guardSpy.mockReturnValueOnce({
      ok: false,
      timeFeasible: false,
      phaseFeasible: true,
      usableMinutes: 120,
      requiredMinutes: 999,
    });
    const res = await PATCH(patch("camp_r", { dailyVideos: 1 }), params("camp_r"));
    expect(res.status).toBe(409);
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH campaigns capacity guard — master→replica fan-out", () => {
  it("rejects when ANY affected VA is over capacity (guards every affected VA)", async () => {
    // Brand MASTER (userId == brandId). Editing it propagates dailyVideos to two
    // replicas owned by two creators, each managed by a DIFFERENT VA. va_ok fits,
    // va_bad overflows → the edit must 409 and never write.
    state.target = {
      id: "master_1",
      userId: "brand_X",
      brandId: "brand_X",
      isMaster: true,
      name: "Master",
      viewBonuses: null,
      cpmRate: null,
      cpmTiers: null,
    };
    state.affected = [
      { id: "camp_a", userId: "creator_a", dailyVideos: 2, postIntervalMin: 120 },
      { id: "camp_b", userId: "creator_b", dailyVideos: 2, postIntervalMin: 120 },
    ];
    // Route's creator→VA lookup returns both VAs (order: va_ok then va_bad).
    state.vaRows = [{ vaUserId: "va_ok" }, { vaUserId: "va_bad" }];
    state.managedByVa = {
      va_ok: [{ creatorUserId: "creator_a" }],
      va_bad: [{ creatorUserId: "creator_b" }],
    };
    // va_ok has a roomy shift; va_bad has the tight 120-min shift.
    state.profileByVa = { va_ok: LONG_SHIFT, va_bad: SHORT_SHIFT };
    state.rosterByCreator = {
      creator_a: [{ id: "camp_a", userId: "creator_a", dailyVideos: 2, postIntervalMin: 120 }],
      creator_b: [{ id: "camp_b", userId: "creator_b", dailyVideos: 2, postIntervalMin: 120 }],
    };

    // Raise every replica to 10 videos → 150 min. Fits va_ok (960) but not va_bad (120).
    const res = await PATCH(patch("master_1", { dailyVideos: 10 }), params("master_1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("over shift capacity");
    // va_ok checked (ok) then va_bad checked (fail) → both VAs guarded.
    expect(guardSpy).toHaveBeenCalledTimes(2);
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH campaigns capacity guard — non-managed & authz", () => {
  it("does NOT invoke the guard when the edited creator has no VA (edit commits)", async () => {
    state.target = creatorReplica();
    state.affected = [{ id: "camp_r", userId: "creator_r", dailyVideos: 2, postIntervalMin: 120 }];
    state.vaRows = []; // creator_r is not VA-managed
    const res = await PATCH(patch("camp_r", { dailyVideos: 40 }), params("camp_r"));
    expect(res.status).toBe(200);
    expect(guardSpy).not.toHaveBeenCalled();
    expect(p.campaignUpdate).toHaveBeenCalledWith({
      where: { id: "camp_r" },
      data: expect.objectContaining({ dailyVideos: 40 }),
    });
  });

  it("rejects a non-admin before any DB read or guard call", async () => {
    const { NextResponse } = await import("next/server");
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await PATCH(patch("camp_r", { dailyVideos: 10 }), params("camp_r"));
    expect(res.status).toBe(403);
    expect(p.campaignFindUnique).not.toHaveBeenCalled();
    expect(guardSpy).not.toHaveBeenCalled();
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });
});

describe("PATCH campaigns capacity guard — schedulable predicate (VA roster, brand-free)", () => {
  // The predicate that decides whether a dailyVideos raise consumes VA capacity
  // keys on the creator's ROSTER MEMBERSHIP (a VaAssignment row exists) — the
  // SAME shared predicate loadVaRosterCampaignSlots uses — NOT brand-sponsorship.
  // Managed fulfilment is Ripple's own staffed offer, so a managed creator's own /
  // community / brand campaign ALL occupy the VA grid; an unmanaged creator's
  // campaign never does.
  //
  // ⚠️ SPEC Q17 swapped the term, not the shape: it read `user.plan == ULTRA`
  // before the tier was deleted. Membership is the RIGHT replacement and not
  // merely the available one — a plan-widened predicate would have pulled every
  // PRO/MAX creator's campaign into a VA capacity grid they have no VA on.
  // The RETIRED brand-sponsored filter (brandId set + non-COMMUNITY brand) wrongly
  // SKIPPED an Ultra creator's own / community campaigns — which DO consume VA
  // capacity — so an over-capacity raise on them slipped through: the stuck-state
  // bug this PR fixes. Reverting the route predicate to that filter turns the
  // first two tests RED (their rows are brandId-null / community).

  // Wire va1 (tight 120-min shift) managing creator_r; the affected row's plan /
  // brand fields drive the route's schedulable predicate (honestly evaluated by
  // the campaignFindMany mock above).
  function wireManagedVa(affectedRow: State["affected"][number]) {
    state.target = creatorReplica({ brandId: affectedRow.brandId ?? null });
    state.affected = [affectedRow];
    state.vaRows = [{ vaUserId: "va1" }];
    state.managedByVa = { va1: [{ creatorUserId: "creator_r" }] };
    state.profileByVa = { va1: SHORT_SHIFT }; // 120 usable minutes
    state.rosterByCreator = {
      creator_r: [{ id: "camp_r", userId: "creator_r", dailyVideos: 2, postIntervalMin: 120 }],
    };
  }

  it("GUARDS a MANAGED creator's NON-brand campaign — a full VA 409s the raise (seam proof)", async () => {
    // brandId null + on the roster. The retired brand filter DROPPED this row
    // (brandId null) and skipped the guard, letting a wildly-over-capacity raise
    // commit. The plan predicate now HITS the guard → 409, no write.
    wireManagedVa({
      id: "camp_r",
      userId: "creator_r",
      dailyVideos: 2,
      postIntervalMin: 120,
      managed: true,
      brandId: null,
    });
    const res = await PATCH(patch("camp_r", { dailyVideos: 40 }), params("camp_r"));
    expect(res.status).toBe(409); // 40 × 15 = 600 min > 120 usable
    const body = await res.json();
    expect(body.error).toContain("over shift capacity");
    expect(guardSpy).toHaveBeenCalledTimes(1);
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });

  it("GUARDS a MANAGED creator's COMMUNITY campaign (was skipped under the retired brand filter)", async () => {
    // Community brand + on the roster. The retired filter dropped community rows
    // (orgType == COMMUNITY) and skipped the guard; under the membership predicate
    // the managed creator's community campaign occupies the VA grid → guard runs.
    wireManagedVa({
      id: "camp_r",
      userId: "creator_r",
      dailyVideos: 2,
      postIntervalMin: 120,
      managed: true,
      brandId: "brand_comm",
      orgType: COMMUNITY_ORG_TYPE,
    });
    const res = await PATCH(patch("camp_r", { dailyVideos: 40 }), params("camp_r"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("over shift capacity");
    expect(guardSpy).toHaveBeenCalledTimes(1);
    expect(p.campaignUpdate).not.toHaveBeenCalled();
  });

  it("SKIPS an UNMANAGED creator's campaign (edit commits)", async () => {
    // No VaAssignment row. The creator is NOT on Ripple's VA-managed roster, so
    // editing their campaign can't affect any VA grid — affected is empty, the
    // guard never runs, and an otherwise wildly-over-capacity raise (40 videos)
    // COMMITS. Post-Q17 the creator's PLAN is irrelevant here: a PRO or MAX
    // creator with no VA is skipped exactly like a FREE one.
    wireManagedVa({
      id: "camp_r",
      userId: "creator_r",
      dailyVideos: 2,
      postIntervalMin: 120,
      managed: false,
      brandId: null,
    });
    const res = await PATCH(patch("camp_r", { dailyVideos: 40 }), params("camp_r"));
    expect(res.status).toBe(200);
    expect(guardSpy).not.toHaveBeenCalled();
    expect(p.campaignUpdate).toHaveBeenCalledWith({
      where: { id: "camp_r" },
      data: expect.objectContaining({ dailyVideos: 40 }),
    });
  });
});

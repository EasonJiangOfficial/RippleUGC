/**
 * POST /api/brand/pay-cycles/[id]/snapshot — CAPTURE-ANCHORED payday snapshot.
 *
 * "Count views through the snapshot click": on/after payday, with the client
 * opting in ({ includeThroughCapture: true }), the snapshot counts views through
 * the capture moment and — in ONE atomic transaction — hands the boundary
 * forward (target.periodEnd -> captureTime, same-campaign next.periodStart ->
 * the SAME instant) so a video posted on payday before the brand snapshots is
 * counted, and nothing is double-counted or dropped.
 *
 * These tests run the REAL route over a faithful in-memory store whose
 * `$transaction` SNAPSHOTS + ROLLS BACK on any throw — exactly Prisma's
 * all-or-nothing semantics — so a rolled-back capture is observable. The clock
 * is pinned so captureTime is deterministic.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  cycles: [] as Row[],
  snapshots: [] as Row[],
  payments: [] as Row[],
  // When set to a cycle id, payCycle.update on that id throws (models a failure
  // BETWEEN the boundary writes → the whole capture must roll back).
  failUpdateForId: null as string | null,
  // Records calculatePayCycleEntries(nextId, tx) calls for assertions.
  recomputeCalls: [] as string[],
  // Ordered log of in-tx operations, so we can assert the advisory lock is taken
  // BEFORE any guard read (frontier / settled-count). Pushed by the mock's
  // $executeRaw (lock), payCycle.findFirst (next), payCycle.count (later
  // siblings) and payment.count (settled).
  callOrder: [] as string[],
}));

const mockPrisma = vi.hoisted(() => {
  const cycleById = (id: unknown) => store.cycles.find((c) => c.id === id);
  const mp = {
    payCycle: {
      findUnique: vi.fn(async ({ where }: { where: Row }) => {
        const row = cycleById(where.id);
        return row ? { ...row } : null;
      }),
      findFirst: vi.fn(async ({ where }: { where: Row }) => {
        store.callOrder.push("findFirst-next");
        const ps = where.periodStart as Date;
        const notId = (where.id as Row | undefined)?.not;
        const row = store.cycles.find(
          (c) =>
            c.campaignId === where.campaignId &&
            (c.periodStart as Date).getTime() === ps.getTime() &&
            c.id !== notId,
        );
        return row ? { ...row } : null;
      }),
      // Frontier guard: count same-campaign cycles that start strictly AFTER the
      // target's current end (a non-empty result means the target is stale).
      count: vi.fn(async ({ where }: { where: Row }) => {
        const notId = (where.id as Row | undefined)?.not;
        const psGt = (where.periodStart as Row | undefined)?.gt as
          | Date
          | undefined;
        store.callOrder.push("later-count");
        return store.cycles.filter(
          (c) =>
            c.campaignId === where.campaignId &&
            c.id !== notId &&
            psGt !== undefined &&
            (c.periodStart as Date).getTime() > psGt.getTime(),
        ).length;
      }),
      update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        if (store.failUpdateForId && where.id === store.failUpdateForId) {
          throw new Error("induced boundary-write failure (DB down)");
        }
        const row = cycleById(where.id);
        if (!row) throw new Error("Record to update not found.");
        Object.assign(row, data);
        return { ...row };
      }),
    },
    payCycleViewSnapshot: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        const row: Row = {
          id: `snap-${store.snapshots.length + 1}`,
          capturedAt: new Date("2026-07-10T15:00:00.000Z"),
          totalViews: data.totalViews,
          totalOwed: data.totalOwed,
          entries: data.entries,
          payCycleId: data.payCycleId,
        };
        store.snapshots.push(row);
        return row;
      }),
    },
    payment: {
      count: vi.fn(async ({ where }: { where: Row }) => {
        store.callOrder.push("settled-count");
        // The gate now counts ANY Payment for the next cycle (no status filter).
        // Stay tolerant of a status filter too, so an accidental narrowing in the
        // route would be caught by the PENDING-payment test rather than a mock
        // crash masking it.
        const statusFilter = (where.status as Row | undefined)?.in as
          | string[]
          | undefined;
        return store.payments.filter(
          (p) =>
            p.payCycleId === where.payCycleId &&
            (statusFilter === undefined ||
              statusFilter.includes(p.status as string)),
        ).length;
      }),
    },
    // Advisory boundary lock. The real acquirePayCycleBoundaryLock (NOT mocked)
    // calls tx.$executeRaw; recording it lets us assert the lock is taken FIRST,
    // before any guard read.
    $executeRaw: vi.fn(async () => {
      store.callOrder.push("lock");
      return 0;
    }),
    user: {
      findMany: vi.fn(async ({ where }: { where: Row }) => {
        const ids = (where.id as Row).in as string[];
        return ids.map((id) => ({ id, name: `Name ${id}` }));
      }),
    },
    // Interactive transaction with SNAPSHOT + ROLLBACK on throw. The 2nd param
    // (Prisma tx options: { timeout, maxWait }) is accepted so tests can assert
    // it was passed, though this in-memory tx ignores it.
    $transaction: vi.fn(async (
      fn: (tx: unknown) => Promise<unknown>,
      _opts?: unknown,
    ) => {
      const snapCycles = store.cycles.map((r) => ({ ...r }));
      const snapSnaps = store.snapshots.map((r) => ({ ...r }));
      const snapPays = store.payments.map((r) => ({ ...r }));
      try {
        return await fn(mp);
      } catch (err) {
        store.cycles.length = 0;
        store.cycles.push(...snapCycles);
        store.snapshots.length = 0;
        store.snapshots.push(...snapSnaps);
        store.payments.length = 0;
        store.payments.push(...snapPays);
        throw err;
      }
    }),
  };
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const svc = vi.hoisted(() => ({
  calculateLivePayCycleOwedEntries: vi.fn(),
  calculatePayCycleEntries: vi.fn(async (id: string) => {
    store.recomputeCalls.push(id);
  }),
}));
vi.mock("@/lib/pay-cycle-service", () => ({
  calculateLivePayCycleOwedEntries: svc.calculateLivePayCycleOwedEntries,
  calculatePayCycleEntries: svc.calculatePayCycleEntries,
  payCycleEarningsCampaignSelect: {},
}));

const auth = vi.hoisted(() => ({ requireBrandSession: vi.fn(), blockIfCommunityOrg: vi.fn() }));
vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: auth.requireBrandSession }));
vi.mock("@/lib/community", () => ({ blockIfCommunityOrg: auth.blockIfCommunityOrg }));

import { POST } from "../route";

const BRAND_ID = "brand-1";
const CAMPAIGN_A = "camp-A";
const CAMPAIGN_B = "camp-B";
const TARGET_ID = "cycle-target";
const NEXT_ID = "cycle-next";
// Payday midnight and the capture instant 15h later.
const PAYDAY = new Date("2026-07-10T00:00:00.000Z");
const NEXT_END = new Date("2026-07-20T00:00:00.000Z");
const CAPTURE = new Date("2026-07-10T15:00:00.000Z");

function targetRow(over: Row = {}): Row {
  return {
    id: TARGET_ID,
    brandId: BRAND_ID,
    campaignId: CAMPAIGN_A,
    status: "OPEN",
    periodStart: new Date("2026-06-30T00:00:00.000Z"),
    periodEnd: PAYDAY,
    campaign: { id: CAMPAIGN_A, paymentPerVideo: 25 },
    ...over,
  };
}
function nextRow(over: Row = {}): Row {
  return {
    id: NEXT_ID,
    brandId: BRAND_ID,
    campaignId: CAMPAIGN_A,
    status: "CLOSED",
    periodStart: PAYDAY, // shares the boundary with the target's periodEnd
    periodEnd: NEXT_END,
    campaign: { id: CAMPAIGN_A, paymentPerVideo: 25 },
    ...over,
  };
}

function req(body?: unknown) {
  return new NextRequest(`http://localhost/api/brand/pay-cycles/${TARGET_ID}/snapshot`, {
    method: "POST",
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
}
function params(id = TARGET_ID) {
  return { params: Promise.resolve({ id }) };
}

const target = () => store.cycles.find((c) => c.id === TARGET_ID)!;
const next = () => store.cycles.find((c) => c.id === NEXT_ID)!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(CAPTURE);
  store.cycles.length = 0;
  store.snapshots.length = 0;
  store.payments.length = 0;
  store.failUpdateForId = null;
  store.recomputeCalls.length = 0;
  store.callOrder.length = 0;
  // Default caller is the brand OWNER (userId === brandId) — the capture path is
  // owner-gated; a manager (userId !== brandId) is exercised separately.
  auth.requireBrandSession.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    error: null,
  });
  auth.blockIfCommunityOrg.mockResolvedValue(null);
  // Two creators: 150k views/$50 and 80k/$25 → totals 230k / $75.
  svc.calculateLivePayCycleOwedEntries.mockResolvedValue(
    new Map([
      ["creator-a", { creatorId: "creator-a", videoCount: 2, totalViews: 150_000, basePay: 50, bonusPay: 0, cpmPay: 0, totalPay: 50 }],
      ["creator-b", { creatorId: "creator-b", videoCount: 1, totalViews: 80_000, basePay: 25, bonusPay: 0, cpmPay: 0, totalPay: 25 }],
    ]),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("capture-anchored payday snapshot — happy path (test 1)", () => {
  it("moves target.periodEnd AND next.periodStart to the SAME captureTime and freezes hand-computed totals", async () => {
    store.cycles.push(targetRow(), nextRow());

    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);

    // Upper bound of the live count is the capture instant (counts today's posts).
    expect(svc.calculateLivePayCycleOwedEntries).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: BRAND_ID, periodEnd: CAPTURE }),
    );

    // Both boundaries meet at exactly captureTime — the atomic hand-off.
    expect((target().periodEnd as Date).getTime()).toBe(CAPTURE.getTime());
    expect((next().periodStart as Date).getTime()).toBe(CAPTURE.getTime());
    expect((target().periodEnd as Date).getTime()).toBe(
      (next().periodStart as Date).getTime(),
    );

    // Snapshot totals = hand-computed sum (230k views / $75 owed).
    expect(store.snapshots).toHaveLength(1);
    expect(store.snapshots[0].totalViews).toBe(230_000);
    expect(store.snapshots[0].totalOwed).toBe(75);

    const body = await res.json();
    expect(body.totalViews).toBe(230_000);
    expect(body.totalOwed).toBe(75);
    expect(body.capturedThrough).toBe(CAPTURE.toISOString());
  });
});

describe("capture-anchored atomicity (test 2)", () => {
  it("a failure BETWEEN boundary writes rolls the WHOLE capture back: no snapshot, no boundary change", async () => {
    store.cycles.push(targetRow(), nextRow());
    // Fail the target periodEnd write, which happens AFTER next.periodStart moved.
    store.failUpdateForId = TARGET_ID;

    await expect(POST(req({ includeThroughCapture: true }), params())).rejects.toThrow();

    // FULL rollback: next.periodStart reverted to the original shared boundary…
    expect((next().periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    // …target.periodEnd unchanged…
    expect((target().periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    // …and NO snapshot row survives.
    expect(store.snapshots).toHaveLength(0);
  });
});

describe("mid-cycle + legacy API compat (tests 4, 5)", () => {
  it("mid-cycle (now < periodEnd): legacy — NO boundary writes, no transaction", async () => {
    // periodEnd in the future → not payday.
    store.cycles.push(targetRow({ periodEnd: new Date("2026-07-31T00:00:00.000Z") }));
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.payCycle.update).not.toHaveBeenCalled();
    expect(store.snapshots).toHaveLength(1);
    // Legacy window: counted through the fixed periodEnd, not captureTime.
    expect(svc.calculateLivePayCycleOwedEntries).toHaveBeenCalledWith(
      expect.objectContaining({ periodEnd: new Date("2026-07-31T00:00:00.000Z") }),
    );
  });

  it("payday WITHOUT includeThroughCapture (legacy body-less call): NO boundary writes", async () => {
    store.cycles.push(targetRow(), nextRow());
    const res = await POST(req(), params()); // no body → legacy
    expect(res.status).toBe(200);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect((target().periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    expect((next().periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    expect(svc.calculateLivePayCycleOwedEntries).toHaveBeenCalledWith(
      expect.objectContaining({ periodEnd: PAYDAY }),
    );
  });
});

describe("next-cycle rules (tests 6, 7, 8)", () => {
  it("CLOSED next with NO Payment rows (real 're-slice an empty closed cycle' case): allowed, boundaries moved, entries recomputed in-tx", async () => {
    store.cycles.push(targetRow(), nextRow({ status: "CLOSED" }));
    // A cycle closed while $0-owed mints NO Payment rows (closePayCycle skips
    // $0 entries) — the ONE case where moving its start is safe. Assert there
    // genuinely are zero payments, then that the boundary still moves.
    expect(store.payments).toHaveLength(0);
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);
    expect((next().periodStart as Date).getTime()).toBe(CAPTURE.getTime());
    // Derived entries recomputed inside the tx to reflect the new window.
    expect(store.recomputeCalls).toEqual([NEXT_ID]);
  });

  it("next has a PENDING (materialized-but-unpaid) payment: 409 and ZERO writes (sequential-overpay guard)", async () => {
    // The path the OLD SENT/CONFIRMED-only gate MISSED: closePayCycle MATERIALIZES
    // a PENDING Payment from the next cycle's current window. Moving its start now
    // would leave that PENDING amount computed from the wider pre-move window — a
    // sequential overpay (close(next) -> capture(current) -> pay(next)). Any
    // Payment row, including a PENDING one, must refuse the move.
    store.cycles.push(targetRow(), nextRow({ status: "CLOSED" }));
    store.payments.push({ payCycleId: NEXT_ID, status: "PENDING" });

    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/payments prepared/i);
    // Nothing moved, nothing recomputed, no snapshot.
    expect((target().periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    expect((next().periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    expect(store.snapshots).toHaveLength(0);
    expect(store.recomputeCalls).toEqual([]);
  });

  it("next has a SENT payment: 409 and ZERO writes (no snapshot, no boundary change, no recompute)", async () => {
    store.cycles.push(targetRow(), nextRow({ status: "CLOSED" }));
    store.payments.push({ payCycleId: NEXT_ID, status: "SENT" });

    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(409);
    expect((target().periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    expect((next().periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    expect(store.snapshots).toHaveLength(0);
    expect(store.recomputeCalls).toEqual([]);
  });

  it("next has a CONFIRMED payment: also 409, zero writes", async () => {
    store.cycles.push(targetRow(), nextRow({ status: "PAID" }));
    store.payments.push({ payCycleId: NEXT_ID, status: "CONFIRMED" });
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(409);
    expect(store.snapshots).toHaveLength(0);
  });

  it("next ABSENT: target extended only, no recompute", async () => {
    store.cycles.push(targetRow()); // no next cycle at all
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);
    expect((target().periodEnd as Date).getTime()).toBe(CAPTURE.getTime());
    expect(store.recomputeCalls).toEqual([]);
    expect(store.snapshots).toHaveLength(1);
  });

  it("next is OPEN (no materialized entries): boundary moved, NO recompute", async () => {
    store.cycles.push(targetRow(), nextRow({ status: "OPEN" }));
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);
    expect((next().periodStart as Date).getTime()).toBe(CAPTURE.getTime());
    expect(store.recomputeCalls).toEqual([]);
  });
});

describe("double-capture race (test 9)", () => {
  it("two sequential captures: boundaries strictly monotonic, next tracks, one snapshot each", async () => {
    store.cycles.push(targetRow(), nextRow());

    // First capture at 15:00.
    await POST(req({ includeThroughCapture: true }), params());
    const firstEnd = (target().periodEnd as Date).getTime();
    expect(firstEnd).toBe(CAPTURE.getTime());
    expect((next().periodStart as Date).getTime()).toBe(firstEnd);

    // Second capture 5 minutes later — recomputes off the CURRENT row.
    const CAPTURE2 = new Date("2026-07-10T15:05:00.000Z");
    vi.setSystemTime(CAPTURE2);
    await POST(req({ includeThroughCapture: true }), params());
    const secondEnd = (target().periodEnd as Date).getTime();
    expect(secondEnd).toBe(CAPTURE2.getTime());
    expect(secondEnd).toBeGreaterThan(firstEnd); // strictly monotonic
    expect((next().periodStart as Date).getTime()).toBe(secondEnd); // still meets
    expect(store.snapshots).toHaveLength(2); // one row per capture
  });

  it("a stale second capture whose captureTime is BEFORE the current end never moves a boundary backward", async () => {
    store.cycles.push(targetRow(), nextRow());
    await POST(req({ includeThroughCapture: true }), params()); // end -> 15:00
    // Pretend a slower request whose clock reads 14:30 arrives after.
    vi.setSystemTime(new Date("2026-07-10T14:30:00.000Z"));
    await POST(req({ includeThroughCapture: true }), params());
    // Boundary stayed at 15:00 — never rewound.
    expect((target().periodEnd as Date).getTime()).toBe(CAPTURE.getTime());
    expect((next().periodStart as Date).getTime()).toBe(CAPTURE.getTime());
    expect(store.snapshots).toHaveLength(2); // both captures still recorded
  });
});

describe("cross-campaign isolation (test 10)", () => {
  it("a campaign-B cycle sharing the same periodStart instant is NEVER touched by campaign A's capture", async () => {
    // Campaign B cycle whose periodStart == the target's periodEnd instant, but
    // a DIFFERENT campaign — the next-cycle lookup keys on campaignId so it must
    // not match.
    const bCycle: Row = {
      id: "cycle-B",
      brandId: BRAND_ID,
      campaignId: CAMPAIGN_B,
      status: "CLOSED",
      periodStart: PAYDAY,
      periodEnd: NEXT_END,
    };
    store.cycles.push(targetRow(), bCycle); // note: NO campaign-A next cycle
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);
    // Campaign B untouched.
    expect((bCycle.periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    // Target extended (treated as next-absent for campaign A).
    expect((target().periodEnd as Date).getTime()).toBe(CAPTURE.getTime());
    expect(store.recomputeCalls).toEqual([]);
  });
});

describe("brand-generic: a SECOND, differently-shaped brand with MULTIPLE campaigns (coordinator directive)", () => {
  // A second brand with NOTHING in common with the default fixture: a different
  // brand id, a WEEKLY window in a different month, TWO campaigns. The exact same
  // shared machinery must capture-anchor it — proving the behavior is not tuned to
  // any one brand's shape (no per-brand conditionals/ids/copy in the code path).
  const BRAND_2 = "brand-2";
  const B2_CAMP_X = "b2-camp-X";
  const B2_CAMP_Y = "b2-camp-Y";
  // Weekly cadence, February; capture 8h30 after the Feb 10 payday midnight.
  const B2_WEEK_START = new Date("2026-02-03T00:00:00.000Z");
  const B2_PAYDAY = new Date("2026-02-10T00:00:00.000Z");
  const B2_NEXT_END = new Date("2026-02-17T00:00:00.000Z");
  const B2_CAPTURE = new Date("2026-02-10T08:30:00.000Z");

  function b2Cycles() {
    return [
      // Campaign X: the target (OPEN, weekly) + its same-campaign next (CLOSED).
      {
        id: "b2-x-target",
        brandId: BRAND_2,
        campaignId: B2_CAMP_X,
        status: "OPEN",
        periodStart: B2_WEEK_START,
        periodEnd: B2_PAYDAY,
        campaign: { id: B2_CAMP_X, paymentPerVideo: 40 },
      } as Row,
      {
        id: "b2-x-next",
        brandId: BRAND_2,
        campaignId: B2_CAMP_X,
        status: "CLOSED",
        periodStart: B2_PAYDAY, // shares the target's boundary instant
        periodEnd: B2_NEXT_END,
        campaign: { id: B2_CAMP_X, paymentPerVideo: 40 },
      } as Row,
      // Campaign Y: a DIFFERENT campaign of the SAME brand whose cycle shares the
      // exact same boundary instant — must never be touched by campaign X's close.
      {
        id: "b2-y",
        brandId: BRAND_2,
        campaignId: B2_CAMP_Y,
        status: "CLOSED",
        periodStart: B2_PAYDAY,
        periodEnd: B2_NEXT_END,
        campaign: { id: B2_CAMP_Y, paymentPerVideo: 10 },
      } as Row,
    ];
  }

  const b2 = (id: string) => store.cycles.find((c) => c.id === id)!;

  beforeEach(() => {
    vi.setSystemTime(B2_CAPTURE);
    auth.requireBrandSession.mockResolvedValue({
      userId: BRAND_2,
      brandId: BRAND_2,
      error: null,
    });
  });

  it("capture-anchors the second brand's weekly cycle; its OTHER campaign is untouched", async () => {
    store.cycles.push(...b2Cycles());

    const res = await POST(req({ includeThroughCapture: true }), params("b2-x-target"));
    expect(res.status).toBe(200);

    // The live window is this brand's own start through the capture instant —
    // scoped to brand-2 and its campaign X, not the default fixture's brand.
    expect(svc.calculateLivePayCycleOwedEntries).toHaveBeenCalledWith(
      expect.objectContaining({
        brandId: BRAND_2,
        periodStart: B2_WEEK_START,
        periodEnd: B2_CAPTURE,
        campaign: { id: B2_CAMP_X, paymentPerVideo: 40 },
      }),
    );

    // Boundary hand-off: target end AND campaign-X next start meet at the capture.
    expect((b2("b2-x-target").periodEnd as Date).getTime()).toBe(B2_CAPTURE.getTime());
    expect((b2("b2-x-next").periodStart as Date).getTime()).toBe(B2_CAPTURE.getTime());
    // CLOSED next → its materialized entries recomputed in-tx for the new window.
    expect(store.recomputeCalls).toEqual(["b2-x-next"]);

    // Campaign Y (same brand, same boundary instant, DIFFERENT campaign) untouched.
    expect((b2("b2-y").periodStart as Date).getTime()).toBe(B2_PAYDAY.getTime());

    const body = await res.json();
    expect(body.capturedThrough).toBe(B2_CAPTURE.toISOString());
    expect(store.snapshots).toHaveLength(1);
  });

  it("second brand, next cycle already settled (CONFIRMED): 409 and ZERO writes", async () => {
    store.cycles.push(...b2Cycles());
    store.payments.push({ payCycleId: "b2-x-next", status: "CONFIRMED" });

    const res = await POST(req({ includeThroughCapture: true }), params("b2-x-target"));
    expect(res.status).toBe(409);
    // Nothing moved, nothing recomputed, no snapshot — identical guard to brand 1.
    expect((b2("b2-x-target").periodEnd as Date).getTime()).toBe(B2_PAYDAY.getTime());
    expect((b2("b2-x-next").periodStart as Date).getTime()).toBe(B2_PAYDAY.getTime());
    expect(store.recomputeCalls).toEqual([]);
    expect(store.snapshots).toHaveLength(0);
  });
});

describe("frontier guard — stale-cycle capture is refused (Finding 1, double-pay)", () => {
  const MAY1 = new Date("2026-05-01T00:00:00.000Z");
  const JUN1 = new Date("2026-06-01T00:00:00.000Z");
  const JUL1 = new Date("2026-07-01T00:00:00.000Z");
  const AUG1 = new Date("2026-08-01T00:00:00.000Z");
  const campA = { id: CAMPAIGN_A, paymentPerVideo: 25 };

  it("3 coexisting OPEN cycles, capture the OLDEST: 409, NO boundary move, NO inverted window", async () => {
    // A brand that never closed: May, June, July cycles all OPEN; now = Jul 10.
    const may: Row = { id: TARGET_ID, brandId: BRAND_ID, campaignId: CAMPAIGN_A, status: "OPEN", periodStart: MAY1, periodEnd: JUN1, campaign: campA };
    const jun: Row = { id: "cycle-jun", brandId: BRAND_ID, campaignId: CAMPAIGN_A, status: "OPEN", periodStart: JUN1, periodEnd: JUL1, campaign: campA };
    const jul: Row = { id: "cycle-jul", brandId: BRAND_ID, campaignId: CAMPAIGN_A, status: "OPEN", periodStart: JUL1, periodEnd: AUG1, campaign: campA };
    store.cycles.push(may, jun, jul);

    const res = await POST(req({ includeThroughCapture: true }), params(TARGET_ID));
    expect(res.status).toBe(409);

    // NOTHING moved: the May cycle is NOT extended to Jul 10 (which would invert
    // June's window [Jul10, Jul1) and overlap July → double-pay). All three rows
    // are byte-for-byte unchanged, and no snapshot/recompute happened.
    expect((store.cycles.find((c) => c.id === TARGET_ID)!.periodEnd as Date).getTime()).toBe(JUN1.getTime());
    expect((store.cycles.find((c) => c.id === "cycle-jun")!.periodStart as Date).getTime()).toBe(JUN1.getTime());
    expect((store.cycles.find((c) => c.id === "cycle-jul")!.periodStart as Date).getTime()).toBe(JUL1.getTime());
    expect(store.snapshots).toHaveLength(0);
    expect(store.recomputeCalls).toEqual([]);
  });

  it("captureTime >= the adjacent next cycle's periodEnd: 409, zero writes", async () => {
    // Target ends at payday midnight; the next cycle is a SHORT window ending at
    // Jul 10 12:00 — before the Jul 10 15:00 capture. Extending would swallow the
    // whole next cycle. No later sibling exists, so ONLY the captureTime>=next.end
    // condition fires.
    const shortNextEnd = new Date("2026-07-10T12:00:00.000Z");
    const tgt: Row = { id: TARGET_ID, brandId: BRAND_ID, campaignId: CAMPAIGN_A, status: "OPEN", periodStart: new Date("2026-06-30T00:00:00.000Z"), periodEnd: PAYDAY, campaign: campA };
    const nxt: Row = { id: NEXT_ID, brandId: BRAND_ID, campaignId: CAMPAIGN_A, status: "CLOSED", periodStart: PAYDAY, periodEnd: shortNextEnd, campaign: campA };
    store.cycles.push(tgt, nxt);

    const res = await POST(req({ includeThroughCapture: true }), params(TARGET_ID));
    expect(res.status).toBe(409);
    expect((store.cycles.find((c) => c.id === TARGET_ID)!.periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    expect((store.cycles.find((c) => c.id === NEXT_ID)!.periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    expect(store.snapshots).toHaveLength(0);
  });
});

describe("advisory lock ordering (concurrency C1/C2/C3)", () => {
  it("the boundary lock is taken FIRST — before the frontier/next reads and the settled-count", async () => {
    store.cycles.push(targetRow(), nextRow()); // CLOSED next, no settled payment
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);

    // The lock is the very first in-tx operation, and precedes every guard read.
    expect(store.callOrder[0]).toBe("lock");
    const lockAt = store.callOrder.indexOf("lock");
    expect(lockAt).toBeLessThan(store.callOrder.indexOf("findFirst-next"));
    expect(lockAt).toBeLessThan(store.callOrder.indexOf("later-count"));
    expect(lockAt).toBeLessThan(store.callOrder.indexOf("settled-count"));
  });
});

describe("capture transaction options (HARDENING 4 — big-roster timeout)", () => {
  it("runs the capture $transaction with explicit timeout/maxWait so a large roster can't abort on the 5s interactive-tx default", async () => {
    store.cycles.push(targetRow(), nextRow());
    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(200);

    // The tx holds the boundary lock across calculatePayCycleEntries (reads every
    // post + upserts a row per creator); the default 5s ceiling would abort a big
    // roster mid-capture. Assert the explicit options are passed as the 2nd arg.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction.mock.calls[0][1]).toEqual({
      timeout: 30_000,
      maxWait: 5_000,
    });
  });
});

describe("owner-only capture gate (Security Q4)", () => {
  it("a MANAGER (userId !== brandId) is DENIED the capture branch (403), nothing mutated", async () => {
    auth.requireBrandSession.mockResolvedValue({
      userId: "manager-1",
      brandId: BRAND_ID,
      error: null,
    });
    store.cycles.push(targetRow(), nextRow());

    const res = await POST(req({ includeThroughCapture: true }), params());
    expect(res.status).toBe(403);
    // No boundary move, no snapshot — the gate short-circuits before the tx.
    expect((target().periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    expect((next().periodStart as Date).getTime()).toBe(PAYDAY.getTime());
    expect(store.snapshots).toHaveLength(0);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("the SAME manager may still take a plain LEGACY snapshot (no extension): 200", async () => {
    auth.requireBrandSession.mockResolvedValue({
      userId: "manager-1",
      brandId: BRAND_ID,
      error: null,
    });
    store.cycles.push(targetRow(), nextRow());

    // No includeThroughCapture → legacy path, no boundary move, allowed.
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect(store.snapshots).toHaveLength(1);
    expect((target().periodEnd as Date).getTime()).toBe(PAYDAY.getTime());
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("prior snapshot immutability (test 11)", () => {
  it("an earlier snapshot row is unchanged after a later capture moves the boundary", async () => {
    store.cycles.push(targetRow(), nextRow());
    // Seed a prior snapshot row (from an earlier legacy capture).
    const prior: Row = { id: "snap-prior", payCycleId: TARGET_ID, totalViews: 111, totalOwed: 11, capturedAt: new Date("2026-07-10T09:00:00.000Z") };
    store.snapshots.push(prior);

    await POST(req({ includeThroughCapture: true }), params());

    // The prior row is byte-for-byte unchanged; a NEW row was appended.
    const stillThere = store.snapshots.find((s) => s.id === "snap-prior")!;
    expect(stillThere.totalViews).toBe(111);
    expect(stillThere.totalOwed).toBe(11);
    expect(store.snapshots).toHaveLength(2);
  });
});

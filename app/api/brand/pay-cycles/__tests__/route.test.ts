/**
 * Tests for GET /api/brand/pay-cycles.
 *
 * Focus: the per-creator-per-cycle enrichment added for the brand payments
 * view — each entry carries a `payoutStatus` derived from the matching Payment
 * (joined on payCycleId + creatorId), and each cycle carries a `totalOwed`
 * figure that EXCLUDES creators whose payout has already settled (SENT /
 * CONFIRMED).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    payCycle: { findMany: vi.fn() },
    payoutDispatch: { findMany: vi.fn(async () => []) },
    payment: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    // Round 5, FIX 2 — the CUMULATIVE settled figure is derived at read time
    // from the minted top-up rows, so the real service helper queries this.
    payCycleMaturityPayment: { findMany: vi.fn() },
    // Team-member resolution path of requireBrandSession (non-BRAND roles).
    // `findFirst` is the second, INDEPENDENT raw-role read requireBrandManager
    // performs (C1) — the org account short-circuits without it, a team seat
    // does not.
    brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  ensureBrandPayCycles: vi.fn(async () => undefined),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/impersonation", async (original) => ({ ...await original<object>(), guardAdminImpersonation: vi.fn(async () => null) }));
vi.mock("@/lib/community", () => ({
  blockIfCommunityOrg: vi.fn(async () => null),
}));
// Keep the rest of the service real (POST uses createPayCycle); only the
// automatic-by-default ensure is stubbed so GET tests stay hermetic.
vi.mock("@/lib/pay-cycle-service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureBrandPayCycles: mocks.ensureBrandPayCycles,
}));

import { GET } from "@/app/api/brand/pay-cycles/route";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/pay-cycles", {
    method: "GET",
  });
}

function seedBrand(brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
}

/** A non-BRAND-role caller holding a MANAGER seat on the brand's team. */
function seedManager(userId = "coach-1", brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId, role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
  // requireBrandManager re-reads the TRUE role for this (orgId, userId) pair.
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role: "MANAGER" });
}

/**
 * C1 — a staff-ONLY org seat (EDITOR / HEAD_EDITOR / VA). `role` is applied the
 * way the DATABASE applies requireOrgSession's `role: { in: [...] }` predicate,
 * so the seat genuinely resolves zero rows.
 */
function seedStaffSeat(role: string, userId = "staff-1", brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockImplementation(
    (args: { where?: { role?: { in?: string[] } } }) => {
      const allowed = args?.where?.role?.in;
      if (allowed && !allowed.includes(role)) return Promise.resolve([]);
      return Promise.resolve([
        { brandId, role, brand: { orgType: "BRAND" } },
      ]);
    },
  );
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role });
}

describe("GET /api/brand/pay-cycles enrichment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    mocks.prisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);
  });

  it("returns 403 for non-brand users (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });
    const res = await GET(req());
    expect(res.status).toBe(403);
    // The automatic-by-default mint never runs for non-brand callers.
    expect(mocks.ensureBrandPayCycles).not.toHaveBeenCalled();
  });

  it("ensures automatic cycles for the brand BEFORE listing (default-on)", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([]);
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(mocks.ensureBrandPayCycles).toHaveBeenCalledTimes(1);
    expect(mocks.ensureBrandPayCycles).toHaveBeenCalledWith("brand-1");
    // The mint happens before the list query so a just-minted cycle is
    // included in this same response.
    expect(
      mocks.ensureBrandPayCycles.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.prisma.payCycle.findMany.mock.invocationCallOrder[0]);
  });

  it("a COMMUNITY org never mints cycles from GET (metrics-only guard)", async () => {
    seedBrand("brand-1");
    const { blockIfCommunityOrg } = await import("@/lib/community");
    vi.mocked(blockIfCommunityOrg).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Community accounts are metrics-only" }), {
        status: 403,
      }) as never,
    );
    mocks.prisma.payCycle.findMany.mockResolvedValue([]);
    const res = await GET(req());
    // The list itself still responds; only the mint is gated.
    expect(res.status).toBe(200);
    expect(mocks.ensureBrandPayCycles).not.toHaveBeenCalled();
  });

  it("a campaignId-filtered GET never mints (the mint targets the program campaign)", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([]);
    const filtered = new NextRequest(
      "http://localhost/api/brand/pay-cycles?campaignId=camp-other",
      { method: "GET" },
    );
    const res = await GET(filtered);
    expect(res.status).toBe(200);
    expect(mocks.ensureBrandPayCycles).not.toHaveBeenCalled();
  });

  it("is fail-soft: a minting error never blanks the payments page", async () => {
    seedBrand("brand-1");
    mocks.ensureBrandPayCycles.mockRejectedValueOnce(new Error("db hiccup"));
    mocks.prisma.payCycle.findMany.mockResolvedValue([]);
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("a team MANAGER can GET, scoped to the BRAND's id (not their own userId)", async () => {
    seedManager("coach-1", "brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);

    const where = mocks.prisma.payCycle.findMany.mock.calls[0][0].where;
    expect(where.brandId).toBe("brand-1");
  });

  // C1 (CRITICAL): the payout roster is money. A staff-only seat used to reach
  // it as a collapsed "MANAGER" whenever it got past the middleware /editor|/va
  // confinement — which a forged admin_impersonation cookie removed.
  it.each(["EDITOR", "HEAD_EDITOR", "VA"])(
    "403s a %s staff seat and reads no pay cycles",
    async (staffRole) => {
      seedStaffSeat(staffRole);
      const res = await GET(req());
      expect(res.status).toBe(403);
      expect(mocks.prisma.payCycle.findMany).not.toHaveBeenCalled();
      expect(mocks.ensureBrandPayCycles).not.toHaveBeenCalled();
    },
  );

  it("attaches payoutStatus per entry and computes totalOwed excluding settled payouts", async () => {
    seedBrand("brand-1");

    // One cycle, three creators: one already PAID (SENT), one PENDING, one with
    // no Payment row yet (UNPAID).
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "CLOSED",
        totalAmount: 300,
        entries: [
          {
            id: "e1",
            creatorId: "creator-paid",
            videoCount: 2,
            totalViews: 1000,
            basePay: 100,
            bonusPay: 0,
            totalPay: 100,
            creator: { name: "Paid Pat", image: null },
          },
          {
            id: "e2",
            creatorId: "creator-pending",
            videoCount: 3,
            totalViews: 2000,
            basePay: 120,
            bonusPay: 0,
            totalPay: 120,
            creator: { name: "Pending Pam", image: null },
          },
          {
            id: "e3",
            creatorId: "creator-unpaid",
            videoCount: 1,
            totalViews: 500,
            basePay: 80,
            bonusPay: 0,
            totalPay: 80,
            creator: { name: "Unpaid Uma", image: null },
          },
        ],
      },
    ]);

    // Payments: PAID creator has a SENT payout; PENDING creator has a PENDING
    // payout; UNPAID creator has none.
    mocks.prisma.payment.findMany.mockResolvedValue([
      { payCycleId: "cycle-1", creatorId: "creator-paid", status: "SENT" },
      { payCycleId: "cycle-1", creatorId: "creator-pending", status: "PENDING" },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    const cycle = body[0];
    const byCreator = Object.fromEntries(
      cycle.entries.map((e: { creatorId: string; payoutStatus: string }) => [
        e.creatorId,
        e.payoutStatus,
      ]),
    );
    expect(byCreator["creator-paid"]).toBe("PAID");
    expect(byCreator["creator-pending"]).toBe("PENDING");
    expect(byCreator["creator-unpaid"]).toBe("UNPAID");

    // totalOwed excludes the settled (PAID) creator: 120 + 80 = 200.
    expect(cycle.totalOwed).toBe(200);
    // Money columns are serialized to plain numbers.
    expect(cycle.totalAmount).toBe(300);
    expect(cycle.entries[0].totalPay).toBe(100);
  });

  it("computes OPEN cycle totalOwed from live accrued posts, not persisted paid totals", async () => {
    seedBrand("brand-1");

    const periodStart = new Date("2026-06-01T00:00:00.000Z");
    const periodEnd = new Date("2026-06-15T00:00:00.000Z");
    const campaign = {
      id: "camp-brand-owned",
      name: "Axle Platform",
      color: "#111111",
      paymentPerVideo: 25,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
    };

    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-open",
        campaignId: "camp-brand-owned",
        brandId: "brand-1",
        frequency: "BIWEEKLY",
        status: "OPEN",
        periodStart,
        periodEnd,
        totalAmount: 0,
        campaign,
        entries: [],
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-1",
        platform: "TIKTOK",
        viewCount: 5000,
        mediaUrl: null,
        postedAt: new Date("2026-06-03T00:00:00.000Z"),
        excludeFromEarnings: false,
        markedIrrelevantAt: null,
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        cpmRateSnapshot: null,
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: null,
        cpmTiersSnapshot: null,
        cpmModeSnapshot: "ADD",
        cpmMinViewsSnapshot: null,
        manualEarningsOverride: null,
        unifiedVideoLink: null,
        connectedAccount: {
          userId: "creator-a",
          campaign: { ...campaign, id: "camp-creator-a" },
        },
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body[0].totalAmount).toBe(25);
    expect(body[0].totalOwed).toBe(25);
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          // NO `disconnectedAt` here (2026-08-20 money fix): a
          // disconnected or superseded-and-retired account's ALREADY
          // PUBLISHED work stays in the earnings basis. See
          // PAY_BASIS_INCLUDES_RETIRED_ACCOUNTS in lib/pay-cycle-service.ts.
          connectedAccount: {
            campaign: { brandId: "brand-1" },
          },
          postedAt: { gte: periodStart, lt: periodEnd },
        },
      }),
    );
  });

  it("a SETTLED maturity settlement reports CUMULATIVE cents paid, not the 0 last-wave delta (round 5, FIX 2)", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-settled",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "CLOSED",
        totalAmount: 300,
        entries: [],
        maturitySettlement: {
          id: "settle-1",
          status: "SETTLED",
          // The LAST wave owed nothing new — this is the number the SETTLED
          // summary used to render, and why it said "$0.00" after paying $80.
          totalDeltaCents: 0,
          windowEndsAt: new Date("2026-06-30T00:00:00.000Z"),
        },
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    // Wave 1 minted $50 that nobody has dispatched yet (PENDING — the state every
    // maturity payment is born in), wave 2's $30 was actually SENT, and a $20 row
    // FAILED and was reversed. Round 6: all three are returned, split by where the
    // money actually is, because one "not FAILED" total let the UI print "$80.00
    // settled" over $50 that had not moved and $20 that was still owed.
    mocks.prisma.payCycleMaturityPayment.findMany.mockResolvedValue([
      { settlementId: "settle-1", amount: 50, status: "PENDING" },
      { settlementId: "settle-1", amount: 30, status: "SENT" },
      { settlementId: "settle-1", amount: 20, status: "FAILED" },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body[0].maturitySettlement.paidOutCents).toBe(3_000); // SENT only
    expect(body[0].maturitySettlement.awaitingPayoutCents).toBe(5_000); // minted, undispatched
    expect(body[0].maturitySettlement.failedCents).toBe(2_000); // reversed, still owed
    // The per-wave delta is still carried through untouched — READY/HELD
    // prompts ("confirm this much") depend on it.
    expect(body[0].maturitySettlement.totalDeltaCents).toBe(0);
    // Batched: ONE lookup for every settlement on the page. No status filter —
    // FAILED rows are now reported rather than dropped.
    expect(mocks.prisma.payCycleMaturityPayment.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.payCycleMaturityPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { settlementId: { in: ["settle-1"] } },
      }),
    );
  });

  it("skips the cumulative lookup entirely when no cycle carries a settlement", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "OPEN",
        totalAmount: 0,
        entries: [],
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(mocks.prisma.payCycleMaturityPayment.findMany).not.toHaveBeenCalled();
  });

  it("scopes the Payment lookup to the brand and the returned cycle ids", async () => {
    seedBrand("brand-1");
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "OPEN",
        totalAmount: 0,
        entries: [],
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    await GET(req());

    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          brandId: "brand-1",
          payCycleId: { in: ["cycle-1"] },
        }),
      }),
    );
  });
});

/**
 * Unfunded Wise transfers must never read as PAID.
 *
 * Two Wise paths deliberately leave a Payment row SENT with NO money moved (the
 * emergency stop flipping OFF between transfer-create and fund; an AMBIGUOUS fund
 * outcome), because a transfer exists at Wise and guessing FAILED could double-send.
 * Reading only Payment.status showed the brand a green "Paid" badge AND silently
 * removed the amount from what they are owed, for money that provably never moved.
 */
describe("GET /api/brand/pay-cycles — unfunded Wise transfers are not PAID", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    mocks.prisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);
  });

  /** One CLOSED cycle, one $100 entry for `creator-1`. */
  function seedSingleEntryCycle() {
    mocks.prisma.payCycle.findMany.mockResolvedValue([
      {
        id: "cycle-1",
        campaignId: "camp-1",
        brandId: "brand-1",
        frequency: "MONTHLY",
        status: "CLOSED",
        totalAmount: 100,
        entries: [
          {
            id: "e1",
            creatorId: "creator-1",
            videoCount: 1,
            totalViews: 1000,
            basePay: 100,
            bonusPay: 0,
            totalPay: 100,
            creator: { name: "Cara", image: null },
          },
        ],
      },
    ]);
  }

  /** GET the single cycle and return its entry payoutStatus + totalOwed. */
  async function readSingleCycle() {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    return {
      payoutStatus: body[0].entries[0].payoutStatus as string,
      totalOwed: body[0].totalOwed as number,
    };
  }

  it("haltedBeforeFund (SENT + HALTED_BEFORE_FUND) is PROCESSING and STILL owed", async () => {
    seedBrand("brand-1");
    seedSingleEntryCycle();
    // The emergency stop flipped OFF between transfer-create and fund: the transfer
    // exists at Wise UNFUNDED and the row was left SENT for reconciliation.
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        payCycleId: "cycle-1",
        creatorId: "creator-1",
        status: "SENT",
        transaction: { providerStatus: "HALTED_BEFORE_FUND" },
      },
    ]);

    const { payoutStatus, totalOwed } = await readSingleCycle();
    expect(payoutStatus).toBe("PROCESSING");
    expect(payoutStatus).not.toBe("PAID");
    // The money never moved — the brand still owes it.
    expect(totalOwed).toBe(100);
  });

  it("AMBIGUOUS funding (SENT + FUNDING_INDETERMINATE) is PROCESSING and STILL owed", async () => {
    seedBrand("brand-1");
    seedSingleEntryCycle();
    // A network error/timeout after transfer-create: we cannot confirm Wise moved
    // the money, so the row was left SENT rather than guessed FAILED.
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        payCycleId: "cycle-1",
        creatorId: "creator-1",
        status: "SENT",
        transaction: { providerStatus: "FUNDING_INDETERMINATE" },
      },
    ]);

    const { payoutStatus, totalOwed } = await readSingleCycle();
    expect(payoutStatus).toBe("PROCESSING");
    expect(payoutStatus).not.toBe("PAID");
    expect(totalOwed).toBe(100);
  });

  it("REGRESSION: a normal successful send (SENT + SENT) is still PAID and NOT owed", async () => {
    seedBrand("brand-1");
    seedSingleEntryCycle();
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        payCycleId: "cycle-1",
        creatorId: "creator-1",
        status: "SENT",
        transaction: { providerStatus: "SENT" },
      },
    ]);

    const { payoutStatus, totalOwed } = await readSingleCycle();
    expect(payoutStatus).toBe("PAID");
    expect(totalOwed).toBe(0);
  });

  it("REGRESSION: a settled row with NO provider transaction is still PAID (legacy rows)", async () => {
    seedBrand("brand-1");
    seedSingleEntryCycle();
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        payCycleId: "cycle-1",
        creatorId: "creator-1",
        status: "SENT",
        transaction: null,
      },
    ]);

    const { payoutStatus, totalOwed } = await readSingleCycle();
    expect(payoutStatus).toBe("PAID");
    expect(totalOwed).toBe(0);
  });

  it("REGRESSION: the escrow lane's terminal CREATED marker stays PAID", async () => {
    seedBrand("brand-1");
    seedSingleEntryCycle();
    // lib/escrow/disburse.ts writes providerStatus "CREATED" as its TERMINAL success
    // marker for Connect/Wise/PayPal sends — it must NOT be read as "unfunded".
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        payCycleId: "cycle-1",
        creatorId: "creator-1",
        status: "SENT",
        transaction: { providerStatus: "CREATED" },
      },
    ]);

    const { payoutStatus, totalOwed } = await readSingleCycle();
    expect(payoutStatus).toBe("PAID");
    expect(totalOwed).toBe(0);
  });

  it("selects the provider transaction so the funded/unfunded split is derivable", async () => {
    seedBrand("brand-1");
    seedSingleEntryCycle();
    mocks.prisma.payment.findMany.mockResolvedValue([]);

    await GET(req());

    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          transaction: { select: { providerStatus: true } },
        }),
      }),
    );
  });
});

describe("dispatch and Wise recovery projection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedBrand();
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    mocks.prisma.payCycleMaturityPayment.findMany.mockResolvedValue([]);
    mocks.prisma.payCycle.findMany.mockResolvedValue([{
      id: "cycle-1", status: "CLOSED", payoutRoute: "WISE_BATCH", totalAmount: 10,
      campaign: {}, entries: [], viewSnapshots: [], maturitySettlement: null,
    }]);
    mocks.prisma.payment.findMany.mockResolvedValue([{
      payCycleId: "cycle-1", creatorId: "creator-1", status: "PENDING", wiseEligibleAtClose: true, provider: "WISE",
    }]);
    mocks.prisma.payoutDispatch.findMany.mockResolvedValue([{ payCycleId: "cycle-1", state: "PENDING" }] as never);
  });
  it("projects persisted pending state and owner recovery using only scoped cycle IDs", async () => {
    const [row] = await (await GET(req())).json();
    expect(row).toMatchObject({ dispatchPending: true, canRetryWiseBatch: true });
    expect(mocks.prisma.payoutDispatch.findMany).toHaveBeenCalledWith({ where: { payCycleId: { in: ["cycle-1"] } }, select: { payCycleId: true, state: true } });
    expect(mocks.prisma.payment.findMany.mock.calls[0][0].where.brandId).toBe("brand-1");
  });
  it.each(["PENDING", "CLAIMED", "FAILED", "DONE"])("reads %s as dispatch state, not provider payment confirmation", async (state) => {
    mocks.prisma.payoutDispatch.findMany.mockResolvedValue([{ payCycleId: "cycle-1", state }] as never);
    const [row] = await (await GET(req())).json();
    expect(row.dispatchPending).toBe(state !== "DONE");
    expect(row.canRetryWiseBatch).toBe(true);
  });
  it.each(["MANUAL", "CONNECT", null])("does not retry a %s cycle even when provider rows look like Wise", async (payoutRoute) => {
    mocks.prisma.payCycle.findMany.mockResolvedValue([{ id: "cycle-1", status: "CLOSED", payoutRoute, totalAmount: 10, entries: [] }]);
    expect((await (await GET(req())).json())[0].canRetryWiseBatch).toBe(false);
  });
  it.each([{ status: "SENT", wiseEligibleAtClose: true }, { status: "PENDING", wiseEligibleAtClose: false }, { status: "PENDING", wiseEligibleAtClose: true, provider: "STRIPE" }])("requires unsent immutable Wise eligibility: %j", async (payment) => {
    mocks.prisma.payment.findMany.mockResolvedValue([{ payCycleId: "cycle-1", creatorId: "creator-1", provider: "WISE", ...payment }]);
    expect((await (await GET(req())).json())[0].canRetryWiseBatch).toBe(false);
  });
  it("does not expose an owner-only retry to a manager", async () => {
    seedManager();
    expect((await (await GET(req())).json())[0].canRetryWiseBatch).toBe(false);
  });
  it("does not expose retry while impersonating", async () => {
    const { guardAdminImpersonation } = await import("@/lib/admin/impersonation");
    vi.mocked(guardAdminImpersonation).mockResolvedValueOnce(new Response(null, { status: 403 }) as never);
    expect((await (await GET(req())).json())[0].canRetryWiseBatch).toBe(false);
  });
});

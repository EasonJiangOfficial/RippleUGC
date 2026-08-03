/**
 * Tests for /api/brand/creators/[id]/payment-override (GET / PUT / DELETE).
 *
 * Covers:
 *  - authz: 401 unauthenticated, 403 when the creator is not a member of the
 *    caller's brand (no data leak — no override query runs)
 *  - GET: campaignDefaults vs override vs per-field-resolved effective
 *  - PUT: per-field upsert; explicit null resets a field to inherit (JSON
 *    columns use DbNull, never JsonNull); an all-null result deletes the row;
 *    validation rejects junk
 *  - DELETE: full reset to campaign defaults (idempotent deleteMany)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    // The REAL brand-auth chain runs in this suite (only next-auth + prisma are
    // mocked), so both membership reads it performs must exist here:
    // `findMany` = requireOrgSession's org resolution, `findFirst` =
    // requireBrandManager's independent raw-role assertion (C1).
    brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    creatorPaymentOverride: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { GET, PUT, DELETE } from "@/app/api/brand/creators/[id]/payment-override/route";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const CAMPAIGN_ID = "camp-1";

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function getReq() {
  return new NextRequest("http://localhost/api/brand/creators/x/payment-override");
}
function putReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/creators/x/payment-override", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function authedBrand() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
}

/**
 * A NON-owner org team seat. `role` is applied the way the DATABASE would apply
 * requireOrgSession's `role: { in: [...] }` predicate, so a staff-only seat
 * genuinely returns zero rows rather than being filtered in JS.
 */
function authedTeamSeat(role: string, userId = "staff-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockImplementation(
    (args: { where?: { role?: { in?: string[] } } }) => {
      const allowed = args?.where?.role?.in;
      if (allowed && !allowed.includes(role)) return Promise.resolve([]);
      return Promise.resolve([
        { brandId: BRAND_ID, role, brand: { orgType: "BRAND" } },
      ]);
    },
  );
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role });
}

/** The brand campaign as getOrCreateBrandCampaign returns it (full row). */
function campaign(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: CAMPAIGN_ID,
    userId: BRAND_ID,
    brandId: BRAND_ID,
    paymentPerVideo: new Prisma.Decimal(25),
    basePayMinViews: 1000,
    viewBonuses: [{ views: 100000, bonus: 100 }],
    viewBonusMode: "REPLACE",
    cpmRate: new Prisma.Decimal(2),
    cpmViewUnit: 1000,
    cpmCapViews: 500_000,
    cpmTiers: null,
    ...over,
  };
}

/** A stored override row (all-null by default = inherit everything). */
function overrideRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "ovr-1",
    campaignId: CAMPAIGN_ID,
    creatorId: CREATOR_ID,
    paymentPerVideo: null,
    basePayMinViews: null,
    viewBonuses: null,
    viewBonusMode: null,
    cpmRate: null,
    cpmViewUnit: null,
    cpmCapViews: null,
    cpmTiers: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  authedBrand();
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue(campaign());
  mocks.prisma.creatorPaymentOverride.findUnique.mockResolvedValue(null);
  mocks.prisma.creatorPaymentOverride.deleteMany.mockResolvedValue({ count: 0 });
});

describe("payment-override — authz", () => {
  it.each([
    ["GET", () => GET(getReq(), params())],
    ["PUT", () => PUT(putReq({ paymentPerVideo: 40 }), params())],
    ["DELETE", () => DELETE(getReq(), params())],
  ])("%s returns 401 when not authenticated", async (_name, run) => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await run();
    expect(res.status).toBe(401);
  });

  // ── C1 (CRITICAL) ────────────────────────────────────────────────────────
  // paymentPerVideo and cpmRate are real money. A staff-only org seat used to
  // reach this route as a brand MANAGER (requireOrgSession had no role
  // predicate and collapsed every non-OWNER row to "MANAGER"); the /editor|/va
  // middleware confinement was the only barrier, and a forged
  // admin_impersonation cookie removed it.
  describe.each(["EDITOR", "HEAD_EDITOR", "VA"])(
    "a %s staff seat is REJECTED",
    (staffRole) => {
      it.each([
        ["GET", () => GET(getReq(), params())],
        ["PUT", () => PUT(putReq({ paymentPerVideo: 40 }), params())],
        ["DELETE", () => DELETE(getReq(), params())],
      ])("%s → 403, and no money row is touched", async (_name, run) => {
        authedTeamSeat(staffRole);
        const res = await run();
        expect(res.status).toBe(403);
        expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
        expect(mocks.prisma.creatorPaymentOverride.deleteMany).not.toHaveBeenCalled();
        expect(mocks.getOrCreateBrandCampaign).not.toHaveBeenCalled();
      });
    },
  );

  // The other half of the fix: a real manager must NOT be locked out.
  it.each([
    ["GET", () => GET(getReq(), params())],
    ["PUT", () => PUT(putReq({ paymentPerVideo: 40 }), params())],
    ["DELETE", () => DELETE(getReq(), params())],
  ])("%s still succeeds for a true MANAGER seat", async (_name, run) => {
    authedTeamSeat("MANAGER", "mgr-1");
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ paymentPerVideo: new Prisma.Decimal(40) }),
    );
    const res = await run();
    expect(res.status).toBe(200);
  });

  it.each([
    ["GET", () => GET(getReq(), params())],
    ["PUT", () => PUT(putReq({ paymentPerVideo: 40 }), params())],
    ["DELETE", () => DELETE(getReq(), params())],
  ])("%s still succeeds for a true OWNER seat", async (_name, run) => {
    authedTeamSeat("OWNER", "own-1");
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ paymentPerVideo: new Prisma.Decimal(40) }),
    );
    const res = await run();
    expect(res.status).toBe(200);
  });

  it.each([
    ["GET", () => GET(getReq(), params())],
    ["PUT", () => PUT(putReq({ paymentPerVideo: 40 }), params())],
    ["DELETE", () => DELETE(getReq(), params())],
  ])("%s returns 403 when the creator is not a member of the brand", async (_name, run) => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await run();
    expect(res.status).toBe(403);
    // No override data touched for a foreign creator.
    expect(mocks.prisma.creatorPaymentOverride.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
    expect(mocks.prisma.creatorPaymentOverride.deleteMany).not.toHaveBeenCalled();
  });

  it("membership is checked for the CALLER's brand and the route creator id", async () => {
    await GET(getReq(), params());
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      }),
    );
  });
});

describe("payment-override — GET", () => {
  it("returns campaign defaults with no override (effective === defaults)", async () => {
    const res = await GET(getReq(), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.override).toBeNull();
    expect(body.campaignDefaults.paymentPerVideo).toBe(25);
    expect(body.campaignDefaults.cpmRate).toBe(2);
    expect(body.effective).toEqual(body.campaignDefaults);
  });

  it("resolves effective per-field when an override exists", async () => {
    mocks.prisma.creatorPaymentOverride.findUnique.mockResolvedValue(
      overrideRow({ paymentPerVideo: new Prisma.Decimal(40) }),
    );
    const res = await GET(getReq(), params());
    const body = await res.json();
    // Overridden field:
    expect(body.override.paymentPerVideo).toBe(40);
    expect(body.effective.paymentPerVideo).toBe(40);
    // Inherited fields keep campaign values:
    expect(body.effective.cpmRate).toBe(2);
    expect(body.effective.cpmCapViews).toBe(500_000);
    expect(body.effective.viewBonuses).toEqual([{ views: 100000, bonus: 100 }]);
    // Defaults are reported unchanged for the comparison UI:
    expect(body.campaignDefaults.paymentPerVideo).toBe(25);
  });

  it("override row is looked up by (campaignId, creatorId)", async () => {
    await GET(getReq(), params());
    expect(mocks.prisma.creatorPaymentOverride.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          campaignId_creatorId: { campaignId: CAMPAIGN_ID, creatorId: CREATOR_ID },
        },
      }),
    );
  });
});

describe("payment-override — PUT", () => {
  it("upserts only the provided fields (per-field write)", async () => {
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ paymentPerVideo: new Prisma.Decimal(40) }),
    );
    const res = await PUT(putReq({ paymentPerVideo: 40 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.creatorPaymentOverride.upsert.mock.calls[0][0];
    expect(call.update).toEqual({ paymentPerVideo: 40 });
    expect(call.create).toMatchObject({
      campaignId: CAMPAIGN_ID,
      creatorId: CREATOR_ID,
      paymentPerVideo: 40,
    });
    const body = await res.json();
    expect(body.effective.paymentPerVideo).toBe(40);
    expect(body.effective.cpmRate).toBe(2); // inherited
  });

  it("a CPM override writes the full component and sorts tiers ascending", async () => {
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({
        cpmRate: new Prisma.Decimal(3),
        cpmViewUnit: 100,
        cpmCapViews: 0,
        cpmTiers: [
          { views: 100, ratePerUnit: 2 },
          { views: 200, ratePerUnit: 1 },
        ],
        viewBonuses: [],
      }),
    );
    await PUT(
      putReq({
        cpmRate: 3,
        cpmViewUnit: 100,
        cpmCapViews: 0,
        cpmTiers: [
          { views: 200, ratePerUnit: 1 },
          { views: 100, ratePerUnit: 2 },
        ],
        // This save also explicitly disables the campaign's view bonuses for
        // this creator (lanes are combinable, but this override wants CPM only).
        viewBonuses: [],
      }),
      params(),
    );
    const call = mocks.prisma.creatorPaymentOverride.upsert.mock.calls[0][0];
    expect(call.update.cpmTiers).toEqual([
      { views: 100, ratePerUnit: 2 },
      { views: 200, ratePerUnit: 1 },
    ]);
    expect(call.update.cpmCapViews).toBe(0); // explicit "uncapped"
  });

  it("writes the new cpmMode + cpmMinViews override slots", async () => {
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ cpmMode: "REPLACE", cpmMinViews: 10_000 }),
    );
    const res = await PUT(
      putReq({ cpmMode: "REPLACE", cpmMinViews: 10_000 }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.creatorPaymentOverride.upsert.mock.calls[0][0];
    expect(call.update.cpmMode).toBe("REPLACE");
    expect(call.update.cpmMinViews).toBe(10_000);
    const body = await res.json();
    expect(body.effective.cpmMode).toBe("REPLACE");
    expect(body.effective.cpmMinViews).toBe(10_000);
  });

  it("cpmMinViews = 0 is an explicit 'from the first view', not inherit", async () => {
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ cpmMinViews: 0 }),
    );
    const res = await PUT(putReq({ cpmMinViews: 0 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.creatorPaymentOverride.upsert.mock.calls[0][0];
    expect(call.update.cpmMinViews).toBe(0);
  });

  it("rejects an invalid cpmMode / negative cpmMinViews", async () => {
    for (const bad of [{ cpmMode: "SOMETIMES" }, { cpmMinViews: -1 }]) {
      const res = await PUT(putReq(bad), params());
      expect(res.status).toBe(400);
    }
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("accepts an override that ACTIVATES CPM while the campaign's view bonuses stay effective (both lanes)", async () => {
    // campaign() has viewBonuses — overriding cpmRate on top leaves the
    // effective deal with BOTH lanes active, which is now a valid
    // mix-and-match structure (owner 2026-07-22). MUTATION PIN: re-adding
    // the removed XOR gate turns this 200 back into a 400.
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ cpmRate: new Prisma.Decimal(3) }),
    );
    const res = await PUT(putReq({ cpmRate: 3 }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.upsert).toHaveBeenCalled();
  });

  it("LEGACY both-active campaign: a base-pay-only override still saves (no lane touched)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(
      campaign({ cpmRate: new Prisma.Decimal(2) }),
    );
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ paymentPerVideo: new Prisma.Decimal(40) }),
    );
    const res = await PUT(putReq({ paymentPerVideo: 40 }), params());
    expect(res.status).toBe(200);
  });

  it("explicit null resets a field to inherit; JSON columns use DbNull", async () => {
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({ paymentPerVideo: new Prisma.Decimal(40) }),
    );
    await PUT(putReq({ viewBonuses: null, cpmTiers: null, cpmRate: null }), params());
    const call = mocks.prisma.creatorPaymentOverride.upsert.mock.calls[0][0];
    // Scalar null stays null; JSON null must be the DbNull sentinel (SQL NULL
    // = inherit), NEVER JsonNull (a stored JSON null would stop inheriting).
    expect(call.update.cpmRate).toBeNull();
    expect(call.update.viewBonuses).toBe(Prisma.DbNull);
    expect(call.update.cpmTiers).toBe(Prisma.DbNull);
  });

  it("deletes the row when every field ends up null (clean 'no override' state)", async () => {
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(overrideRow());
    mocks.prisma.creatorPaymentOverride.delete.mockResolvedValue(overrideRow());
    const res = await PUT(putReq({ paymentPerVideo: null }), params());
    const body = await res.json();
    expect(mocks.prisma.creatorPaymentOverride.delete).toHaveBeenCalledWith({
      where: { id: "ovr-1" },
    });
    expect(body.override).toBeNull();
    expect(body.effective).toEqual(body.campaignDefaults);
  });

  it("rejects an empty body (no fields)", async () => {
    const res = await PUT(putReq({}), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects invalid values (negative rate, zero view unit, unknown keys)", async () => {
    for (const bad of [
      { paymentPerVideo: -5 },
      { cpmViewUnit: 0 },
      { cpmTiers: [{ views: 0, ratePerUnit: 1 }] },
      { viewBonusMode: "SOMETIMES" },
      { totallyUnknown: 1 },
    ]) {
      const res = await PUT(putReq(bad), params());
      expect(res.status).toBe(400);
    }
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects DUPLICATE views thresholds in cpmTiers AND viewBonuses (order-dependent pay)", async () => {
    // Finding 4 (adversarial review, PR #280): [{500k,$1.5},{500k,$3}] pays
    // $1,750 on 1M views but $1,375 reversed — duplicates must 400.
    for (const bad of [
      {
        cpmTiers: [
          { views: 500_000, ratePerUnit: 1.5 },
          { views: 500_000, ratePerUnit: 3 },
        ],
      },
      {
        viewBonuses: [
          { views: 100_000, bonus: 100 },
          { views: 100_000, bonus: 250 },
        ],
      },
    ]) {
      const res = await PUT(putReq(bad), params());
      expect(res.status).toBe(400);
    }
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects non-finite and absurd magnitudes before they reach the Decimal write", async () => {
    // Finding 5: JSON.parse("1e999") → Infinity, and 1e300 overflows the
    // Decimal(12,4) column — both used to surface as a 500 at write time.
    // Raw bodies are needed because JSON.stringify can't emit Infinity.
    const rawBodies = [
      '{"paymentPerVideo":1e999}', // Infinity
      '{"cpmRate":1e999}', // Infinity
      '{"paymentPerVideo":1e300}', // finite but over MAX_PAY_RATE
      '{"cpmRate":1e300}',
      '{"cpmTiers":[{"views":100000,"ratePerUnit":1e300}]}',
      '{"viewBonuses":[{"views":100000,"bonus":1e300}]}',
      '{"basePayMinViews":1e15}', // over MAX_PAY_VIEWS
      '{"cpmCapViews":1e15}',
    ];
    for (const raw of rawBodies) {
      const req = new NextRequest(
        "http://localhost/api/brand/creators/x/payment-override",
        { method: "PUT", body: raw, headers: { "Content-Type": "application/json" } },
      );
      const res = await PUT(req, params());
      expect(res.status).toBe(400);
    }
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON", async () => {
    const req = new NextRequest(
      "http://localhost/api/brand/creators/x/payment-override",
      { method: "PUT", body: "{not json", headers: { "Content-Type": "application/json" } },
    );
    const res = await PUT(req, params());
    expect(res.status).toBe(400);
  });
});

describe("payment-override — PUT COMBINED_FLAT monotonic-rate guard (F5)", () => {
  // A campaign with NO view bonuses so the bonus-exclusivity check never fires
  // (it would otherwise 400 first when CPM is activated) — isolates the FLAT
  // guard as the decider.
  function flatCampaign(over: Partial<Record<string, unknown>> = {}) {
    return campaign({ viewBonuses: null, viewBonusMode: "REPLACE", ...over });
  }

  it("rejects a decreasing COMBINED_FLAT override (tier rate BELOW base) with 400 and no write", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(flatCampaign());
    const res = await PUT(
      putReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }], // $1 < $5 base → cliff
      }),
      params(),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/non-decreasing/i);
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects a COMBINED_FLAT override whose tiers step DOWN between each other (400, no write)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(flatCampaign());
    const res = await PUT(
      putReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [
          { views: 500_000, ratePerUnit: 8 },
          { views: 1_000_000, ratePerUnit: 6 }, // 6 < 8 → downward step
        ],
      }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects a BARE mode-switch to COMBINED_FLAT when the INHERITED campaign schedule is a cliff (effective-state check, no write)", async () => {
    // The override touches ONLY the mode; the cliff comes entirely from the
    // campaign's inherited base rate + tiers. The guard must resolve the
    // EFFECTIVE schedule (what the snapshot loader will use), not just the
    // payload — this is the exact bypass the round-2 verifier flagged.
    mocks.getOrCreateBrandCampaign.mockResolvedValue(
      flatCampaign({
        tierEvaluationMode: "PER_VIDEO",
        cpmRate: new Prisma.Decimal(5),
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }], // inherited cliff
      }),
    );
    const res = await PUT(
      putReq({ tierEvaluationMode: "COMBINED_FLAT" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("rejects when the campaign is ALREADY FLAT and the override patches ONLY the tiers to decrease (merge check, no write)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(
      flatCampaign({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: new Prisma.Decimal(5),
        cpmTiers: null,
      }),
    );
    const res = await PUT(
      putReq({ cpmTiers: [{ views: 500_000, ratePerUnit: 1 }] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.creatorPaymentOverride.upsert).not.toHaveBeenCalled();
  });

  it("ACCEPTS a non-decreasing COMBINED_FLAT override (base $5 → tier $8) and writes", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(flatCampaign());
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({
        cpmRate: new Prisma.Decimal(5),
        cpmTiers: [{ views: 500_000, ratePerUnit: 8 }],
        tierEvaluationMode: "COMBINED_FLAT",
      }),
    );
    const res = await PUT(
      putReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 8 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.upsert).toHaveBeenCalled();
    const call = mocks.prisma.creatorPaymentOverride.upsert.mock.calls[0][0];
    expect(call.update.tierEvaluationMode).toBe("COMBINED_FLAT");
  });

  it("does NOT restrict COMBINED_BRACKETED — a decreasing marginal schedule stays 200 and writes", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(flatCampaign());
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({
        cpmRate: new Prisma.Decimal(5),
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
        tierEvaluationMode: "COMBINED_BRACKETED",
      }),
    );
    const res = await PUT(
      putReq({
        tierEvaluationMode: "COMBINED_BRACKETED",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.upsert).toHaveBeenCalled();
  });

  it("does NOT restrict PER_VIDEO with a decreasing schedule (200, writes)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue(flatCampaign());
    mocks.prisma.creatorPaymentOverride.upsert.mockResolvedValue(
      overrideRow({
        cpmRate: new Prisma.Decimal(5),
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
        tierEvaluationMode: "PER_VIDEO",
      }),
    );
    const res = await PUT(
      putReq({
        tierEvaluationMode: "PER_VIDEO",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.upsert).toHaveBeenCalled();
  });
});

describe("payment-override — DELETE (reset to campaign defaults)", () => {
  it("deletes the override and returns the defaults as effective", async () => {
    mocks.prisma.creatorPaymentOverride.deleteMany.mockResolvedValue({ count: 1 });
    const res = await DELETE(getReq(), params());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(mocks.prisma.creatorPaymentOverride.deleteMany).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN_ID, creatorId: CREATOR_ID },
    });
    expect(body.override).toBeNull();
    expect(body.effective).toEqual(body.campaignDefaults);
  });

  it("is idempotent when no override exists", async () => {
    mocks.prisma.creatorPaymentOverride.deleteMany.mockResolvedValue({ count: 0 });
    const res = await DELETE(getReq(), params());
    expect(res.status).toBe(200);
  });
});

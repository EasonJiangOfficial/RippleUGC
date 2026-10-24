/**
 * finishJoinOpenCampaign — the owner cap invariant, against the REAL
 * canCreateCampaign (Resolution B, brief test (f)).
 *
 * This suite deliberately does NOT mock @/lib/plan — it exercises the actual
 * canCreateCampaign through the finish-commit so the "joined replicas NEVER
 * count toward the plan cap" invariant (owner 2026-07-02, lib/plan.ts:212-216)
 * is pinned end-to-end:
 *
 *   - (f1) own active campaigns AT the FREE cap (1) → join REJECTED with PLAN_CAP.
 *   - (f2) own campaigns BELOW cap while holding joined replicas → join SUCCEEDS,
 *          because the cap count filters `masterCampaignId: null` (own only).
 *
 * The count mock is FILTER-AWARE and asserts the query carries
 * `masterCampaignId: null`: if the code ever dropped that filter, (f2) would
 * count the replicas, exceed the FREE cap, and go RED — so this is a real guard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const txUserFindUniqueMock = vi.fn();
// The in-tx findFirst is called up to three times: master re-validation (query
// keyed by a SCALAR `where.id`), the masterCampaignId idempotency lookup, and the
// same-name pre-classification (keyed by `where.name` and — since Codex R2 #2 —
// `where.id: { not: master.id }`). Route by `where.name` FIRST: it is the only
// query carrying a name, so the R2 #2 `id: { not }` never mis-routes to the master
// mock. The pre-classification + idempotency default to "no existing row" so these
// cap tests exercise the create branch, not the link/already-joined branch.
const txCampaignMasterFindFirstMock = vi.fn();
const txCampaignExistingFindFirstMock = vi.fn();
const txCampaignCreateMock = vi.fn();
const txCampaignUpdateMock = vi.fn();
const txCampaignCountMock = vi.fn();
const txBrandMembershipUpsertMock = vi.fn();

const txMock = {
  user: { findUnique: (a: unknown) => txUserFindUniqueMock(a) },
  campaign: {
    findFirst: (a: { where?: { id?: unknown; name?: unknown } }) => {
      if (a?.where?.name !== undefined) return txCampaignExistingFindFirstMock(a);
      if (a?.where?.id !== undefined) return txCampaignMasterFindFirstMock(a);
      return txCampaignExistingFindFirstMock(a);
    },
    create: (a: unknown) => txCampaignCreateMock(a),
    update: (a: unknown) => txCampaignUpdateMock(a),
    count: (a: unknown) => txCampaignCountMock(a),
  },
  brandMembership: { upsert: (a: unknown) => txBrandMembershipUpsertMock(a) },
};

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) => Promise.resolve(fn(txMock)),
    campaign: { findFirst: vi.fn() },
  },
}));
// @/lib/plan is intentionally NOT mocked — the real cap check runs.
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";

const CREATOR = "creator-1";
const MASTER_ID = "master-a";
const BRAND_ID = "brand-7";

function brandMaster() {
  return {
    id: MASTER_ID,
    userId: "admin-9",
    brandId: BRAND_ID,
    isMaster: true,
    masterCampaignId: null,
    archivedAt: null,
    isJoinable: true,
    name: "Acme Open",
    description: "desc",
    color: "#111111",
    logo: null,
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    defaultHashtags: "#brand #fixed",
    dailyVideos: 4,
  };
}

/**
 * A FREE creator (campaign cap = 1). `ownCount` is the number of OWN
 * (masterCampaignId:null) active campaigns; `replicaCount` is joined replicas
 * that must NOT count. The count mock returns ownCount ONLY for the
 * masterCampaignId:null query the cap check must issue.
 */
function wireFreeCreator(ownCount: number, replicaCount: number) {
  txUserFindUniqueMock.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
  });
  txCampaignMasterFindFirstMock.mockResolvedValue(brandMaster());
  // No pre-existing same-name row → the create/cap branch runs (not the link).
  txCampaignExistingFindFirstMock.mockResolvedValue(null);
  txCampaignCreateMock.mockImplementation(
    (args: { data: Record<string, unknown> }) =>
      Promise.resolve({ id: "replica-new", ...args.data }),
  );
  txBrandMembershipUpsertMock.mockResolvedValue({});
  txCampaignCountMock.mockImplementation(
    (args: { where?: Record<string, unknown> }) => {
      // The cap check MUST scope to own campaigns only — assert the filter is
      // present so a regression that drops it fails loudly here.
      expect(args?.where).toMatchObject({
        userId: CREATOR,
        archivedAt: null,
        masterCampaignId: null,
      });
      // Only own campaigns are counted; the replicaCount is deliberately
      // unreachable through this (correctly filtered) query.
      void replicaCount;
      return Promise.resolve(ownCount);
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("finishJoinOpenCampaign — cap invariant (real canCreateCampaign)", () => {
  it("(f1) own campaigns AT the FREE cap (1) → PLAN_CAP, ZERO create", async () => {
    wireFreeCreator(/* ownCount */ 1, /* replicaCount */ 0);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("PLAN_CAP");
      // ⬅️ 2026-09-02: the refusal sentence was rewritten to NAME the plan,
      // what they hold and the cap, and to stop saying "Delete a UGC deal"
      // (nothing in this product deletes one). Matching on the shape rather
      // than the old headline keeps the assertion about the CAP, not the copy.
      // ⬅️ 2026-10-23: FREE is the lapsed-trial state, not a plan, so the
      // refusal says the trial ended and never prints "Free" (owner: "there is
      // no free tier, theres lite, pro and max").
      expect(r.message).toBe(
        "Your trial has ended. Choose Lite, Pro or Max to add UGC deals.",
      );
      expect(r.message).not.toMatch(/\bfree\b/i);
      expect(r.message).not.toMatch(/delete/i);
    }
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
  });

  it("(f2) BELOW cap (0 own) while holding 3 joined replicas → SUCCEEDS (replicas don't count)", async () => {
    wireFreeCreator(/* ownCount */ 0, /* replicaCount */ 3);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    expect(txCampaignCountMock).toHaveBeenCalled();
  });

  it("(f3) a COMMUNITY master joins even AT the cap — the cap never runs", async () => {
    // Owner, 2026-10-23: joining a community is not a UGC deal.
    wireFreeCreator(/* ownCount */ 1, /* replicaCount */ 0);
    txCampaignMasterFindFirstMock.mockResolvedValue({
      ...brandMaster(),
      brand: { orgType: "COMMUNITY" },
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    expect(txCampaignCountMock).not.toHaveBeenCalled();
  });
});

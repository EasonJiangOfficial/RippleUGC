/**
 * finishJoinOpenCampaign — commit-at-FINISH unit behaviour (Resolution B).
 *
 * Pins the brief's mocked-Prisma cases:
 *   (a) FINISH commit creates the replica + membership with the joiner's EDITED
 *       values (standalone) and with the MASTER's brand-controlled values, edits
 *       stripped, for a brand replica.
 *   (c) create P2002 → idempotent "already joined" (existing id, exactly ONE
 *       create attempt); a NON-P2002 (P2003) is RETHROWN, never swallowed.
 *   (d) master closed / archived between entry and finish → clean MASTER_NOT_FOUND,
 *       ZERO create.
 *   (e) foreign / hidden / nonexistent master → MASTER_NOT_FOUND with a BYTE-
 *       IDENTICAL result (the in-tx joinable gate returns null for all three, so
 *       no case-specific info leaks).
 *   (f1) a creator AT the cap still joins: the replica never counts, so the cap
 *        never runs (moved 2026-10-25 from "own campaigns at cap → PLAN_CAP").
 *
 * NOTE: the plan-cap check is MOCKED here for isolation. The "joined replicas
 * NEVER count toward the cap" invariant is pinned against the REAL
 * canCreateCampaign in finish-join-cap-invariant.test.ts and, under real
 * concurrency, in integration/join-finish-concurrent.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const txUserFindUniqueMock = vi.fn();
// The in-tx findFirst is called THREE times, disambiguated by WHERE shape:
//   1. re-validate the MASTER               → keyed by a SCALAR `where.id`
//      (plus `isJoinable`/`OR`), NO `where.name`
//   2. IDEMPOTENCY replica-of-this-master   → keyed by `where.masterCampaignId`,
//      NO `where.name`
//   3. PRE-CLASSIFY any active same-name row → keyed by `where.name` (and, since
//      Codex R2 #2, `where.id: { not: master.id }` to EXCLUDE the master itself)
// Route by `where.name` FIRST — it is the ONLY query carrying a name, so the
// R2 #2 `id: { not }` on the same-name query never mis-routes to the master mock.
const txMasterFindFirstMock = vi.fn();
const txReplicaByMasterFindFirstMock = vi.fn();
const txExistingFindFirstMock = vi.fn();
const txCampaignCreateMock = vi.fn();
const txCampaignUpdateMock = vi.fn();
const txBrandMembershipUpsertMock = vi.fn();
const outsideCampaignFindFirstMock = vi.fn();
const canCreateCampaignMock = vi.fn();
const autoAddInspirationMock = vi.fn();
const syncGroupInspirationMock = vi.fn();
const stampNicheMock = vi.fn();

// The interactive-transaction client handed to the callback. Deliberately has
// NO $executeRaw, so the advisory lock is skipped (best-effort) exactly as the
// lighter unit mocks intend — the real lock is exercised in the integration suite.
const txMock = {
  user: { findUnique: (a: unknown) => txUserFindUniqueMock(a) },
  campaign: {
    findFirst: (a: {
      where?: { id?: unknown; name?: unknown; masterCampaignId?: unknown };
    }) => {
      // `name` FIRST: the same-name query is the only one carrying a name, and
      // since R2 #2 it also carries `id: { not: master.id }` — routing on `id`
      // first would mis-send it to the master mock.
      if (a?.where?.name !== undefined) return txExistingFindFirstMock(a);
      if (a?.where?.masterCampaignId !== undefined)
        return txReplicaByMasterFindFirstMock(a);
      return txMasterFindFirstMock(a);
    },
    create: (a: unknown) => txCampaignCreateMock(a),
    update: (a: unknown) => txCampaignUpdateMock(a),
    count: (a: unknown) => txCampaignCountMockUnused(a),
  },
  brandMembership: { upsert: (a: unknown) => txBrandMembershipUpsertMock(a) },
};
// count is never hit while canCreateCampaign is mocked; guard so a stray call is loud.
function txCampaignCountMockUnused(_a: unknown): never {
  throw new Error("tx.campaign.count should not be called when canCreateCampaign is mocked");
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => unknown) => Promise.resolve(fn(txMock)),
    campaign: { findFirst: (a: unknown) => outsideCampaignFindFirstMock(a) },
  },
}));
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (userId: string, db?: unknown) =>
    canCreateCampaignMock(userId, db),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: (...a: unknown[]) =>
    autoAddInspirationMock(...a),
  syncGroupInspirationForCreator: (...a: unknown[]) =>
    syncGroupInspirationMock(...a),
}));
vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampCreatorNicheFromCampaign: (...a: unknown[]) => stampNicheMock(...a),
}));

import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";

const CREATOR = "creator-1";
const MASTER_ID = "master-a";
const BRAND_ID = "brand-7";

/**
 * A brand-SPONSORED, unarchived, joinable, non-replica master — brandId set AND
 * brand.orgType a real (non-COMMUNITY) org, so isBrandSponsoredCampaign(master)
 * is true (MASTER_SELECT loads brand.orgType, so the mock must too). This is the
 * "brand-controlled, edits stripped" case.
 */
function brandMaster(over: Record<string, unknown> = {}) {
  return {
    id: MASTER_ID,
    userId: "admin-9",
    brandId: BRAND_ID,
    isMaster: true,
    masterCampaignId: null,
    archivedAt: null,
    isJoinable: true,
    name: "Acme Open",
    description: "brand desc",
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
    // Stack 2 counting rules + the retainer / one-time flat-rate lanes. Real
    // values on the fixture so "brand-sponsored strips the joiner's edit" is a
    // MEANINGFUL assertion (the master's number has to win over something).
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: 14,
    retainerEnabled: true,
    retainerAmount: 250,
    flatRateEnabled: true,
    flatRateAmount: 400,
    defaultHashtags: "#brand #fixed",
    dailyVideos: 4,
    requireApproval: false,
    approvalMode: "NONE",
    postIntervalMin: null,
    brand: { orgType: "BRAND" },
    ...over,
  };
}

/** A STANDALONE master — brandId null, isMaster true, fully editable. */
function standaloneMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    id: "master-b",
    brandId: null,
    brand: null,
    name: "Solo Run",
    description: "solo desc",
    color: "#2563eb",
    defaultHashtags: "#seed",
    dailyVideos: 2,
    paymentPerVideo: 10,
    basePayMinViews: 0,
    ...over,
  });
}

/**
 * A COMMUNITY-org master — brandId SET (so it carries a brand relationship /
 * membership) but brand.orgType is COMMUNITY, so isBrandSponsoredCampaign(master)
 * is FALSE. Its joiner owns hashtags/daily/pay/name exactly like a standalone
 * master (the reported "daily video limit stuck at 2" bug). Full editability.
 */
function communityMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    id: "master-c",
    brandId: "community-org-1",
    brand: { orgType: "COMMUNITY" },
    name: "Community Run",
    description: "community desc",
    color: "#2563eb",
    defaultHashtags: "#seed",
    dailyVideos: 2,
    paymentPerVideo: 10,
    basePayMinViews: 0,
    ...over,
  });
}

function p2002(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Unique constraint failed on the fields: (`userId`,`name`)",
    { code: "P2002", clientVersion: "test" },
  );
}
function p2003(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Foreign key constraint failed on the field: `masterCampaignId`",
    { code: "P2003", clientVersion: "test" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  txUserFindUniqueMock.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
  });
  // Default: NO pre-existing replica of this master → the idempotency short-
  // circuit is skipped; tests that exercise already-joined override this.
  txReplicaByMasterFindFirstMock.mockResolvedValue(null);
  // Default: NO pre-existing same-name row → the create branch runs. Tests that
  // exercise the link / conflict / already-joined paths override this per-case.
  txExistingFindFirstMock.mockResolvedValue(null);
  txBrandMembershipUpsertMock.mockResolvedValue({});
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
  autoAddInspirationMock.mockResolvedValue(undefined);
  syncGroupInspirationMock.mockResolvedValue(undefined);
  stampNicheMock.mockResolvedValue(undefined);
  // create echoes its data back with an id, so tests can assert exact fields.
  txCampaignCreateMock.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "replica-new", ...args.data }),
  );
  // update echoes the existing id + patched data back, so link tests can assert
  // the exact mutation set.
  txCampaignUpdateMock.mockImplementation(
    (args: { where: { id: string }; data: Record<string, unknown> }) =>
      Promise.resolve({ id: args.where.id, ...args.data }),
  );
});

describe("finishJoinOpenCampaign — (a) commit persists the joiner's edited values", () => {
  it("STANDALONE replica: edits (name/hashtags/limit/pay) land EXACTLY on the create + no brand membership", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: {
        name: "My Own Run",
        color: "#10b981",
        defaultHashtags: "#seed #more",
        dailyVideos: 3,
        paymentPerVideo: 20,
        basePayMinViews: 500,
        notes: "post mornings",
      },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    // The joiner's edits are authoritative for a standalone replica.
    expect(data.userId).toBe(CREATOR);
    expect(data.masterCampaignId).toBe("master-b");
    expect(data.name).toBe("My Own Run");
    expect(data.color).toBe("#10b981");
    expect(data.defaultHashtags).toBe("#seed #more");
    expect(data.dailyVideos).toBe(3);
    expect(data.paymentPerVideo).toBe(20);
    expect(data.basePayMinViews).toBe(500);
    expect(data.notes).toBe("post mornings");
    // Untouched pay lanes fall back to the master's copied values.
    expect(data.viewBonusMode).toBe("REPLACE");
    // Standalone (brandId null) → NO brand membership row.
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
    // Post-commit best-effort: standalone group inspiration + niche stamp run.
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("master-b", CREATOR);
    expect(stampNicheMock).toHaveBeenCalledWith("replica-new", CREATOR);
  });

  it("BRAND replica: brand-controlled edits are STRIPPED (master values win); only notes + membership persist", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      edits: {
        // A tampered/edited attempt to override brand-controlled fields.
        name: "HIJACKED",
        color: "#000000",
        defaultHashtags: "#evil",
        dailyVideos: 99,
        paymentPerVideo: 9999,
        basePayMinViews: 0,
        notes: "my private note",
      },
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    // Brand-controlled fields come from the MASTER — the joiner's edits are ignored.
    expect(data.name).toBe("Acme Open");
    expect(data.color).toBe("#111111");
    expect(data.defaultHashtags).toBe("#brand #fixed");
    expect(data.dailyVideos).toBe(4);
    expect(data.paymentPerVideo).toBe(25);
    expect(data.basePayMinViews).toBe(1000);
    expect(data.brandId).toBe(BRAND_ID);
    expect(data.masterCampaignId).toBe(MASTER_ID);
    // notes IS the creator's own field — honoured even on a brand replica.
    expect(data.notes).toBe("my private note");
    // Load-bearing membership upsert in the SAME tx.
    expect(txBrandMembershipUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR } },
        create: { brandId: BRAND_ID, creatorId: CREATOR },
        update: {},
      }),
    );
    // Brand path: brand inspiration auto-add runs; standalone sync does NOT.
    expect(autoAddInspirationMock).toHaveBeenCalledWith("replica-new", CREATOR);
    expect(syncGroupInspirationMock).not.toHaveBeenCalled();
  });

  it("empty notes ('   ') collapse to null on the create", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      edits: { notes: "   " },
    });
    expect(txCampaignCreateMock.mock.calls[0][0].data.notes).toBeNull();
  });
});

describe("finishJoinOpenCampaign — (a2) COMMUNITY-org master persists the joiner's edits", () => {
  it("community master (brandId set, orgType COMMUNITY, dailyVideos=2): the joiner's edits (incl dailyVideos:3) land on the create; membership IS upserted", async () => {
    txMasterFindFirstMock.mockResolvedValue(communityMaster());

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-c",
      edits: {
        name: "My Community Run",
        color: "#10b981",
        defaultHashtags: "#seed #more",
        // The reported bug: the master's dailyVideos is 2; the joiner raises it to 3.
        dailyVideos: 3,
        paymentPerVideo: 20,
        basePayMinViews: 500,
        notes: "post mornings",
      },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    // A COMMUNITY-org master is NOT brand-sponsored → the joiner's edits win,
    // exactly like a standalone master (the fix for "daily limit stuck at 2").
    expect(data.name).toBe("My Community Run");
    expect(data.color).toBe("#10b981");
    expect(data.defaultHashtags).toBe("#seed #more");
    expect(data.dailyVideos).toBe(3);
    expect(data.paymentPerVideo).toBe(20);
    expect(data.basePayMinViews).toBe(500);
    expect(data.notes).toBe("post mornings");
    // It still carries a brandId (community membership tracking).
    expect(data.brandId).toBe("community-org-1");
    expect(data.masterCampaignId).toBe("master-c");
    // Community carries NO brand-approval config (isBrandSponsoredCampaign false).
    expect("requireApproval" in data).toBe(false);
    // brandId set → the membership row IS upserted (unlike a standalone master).
    expect(txBrandMembershipUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "community-org-1", creatorId: CREATOR },
        },
        create: { brandId: "community-org-1", creatorId: CREATOR },
      }),
    );
  });

  it("community master with NO edits keeps the master's dailyVideos (untouched fields fall back to the master seed)", async () => {
    txMasterFindFirstMock.mockResolvedValue(communityMaster());

    await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-c",
    });

    const data = txCampaignCreateMock.mock.calls[0][0].data;
    // No edit for dailyVideos → the community master's own value (2) is copied.
    expect(data.dailyVideos).toBe(2);
    expect(data.defaultHashtags).toBe("#seed");
  });
});

/**
 * (a3) THE STACK-2 / RETAINER / FLAT-RATE LANES — owner report 2026-08:
 * "for the payment section on the create campaign flow, there are two options
 * that are locked and only set by campaign, which doesn't even make sense
 * because these are open campaigns. There are no brands controlling them."
 *
 * The join wizard froze viewAggregationMode / viewFreezeDays / retainer* /
 * flatRate* on EVERY master with a "Set by the campaign" chip, because
 * finishSchema + JoinEdits did not declare those keys — a schema limitation
 * presented as a business rule. JoinEdits now declares all six. This suite is
 * the money-shaped half of that change:
 *   - NOT-sponsored (standalone / COMMUNITY): the joiner's numbers land.
 *   - brand-SPONSORED: they are STRIPPED and the MASTER's numbers win, which is
 *     what keeps a brand's ONE-TIME flat rate un-resizable by a joiner.
 */
const PAY_LANE_EDITS = {
  viewAggregationMode: "COMBINED",
  viewFreezeDays: 21,
  retainerEnabled: true,
  retainerAmount: 99,
  flatRateEnabled: true,
  flatRateAmount: 777,
} as const;

describe("finishJoinOpenCampaign — (a3) counting / retainer / flat-rate lanes", () => {
  it("STANDALONE replica: all six pay-lane edits land EXACTLY on the create", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { ...PAY_LANE_EDITS },
    });

    expect(r.ok).toBe(true);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect(data.viewAggregationMode).toBe("COMBINED");
    expect(data.viewFreezeDays).toBe(21);
    expect(data.retainerEnabled).toBe(true);
    expect(data.retainerAmount).toBe(99);
    expect(data.flatRateEnabled).toBe(true);
    expect(data.flatRateAmount).toBe(777);
  });

  it("COMMUNITY-org replica: all six land too (an open campaign has no brand to own them)", async () => {
    txMasterFindFirstMock.mockResolvedValue(communityMaster());

    await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-c",
      edits: { ...PAY_LANE_EDITS },
    });

    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect(data.viewAggregationMode).toBe("COMBINED");
    expect(data.viewFreezeDays).toBe(21);
    expect(data.retainerEnabled).toBe(true);
    expect(data.retainerAmount).toBe(99);
    expect(data.flatRateEnabled).toBe(true);
    expect(data.flatRateAmount).toBe(777);
  });

  it("NEGATIVE — BRAND-SPONSORED replica: all six are STRIPPED and the MASTER's numbers win (a joiner can never resize a one-time flat rate)", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());

    await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      edits: { ...PAY_LANE_EDITS, notes: "mine" },
    });

    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect(data.viewAggregationMode).toBe("HIGHEST"); // master's, not COMBINED
    expect(data.viewFreezeDays).toBe(14); // master's, not 21
    expect(data.retainerAmount).toBe(250); // master's, not 99
    expect(data.flatRateEnabled).toBe(true);
    expect(data.flatRateAmount).toBe(400); // master's, NOT the joiner's 777
    // notes is still the creator's own field on a brand replica.
    expect(data.notes).toBe("mine");
  });

  it("no edit for a lane → the master's copied value survives (undefined is 'not edited', not 'clear it')", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());

    await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { retainerEnabled: false, retainerAmount: null },
    });

    const data = txCampaignCreateMock.mock.calls[0][0].data;
    // Edited lane: cleared as asked.
    expect(data.retainerEnabled).toBe(false);
    expect(data.retainerAmount).toBeNull();
    // Untouched lanes: the master's values, unchanged.
    expect(data.viewFreezeDays).toBe(14);
    expect(data.flatRateAmount).toBe(400);
  });

  it("LINK path applies the same six over the legacy pay base (create and link can't diverge)", async () => {
    // A standalone master so the overlay applies (a brand master's link path
    // deliberately still copies the master's lane verbatim).
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone",
      userId: CREATOR,
      name: "Solo Run",
      brandId: null,
      masterCampaignId: null,
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { ...PAY_LANE_EDITS },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("linked");
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    expect(upd.data).toEqual(
      expect.objectContaining({
        viewAggregationMode: "COMBINED",
        viewFreezeDays: 21,
        retainerEnabled: true,
        retainerAmount: 99,
        flatRateEnabled: true,
        flatRateAmount: 777,
      }),
    );
  });
});

describe("finishJoinOpenCampaign — (c) P2002 idempotent, P2003 rethrows", () => {
  it("create throws P2002 → idempotent 'already joined' with the existing id, exactly ONE create attempt", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txCampaignCreateMock.mockRejectedValue(p2002());
    const existing = {
      id: "replica-winner",
      userId: CREATOR,
      name: "Acme Open",
      masterCampaignId: MASTER_ID,
      archivedAt: null,
    };
    outsideCampaignFindFirstMock.mockResolvedValue(existing);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe("already-joined");
      expect(r.campaign).toEqual(existing);
    }
    // The loser never retries the create — the winner's row is authoritative.
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    // HIGH fix: recovery is SCOPED to THIS master (masterCampaignId), NOT name-
    // only — a raced non-replica same-name row can never be returned here.
    expect(outsideCampaignFindFirstMock).toHaveBeenCalledWith({
      where: { userId: CREATOR, masterCampaignId: MASTER_ID, archivedAt: null },
    });
    // The loser must NOT re-run the winner's side effects.
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
    expect(autoAddInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
  });

  it("create throws P2003 (foreign key) → RETHROWN untouched, no idempotent recovery", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    const err = p2003();
    txCampaignCreateMock.mockRejectedValue(err);

    await expect(
      finishJoinOpenCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID }),
    ).rejects.toBe(err);
    // A non-P2002 error must NOT trigger the idempotent existing-row lookup.
    expect(outsideCampaignFindFirstMock).not.toHaveBeenCalled();
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
  });

  it("P2002 but recovery finds NOTHING (pathological) → the original P2002 rethrows", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    const err = p2002();
    txCampaignCreateMock.mockRejectedValue(err);
    outsideCampaignFindFirstMock.mockResolvedValue(null);

    await expect(
      finishJoinOpenCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID }),
    ).rejects.toBe(err);
  });
});

describe("finishJoinOpenCampaign — (d) master gone between entry and finish", () => {
  it("archived/closed master (in-tx re-validate returns null) → MASTER_NOT_FOUND, ZERO create", async () => {
    txMasterFindFirstMock.mockResolvedValue(null);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r).toEqual({
      ok: false,
      code: "MASTER_NOT_FOUND",
      message: "This UGC deal is not open for joining.",
    });
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
  });

  it("a row that is a REPLICA (masterCampaignId set) is never joinable → MASTER_NOT_FOUND, ZERO create", async () => {
    txMasterFindFirstMock.mockResolvedValue(
      brandMaster({ masterCampaignId: "some-other-master" }),
    );
    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MASTER_NOT_FOUND");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
  });
});

describe("finishJoinOpenCampaign — (e) foreign/hidden/nonexistent → identical failure", () => {
  it("all three surface the SAME MASTER_NOT_FOUND result (no case-specific leak)", async () => {
    // The in-tx findFirst gate (isJoinable + archivedAt + master shape) returns
    // null for a nonexistent id, a hidden (isJoinable false) master, AND a
    // foreign/replica row alike — so the three are indistinguishable downstream.
    const run = async () => {
      txMasterFindFirstMock.mockResolvedValueOnce(null);
      return finishJoinOpenCampaign({
        creatorId: CREATOR,
        masterCampaignId: "whatever",
      });
    };
    const nonexistent = await run();
    const hidden = await run();
    const foreign = await run();
    expect(nonexistent).toEqual(hidden);
    expect(hidden).toEqual(foreign);
    expect(nonexistent).toEqual({
      ok: false,
      code: "MASTER_NOT_FOUND",
      message: "This UGC deal is not open for joining.",
    });
  });
});

describe("finishJoinOpenCampaign — (f1) a creator AT the cap still joins", () => {
  // ⬅️ Moved 2026-10-25. This pinned "cap check IN-TX fails → PLAN_CAP" for a
  // brand join. The replica carries masterCampaignId, which the cap count has
  // always left out, and the cap refuses only a row the cap counts
  // (lib/campaign/deal-cap-scope.ts; handoff: "Brand (non-community) program
  // joins still run the UGC deal cap although replicas never count").
  it("a BRAND join AT the cap creates the replica and never runs the cap", async () => {
    txMasterFindFirstMock.mockResolvedValue(
      brandMaster({ brand: { orgType: "BRAND" } }),
    );
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Lite includes 3 UGC Deals, and you have 3.",
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
  });

  it("non-creator account → NOT_CREATOR before any master/cap work, ZERO create", async () => {
    txUserFindUniqueMock.mockResolvedValue({ role: "VA", isCreatorEnabled: false });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("NOT_CREATOR");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
  });

});

/**
 * SELF-JOIN suite (owner report 2026-07-17, NARROWED after Codex R2 #1/#2). A
 * creator who OWNS an open STANDALONE (brandId null) master can run the join
 * wizard and end up with their OWN linked replica — exactly like any other
 * creator. The master row must NEVER be absorbed or mutated: the same-name lookup
 * EXCLUDES the master by id (`id: { not: master.id }`, R2 #2) so it is never a
 * link target, and the master's masterCampaignId-null shape keeps the idempotency
 * lookup from ever matching it. A BRANDED master the owner holds is REJECTED with
 * OWN_CAMPAIGN (R2 #1 — a replica of it is an unusable org-root-shaped campaign).
 * Pins:
 *   (self-1) unedited name → CREATE a same-name replica, master never updated,
 *            and the same-name WHERE excludes master.id
 *   (self-2) name edited to EQUAL the master's name → still CREATE (never
 *            NAME_CONFLICT), master untouched
 *   (self-3) SECOND self-join → already-joined (by masterCampaignId), zero mutation
 *   (self-4) the self-join replica is never capped (moved 2026-10-25 from PLAN_CAP)
 *   (self-5) pay invariants still apply → PAY_INVALID
 *   (self-6) a DIFFERENT same-name master the owner also owns is STILL a conflict
 *            (the query excludes ONLY the master being joined, id === master.id)
 *   (self-branded-1) branded ORG-ROOT master (userId===brandId===creator) self-join
 *            → OWN_CAMPAIGN, ZERO create/update, never reaches the same-name lookup
 *   (self-branded-2) any BRANDED master the creator owns (brandId !== null) →
 *            OWN_CAMPAIGN, ZERO writes
 */
describe("finishJoinOpenCampaign — self-join (owner joins their own open campaign)", () => {
  /** The owner's own standalone master (id "master-b", name "Solo Run"). */
  function ownStandaloneMaster(over: Record<string, unknown> = {}) {
    return standaloneMaster({ userId: CREATOR, ...over });
  }

  it("(self-1) unedited name → CREATES a same-name replica (masterCampaignId set, NOT a master), master row NEVER updated, and the same-name WHERE excludes master.id", async () => {
    txMasterFindFirstMock.mockResolvedValue(ownStandaloneMaster());
    // The real query EXCLUDES the master by id (R2 #2), so when the master is the
    // SOLE same-name row the DB returns nothing → the create branch runs.
    txExistingFindFirstMock.mockResolvedValue(null);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect(data.userId).toBe(CREATOR);
    expect(data.masterCampaignId).toBe("master-b");
    // A same-name replica IS valid — the master is exempt from the active-name
    // partial unique (isMaster=false only), so the DB admits this row.
    expect(data.name).toBe("Solo Run");
    // The replica is NOT a master (create omits isMaster → DB default false).
    expect(data.isMaster ?? false).toBe(false);
    // The master itself is NEVER absorbed/mutated — no update ran on any row.
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    // R2 #2: the same-name lookup EXCLUDES the master by id, so the master can
    // never be returned as a link/conflict candidate — deterministic by construction.
    expect(txExistingFindFirstMock).toHaveBeenCalledWith({
      where: {
        userId: CREATOR,
        name: "Solo Run",
        archivedAt: null,
        id: { not: "master-b" },
      },
    });
    // A real standalone join → group inspiration + niche stamp run post-commit.
    expect(syncGroupInspirationMock).toHaveBeenCalledWith("master-b", CREATOR);
    expect(stampNicheMock).toHaveBeenCalledWith("replica-new", CREATOR);
  });

  it("(self-2) wizard name edited to EQUAL the master's name → still CREATES (never NAME_CONFLICT), replica named per wizard, master untouched", async () => {
    txMasterFindFirstMock.mockResolvedValue(ownStandaloneMaster());
    // The edited name matches the master's own name; the query still excludes the
    // master by id, so nothing is returned → create (never a self NAME_CONFLICT).
    txExistingFindFirstMock.mockResolvedValue(null);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { name: "Solo Run" }, // explicitly editing back to the master's name
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    const data = txCampaignCreateMock.mock.calls[0][0].data;
    expect(data.name).toBe("Solo Run"); // named per the wizard (== master name)
    expect(data.masterCampaignId).toBe("master-b");
    // The attempted name is what the WHERE excludes the master against.
    expect(txExistingFindFirstMock).toHaveBeenCalledWith({
      where: {
        userId: CREATOR,
        name: "Solo Run",
        archivedAt: null,
        id: { not: "master-b" },
      },
    });
    // The isMaster NAME_CONFLICT guard did NOT fire — the master was excluded.
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
  });

  it("(self-3) SECOND self-join finish (prior replica found by masterCampaignId, even under a re-edited name) → already-joined, ZERO mutation + ZERO side effects", async () => {
    txMasterFindFirstMock.mockResolvedValue(ownStandaloneMaster());
    const priorReplica = {
      id: "my-self-replica",
      userId: CREATOR,
      name: "Solo Run", // the first finish's name
      brandId: null,
      masterCampaignId: "master-b",
      archivedAt: null,
    };
    txReplicaByMasterFindFirstMock.mockResolvedValue(priorReplica);
    // Idempotency short-circuits BEFORE the same-name lookup ever runs.
    txExistingFindFirstMock.mockRejectedValue(
      new Error("same-name lookup must not run when a self-replica already exists"),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { name: "Renamed On Second Tab" },
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe("already-joined");
      expect(r.campaign).toEqual(priorReplica);
    }
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    expect(autoAddInspirationMock).not.toHaveBeenCalled();
    expect(syncGroupInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
    // The already-joined lookup is keyed by masterCampaignId (name-independent).
    expect(txReplicaByMasterFindFirstMock).toHaveBeenCalledWith({
      where: { userId: CREATOR, masterCampaignId: "master-b", archivedAt: null },
    });
  });

  it("(self-4) the self-join replica is never capped, exactly as any join → CREATED AT the cap", async () => {
    // ⬅️ Moved 2026-10-25 from "cap check STILL applies to the self-join
    // replica → PLAN_CAP": the replica carries masterCampaignId and never
    // counts, so the cap never refuses it (lib/campaign/deal-cap-scope.ts).
    txMasterFindFirstMock.mockResolvedValue(ownStandaloneMaster());
    // Master excluded by id → no same-name row → the create branch runs.
    txExistingFindFirstMock.mockResolvedValue(null);
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Lite includes 3 UGC Deals, and you have 3.",
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
  });

  it("(self-5) BOTH lanes on the resulting self-join structure are ALLOWED (owner 2026-07-22) — join succeeds", async () => {
    // Owner's master already carries an active CPM rate; the self-join edit adds
    // a view-bonus lane on top → the RESULTING structure activates BOTH lanes,
    // which is now a valid mix-and-match pay structure (the former XOR gate is
    // removed — MUTATION PIN: re-adding it fails this test).
    txMasterFindFirstMock.mockResolvedValue(ownStandaloneMaster({ cpmRate: 5 }));
    txExistingFindFirstMock.mockResolvedValue(null);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { viewBonuses: [{ views: 1000, bonus: 2 }] },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalled();
    const created = txCampaignCreateMock.mock.calls[0][0];
    // Both lanes land on the replica: the edited bonus tiers + the master's CPM.
    expect(created.data.viewBonuses).toEqual([{ views: 1000, bonus: 2 }]);
    expect(created.data.cpmRate).toBe(5);
  });

  it("(self-6) query excludes ONLY the master being joined — a DIFFERENT same-name master the owner also owns is STILL a NAME_CONFLICT (deterministic, R2 #2)", async () => {
    txMasterFindFirstMock.mockResolvedValue(ownStandaloneMaster());
    // A SECOND, different master the owner holds under the same name (masters are
    // exempt from the active-name unique, so this can coexist). Its id !== master.id
    // so the `id: { not: master.id }` WHERE returns it deterministically — it is a
    // genuine rename-first conflict, never dropped and never a coin-flip on row order.
    txExistingFindFirstMock.mockResolvedValue({
      id: "a-different-owned-master",
      userId: CREATOR,
      name: "Solo Run",
      brandId: null,
      masterCampaignId: null,
      isMaster: true,
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("NAME_CONFLICT");
      expect(r.message).toMatch(/master UGC deal/i);
    }
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    // The target master is excluded IN THE QUERY, so it can never be the returned
    // row — the outcome no longer depends on Postgres row order (R2 #2 determinism).
    expect(txExistingFindFirstMock).toHaveBeenCalledWith({
      where: {
        userId: CREATOR,
        name: "Solo Run",
        archivedAt: null,
        id: { not: "master-b" },
      },
    });
  });

  // ── FIX 1 (Codex R2 #1): a BRANDED master the owner holds is REJECTED. The PR
  // removed OWN_CAMPAIGN unconditionally, but its root-cause scope was STANDALONE
  // masters only. A branded org-root master (userId===brandId===creator) self-join
  // would mint a replica with userId===brandId → isOrgRootBrandCampaign(replica)
  // true → filtered from every creator surface / rejected by the post writers, an
  // unusable campaign. Narrow the allowance: OWN_CAMPAIGN stays for brandId !== null.
  it("(self-branded-1) branded ORG-ROOT master (userId===brandId===creator) self-join → OWN_CAMPAIGN, ZERO create/update, never reaches the same-name lookup", async () => {
    // A creator-enabled BRAND owner: userId === brandId === the joining creator.
    txMasterFindFirstMock.mockResolvedValue(
      brandMaster({ userId: CREATOR, brandId: CREATOR }),
    );
    // If the same-name lookup ran we would mint the broken replica — assert it never does.
    txExistingFindFirstMock.mockRejectedValue(
      new Error("same-name lookup must NOT run for a rejected branded self-join"),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("OWN_CAMPAIGN");
      expect(r.message).toMatch(/your brand/i);
    }
    // ZERO writes — no replica, no membership, no side effects.
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
    // Rejected at step 2c — the cap check is never even consulted.
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
  });

  it("(self-branded-2) any BRANDED master the creator owns (brandId !== null, userId===creator) → OWN_CAMPAIGN, ZERO writes", async () => {
    // A branded master the creator owns whose brandId differs from userId — still
    // rejected: the allowance is standalone-only (brandId === null).
    txMasterFindFirstMock.mockResolvedValue(
      brandMaster({ userId: CREATOR, brandId: BRAND_ID }),
    );
    txExistingFindFirstMock.mockRejectedValue(
      new Error("same-name lookup must NOT run for a rejected branded self-join"),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("OWN_CAMPAIGN");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
  });

  it("(self-branded-3) a branded master the creator does NOT own is unaffected by the OWN_CAMPAIGN guard (normal brand join still creates)", async () => {
    // Control: userId !== creator → NOT a self-join → the guard is skipped and a
    // normal brand replica is created (proves the guard is scoped to ownership).
    txMasterFindFirstMock.mockResolvedValue(brandMaster()); // userId "admin-9"
    txExistingFindFirstMock.mockResolvedValue(null);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * HIGH-fix suite — the in-tx pre-classification of an ACTIVE same-name row that
 * is NOT a genuine replica of the master being joined. The old code UN-SCOPED the
 * P2002 recovery to name-only, so any unrelated same-name row was mis-returned as
 * "already-joined" → 200 "Joined <name>" pointing at the WRONG campaign. The fix
 * mirrors legacy joinBrandCampaign (lib/campaign/join-campaign.ts:152-197):
 *   - genuine replica of THIS master → "already-joined" (the ONLY already-joined)
 *   - eligible non-replica same-name row → LINK it in ("linked")
 *   - same-name row of a DIFFERENT brand / DIFFERENT master → NAME_CONFLICT (409)
 */
describe("finishJoinOpenCampaign — HIGH fix: legacy name-collision semantics", () => {
  it("(h1) creator OWNS an active standalone same-name campaign, joins a BRAND master → LINKED (legacy), replica NEVER already-joined", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    // The creator's own standalone (brandId null, masterCampaignId null) row.
    const existing = {
      id: "own-standalone",
      userId: CREATOR,
      name: "Acme Open",
      brandId: null,
      masterCampaignId: null,
      archivedAt: null,
    };
    txExistingFindFirstMock.mockResolvedValue(existing);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    // Legacy outcome for a standalone (no brand, no master group) same-name row
    // joining a brand master is a LINK, NOT already-joined and NOT a fresh create.
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("linked");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    // The existing row is re-pointed in place: brandId + masterCampaignId set and
    // the master's FULL pay lane copied (mirrors legacy payFields copyPay:true).
    expect(txCampaignUpdateMock).toHaveBeenCalledTimes(1);
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    expect(upd.where).toEqual({ id: "own-standalone" });
    expect(upd.data).toEqual(
      expect.objectContaining({
        brandId: BRAND_ID,
        masterCampaignId: MASTER_ID,
        paymentPerVideo: 25,
        basePayMinViews: 1000,
        defaultHashtags: "#brand #fixed",
        dailyVideos: 4,
      }),
    );
    // Load-bearing membership row is created (brand master) — a real join.
    expect(txBrandMembershipUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR } },
        create: { brandId: BRAND_ID, creatorId: CREATOR },
        update: {},
      }),
    );
    // A link IS a join → post-commit side effects run (unlike already-joined).
    expect(autoAddInspirationMock).toHaveBeenCalledWith("own-standalone", CREATOR);
    expect(stampNicheMock).toHaveBeenCalledWith("own-standalone", CREATOR);
  });

  it("(h2a) same-name row linked to a DIFFERENT brand → NAME_CONFLICT (409), NEVER already-joined, ZERO writes", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "other-brand-row",
      userId: CREATOR,
      name: "Acme Open",
      brandId: "brand-OTHER",
      masterCampaignId: "master-OTHER",
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("NAME_CONFLICT");
      expect(r.message).toContain("another brand");
    }
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
  });

  it("(h2b) creator has a replica of a DIFFERENT master (same brand, same name) → NAME_CONFLICT (409), NEVER already-joined, ZERO writes", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "other-group-replica",
      userId: CREATOR,
      name: "Acme Open",
      brandId: BRAND_ID, // SAME brand as the master being joined…
      masterCampaignId: "master-OTHER", // …but grouped under a DIFFERENT master.
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("NAME_CONFLICT");
      expect(r.message).toContain("another UGC deal group");
    }
    // The cardinal HIGH bug: this must NEVER be reported as a successful join.
    if (r.ok) throw new Error("a different-master replica must not be a success");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
  });

  it("(h3) genuine double-submit (existing replica of THIS master) → already-joined with THIS master's row, ZERO mutation + ZERO side effects", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    const replica = {
      id: "my-replica-of-this-master",
      userId: CREATOR,
      name: "Acme Open",
      brandId: BRAND_ID,
      masterCampaignId: MASTER_ID, // a genuine replica of THE master being joined.
      archivedAt: null,
    };
    txExistingFindFirstMock.mockResolvedValue(replica);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe("already-joined");
      expect(r.campaign).toEqual(replica);
    }
    // Idempotent: no create, no update, and NONE of the join side effects re-run.
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
    expect(autoAddInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
  });

  it("(h4) P2002 raced but pre-classification found nothing AND scoped recovery finds nothing → rethrow, NEVER false success", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    // Pre-classification finds no same-name row (default null) → create attempted.
    const err = p2002();
    txCampaignCreateMock.mockRejectedValue(err);
    // The scoped recovery (by masterCampaignId) finds no replica of THIS master.
    outsideCampaignFindFirstMock.mockResolvedValue(null);

    await expect(
      finishJoinOpenCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID }),
    ).rejects.toBe(err);
    // The recovery was SCOPED to this master, never name-only.
    expect(outsideCampaignFindFirstMock).toHaveBeenCalledWith({
      where: { userId: CREATOR, masterCampaignId: MASTER_ID, archivedAt: null },
    });
  });
});

/**
 * R2 fix suite — the Codex round-2 findings:
 *   #1 duplicate-replica: the masterCampaignId-FIRST idempotency lookup catches a
 *      prior replica REGARDLESS of the (possibly re-edited) name, so a second
 *      finish under a different edited name is already-joined, not a duplicate.
 *   #2 master-guard: a same-name row that is a MASTER the creator OWNS is a hard
 *      NAME_CONFLICT — never a link target (linking it corrupts the hierarchy).
 *   #3 edits-on-link: a LINK applies the joiner's permitted edits on top of the
 *      legacy pay base instead of discarding them.
 *   #4 pay-invariants: the RESULTING standalone pay structure must satisfy the
 *      same bonuses-XOR-CPM and COMBINED_FLAT-non-decreasing guards as every
 *      other pay writer.
 */
describe("finishJoinOpenCampaign — R2 fixes", () => {
  it("(r2-1) prior replica of THIS master (found by masterCampaignId, not name) → already-joined even under a DIFFERENT edited name, ZERO mutation", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());
    const priorReplica = {
      id: "prior-replica",
      userId: CREATOR,
      name: "Original Edited Name", // the FIRST finish's edited name
      brandId: null,
      masterCampaignId: "master-b",
      archivedAt: null,
    };
    txReplicaByMasterFindFirstMock.mockResolvedValue(priorReplica);
    // The same-name lookup must NEVER run — idempotency short-circuits first.
    txExistingFindFirstMock.mockRejectedValue(
      new Error("same-name lookup must not run when a replica already exists"),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { name: "A Totally Different Name" }, // second tab renamed
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.status).toBe("already-joined");
      expect(r.campaign).toEqual(priorReplica);
    }
    // Idempotent: no second replica, no re-link, no side effects.
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    expect(autoAddInspirationMock).not.toHaveBeenCalled();
    expect(stampNicheMock).not.toHaveBeenCalled();
    // The already-joined lookup is keyed by masterCampaignId (name-independent).
    expect(txReplicaByMasterFindFirstMock).toHaveBeenCalledWith({
      where: { userId: CREATOR, masterCampaignId: "master-b", archivedAt: null },
    });
  });

  it("(r2-2) same-name row is a MASTER the creator OWNS → NAME_CONFLICT, ZERO writes", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());
    // The creator's OWN standalone master, same name as the attempted join name.
    // Masters are exempt from the active-name unique, so this collision is valid
    // input — it must become a conflict, never a link target.
    txExistingFindFirstMock.mockResolvedValue({
      id: "my-own-master",
      userId: CREATOR,
      name: "Solo Run",
      brandId: null,
      masterCampaignId: null,
      isMaster: true,
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("NAME_CONFLICT");
      expect(r.message).toMatch(/master UGC deal/i);
    }
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    expect(txCampaignUpdateMock).not.toHaveBeenCalled();
    expect(txBrandMembershipUpsertMock).not.toHaveBeenCalled();
  });

  it("(r2-3) LINK applies the joiner's standalone edits ON TOP of the legacy pay base (not discarded)", async () => {
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster());
    // An eligible same-name standalone row (no brand, no master group) → LINK.
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone",
      userId: CREATOR,
      name: "Solo Run",
      brandId: null,
      masterCampaignId: null,
      isMaster: false,
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: {
        paymentPerVideo: 42, // overrides the master's copied 10
        defaultHashtags: "#mine", // overrides the master's #seed
        dailyVideos: 7,
        notes: "link notes",
      },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("linked");
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    expect(upd.where).toEqual({ id: "own-standalone" });
    // The legacy link keys are present…
    expect(upd.data.masterCampaignId).toBe("master-b");
    expect(upd.data.brandId).toBeNull();
    // …and the joiner's edits WIN over the master's copied pay/defaults (R2 #3).
    expect(upd.data.paymentPerVideo).toBe(42);
    expect(upd.data.defaultHashtags).toBe("#mine");
    expect(upd.data.dailyVideos).toBe(7);
    expect(upd.data.notes).toBe("link notes");
  });

  it("(r2-3b) BRAND LINK still strips brand-controlled edits — only notes lands on top of the master's pay", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txExistingFindFirstMock.mockResolvedValue({
      id: "own-standalone-brandable",
      userId: CREATOR,
      name: "Acme Open",
      brandId: null,
      masterCampaignId: null,
      isMaster: false,
      archivedAt: null,
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      edits: {
        paymentPerVideo: 9999, // a brand field — must be IGNORED on a brand link
        defaultHashtags: "#evil",
        notes: "my note", // the creator's own field — honoured
      },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("linked");
    const upd = txCampaignUpdateMock.mock.calls[0][0];
    // Brand-controlled fields come from the MASTER, never the edits.
    expect(upd.data.paymentPerVideo).toBe(25);
    expect(upd.data.defaultHashtags).toBe("#brand #fixed");
    // notes is the creator's own field — applied on both cases.
    expect(upd.data.notes).toBe("my note");
  });

  it("(r2-4a) standalone RESULTING structure with BOTH view bonuses and CPM is ALLOWED (owner 2026-07-22)", async () => {
    // Master carries an active CPM rate; the joiner ADDS a view-bonus lane on
    // top → both lanes active is now a valid mix-and-match structure
    // (MUTATION PIN: re-adding the removed XOR gate fails this test).
    txMasterFindFirstMock.mockResolvedValue(standaloneMaster({ cpmRate: 5 }));
    txExistingFindFirstMock.mockResolvedValue(null);

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { viewBonuses: [{ views: 1000, bonus: 2 }] },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalled();
    const created = txCampaignCreateMock.mock.calls[0][0];
    expect(created.data.viewBonuses).toEqual([{ views: 1000, bonus: 2 }]);
    expect(created.data.cpmRate).toBe(5);
  });

  it("(r2-4b) standalone COMBINED_FLAT with a DOWNWARD rate step → PAY_INVALID, ZERO writes", async () => {
    txMasterFindFirstMock.mockResolvedValue(
      standaloneMaster({ cpmRate: 5, tierEvaluationMode: "COMBINED_FLAT" }),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      // A higher-threshold tier paying LESS than the base rate → payout cliff.
      edits: { cpmTiers: [{ views: 500000, ratePerUnit: 1 }] },
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("PAY_INVALID");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
  });

  it("(r2-4c) standalone COMBINED_FLAT with NON-decreasing rates is ACCEPTED (no false reject)", async () => {
    txMasterFindFirstMock.mockResolvedValue(
      standaloneMaster({ cpmRate: 5, tierEvaluationMode: "COMBINED_FLAT" }),
    );

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: "master-b",
      edits: { cpmTiers: [{ views: 500000, ratePerUnit: 8 }] }, // 8 >= base 5 → ok
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
  });

  it("(r2-4d) a BRAND replica NEVER trips the pay guard — edits are stripped, master pay stands", async () => {
    // Even if the joiner submits a both-lanes edit, a brand replica ignores it, so
    // the resulting pay is the master's already-validated lane — no PAY_INVALID.
    txMasterFindFirstMock.mockResolvedValue(brandMaster({ cpmRate: 5 }));

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
      edits: { viewBonuses: [{ views: 1000, bonus: 2 }] },
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.status).toBe("created");
    expect(txCampaignCreateMock).toHaveBeenCalledTimes(1);
  });
});

// SPEC CHANGE (owner 2026-10-21): "boosted campaigns no longer exist". The
// deal-level boosted Facebook cross-post choice is no longer written on join.
describe("finishJoinOpenCampaign — boostedFacebookCrosspost is no longer written", () => {
  // An old client can still send the key; it must never reach the row.
  const staleEdits = { boostedFacebookCrosspost: false } as unknown as Parameters<typeof finishJoinOpenCampaign>[0]["edits"];

  it.each([
    ["brand-sponsored", brandMaster, MASTER_ID],
    ["standalone", standaloneMaster, "master-b"],
    ["community", communityMaster, "master-c"],
  ] as const)("%s master: a sent value never lands on the replica create", async (_label, master, id) => {
    txMasterFindFirstMock.mockResolvedValue(master());
    const r = await finishJoinOpenCampaign({ creatorId: CREATOR, masterCampaignId: id, edits: staleEdits });
    expect(r.ok).toBe(true);
    expect(txCampaignCreateMock.mock.calls[0][0].data).not.toHaveProperty("boostedFacebookCrosspost");
  });

  it("LINK path never writes it either", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    txExistingFindFirstMock.mockResolvedValue({ id: "own-legacy", userId: CREATOR, name: "Acme Open", brandId: BRAND_ID, masterCampaignId: null, archivedAt: null });
    const r = await finishJoinOpenCampaign({ creatorId: CREATOR, masterCampaignId: MASTER_ID, edits: staleEdits });
    expect(r.ok && r.status).toBe("linked");
    expect(txCampaignUpdateMock.mock.calls[0][0].data).not.toHaveProperty("boostedFacebookCrosspost");
  });
});

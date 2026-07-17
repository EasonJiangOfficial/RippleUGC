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
 *   (f1) own campaigns at cap → PLAN_CAP, ZERO create (cap semantics preserved).
 *
 * NOTE: the plan-cap check is MOCKED here for isolation. The "joined replicas
 * NEVER count toward the cap" invariant is pinned against the REAL
 * canCreateCampaign in finish-join-cap-invariant.test.ts and, under real
 * concurrency, in integration/join-finish-concurrent.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const txUserFindUniqueMock = vi.fn();
// The in-tx findFirst is called TWICE now: once to re-validate the MASTER (query
// keyed by `where.id`) and once to PRE-CLASSIFY any active same-name row for this
// creator (query keyed by `where.userId`, no `where.id`). Route the two to
// dedicated mocks so each test can set the master and the existing-row shape
// independently — the WHERE-ignoring single mock could not tell them apart.
const txMasterFindFirstMock = vi.fn();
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
    findFirst: (a: { where?: { id?: unknown } }) =>
      a?.where?.id !== undefined
        ? txMasterFindFirstMock(a)
        : txExistingFindFirstMock(a),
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

/** A brand-linked, unarchived, joinable, non-replica master. */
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
    defaultHashtags: "#brand #fixed",
    dailyVideos: 4,
    ...over,
  };
}

/** A STANDALONE (community) master — brandId null, isMaster true, fully editable. */
function standaloneMaster(over: Record<string, unknown> = {}) {
  return brandMaster({
    id: "master-b",
    brandId: null,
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
      message: "This campaign is not open for joining.",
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
      message: "This campaign is not open for joining.",
    });
  });
});

describe("finishJoinOpenCampaign — (f1) own-campaigns at cap rejects", () => {
  it("cap check IN-TX fails → PLAN_CAP with the cap reason, ZERO create", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster());
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Campaign limit reached (1 max). Delete a campaign to create a new one.",
    });

    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });

    expect(r).toEqual({
      ok: false,
      code: "PLAN_CAP",
      message:
        "Campaign limit reached (1 max). Delete a campaign to create a new one.",
    });
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
    // The cap check ran against the TRANSACTION client (in-tx hardening).
    expect(canCreateCampaignMock).toHaveBeenCalledWith(CREATOR, txMock);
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

  it("creator joining a master they OWN → OWN_CAMPAIGN, ZERO create", async () => {
    txMasterFindFirstMock.mockResolvedValue(brandMaster({ userId: CREATOR }));
    const r = await finishJoinOpenCampaign({
      creatorId: CREATOR,
      masterCampaignId: MASTER_ID,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("OWN_CAMPAIGN");
    expect(txCampaignCreateMock).not.toHaveBeenCalled();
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
      expect(r.message).toContain("another campaign group");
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

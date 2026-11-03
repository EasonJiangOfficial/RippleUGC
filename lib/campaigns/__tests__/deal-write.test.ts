/**
 * lib/campaigns/deal-write.ts — the one create + edit path for a creator's own
 * UGC deal, shared by the creator's routes and a coach's.
 *
 * The cap check runs through the REAL `canCreateCampaign` (lib/plan.ts) on the
 * mocked transaction client, so the order assertions below are about the
 * calls Postgres would actually see: the advisory lock first, then the count.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const { tx, prismaMock, syncDrive } = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    campaign: { count: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  };
  const prismaMock = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    user: { findUnique: vi.fn() },
    campaign: {
      count: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
  };
  return { tx, prismaMock, syncDrive: vi.fn() };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: (...a: unknown[]) => syncDrive(...a),
}));

import {
  applyCreatorDealPatch,
  createCreatorDeal,
  dealCapLockKey,
  DEAL_EDITABLE_SELECT,
  toDealEditableValues,
} from "@/lib/campaigns/deal-write";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import { dealCapRefusalReason } from "@/lib/plan";
import { DEAL_CHANGED_MESSAGE } from "@/lib/org/member-deal-edit";

const OWNER = "student-1";

/** The owner is on `plan`, holding `held` active deals (read through `tx`). */
function ownerOn(plan: string, held: number) {
  tx.user.findUnique.mockResolvedValue({ plan, trialEndsAt: null });
  tx.campaign.count.mockResolvedValue(held);
}

beforeEach(() => {
  vi.clearAllMocks();
  tx.campaign.findFirst.mockResolvedValue(null);
  tx.campaign.create.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "deal-new", paymentPerVideo: null, connectedAccounts: [], ...args.data }),
  );
});

describe("createCreatorDeal — the cap", () => {
  it("refuses at the cap with the owner's plan, cap and count, and the owner's own sentence", async () => {
    ownerOn("LITE", 1);
    const result = await createCreatorDeal({ ownerUserId: OWNER, name: "Spring" });
    expect(result).toEqual({
      kind: "cap",
      reason: "LIMIT",
      plan: "LITE",
      limit: 1,
      count: 1,
      // Built from the same status, so the two can never drift.
      message: dealCapRefusalReason({ allowed: false, plan: "LITE", limit: 1, count: 1, trialEnded: false }),
    });
    expect(result.kind === "cap" && result.message).toContain("Ripple Lite includes 1 UGC Deal, and you have 1.");
    expect(tx.campaign.findFirst).not.toHaveBeenCalled();
    expect(tx.campaign.create).not.toHaveBeenCalled();
  });

  it("names a lapsed trial TRIAL_ENDED", async () => {
    ownerOn("FREE", 1);
    const result = await createCreatorDeal({ ownerUserId: OWNER, name: "Spring" });
    expect(result).toMatchObject({ kind: "cap", reason: "TRIAL_ENDED", plan: "FREE" });
    expect(result.kind === "cap" && result.message).toBe(
      "Your trial has ended. Choose Lite, Pro or Max to add UGC deals.",
    );
  });

  it("a missing owner is not-found, never a cap", async () => {
    tx.user.findUnique.mockResolvedValue(null);
    await expect(createCreatorDeal({ ownerUserId: OWNER, name: "Spring" })).resolves.toEqual({
      kind: "not-found",
    });
  });

  it("takes the owner's advisory lock INSIDE the transaction, BEFORE the count", async () => {
    ownerOn("PRO", 0);
    const result = await createCreatorDeal({ ownerUserId: OWNER, name: "Spring" });
    expect(result.kind).toBe("ok");

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const lock = tx.$executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(lock.text).toContain("pg_advisory_xact_lock");
    expect(lock.values).toEqual([dealCapLockKey(OWNER)]);
    expect(dealCapLockKey(OWNER)).toBe("deal-create:student-1");

    const lockAt = tx.$executeRaw.mock.invocationCallOrder[0];
    expect(lockAt).toBeLessThan(tx.user.findUnique.mock.invocationCallOrder[0]);
    expect(lockAt).toBeLessThan(tx.campaign.count.mock.invocationCallOrder[0]);
    expect(tx.campaign.count.mock.invocationCallOrder[0]).toBeLessThan(
      tx.campaign.create.mock.invocationCallOrder[0],
    );
    // Every read and the write go through the transaction, never the singleton.
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.campaign.count).not.toHaveBeenCalled();
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
  });
});

describe("createCreatorDeal — name, fields, write", () => {
  beforeEach(() => ownerOn("PRO", 0));

  it("an ACTIVE deal with the name is name-taken, and nothing is written", async () => {
    tx.campaign.findFirst.mockResolvedValue({ id: "deal-old" });
    await expect(createCreatorDeal({ ownerUserId: OWNER, name: "Spring" })).resolves.toEqual({
      kind: "name-taken",
    });
    expect(tx.campaign.findFirst).toHaveBeenCalledWith({
      where: { userId: OWNER, name: "Spring", archivedAt: null },
      select: { id: true },
    });
    expect(tx.campaign.create).not.toHaveBeenCalled();
  });

  it("a unique violation from the create is name-taken, not a throw", async () => {
    tx.campaign.create.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    await expect(createCreatorDeal({ ownerUserId: OWNER, name: "Spring" })).resolves.toEqual({
      kind: "name-taken",
    });
  });

  it("writes the posting target and hashtags for the owner", async () => {
    const result = await createCreatorDeal({
      ownerUserId: OWNER,
      name: "Spring",
      defaultHashtags: "#a #b",
      dailyVideos: 4,
    });
    expect(result.kind).toBe("ok");
    expect(tx.campaign.create.mock.calls[0][0].data).toEqual({
      userId: OWNER,
      name: "Spring",
      defaultHashtags: "#a #b",
      dailyVideos: 4,
    });
  });

  it.each([0, 31, 2.5])("refuses a posting target of %s (PATCH's own 1-30 range)", async (dailyVideos) => {
    const result = await createCreatorDeal({ ownerUserId: OWNER, name: "Spring", dailyVideos });
    expect(result.kind).toBe("invalid");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("refuses more than 5 hashtags and a blank name", async () => {
    const tags = await createCreatorDeal({ ownerUserId: OWNER, name: "Spring", defaultHashtags: "#a #b #c #d #e #f" });
    expect(tags).toEqual({ kind: "invalid", error: { defaultHashtags: ["Maximum 5 hashtags allowed"] } });
    const blank = await createCreatorDeal({ ownerUserId: OWNER, name: "   " });
    expect(blank.kind).toBe("invalid");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

const OWN_DEAL = {
  id: "deal-1",
  userId: OWNER,
  brandId: null,
  brand: null,
  isMaster: false,
  tierEvaluationMode: "PER_VIDEO",
  cpmRate: null,
  cpmTiers: null,
};
const STAMP = new Date("2026-11-03T10:00:00.000Z");

describe("applyCreatorDealPatch — parity with the creator's PATCH", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue(OWN_DEAL);
    prismaMock.campaign.update.mockImplementation((args: { data: Record<string, unknown> }) =>
      Promise.resolve({ ...OWN_DEAL, connectedAccounts: [], ...args.data }),
    );
  });

  it("not the owner's deal is not-found, and nothing is written", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(null);
    const result = await applyCreatorDealPatch({ ownerUserId: OWNER, campaignId: "deal-1", body: { dailyVideos: 3 } });
    expect(result).toEqual({ kind: "not-found" });
    expect(prismaMock.campaign.findFirst.mock.calls[0][0].where).toEqual({ id: "deal-1", userId: OWNER });
    expect(prismaMock.campaign.update).not.toHaveBeenCalled();
  });

  it.each([0, 31])("refuses a posting target of %s", async (dailyVideos) => {
    const result = await applyCreatorDealPatch({ ownerUserId: OWNER, campaignId: "deal-1", body: { dailyVideos } });
    expect(result.kind).toBe("invalid");
    expect(prismaMock.campaign.update).not.toHaveBeenCalled();
  });

  it("refuses more than 5 hashtags", async () => {
    const result = await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: { defaultHashtags: "#a #b #c #d #e #f" },
    });
    expect(result).toEqual({ kind: "invalid", error: { defaultHashtags: ["Maximum 5 hashtags allowed"] } });
  });

  it("writes a pay field and the posting target, then syncs the Drive times", async () => {
    const result = await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: { paymentPerVideo: 5, dailyVideos: 3 },
    });
    expect(result).toMatchObject({ kind: "ok", isOrgOwnedRow: false });
    expect(prismaMock.campaign.update.mock.calls[0][0]).toMatchObject({
      where: { id: "deal-1" },
      data: { paymentPerVideo: 5, dailyVideos: 3 },
    });
    expect(syncDrive).toHaveBeenCalledWith(["deal-1"], 3);
  });

  it("strips every brand-controlled field and budgetCap on a brand-sponsored replica", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue({ ...OWN_DEAL, brandId: "brand-1", brand: { orgType: "BRAND" } });
    await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: { name: "X", paymentPerVideo: 5, dailyVideos: 3, budgetCap: 100, notes: "mine" },
    });
    expect(prismaMock.campaign.update.mock.calls[0][0].data).toEqual({ notes: "mine" });
  });

  it("refuses a decreasing COMBINED_FLAT rate step before any write", async () => {
    const result = await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: {
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 2,
        cpmTiers: [{ views: 100_000, ratePerUnit: 1 }],
      },
    });
    expect(result.kind).toBe("invalid");
    expect(typeof (result as { error: unknown }).error).toBe("string");
    expect(prismaMock.campaign.update).not.toHaveBeenCalled();
  });

  it("a unique violation on a rename is name-taken", async () => {
    prismaMock.campaign.update.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    await expect(
      applyCreatorDealPatch({ ownerUserId: OWNER, campaignId: "deal-1", body: { name: "Taken" } }),
    ).resolves.toEqual({ kind: "name-taken" });
  });
});

describe("applyCreatorDealPatch — compare-and-set", () => {
  beforeEach(() => {
    prismaMock.campaign.findFirst.mockResolvedValue(OWN_DEAL);
    prismaMock.campaign.findUniqueOrThrow.mockResolvedValue({ ...OWN_DEAL, connectedAccounts: [] });
  });

  it("0 rows matched on (id, owner, updatedAt) is a conflict, and the row is not re-read", async () => {
    prismaMock.campaign.updateMany.mockResolvedValue({ count: 0 });
    const result = await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: { dailyVideos: 3 },
      expectedUpdatedAt: STAMP.toISOString(),
    });
    expect(result).toEqual({ kind: "conflict", message: DEAL_CHANGED_MESSAGE });
    expect(prismaMock.campaign.updateMany.mock.calls[0][0].where).toEqual({
      id: "deal-1",
      userId: OWNER,
      updatedAt: STAMP,
    });
    expect(prismaMock.campaign.update).not.toHaveBeenCalled();
    expect(prismaMock.campaign.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(syncDrive).not.toHaveBeenCalled();
  });

  it("a matched write re-reads the row and ANDs the caller's scope into the read and the write", async () => {
    prismaMock.campaign.updateMany.mockResolvedValue({ count: 1 });
    const scopeWhere = { brandId: null, isMaster: false };
    const result = await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: { name: "Renamed" },
      expectedUpdatedAt: STAMP,
      scopeWhere,
    });
    expect(result.kind).toBe("ok");
    const scoped = { id: "deal-1", userId: OWNER, AND: [scopeWhere] };
    expect(prismaMock.campaign.findFirst.mock.calls[0][0].where).toEqual(scoped);
    expect(prismaMock.campaign.updateMany.mock.calls[0][0]).toEqual({
      where: { ...scoped, updatedAt: STAMP },
      data: { name: "Renamed" },
    });
    expect(prismaMock.campaign.findUniqueOrThrow.mock.calls[0][0].where).toEqual({ id: "deal-1" });
  });

  it("an unreadable expectedUpdatedAt is invalid, never a write", async () => {
    const result = await applyCreatorDealPatch({
      ownerUserId: OWNER,
      campaignId: "deal-1",
      body: { name: "Renamed" },
      expectedUpdatedAt: "yesterday-ish",
    });
    expect(result.kind).toBe("invalid");
    expect(prismaMock.campaign.updateMany).not.toHaveBeenCalled();
  });
});

describe("toDealEditableValues", () => {
  it("has exactly the DEAL_EDITABLE_FIELDS keys, JSON-safe", () => {
    expect(Object.keys(DEAL_EDITABLE_SELECT).sort()).toEqual([...DEAL_EDITABLE_FIELDS].sort());
    const values = toDealEditableValues({
      name: "Spring",
      description: null,
      color: "#6366f1",
      defaultHashtags: null,
      dailyVideos: 2,
      paymentPerVideo: new Prisma.Decimal("12.5"),
      basePayMinViews: 0,
      viewBonuses: { not: "an array" },
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: [{ views: 1000, ratePerUnit: 2 }],
      cpmMode: "ADD",
      cpmMinViews: null,
      tierEvaluationMode: "PER_VIDEO",
      viewAggregationMode: "HIGHEST",
      viewFreezeDays: null,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: true,
      flatRateAmount: new Prisma.Decimal("50"),
    });
    expect(Object.keys(values).sort()).toEqual([...DEAL_EDITABLE_FIELDS].sort());
    expect(values.paymentPerVideo).toBe(12.5);
    expect(values.flatRateAmount).toBe(50);
    expect(values.viewBonuses).toBeNull();
    expect(values.cpmTiers).toEqual([{ views: 1000, ratePerUnit: 2 }]);
    expect(JSON.parse(JSON.stringify(values))).toEqual(values);
  });
});

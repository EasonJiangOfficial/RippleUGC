/**
 * Unit tests for the campaign soft-archive + downgrade reconcile service.
 *
 * These exercise the pure business logic with an injected mock DB (the service
 * takes a Prisma-shaped `db` param), so no live database is needed. They pin:
 *   - active count excludes archived campaigns;
 *   - a downgrade below the cap forces reconcile (needsDowngradeReconcile);
 *   - keeping N archives the rest (reconcileDowngrade), with DOWNGRADE reason;
 *   - you can't keep more than the cap, or keep a foreign/archived id;
 *   - boundary: exactly AT the cap does NOT force reconcile;
 *   - re-upgrade restores DOWNGRADE-archived campaigns up to the new headroom,
 *     newest-first, and leaves MANUAL archives alone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ARCHIVE_REASON,
  archiveCampaign,
  getActiveCampaignCount,
  getReconcileStatus,
  needsDowngradeReconcile,
  reconcileDowngrade,
  restoreCampaign,
  restoreCampaignsOnUpgrade,
} from "@/lib/campaign-archive";

// A mock Prisma surface — only the methods campaign-archive touches.
function makeDb() {
  return {
    user: { findUnique: vi.fn() },
    campaign: {
      count: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  };
}

type MockDb = ReturnType<typeof makeDb>;
// The service's ArchiveDb is a structural subset of PrismaClient; the mock
// satisfies it at runtime. Cast through unknown for the test only.
const asDb = (db: MockDb) => db as unknown as Parameters<typeof getActiveCampaignCount>[1];

const FREE_USER = { plan: "FREE", trialEndsAt: null };
const PRO_USER = { plan: "PRO", trialEndsAt: null };
const MAX_USER = { plan: "MAX", trialEndsAt: null };
const ADMIN_USER = { plan: "ADMIN", trialEndsAt: null };

describe("getActiveCampaignCount", () => {
  it("counts only non-archived campaigns (archivedAt: null)", async () => {
    const db = makeDb();
    db.campaign.count.mockResolvedValue(2);
    const n = await getActiveCampaignCount("u1", asDb(db));
    expect(n).toBe(2);
    expect(db.campaign.count).toHaveBeenCalledWith({
      where: { userId: "u1", archivedAt: null },
    });
  });
});

describe("needsDowngradeReconcile / getReconcileStatus", () => {
  let db: MockDb;
  beforeEach(() => {
    db = makeDb();
  });

  it("forces reconcile when active campaigns exceed the new cap (FREE 1, has 3)", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER);
    db.campaign.count.mockResolvedValue(3);

    const status = await getReconcileStatus("u1", asDb(db));
    expect(status).toMatchObject({
      needsReconcile: true,
      plan: "FREE",
      campaignLimit: 1,
      activeCount: 3,
      mustArchive: 2,
    });
    await expect(needsDowngradeReconcile("u1", asDb(db))).resolves.toBe(true);
  });

  it("does NOT force reconcile exactly AT the cap (PRO 3, has 3) — boundary", async () => {
    db.user.findUnique.mockResolvedValue(PRO_USER);
    db.campaign.count.mockResolvedValue(3);

    const status = await getReconcileStatus("u1", asDb(db));
    expect(status?.needsReconcile).toBe(false);
    expect(status?.mustArchive).toBe(0);
  });

  it("does NOT force reconcile under the cap (MAX 7, has 5)", async () => {
    db.user.findUnique.mockResolvedValue(MAX_USER);
    db.campaign.count.mockResolvedValue(5);
    await expect(needsDowngradeReconcile("u1", asDb(db))).resolves.toBe(false);
  });

  it("never reconcile-gates ADMIN (unlimited)", async () => {
    db.user.findUnique.mockResolvedValue(ADMIN_USER);
    db.campaign.count.mockResolvedValue(999);
    const status = await getReconcileStatus("u1", asDb(db));
    expect(status?.needsReconcile).toBe(false);
    expect(status?.campaignLimit).toBe(Infinity);
  });

  it("treats an active trial as MAX (no reconcile up to 7)", async () => {
    db.user.findUnique.mockResolvedValue({
      plan: "FREE",
      trialEndsAt: new Date(Date.now() + 60_000),
    });
    db.campaign.count.mockResolvedValue(7);
    await expect(needsDowngradeReconcile("u1", asDb(db))).resolves.toBe(false);
  });

  it("returns null for a missing user", async () => {
    db.user.findUnique.mockResolvedValue(null);
    expect(await getReconcileStatus("nope", asDb(db))).toBeNull();
  });
});

describe("reconcileDowngrade — keep N, archive the rest", () => {
  let db: MockDb;
  beforeEach(() => {
    db = makeDb();
  });

  it("archives every active campaign NOT kept, with reason DOWNGRADE", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.findMany.mockResolvedValue([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
    ]);
    db.campaign.updateMany.mockResolvedValue({ count: 2 });

    const result = await reconcileDowngrade("u1", ["c1"], asDb(db));
    expect(result).toEqual({ ok: true, archivedCount: 2, keptCount: 1 });

    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c2", "c3"] }, userId: "u1", archivedAt: null },
      data: {
        archivedAt: expect.any(Date),
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
      },
    });
  });

  it("rejects keeping MORE than the plan cap", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    const result = await reconcileDowngrade("u1", ["c1", "c2"], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/at most 1 campaign/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a keep id that is not one of the user's active campaigns", async () => {
    db.user.findUnique.mockResolvedValue(PRO_USER); // cap 3
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const result = await reconcileDowngrade("u1", ["c1", "ghost"], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/invalid or already archived/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("dedups a duplicated keep id before the cap check", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    // ["c1","c1"] dedups to ["c1"] (1 ≤ cap 1) and archives c2.
    const result = await reconcileDowngrade("u1", ["c1", "c1"], asDb(db));
    expect(result).toEqual({ ok: true, archivedCount: 1, keptCount: 1 });
  });

  it("archives nothing when already at/under the cap (idempotent)", async () => {
    db.user.findUnique.mockResolvedValue(PRO_USER); // cap 3
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const result = await reconcileDowngrade("u1", ["c1", "c2"], asDb(db));
    expect(result).toEqual({ ok: true, archivedCount: 0, keptCount: 2 });
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });
});

describe("archiveCampaign / restoreCampaign", () => {
  let db: MockDb;
  beforeEach(() => {
    db = makeDb();
  });

  it("manual archive stamps reason MANUAL and only the user's active row", async () => {
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    const r = await archiveCampaign("u1", "c1", undefined, asDb(db));
    expect(r.ok).toBe(true);
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: "c1", userId: "u1", archivedAt: null },
      data: { archivedAt: expect.any(Date), archiveReason: ARCHIVE_REASON.MANUAL },
    });
  });

  it("restore refuses when already at the plan cap", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.count.mockResolvedValue(1); // already at cap
    const r = await restoreCampaign("u1", "c2", asDb(db));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/plan limit/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("restore un-archives when there's headroom", async () => {
    db.user.findUnique.mockResolvedValue(MAX_USER); // cap 7
    db.campaign.count.mockResolvedValue(3);
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    const r = await restoreCampaign("u1", "c2", asDb(db));
    expect(r.ok).toBe(true);
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: "c2", userId: "u1", archivedAt: { not: null } },
      data: { archivedAt: null, archiveReason: null },
    });
  });
});

describe("restoreCampaignsOnUpgrade — re-upgrade auto-restore", () => {
  let db: MockDb;
  beforeEach(() => {
    db = makeDb();
  });

  it("restores DOWNGRADE-archived campaigns newest-first, up to headroom", async () => {
    db.user.findUnique.mockResolvedValue(MAX_USER); // cap 7
    db.campaign.count.mockResolvedValue(3); // headroom 4
    db.campaign.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    db.campaign.updateMany.mockResolvedValue({ count: 2 });

    const r = await restoreCampaignsOnUpgrade("u1", asDb(db));
    expect(r.restoredCount).toBe(2);
    expect(r.restoredIds).toEqual(["a", "b"]);

    // Only DOWNGRADE archives, newest archived first, capped at headroom.
    expect(db.campaign.findMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        archivedAt: { not: null },
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
      },
      orderBy: { archivedAt: "desc" },
      select: { id: true },
      take: 4,
    });
  });

  it("is a no-op when there is no headroom (active == cap)", async () => {
    db.user.findUnique.mockResolvedValue(PRO_USER); // cap 3
    db.campaign.count.mockResolvedValue(3); // headroom 0
    const r = await restoreCampaignsOnUpgrade("u1", asDb(db));
    expect(r).toEqual({ restoredCount: 0, restoredIds: [] });
    expect(db.campaign.findMany).not.toHaveBeenCalled();
  });

  it("is a no-op when nothing was DOWNGRADE-archived", async () => {
    db.user.findUnique.mockResolvedValue(MAX_USER);
    db.campaign.count.mockResolvedValue(1);
    db.campaign.findMany.mockResolvedValue([]); // no downgrade archives
    const r = await restoreCampaignsOnUpgrade("u1", asDb(db));
    expect(r).toEqual({ restoredCount: 0, restoredIds: [] });
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });
});

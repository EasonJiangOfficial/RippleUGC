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
  healMisarchivedJoinedCampaigns,
  needsDowngradeReconcile,
  reconcileDowngrade,
  restoreCampaign,
  restoreCampaignsOnUpgrade,
  RESTORE_NAME_TAKEN_MESSAGE,
} from "@/lib/campaign-archive";
import { DEAL_NAME_TAKEN_MESSAGE } from "@/lib/org/member-deal-edit";

// A mock Prisma surface — only the methods campaign-archive touches.
// Includes `driveWatchFolder` + `$transaction` so the archive paths (which now
// pause drive-watch folders atomically) exercise the real code. `$transaction`
// runs the callback synchronously against the same mock client.
function makeDb() {
  const client = {
    user: { findUnique: vi.fn() },
    campaign: {
      count: vi.fn(),
      findMany: vi.fn(),
      // Default {count:0} so the joined-campaign self-heal (getReconcileStatus)
      // and any incidental updateMany don't throw when a test doesn't stub it.
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      // Default target = the user's OWN, non-retired archived campaign, so
      // restoreCampaign's target lookup resolves for tests that don't stub it.
      findFirst: vi
        .fn()
        .mockResolvedValue({ archiveReason: null, masterCampaignId: null }),
    },
    driveWatchFolder: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(client)),
  };
  return client;
}

type MockDb = ReturnType<typeof makeDb>;
// The service's ArchiveDb is a structural subset of PrismaClient; the mock
// satisfies it at runtime. Cast through unknown for the test only.
const asDb = (db: MockDb) => db as unknown as Parameters<typeof getActiveCampaignCount>[1];

const FREE_USER = { plan: "FREE", trialEndsAt: null };
const PRO_USER = { plan: "PRO", trialEndsAt: null };
const MAX_USER = { plan: "MAX", trialEndsAt: null };
/** LITE — a sold tier with, since 2026-08-08, no campaign cap at all. */
const LITE_USER = { plan: "LITE", trialEndsAt: null };
const ADMIN_USER = { plan: "ADMIN", trialEndsAt: null };

describe("getActiveCampaignCount", () => {
  it("counts only non-archived campaigns (archivedAt: null)", async () => {
    const db = makeDb();
    db.campaign.count.mockResolvedValue(2);
    const n = await getActiveCampaignCount("u1", asDb(db));
    expect(n).toBe(2);
    // Own campaigns only — joined replicas (masterCampaignId set) never count,
    // and the org's ROOT program row (brandId === userId) is excluded too.
    expect(db.campaign.count).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        archivedAt: null,
        masterCampaignId: null,
        AND: [
          { NOT: { isMaster: true, isJoinable: true } },
          { OR: [
            { brandId: null },
            { brandId: { not: "u1" }, brand: { orgType: { not: "COMMUNITY" } } },
          ] },
        ],
      },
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

  it("never reconcile-gates a real full admin whose stored creator plan is LITE", async () => {
    db.user.findUnique.mockResolvedValue({
      plan: "LITE",
      adminRole: "ADMIN",
      trialEndsAt: new Date("2020-01-01T00:00:00Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    db.campaign.count.mockResolvedValue(999);

    const status = await getReconcileStatus("u1", asDb(db));

    expect(status?.needsReconcile).toBe(false);
    expect(status?.plan).toBe("MAX");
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
    // Over cap (2 active > 1) so the over-cap gate passes; the keep-too-many
    // check is what rejects here.
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const result = await reconcileDowngrade("u1", ["c1", "c2"], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/at most 1 UGC deal/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a keep id that is not one of the user's active campaigns", async () => {
    // ⬅️ 2026-08-08: PRO's campaign cap became `Infinity` (a NORMAL campaign is
    // API posting and costs Ripple $0, so there is nothing to ration), which
    // means a PRO user can never be over cap and this branch is unreachable for
    // them. Re-pointed at FREE — the lapsed-trial terminal state, which still
    // has a cap of 1 and is now the ONLY tier a downgrade can strand.
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    // 4 active > cap 1 so the over-cap gate passes; "ghost" is then rejected as
    // not one of the user's active campaigns.
    db.campaign.findMany.mockResolvedValue([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
      { id: "c4" },
    ]);
    // ONE real id + one ghost: the count matches the cap of 1 only after the
    // ghost is rejected, which is precisely the ordering under test — the
    // membership check must run before the count check.
    const result = await reconcileDowngrade("u1", ["ghost"], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/invalid or already archived/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("dedups a duplicated keep id before the cap check", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    // ["c1","c1"] dedups to ["c1"] (== cap 1) and archives c2. (2 active > cap 1
    // so reconcile is legitimately needed.)
    const result = await reconcileDowngrade("u1", ["c1", "c1"], asDb(db));
    expect(result).toEqual({ ok: true, archivedCount: 1, keptCount: 1 });
  });

  it("rejects (no-op) when the user is NOT over the cap — nothing to reconcile", async () => {
    // 2 active on PRO (cap 3): under cap, so reconcile must NOT archive and must
    // NOT stamp DOWNGRADE. Any signed-in user could otherwise self-archive.
    db.user.findUnique.mockResolvedValue(PRO_USER); // cap 3
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const result = await reconcileDowngrade("u1", ["c1", "c2"], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/nothing to reconcile/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
    expect(db.driveWatchFolder.updateMany).not.toHaveBeenCalled();
  });

  it("rejects (no-op) exactly AT the cap (boundary, not over)", async () => {
    db.user.findUnique.mockResolvedValue(PRO_USER); // cap 3
    db.campaign.findMany.mockResolvedValue([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
    ]);
    const result = await reconcileDowngrade(
      "u1",
      ["c1", "c2", "c3"],
      asDb(db),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/nothing to reconcile/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("never archives for ADMIN/unlimited (no cap to be over)", async () => {
    db.user.findUnique.mockResolvedValue(ADMIN_USER); // unlimited
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const result = await reconcileDowngrade("u1", ["c1"], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/nothing to reconcile/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("rejects over-archiving: empty keepIds while over cap (must keep the cap)", async () => {
    // 3 active on FREE (cap 1): reconcile is needed, but keepIds=[] would
    // archive ALL 3 — more than the downgrade requires (must keep 1). Reject.
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.findMany.mockResolvedValue([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
    ]);
    const result = await reconcileDowngrade("u1", [], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/must keep 1 UGC deal/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
    expect(db.driveWatchFolder.updateMany).not.toHaveBeenCalled();
  });

  it("rejects over-archiving: keeping fewer than the cap while over cap", async () => {
    // ⬅️ Re-pointed from PRO (cap 3) to FREE (cap 1) for the same reason as
    // above: the sold tiers have no campaign cap since 2026-08-08, so only FREE
    // can be over one. Keeping ZERO would archive all 5, but the downgrade only
    // requires archiving 4 (5 → 1).
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.findMany.mockResolvedValue([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
      { id: "c4" },
      { id: "c5" },
    ]);
    const result = await reconcileDowngrade("u1", [], asDb(db));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/must keep 1 UGC deal/i);
    expect(db.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("⬅️ RE-INVERTED 2026-09-02, RESTORED 2026-10-21 — LITE can be forced to reconcile; PRO, MAX and ADMIN cannot", () => {
    // This assertion was added on 2026-08-08 in the opposite form ("A SOLD TIER
    // CAN NEVER BE OVER CAP"), with the warning that if a sold tier ever
    // regained a finite cap, "a downgrade starts silently archiving live
    // customers' campaigns again". The owner regained two of them on 2026-09-02
    // (LITE 3, PRO 5), so the warning is now the SPEC — and the reason it is
    // safe is the half the old note could not state: nothing is archived
    // SILENTLY. `needsReconcile` only routes the creator to the /reconcile
    // chooser, where THEY pick what to keep; the rest are soft-archived with
    // every post and video intact and auto-restored on upgrade.
    return (async () => {
      // SPEC CHANGE 2026-10-21 (owner: "Old plans exactly"): the pre-V2 caps
      // are back — PRO 3, MAX 10. LITE keeps 3 for its existing subscribers.
      // SPEC CHANGE 2026-10-21, second half (owner: existing deals STAY; only a
      // NEW deal past the cap is refused; review m2): PRO and MAX report their
      // cap but are never sent to the chooser, the same answer getPlanStatus
      // gives the ReconcileGate.
      // 2026-10-23 ruling: a new Lite subscriber holds 1 deal; a legacy-flagged
      // one keeps 3 and is still the chooser's (LITE keeps /reconcile).
      for (const [user, cap, forced] of [
        [LITE_USER, 1, true],
        [{ ...LITE_USER, liteLegacyLimits: true }, 3, true],
        [PRO_USER, 3, false],
        [MAX_USER, 10, false],
      ] as const) {
        const d = makeDb();
        d.user.findUnique.mockResolvedValue(user);
        d.campaign.count.mockResolvedValue(50);
        const status = await getReconcileStatus("u1", asDb(d));
        expect(status).not.toBeNull();
        expect(status!.campaignLimit).toBe(cap);
        expect(status!.needsReconcile).toBe(forced);
        expect(status!.mustArchive).toBe(forced ? 50 - cap : 0);
        expect(status!.activeCount).toBe(50);
        // ⛔ READING THE STATUS ARCHIVES NOTHING. The creator has not chosen
        // yet. (It DOES run `healMisarchivedJoinedCampaigns`, whose updateMany
        // un-archives — `archivedAt: null` — so the assertion is on the write
        // that would ARCHIVE, i.e. one that stamps a real Date.)
        for (const [args] of d.campaign.updateMany.mock.calls) {
          expect(args.data.archivedAt).not.toBeInstanceOf(Date);
        }
      }

      // A full admin is the only uncapped account left (campaignCapFor rule).
      const d = makeDb();
      d.user.findUnique.mockResolvedValue({ ...MAX_USER, adminRole: "ADMIN" });
      d.campaign.count.mockResolvedValue(50);
      const status = await getReconcileStatus("u1", asDb(d));
      expect(status!.campaignLimit).toBe(Infinity);
      expect(status!.needsReconcile).toBe(false);
      expect(status!.mustArchive).toBe(0);
      expect(status!.activeCount).toBe(50);
    })();
  });

  it("pauses the drive-watch folders of every archived campaign (in the tx)", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.findMany.mockResolvedValue([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
    ]);
    db.campaign.updateMany.mockResolvedValue({ count: 2 });

    await reconcileDowngrade("u1", ["c1"], asDb(db));

    // Archive + folder-pause run inside one $transaction.
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    // Only the archived campaigns' active folders are paused.
    expect(db.driveWatchFolder.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", campaignId: { in: ["c2", "c3"] }, isActive: true },
      data: { isActive: false },
    });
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

  it("archiving a campaign pauses its drive-watch folder (in the tx)", async () => {
    db.campaign.updateMany.mockResolvedValue({ count: 1 });
    await archiveCampaign("u1", "c1", undefined, asDb(db));
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.driveWatchFolder.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", campaignId: { in: ["c1"] }, isActive: true },
      data: { isActive: false },
    });
  });

  it("does NOT pause folders when the archive was a no-op (already archived / not the user's)", async () => {
    db.campaign.updateMany.mockResolvedValue({ count: 0 });
    const r = await archiveCampaign("u1", "c1", undefined, asDb(db));
    expect(r.ok).toBe(false);
    expect(db.driveWatchFolder.updateMany).not.toHaveBeenCalled();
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

// The production branch: a REAL client (it has `$connect`) makes restoreCampaign
// open its own transaction and take the deal-cap lock inside it.
describe("restoreCampaign on a real client", () => {
  function realClient() {
    const db = makeDb();
    const order: string[] = [];
    const client = Object.assign(db, {
      $connect: vi.fn(),
      $executeRaw: vi.fn(async (sql: { values?: unknown[] }) => {
        order.push(`lock:${(sql.values ?? []).join(",")}`);
        return 1;
      }),
    });
    db.campaign.count.mockImplementation(async () => {
      order.push("count");
      return 1;
    });
    return { client, order };
  }

  it("takes the student's deal-cap lock before it counts (the D3 race)", async () => {
    const { client, order } = realClient();
    client.user.findUnique.mockResolvedValue(MAX_USER);
    client.campaign.updateMany.mockResolvedValue({ count: 1 });

    const r = await restoreCampaign("u1", "c2", asDb(client));

    expect(r.ok).toBe(true);
    expect(client.$transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["lock:deal-create:u1", "count"]);
  });

  it("an active deal with the same name is a refusal with a message (409), not a throw (500)", async () => {
    const { client } = realClient();
    client.user.findUnique.mockResolvedValue(MAX_USER);
    client.campaign.updateMany.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );

    const r = await restoreCampaign("u1", "c2", asDb(client));

    expect(r).toEqual({ ok: false, error: RESTORE_NAME_TAKEN_MESSAGE });
    expect(RESTORE_NAME_TAKEN_MESSAGE).toBe(DEAL_NAME_TAKEN_MESSAGE);
  });

  it("any other error still throws", async () => {
    const { client } = realClient();
    client.user.findUnique.mockResolvedValue(MAX_USER);
    client.campaign.updateMany.mockRejectedValue(new Error("db down"));
    await expect(restoreCampaign("u1", "c2", asDb(client))).rejects.toThrow("db down");
  });
});

describe("joined brand/community program replicas are cap-exempt", () => {
  let db: MockDb;
  beforeEach(() => {
    db = makeDb();
  });

  it("reconcileDowngrade only loads/archives OWN campaigns (masterCampaignId null)", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    // The DB returns only own campaigns because the WHERE excludes replicas —
    // assert we asked for own-only so a joined program can never be archived.
    db.campaign.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    db.campaign.updateMany.mockResolvedValue({ count: 1 });

    await reconcileDowngrade("u1", ["c1"], asDb(db));

    expect(db.campaign.findMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        archivedAt: null,
        masterCampaignId: null,
        AND: [
          { NOT: { isMaster: true, isJoinable: true } },
          { OR: [
            { brandId: null },
            { brandId: { not: "u1" }, brand: { orgType: { not: "COMMUNITY" } } },
          ] },
        ],
      },
      select: { id: true },
    });
  });

  it("healMisarchivedJoinedCampaigns un-archives DOWNGRADE-archived joined replicas", async () => {
    db.campaign.updateMany.mockResolvedValue({ count: 3 });
    const restored = await healMisarchivedJoinedCampaigns("u1", asDb(db));
    expect(restored).toBe(3);
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        archivedAt: { not: null },
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
        OR: [
          { masterCampaignId: { not: null } },
          { brand: { orgType: "COMMUNITY" } },
          { isMaster: true, isJoinable: true },
        ],
      },
      data: { archivedAt: null, archiveReason: null },
    });
  });

  it("heal is best-effort — swallows a DB error and returns 0", async () => {
    db.campaign.updateMany.mockRejectedValue(new Error("db down"));
    await expect(
      healMisarchivedJoinedCampaigns("u1", asDb(db)),
    ).resolves.toBe(0);
  });

  it("restoreCampaign allows a joined replica even AT the plan cap", async () => {
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.count.mockResolvedValue(1); // already at cap
    // Target is a joined replica (masterCampaignId set) → cap check skipped.
    db.campaign.findFirst.mockResolvedValue({
      archiveReason: ARCHIVE_REASON.DOWNGRADE,
      masterCampaignId: "master-1",
    });
    db.campaign.updateMany.mockResolvedValue({ count: 1 });

    const r = await restoreCampaign("u1", "replica-1", asDb(db));
    expect(r.ok).toBe(true);
    expect(db.campaign.updateMany).toHaveBeenCalled();
  });
});

describe("restoreCampaignsOnUpgrade — re-upgrade auto-restore", () => {
  let db: MockDb;
  beforeEach(() => {
    db = makeDb();
  });

  it("restores DOWNGRADE-archived campaigns newest-first, up to headroom", async () => {
    // ⬅️ Re-pointed from MAX (cap 10, headroom 7) to FREE. MAX is now unlimited,
    // and the unlimited path takes a DIFFERENT branch — no `take`, restore
    // everything — which is asserted separately below. This test is about the
    // BOUNDED branch, which now only FREE reaches.
    db.user.findUnique.mockResolvedValue({ ...FREE_USER });
    db.campaign.count.mockResolvedValue(0); // cap 1, headroom 1
    db.campaign.findMany.mockResolvedValue([{ id: "a" }]);
    db.campaign.updateMany.mockResolvedValue({ count: 1 });

    const r = await restoreCampaignsOnUpgrade("u1", asDb(db));
    expect(r.restoredCount).toBe(1);
    expect(r.restoredIds).toEqual(["a"]);

    // Only OWN DOWNGRADE archives, newest archived first, capped at headroom.
    expect(db.campaign.findMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        archivedAt: { not: null },
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
        masterCampaignId: null,
      },
      orderBy: { archivedAt: "desc" },
      select: { id: true },
      take: 1,
    });
  });

  it("⛳ an UNLIMITED tier restores EVERYTHING, with no `take` at all", async () => {
    // ⬅️ ADDED 2026-08-08, RE-POINTED PRO → MAX on 2026-09-02. Every sold tier
    // was `Infinity` when this was written; PRO is capped at 5 now, so MAX is
    // the unlimited tier that exercises this branch. It is the happy ending of
    // the whole feature: a creator who had to archive deals on a downgrade gets
    // ALL of them back on upgrading to MAX, not "up to 3".
    // ⬅️ RE-POINTED MAX → full ADMIN on 2026-10-21: MAX is capped at 10 again,
    // so a full admin is the only unlimited account that exercises this branch.
    db.user.findUnique.mockResolvedValue({ ...MAX_USER, adminRole: "ADMIN" });
    db.campaign.count.mockResolvedValue(40);
    db.campaign.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);
    db.campaign.updateMany.mockResolvedValue({ count: 3 });

    const r = await restoreCampaignsOnUpgrade("u1", asDb(db));
    expect(r.restoredCount).toBe(3);
    const args = db.campaign.findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args).not.toHaveProperty("take");
  });

  it("is a no-op when there is no headroom (active == cap)", async () => {
    // ⬅️ Re-pointed from PRO to FREE — see the describe above. Only a capped
    // tier can run out of headroom, and FREE is the only capped tier left.
    db.user.findUnique.mockResolvedValue(FREE_USER); // cap 1
    db.campaign.count.mockResolvedValue(1); // headroom 0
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

  it("returns the actual write count (not candidate count) so a lost race reports 0", async () => {
    db.user.findUnique.mockResolvedValue(MAX_USER); // cap 7
    db.campaign.count.mockResolvedValue(5); // headroom 2
    db.campaign.findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    // A concurrent call already restored these rows; updateMany matches 0.
    db.campaign.updateMany.mockResolvedValue({ count: 0 });
    const r = await restoreCampaignsOnUpgrade("u1", asDb(db));
    expect(r).toEqual({ restoredCount: 0, restoredIds: [] });
  });
});

/**
 * Concurrency: two (or more) Stripe activations can call
 * restoreCampaignsOnUpgrade for the SAME user at the same time. Without the
 * advisory-lock + recheck-inside-lock, each reads the same stale headroom and
 * restores against it, over-restoring past the new plan cap.
 *
 * This builds a realistic transactional in-memory DB:
 *   - `$transaction(fn)` serializes callbacks via a mutex (the advisory-lock
 *     semantics: per-user restores queue behind one another);
 *   - `campaign.count` reads the LIVE active count from the shared store;
 *   - `campaign.findMany` returns DOWNGRADE-archived rows, newest first,
 *     respecting `take`;
 *   - `campaign.updateMany` mutates the shared store (un-archives).
 *
 * The invariant under test: across any number of concurrent restores, the
 * active campaign count never exceeds the plan cap.
 */
describe("restoreCampaignsOnUpgrade — concurrency never over-restores", () => {
  interface Row {
    id: string;
    archivedAt: Date | null;
    archiveReason: string | null;
    userId: string;
  }

  function makeTxDb(
    initial: Row[],
    plan: { plan: string; trialEndsAt: null; adminRole?: string },
  ) {
    // Shared mutable store — every tx operates on the SAME array.
    const store: Row[] = initial.map((r) => ({ ...r }));

    // A simple promise-chain mutex so $transaction callbacks run one-at-a-time,
    // exactly like a per-user advisory lock held for the transaction's span.
    let tail: Promise<unknown> = Promise.resolve();

    const activeCount = () => store.filter((r) => r.archivedAt === null).length;

    const client = {
      user: {
        findUnique: vi.fn(async () => plan),
      },
      campaign: {
        count: vi.fn(async ({ where }: { where: { archivedAt: null } }) => {
          // Only the active (archivedAt: null) count is ever requested here.
          expect(where.archivedAt).toBeNull();
          return activeCount();
        }),
        findMany: vi.fn(
          async ({ take }: { take?: number }) => {
            const archived = store
              .filter(
                (r) =>
                  r.archivedAt !== null && r.archiveReason === "DOWNGRADE",
              )
              // newest archived first
              .sort(
                (a, b) =>
                  (b.archivedAt as Date).getTime() -
                  (a.archivedAt as Date).getTime(),
              )
              .map((r) => ({ id: r.id }));
            return take === undefined ? archived : archived.slice(0, take);
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
          }: {
            where: { id: { in: string[] }; archiveReason?: string };
          }) => {
            const ids = new Set(where.id.in);
            let count = 0;
            for (const r of store) {
              if (
                ids.has(r.id) &&
                r.archivedAt !== null &&
                r.archiveReason === "DOWNGRADE"
              ) {
                r.archivedAt = null;
                r.archiveReason = null;
                count++;
              }
            }
            return { count };
          },
        ),
      },
      // $executeRaw is the advisory-lock acquire — no-op here; the mutex on
      // $transaction provides the actual serialization.
      $executeRaw: vi.fn(async () => 1),
      // Serialize callbacks: each waits for the previous to finish.
      $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => {
        const run = tail.then(() => fn(client));
        // Swallow rejections on the tail so one failure doesn't poison the chain.
        tail = run.catch(() => undefined);
        return run;
      }),
    };

    return { client, store, activeCount };
  }

  it("two concurrent restores on a CAPPED tier never exceed the cap", async () => {
    // ⬅️ Re-pointed from PRO to FREE on 2026-08-08: PRO's campaign cap is now
    // `Infinity`, so the serialization this test exists to prove would have
    // nothing to bound and the assertion would have become vacuous. FREE (cap 1)
    // is the only capped tier left, and the CONCURRENCY property is unchanged.
    // 0 active + 4 DOWNGRADE-archived. Headroom on FREE = 1 - 0 = 1.
    const initial: Row[] = [
      { id: "a1", archivedAt: new Date("2026-01-04"), archiveReason: "DOWNGRADE", userId: "u1" },
      { id: "a2", archivedAt: new Date("2026-01-03"), archiveReason: "DOWNGRADE", userId: "u1" },
      { id: "a3", archivedAt: new Date("2026-01-02"), archiveReason: "DOWNGRADE", userId: "u1" },
      { id: "a4", archivedAt: new Date("2026-01-01"), archiveReason: "DOWNGRADE", userId: "u1" },
    ];
    const { client, activeCount } = makeTxDb(initial, {
      plan: "FREE",
      trialEndsAt: null,
    });
    const db = asDb(client as unknown as MockDb);

    // Fire both at once.
    const [r1, r2] = await Promise.all([
      restoreCampaignsOnUpgrade("u1", db),
      restoreCampaignsOnUpgrade("u1", db),
    ]);

    // Combined restores fill exactly the headroom (1) — never more.
    const totalRestored = r1.restoredCount + r2.restoredCount;
    expect(totalRestored).toBe(1);
    // Active count = 0 original + 1 restored = 1 = the FREE cap. Not 4.
    expect(activeCount()).toBe(1);
    expect(activeCount()).toBeLessThanOrEqual(1);
    // No campaign id is restored twice across the two calls.
    const allIds = [...r1.restoredIds, ...r2.restoredIds];
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("⛳ many concurrent restores on an UNLIMITED tier restore EVERYTHING, exactly once each", async () => {
    // ⬅️ INVERTED 2026-08-08. This asserted that five concurrent restores stop
    // at MAX's cap of 10. MAX has no campaign cap any more, so the bound is
    // gone — but the OTHER property the serialization provides is not, and it
    // is the one that would corrupt data: no campaign may be restored TWICE by
    // two racing calls. That is what is pinned now, and it is strictly the
    // harder half.
    const initial: Row[] = [
      { id: "act1", archivedAt: null, archiveReason: null, userId: "u1" },
      { id: "act2", archivedAt: null, archiveReason: null, userId: "u1" },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `arch${i}`,
        archivedAt: new Date(2026, 0, i + 1),
        archiveReason: "DOWNGRADE",
        userId: "u1",
      })),
    ];
    // ⬅️ 2026-10-21: MAX is capped at 10 again; a full admin is unlimited.
    const { client, activeCount } = makeTxDb(initial, {
      plan: "MAX",
      adminRole: "ADMIN",
      trialEndsAt: null,
    });
    const db = asDb(client as unknown as MockDb);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => restoreCampaignsOnUpgrade("u1", db)),
    );

    const totalRestored = results.reduce((s, r) => s + r.restoredCount, 0);
    expect(totalRestored).toBe(10); // ALL of them — no cap to stop at
    expect(activeCount()).toBe(12); // 2 already active + 10 restored
    // …and NOT ONE of them twice, which is what the advisory lock is for.
    const allIds = results.flatMap((r) => r.restoredIds);
    expect(new Set(allIds).size).toBe(allIds.length);
  });
});

/**
 * Finding 1 (task #75 fix-round 1): the org's ROOT program campaign
 * (userId === brandId) must be excluded from BOTH the active count and the
 * downgrade archive set — exactly as it is already excluded from the reconcile
 * chooser DISPLAY. If count/archive and display drift, a routine creator
 * downgrade on an `isCreatorEnabled` brand owner would ALWAYS archive the org's
 * live program (it can never be a keep-candidate → never in keepIds → always in
 * `toArchive`), soft-archiving it with a DOWNGRADE stamp and pausing its
 * drive-watch folders (which are NOT auto-reactivated on re-upgrade).
 *
 * The mock here INTERPRETS the real WHERE clause produced by
 * `ownActiveCampaignWhere` against a seeded table (rather than returning a
 * hand-filtered array), so deleting the org-root exclusion term from the source
 * flips these tests RED — the mutation smoke the fix-round rail requires.
 */
describe("ownActiveCampaignWhere — org-root brand program excluded from count + archive (Finding 1)", () => {
  interface Row {
    id: string;
    userId: string;
    brandId: string | null;
    masterCampaignId: string | null;
    archivedAt: Date | null;
    isMaster?: boolean;
    isJoinable?: boolean;
    brand?: { orgType: string } | null;
  }

  interface OwnWhere {
    userId: string;
    archivedAt?: unknown;
    masterCampaignId?: unknown;
    AND?: [
      { NOT: { isMaster: boolean; isJoinable: boolean } },
      { OR: [{ brandId: null }, { brandId: { not: string }; brand: { orgType: { not: string } } }] },
    ];
  }

  // Faithfully evaluate the ACTUAL where clause. Reads the NOT.OR terms
  // generically so removing `{ brandId: userId }` from the source stops
  // excluding the org-root row here → the assertions below go RED.
  function matchesWhere(row: Row, where: OwnWhere): boolean {
    if (row.userId !== where.userId) return false;
    if (where.archivedAt === null && row.archivedAt !== null) return false;
    if (where.masterCampaignId === null && row.masterCampaignId !== null) {
      return false;
    }
    if (!where.AND) return true;
    if (row.isMaster === where.AND[0].NOT.isMaster && row.isJoinable === where.AND[0].NOT.isJoinable) return false;
    const [nullBranch, foreignBranch] = where.AND[1].OR;
    if (row.brandId === nullBranch.brandId) return true;
    if (row.brandId === foreignBranch.brandId.not || row.brand?.orgType === foreignBranch.brand.orgType.not) return false;
    return true;
  }

  const BRAND_OWNER = "brand-1";
  function seededTable(): Row[] {
    // An isCreatorEnabled brand owner: two personal creator campaigns
    // (brandId null) + the org's ROOT program row (brandId === userId).
    return [
      { id: "personal-1", userId: BRAND_OWNER, brandId: null, masterCampaignId: null, archivedAt: null },
      { id: "personal-2", userId: BRAND_OWNER, brandId: null, masterCampaignId: null, archivedAt: null },
      { id: "org-root", userId: BRAND_OWNER, brandId: BRAND_OWNER, masterCampaignId: null, archivedAt: null },
    ];
  }

  function makeWhereDb(table: Row[]) {
    const store = table.map((r) => ({ ...r }));
    const client = {
      user: { findUnique: vi.fn().mockResolvedValue(FREE_USER) }, // cap 1
      campaign: {
        count: vi.fn(async (args: { where: OwnWhere }) =>
          store.filter((r) => matchesWhere(r, args.where)).length,
        ),
        findMany: vi.fn(async (args: { where: OwnWhere; select?: unknown }) =>
          store
            .filter((r) => matchesWhere(r, args.where))
            .map((r) => ({ id: r.id })),
        ),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn(),
      },
      driveWatchFolder: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(client)),
    };
    return client;
  }

  it("(a) getActiveCampaignCount does NOT count the org-root program row", async () => {
    const db = makeWhereDb(seededTable());
    const n = await getActiveCampaignCount(
      BRAND_OWNER,
      asDb(db as unknown as MockDb),
    );
    // 2 own creator campaigns; the org-root row (brandId === userId) is excluded.
    expect(n).toBe(2);
  });

  it("(b) reconcileDowngrade does NOT archive or pause the org-root program on a forced downgrade", async () => {
    const db = makeWhereDb(seededTable());
    // 2 own active on FREE (cap 1) → over cap → reconcile is genuinely required.
    db.campaign.updateMany.mockResolvedValue({ count: 1 });

    const result = await reconcileDowngrade(
      BRAND_OWNER,
      ["personal-1"],
      asDb(db as unknown as MockDb),
    );
    expect(result).toEqual({ ok: true, archivedCount: 1, keptCount: 1 });

    // Only personal-2 is archived — the org-root program is NEVER in the set.
    expect(db.campaign.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["personal-2"] },
        userId: BRAND_OWNER,
        archivedAt: null,
      },
      data: {
        archivedAt: expect.any(Date),
        archiveReason: ARCHIVE_REASON.DOWNGRADE,
      },
    });
    const archivedIds = (
      db.campaign.updateMany.mock.calls[0][0] as {
        where: { id: { in: string[] } };
      }
    ).where.id.in;
    expect(archivedIds).not.toContain("org-root");

    // And the org-root's drive-watch folders are NOT paused.
    expect(db.driveWatchFolder.updateMany).toHaveBeenCalledWith({
      where: {
        userId: BRAND_OWNER,
        campaignId: { in: ["personal-2"] },
        isActive: true,
      },
      data: { isActive: false },
    });
    const pausedIds = (
      db.driveWatchFolder.updateMany.mock.calls[0][0] as {
        where: { campaignId: { in: string[] } };
      }
    ).where.campaignId.in;
    expect(pausedIds).not.toContain("org-root");
  });
});

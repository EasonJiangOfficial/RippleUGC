import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { creatorLifecycleLockKey } from "@/lib/creator-lifecycle-lock";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// (J5-1) The reassign now routes departing-community removal through the SHARED
// forceDeclineMemberApplications + post-commit notifyApplicationDecision. The
// real forced-decline helper runs against the tx surface below (so we exercise
// its actual decline logic); only the notify sink is mocked to assert dispatch.
const notifyDecisionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/opportunities/notifications", () => ({
  notifyApplicationDecision: (...a: unknown[]) => notifyDecisionMock(...a),
}));

const userFindUniqueMock = vi.hoisted(() => vi.fn());
const userFindFirstMock = vi.hoisted(() => vi.fn());
const txMock = vi.hoisted(() => ({
  // (J8-1) `findUnique` is the in-tx re-read of the creator's CURRENT brandId
  // (under the lifecycle lock) that recomputes orgChanged per attempt. (J9-c) the
  // brand flip is now an `updateMany` eligibility CAS (roster membership
  // role:"CREATOR"), NOT `update` — count===0 means a concurrent downgrade slipped
  // the creator off the roster → rollback → 409.
  user: { update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
  // (J6) `findMany` resolves the FULL set of departing COMMUNITY memberships the
  // reassign must lock+decline (the delete set), replacing J5-1's app-scoped scan.
  brandMembership: { upsert: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  vaAssignment: { deleteMany: vi.fn() },
  editorAssignment: { deleteMany: vi.fn() },
  // (S1 a/b/c + A3) org-move pool + campaign + warmup teardown surfaces.
  editTask: { findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  scheduledPost: { updateMany: vi.fn() },
  campaign: { updateMany: vi.fn() },
  vaWarmupTask: { updateMany: vi.fn(), deleteMany: vi.fn() },
  warmupTask: { deleteMany: vi.fn() },
  // (J5-1) Community Opportunities forced-decline surfaces: the openApps scan +
  // the shared helper's affected-apps read / re-read-under-lock / decline, plus
  // the raw lock SELECTs (community FOR SHARE, membership FOR UPDATE, opportunity
  // FOR UPDATE).
  communityOpportunityApplication: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  $queryRaw: vi.fn(),
  // (J8-1/2) the creator-lifecycle advisory lock issues one $executeRaw
  // (pg_advisory_xact_lock) as the tx's FIRST statement.
  $executeRaw: vi.fn(),
}));
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: typeof txMock) => Promise<void>) => fn(txMock)),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUniqueMock(...a),
      findFirst: (...a: unknown[]) => userFindFirstMock(...a),
    },
    $transaction: (fn: (tx: typeof txMock) => Promise<void>) =>
      transactionMock(fn),
  },
}));

import { PATCH } from "../route";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  userFindUniqueMock.mockResolvedValue({
    id: "creator-1",
    managedByVa: { id: "va-assignment-1" },
    role: "CREATOR",
    brandId: "brand-OLD",
  });
  userFindFirstMock.mockResolvedValue({ id: "brand-1" });
  // Teardown defaults: no open pool tasks, nothing to clear/cancel.
  txMock.editTask.findMany.mockResolvedValue([]);
  txMock.editTask.updateMany.mockResolvedValue({ count: 0 });
  txMock.editTask.deleteMany.mockResolvedValue({ count: 0 });
  txMock.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
  txMock.campaign.updateMany.mockResolvedValue({ count: 0 });
  txMock.vaWarmupTask.updateMany.mockResolvedValue({ count: 0 });
  txMock.vaWarmupTask.deleteMany.mockResolvedValue({ count: 0 });
  txMock.warmupTask.deleteMany.mockResolvedValue({ count: 0 });
  // (J6) Default: the creator has NO departing COMMUNITY memberships, so the
  // lock+decline loops are a no-op and every EXISTING teardown test is unchanged.
  txMock.brandMembership.findMany.mockResolvedValue([]);
  // (J5-1) Default: the creator holds NO open community applications, so the
  // forced-decline loop is a no-op and every EXISTING teardown test is unchanged.
  txMock.communityOpportunityApplication.findMany.mockResolvedValue([]);
  txMock.communityOpportunityApplication.findUnique.mockResolvedValue(null);
  txMock.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 1 });
  txMock.$queryRaw.mockResolvedValue([]);
  // (J8-1) The in-tx re-read defaults to the SAME brandId the pre-tx creator
  // default carries ("brand-OLD"), so orgChanged is unchanged for existing tests
  // (reassign brand-OLD → brand-1 is still a real move). Tests that seed a
  // different pre-tx brandId override this too.
  txMock.user.findUnique.mockResolvedValue({ brandId: "brand-OLD" });
  // (J9-c) The eligibility CAS matches the row by default (still ULTRA/CREATOR),
  // so the brand flip succeeds for every existing test. The downgrade test
  // overrides this to count 0.
  txMock.user.updateMany.mockResolvedValue({ count: 1 });
  // (J8-1/2) advisory lock: real Prisma resolves a row-count; the mock just needs
  // to be a spy that resolves so the FIRST-statement ordering can be asserted.
  txMock.$executeRaw.mockResolvedValue(1);
});

describe("PATCH /api/admin/ultra/creators/[id]/brand", () => {
  it("sets brandId and upserts BrandMembership", async () => {
    const req = new NextRequest(
      "http://localhost/api/admin/ultra/creators/creator-1/brand",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId: "brand-1" }),
      },
    );
    const res = await PATCH(req, { params: Promise.resolve({ id: "creator-1" }) });
    expect(res.status).toBe(200);
    // (J9-c) The brand flip is the eligibility CAS: updateMany scoped to roster
    // MEMBERSHIP + role:"CREATOR", not a bare update. (Spec Q17 deleted the
    // ULTRA plan this predicate used to spell literally.)
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "creator-1", ...MANAGED_CREATOR_WHERE, role: "CREATOR" },
      data: { brandId: "brand-1" },
    });
    expect(txMock.brandMembership.upsert).toHaveBeenCalled();
  });

  function makeReq(body: unknown) {
    return new NextRequest(
      "http://localhost/api/admin/ultra/creators/creator-1/brand",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
  }
  const ctx = { params: Promise.resolve({ id: "creator-1" }) };

  it("MOVING orgs deletes the OLD-org membership + all VA/editor links so the old-org VA loses control — round-4 [5.1]", async () => {
    // creator.brandId is "brand-OLD"; reassigning to "brand-1" is a real move.
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // Stale BrandMembership rows for any OTHER org are purged (collapsing the
    // resolveVaCreatorIds double-scope that kept the old-org VA seeing C).
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1", brandId: { not: "brand-1" } },
    });
    // The VaAssignment (creatorUserId @unique) is cleared — old VA loses the
    // creator AND the new org is unblocked to assign a fresh VA.
    expect(txMock.vaAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    expect(txMock.editorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    // The NEW membership is still established.
    expect(txMock.brandMembership.upsert).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "creator-1" } },
      create: { brandId: "brand-1", creatorId: "creator-1" },
      update: {},
    });

    // (S1 a/b) The creator's OPEN pool tasks under every org EXCEPT the new one
    // are torn down (EditTask.brandId doesn't self-heal on a move) so the OLD-org
    // editors can neither list nor Uber-ACCEPT the moved creator's script.
    expect(txMock.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: "brand-1" }, status: "AVAILABLE" },
    });
    expect(txMock.editTask.findMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: "brand-1" }, status: "CLAIMED" },
      select: { id: true, scheduledPostId: true },
    });
    // (S1 c) The creator's OLD-org campaigns are unlinked (brandId cleared).
    expect(txMock.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: "creator-1", brandId: "brand-OLD" },
      data: { brandId: null },
    });
    // TOMBSTONE + INVERSION (2026-08-08): (A3) the old VA's pending per-post
    // `VaWarmupTask` rows were cancelled here (pure unassign — deleted, never
    // transferred) along with today/future daily `WarmupTask` rows. Both tables
    // went with the in-app warmup product, so an org move must touch neither.
    expect(txMock.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.vaWarmupTask.updateMany).not.toHaveBeenCalled();
    expect(txMock.warmupTask.deleteMany).not.toHaveBeenCalled();
  });

  it("MOVING a creator with a CLAIMED old-org task VOIDS it (→ DONE) + resets the post so a new org re-enters cleanly", async () => {
    txMock.editTask.findMany.mockResolvedValue([
      { id: "et-1", scheduledPostId: "post-1" },
    ]);
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // Void → DONE removes it from every editor queue.
    expect(txMock.editTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["et-1"] } },
      data: { status: "DONE" },
    });
    // The linked post's editor stamps are reset (acceptEditTask only re-stamps a
    // post whose editorState is NOT_STARTED).
    expect(txMock.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-1"] } },
      data: { editorState: "NOT_STARTED", editStartedAt: null, editedByUserId: null },
    });
  });

  it("DETACH (brandId=null) purges EVERY membership + all VA/editor links, upserts nothing", async () => {
    const res = await PATCH(makeReq({ brandId: null }), ctx);
    expect(res.status).toBe(200);
    // No brandId filter → delete ALL of the creator's memberships.
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1" },
    });
    expect(txMock.vaAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    expect(txMock.editorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
    });
    expect(txMock.brandMembership.upsert).not.toHaveBeenCalled();
    // (J9-c) DETACH still routes through the eligibility CAS (brandId → null).
    expect(txMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "creator-1", ...MANAGED_CREATOR_WHERE, role: "CREATOR" },
      data: { brandId: null },
    });
    // DETACH cleans ALL org-linked pool tasks: `{ not: null }` = every task with
    // a non-null brandId, matching the "purge every membership" detach semantics.
    expect(txMock.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: null }, status: "AVAILABLE" },
    });
    // The OLD org's campaigns are unlinked. (TOMBSTONE 2026-08-08: the warmup
    // cancellation that ran alongside this is gone with the warmup tables.)
    expect(txMock.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: "creator-1", brandId: "brand-OLD" },
      data: { brandId: null },
    });
    expect(txMock.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
  });

  it("NO-OP re-assign to the SAME org must NOT wipe the current org's legitimate VA/editor links", async () => {
    // brandId already equals creator.brandId → not a move → no destructive
    // cleanup (otherwise a harmless re-save would strip the working staffing).
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      managedByVa: { id: "va-assignment-1" },
      role: "CREATOR",
      brandId: "brand-1",
    });
    // (J8-1) orgChanged now comes from the in-tx re-read, so it too reports the
    // current org as brand-1 → orgChanged=false.
    txMock.user.findUnique.mockResolvedValue({ brandId: "brand-1" });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    expect(txMock.brandMembership.deleteMany).not.toHaveBeenCalled();
    expect(txMock.vaAssignment.deleteMany).not.toHaveBeenCalled();
    expect(txMock.editorAssignment.deleteMany).not.toHaveBeenCalled();
    // Idempotent upsert of the (unchanged) membership still runs.
    expect(txMock.brandMembership.upsert).toHaveBeenCalled();
    // No move → NO destructive pool/campaign/warmup teardown either.
    expect(txMock.editTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.editTask.findMany).not.toHaveBeenCalled();
    expect(txMock.campaign.updateMany).not.toHaveBeenCalled();
    expect(txMock.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.warmupTask.deleteMany).not.toHaveBeenCalled();
  });

  it("FIRST assignment (null → org) runs NO old-org teardown (no old org to tear down)", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      managedByVa: { id: "va-assignment-1" },
      role: "CREATOR",
      brandId: null,
    });
    // (J8-1) The in-tx re-read also reports null → orgChanged=true (null→brand-1)
    // but currentBrandId is null, so the old-org pool/campaign/warmup teardown is
    // skipped.
    txMock.user.findUnique.mockResolvedValue({ brandId: null });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // orgChanged is true (null → brand-1), so the membership/VA/editor delete
    // still runs (harmless no-op matches), but there is NO real old org — the
    // pool/campaign/warmup teardown is guarded on `creator.brandId` and skipped.
    expect(txMock.editTask.deleteMany).not.toHaveBeenCalled();
    expect(txMock.editTask.findMany).not.toHaveBeenCalled();
    expect(txMock.campaign.updateMany).not.toHaveBeenCalled();
    expect(txMock.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    // The new membership is still established.
    expect(txMock.brandMembership.upsert).toHaveBeenCalled();
  });

  // ── J5-1 [codex #3]: a brand reassign detaches the creator from EVERY
  //    community; their ACCEPTED/PENDING community opportunity applications MUST
  //    be force-declined in the same tx (canonical path), or the row lingers as a
  //    slot-consuming tombstone that resurrects on rejoin → over-subscription. ──
  function seedOpenApp(opts?: { title?: string; status?: string; decisionVersion?: number }) {
    const title = opts?.title ?? "Launch UGC";
    const status = opts?.status ?? "ACCEPTED";
    const decisionVersion = opts?.decisionVersion ?? 3;
    // (J7) The route's APPLICANT-SCOPED post-delete scan reads the creator's open
    // community apps (keyed on applicantId, deduped by community) — it NO LONGER
    // resolves a membership set via brandMembership.findMany. Seed one open app in
    // comm-1; the row carries communityId (the scan's projection) AND id/
    // opportunityId/opportunity.title (the SHARED helper's projection). Both the
    // scan and the per-community helper read this same findMany mock.
    txMock.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-M", opportunityId: "opp-1", communityId: "comm-1", opportunity: { title } },
    ]);
    // Re-read under the opportunity lock: still open → the helper declines it.
    txMock.communityOpportunityApplication.findUnique.mockResolvedValue({ status });
    txMock.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion });
  }

  it("J5-1: reassigning a creator who holds an ACCEPTED community application FORCE-DECLINES it in the same tx (FAILS on pre-fix code — no decline ran)", async () => {
    seedOpenApp();
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // The ACCEPTED application transitions to DECLINED via the SHARED helper —
    // status flip + decisionVersion bump, under the opportunity FOR UPDATE lock.
    // On the pre-fix route this update was NEVER issued (the row stayed ACCEPTED
    // and re-satisfied the live-membership JOIN on rejoin → over-subscription).
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledWith({
      where: { id: "app-M" },
      data: {
        status: "DECLINED",
        decidedAt: expect.any(Date),
        decidedByUserId: null,
        decisionVersion: { increment: 1 },
      },
      select: { decisionVersion: true },
    });
    // The community membership is torn down in the same tx (the deleteMany that
    // wipes every non-new membership), so M is truly gone from the roster.
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1", brandId: { not: "brand-1" } },
    });
    // Post-commit the SURVIVING creator is notified of the decline, keyed on the
    // committed decisionVersion (mirrors lib/remove-creator.ts).
    expect(notifyDecisionMock).toHaveBeenCalledWith({
      applicantId: "creator-1",
      communityId: "comm-1",
      opportunityTitle: "Launch UGC",
      status: "DECLINED",
      appId: "app-M",
      decisionVersion: 3,
    });
  });

  it("J7 (delete-first): the ONLY raw lock is the opportunity FOR UPDATE (the membership serialization is the deleteMany, not a FOR-UPDATE SELECT); the deleteMany runs BEFORE the opportunity lock AND BEFORE tx.user.update", async () => {
    seedOpenApp();
    const locks: Array<[string, string]> = [];
    txMock.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
      const sql = strings.join(" ");
      const table = sql.includes('"BrandMembership"')
        ? "BrandMembership"
        : sql.includes('"CommunityOpportunity"')
          ? "CommunityOpportunity"
          : sql.includes('"User"')
            ? "User"
            : "other";
      const mode = sql.includes("FOR SHARE")
        ? "FOR SHARE"
        : sql.includes("FOR UPDATE")
          ? "FOR UPDATE"
          : "none";
      locks.push([table, mode]);
      return Promise.resolve([]);
    });

    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // J7 drops J6's explicit lockCommunityRow (User FOR SHARE) + lockMembershipRow
    // (BrandMembership FOR UPDATE) Phase-1 pre-lock. The membership serialization
    // point is now the brandMembership.deleteMany's per-row EXCLUSIVE locks; the
    // SHARED helper's opportunity FOR UPDATE is the only remaining raw lock SELECT.
    expect(locks).toEqual([["CommunityOpportunity", "FOR UPDATE"]]);

    // Delete-first + aligned-with-user-delete order (invocation order): the
    // membership deleteMany (membership lock) precedes BOTH the opportunity lock
    // (membership → opportunity, canonical) AND tx.user.update (membership →
    // User(creator), matching lib/user-delete.ts so the two admin paths can't
    // deadlock on the same creator).
    const delOrder = txMock.brandMembership.deleteMany.mock.invocationCallOrder[0];
    const oppLockOrder = txMock.$queryRaw.mock.invocationCallOrder[0];
    const userUpdOrder = txMock.user.updateMany.mock.invocationCallOrder[0];
    expect(delOrder).toBeLessThan(oppLockOrder);
    expect(delOrder).toBeLessThan(userUpdOrder);
  });

  it("J5-1: DETACH (brandId=null) also force-declines the creator's open community application", async () => {
    seedOpenApp();
    const res = await PATCH(makeReq({ brandId: null }), ctx);
    expect(res.status).toBe(200);
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "app-M" },
        data: expect.objectContaining({ status: "DECLINED" }),
      }),
    );
    // Detach purges ALL memberships (no brandId filter) — every community left.
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1" },
    });
  });

  it("J5-1 [negative]: a reassign of a creator with NO open community applications runs NO decline and NO notify", async () => {
    // beforeEach default: openApps → [] → the forced-decline loop is skipped.
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    expect(txMock.communityOpportunityApplication.update).not.toHaveBeenCalled();
    expect(notifyDecisionMock).not.toHaveBeenCalled();
    // The rest of the reassign teardown is unchanged.
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalled();
  });

  it("J5-1 [negative]: an application already DECLINED in the read→lock window is NOT re-declined (no duplicate bump / notify)", async () => {
    seedOpenApp();
    // The re-read under the opportunity lock finds it already DECLINED (a leader
    // decided concurrently) → the SHARED helper skips it (J2-5): no bump, no dup.
    txMock.communityOpportunityApplication.findUnique.mockResolvedValue({ status: "DECLINED" });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    expect(txMock.communityOpportunityApplication.update).not.toHaveBeenCalled();
    expect(notifyDecisionMock).not.toHaveBeenCalled();
  });

  it("J5-1 [negative]: a NO-OP re-assign to the SAME org (orgChanged=false) never scans or declines community applications", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      managedByVa: { id: "va-assignment-1" },
      role: "CREATOR",
      brandId: "brand-1",
    });
    // (J8-1) in-tx re-read agrees the current org is brand-1 → orgChanged=false.
    txMock.user.findUnique.mockResolvedValue({ brandId: "brand-1" });
    seedOpenApp();
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // The forced-decline lives inside the orgChanged branch — a same-org save
    // must not touch the roster or decline anything.
    expect(txMock.brandMembership.findMany).not.toHaveBeenCalled();
    expect(txMock.communityOpportunityApplication.findMany).not.toHaveBeenCalled();
    expect(txMock.communityOpportunityApplication.update).not.toHaveBeenCalled();
    expect(notifyDecisionMock).not.toHaveBeenCalled();
  });

  // ── J7 [codex re-gate, ROUND 3 / the cap]: DELETE-FIRST closes the READ
  //    COMMITTED residual J6 left. J6 resolved the departing-membership set with a
  //    PRE-LOCK findMany SNAPSHOT and locked/scanned ONLY that set, but the
  //    deleteMany evaluated a LATER snapshot — an in-window-created membership (a
  //    concurrent join-campaign) landed in the delete set but NOT the
  //    locked/scanned set, so its ACCEPTED app was reaped WITHOUT being declined →
  //    #3. J7 restructures to: (A) deleteMany the departing memberships FIRST (the
  //    per-row exclusive locks are the serialization point vs a concurrent accept),
  //    (B) scan APPLICANT-SCOPED (keyed on applicantId, not a pre-computed
  //    community set) AFTER the delete, (C) force-decline each affected community
  //    via the SHARED helper. So J7 no longer issues lockCommunityRow /
  //    lockMembershipRow Phase-1 SELECTs and no longer resolves a
  //    brandMembership.findMany snapshot. ──

  // Capture every raw lock SELECT as [table, mode, firstBoundParam]. Under J7 the
  // route's ONLY raw lock is the SHARED helper's lockOpportunityRow (binds
  // opportunityId first); lockCommunityRow / lockMembershipRow are no longer
  // called (the deleteMany is the membership serialization point).
  function captureLocks(): Array<[string, string, string]> {
    const locks: Array<[string, string, string]> = [];
    txMock.$queryRaw.mockImplementation(
      (strings: TemplateStringsArray, ...vals: unknown[]) => {
        const sql = strings.join(" ");
        const table = sql.includes('"BrandMembership"')
          ? "BrandMembership"
          : sql.includes('"CommunityOpportunity"')
            ? "CommunityOpportunity"
            : sql.includes('"User"')
              ? "User"
              : "other";
        const mode = sql.includes("FOR SHARE")
          ? "FOR SHARE"
          : sql.includes("FOR UPDATE")
            ? "FOR UPDATE"
            : "none";
        locks.push([table, mode, String(vals[0] ?? "")]);
        return Promise.resolve([]);
      },
    );
    return locks;
  }

  // Drive the J7 APPLICANT-SCOPED scan + the per-community SHARED helper from a
  // single findMany mock. `hasApp` communities each own one open ACCEPTED app.
  //  - the applicant-scoped scan call (where has NO communityId) → EVERY open app;
  //  - a per-community helper call (where.communityId set) → just that one.
  function seedApplicantApps(...hasApp: string[]) {
    const allApps = hasApp.map((c) => ({
      id: `app-${c}`,
      opportunityId: `opp-${c}`,
      communityId: c,
      opportunity: { title: c },
    }));
    // (J8-3a) The mock now HONORS every argument the route/helper pass — NOT just
    // communityId. If the applicantId is arg-swapped to the wrong creator, or the
    // status filter no longer targets the open statuses, the mock returns [] and
    // the decline never runs → the asserting test goes RED. (Previously the mock
    // ignored applicantId/status entirely, so an arg-swap passed silently.)
    const statusIn = (
      status?: { in?: string[] },
    ): boolean =>
      Array.isArray(status?.in) &&
      status!.in.includes("PENDING") &&
      status!.in.includes("ACCEPTED");
    txMock.communityOpportunityApplication.findMany.mockImplementation(
      (args: {
        where?: {
          applicantId?: string;
          communityId?: string;
          status?: { in?: string[] };
        };
      }) => {
        const where = args?.where ?? {};
        // Pin the applicant + open-status filter on BOTH call shapes.
        if (where.applicantId !== "creator-1" || !statusIn(where.status)) {
          return Promise.resolve([]);
        }
        const scopedCommunity = where.communityId;
        return Promise.resolve(
          scopedCommunity === undefined
            ? allApps // applicant-scoped post-delete scan → all open apps
            : allApps.filter((a) => a.communityId === scopedCommunity),
        );
      },
    );
    txMock.communityOpportunityApplication.findUnique.mockResolvedValue({ status: "ACCEPTED" });
    txMock.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 7 });
  }

  it("J7: the APPLICANT-SCOPED post-delete scan force-declines the creator's open app in EVERY community — including an in-window-created one that no membership snapshot listed", async () => {
    // comm-open: an app resolvable from any snapshot. comm-inwindow: an app that
    // exists ONLY in the applicant-scoped scan (models a membership created
    // in-window by a concurrent join-campaign, which J6's pre-lock snapshot missed
    // → the exact #3 residual). Both must be declined.
    seedApplicantApps("comm-open", "comm-inwindow");
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // BOTH apps are declined — the scan keys on applicantId, not a pre-computed
    // membership/community set, so an in-window community is not missed.
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "app-comm-open" } }),
    );
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "app-comm-inwindow" } }),
    );
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledTimes(2);

    // The delete set: EVERY non-new membership.
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1", brandId: { not: "brand-1" } },
    });

    // DELETE-FIRST: the membership deleteMany runs BEFORE the applicant-scoped scan
    // AND before any decline, so the scan reads the POST-delete snapshot.
    const delOrder = txMock.brandMembership.deleteMany.mock.invocationCallOrder[0];
    const firstScan = txMock.communityOpportunityApplication.findMany.mock.invocationCallOrder[0];
    const firstUpdate = txMock.communityOpportunityApplication.update.mock.invocationCallOrder[0];
    expect(delOrder).toBeLessThan(firstScan);
    expect(delOrder).toBeLessThan(firstUpdate);
  });

  it("J7: the departing-app scan is APPLICANT-scoped (applicantId + PENDING/ACCEPTED, distinct community) and brandId-independent — NOT a membership/orgType snapshot", async () => {
    seedApplicantApps("comm-1");
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // The scan keys on the applicant + open statuses, deduped by community. It
    // never resolves a membership set — brandMembership.findMany is NOT called and
    // there is no orgType filter.
    expect(txMock.communityOpportunityApplication.findMany).toHaveBeenCalledWith({
      where: { applicantId: "creator-1", status: { in: ["PENDING", "ACCEPTED"] } },
      select: { communityId: true },
      distinct: ["communityId"],
    });
    expect(txMock.brandMembership.findMany).not.toHaveBeenCalled();

    // DETACH (brandId=null) uses the IDENTICAL applicant-scoped scan — the scan
    // predicate never depends on the target brandId (only the deleteMany does).
    txMock.communityOpportunityApplication.findMany.mockClear();
    seedApplicantApps("comm-1");
    const res2 = await PATCH(makeReq({ brandId: null }), ctx);
    expect(res2.status).toBe(200);
    expect(txMock.communityOpportunityApplication.findMany).toHaveBeenCalledWith({
      where: { applicantId: "creator-1", status: { in: ["PENDING", "ACCEPTED"] } },
      select: { communityId: true },
      distinct: ["communityId"],
    });
    // Detach purges ALL memberships (no brandId filter).
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1" },
    });
  });

  it("J7: multi-community decline locks each affected opportunity FOR UPDATE in sorted community order, AFTER the single membership deleteMany (NO Phase-1 community/membership FOR-UPDATE locks)", async () => {
    // Deliberately UNSORTED input so the sort is exercised.
    seedApplicantApps("comm-b", "comm-a");
    const locks = captureLocks();

    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // The ONLY raw locks are opportunity FOR UPDATE — one per affected community,
    // in SORTED community order (comm-a before comm-b). No User FOR SHARE and no
    // BrandMembership FOR UPDATE: J7 dropped J6's Phase-1 pre-lock, and the
    // membership serialization is the single deleteMany instead.
    expect(locks).toEqual([
      ["CommunityOpportunity", "FOR UPDATE", "opp-comm-a"],
      ["CommunityOpportunity", "FOR UPDATE", "opp-comm-b"],
    ]);

    // The membership deleteMany (the serialization point) precedes every opp lock.
    const delOrder = txMock.brandMembership.deleteMany.mock.invocationCallOrder[0];
    const firstOppLock = txMock.$queryRaw.mock.invocationCallOrder[0];
    expect(delOrder).toBeLessThan(firstOppLock);
  });

  it("J7: a transient write-conflict inside the tx is RETRIED (withOpportunityTxRetry wrap), not surfaced as a 500", async () => {
    seedOpenApp();
    let attempts = 0;
    transactionMock.mockImplementation(async (fn: (tx: typeof txMock) => Promise<void>) => {
      attempts += 1;
      if (attempts === 1) {
        // Postgres serialization/deadlock failure — the class the deleteMany's
        // membership locks + the opportunity FOR UPDATE can raise against a
        // concurrent accept. isRetryableTxConflict must classify it and
        // withOpportunityTxRetry must re-run the tx.
        throw { code: "P2034" };
      }
      return fn(txMock);
    });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    expect(attempts).toBe(2);
    // The committed (2nd) attempt still force-declines the open app.
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "app-M" } }),
    );
    // Restore the default pass-through (vi.clearAllMocks does NOT reset
    // implementations, so this override would otherwise leak to later tests).
    transactionMock.mockImplementation(
      async (fn: (tx: typeof txMock) => Promise<void>) => fn(txMock),
    );
  });

  // ── J8-1/2 [codex ultra re-gate]: the creator-lifecycle advisory lock is the
  //    per-creator serialization point that (1) stops two concurrent reassigns
  //    interleaving a stale cross-org membership and (2) stops reassign↔delete
  //    deadlocking. It MUST be the FIRST statement of the tx (both the move and
  //    the no-op paths), and orgChanged MUST be recomputed from an IN-tx re-read
  //    per retry attempt. ──

  it("J8-2/T3: the FIRST tx statement is the creator-lifecycle advisory lock, keyed on the creator id (before the re-read and every write)", async () => {
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // The advisory lock fired exactly once, bound to the creator-scoped key — the
    // SAME derivation lib/user-delete.ts uses, so the two paths serialize.
    expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
    const sql = txMock.$executeRaw.mock.calls[0][0] as { values: unknown[] };
    expect(sql.values).toEqual([creatorLifecycleLockKey("creator-1")]);

    // Position: the lock precedes the in-tx re-read AND every mutation.
    const lockAt = txMock.$executeRaw.mock.invocationCallOrder[0];
    const reReadAt = txMock.user.findUnique.mock.invocationCallOrder[0];
    const delAt = txMock.brandMembership.deleteMany.mock.invocationCallOrder[0];
    const userUpdAt = txMock.user.updateMany.mock.invocationCallOrder[0];
    const upsertAt = txMock.brandMembership.upsert.mock.invocationCallOrder[0];
    expect(lockAt).toBeLessThan(reReadAt);
    expect(lockAt).toBeLessThan(delAt);
    expect(lockAt).toBeLessThan(userUpdAt);
    expect(lockAt).toBeLessThan(upsertAt);
    // And the re-read precedes the mutations (orgChanged is computed from it).
    expect(reReadAt).toBeLessThan(delAt);
    expect(reReadAt).toBeLessThan(userUpdAt);
  });

  it("J8-2/T2: the NO-OP (same-org) path ALSO takes the lifecycle lock FIRST (no User→membership inversion escapes serialization)", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      managedByVa: { id: "va-assignment-1" },
      role: "CREATOR",
      brandId: "brand-1",
    });
    txMock.user.findUnique.mockResolvedValue({ brandId: "brand-1" });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // No destructive teardown on the no-op path…
    expect(txMock.brandMembership.deleteMany).not.toHaveBeenCalled();
    // …but the lifecycle lock still ran FIRST, before the re-read / update / upsert.
    expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
    const lockAt = txMock.$executeRaw.mock.invocationCallOrder[0];
    const reReadAt = txMock.user.findUnique.mock.invocationCallOrder[0];
    const userUpdAt = txMock.user.updateMany.mock.invocationCallOrder[0];
    const upsertAt = txMock.brandMembership.upsert.mock.invocationCallOrder[0];
    expect(lockAt).toBeLessThan(reReadAt);
    expect(lockAt).toBeLessThan(userUpdAt);
    expect(lockAt).toBeLessThan(upsertAt);
  });

  it("J8-1/T2: each retry attempt RE-TAKES the lock and RE-READS brandId inside the tx (orgChanged recomputed per attempt)", async () => {
    seedOpenApp();
    // Attempt 1 fails a write-conflict at the eligibility CAS (user.updateMany)
    // AFTER the lock+re-read ran; withOpportunityTxRetry re-runs the whole callback
    // → lock + re-read again.
    txMock.user.updateMany.mockImplementationOnce(() => Promise.reject({ code: "P2034" }));
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    // Two attempts → the lock and the in-tx re-read each ran twice (recompute per
    // attempt), never hoisted out of the retry loop.
    expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
    expect(txMock.user.findUnique).toHaveBeenCalledTimes(2);
  });

  it("J8-1/T1 [stale-snapshot]: orgChanged/teardown/deleteMany/upsert all derive from the IN-TX re-read, NOT the stale pre-tx snapshot — exactly one final membership matching final User.brandId", async () => {
    // Behavioral stale-snapshot model of a lock-serialized LOSER. A concurrent
    // winner already moved the creator and committed brandId="brand-B" (leaving
    // membership M_B). This request targets brand-C. Its pre-tx READ COMMITTED
    // snapshot is STALE — it was taken before the winner and reports the creator
    // ALREADY in the target brand-C (so a route that trusts it computes
    // orgChanged=false). The in-tx re-read UNDER THE LIFECYCLE LOCK returns the
    // COMMITTED post-winner value brand-B. The two DIVERGE: brand-C (stale) vs
    // brand-B (committed). Everything downstream MUST derive from the in-tx value,
    // or the stale M_B membership — an impersonation-authority boundary — survives.
    const state = { memberships: new Set<string>(["brand-B"]) };
    let committedBrandId: string | null = "brand-B";

    // pre-tx snapshot: STALE — reports the creator already in the TARGET (brand-C).
    userFindUniqueMock.mockResolvedValue({
      id: "creator-1",
      managedByVa: { id: "va-assignment-1" },
      role: "CREATOR",
      brandId: "brand-C",
    });
    userFindFirstMock.mockResolvedValue({ id: "brand-C" }); // target brand valid
    // in-tx re-read UNDER THE LOCK: the COMMITTED post-winner value (brand-B).
    txMock.user.findUnique.mockResolvedValue({ brandId: "brand-B" });
    // (J9-c) the eligibility CAS commits the flip (row still ULTRA/CREATOR).
    txMock.user.updateMany.mockImplementation(
      async (args: { data: { brandId: string | null } }) => {
        committedBrandId = args.data.brandId;
        return { count: 1 };
      },
    );
    txMock.brandMembership.deleteMany.mockImplementation(
      async (args: { where: { brandId?: { not: string } } }) => {
        const keep = args.where.brandId?.not;
        // `brandId: { not: X }` deletes every membership whose brand ≠ X (keep X);
        // absent filter (detach) deletes ALL.
        state.memberships = new Set(
          keep === undefined ? [] : [...state.memberships].filter((m) => m === keep),
        );
        return { count: 0 };
      },
    );
    txMock.brandMembership.upsert.mockImplementation(
      async (args: { where: { brandId_creatorId: { brandId: string } } }) => {
        state.memberships.add(args.where.brandId_creatorId.brandId);
        return {};
      },
    );

    const res = await PATCH(makeReq({ brandId: "brand-C" }), ctx);
    expect(res.status).toBe(200);

    // orgChanged was computed from the IN-TX value (brand-B !== brand-C = true) —
    // NOT the stale pre-tx brand-C (which would give false). So the deleteMany ran
    // and removed the stale M_B BEFORE the upsert. (Reverting route.ts to
    // `orgChanged = creator.brandId !== brandId` makes this compute false — no
    // deleteMany — and M_B survives → this test goes RED, the J9-a smoke check.)
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1", brandId: { not: "brand-C" } },
    });
    // The OLD-org teardown also derives from the in-tx re-read: the campaign unlink
    // clears brandId scoped to the ACTUAL committed org (brand-B), not the stale C.
    expect(txMock.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: "creator-1", brandId: "brand-B" },
      data: { brandId: null },
    });
    // EXACTLY one membership survives, matching the final User.brandId — the stale
    // cross-org M_B is gone.
    expect(committedBrandId).toBe("brand-C");
    expect([...state.memberships]).toEqual(["brand-C"]);

    // Restore implementations (clearAllMocks does not reset them).
    userFindUniqueMock.mockReset();
    txMock.user.findUnique.mockReset();
    txMock.user.updateMany.mockReset();
    txMock.brandMembership.deleteMany.mockReset();
    txMock.brandMembership.upsert.mockReset();
  });

  // ── J9-b [codex + security]: the reassign tx runs on Prisma's default 5s
  //    interactive budget, but its FIRST statement (the lifecycle advisory lock)
  //    can BLOCK behind a concurrent account-delete holding the SAME key up to 60s
  //    (lib/user-delete.ts). That wait dies P2028; it MUST map to a retryable 409,
  //    never a 500. (The tx also now carries an explicit 60s timeout so it can wait
  //    the lock out in the first place — asserted in the source-order guard.) ──
  it("J9-b: a reassign whose tx exceeds its budget (P2028 — blocked on the lifecycle lock) returns a retryable 409, never a 500", async () => {
    transactionMock.mockImplementationOnce(async () => {
      throw new Prisma.PrismaClientKnownRequestError(
        "Transaction API error: Transaction already closed (timeout)",
        { code: "P2028", clientVersion: "6.3.1" },
      );
    });
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(409);
    // Restore the default pass-through (clearAllMocks does not reset impls).
    transactionMock.mockImplementation(
      async (fn: (tx: typeof txMock) => Promise<void>) => fn(txMock),
    );
  });

  // ── J9-c [codex + correctness]: the eligibility gate is validated only on the
  //    PRE-tx snapshot (~:60). A concurrent DE-ROSTERING committing between the
  //    pre-check and the tx must NOT let the route mutate memberships for a
  //    creator who is no longer staff-managed. The final brand flip is an atomic
  //    eligibility CAS (updateMany scoped to MANAGED_CREATOR_WHERE +
  //    role:"CREATOR"); count===0 → rollback → 409, and the new membership
  //    upsert never runs.
  //
  //    ⚠️ Spec Q17 changed WHAT the race is: it used to be a concurrent ULTRA→PRO
  //    plan downgrade, and it is now a concurrent VaAssignment delete. The CAS
  //    shape, the rollback, and the 409 are unchanged — which is the point of
  //    keeping this test rather than dropping it with the tier. ──
  it("J9-c: a concurrent DE-ROSTERING committing in-window aborts the reassign with 409 — no membership upsert commits", async () => {
    seedOpenApp();
    // Model the state the CAS's updateMany observes: the creator's VaAssignment
    // was deleted by a concurrent admin action (NOT lifecycle-locked) after our
    // pre-check. The CAS matches a row ONLY when the WHERE still demands the
    // roster relation AND role:"CREATOR" — mirroring Postgres's compare-and-set.
    // (Dropping the membership/role terms from the CAS WHERE in route.ts makes
    // this mock match → count 1 → 200 → this test goes RED, the J9-c smoke check.)
    const committed = { managedByVa: null as { id: string } | null, role: "CREATOR" };
    txMock.user.updateMany.mockImplementation(
      async (args: {
        where: { managedByVa?: { isNot?: null }; role?: string };
      }) => {
        const w = args.where;
        const membershipRequired = w.managedByVa?.isNot === null;
        const membershipOk = !membershipRequired || committed.managedByVa !== null;
        const roleOk = w.role === undefined || w.role === committed.role;
        return { count: membershipOk && roleOk ? 1 : 0 };
      },
    );

    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(409);
    // The eligibility CAS threw BEFORE the new-membership upsert — no membership
    // side effect commits for an unrostered user.
    expect(txMock.brandMembership.upsert).not.toHaveBeenCalled();

    // Restore (clearAllMocks does not reset impls).
    txMock.user.updateMany.mockReset();
  });
});

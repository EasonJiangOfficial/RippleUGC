import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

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
  user: { update: vi.fn() },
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

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
  userFindUniqueMock.mockResolvedValue({
    id: "creator-1",
    plan: "ULTRA",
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
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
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
    // (A3) The old VA's pending per-post warmup for this creator is cancelled
    // (pure unassign — deleted, never transferred), and today/future daily rows.
    expect(txMock.vaWarmupTask.deleteMany).toHaveBeenCalledTimes(1);
    expect(txMock.vaWarmupTask.updateMany).not.toHaveBeenCalled();
    expect(txMock.warmupTask.deleteMany).toHaveBeenCalledTimes(1);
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
    expect(txMock.user.update).toHaveBeenCalledWith({
      where: { id: "creator-1" },
      data: { brandId: null },
    });
    // DETACH cleans ALL org-linked pool tasks: `{ not: null }` = every task with
    // a non-null brandId, matching the "purge every membership" detach semantics.
    expect(txMock.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", brandId: { not: null }, status: "AVAILABLE" },
    });
    // The OLD org's campaigns are unlinked, and the warmup is cancelled.
    expect(txMock.campaign.updateMany).toHaveBeenCalledWith({
      where: { userId: "creator-1", brandId: "brand-OLD" },
      data: { brandId: null },
    });
    expect(txMock.vaWarmupTask.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("NO-OP re-assign to the SAME org must NOT wipe the current org's legitimate VA/editor links", async () => {
    // brandId already equals creator.brandId → not a move → no destructive
    // cleanup (otherwise a harmless re-save would strip the working staffing).
    userFindUniqueMock.mockResolvedValueOnce({
      id: "creator-1",
      plan: "ULTRA",
      role: "CREATOR",
      brandId: "brand-1",
    });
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
      plan: "ULTRA",
      role: "CREATOR",
      brandId: null,
    });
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
    // (J6) The route resolves the departing COMMUNITY memberships via
    // brandMembership.findMany — comm-1 is the creator's one departing community.
    txMock.brandMembership.findMany.mockResolvedValue([{ brandId: "comm-1" }]);
    // The SHARED helper's affected-apps read selects id/opportunityId/
    // opportunity.title for the (now membership-scoped) community.
    txMock.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-M", opportunityId: "opp-1", opportunity: { title } },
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

  it("J5-1: the forced-decline acquires locks in THE ONE LOCK ORDER — community User FOR SHARE → membership FOR UPDATE → opportunity FOR UPDATE (no inversion / deadlock)", async () => {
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
    // Exactly the deadlock-free order documented in lock-order.ts. A membership-
    // before-community inversion (or a missing community lock before the
    // opportunity) would reorder / drop an entry here and fail.
    expect(locks).toEqual([
      ["User", "FOR SHARE"],
      ["BrandMembership", "FOR UPDATE"],
      ["CommunityOpportunity", "FOR UPDATE"],
    ]);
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
      plan: "ULTRA",
      role: "CREATOR",
      brandId: "brand-1",
    });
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

  // ── J6 [codex re-gate]: close the J5-1 scan→delete TOCTOU race. The J5-1 scan
  //    was scoped to communities with a scan-time-OPEN app, but the deleteMany
  //    removes EVERY community membership; a concurrent accept could flip an app
  //    to ACCEPTED in an UNSCANNED community within the window → stale ACCEPTED
  //    after the membership delete → #3 over-subscription on rejoin. The fix
  //    locks EVERY departing community membership FOR UPDATE up front (the delete
  //    set), then scans+declines under those locks, so decline set == delete set
  //    and a concurrent accept serializes behind the reassign. ──

  // Capture every raw lock SELECT as [table, mode, firstBoundParam]. The lock
  // helpers bind the row key first: lockCommunityRow → communityId (User),
  // lockMembershipRow → communityId (BrandMembership), lockOpportunityRow →
  // opportunityId (CommunityOpportunity).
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

  // Drive the SHARED helper's affected-apps read per-community: `withApps`
  // communities return one open ACCEPTED app, the rest return none.
  function seedPerCommunityApps(withApps: Set<string>) {
    txMock.communityOpportunityApplication.findMany.mockImplementation(
      (args: { where?: { communityId?: string } }) => {
        const c = args?.where?.communityId ?? "";
        return withApps.has(c)
          ? Promise.resolve([
              { id: `app-${c}`, opportunityId: `opp-${c}`, opportunity: { title: c } },
            ])
          : Promise.resolve([]);
      },
    );
    txMock.communityOpportunityApplication.findUnique.mockResolvedValue({ status: "ACCEPTED" });
    txMock.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 7 });
  }

  it("J6: locks EVERY departing community membership — the DELETE set — even one with NO scan-time-open app (no scope asymmetry; FAILS on the J5-1 app-scoped scan)", async () => {
    // comm-open has an open ACCEPTED app; comm-stale has NONE (its app was
    // DECLINED at scan time). BOTH memberships are removed by the deleteMany, so
    // BOTH must be LOCKED FOR UPDATE — closing the window where a concurrent
    // accept flips comm-stale's app back to ACCEPTED. The J5-1 app-scoped scan
    // locked ONLY comm-open (comm-stale had no open app) → this assertion fails
    // on pre-fix code.
    txMock.brandMembership.findMany.mockResolvedValue([
      { brandId: "comm-open" },
      { brandId: "comm-stale" },
    ]);
    seedPerCommunityApps(new Set(["comm-open"]));
    const locks = captureLocks();

    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // Both departing communities are locked (community FOR SHARE + membership FOR
    // UPDATE), in canonical sorted order — the LOCK set.
    const membershipLocks = locks
      .filter(([t, m]) => t === "BrandMembership" && m === "FOR UPDATE")
      .map(([, , id]) => id);
    expect(membershipLocks).toEqual(["comm-open", "comm-stale"]);

    // Both are SCANNED under their lock (the SHARED helper's affected-apps read
    // ran for each) — the DECLINE-scan set equals the LOCK set.
    const scanned = txMock.communityOpportunityApplication.findMany.mock.calls
      .map(
        (c: unknown[]) =>
          (c[0] as { where?: { communityId?: string } } | undefined)?.where
            ?.communityId,
      )
      .sort();
    expect(scanned).toEqual(["comm-open", "comm-stale"]);

    // Only comm-open actually had an open app to decline; comm-stale's scan found
    // none (no redundant update).
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledTimes(1);
    expect(txMock.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "app-comm-open" } }),
    );

    // The delete set: EVERY non-new membership (the same set we locked+scanned).
    expect(txMock.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: "creator-1", brandId: { not: "brand-1" } },
    });
  });

  it("J6: the departing-membership scan is filtered to the DELETE set — creatorId + brandId≠new + COMMUNITY org", async () => {
    txMock.brandMembership.findMany.mockResolvedValue([{ brandId: "comm-1" }]);
    seedPerCommunityApps(new Set());
    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);
    expect(txMock.brandMembership.findMany).toHaveBeenCalledWith({
      where: {
        creatorId: "creator-1",
        brandId: { not: "brand-1" },
        brand: { role: "BRAND", orgType: "COMMUNITY" },
      },
      select: { brandId: true },
    });
    // DETACH (brandId=null) drops the brandId filter — every community departs.
    txMock.brandMembership.findMany.mockClear();
    txMock.brandMembership.findMany.mockResolvedValue([{ brandId: "comm-1" }]);
    const res2 = await PATCH(makeReq({ brandId: null }), ctx);
    expect(res2.status).toBe(200);
    expect(txMock.brandMembership.findMany).toHaveBeenCalledWith({
      where: {
        creatorId: "creator-1",
        brand: { role: "BRAND", orgType: "COMMUNITY" },
      },
      select: { brandId: true },
    });
  });

  it("J6: multi-community reassign locks ALL departing memberships (community FOR SHARE → membership FOR UPDATE) BEFORE any opportunity lock, in sorted order (no membership↔opportunity inversion / deadlock)", async () => {
    // Deliberately UNSORTED input so the sort is exercised.
    txMock.brandMembership.findMany.mockResolvedValue([
      { brandId: "comm-b" },
      { brandId: "comm-a" },
    ]);
    seedPerCommunityApps(new Set(["comm-a", "comm-b"]));
    const locks = captureLocks();

    const res = await PATCH(makeReq({ brandId: "brand-1" }), ctx);
    expect(res.status).toBe(200);

    // Phase 1: EVERY community's (User FOR SHARE → BrandMembership FOR UPDATE) in
    // sorted id order, entirely BEFORE Phase 2's opportunity FOR UPDATE locks —
    // exactly THE ONE LOCK ORDER, generalized to the whole departing set. A
    // single-community interleave (lock+decline comm-a, THEN lock comm-b) or a
    // membership-after-opportunity inversion would reorder these.
    expect(locks).toEqual([
      ["User", "FOR SHARE", "comm-a"],
      ["BrandMembership", "FOR UPDATE", "comm-a"],
      ["User", "FOR SHARE", "comm-b"],
      ["BrandMembership", "FOR UPDATE", "comm-b"],
      ["CommunityOpportunity", "FOR UPDATE", "opp-comm-a"],
      ["CommunityOpportunity", "FOR UPDATE", "opp-comm-b"],
    ]);
  });

  it("J6: a transient write-conflict inside the tx is RETRIED (withOpportunityTxRetry wrap), not surfaced as a 500", async () => {
    seedOpenApp();
    let attempts = 0;
    transactionMock.mockImplementation(async (fn: (tx: typeof txMock) => Promise<void>) => {
      attempts += 1;
      if (attempts === 1) {
        // Postgres serialization failure — the class the extra J6 locks can raise
        // against a concurrent accept. isRetryableTxConflict must classify it and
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
});

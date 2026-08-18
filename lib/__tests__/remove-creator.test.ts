/**
 * Unit tests for the shared `removeCreatorFromOrg` logic (lib/remove-creator.ts)
 * used by BOTH the brand and the community remove-creator routes.
 *
 * Verifies the full REMOVE contract:
 *   - deletes the BrandMembership row keyed on (orgId, creatorId) via deleteMany
 *     (concurrent-double-remove safe — count===0 → removed:false, no 500),
 *   - detaches the creator's ConnectedAccounts on THIS org's campaign
 *     (disconnectedAt set + campaignId nulled), scoped to campaign.brandId,
 *   - unlinks the creator's brand campaigns for THIS org (clears brandId),
 *   - removes the creator's CreatorPayoutInfo for THIS org,
 *   - cleans the bidirectional inspiration links (none orphaned),
 *   - NEVER deletes the User / Video / PlatformPost (no destructive tx calls),
 *   - IDOR-safe + idempotent: a non-member / already-removed creator is a no-op,
 *   - every write runs inside ONE transaction (atomic).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma. `$transaction(cb)` invokes cb with the same prisma-shaped
//    object so the inner removal logic runs against these mocks. ──
const notifyMock = vi.hoisted(() => vi.fn(async () => undefined));

const mockPrisma = vi.hoisted(() => {
  const prismaObj = {
    // Lock-order raw locks (community FOR SHARE + opportunity FOR UPDATE, CJ-1).
    // The removal only ACQUIRES these — it does not gate on the result — so an
    // empty array is a fine stand-in for the mock tx client. Variadic params so
    // tests can inspect the interpolated lock ids (strings + bound values).
    $queryRaw: vi.fn(async (..._args: unknown[]) => []),
    brandMembership: {
      deleteMany: vi.fn(),
    },
    campaign: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    connectedAccount: {
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    creatorPayoutInfo: {
      deleteMany: vi.fn(),
    },
    publicCreator: {
      findMany: vi.fn(),
    },
    campaignRefreshLink: {
      deleteMany: vi.fn(),
    },
    // Opportunities forced-decline surface (plan §2.5). Defaults to "no apps"
    // in beforeEach so the existing removal assertions are unaffected. The shared
    // helper (J2-4/J2-5) reads the affected apps (findMany), RE-READS each under
    // its opportunity lock (findUnique), and declines ONLY still-open rows via a
    // per-row `update` that returns the COMMITTED decisionVersion.
    communityOpportunityApplication: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    // (A2) Ultra pool + warmup teardown surfaces (side-effect cleanup — not part
    // of the reported RemoveCreatorResult counts).
    editTask: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    // (4c) Stale editor<->creator link teardown. Unlike the pool tasks this is
    // a plain scoped deleteMany, so a single mock covers it.
    editorAssignment: { deleteMany: vi.fn() },
    scheduledPost: { updateMany: vi.fn() },
    vaWarmupTask: { updateMany: vi.fn(), deleteMany: vi.fn() },
    warmupTask: { deleteMany: vi.fn() },
    // Present so a test can assert they are NEVER called (data preserved).
    user: { delete: vi.fn() },
    video: { deleteMany: vi.fn() },
    platformPost: { deleteMany: vi.fn() },
    $transaction: vi.fn(
      async (cb: (tx: unknown) => unknown, ..._rest: unknown[]) => cb(prismaObj),
    ),
  };
  return prismaObj;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
// Capture the post-commit forced-decline notifications so we can assert the
// dedupe version is the COMMITTED decisionVersion (CJ-1 fix #3).
vi.mock("@/lib/community/opportunities/notifications", () => ({
  notifyApplicationDecision: notifyMock,
}));

import { removeCreatorFromOrg } from "@/lib/remove-creator";
import { RemoveCreatorConflictError } from "@/lib/remove-creator-errors";
import { Prisma } from "@prisma/client";

const ORG = "org-1";
const CREATOR = "creator-1";

describe("removeCreatorFromOrg", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Member of this org by default.
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 1 });
    // This creator owns one brand campaign in this org; one OTHER creator's too.
    mockPrisma.campaign.findMany.mockImplementation(
      async ({ where }: { where: { userId?: string | { not: string } } }) => {
        // (1) this creator's campaigns: { brandId, userId: creatorId } (string)
        if (typeof where.userId === "string") {
          return [{ id: "camp-this" }];
        }
        // (2) other creators' campaigns: { brandId, userId: { not: creatorId } }
        return [{ id: "camp-other", userId: "creator-2" }];
      },
    );
    mockPrisma.campaign.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.connectedAccount.updateMany.mockResolvedValue({ count: 2 });
    // Two distinct findMany call shapes: (1) G1 org-scope account-id resolution
    // (`select: { id }`, keyed on campaignId ∈ this org's campaigns) and (2) the
    // inspiration resolution (`select: { platform, username }`). Branch on select.
    mockPrisma.connectedAccount.findMany.mockImplementation(
      async ({ select }: { select?: { id?: boolean } }) => {
        if (select?.id) return [{ id: "acc-this" }];
        return [{ platform: "TIKTOK", username: "creator" }];
      },
    );
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 1 });
    mockPrisma.publicCreator.findMany.mockResolvedValue([{ id: "pc-1" }]);
    mockPrisma.campaignRefreshLink.deleteMany.mockResolvedValue({ count: 3 });
    // No opportunity applications by default → forced-decline is a no-op.
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([]);
    // Under-lock re-read: default a still-open row so a seeded app is declined.
    mockPrisma.communityOpportunityApplication.findUnique.mockResolvedValue({
      status: "ACCEPTED",
    });
    // Per-row decline returns the committed (incremented) decisionVersion.
    mockPrisma.communityOpportunityApplication.update.mockResolvedValue({
      decisionVersion: 1,
    });
    // A2 teardown defaults: no open pool tasks, nothing to clear.
    mockPrisma.editTask.findMany.mockResolvedValue([]);
    mockPrisma.editTask.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.editTask.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.vaWarmupTask.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.vaWarmupTask.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.warmupTask.deleteMany.mockResolvedValue({ count: 0 });
  });

  it("deletes the membership row via deleteMany keyed on (orgId, creatorId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.removed).toBe(true);
    expect(mockPrisma.brandMembership.deleteMany).toHaveBeenCalledWith({
      where: { brandId: ORG, creatorId: CREATOR },
    });
  });

  it("detaches the creator's accounts on THIS org's campaign (disconnect + null campaignId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.detachedAccounts).toBe(2);
    const call = mockPrisma.connectedAccount.updateMany.mock.calls[0]![0];

    // Scoped: only the creator's still-connected accounts whose campaign
    // belongs to THIS org (campaign.brandId === orgId).
    expect(call.where).toEqual({
      userId: CREATOR,
      disconnectedAt: null,
      campaign: { brandId: ORG },
    });
    // Soft-detach: set disconnectedAt + null the campaignId.
    expect(call.data.campaignId).toBeNull();
    expect(call.data.disconnectedAt).toBeInstanceOf(Date);
  });

  it("unlinks the creator's brand campaigns for THIS org (clears brandId)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.unlinkedCampaigns).toBe(1);
    expect(mockPrisma.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["camp-this"] } },
      data: { brandId: null },
    });
  });

  it("(A2) VOIDS a CLAIMED pool task (→ DONE) + resets its post, and DELETES AVAILABLE ones, scoped to THIS org", async () => {
    // One claimed pool task the creator holds in THIS org: it must be voided
    // (not left claimable) and its post's editor stamps reset so a fresh org can
    // re-drive it.
    mockPrisma.editTask.findMany.mockResolvedValue([
      { id: "et-claimed", scheduledPostId: "post-claimed" },
    ]);

    await removeCreatorFromOrg(ORG, CREATOR);

    // CLAIMED lookup is scoped to (creator, THIS org, status CLAIMED).
    expect(mockPrisma.editTask.findMany).toHaveBeenCalledWith({
      where: { creatorUserId: CREATOR, brandId: ORG, status: "CLAIMED" },
      select: { id: true, scheduledPostId: true },
    });
    // Void → DONE (removes it from every editor queue).
    expect(mockPrisma.editTask.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["et-claimed"] } },
      data: { status: "DONE" },
    });
    // Linked post's editor state machine reset so a new org re-enters cleanly.
    expect(mockPrisma.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["post-claimed"] } },
      data: { editorState: "NOT_STARTED", editStartedAt: null, editedByUserId: null },
    });
    // AVAILABLE ones are deleted outright, scoped to (creator, THIS org).
    expect(mockPrisma.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: CREATOR, brandId: ORG, status: "AVAILABLE" },
    });
  });

  it("(A2) does NOT void/reset when the creator has no open pool tasks in this org", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    // No claimed rows → no void updateMany, no post reset.
    expect(mockPrisma.editTask.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    // AVAILABLE delete still runs (deleteMany is a safe no-op at count 0).
    expect(mockPrisma.editTask.deleteMany).toHaveBeenCalledWith({
      where: { creatorUserId: CREATOR, brandId: ORG, status: "AVAILABLE" },
    });
  });

  it("(A2/G1) CANCELS the creator's pending per-post warmup + clears today/future daily rows, SCOPED to THIS org", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);

    // Pure unassign (no toVaUserId) → per-post PENDING, window-not-past rows are
    // DELETED (never transferred), scoped to the creator's posts IN THIS ORG's
    // campaigns (so a sibling brand the creator still belongs to is untouched).
    const perPost = mockPrisma.vaWarmupTask.deleteMany.mock.calls[0]![0];
    expect(perPost.where.scheduledPost).toEqual({
      userId: CREATOR,
      campaignId: { in: ["camp-this"] },
    });
    expect(perPost.where.status).toBe("PENDING");
    expect(perPost.where.windowEnd).toHaveProperty("gte");
    // Never transfers on a removal.
    expect(mockPrisma.vaWarmupTask.updateMany).not.toHaveBeenCalled();

    // Daily WarmupTask: today/future UNCLAIMED rows deleted for the creator,
    // scoped to THIS org's connected accounts (resolved before the detach).
    const daily = mockPrisma.warmupTask.deleteMany.mock.calls[0]![0];
    expect(daily.where.creatorUserId).toBe(CREATOR);
    expect(daily.where.status).toBe("PENDING");
    expect(daily.where.claimedAt).toBeNull();
    expect(daily.where.day).toHaveProperty("gte");
    expect(daily.where.connectedAccountId).toEqual({ in: ["acc-this"] });
  });

  it("(A2) skips ALL teardown on a non-member no-op (nothing to clean)", async () => {
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 0 });
    await removeCreatorFromOrg(ORG, "not-a-member");
    expect(mockPrisma.editTask.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.editTask.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.warmupTask.deleteMany).not.toHaveBeenCalled();
  });

  it("removes the creator's CreatorPayoutInfo for THIS org only", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result.removedPayoutInfo).toBe(1);
    expect(mockPrisma.creatorPayoutInfo.deleteMany).toHaveBeenCalledWith({
      where: { creatorId: CREATOR, brandId: ORG },
    });
  });

  it("cleans the bidirectional inspiration links (none orphaned)", async () => {
    const result = await removeCreatorFromOrg(ORG, CREATOR);

    // Two delete directions: this-creator-from-others + others-from-this-creator.
    expect(mockPrisma.campaignRefreshLink.deleteMany).toHaveBeenCalledTimes(2);
    expect(result.removedInspirationSources).toBe(6); // 3 + 3 from the mock

    // (a) this creator removed from OTHER brand creators' campaigns
    const calls = mockPrisma.campaignRefreshLink.deleteMany.mock.calls.map(
      (c) => c[0],
    );
    expect(calls).toContainEqual({
      where: {
        campaignId: { in: ["camp-other"] },
        target: { publicCreatorId: { in: ["pc-1"] } },
        // (#715/6) origin-scoped: MANUAL links are never swept by roster removal.
        origin: "CAMPAIGN",
      },
    });
    // (b) other creators removed from THIS creator's brand campaigns
    expect(calls).toContainEqual({
      where: {
        campaignId: { in: ["camp-this"] },
        target: { publicCreatorId: { in: ["pc-1"] } },
        origin: "CAMPAIGN",
      },
    });
  });

  it("(#715/6) NEVER sweeps a MANUAL inspiration link — both deleteMany calls are origin-scoped to CAMPAIGN", async () => {
    // A MANUAL link is another creator's hand-added, intentionally-tracked source.
    // Roster removal only reverses the auto-synced CAMPAIGN-origin links, so EVERY
    // campaignRefreshLink.deleteMany the removal issues MUST carry origin:CAMPAIGN
    // — otherwise a MANUAL link on another creator's campaign would be collateral.
    await removeCreatorFromOrg(ORG, CREATOR);
    const wheres = mockPrisma.campaignRefreshLink.deleteMany.mock.calls.map(
      (c) => c[0].where,
    );
    expect(wheres.length).toBeGreaterThan(0);
    for (const where of wheres) {
      expect(where.origin).toBe("CAMPAIGN");
    }
  });

  it("resolves inspiration PublicCreators CASE-INSENSITIVELY (mixed-case account handles)", async () => {
    // The creator's ConnectedAccount carries a mixed-case handle; the backing
    // PublicCreator / sync links may be stored under different casing. An
    // exact-case lookup would miss them and leave stale links until the daily
    // reconcile — the cleanup lookup must be case-insensitive.
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { platform: "TIKTOK", username: "BeschyLifts" },
    ]);

    await removeCreatorFromOrg(ORG, CREATOR);

    // Every publicCreator.findMany OR clause resolves username with
    // { equals, mode: "insensitive" } — never a bare exact-case string.
    const pcCalls = mockPrisma.publicCreator.findMany.mock.calls.map((c) => c[0]);
    expect(pcCalls.length).toBeGreaterThan(0);
    for (const call of pcCalls) {
      for (const cond of call.where.OR) {
        expect(cond.username).toEqual({
          equals: "BeschyLifts",
          mode: "insensitive",
        });
      }
    }
  });

  it("NEVER deletes the creator User / Video / PlatformPost data", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);

    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
    expect(mockPrisma.video.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.deleteMany).not.toHaveBeenCalled();
  });

  it("runs the whole removal inside ONE transaction (atomic)", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("IDOR/idempotent: a non-member creator is a no-op (no further writes)", async () => {
    // Not a member of this org → deleteMany matched nothing.
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 0 });

    const result = await removeCreatorFromOrg(ORG, "someone-elses-creator");

    expect(result).toEqual({
      removed: false,
      detachedAccounts: 0,
      unlinkedCampaigns: 0,
      removedPayoutInfo: 0,
      removedInspirationSources: 0,
    });
    expect(mockPrisma.connectedAccount.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.creatorPayoutInfo.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaignRefreshLink.deleteMany).not.toHaveBeenCalled();
  });

  it("concurrent/double remove is safe: count===0 → removed:false, no throw (no 500)", async () => {
    // First call removes (count 1).
    mockPrisma.brandMembership.deleteMany.mockResolvedValueOnce({ count: 1 });
    const first = await removeCreatorFromOrg(ORG, CREATOR);
    expect(first.removed).toBe(true);

    // Second/concurrent call: the membership is already gone → deleteMany
    // matches nothing. The OLD findUnique-then-delete would have thrown a
    // Prisma "record not found" here (→ 500); deleteMany returns count 0.
    mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 0 });
    const second = await removeCreatorFromOrg(ORG, CREATOR);
    expect(second.removed).toBe(false);
    expect(second.detachedAccounts).toBe(0);
  });

  it("reports zeroed sub-counts when there is nothing to clean beyond membership", async () => {
    mockPrisma.connectedAccount.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.campaign.findMany.mockImplementation(
      async ({ where }: { where: { userId?: string | { not: string } } }) => {
        if (typeof where.userId === "string") return []; // no own campaigns
        return []; // no other campaigns
      },
    );
    mockPrisma.creatorPayoutInfo.deleteMany.mockResolvedValue({ count: 0 });

    const result = await removeCreatorFromOrg(ORG, CREATOR);

    expect(result).toEqual({
      removed: true,
      detachedAccounts: 0,
      unlinkedCampaigns: 0,
      removedPayoutInfo: 0,
      removedInspirationSources: 0,
    });
    // Membership is still deleted even with nothing else to clean.
    expect(mockPrisma.brandMembership.deleteMany).toHaveBeenCalledTimes(1);
    // No campaign ids → no unlink updateMany, no inspiration deletes.
    expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
  });

  // ── Opportunities forced-decline (plan §2.5/§8) — CJ-1 serialization ─────────
  it("force-declines each removed member's PENDING/ACCEPTED app per-row, stamping remover + decisionVersion++", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-1", opportunityId: "opp-1", opportunity: { title: "Gig A" } },
      { id: "app-2", opportunityId: "opp-2", opportunity: { title: "Gig B" } },
    ]);
    mockPrisma.communityOpportunityApplication.update
      .mockResolvedValueOnce({ decisionVersion: 1 })
      .mockResolvedValueOnce({ decisionVersion: 3 });

    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");

    // Only this creator's PENDING/ACCEPTED apps IN THIS org are captured.
    expect(mockPrisma.communityOpportunityApplication.findMany).toHaveBeenCalledWith({
      where: {
        communityId: ORG,
        applicantId: CREATOR,
        status: { in: ["PENDING", "ACCEPTED"] },
      },
      select: {
        id: true,
        opportunityId: true,
        opportunity: { select: { title: true } },
      },
    });
    // Each app declined via a PER-ROW update that RETURNS the committed version.
    expect(mockPrisma.communityOpportunityApplication.update).toHaveBeenCalledTimes(2);
    expect(mockPrisma.communityOpportunityApplication.update).toHaveBeenCalledWith({
      where: { id: "app-1" },
      data: {
        status: "DECLINED",
        decidedAt: expect.any(Date),
        decidedByUserId: "remover-1",
        decisionVersion: { increment: 1 },
      },
      select: { decisionVersion: true },
    });
  });

  it("CJ-1 fix #2: locks EACH affected opportunity FOR UPDATE (deterministic id order) before declining", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-2", opportunityId: "opp-zeta", opportunity: { title: "Z" } },
      { id: "app-1", opportunityId: "opp-alpha", opportunity: { title: "A" } },
    ]);

    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");

    // The opportunity FOR UPDATE locks are raw queries; collect their bound
    // opportunity ids from the $queryRaw calls that target CommunityOpportunity.
    const oppLockIds: string[] = [];
    for (const call of mockPrisma.$queryRaw.mock.calls) {
      const strings = call[0] as TemplateStringsArray;
      const sql = strings.join("?");
      if (sql.includes('FROM "CommunityOpportunity"')) {
        oppLockIds.push(call[1] as string); // first interpolated param = opportunityId
      }
    }
    // Both distinct opportunities are locked, in sorted (deterministic) id order.
    expect(oppLockIds).toEqual(["opp-alpha", "opp-zeta"]);
  });

  it("CJ-1 fix #3: the post-commit notify version is the COMMITTED decisionVersion (not the stale pre-read)", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-1", opportunityId: "opp-1", opportunity: { title: "Gig A" } },
    ]);
    // The committed write returns version 5 (e.g. a concurrent bump happened) —
    // the notify MUST use 5, never a pre-update `read + 1`.
    mockPrisma.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 5 });

    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");

    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "app-1",
        status: "DECLINED",
        decisionVersion: 5,
      }),
    );
  });

  it("defaults decidedByUserId to null when no remover id is threaded", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-1", opportunityId: "opp-1", opportunity: { title: "Gig A" } },
    ]);
    mockPrisma.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 1 });

    await removeCreatorFromOrg(ORG, CREATOR);

    expect(mockPrisma.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ decidedByUserId: null }),
      }),
    );
  });

  it("no PENDING/ACCEPTED apps → no forced-decline update, no opportunity lock, no notify", async () => {
    // findMany defaults to [] in beforeEach.
    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");
    expect(mockPrisma.communityOpportunityApplication.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
    // No CommunityOpportunity FOR UPDATE lock was taken (no affected apps).
    const oppLocks = mockPrisma.$queryRaw.mock.calls.filter((c) =>
      (c[0] as TemplateStringsArray).join("?").includes('FROM "CommunityOpportunity"'),
    );
    expect(oppLocks).toHaveLength(0);
  });

  // ── J2-5 (CJV-2 / codex #5): a concurrent leader decline landing in the
  //    findMany→opportunity-lock window must NOT be re-declined (no redundant
  //    version bump, no duplicate notify). The under-lock re-read gates it. ──────
  it("J2-5: a row a leader ALREADY declined in the read→lock window is skipped — exactly ONE transition + ONE notify", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-open", opportunityId: "opp-1", opportunity: { title: "Gig A" } },
      { id: "app-raced", opportunityId: "opp-2", opportunity: { title: "Gig B" } },
    ]);
    // Under-lock re-read: app-open is still ACCEPTED; app-raced was DECLINED by a
    // concurrent leader decision between the findMany and our opportunity lock.
    mockPrisma.communityOpportunityApplication.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "app-raced" ? { status: "DECLINED" } : { status: "ACCEPTED" },
    );
    mockPrisma.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 2 });

    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");

    // ONLY the still-open row transitioned — the already-declined row was NOT
    // re-updated (no redundant decisionVersion bump).
    expect(mockPrisma.communityOpportunityApplication.update).toHaveBeenCalledTimes(1);
    expect(mockPrisma.communityOpportunityApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "app-open" } }),
    );
    // And exactly ONE forced-decline notification (never a duplicate for the
    // already-declined row).
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "app-open" }),
    );
  });

  it("J2-5: a row concurrently DELETED (re-read misses) is skipped, no P2025, no notify", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-gone", opportunityId: "opp-1", opportunity: { title: "Gig A" } },
    ]);
    // The row vanished between findMany and the under-lock re-read.
    mockPrisma.communityOpportunityApplication.findUnique.mockResolvedValue(null);

    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");

    // No unconditional update (which would throw P2025 — not retryable — and roll
    // the whole removal back), no notify.
    expect(mockPrisma.communityOpportunityApplication.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  // ── J2-4 (CJV-3 / codex #4): descriptors are per-attempt — a rolled-back retry
  //    attempt must not leak its notifications into the committed dispatch. ──────
  it("J2-4: a retried (P2034) attempt does not leak its forced-decline notify — only the committed attempt dispatches", async () => {
    mockPrisma.communityOpportunityApplication.findMany.mockResolvedValue([
      { id: "app-1", opportunityId: "opp-1", opportunity: { title: "Gig A" } },
    ]);
    mockPrisma.communityOpportunityApplication.update.mockResolvedValue({ decisionVersion: 1 });

    let attempt = 0;
    mockPrisma.$transaction.mockImplementation(
      async (cb: (tx: unknown) => unknown) => {
        attempt += 1;
        const out = await cb(mockPrisma); // the callback still builds descriptors
        if (attempt === 1) {
          // A write-conflict AFTER the callback returned rolls this attempt back.
          throw Object.assign(new Error("conflict"), { code: "P2034" });
        }
        return out;
      },
    );

    await removeCreatorFromOrg(ORG, CREATOR, "remover-1");

    // Two attempts ran (the first rolled back), but the removed creator is
    // notified EXACTLY ONCE — the first attempt's descriptors were discarded, not
    // accumulated onto an outer array (the pre-J2-4 leak → double notify).
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "app-1", status: "DECLINED", decisionVersion: 1 }),
    );
  });

  // ── (J10-2) tx budget + P2028 translation. These live INSIDE the main describe
  //    so the beforeEach (clearAllMocks + the removal mock defaults) applies. ──
  it("pins the explicit tx budget (60s timeout, 10s maxWait) on the removal tx", async () => {
    await removeCreatorFromOrg(ORG, CREATOR);
    // Second arg to prisma.$transaction is the options object (first is the cb).
    const opts = mockPrisma.$transaction.mock.calls[0][1] as {
      timeout?: number;
      maxWait?: number;
    };
    expect(opts).toMatchObject({ timeout: 60_000, maxWait: 10_000 });
  });

  // (J11-F2) EXPLICIT-ACCEPT policy test for THIS budget site: waiter budget ==
  // holder budget (both 60s), so a full-budget wait on the advisory lock is
  // INTENTIONALLY translated to a retryable conflict (→ 409 at both caller routes)
  // rather than the budget being grown to leave teardown headroom (a 60s request
  // already brushes platform request limits). P2028 is the "waited the full budget"
  // signal; RemoveCreatorConflictError is the typed retryable the routes map to 409.
  it("translates a terminal P2028 into a typed RemoveCreatorConflictError — never leaks the raw Prisma error to the caller routes (which withJsonErrorBoundary would 500)", async () => {
    // P2028 is NOT retryable (isRetryableTxConflict is P2034/40001/40P01 only), so
    // withOpportunityTxRetry rethrows it on the first attempt → the engine's catch
    // translates it.
    mockPrisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        "Transaction API error: Transaction already closed (timeout)",
        { code: "P2028", clientVersion: "6.3.1" },
      ),
    );

    const err = await removeCreatorFromOrg(ORG, CREATOR).catch((e) => e);
    expect(err).toBeInstanceOf(RemoveCreatorConflictError);
    expect(err).not.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((err as RemoveCreatorConflictError).creatorId).toBe(CREATOR);
    expect((err as RemoveCreatorConflictError).orgId).toBe(ORG);
    // P2028 is terminal here — the tx was only attempted once (no retry).
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("a non-P2028 error still propagates UNCHANGED (not masked as a conflict)", async () => {
    mockPrisma.$transaction.mockRejectedValueOnce(new Error("db exploded"));
    const err = await removeCreatorFromOrg(ORG, CREATOR).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(RemoveCreatorConflictError);
    expect((err as Error).message).toBe("db exploded");
  });

  /**
   * (4c) Stale EditorAssignment teardown.
   *
   * Removing a creator from an org deletes their BrandMembership, but the
   * editor<->creator link is a SEPARATE row. Leaving it behind splits the
   * consumers in two:
   *
   *   - re-scoped by org membership, so UNAFFECTED by a stale row:
   *       lib/editor/auth.ts requireEditor        (brandId + creatorMemberships)
   *       lib/editor/assignments.ts getOrgEditorData        (brandId)
   *       lib/editor/leader-overview.ts (x2)                (brandId)
   *       lib/editor/creator-roster.ts                      (brandId in orgIds)
   *       worker/editor-trend-alerts.ts                     (brandId)
   *   - keyed on creatorUserId ALONE, so BROKEN by a stale row:
   *       lib/editor/editing-access.ts resolveSendClipsAccess
   *       lib/notification-service.ts notifyEditorsVideoHandedOff
   *       lib/notification-service.ts notifyEditorsRevisionRequested
   *       lib/editor/raw-footage-signal.ts resolveFootageNotifyTargets
   *
   * The sibling teardown (admin Ultra brand-move) already clears these rows;
   * this path did not. These tests pin the fix at the source.
   */
  describe("removeCreatorFromOrg — stale editor-assignment teardown (4c)", () => {
    beforeEach(() => {
      mockPrisma.editorAssignment.deleteMany.mockResolvedValue({ count: 1 });
    });

    it("deletes the creator's editor links for THIS org, inside the same tx", async () => {
      await removeCreatorFromOrg(ORG, CREATOR);
      expect(mockPrisma.editorAssignment.deleteMany).toHaveBeenCalledWith({
        where: { brandId: ORG, creatorUserId: CREATOR },
      });
      // One transaction — the link teardown commits atomically with the
      // membership delete, never as a separate best-effort write.
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it("is ORG-SCOPED: never a blanket delete across the creator's other orgs", async () => {
      await removeCreatorFromOrg(ORG, CREATOR);
      const where = mockPrisma.editorAssignment.deleteMany.mock.calls[0][0].where;
      // A creator may staff several orgs; removing them from ORG must not strip
      // another org's editor link. `brandId` is the load-bearing half.
      expect(where.brandId).toBe(ORG);
      expect(where.creatorUserId).toBe(CREATOR);
    });

    it("does NOT run when the creator was not a member (IDOR-safe no-op)", async () => {
      mockPrisma.brandMembership.deleteMany.mockResolvedValue({ count: 0 });
      const result = await removeCreatorFromOrg(ORG, CREATOR);
      expect(result.removed).toBe(false);
      expect(mockPrisma.editorAssignment.deleteMany).not.toHaveBeenCalled();
    });

    it("runs AFTER the membership claim, so a lost race tears nothing down", async () => {
      await removeCreatorFromOrg(ORG, CREATOR);
      const claimAt =
        mockPrisma.brandMembership.deleteMany.mock.invocationCallOrder[0];
      const linkAt =
        mockPrisma.editorAssignment.deleteMany.mock.invocationCallOrder[0];
      expect(claimAt).toBeLessThan(linkAt);
    });
  });
});

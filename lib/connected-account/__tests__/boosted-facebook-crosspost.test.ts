import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(), campaign: { findUnique: vi.fn() }, connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
  scheduledPost: { findUnique: vi.fn() }, postTarget: { findMany: vi.fn(), updateMany: vi.fn() },
}));
const lock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } }));
vi.mock("@/lib/swello/instagram-settings", () => ({ lockSwelloInstagramInTx: lock }));
import { saveBoostedFacebookCrosspost, inheritBoostedFacebookCrosspostForNewTargets } from "../boosted-facebook-crosspost";
import { SwelloTikTokSettingsRefusal } from "@/lib/swello/tiktok-settings";
const input = { campaignId: "c1", connectedAccountId: "ig1", boostedFacebookCrosspost: true };
beforeEach(() => {
  vi.resetAllMocks();
  db.campaign.findUnique.mockResolvedValue({ userId: "u1", fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null });
  db.connectedAccount.findFirst.mockResolvedValue({ id: "ig1" });
  db.scheduledPost.findUnique.mockResolvedValue({ userId: "u1", premiumRail: true, campaignId: "c1", publishTransport: null, publishHandoff: null });
  db.postTarget.findMany.mockResolvedValue([]);
});
it.each([true, false])("persists explicit=%s only on the scoped Instagram connection", async boostedFacebookCrosspost => {
  expect(await saveBoostedFacebookCrosspost({ ...input, boostedFacebookCrosspost })).toMatchObject({ ok: true, boostedFacebookCrosspost });
  expect(db.connectedAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ig1", userId: "u1", campaignId: "c1", provider: "PARTNER", platform: "INSTAGRAM", disconnectedAt: null } }));
  expect(db.connectedAccount.update).toHaveBeenCalledWith({ where: { id: "ig1" }, data: { boostedFacebookCrosspost } });
  expect(lock).toHaveBeenCalledTimes(boostedFacebookCrosspost ? 1 : 0);
  expect(db.postTarget.updateMany).not.toHaveBeenCalled();
});
it("refuses true if current mapping/capability validation fails", async () => {
  lock.mockRejectedValue(new SwelloTikTokSettingsRefusal());
  await expect(saveBoostedFacebookCrosspost(input)).rejects.toMatchObject({ reason: "FACEBOOK_NOT_LINKED" });
  expect(db.connectedAccount.update).not.toHaveBeenCalled();
});
it("refuses a normal campaign", async () => {
  db.campaign.findUnique.mockResolvedValue({ userId: "u1", fulfilment: "NORMAL" });
  await expect(saveBoostedFacebookCrosspost(input)).rejects.toMatchObject({ reason: "NOT_BOOSTED" });
  expect(db.connectedAccount.update).not.toHaveBeenCalled();
});
it("refuses a missing or wrong-scope Instagram account", async () => {
  db.connectedAccount.findFirst.mockResolvedValue(null);
  await expect(saveBoostedFacebookCrosspost({ ...input, boostedFacebookCrosspost: false })).rejects.toMatchObject({ reason: "ACCOUNT_NOT_AVAILABLE" });
  expect(db.connectedAccount.update).not.toHaveBeenCalled();
});
it("copies boolean defaults only into new null targets, never replacing explicit per-post intent", async () => {
  db.postTarget.findMany.mockResolvedValue([
    { id: "true", connectedAccount: { boostedFacebookCrosspost: true } },
    { id: "false", connectedAccount: { boostedFacebookCrosspost: false } },
    { id: "unknown", connectedAccount: { boostedFacebookCrosspost: null } },
  ]);
  await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["true", "false", "unknown"] });
  expect(db.postTarget.findMany.mock.calls[0][0].where).toMatchObject({ igFacebookCrosspost: null, connectedAccount: { platform: "INSTAGRAM", provider: "PARTNER", userId: "u1", campaignId: "c1" } });
  expect(db.postTarget.updateMany.mock.calls).toEqual([
    [{ where: { id: "true", scheduledPostId: "p1", igFacebookCrosspost: null }, data: { igFacebookCrosspost: true } }],
    [{ where: { id: "false", scheduledPostId: "p1", igFacebookCrosspost: null }, data: { igFacebookCrosspost: false } }],
  ]);
});
it.each([{ premiumRail: false }, { publishTransport: "SWELLO" }, { publishHandoff: "SHEET_WRITTEN" }, { userId: "other" }])("never changes native, owned, or wrong-user posts: %j", async overrides => {
  db.scheduledPost.findUnique.mockResolvedValue({ userId: "u1", premiumRail: true, campaignId: "c1", ...overrides });
  await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["new-target"] });
  expect(db.postTarget.findMany).not.toHaveBeenCalled();
});
it("inherits for a freshly created pending Drive post while preserving explicit false", async () => {
  db.scheduledPost.findUnique.mockResolvedValue({ userId: "u1", premiumRail: true, campaignId: "c1", publishTransport: "SWELLO_PENDING", publishHandoff: null });
  const targets = [{ id: "new", igFacebookCrosspost: null as boolean | null }, { id: "explicit-off", igFacebookCrosspost: false as boolean | null }];
  db.postTarget.findMany.mockImplementation(async ({ where }) => targets.filter(t => t.igFacebookCrosspost === where.igFacebookCrosspost).map(t => ({ ...t, connectedAccount: { boostedFacebookCrosspost: true } })));
  db.postTarget.updateMany.mockImplementation(async ({ where, data }) => {
    const target = targets.find(t => t.id === where.id && t.igFacebookCrosspost === where.igFacebookCrosspost);
    if (target) target.igFacebookCrosspost = data.igFacebookCrosspost;
    return { count: target ? 1 : 0 };
  });
  await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true });
  expect(targets).toEqual([{ id: "new", igFacebookCrosspost: true }, { id: "explicit-off", igFacebookCrosspost: false }]);
});

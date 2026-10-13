import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(), campaign: { findUnique: vi.fn(), update: vi.fn() }, connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
  scheduledPost: { findUnique: vi.fn() }, postTarget: { findMany: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } }));
import { saveBoostedFacebookCrosspost, inheritBoostedFacebookCrosspostForNewTargets, partnerInstagramFacebookDefault } from "../boosted-facebook-crosspost";

const input = { campaignId: "c1", connectedAccountId: "ig1", boostedFacebookCrosspost: true };
const POST = { userId: "u1", premiumRail: true, campaignId: "c1", publishTransport: null, publishHandoff: null, campaign: { boostedFacebookCrosspost: true } };
const mapped = (facebookLinked: boolean | null) => ({ swelloAccountMapping: { facebookLinked } });

beforeEach(() => {
  vi.resetAllMocks();
  db.campaign.findUnique.mockResolvedValue({ userId: "u1", fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null });
  db.connectedAccount.findFirst.mockResolvedValue({ id: "ig1" });
  db.scheduledPost.findUnique.mockResolvedValue(POST);
  db.postTarget.findMany.mockResolvedValue([]);
  db.postTarget.updateMany.mockResolvedValue({ count: 1 });
});

describe("saveBoostedFacebookCrosspost (admin writer)", () => {
  it.each([true, false])("writes %s to the deal row, never to ConnectedAccount", async boostedFacebookCrosspost => {
    expect(await saveBoostedFacebookCrosspost({ ...input, boostedFacebookCrosspost })).toEqual({ ok: true, connectedAccountId: "ig1", boostedFacebookCrosspost });
    expect(db.connectedAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ig1", userId: "u1", campaignId: "c1", provider: "PARTNER", platform: "INSTAGRAM", disconnectedAt: null } }));
    expect(db.campaign.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: { boostedFacebookCrosspost } });
    expect(db.connectedAccount.update).not.toHaveBeenCalled();
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
  });
  it("accepts true while Facebook is not linked (no link gate in the writer)", async () => {
    // No Swello mapping is consulted at all: the stored intent may be ON before the link exists.
    await expect(saveBoostedFacebookCrosspost(input)).resolves.toMatchObject({ ok: true, boostedFacebookCrosspost: true });
    expect(db.campaign.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: { boostedFacebookCrosspost: true } });
  });
  it("locks User, then Campaign, then ConnectedAccount", async () => {
    await saveBoostedFacebookCrosspost(input);
    const sql = db.$queryRaw.mock.calls.map(call => (call[0] as TemplateStringsArray).join("?"));
    expect(sql.map(s => s.match(/FROM "(\w+)"/)?.[1])).toEqual(["User", "Campaign", "ConnectedAccount"]);
  });
  it("refuses a normal deal", async () => {
    db.campaign.findUnique.mockResolvedValue({ userId: "u1", fulfilment: "NORMAL" });
    await expect(saveBoostedFacebookCrosspost(input)).rejects.toMatchObject({ reason: "NOT_BOOSTED" });
    expect(db.campaign.update).not.toHaveBeenCalled();
  });
  it("refuses a missing or wrong-scope Instagram account", async () => {
    db.connectedAccount.findFirst.mockResolvedValue(null);
    await expect(saveBoostedFacebookCrosspost({ ...input, boostedFacebookCrosspost: false })).rejects.toMatchObject({ reason: "ACCOUNT_NOT_AVAILABLE" });
    expect(db.campaign.update).not.toHaveBeenCalled();
  });
});

describe("inheritBoostedFacebookCrosspostForNewTargets (the one choke point)", () => {
  it.each([
    { deal: true, linked: true, expected: true },
    { deal: true, linked: false, expected: false },
    { deal: true, linked: null, expected: false },
    { deal: false, linked: true, expected: false },
    { deal: false, linked: false, expected: false },
  ])("deal $deal + facebookLinked $linked writes $expected", async ({ deal, linked, expected }) => {
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST, campaign: { boostedFacebookCrosspost: deal } });
    db.postTarget.findMany.mockResolvedValue([{ id: "t1", connectedAccount: mapped(linked) }]);
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["t1"] })).toBe(1);
    expect(db.postTarget.updateMany.mock.calls).toEqual([
      [{ where: { id: "t1", scheduledPostId: "p1", igFacebookCrosspost: null }, data: { igFacebookCrosspost: expected } }],
    ]);
  });
  it("returns how many targets it stamped: the sum of the updateMany counts", async () => {
    db.postTarget.findMany.mockResolvedValue([
      { id: "t1", connectedAccount: mapped(true) }, { id: "t2", connectedAccount: mapped(false) },
      { id: "t3", connectedAccount: mapped(true) }, { id: "t4", connectedAccount: { swelloAccountMapping: null } },
    ]);
    // t3 was filled by a concurrent writer between the read and the stamp: count 0.
    db.postTarget.updateMany.mockImplementation(async ({ where }) => ({ count: where.id === "t3" ? 0 : 1 }));
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true })).toBe(2);
    expect(db.postTarget.updateMany).toHaveBeenCalledTimes(3);
  });
  it("returns 0 when nothing is stamped", async () => {
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true })).toBe(0);
    db.postTarget.findMany.mockResolvedValue([{ id: "t1", connectedAccount: { swelloAccountMapping: null } }]);
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true })).toBe(0);
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST, publishTransport: "SWELLO" });
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true })).toBe(0);
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: [] })).toBe(0);
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
  });
  it("reads the deal default from the post's campaign and the link from the Swello mapping", async () => {
    await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["t1"] });
    expect(db.scheduledPost.findUnique.mock.calls[0][0].select).toMatchObject({ campaign: { select: { boostedFacebookCrosspost: true } } });
    const query = db.postTarget.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ igFacebookCrosspost: null, connectedAccount: { platform: "INSTAGRAM", provider: "PARTNER", userId: "u1", campaignId: "c1", disconnectedAt: null } });
    expect(query.select).toEqual({ id: true, connectedAccount: { select: { swelloAccountMapping: { select: { facebookLinked: true } } } } });
  });
  it("leaves a target with no Swello mapping NULL", async () => {
    db.postTarget.findMany.mockResolvedValue([{ id: "t1", connectedAccount: { swelloAccountMapping: null } }]);
    await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["t1"] });
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
  });
  it("never touches an existing explicit true or false target (NULL targets only)", async () => {
    // A stateful fake: findMany honours the where filter, like the real query does.
    const targets = [
      { id: "new", igFacebookCrosspost: null as boolean | null },
      { id: "explicit-on", igFacebookCrosspost: true as boolean | null },
      { id: "explicit-off", igFacebookCrosspost: false as boolean | null },
    ];
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST, campaign: { boostedFacebookCrosspost: false } });
    db.postTarget.findMany.mockImplementation(async ({ where }) => targets
      .filter(t => !("igFacebookCrosspost" in where) || t.igFacebookCrosspost === where.igFacebookCrosspost)
      .map(t => ({ id: t.id, connectedAccount: mapped(true) })));
    db.postTarget.updateMany.mockImplementation(async ({ where, data }) => {
      const target = targets.find(t => t.id === where.id && (!("igFacebookCrosspost" in where) || t.igFacebookCrosspost === where.igFacebookCrosspost));
      if (target) target.igFacebookCrosspost = data.igFacebookCrosspost;
      return { count: target ? 1 : 0 };
    });
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true })).toBe(1);
    expect(targets).toEqual([
      { id: "new", igFacebookCrosspost: false },
      { id: "explicit-on", igFacebookCrosspost: true },
      { id: "explicit-off", igFacebookCrosspost: false },
    ]);
  });
  it.each([
    { premiumRail: false }, { publishTransport: "SWELLO" }, { publishHandoff: "SHEET_WRITTEN" }, { userId: "other" }, { campaignId: null },
  ])("never changes native, owned, handed-off or wrong-user posts: %j", async overrides => {
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST, ...overrides });
    db.postTarget.findMany.mockResolvedValue([{ id: "t1", connectedAccount: mapped(true) }]);
    expect(await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["t1"] })).toBe(0);
    expect(db.postTarget.findMany).not.toHaveBeenCalled();
    expect(db.postTarget.updateMany).not.toHaveBeenCalled();
  });
  it("stamps a SWELLO_PENDING post (the owner authorization releases)", async () => {
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST, publishTransport: "SWELLO_PENDING" });
    db.postTarget.findMany.mockResolvedValue([{ id: "t1", connectedAccount: mapped(true) }]);
    await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", createdPost: true });
    expect(db.postTarget.updateMany).toHaveBeenCalledWith({ where: { id: "t1", scheduledPostId: "p1", igFacebookCrosspost: null }, data: { igFacebookCrosspost: true } });
  });
  it("scopes targets to the post's own deal, so another deal's account is untouched", async () => {
    // Stateful fake of the relation filter: only accounts on the post's deal match.
    const accounts = [{ id: "t-own", campaignId: "c1" }, { id: "t-other", campaignId: "c2" }];
    db.postTarget.findMany.mockImplementation(async ({ where }) => accounts
      .filter(a => a.campaignId === where.connectedAccount.campaignId)
      .map(a => ({ id: a.id, connectedAccount: mapped(true) })));
    await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: ["t-own", "t-other"] });
    expect(db.postTarget.updateMany.mock.calls.map(call => call[0].where.id)).toEqual(["t-own"]);
  });
  it("does nothing for an empty new-target list", async () => {
    await inheritBoostedFacebookCrosspostForNewTargets(db as never, { scheduledPostId: "p1", userId: "u1", newTargetIds: [] });
    expect(db.scheduledPost.findUnique).not.toHaveBeenCalled();
  });
});

describe("partnerInstagramFacebookDefault (serializer helper)", () => {
  it.each([
    { platform: "INSTAGRAM", provider: "PARTNER", deal: true, expected: true },
    { platform: "INSTAGRAM", provider: "PARTNER", deal: false, expected: false },
    { platform: "INSTAGRAM", provider: "META_DIRECT", deal: true, expected: null },
    { platform: "TIKTOK", provider: "PARTNER", deal: true, expected: null },
    { platform: "FACEBOOK", provider: "PARTNER", deal: true, expected: null },
  ])("$platform/$provider with deal $deal gives $expected", ({ platform, provider, deal, expected }) => {
    expect(partnerInstagramFacebookDefault({ platform, provider }, deal)).toBe(expected);
  });
});

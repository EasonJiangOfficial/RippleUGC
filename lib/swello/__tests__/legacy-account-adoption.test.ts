import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ transaction: vi.fn(), campaign: vi.fn(), owner: vi.fn(), accounts: vi.fn(), mappings: vi.fn(), targets: vi.fn(), posts: vi.fn(), update: vi.fn(), create: vi.fn(), lock: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction } }));
import { reconcileSwelloLegacyAccounts } from "../legacy-account-adoption";
const plan = { campaignId: "c", creatorUserId: "u", remoteCreatorId: 19, accounts: [{ connectedAccountId: "a", remoteAccountId: 470, platform: "INSTAGRAM" as const }] };
const remote = () => Promise.resolve({ data: { creators: [{ id: 19, name: "not a join key", status: "active", accounts: [{ id: 470, platform: "instagram", username: "different.name", schedulable: true, unschedulable_reason: null, facebook_linked: false }] }], unassigned_accounts: [] } });
beforeEach(() => {
  vi.resetAllMocks();
  f.campaign.mockResolvedValue({ id: "c", userId: "u", fulfilment: "BOOSTED", archivedAt: null, user: { role: "CREATOR" } });
  f.owner.mockResolvedValue({ id: "m", campaignId: "c", creatorUserId: "u", remoteCreatorId: 19, revokedAt: null });
  f.accounts.mockResolvedValue([{ id: "a", campaignId: "c", userId: "u", platform: "INSTAGRAM", provider: "PARTNER", accessToken: "", refreshToken: null, tokenExpiresAt: null, platformUserId: "partner:old", providerAccountId: null, disconnectedAt: null, boostedFacebookCrosspost: null }]);
  f.mappings.mockResolvedValue([]); f.targets.mockResolvedValue([]); f.posts.mockResolvedValue([]); f.update.mockResolvedValue({ count: 1 });
  f.transaction.mockImplementation(async cb => cb({ $queryRaw: f.lock, campaign: { findUnique: f.campaign }, swelloCreatorMapping: { findUnique: f.owner }, connectedAccount: { findMany: f.accounts, updateMany: f.update }, swelloAccountMapping: { findMany: f.mappings, create: f.create }, postTarget: { findMany: f.targets }, scheduledPost: { findMany: f.posts } }));
});
it("defaults to dry run and never writes", async () => {
  expect(await reconcileSwelloLegacyAccounts(plan, remote)).toMatchObject({ dryRun: true, accounts: [{ outcome: "would_adopt" }] });
  expect(f.update).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
});
it("adopts the same ID without username matching, target writes, or consent changes", async () => {
  expect(await reconcileSwelloLegacyAccounts(plan, remote, { apply: true })).toMatchObject({ accounts: [{ outcome: "adopted" }] });
  expect(f.update.mock.calls[0][0].data).toEqual({ platformUserId: "partner:swello:470", providerAccountId: "470" });
  expect(f.update.mock.calls[0][0].where).toMatchObject({ refreshToken: null, tokenExpiresAt: null });
  expect(f.create.mock.calls[0][0].data).toMatchObject({ connectedAccountId: "a", remoteAccountId: 470, facebookLinked: false });
});
it.each([{ userId: "other" }, { provider: "POST_FOR_ME" }, { disconnectedAt: new Date() }, { providerAccountId: "999" }, { refreshToken: "residual" }, { refreshToken: "" }, { tokenExpiresAt: new Date() }])("refuses unsafe local identity %j", async patch => {
  const [a] = await f.accounts(); f.accounts.mockResolvedValue([{ ...a, ...patch }]);
  await expect(reconcileSwelloLegacyAccounts(plan, remote, { apply: true })).rejects.toThrow();
  expect(f.update).not.toHaveBeenCalled();
});
it("refuses an incomplete feed before a transaction", async () => {
  await expect(reconcileSwelloLegacyAccounts(plan, async () => ({ ...await remote(), complete: false }))).rejects.toThrow();
  expect(f.transaction).not.toHaveBeenCalled();
});
it("refuses mismatched creator ownership", async () => {
  f.owner.mockResolvedValue({ id: "m", creatorUserId: "other", remoteCreatorId: 19, campaignId: "c" });
  await expect(reconcileSwelloLegacyAccounts(plan, remote)).rejects.toThrow();
});
it("refuses a remote identity already mapped elsewhere", async () => {
  f.mappings.mockResolvedValue([{ id: "x", remoteAccountId: 470, connectedAccountId: "other" }]);
  await expect(reconcileSwelloLegacyAccounts(plan, remote, { apply: true })).rejects.toThrow();
  expect(f.update).not.toHaveBeenCalled();
});
it("replays only the exact adopted identity without writes", async () => {
  const [a] = await f.accounts(); f.accounts.mockResolvedValue([{ ...a, platformUserId: "partner:swello:470", providerAccountId: "470" }]);
  f.mappings.mockResolvedValue([{ id: "am", connectedAccountId: "a", remoteAccountId: 470, creatorMappingId: "m", platform: "INSTAGRAM" }]);
  expect(await reconcileSwelloLegacyAccounts(plan, remote, { apply: true })).toMatchObject({ accounts: [{ outcome: "already_adopted" }] });
  expect(f.update).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
});
it.each([{ userId: "other" }, { campaignId: "other" }, { publishJobId: "queued" }, { status: "PUBLISHING" }])("refuses unsafe existing targets %j", async patch => {
  f.targets.mockResolvedValue([{ id: "t", scheduledPostId: "p", status: "SCHEDULED", autoRetryAt: null }]);
  f.posts.mockResolvedValue([{ id: "p", userId: "u", campaignId: "c", status: "SCHEDULED", publishJobId: null, ...patch }]);
  await expect(reconcileSwelloLegacyAccounts(plan, remote, { apply: true })).rejects.toThrow("TARGET_SCOPE_OR_INFLIGHT");
  expect(f.update).not.toHaveBeenCalled();
});
it("preserves same-campaign targets and refuses an armed target retry", async () => {
  f.targets.mockResolvedValue([{ id: "t", scheduledPostId: "p", status: "SCHEDULED", autoRetryAt: null }]);
  f.posts.mockResolvedValue([{ id: "p", userId: "u", campaignId: "c", status: "SCHEDULED", publishJobId: null }]);
  expect(await reconcileSwelloLegacyAccounts(plan, remote)).toMatchObject({ targetCount: 1 });
  f.targets.mockResolvedValue([{ id: "t", scheduledPostId: "p", status: "FAILED", autoRetryAt: new Date() }]);
  await expect(reconcileSwelloLegacyAccounts(plan, remote)).rejects.toThrow("TARGET_SCOPE_OR_INFLIGHT");
});
it("validates the entire batch before writing any account", async () => {
  const batch = { ...plan, accounts: [...plan.accounts, { connectedAccountId: "missing", remoteAccountId: 469, platform: "TIKTOK" }] };
  const feed = await remote(); feed.data.creators[0].accounts.push({ ...feed.data.creators[0].accounts[0], id: 469, platform: "tiktok" });
  await expect(reconcileSwelloLegacyAccounts(batch, async () => feed, { apply: true })).rejects.toThrow();
  expect(f.update).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
});
it("rejects a lost compare-and-swap instead of making a mapping", async () => {
  f.update.mockResolvedValue({ count: 0 });
  await expect(reconcileSwelloLegacyAccounts(plan, remote, { apply: true })).rejects.toThrow("CONCURRENT_CHANGE");
  expect(f.create).not.toHaveBeenCalled();
  expect(f.transaction.mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
});
it("takes parent locks before account locks", async () => {
  await reconcileSwelloLegacyAccounts(plan, remote);
  const sql = f.lock.mock.calls.map(([text]) => text.join("?"));
  expect(sql.slice(0, 4).map(s => s.match(/FROM "(\w+)"/)?.[1])).toEqual(["User", "Campaign", "SwelloCreatorMapping", "ConnectedAccount"]);
});

it("adopts IG+TT+YT+SNAPCHAT in one plan and stores trial reel eligibility on Instagram only", async () => {
  const four = { ...plan, accounts: [
    { connectedAccountId: "a", remoteAccountId: 470, platform: "INSTAGRAM" as const },
    { connectedAccountId: "b", remoteAccountId: 471, platform: "TIKTOK" as const },
    { connectedAccountId: "c", remoteAccountId: 472, platform: "YOUTUBE" as const },
    { connectedAccountId: "d", remoteAccountId: 747, platform: "SNAPCHAT" as const },
  ] };
  const [base] = await f.accounts();
  f.accounts.mockResolvedValue(four.accounts.map(a => ({ ...base, id: a.connectedAccountId, platform: a.platform, platformUserId: `partner:${a.connectedAccountId}` })));
  const feed = () => Promise.resolve({ data: { creators: [{ id: 19, name: "x", status: "active", accounts: [
    { id: 470, platform: "instagram", username: "i", schedulable: true, unschedulable_reason: null, facebook_linked: true, trial_reel_eligible: true },
    { id: 471, platform: "tiktok", username: "t", schedulable: true, unschedulable_reason: null, facebook_linked: false },
    { id: 472, platform: "youtube", username: "y", schedulable: true, unschedulable_reason: null, facebook_linked: false },
    { id: 747, platform: "snapchat", username: "kenthustles", schedulable: true, unschedulable_reason: null, facebook_linked: false },
  ] }], unassigned_accounts: [] } });
  expect((await reconcileSwelloLegacyAccounts(four, feed, { apply: true })).accounts.map(a => [a.platform, a.outcome])).toEqual([
    ["INSTAGRAM", "adopted"], ["TIKTOK", "adopted"], ["YOUTUBE", "adopted"], ["SNAPCHAT", "adopted"],
  ]);
  const created = f.create.mock.calls.map(c => c[0].data);
  expect(created.map(d => [d.platform, d.trialReelEligible, d.facebookLinked])).toEqual([
    ["INSTAGRAM", true, true], ["TIKTOK", null, null], ["YOUTUBE", null, null], ["SNAPCHAT", null, null],
  ]);
});
it("stores trialReelEligible null when an Instagram row omits it", async () => {
  await reconcileSwelloLegacyAccounts(plan, remote, { apply: true });
  expect(f.create.mock.calls[0][0].data.trialReelEligible).toBeNull();
});

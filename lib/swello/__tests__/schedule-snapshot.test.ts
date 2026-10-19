import { beforeEach, describe, expect, it, vi } from "vitest";
const trialGate = vi.hoisted(() => ({ unpaidTrialOverAt: vi.fn(() => false) }));
// The per-deal coverage check (owner 2026-10-19). Covered unless a case says not.
const coverage = vi.hoisted(() => ({ loadBoostedDealCoverage: vi.fn(async () => ({ boosted: true, covered: true })) }));
vi.mock("@/lib/plan/boosted-coverage", () => coverage);
vi.mock("@/lib/credits/effective-plan", () => ({ CREDIT_EFFECTIVE_PLAN_SELECT: {}, loadEffectivePlan: async () => "PRO" }));
vi.mock("@/lib/trial-gate", () => ({ unpaidTrialOverAt: trialGate.unpaidTrialOverAt }));
vi.mock("@/lib/plan/publish-routing", () => ({ isExternalHandoffPlan: () => true }));
vi.mock("@/lib/posts/approval-ready", () => ({ isApprovalVideoReady: () => true }));
vi.mock("@/lib/posts/editor-hold", () => ({ EDIT_HOLD_REQUEST_SELECT: {} }));
vi.mock("../operation-journal", () => ({ lockSwelloOperationScopeInTx: vi.fn() }));
import { lockSwelloOperationScopeInTx } from "../operation-journal";
import { buildSwelloScheduleSnapshotInTx } from "../schedule-snapshot";
import { buildSwelloBillingAllocation } from "../billing-allocation";
import { priceCredits } from "@/lib/credits/rates";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";

const now = new Date("2026-09-10T12:00:00Z");
function fixture(platform: string, settings = {}, user = {}, batch?: { status: string; autoEdit: boolean }, postOverrides = {}) {
  const target = { id: "target", connectedAccountId: "account", connectedAccount: { platform }, status: "SCHEDULED", providerPostId: null, platformPostId: null, publishedAt: null, igTrialReelType: null, tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false, youtubeTitle: null, youtubePrivacy: null, youtubeCategoryId: null, youtubeMadeForKids: null, ...settings };
  const tx = { $queryRaw: vi.fn(), scheduledPost: { findUnique: async () => ({ id: "post", userId: "user", campaignId: "campaign", videoId: "video", premiumRail: true, status: "SCHEDULED", scheduledAt: new Date(+now + 86_400_000), batchEditRequestId: batch ? "batch-1" : null, ...postOverrides }) }, user: { findUnique: async () => user }, editRequest: { findMany: async () => [], findUnique: async () => batch }, video: { findUnique: async () => ({ id: "video", userId: "user", storagePath: "synthetic.mp4", sizeBytes: BigInt(100), mimeType: "video/mp4", coverFrameMs: null, coverCrop: null }) }, postTarget: { findMany: async () => [target] }, swelloAccountMapping: { findUnique: async () => ({ id: "mapping" }) } };
  vi.mocked(lockSwelloOperationScopeInTx).mockResolvedValue({ id: "mapping", remoteAccountId: 287, platform } as never);
  return { tx, target, read: () => buildSwelloScheduleSnapshotInTx(tx as never, { userId: "user", scheduledPostId: "post" }, now) };
}
beforeEach(() => {
  vi.clearAllMocks();
  trialGate.unpaidTrialOverAt.mockReturnValue(false);
  coverage.loadBoostedDealCoverage.mockResolvedValue({ boosted: true, covered: true });
});

// ⛳ OWNER 2026-10-19: "u cant post more vids unless u switch it back to normal
// campaign". A PRO/MAX tier is not enough: a deal the plan no longer covers
// (past the ceiling, or a paid deal whose renewal failed) must never reach
// Swello. The snapshot is the one choke point every send path builds.
it("refuses PLAN_INELIGIBLE when the plan no longer covers Boosted posting on the deal", async () => {
  coverage.loadBoostedDealCoverage.mockResolvedValue({ boosted: true, covered: false });
  await expect(fixture("INSTAGRAM").read()).rejects.toMatchObject({ reason: "PLAN_INELIGIBLE" });
  expect(coverage.loadBoostedDealCoverage).toHaveBeenCalledWith("campaign", now, expect.anything());
});

it("refuses BOOSTED_DEAL_UNPAID when the plan includes the deal but its monthly charge has not gone through", async () => {
  coverage.loadBoostedDealCoverage.mockResolvedValue({ boosted: true, covered: false, reason: "UNPAID" } as never);
  await expect(fixture("INSTAGRAM").read()).rejects.toMatchObject({ reason: "BOOSTED_DEAL_UNPAID" });
});

it("keeps a delivered batch sibling behind attachment and video-anchor gates before Swello scheduling", async () => {
  const batch = { status: "DELIVERED", autoEdit: true };
  await expect(fixture("INSTAGRAM", {}, {}, batch, { videoId: null }).read()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  await expect(fixture("INSTAGRAM", {}, {}, batch, { reviewDecidedVideoId: "old-cut" }).read()).rejects.toMatchObject({ reason: "VIDEO_NOT_READY" });
  await expect(fixture("INSTAGRAM", {}, {}, batch, { reviewDecidedVideoId: "video" }).read()).resolves.toMatchObject({ scheduledPostId: "post" });
});

// Spec §2.1/§2.2 (owner, 2026-10-16): "Even without approval, it should still
// schedule it with Swello". A held post and its held targets are schedulable;
// approval is only the posting gate, never part of the paid source.
describe("a held (PENDING_APPROVAL) post is scheduled with Swello", () => {
  it("accepts a held post whose targets are held with it", async () => {
    const f = fixture("INSTAGRAM", { status: "PENDING_APPROVAL" }, {}, undefined, { status: "PENDING_APPROVAL" });
    await expect(f.read()).resolves.toMatchObject({ scheduledPostId: "post" });
  });
  it("refuses a target out of step with its post either way", async () => {
    await expect(fixture("INSTAGRAM", { status: "SCHEDULED" }, {}, undefined, { status: "PENDING_APPROVAL" }).read()).rejects.toMatchObject({ reason: "TARGET_NOT_READY" });
    await expect(fixture("INSTAGRAM", { status: "PENDING_APPROVAL" }).read()).rejects.toMatchObject({ reason: "TARGET_NOT_READY" });
  });
  it("still refuses every other status", async () => {
    for (const status of ["FAILED", "REJECTED", "CANCELLED", "PUBLISHED"]) {
      await expect(fixture("INSTAGRAM", { status }, {}, undefined, { status }).read()).rejects.toMatchObject({ reason: "POST_NOT_READY" });
    }
  });
  it("approving, denying or toggling approval never changes the paid source (no revoked intent)", async () => {
    const held = await fixture("INSTAGRAM", { status: "PENDING_APPROVAL" }, {}, undefined, { status: "PENDING_APPROVAL", creatorRequireApproval: true, reviewDecidedVideoId: null }).read();
    const approved = await fixture("INSTAGRAM", {}, {}, undefined, { status: "SCHEDULED", creatorRequireApproval: false, reviewDecidedVideoId: "video" }).read();
    expect(JSON.stringify(approved)).toBe(JSON.stringify(held));
    expect(held).not.toHaveProperty("approval");
  });
});

it("does not apply a stale creator trial boundary to a real full admin schedule", async () => {
  trialGate.unpaidTrialOverAt.mockReturnValue(true);

  await expect(fixture("INSTAGRAM", {}, { adminRole: "ADMIN" }).read()).resolves.toMatchObject({
    effectivePlan: "PRO",
  });
  expect(trialGate.unpaidTrialOverAt).not.toHaveBeenCalled();
});
it.each(["INSTAGRAM", "YOUTUBE"])("refuses a misplaced sound on %s rather than silently dropping intent", async platform => {
  await expect(fixture(platform, { tiktokSoundUrl: "https://www.tiktok.com/music/synthetic-1234567890" }).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});
it("includes a creator-selected TikTok sound but preserves the old no-sound representation", async () => {
  const f = fixture("TIKTOK", { swelloUseAccountDefaults: true });
  const old = await f.read();
  Object.assign(f.target, { tiktokSoundUrl: null });
  expect(await f.read()).toEqual(old);
  Object.assign(f.target, { tiktokSoundUrl: "https://www.tiktok.com/music/synthetic-1234567890" });
  expect((await f.read()).targets[0]).toMatchObject({ soundUrl: "https://www.tiktok.com/music/synthetic-1234567890" });
  expect(await f.read()).not.toEqual(old);
});
it.each([false, true])("hashes explicit Instagram Facebook crosspost=%s and supersedes retained Trial Reel choice", async facebook => {
  const f = fixture("INSTAGRAM", { igFacebookCrosspost: facebook, igTrialReelType: "manual" });
  vi.mocked(lockSwelloOperationScopeInTx).mockResolvedValue({ id: "mapping", remoteAccountId: 287, platform: "INSTAGRAM", facebookLinked: true } as never);
  const source = await f.read();
  expect(source.targets[0]).toMatchObject({ facebookCrosspost: facebook });
  expect(source.targets).toHaveLength(1);
  Object.assign(f.target, { igFacebookCrosspost: null });
  expect((await f.read()).targets[0]).not.toHaveProperty("facebookCrosspost");
});
it("ignores saved cover choices and Trial Reels disabled for Boosted", async () => {
  const f = fixture("INSTAGRAM", { igTrialReelType: "performance" });
  const originalVideo = await f.tx.video.findUnique();
  f.tx.video.findUnique = async () => ({ ...originalVideo, coverFrameMs: 1200, coverImagePath: "covers/synthetic.jpg", coverCrop: { z: 2 } } as never);
  expect((await f.read()).video).not.toHaveProperty("coverFrameMs");
  expect((await f.read()).targets[0]).not.toHaveProperty("igTrialReelType");
});
it.each([false, null])("degrades a Facebook-on target to Instagram-only when the current link is %s, billing 1 platform, and rebuilds identically", async facebookLinked => {
  const f = fixture("INSTAGRAM", { igFacebookCrosspost: true });
  vi.mocked(lockSwelloOperationScopeInTx).mockResolvedValue({ id: "mapping", remoteAccountId: 287, platform: "INSTAGRAM", facebookLinked } as never);
  const authorized = await f.read();
  expect(authorized.targets[0]).toMatchObject({ facebookCrosspost: false, facebookDowngraded: true });
  expect(buildSwelloBillingAllocation(authorized.targets).targetCredits).toEqual({ mapping: priceCredits("PREMIUM_POST", 1, 3) });
  const claimed = await f.read();
  expect(JSON.stringify(claimed)).toBe(JSON.stringify(authorized));
});
it("keeps Facebook on while the Page is still linked, billing 2 platforms, and rebuilds identically", async () => {
  const f = fixture("INSTAGRAM", { igFacebookCrosspost: true });
  vi.mocked(lockSwelloOperationScopeInTx).mockResolvedValue({ id: "mapping", remoteAccountId: 287, platform: "INSTAGRAM", facebookLinked: true } as never);
  const authorized = await f.read();
  expect(authorized.targets[0]).toMatchObject({ facebookCrosspost: true });
  expect(authorized.targets[0]).not.toHaveProperty("facebookDowngraded");
  expect(buildSwelloBillingAllocation(authorized.targets).targetCredits).toEqual({ mapping: priceCredits("PREMIUM_POST", 2, 3) });
  expect(JSON.stringify(await f.read())).toBe(JSON.stringify(authorized));
});
it("never downgrades an explicit Instagram-only choice, and still refuses a missing mapping", async () => {
  const f = fixture("INSTAGRAM", { igFacebookCrosspost: false });
  vi.mocked(lockSwelloOperationScopeInTx).mockResolvedValue({ id: "mapping", remoteAccountId: 287, platform: "INSTAGRAM", facebookLinked: false } as never);
  expect((await f.read()).targets[0]).not.toHaveProperty("facebookDowngraded");
  Object.assign(f.target, { igFacebookCrosspost: true });
  f.tx.swelloAccountMapping.findUnique = async () => null as never;
  await expect(f.read()).rejects.toMatchObject({ reason: "TARGET_NOT_READY" });
});
it("refuses crosspost settings attached to another platform", async () => {
  await expect(fixture("YOUTUBE", { igFacebookCrosspost: false }).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});
it("accepts explicit Swello TikTok account defaults and hashes consent", async () => {
  const f = fixture("TIKTOK", { swelloUseAccountDefaults: true });
  expect((await f.read()).targets[0]).toMatchObject({ swelloUseAccountDefaults: true });
  Object.assign(f.target, { swelloUseAccountDefaults: false });
  await expect(f.read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});
it("account defaults never remove commercial disclosure requirements", async () => {
  await expect(fixture("TIKTOK", { swelloUseAccountDefaults: true, tiktokIsBrandedContent: true }).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});
it.each(["INSTAGRAM", "YOUTUBE"])("accepts a bare %s target", async platform => {
  expect((await fixture(platform).read()).targets[0].platform).toBe(platform);
});
it("explicit YouTube consent supersedes retained privacy/category but requires a real false kids confirmation", async () => {
  const f = fixture("YOUTUBE", { swelloUseAccountDefaults: true, youtubeTitle: "Title", youtubePrivacy: "private", youtubeCategoryId: "22", youtubeMadeForKids: false });
  expect((await f.read()).targets[0]).toMatchObject({ title: "Title", swelloUseAccountDefaults: true });
  Object.assign(f.target, { youtubeMadeForKids: null });
  await expect(f.read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
  Object.assign(f.target, { youtubeMadeForKids: true });
  await expect(f.read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});
describe("a boosted YouTube title follows the caption", () => {
  const swelloYouTube = { swelloUseAccountDefaults: true, youtubeMadeForKids: false };
  const withVideoName = (f: ReturnType<typeof fixture>, filename: string) => {
    const original = f.tx.video.findUnique;
    f.tx.video.findUnique = async () => ({ ...(await original()), filename } as never);
    return f;
  };
  it("a NULL title becomes the flattened caption, with no hashtags", async () => {
    const f = withVideoName(fixture("YOUTUBE", swelloYouTube, {}, undefined, { description: "Hello world\n\ncaption  here", hashtags: "#tag" }), "clip-3.mp4");
    expect((await f.read()).targets[0]).toMatchObject({ swelloUseAccountDefaults: true, title: "Hello world caption here" });
  });
  it.each([null, "   "])("an empty caption falls back to the filename without its extension (title %j)", async youtubeTitle => {
    const f = withVideoName(fixture("YOUTUBE", { ...swelloYouTube, youtubeTitle }, {}, undefined, { description: "" }), "clip-3.mp4");
    expect((await f.read()).targets[0]).toMatchObject({ title: "clip-3" });
  });
  it("nothing to title it with gives 'Untitled'", async () => {
    const f = withVideoName(fixture("YOUTUBE", swelloYouTube, {}, undefined, { description: "" }), "");
    expect((await f.read()).targets[0]).toMatchObject({ title: "Untitled" });
  });
  it("a stored title is kept, in the exact shape (and hash) it had before", async () => {
    const f = withVideoName(fixture("YOUTUBE", { ...swelloYouTube, youtubeTitle: "My own title" }, {}, undefined, { description: "Hello world" }), "clip-3.mp4");
    expect(JSON.stringify((await f.read()).targets[0])).toBe(JSON.stringify({ targetId: "target", connectedAccountId: "account", accountMappingId: "mapping", remoteAccountId: 287, platform: "YOUTUBE", swelloUseAccountDefaults: true, title: "My own title" }));
  });
  it("a stored title over 100 characters is still refused", async () => {
    const f = fixture("YOUTUBE", { ...swelloYouTube, youtubeTitle: "x".repeat(101) }, {}, undefined, { description: "Hello world" });
    await expect(f.read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
  });
  it("a native YouTube target with no title still sends none", async () => {
    const f = fixture("YOUTUBE", {}, {}, undefined, { description: "Hello world" });
    expect((await f.read()).targets[0]).not.toHaveProperty("title");
  });
  it("a boosted Drive seed passes the snapshot and follows the caption", async () => {
    const [seed] = buildDriveTargetSeeds({ youtubePrivacy: "public", youtubeCategoryId: "24", youtubeMadeForKids: false, tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false, igTrialReelType: null, premiumRail: true }, [{ id: "account", platform: "YOUTUBE", username: "creator" }], "SCHEDULED", "drive-file", "[test]");
    // The row Prisma writes from the seed: every column the seed omits is NULL.
    const f = withVideoName(fixture("YOUTUBE", { ...seed, youtubeTitle: null, youtubePrivacy: null, youtubeCategoryId: null }, {}, undefined, { description: "Drive caption" }), "drive-file.mp4");
    expect((await f.read()).targets[0]).toMatchObject({ swelloUseAccountDefaults: true, title: "Drive caption" });
  });
});
it("retains the YouTube title in immutable publishing facts", async () => {
  const f = fixture("YOUTUBE", { youtubeTitle: "A title", youtubePrivacy: "public", youtubeMadeForKids: false });
  const first = await f.read();
  expect(first.targets[0]).toMatchObject({ title: "A title" });
  expect(Object.isFrozen(first.targets[0])).toBe(true);
  Object.assign(f.target, { youtubeTitle: "Changed" });
  expect(JSON.stringify(await f.read())).not.toBe(JSON.stringify(first));
});
it.each([null, "PUBLIC_TO_EVERYONE"])("refuses TikTok %s until account-defaults choice is explicit", async privacy => {
  await expect(fixture("TIKTOK", { tiktokPrivacyLevel: privacy }).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});
it.each([
  ["YOUTUBE", { youtubePrivacy: "private" }], ["YOUTUBE", { youtubeMadeForKids: true }],
  ["YOUTUBE", { youtubeCategoryId: "24" }], ["TIKTOK", { tiktokPrivacyLevel: "SELF_ONLY" }],
  ["TIKTOK", { tiktokAllowComment: true }], ["TIKTOK", { tiktokIsBrandedContent: true }],
  ["INSTAGRAM", { youtubeTitle: "wrong platform" }], ["YOUTUBE", { igTrialReelType: "manual" }],
])("refuses unsupported or conflicting settings on %s", async (platform, settings) => {
  await expect(fixture(platform as string, settings).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
});

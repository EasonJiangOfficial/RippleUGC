import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
// Per-deal coverage is its own suite (schedule-snapshot.test.ts); covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }) }));
vi.mock("@/lib/credits/effective-plan", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/credits/effective-plan")>()), CREDIT_EFFECTIVE_PLAN_SELECT: {}, loadEffectivePlan: async () => "PRO" }));
vi.mock("@/lib/trial-gate", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/trial-gate")>()), unpaidTrialOverAt: () => false }));
vi.mock("@/lib/plan/publish-routing", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/plan/publish-routing")>()), isExternalHandoffPlan: () => true }));
vi.mock("@/lib/posts/approval-ready", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/posts/approval-ready")>()), isApprovalVideoReady: () => true }));
vi.mock("@/lib/posts/editor-hold", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/posts/editor-hold")>()), EDIT_HOLD_REQUEST_SELECT: {} }));
vi.mock("../operation-journal", async importOriginal => ({ ...(await importOriginal<typeof import("../operation-journal")>()), lockSwelloOperationScopeInTx: vi.fn() }));
import { canonicalSwelloRequest, lockSwelloOperationScopeInTx } from "../operation-journal";
import { buildSwelloScheduleSnapshotInTx } from "../schedule-snapshot";
import { buildAuthorizedSwelloScheduleBody } from "../authorization";
import { buildSwelloBillingAllocation, readSwelloBillingAllocation } from "../billing-allocation";
import { billableBoostedTargetCount, FREE_BOOSTED_PLATFORMS, isFreeBoostedPlatform } from "../free-platforms";

const now = new Date("2026-09-10T12:00:00Z");
const sha = (v: unknown) => createHash("sha256").update(canonicalSwelloRequest(v)).digest("hex");
const blank = { status: "SCHEDULED", providerPostId: null, platformPostId: null, publishedAt: null, igTrialReelType: null, tiktokPrivacyLevel: null, tiktokAllowComment: false, tiktokAllowDuet: false, tiktokAllowStitch: false, tiktokIsBrandOrganic: false, tiktokIsBrandedContent: false, youtubeTitle: null, youtubePrivacy: null, youtubeCategoryId: null, youtubeMadeForKids: null };
type Mapping = { platform: string; remoteAccountId: number; facebookLinked?: boolean | null; trialReelEligible?: boolean | null };
function world(targets: Array<Record<string, unknown> & { id: string; platform: string }>, mappings: Record<string, Mapping>, ops: unknown[] = []) {
  const rows = targets.map(({ platform, ...t }) => ({ ...blank, connectedAccountId: `acc-${t.id}`, connectedAccount: { platform }, ...t }));
  const opsRead = vi.fn(async () => ops);
  const tx = {
    $queryRaw: vi.fn(),
    scheduledPost: { findUnique: async () => ({ id: "post", userId: "user", campaignId: "campaign", videoId: "video", premiumRail: true, status: "SCHEDULED", scheduledAt: new Date(+now + 86_400_000), description: "caption", hashtags: "#post", batchEditRequestId: null, firstComment: null, editedVideoId: null, editClaimDueAt: null, editDeliveryDueAt: null, publishHandoff: null, publishJobId: null }) },
    user: { findUnique: async () => ({}) }, editRequest: { findMany: async () => [], findUnique: async () => null },
    video: { findUnique: async () => ({ id: "video", userId: "user", storagePath: "synthetic.mp4", sizeBytes: BigInt(100), mimeType: "video/mp4", filename: "clip.mp4" }) },
    postTarget: { findMany: async () => rows },
    swelloAccountMapping: { findUnique: async ({ where }: { where: { connectedAccountId: string } }) => ({ id: `map-${where.connectedAccountId.slice(4)}` }) },
    swelloOperation: { findMany: opsRead },
  };
  vi.mocked(lockSwelloOperationScopeInTx).mockImplementation(async (_tx, _post, mappingId) => ({ id: mappingId, ...mappings[mappingId.slice(4)] }) as never);
  return { rows, opsRead, read: (revision?: number) => buildSwelloScheduleSnapshotInTx(tx as never, { userId: "user", scheduledPostId: "post", ...(revision ? { revision } : {}) }, now) };
}
const op = (target: string, extra: Record<string, unknown>) => ({ accountMappingId: `map-${target}`, revision: 1, action: "SCHEDULE", state: "INTENT", refusalCode: null, remoteContentId: null, remotePostId: null, firstAttemptAt: null, ...extra });
beforeEach(() => vi.clearAllMocks());

describe("D8: a post without a trial reel is byte-identical to before", () => {
  // Pinned on the base commit (e7f07c503) before this change: the source hash,
  // and each target's request body hash. A changed byte strands paid intents.
  it("pins today's source hash and request hashes, and never reads the journal", async () => {
    const w = world([
      { id: "ig", platform: "INSTAGRAM", igFacebookCrosspost: true },
      { id: "tt", platform: "TIKTOK", swelloUseAccountDefaults: true },
      { id: "yt", platform: "YOUTUBE", swelloUseAccountDefaults: true, youtubeTitle: "Title", youtubeMadeForKids: false },
    ], { ig: { platform: "INSTAGRAM", remoteAccountId: 749, facebookLinked: true, trialReelEligible: true }, tt: { platform: "TIKTOK", remoteAccountId: 750 }, yt: { platform: "YOUTUBE", remoteAccountId: 751 } });
    const source = await w.read();
    expect(w.opsRead).not.toHaveBeenCalled();
    const full = { ...source, caption: "caption\n\n#post" };
    const bodies = source.targets.map(t => buildAuthorizedSwelloScheduleBody(full, t, "https://example.invalid/video.mp4"));
    expect({ source: sha(full), bodies: bodies.map(sha), wire: bodies.map(b => canonicalSwelloRequest(b)) }).toMatchSnapshot();
    for (const body of bodies) expect(body).not.toHaveProperty("trial_reel");
  });
});

describe("Snapchat (D1; priced like every platform, owner 2026-10-19)", () => {
  it("schedules a bare Snapchat target at 0.5 credits", async () => {
    const source = await world([{ id: "sc", platform: "SNAPCHAT" }, { id: "ig", platform: "INSTAGRAM", igFacebookCrosspost: true }], { sc: { platform: "SNAPCHAT", remoteAccountId: 747 }, ig: { platform: "INSTAGRAM", remoteAccountId: 749, facebookLinked: true } }).read();
    expect(source.targets[0]).toEqual({ targetId: "sc", connectedAccountId: "acc-sc", accountMappingId: "map-sc", remoteAccountId: 747, platform: "SNAPCHAT" });
    const billing = buildSwelloBillingAllocation(source.targets);
    expect(billing.targetCredits).toEqual({ "map-sc": 0.5, "map-ig": 1 });
    expect(buildAuthorizedSwelloScheduleBody({ caption: "c", scheduledAt: source.scheduledAt }, source.targets[0], "https://example.invalid/v.mp4")).toEqual({ accounts: [747], caption: "c", scheduled_for: source.scheduledAt, video_url: "https://example.invalid/v.mp4" });
  });
  it.each([
    { swelloUseAccountDefaults: true }, { tiktokPrivacyLevel: "SELF_ONLY" }, { tiktokAllowComment: true }, { youtubeTitle: "t" }, { youtubeMadeForKids: false },
    { igFacebookCrosspost: false }, { igTrialReelType: "manual" }, { swelloTrialReel: true }, { tiktokSoundUrl: "https://www.tiktok.com/music/synthetic-1234567890" },
  ])("refuses a Snapchat target carrying another platform's setting %j", async setting => {
    await expect(world([{ id: "sc", platform: "SNAPCHAT", ...setting }], { sc: { platform: "SNAPCHAT", remoteAccountId: 747 } }).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
  });
  it("GUARD: SNAPCHAT is billable; no Boosted platform is free", () => {
    expect(FREE_BOOSTED_PLATFORMS).toEqual([]);
    for (const platform of ["SNAPCHAT", "snapchat", "INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]) expect(isFreeBoostedPlatform(platform)).toBe(false);
    expect(billableBoostedTargetCount(["SNAPCHAT", "INSTAGRAM", "TIKTOK"])).toBe(3);
    expect(billableBoostedTargetCount(["SNAPCHAT"])).toBe(1);
  });
});

describe("trial reels in the paid source (D5/D6/D8)", () => {
  const ig = { platform: "INSTAGRAM", remoteAccountId: 749, facebookLinked: true };
  const igTarget = { id: "ig", platform: "INSTAGRAM", igFacebookCrosspost: true, swelloTrialReel: true };
  const ttTarget = { id: "tt", platform: "TIKTOK", swelloUseAccountDefaults: true };
  const tt = { platform: "TIKTOK", remoteAccountId: 750 };

  it("an eligible account gets trialReel and the wire key; Facebook still rides along and costs the same", async () => {
    const source = await world([igTarget], { ig: { ...ig, trialReelEligible: true } }).read();
    expect(source.targets[0]).toMatchObject({ trialReel: true, facebookCrosspost: true });
    expect(source.targets[0]).not.toHaveProperty("trialReelRefused");
    expect(buildSwelloBillingAllocation(source.targets).targetCredits).toEqual({ "map-ig": 1 });
    expect(buildAuthorizedSwelloScheduleBody({ caption: "c", scheduledAt: source.scheduledAt }, source.targets[0], "https://example.invalid/v.mp4")).toMatchObject({ trial_reel: true, facebook_crosspost: true });
  });
  it.each([false, null])("an ineligible (%s) account is refused for that target alone, priced 0", async trialReelEligible => {
    const source = await world([igTarget, ttTarget], { ig: { ...ig, trialReelEligible }, tt }).read();
    expect(source.targets.map(t => t.platform)).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(source.targets[0]).toMatchObject({ trialReel: true, trialReelRefused: true });
    expect(buildSwelloBillingAllocation(source.targets).targetCredits).toEqual({ "map-ig": 0, "map-tt": 0.5 });
  });
  it("never sends trial_reel off Instagram, nor on a target that did not ask", async () => {
    const source = await world([{ ...igTarget, swelloTrialReel: null }], { ig: { ...ig, trialReelEligible: true } }).read();
    expect(source.targets[0]).not.toHaveProperty("trialReel");
    expect(buildAuthorizedSwelloScheduleBody({ caption: "c", scheduledAt: source.scheduledAt }, { ...source.targets[0], platform: "TIKTOK", trialReel: true } as never, "https://example.invalid/v.mp4")).not.toHaveProperty("trial_reel");
  });
  it.each(["TIKTOK", "YOUTUBE"])("refuses a trial reel saved on %s", async platform => {
    await expect(world([{ id: "x", platform, swelloUseAccountDefaults: true, swelloTrialReel: true, ...(platform === "YOUTUBE" ? { youtubeMadeForKids: false } : {}) }], { x: { platform, remoteAccountId: 1 } }).read()).rejects.toMatchObject({ reason: "UNSUPPORTED_SETTINGS" });
  });
  it("once rows exist, they decide: a live target stays a trial reel whatever eligibility reads now", async () => {
    const w = world([igTarget, ttTarget], { ig: { ...ig, trialReelEligible: true }, tt });
    const authorized = await w.read(1);
    const later = world([igTarget, ttTarget], { ig: { ...ig, trialReelEligible: false }, tt }, [op("ig", {}), op("tt", {})]);
    expect(JSON.stringify(await later.read())).toBe(JSON.stringify(authorized));
  });
  it("D6: after Swello refused the trial reel, the FAILED target rebuilds the same source", async () => {
    const authorized = await world([igTarget, ttTarget], { ig: { ...ig, trialReelEligible: true }, tt }).read(1);
    const refused = world([{ ...igTarget, status: "FAILED" }, ttTarget], { ig: { ...ig, trialReelEligible: false }, tt }, [op("ig", { state: "REFUSED", refusalCode: "TRIAL_REEL_DAILY_CAP", firstAttemptAt: now }), op("tt", {})]);
    expect(JSON.stringify(await refused.read())).toBe(JSON.stringify(authorized));
  });
  it("D5: a target refused before the send rebuilds the same source", async () => {
    const authorized = await world([igTarget, ttTarget], { ig: { ...ig, trialReelEligible: false }, tt }).read(1);
    const refused = world([{ ...igTarget, status: "FAILED" }, ttTarget], { ig: { ...ig, trialReelEligible: true }, tt }, [op("ig", { state: "REFUSED", refusalCode: "TRIAL_REEL_NOT_ELIGIBLE" }), op("tt", {})]);
    expect(JSON.stringify(await refused.read())).toBe(JSON.stringify(authorized));
  });
  it("a FAILED trial reel without its own trial refusal still strands nothing new: TARGET_NOT_READY as before", async () => {
    for (const ops of [[], [op("ig", { state: "REFUSED", refusalCode: "BOOSTED_POSTS_TOO_CLOSE", firstAttemptAt: now })]]) {
      await expect(world([{ ...igTarget, status: "FAILED" }, ttTarget], { ig: { ...ig, trialReelEligible: true }, tt }, ops).read()).rejects.toMatchObject({ reason: "TARGET_NOT_READY" });
    }
    // An older revision's refusal does not excuse a FAILED target in a new one.
    await expect(world([{ ...igTarget, status: "FAILED" }], { ig: { ...ig, trialReelEligible: true } }, [op("ig", { state: "REFUSED", refusalCode: "TRIAL_REEL_DAILY_CAP", firstAttemptAt: now })]).read(2)).rejects.toMatchObject({ reason: "TARGET_NOT_READY" });
    await expect(world([{ ...ttTarget, status: "FAILED" }], { tt }).read()).rejects.toMatchObject({ reason: "TARGET_NOT_READY" });
  });
  it("a dead-group reschedule (next revision) checks eligibility again", async () => {
    const rows = [op("ig", { state: "REFUSED", refusalCode: "TRIAL_REEL_NOT_ELIGIBLE" })];
    expect((await world([igTarget], { ig: { ...ig, trialReelEligible: true } }, rows).read(2)).targets[0]).not.toHaveProperty("trialReelRefused");
    expect((await world([igTarget], { ig: { ...ig, trialReelEligible: false } }, rows).read(2)).targets[0]).toMatchObject({ trialReelRefused: true });
  });
});

describe("zero shares in stamps (money): a refused trial reel", () => {
  const refused = { accountMappingId: "ig", platform: "INSTAGRAM", facebookCrosspost: true, trialReelRefused: true };
  const targets = [refused, { accountMappingId: "sc", platform: "SNAPCHAT" }];
  it("a refused-only stamp requires 0 with billing, and reads back all zeros", () => {
    const only = [refused];
    const billing = buildSwelloBillingAllocation(only);
    expect(readSwelloBillingAllocation({ required: 0, billing }, only)).toEqual({ ig: 0 });
    expect(readSwelloBillingAllocation({ required: 0.5, billing }, only)).toBeNull();
  });
  it("refused IG + Snapchat charges Snapchat's 0.5 only; a repriced refused share is refused", () => {
    const billing = buildSwelloBillingAllocation(targets);
    expect(billing.targetCredits).toEqual({ ig: 0, sc: 0.5 });
    expect(readSwelloBillingAllocation({ required: 0.5, billing }, targets)).toEqual({ ig: 0, sc: 0.5 });
    expect(readSwelloBillingAllocation({ required: 1.5, billing: { ...billing, targetCredits: { ig: 1, sc: 0.5 } } }, targets)).toBeNull();
  });
  it("a legacy pre-funded stamp spreads its units over billable targets only", () => {
    expect(readSwelloBillingAllocation({ required: 0.5 }, targets)).toEqual({ ig: 0, sc: 0.5 });
    expect(readSwelloBillingAllocation({ required: 1 }, targets)).toBeNull();
  });
  it("a partly funded exempt stamp hands nothing back to a zero-share target", () => {
    expect(readSwelloBillingAllocation({ exempt: true, required: 0.5 }, [{ accountMappingId: "a", platform: "INSTAGRAM", trialReelRefused: true }, { accountMappingId: "b", platform: "SNAPCHAT" }])).toEqual({ a: 0, b: 0.5 });
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";

// Execute the actual transaction callbacks without starting the worker's Redis clients.
const source = ts.createSourceFile("worker.ts", readFileSync(join(__dirname, "../index.ts"), "utf8"), ts.ScriptTarget.Latest, true);
function callbackContaining(anchor: string) {
  const candidates: ts.ArrowFunction[] = [];
  function visit(node: ts.Node) {
    if (ts.isArrowFunction(node) && node.parameters[0]?.name.getText(source) === "tx" && node.getText(source).includes(anchor)) candidates.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  const callback = candidates.sort((a, b) => a.getWidth(source) - b.getWidth(source))[0];
  if (!callback) throw new Error(`Missing callback: ${anchor}`);
  return ts.transpileModule(`const callback = ${callback.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
function run(anchor: string, scope: Record<string, unknown>, tx: unknown) {
  return new Function(...Object.keys(scope), "tx", `${callbackContaining(anchor)}; return callback(tx);`)(...Object.values(scope), tx);
}
function fixture(consent: boolean, needsApproval = false, targets: Record<string, unknown>[] = []) {
  const folder = { userId: "u", campaignId: "c", igFacebookCrosspost: consent, swelloUseAccountDefaults: null, campaign: { fulfilment: "BOOSTED", defaultHashtags: [] } };
  const row = { id: "post" };
  const tx = { driveWatchFolder: { count: vi.fn(async () => 1) }, postLog: { create: vi.fn() }, $queryRaw: vi.fn(), video: { updateMany: vi.fn(async () => ({ count: 1 })) }, postTarget: { findMany: vi.fn(async () => targets), updateMany: vi.fn(), createMany: vi.fn() }, scheduledPost: { updateMany: vi.fn(async () => ({ count: 1 })), findUnique: vi.fn(async () => row), update: vi.fn(), create: vi.fn(async (args) => args.data) } };
  const createScheduledPostRow = vi.fn(async (_intent, create) => create());
  const scope = { folder, hasExplicitSwelloIntent, lockDriveImportSettingsInTx: async () => [], buildDriveTargetSeeds: () => [], claimed: { id: "post", targets }, args: { videoId: "video", fileName: "video.mp4" }, rowStatus: needsApproval ? "PENDING_APPROVAL" : "SCHEDULED", label: "test", driveFolderRail: () => true, DriveSwelloSettingsRefusal: Error, resolveDriveIngestCaption: () => "caption", resolveFillHashtags: () => [], moved: false, hasOwnTargets: targets.length > 0, needsApproval, CAMPAIGN_FULFILMENT: { BOOSTED: "BOOSTED" }, stampPremiumRail: () => true, createScheduledPostRow, loadEffectivePlan: async () => "MAX", video: { id: "video" }, autoCaption: "caption", scheduleTime: new Date(), status: "SCHEDULED", INITIAL_TOP_SORT_ORDER: 1, fileIndex: 0, youtubeTitle: "video", driveRequireApproval: false };
  // The boosted slot guard's free variables; limits null = no slot move (covered in boosted-slot-guard.test.ts).
  const slotScope = { driveBoostedLimits: null, fillBoostedLimits: null, plannedScheduleTime: new Date(), slot: {}, targetSeeds: [], fillAccountIds: [], moveBoostedSlotInTx: vi.fn() };
  return { tx, scope: { ...scope, ...slotScope, storagePath: "videos/video.mp4", file: { id: "drive-file" } }, createScheduledPostRow };
}
it.each([false, true])("refuses a planned native Instagram target under folder consent %s before writing", async consent => {
  const target = { id: "target", igFacebookCrosspost: null, swelloUseAccountDefaults: null, connectedAccount: { userId: "u", campaignId: "c", platform: "INSTAGRAM" } };
  const { tx, scope } = fixture(consent, false, [target]);
  await expect(run("const currentTargets", scope, tx)).rejects.toThrow();
  expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});
it("refuses changed target consent between claim and transaction", async () => {
  const target = { id: "target", igFacebookCrosspost: false, swelloUseAccountDefaults: null, connectedAccount: { userId: "u", campaignId: "c", platform: "INSTAGRAM" } };
  const { tx, scope } = fixture(false, false, [target]);
  scope.claimed.targets = [{ ...target, igFacebookCrosspost: true }];
  await expect(run("const currentTargets", scope, tx)).rejects.toThrow();
  expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});
it("refuses changed TikTok consent between claim and transaction", async () => {
  const target = { id: "target", igFacebookCrosspost: null, swelloUseAccountDefaults: true, connectedAccount: { userId: "u", campaignId: "c", platform: "TIKTOK" } };
  const { tx, scope } = fixture(false, false, [target]);
  scope.claimed.targets = [{ ...target, swelloUseAccountDefaults: false }];
  await expect(run("const currentTargets", scope, tx)).rejects.toThrow();
  expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});
it("keeps native planned targets with a native folder", async () => {
  const target = { id: "target", igFacebookCrosspost: null, swelloUseAccountDefaults: null, connectedAccount: { userId: "u", campaignId: "c", platform: "INSTAGRAM" } };
  const { tx, scope } = fixture(false, false, [target]);
  Object.assign(scope.folder, { igFacebookCrosspost: null });
  await run("const currentTargets", scope, tx);
  expect(tx.postTarget.updateMany).toHaveBeenCalled();
  expect(tx.scheduledPost.update).not.toHaveBeenCalled();
});
it("rejects a planned TikTok target with a different folder sound", async () => {
  const target = { id: "target", igFacebookCrosspost: null, swelloUseAccountDefaults: true, tiktokSoundUrl: null, connectedAccount: { userId: "u", campaignId: "c", platform: "TIKTOK" } };
  const { tx, scope } = fixture(false, true, [target]);
  Object.assign(scope.folder, { swelloUseAccountDefaults: true, tiktokSoundUrl: "https://www.tiktok.com/music/example-12345" });
  await expect(run("const currentTargets", scope, tx)).rejects.toThrow();
  expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});
it("rejects sound changes between planned claim and locked fill", async () => {
  const target = { id: "target", igFacebookCrosspost: null, swelloUseAccountDefaults: true, tiktokSoundUrl: "https://www.tiktok.com/music/example-12345", connectedAccount: { userId: "u", campaignId: "c", platform: "TIKTOK" } };
  const { tx, scope } = fixture(false, true, [target]);
  scope.claimed.targets = [{ ...target, tiktokSoundUrl: null }];
  await expect(run("const currentTargets", scope, tx)).rejects.toThrow();
  expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});

// Concern 7 (incident 2026-10-04): a boosted Drive slot Swello would refuse moves, and the post says so.
const moveTo = new Date("2026-10-12T12:00:00Z");
const moveLog = "Moved from Mon, Oct 12, 7:16 AM ET to Mon, Oct 12, 8:00 AM ET: boosted posting runs 8 AM to 2 AM Eastern.";

// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". A Drive import is
// never reserved for Swello (SWELLO_PENDING) again, whatever the folder saved,
// and its slot is never moved by Swello's posting window. These replace the
// "reserves ... transport" and boosted slot-move tests.
it.each([false, true])("a new import under folder consent %s is never reserved for Swello", async consent => {
  const { tx, scope, createScheduledPostRow } = fixture(consent);
  const result = await run("const driveCampaignBoosted", scope, tx);
  expect(result).not.toHaveProperty("publishTransport");
  expect(createScheduledPostRow.mock.calls[0][0]).toMatchObject({ willPublish: true });
  expect(tx.postLog.create).not.toHaveBeenCalled();
});
it.each([false, true])("a held targetless planned fill under folder consent %s is never reserved for Swello", async consent => {
  const { tx, scope } = fixture(consent, true);
  await run("const currentTargets", scope, tx);
  expect(tx.scheduledPost.update).not.toHaveBeenCalled();
});

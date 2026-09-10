import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { lockDriveImportSettingsInTx, validateDriveSwelloSettingsInTx, DriveSwelloSettingsRefusal } from "@/lib/swello/drive-settings";
import { reserveSwelloTransportInTx } from "@/lib/swello/transport-selection";
import { resolveDriveIngestCaption } from "@/lib/drive/auto-caption";
import { resolveFillHashtags } from "@/lib/drive/slot-fill";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { loadEffectivePlan } from "@/lib/credits/effective-plan";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import { enqueueScheduledPublish } from "@/lib/scheduling/enqueue";
import { reEnqueueScheduledPublish } from "@/lib/posts/recover-scheduled";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";
import { recoverDriveTargetlessShells, TARGETLESS_GRACE_MS } from "@/lib/drive/recover-targetless-shells";
const effects = vi.hoisted(() => ({ queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: effects.queue }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: effects.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({ notifyCreatorPostStranded: vi.fn() }));
vi.mock("@/lib/plan", () => ({ requireSoftwareFeatureUser: async () => ({ userId: uid, error: null }) }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: uid, error: null }) }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/ripplev2_qa_swello_drive_consent") throw Error("Requires the exact disposable Drive consent QA lane");
let prefix: string, uid: string, admin: string, cid: string, aid: string, vid: string;
const remote = 1_500_000_000 + Math.floor(Math.random() * 100_000_000);
const scheduleTime = new Date(Date.now() + 3600_000);

// Execute the actual worker transaction callback, not a mirrored implementation.
const source = ts.createSourceFile("worker.ts", readFileSync("worker/index.ts", "utf8"), ts.ScriptTarget.Latest, true);
let callback: ts.Node | undefined;
const visit = (node: ts.Node) => {
  if (ts.isCallExpression(node) && node.expression.getText(source) === "createScheduledPostRow" && node.arguments[0]?.getText(source).includes("DRIVE_WATCH_WORKER")) {
    let parent = node.parent;
    while (parent && !ts.isArrowFunction(parent)) parent = parent.parent;
    callback = parent;
  }
  ts.forEachChild(node, visit);
};
visit(source);
if (!callback) throw Error("Drive worker creation callback missing");
const callbackJs = ts.transpileModule(`const callback = ${callback.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
let fillCallback: ts.Node | undefined;
const findFill = (node: ts.Node) => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === "updated" && node.initializer && node.getText(source).includes("lockedTargetSeeds")) {
    const awaited = node.initializer;
    if (ts.isAwaitExpression(awaited) && ts.isCallExpression(awaited.expression)) fillCallback = awaited.expression.arguments[0];
  }
  ts.forEachChild(node, findFill);
};
findFill(source);
if (!fillCallback) throw Error("Drive fill callback missing");
const fillJs = ts.transpileModule(`const callback = ${fillCallback.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
async function folderSnapshot() { return db.driveWatchFolder.findUniqueOrThrow({ where: { campaignId: cid }, include: { campaign: true } }); }
async function importPost(folder: Awaited<ReturnType<typeof folderSnapshot>>, held = false, failAfter = false) {
  const bindings = { folder, video: { id: vid }, needsApproval: held, status: held ? "PENDING_APPROVAL" : "SCHEDULED", youtubeTitle: "Synthetic", label: "[Drive test]", autoCaption: "Synthetic", scheduleTime, INITIAL_TOP_SORT_ORDER: 1, fileIndex: 0,
    lockDriveImportSettingsInTx, buildDriveTargetSeeds, stampPremiumRail, createScheduledPostRow, loadEffectivePlan, reserveSwelloTransportInTx, CAMPAIGN_FULFILMENT: { BOOSTED: "BOOSTED" } };
  const run = new Function(...Object.keys(bindings), `${callbackJs}; return callback;`)(...Object.values(bindings));
  return db.$transaction(async tx => { const post = await run(tx); if (failAfter) throw Error("synthetic rollback"); return post; });
}
async function fillPost(consent: boolean | null, held = false) {
  const folder = await folderSnapshot();
  const claimed = await db.scheduledPost.create({ data: { userId: uid, campaignId: cid, videoId: vid, description: "Synthetic", scheduledAt: scheduleTime, status: "SCHEDULED", ...(consent === null ? {} : { targets: { create: { connectedAccountId: aid, swelloUseAccountDefaults: consent, tiktokPrivacyLevel: consent ? null : "SELF_ONLY" } } }) }, include: { targets: true } });
  const bindings = { folder, claimed, args: { videoId: vid, fileName: "synthetic.mp4" }, rowStatus: held ? "PENDING_APPROVAL" : "SCHEDULED", needsApproval: held, moved: false, scheduledAt: scheduleTime, hasOwnTargets: claimed.targets.length > 0, label: "[Drive fill test]", lockDriveImportSettingsInTx, buildDriveTargetSeeds, DriveSwelloSettingsRefusal, resolveDriveIngestCaption, resolveFillHashtags, reserveSwelloTransportInTx, driveFolderRail: () => true };
  const run = new Function(...Object.keys(bindings), `${fillJs}; return callback;`)(...Object.values(bindings));
  await db.$transaction(tx => run(tx));
  return db.scheduledPost.findUniqueOrThrow({ where: { id: claimed.id }, include: { targets: true } });
}
async function cleanup() {
  await db.scheduledPost.deleteMany({ where: { userId: uid } });
  await db.swelloAccountMapping.deleteMany({ where: { connectedAccountId: aid } });
  await db.swelloCreatorMapping.deleteMany({ where: { creatorUserId: uid } });
  await db.driveWatchFolder.deleteMany({ where: { userId: uid } });
  await db.video.deleteMany({ where: { userId: uid } });
  await db.connectedAccount.deleteMany({ where: { userId: uid } });
  await db.campaign.deleteMany({ where: { userId: uid } });
  // Credit rows are append-only. Keep their synthetic owners in this disposable
  // lane instead of weakening ledger immutability for test cleanup.
}
beforeEach(async () => {
  prefix = `drive-consent-${randomUUID()}`;
  uid = `${prefix}-user`; admin = `${prefix}-admin`; cid = `${prefix}-campaign`; aid = `${prefix}-account`; vid = `${prefix}-video`;
  vi.clearAllMocks();
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
  vi.stubEnv("SWELLO_API_KEY", "");
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `synthetic-${name}`);
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "MAX", stripeSubscriptionId: "synthetic", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Synthetic Drive", fulfilment: "BOOSTED" } });
  await db.connectedAccount.create({ data: { id: aid, userId: uid, campaignId: cid, platform: "TIKTOK", platformUserId: `partner:swello:${remote}`, providerAccountId: String(remote), provider: "PARTNER", username: "synthetic", accessToken: "" } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "synthetic.mp4", storagePath: `${prefix}.mp4`, driveFileId: prefix, sizeBytes: BigInt(100), mimeType: "video/mp4" } });
  await db.driveWatchFolder.create({ data: { userId: uid, campaignId: cid, folderId: "synthetic", folderName: "Synthetic", isActive: true, postToAccountIds: [aid], premiumRail: true, swelloUseAccountDefaults: true } });
  const owner = await db.swelloCreatorMapping.create({ data: { creatorUserId: uid, campaignId: cid, remoteCreatorId: remote - 1, verifiedByUserId: admin } });
  await db.swelloAccountMapping.create({ data: { creatorMappingId: owner.id, connectedAccountId: aid, remoteAccountId: remote, platform: "TIKTOK", schedulable: true, observedAt: new Date() } });
  await grantCycleCredits({ userId: uid, plan: "MAX", cycleKey: prefix });
});
afterEach(async () => {
  expect(effects.queue).not.toHaveBeenCalled();
  expect(effects.sheet).not.toHaveBeenCalled();
  await cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});
afterAll(async () => { await cleanup(); await db.$disconnect(); });

// ⚠️ MOVED TO THE NEW RULING (dispatch gate). The "flag" case used to live in
// this list, asserting that a row STAYS OWNED with dispatch OFF. That is the
// production defect, not the contract: `SWELLO_PENDING` is refused by legacy
// publishing, answered DISABLED by `submitReadySwelloPost`, invisible to
// `recoverSwelloIntents`, and excluded from every legacy sweep — so the post
// published nowhere and nothing swept it. Ownership now requires dispatch to be
// ON; the dispatch-OFF ruling is the test immediately below.
it.each(["key", "mapping", "disconnected"])("actual Drive create with dispatch ON: missing %s stays owned and never debits or falls back", async missing => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  if (missing === "mapping") {
    vi.stubEnv("SWELLO_API_KEY", "synthetic");
    await db.swelloCreatorMapping.updateMany({ where: { creatorUserId: uid }, data: { revokedAt: new Date() } });
  }
  if (missing === "disconnected") await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = await importPost(await folderSnapshot());
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBe("SWELLO_PENDING");
  const targets = await db.postTarget.findMany({ where: { scheduledPostId: post.id } });
  expect(targets).toHaveLength(missing === "disconnected" ? 0 : 1);
  if (targets.length) expect(targets[0].swelloUseAccountDefaults).toBe(true);
  const result = await enqueueScheduledPublish({ postId: post.id, scheduledAt: scheduleTime, intent: { origin: "DRIVE_WATCH_WORKER", userId: uid, campaignId: cid, premiumRail: true, plan: "MAX", hasVideo: true, hasTargets: targets.length > 0, willPublish: true } });
  expect(result.destination).toBe("SWELLO");
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
// ⛳ THE NEW RULING. Dispatch off, consent persisted: the row takes the LEGACY
// transport and is CHARGED like every other legacy row. Consent is preserved on
// the target, not erased — it names Swello again the moment dispatch is on.
// Deliberately does NOT call `enqueueScheduledPublish`: a legacy row genuinely
// goes to the queue/Sheet, which the afterEach sentinel forbids for this lane.
it("actual Drive create with dispatch OFF takes the legacy transport and pays the creation charge", async () => {
  const post = await importPost(await folderSnapshot());
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBeNull();
  const targets = await db.postTarget.findMany({ where: { scheduledPostId: post.id } });
  expect(targets).toHaveLength(1);
  expect(targets[0].swelloUseAccountDefaults).toBe(true);
  const debits = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT" } });
  expect(debits).toHaveLength(1);
  expect(debits[0].amountCredits.toNumber()).toBe(-0.5);
});
it("actual Drive create with dispatch OFF and no reachable account is legacy and unbilled", async () => {
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = await importPost(await folderSnapshot());
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBeNull();
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(0);
  // Nothing publishable, so nothing chargeable — unchanged by the gate.
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("approval-held imports retain consent and have no debit", async () => {
  const post = await importPost(await folderSnapshot(), true);
  expect(post.status).toBe("PENDING_APPROVAL");
  expect(post.publishTransport).toBeNull();
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: post.id } })).toMatchObject({ status: "PENDING_APPROVAL", swelloUseAccountDefaults: true });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("the identical native import still charges the unchanged per-platform price", async () => {
  await db.driveWatchFolder.update({ where: { campaignId: cid }, data: { swelloUseAccountDefaults: false, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" } });
  const post = await importPost(await folderSnapshot());
  expect(post.publishTransport).toBeNull();
  const debits = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT" } });
  expect(debits).toHaveLength(1);
  expect(debits[0].amountCredits.toNumber()).toBe(-0.5);
});
// ⚠️ MOVED TO THE NEW RULING (dispatch gate). Its final assertion — the retry
// creates NO debit — is the deferred-debit contract of the SWELLO transport, so
// it now runs with dispatch ON. With dispatch off the retry is a legacy row and
// is charged; that is the test two above, not a regression here.
it("an error after nested creation rolls back post, targets and credits; retry succeeds once", async () => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  const folder = await folderSnapshot();
  await expect(importPost(folder, false, true)).rejects.toThrow("rollback");
  expect(await db.scheduledPost.count({ where: { userId: uid } })).toBe(0);
  expect(await db.postTarget.count({ where: { connectedAccountId: aid } })).toBe(0);
  await importPost(folder);
  expect(await db.scheduledPost.count({ where: { userId: uid } })).toBe(1);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("two saves from one snapshot serialize; only one can persist", async () => {
  const existing = await folderSnapshot();
  const save = () => db.$transaction(async tx => {
    await validateDriveSwelloSettingsInTx(tx, { userId: uid, campaignId: cid, existing, data: { swelloUseAccountDefaults: true } });
    return tx.driveWatchFolder.update({ where: { id: existing.id }, data: { autoApprove: false } });
  });
  const results = await Promise.allSettled([save(), save()]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
});
it("a consented target blocks direct legacy recovery even before transport selection", async () => {
  const post = await importPost(await folderSnapshot(), true);
  await db.scheduledPost.update({ where: { id: post.id }, data: { status: "SCHEDULED" } });
  expect(await reEnqueueScheduledPublish({ postId: post.id, expectedPublishJobId: null, scheduledAt: scheduleTime, now: Date.now(), reason: "synthetic" })).toBe(false);
});
it.each([true, false])("actual slot fill seeds consent and preserves approval hold=%s", async held => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  const post = await fillPost(null, held);
  expect(post.targets).toHaveLength(1);
  expect(post.targets[0]).toMatchObject({ swelloUseAccountDefaults: true, status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
  expect(post.publishTransport).toBe(held ? null : "SWELLO_PENDING");
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
// ⚠️ MOVED TO THE NEW RULING (dispatch gate). The unheld case above used to
// expect SWELLO_PENDING with dispatch OFF — the stranding defect. The fill still
// SEEDS the consent either way; only the transport reservation is gated.
it.each([true, false])("actual slot fill with dispatch OFF keeps the legacy transport, hold=%s", async held => {
  const post = await fillPost(null, held);
  expect(post.targets).toHaveLength(1);
  expect(post.targets[0]).toMatchObject({ swelloUseAccountDefaults: true, status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
  expect(post.publishTransport).toBeNull();
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("actual slot fill refuses to replace the row's native TikTok choices", async () => {
  await expect(fillPost(false)).rejects.toThrow("different TikTok consent");
  expect(await db.postTarget.findFirst({ where: { connectedAccountId: aid } })).toMatchObject({ swelloUseAccountDefaults: false, tiktokPrivacyLevel: "SELF_ONLY" });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
// ⚠️ MOVED TO THE NEW RULING (dispatch gate). "Keeps ownership" is a statement
// about the SWELLO transport, so it now runs with dispatch ON — every assertion
// below is unchanged. With dispatch OFF there is no ownership to keep: the row
// is a plain legacy Drive shell, which is asserted in the test below. What
// `recoverDriveTargetlessShells` then does with such a shell is NOT asserted
// here — it is a real behaviour change on rows the cron previously could not
// touch, and it is reported for the owner rather than guessed at.
it.each(["new", "fill"])("held %s import keeps ownership with no targets after folder consent is revoked", async kind => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = kind === "new" ? await importPost(await folderSnapshot(), true) : await fillPost(null, true);
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBe("SWELLO_PENDING");
  await db.driveWatchFolder.update({ where: { campaignId: cid }, data: { swelloUseAccountDefaults: false, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" } });
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: null } });
  await recoverDriveTargetlessShells(Date.now() + TARGETLESS_GRACE_MS + 1000);
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(0);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it.each(["new", "fill"])("held %s import with dispatch OFF is a legacy shell, not an owned one", async kind => {
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = kind === "new" ? await importPost(await folderSnapshot(), true) : await fillPost(null, true);
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBeNull();
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it.each(["accounts", "rail"])("real API CAS rejects stale %s edit after a concurrent consent grant", async field => {
  const nativeId = `${prefix}-native`;
  const replacementId = `${prefix}-native-replacement`;
  await db.connectedAccount.createMany({ data: [nativeId, replacementId].map(id => ({ id, userId: uid, campaignId: cid, platform: "TIKTOK" as const, username: "synthetic-native", platformUserId: id, accessToken: "synthetic-native-token", provider: "POST_FOR_ME" })) });
  await db.driveWatchFolder.update({ where: { campaignId: cid }, data: { swelloUseAccountDefaults: false, premiumRail: false, postToAccountIds: [nativeId] } });
  const originalRead = db.driveWatchFolder.findUnique.bind(db.driveWatchFolder);
  const readAfterConcurrentGrant = async (args: Parameters<typeof originalRead>[0]) => {
    const stale = await originalRead(args);
    await db.$transaction(async tx => {
      const data = { swelloUseAccountDefaults: true, premiumRail: true, postToAccountIds: [aid] };
      await validateDriveSwelloSettingsInTx(tx, { userId: uid, campaignId: cid, existing: stale!, data });
      await tx.driveWatchFolder.update({ where: { campaignId: cid }, data });
    });
    return stale;
  };
  // This route only awaits findUnique; its fluent relation methods are unused.
  vi.spyOn(db.driveWatchFolder, "findUnique").mockImplementationOnce(readAfterConcurrentGrant as unknown as typeof originalRead);
  const response = await PATCH(new NextRequest(`http://localhost/api/campaigns/${cid}/drive-watch`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(field === "accounts" ? { postToAccountIds: [replacementId] } : { premiumRail: false }) }), { params: Promise.resolve({ id: cid }) });
  expect(response.status).toBe(409);
  expect(await folderSnapshot()).toMatchObject({ swelloUseAccountDefaults: true, premiumRail: true, postToAccountIds: [aid] });
});

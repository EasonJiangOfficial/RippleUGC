import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
/**
 * ⛳ MOVED TO THE NEW RULING (2026-09-11). The Swello gate is ONE admin kill
 * switch, `SiteSettings.swelloEnabled`, not the five `SWELLO_*_ENABLED` env
 * flags this file used to stub. Owner: *"have a kill switch on admin dashboard
 * not set as an env"*. `importOriginal` is spread so every other site-settings
 * reader in this graph stays real. `SWELLO_API_KEY` is untouched: a credential
 * stays in the environment and is still exercised separately from the switch.
 */
vi.mock("@/lib/site-settings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/site-settings")>()),
  getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled),
}));

import { prisma as db } from "@/lib/prisma";
import { lockDriveImportSettingsInTx, validateDriveSwelloSettingsInTx, DriveSwelloSettingsRefusal } from "@/lib/swello/drive-settings";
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
let dispatchExpected = false;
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
    lockDriveImportSettingsInTx, buildDriveTargetSeeds, stampPremiumRail, createScheduledPostRow, loadEffectivePlan, CAMPAIGN_FULFILMENT: { BOOSTED: "BOOSTED" } };
  const run = new Function(...Object.keys(bindings), `${callbackJs}; return callback;`)(...Object.values(bindings));
  return db.$transaction(async tx => { const post = await run(tx); if (failAfter) throw Error("synthetic rollback"); return post; });
}
async function fillPost(consent: boolean | null, held = false) {
  const folder = await folderSnapshot();
  const claimed = await db.scheduledPost.create({ data: { userId: uid, campaignId: cid, videoId: vid, description: "Synthetic", scheduledAt: scheduleTime, status: "SCHEDULED", ...(consent === null ? {} : { targets: { create: { connectedAccountId: aid, swelloUseAccountDefaults: consent, tiktokPrivacyLevel: consent ? null : "SELF_ONLY" } } }) }, include: { targets: true } });
  const bindings = { folder, claimed, args: { videoId: vid, fileName: "synthetic.mp4" }, rowStatus: held ? "PENDING_APPROVAL" : "SCHEDULED", needsApproval: held, moved: false, scheduledAt: scheduleTime, hasOwnTargets: claimed.targets.length > 0, label: "[Drive fill test]", lockDriveImportSettingsInTx, buildDriveTargetSeeds, DriveSwelloSettingsRefusal, resolveDriveIngestCaption, resolveFillHashtags, driveFolderRail: () => true };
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
  dispatchExpected = false;
  prefix = `drive-consent-${randomUUID()}`;
  uid = `${prefix}-user`; admin = `${prefix}-admin`; cid = `${prefix}-campaign`; aid = `${prefix}-account`; vid = `${prefix}-video`;
  vi.clearAllMocks();
  swelloSwitch.enabled = false;
  vi.stubEnv("SWELLO_API_KEY", "");
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `synthetic-${name}`);
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "MAX", stripeSubscriptionId: "synthetic", trialDecisionMade: true }, { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN" }] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Synthetic Drive", fulfilment: "BOOSTED" } });
  await db.connectedAccount.create({ data: { id: aid, userId: uid, campaignId: cid, platform: "TIKTOK", platformUserId: `partner:swello:${remote}`, providerAccountId: String(remote), provider: "PARTNER", username: "synthetic", accessToken: "" } });
  await db.video.create({ data: { id: vid, userId: uid, filename: "synthetic.mp4", storagePath: `${prefix}.mp4`, driveFileId: prefix, sizeBytes: BigInt(100), mimeType: "video/mp4" } });
    // ⛳ THE FOLDER NOW CARRIES A TIKTOK PRIVACY LEVEL ALONGSIDE ITS CONSENT.
  // Consent says WHICH settings Swello should use; it is not a privacy level,
  // and a target without one cannot be published by any legacy rail. The seed
  // builder therefore refuses to seed a consenting TikTok account for a folder
  // that has not configured one (lib/drive/target-seeds.ts) rather than
  // inventing an audience.
  await db.driveWatchFolder.create({ data: { userId: uid, campaignId: cid, folderId: "synthetic", folderName: "Synthetic", isActive: true, postToAccountIds: [aid], premiumRail: true, swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" } });
  const owner = await db.swelloCreatorMapping.create({ data: { creatorUserId: uid, campaignId: cid, remoteCreatorId: remote - 1, verifiedByUserId: admin } });
  await db.swelloAccountMapping.create({ data: { creatorMappingId: owner.id, connectedAccountId: aid, remoteAccountId: remote, platform: "TIKTOK", schedulable: true, observedAt: new Date() } });
  await grantCycleCredits({ userId: uid, plan: "MAX", cycleKey: prefix });
});
// ⛳ MOVED TO THE NEW RULING (2026-09-10). This used to assert GLOBALLY that no
// test in this file ever queued a job or wrote the handoff Sheet — a statement
// that was only true while a consenting post was stranded off BOTH rails.
// Legacy delivery is now the correct outcome for a post Swello cannot take, so
// the guard still holds by default and the tests that expect delivery say so.
afterEach(async () => {
  if (!dispatchExpected) {
    expect(effects.queue).not.toHaveBeenCalled();
    expect(effects.sheet).not.toHaveBeenCalled();
  }
  await cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});
afterAll(async () => { await cleanup(); await db.$disconnect(); });

// ⛳ MOVED TO THE NEW RULING (2026-09-10). This test used to be called
// "missing %s stays owned and never debits or falls back", and it asserted the
// bug: a consenting Drive import was stamped SWELLO_PENDING with no flag, no
// key or no mapping, went nowhere (both rails refuse a non-null transport that
// Swello will not send), and was never charged. Consent is a settings
// preference, not ownership — lib/swello/transport-selection.ts. A post Swello
// cannot take is an ORDINARY LEGACY POST: unowned, delivered, and billed.
it.each(["flag", "key", "mapping"])("actual Drive create: missing %s publishes and bills on the legacy rail", async missing => {
  dispatchExpected = true;
  effects.sheet.mockResolvedValue({ ok: true, updatedRange: "Scheduled!A7:J7" });
  if (missing === "key") swelloSwitch.enabled = true;
  if (missing === "mapping") {
    swelloSwitch.enabled = true; vi.stubEnv("SWELLO_API_KEY", "synthetic");
    await db.swelloCreatorMapping.updateMany({ where: { creatorUserId: uid }, data: { revokedAt: new Date() } });
  }
  const post = await importPost(await folderSnapshot());
  expect(post.publishTransport).toBeNull();
  const targets = await db.postTarget.findMany({ where: { scheduledPostId: post.id } });
  // The creator's consent SURVIVES — it still describes the settings Swello
  // must use on the day dispatch is enabled — next to the privacy level the
  // legacy rail needs today.
  expect(targets).toHaveLength(1);
  expect(targets[0]).toMatchObject({ swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" });
  // Charged at creation, per platform, exactly like the native import below.
  const debits = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT" } });
  expect(debits).toHaveLength(1);
  expect(debits[0].amountCredits.toNumber()).toBe(-0.5);
  const result = await enqueueScheduledPublish({ postId: post.id, scheduledAt: scheduleTime, intent: { origin: "DRIVE_WATCH_WORKER", userId: uid, campaignId: cid, premiumRail: true, plan: "MAX", hasVideo: true, hasTargets: true, willPublish: true } });
  // A real rail, and no second charge: the enqueue seam replays the same key.
  expect(result.destination).toBe("EXTERNAL_SHEET");
  expect(effects.sheet).toHaveBeenCalledWith(post.id);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
});
it("a disconnected account yields no target, and the row is still not owned", async () => {
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = await importPost(await folderSnapshot());
  expect(post.publishTransport).toBeNull();
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(0);
  // ⚠️ THE CHARGE IS DELIBERATELY NOT ASSERTED HERE. This row exists only
  // because the test drives the creation callback directly; in production the
  // empty-targets guard above it deletes the video, clears the Drive dedup
  // marker and retries later — with no exemption for a consenting folder
  // (pinned by worker/__tests__/drive-consent-not-ownership.test.ts).
});
it("approval-held imports retain consent and have no debit", async () => {
  const post = await importPost(await folderSnapshot(), true);
  expect(post.status).toBe("PENDING_APPROVAL");
  expect(post.publishTransport).toBeNull();
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: post.id } })).toMatchObject({ status: "PENDING_APPROVAL", swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" });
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
it("an error after nested creation rolls back post, targets and credits; retry succeeds once", async () => {
  const folder = await folderSnapshot();
  await expect(importPost(folder, false, true)).rejects.toThrow("rollback");
  expect(await db.scheduledPost.count({ where: { userId: uid } })).toBe(0);
  expect(await db.postTarget.count({ where: { connectedAccountId: aid } })).toBe(0);
  await importPost(folder);
  expect(await db.scheduledPost.count({ where: { userId: uid } })).toBe(1);
  // MOVED: the retry is charged once, like any other legacy row. It used to
  // assert zero, which was consent deferring the charge to an authorization
  // that never ran.
  const debits = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT" } });
  expect(debits).toHaveLength(1);
  expect(debits[0].amountCredits.toNumber()).toBe(-0.5);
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
// ⛳ MOVED TO THE NEW RULING (2026-09-10). This asserted `false`: a consenting
// target BLOCKED legacy recovery. That fence is exactly what made the stranded
// post unrescuable — Swello would not send it and the one sweep that exists to
// re-enqueue it refused to look at it. The claim now asks about the transport
// and nothing else (lib/posts/recover-scheduled.ts).
it("a consented target is recovered by the legacy sweep like any other", async () => {
  dispatchExpected = true;
  const post = await importPost(await folderSnapshot(), true);
  await db.scheduledPost.update({ where: { id: post.id }, data: { status: "SCHEDULED" } });
  expect(await reEnqueueScheduledPublish({ postId: post.id, expectedPublishJobId: null, scheduledAt: scheduleTime, now: Date.now(), reason: "synthetic" })).toBe(true);
  expect(effects.queue).toHaveBeenCalled();
});
it.each([true, false])("actual slot fill seeds consent and preserves approval hold=%s", async held => {
  const post = await fillPost(null, held);
  expect(post.targets).toHaveLength(1);
  expect(post.targets[0]).toMatchObject({ swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE", status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
  // MOVED: the fill used to stamp SWELLO_PENDING inline from the folder's
  // consent. It never asked whether Swello could send; ownership is decided
  // once, by the shared selector, when the post is enqueued.
  expect(post.publishTransport).toBeNull();
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("actual slot fill refuses to replace the row's native TikTok choices", async () => {
  await expect(fillPost(false)).rejects.toThrow("different TikTok consent");
  expect(await db.postTarget.findFirst({ where: { connectedAccountId: aid } })).toMatchObject({ swelloUseAccountDefaults: false, tiktokPrivacyLevel: "SELF_ONLY" });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
// ⛳ MOVED TO THE NEW RULING (2026-09-10). The old assertion was that such a
// shell "keeps ownership" — stamped SWELLO_PENDING — and was therefore excluded
// from shell recovery FOREVER, because every sweep filters `publishTransport:
// null`. That is the strand. A held import with no targets is now simply
// unowned, so once the folder is configured the recovery sweep can rebuild it.
it.each(["new", "fill"])("a held %s import with no targets is unowned, so shell recovery can repair it", async kind => {
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = kind === "new" ? await importPost(await folderSnapshot(), true) : await fillPost(null, true);
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(0);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBeNull();
  await db.driveWatchFolder.update({ where: { campaignId: cid }, data: { swelloUseAccountDefaults: false, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" } });
  await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: null } });
  await recoverDriveTargetlessShells(Date.now() + TARGETLESS_GRACE_MS + 1000);
  // Repaired, still held for approval, and still not charged — the sweep
  // rebuilds targets, it does not release or bill the post.
  expect(await db.postTarget.count({ where: { scheduledPostId: post.id } })).toBe(1);
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe("PENDING_APPROVAL");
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

import { randomUUID } from "node:crypto";
import ts from "typescript";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { BOOSTED_TIKTOK_DEFAULTS_REQUIRED, lockDriveImportSettingsInTx, validateDriveSwelloSettingsInTx, DriveSwelloSettingsRefusal } from "@/lib/swello/drive-settings";
import { SWELLO_BLOCK_LOG_PREFIX } from "@/lib/swello/ready-post";
import { rescheduleNeverSentPending } from "@/lib/swello/reschedule-never-sent";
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
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import type { Prisma } from "@prisma/client";
import { bind, findInWorker } from "./helpers/lift-worker-callback";
import { boostedSlot, H, SwelloSim } from "./helpers/boosted-lifecycle";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { recoverDriveTargetlessShells, TARGETLESS_GRACE_MS } from "@/lib/drive/recover-targetless-shells";
const effects = vi.hoisted(() => ({ queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: effects.queue }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: effects.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn() }));
// The real in-app notice (and its dedupe key); only the stranded-shell notice is stubbed.
vi.mock("@/lib/notification-service", async (original) => ({ ...(await original<typeof import("@/lib/notification-service")>()), notifyCreatorPostStranded: vi.fn() }));
vi.mock("@/lib/plan", async (original) => ({ ...(await original<typeof import("@/lib/plan")>()), requireSoftwareFeatureUser: async () => ({ userId: uid, error: null }) }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: uid, error: null }) }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
// Swello authorization signs the media URL; everything else in storage stays real.
vi.mock("@/lib/storage", async (original) => ({ ...(await original<typeof import("@/lib/storage")>()), createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic` }));

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/ripplev2_qa_swello_drive_consent") throw Error("Requires the exact disposable Drive consent QA lane");
let prefix: string, uid: string, admin: string, cid: string, aid: string, vid: string;
const remote = 1_500_000_000 + Math.floor(Math.random() * 100_000_000);
const scheduleTime = new Date(Date.now() + 3600_000);

// Execute the actual worker transaction callbacks, not mirrored implementations.
// helpers/lift-worker-callback computes each callback's free identifiers from
// the AST and refuses to load if one is unbound (see its header).
const isCreate = (node: ts.Node, src: ts.SourceFile) => ts.isCallExpression(node) && node.expression.getText(src) === "createScheduledPostRow" && node.arguments[0]?.getText(src).includes("DRIVE_WATCH_WORKER");
const createNode = findInWorker((node, src) => { if (!isCreate(node, src)) return; let parent = node.parent; while (parent && !ts.isArrowFunction(parent)) parent = parent.parent; return parent; }, "Drive worker creation callback");
const fillNode = findInWorker((node, src) => ts.isVariableDeclaration(node) && node.name.getText(src) === "updated" && node.initializer && ts.isAwaitExpression(node.initializer) && ts.isCallExpression(node.initializer.expression) && node.getText(src).includes("lockedTargetSeeds") ? node.initializer.expression.arguments[0] : undefined, "Drive fill callback");
// The worker's own (unexported) rail rule, lifted the same way.
const railNode = findInWorker(node => ts.isFunctionDeclaration(node) && node.name?.text === "driveFolderRail" ? node : undefined, "driveFolderRail");
const driveFolderRail = bind(railNode, "driveFolderRail", { stampPremiumRail, CAMPAIGN_FULFILMENT }).with({ stampPremiumRail, CAMPAIGN_FULFILMENT });
const noSlotMove = () => { throw Error("slot move must not run with null boosted limits"); };
// Real exports the callbacks close over (worker/index.ts imports these same names).
const shared = { lockDriveImportSettingsInTx, buildDriveTargetSeeds, hasExplicitSwelloIntent, driveFolderRail, moveBoostedSlotInTx: noSlotMove };
async function folderSnapshot() { return db.driveWatchFolder.findUniqueOrThrow({ where: { campaignId: cid }, include: { campaign: true } }); }
type Folder = Awaited<ReturnType<typeof folderSnapshot>>;
const createBindings = (folder: Folder, held: boolean, fileId: string, at = scheduleTime) => ({ ...shared, folder, needsApproval: held, status: held ? "PENDING_APPROVAL" : "SCHEDULED", youtubeTitle: "Synthetic", label: "[Drive test]", autoCaption: "Synthetic", INITIAL_TOP_SORT_ORDER, fileIndex: 0,
  stampPremiumRail, createScheduledPostRow, loadEffectivePlan, CAMPAIGN_FULFILMENT,
  // The Drive import marker claim (28ea0da72): the Video the poll uploaded,
  // still unmarked at its storagePath, and this poll's Drive file.
  video: { id: vid }, storagePath: `${prefix}.mp4`, file: { id: fileId },
  // The slot-fill names the callback closes over (B14). Null limits skip the
  // slot move: these tests are about consent, and the stub proves it never runs.
  driveBoostedLimits: null, plannedScheduleTime: at, slot: { at }, targetSeeds: [] });
const createCallback = bind(createNode, "Drive worker creation callback", createBindings({} as Folder, false, ""));
async function importPost(folder: Folder, held = false, failAfter = false, at = scheduleTime) {
  // A unique synthetic Drive file id per import, as each poll sees a new file.
  const run = createCallback.with(createBindings(folder, held, `${prefix}-file-${randomUUID()}`, at));
  return db.$transaction(async tx => { const post = await run(tx); if (failAfter) throw Error("synthetic rollback"); return post; });
}
type Claimed = Prisma.ScheduledPostGetPayload<{ include: { targets: true } }>;
const fillBindings = (folder: Folder, claimed: Claimed, held: boolean) => ({ ...shared, folder, claimed, args: { videoId: vid, fileName: "synthetic.mp4" }, rowStatus: held ? "PENDING_APPROVAL" : "SCHEDULED", needsApproval: held, moved: false, scheduledAt: scheduleTime, hasOwnTargets: claimed.targets.length > 0, label: "[Drive fill test]", DriveSwelloSettingsRefusal, resolveDriveIngestCaption, resolveFillHashtags,
  fillBoostedLimits: null, fillAccountIds: [] });
const fillCallback = bind(fillNode, "Drive fill callback", fillBindings({} as Folder, { targets: [] } as unknown as Claimed, false));
async function fillPost(consent: boolean | null, held = false) {
  const folder = await folderSnapshot();
  const claimed = await db.scheduledPost.create({ data: { userId: uid, campaignId: cid, videoId: vid, description: "Synthetic", scheduledAt: scheduleTime, status: "SCHEDULED", ...(consent === null ? {} : { targets: { create: { connectedAccountId: aid, swelloUseAccountDefaults: consent, tiktokPrivacyLevel: consent ? null : "SELF_ONLY" } } }) }, include: { targets: true } });
  // fillPlannedSlot's claimSlot marks the Video in the same tx that attaches the row.
  await db.video.update({ where: { id: vid }, data: { driveFileId: `${prefix}-file-${randomUUID()}` } });
  const run = fillCallback.with(fillBindings(folder, claimed, held));
  await db.$transaction(tx => run(tx));
  return db.scheduledPost.findUniqueOrThrow({ where: { id: claimed.id }, include: { targets: true } });
}
async function cleanup() {
  // A post that reached the posting partner has operations, which reference it.
  await db.swelloOperation.deleteMany({ where: { scheduledPost: { userId: uid } } });
  await db.notification.deleteMany({ where: { userId: uid } });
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
  await db.video.create({ data: { id: vid, userId: uid, filename: "synthetic.mp4", storagePath: `${prefix}.mp4`, driveFileId: null, sizeBytes: BigInt(100), mimeType: "video/mp4" } });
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

it.each(["flag", "key", "mapping", "disconnected"])("actual Drive create: missing %s stays owned and never debits or falls back", async missing => {
  if (missing === "key") vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  if (missing === "mapping") {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
    await db.swelloCreatorMapping.updateMany({ where: { creatorUserId: uid }, data: { revokedAt: new Date() } });
  }
  if (missing === "disconnected") await db.connectedAccount.update({ where: { id: aid }, data: { disconnectedAt: new Date() } });
  const post = await importPost(await folderSnapshot());
  // Read the persisted row: createScheduledPostRow may select the transport after the insert returned.
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBe("SWELLO_PENDING");
  const targets = await db.postTarget.findMany({ where: { scheduledPostId: post.id } });
  expect(targets).toHaveLength(missing === "disconnected" ? 0 : 1);
  if (targets.length) expect(targets[0].swelloUseAccountDefaults).toBe(true);
  const result = await enqueueScheduledPublish({ postId: post.id, scheduledAt: scheduleTime, intent: { origin: "DRIVE_WATCH_WORKER", userId: uid, campaignId: cid, premiumRail: true, plan: "MAX", hasVideo: true, hasTargets: targets.length > 0, willPublish: true } });
  expect(result.destination).toBe("SWELLO");
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("approval-held imports retain consent and have no debit", async () => {
  const post = await importPost(await folderSnapshot(), true);
  expect(post.status).toBe("PENDING_APPROVAL");
  // Spec §2.1 (2026-10-16): a held Boosted import is scheduled with Swello too.
  // createScheduledPostRow selects it AFTER the insert (2203c385a), so the returned row is stale: read the DB.
  expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBe("SWELLO_PENDING");
  expect(await db.postTarget.findFirst({ where: { scheduledPostId: post.id } })).toMatchObject({ status: "PENDING_APPROVAL", swelloUseAccountDefaults: true });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
// 5c0b9ae44 (#1683) routes every new Boosted post through Swello: Boosted
// accounts are posting-partner accounts with no native path, so the debit moved
// from creation to Swello authorization. Boosted posting sends TikTok only with
// the account's own settings (schedule-snapshot.ts), so a native-choice import
// can never be sent. Owner, 2026-10-17 ("This should not be happening"): the
// pending sweep retried it every 2 minutes forever, 0 HTTP calls, no notice,
// never posted, never charged. Production shape: premiumRail null on a BOOSTED
// deal, consent false, PUBLIC_TO_EVERYONE.
it.each([["follows the Boosted deal (premiumRail null)", null], ["is explicitly Boosted", true]] as const)("a native-choice import from a folder that %s is never sent or charged, says why once, and leaves the sweep; the folder save is refused", async (_label, premiumRail) => {
  const sim = new SwelloSim();
  sim.accounts.set(remote, { platform: "tiktok", username: "synthetic" });
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"); vi.stubEnv("SWELLO_API_KEY", "synthetic");
  vi.stubGlobal("fetch", sim.fetch);
  try {
    await db.driveWatchFolder.update({ where: { campaignId: cid }, data: { premiumRail, swelloUseAccountDefaults: false, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" } });
    const at = boostedSlot(6 * H);
    const post = await importPost(await folderSnapshot(), false, false, at);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBe("SWELLO_PENDING");
    // The worker's own next step after the import commits (worker/index.ts).
    const enqueued = await enqueueScheduledPublish({ postId: post.id, scheduledAt: at, intent: { origin: "DRIVE_WATCH_WORKER", userId: uid, campaignId: cid, premiumRail: true, plan: "MAX", hasVideo: true, hasTargets: true, willPublish: true } });
    expect(enqueued).toMatchObject({ destination: "SWELLO", swello: { status: "BLOCKED", reason: "UNSUPPORTED_SETTINGS" } });
    // Three real 2-minute ticks: the first takes it off the sweep, the rest find nothing.
    const ticks = [];
    for (let tick = 0; tick < 3; tick++) ticks.push((await retryPendingDriveSwelloPosts({ userId: uid })).map(r => r.postId));
    expect(ticks).toEqual([[post.id], [], []]);
    const after = await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id }, include: { targets: true } });
    expect(after).toMatchObject({ status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: at });
    expect(after.targets.map(target => target.status)).toEqual(["FAILED"]);
    // Never sent, never charged.
    expect(sim.writes).toEqual([]);
    expect(sim.unexpected).toEqual([]);
    expect(await db.swelloOperation.count({ where: { scheduledPostId: post.id } })).toBe(0);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
    // One notice and one log line, naming the fix and never the partner.
    const notices = await db.notification.findMany({ where: { userId: uid } });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "POST_FAILED", title: "Your Boosted post was not sent", linkUrl: `/posts/${post.id}` });
    expect(notices[0].body).toBe("This Drive upload could not be scheduled for Boosted posting: TikTok on Boosted posting uses the account's own posting settings. Open the post, turn on \"Use this account's posting defaults\" for TikTok, then pick a new time. Turn it on in this deal's Drive auto-post settings too, so new uploads can go out.");
    expect(`${notices[0].title} ${notices[0].body}`).not.toMatch(/swello|automatic|tries again/i);
    const logs = await db.postLog.findMany({ where: { scheduledPostId: post.id } });
    expect(logs.map(log => log.message)).toEqual([`${SWELLO_BLOCK_LOG_PREFIX} [UNSUPPORTED_SETTINGS]. ${notices[0].body}`]);
    // The notice's fix is real: account defaults on the post, then a new time.
    // Sent once and charged the per-platform price once, at the partner's acceptance.
    await db.postTarget.updateMany({ where: { scheduledPostId: post.id }, data: { swelloUseAccountDefaults: true, tiktokPrivacyLevel: null } });
    expect(await rescheduleNeverSentPending({ scheduledPostId: post.id, userId: uid, scheduledAt: boostedSlot(7 * H) })).toMatchObject({ status: "RESCHEDULED", held: false, submit: { status: "RECEIPT_PENDING" } });
    const debits = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT" } });
    expect(debits).toHaveLength(1);
    expect(debits[0].amountCredits.toNumber()).toBe(-0.5);
    expect(sim.scheduleCalls).toHaveLength(1);
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: post.id } })).publishTransport).toBe("SWELLO");
    // Never twice: another tick sends and charges nothing.
    await retryPendingDriveSwelloPosts({ userId: uid });
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(1);
    expect(sim.writes).toHaveLength(1);
    expect(sim.unexpected).toEqual([]);
    // The door at the source (real route): a save that keeps this folder's
    // TikTok choice is refused in words, and nothing is written or flipped.
    const before = await folderSnapshot();
    expect(before).toMatchObject({ premiumRail, swelloUseAccountDefaults: false, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" });
    const response = await PATCH(new NextRequest(`http://localhost/api/campaigns/${cid}/drive-watch`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ postToAccountIds: [aid], tiktokPrivacyLevel: "SELF_ONLY", tiktokAllowComment: !before.tiktokAllowComment }) }), { params: Promise.resolve({ id: cid }) });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe(BOOSTED_TIKTOK_DEFAULTS_REQUIRED);
    expect(await folderSnapshot()).toEqual(before);
  } finally { vi.unstubAllGlobals(); }
});
it("an error after nested creation rolls back post, targets and credits; retry succeeds once", async () => {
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
  const post = await fillPost(null, held);
  expect(post.targets).toHaveLength(1);
  expect(post.targets[0]).toMatchObject({ swelloUseAccountDefaults: true, status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
  // Spec §2.1 (2026-10-16): held or not, the Boosted fill is scheduled with Swello.
  expect(post.publishTransport).toBe("SWELLO_PENDING");
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it("actual slot fill refuses to replace the row's native TikTok choices", async () => {
  // 3e91eb473 (#1674) widened the refusal from TikTok to all Swello consent (Instagram joined).
  await expect(fillPost(false)).rejects.toThrow("different Swello consent");
  expect(await db.postTarget.findFirst({ where: { connectedAccountId: aid } })).toMatchObject({ swelloUseAccountDefaults: false, tiktokPrivacyLevel: "SELF_ONLY" });
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT" } })).toBe(0);
});
it.each(["new", "fill"])("held %s import keeps ownership with no targets after folder consent is revoked", async kind => {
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

/**
 * Boosted posting: the doors and races the lifecycle suites do not reach, end
 * to end on the QA database (spec docs/specs/2026-10-16-boosted-swello-overhaul.md
 * §2 approval model, §3 Swello API, §6 test matrix).
 *
 * Owner, 2026-10-16: "Even without approval, it should still schedule it with
 * Swello, and then, obviously, if it's not approved, don't post it. That should
 * be the gate. It should not send the thing to Swello for the time after it's
 * been approved, because if there's a long approval thing, obviously the
 * 3-hour window will already have passed, and then the scheduled time won't
 * work." / "Handle all the edge cases. Do full testing: end-to-end, unit test,
 * whatever."
 *
 * Doors: the Discord and Slack approval webhooks (genuinely signed), batch-plan
 * rows finalized in the slideout, the slideout's blank-draft create, the Drive
 * fill (the worker's own code), a POST /v1/schedule answered 423, and races.
 *
 * Real: every route handler, Prisma on PostgreSQL, the worker sweep functions.
 * Simulated: Swello's HTTP only (helpers/boosted-lifecycle.ts, spec §3).
 * Mocked: the session, rate limits, pub/sub, the legacy queue and Sheet (which
 * a boosted post must never reach), alerts, and the signed media URL.
 *
 *   scripts/qa/infra/createdb-lane.sh boosted_doors
 *   QA_LANE=boosted_doors scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=boosted_doors scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/boosted-doors.db.test.ts
 * QA_DOORS_CLOCK_SHIFT_H=<hours> runs the whole file with the clock moved.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, cleanupWorld, H, logs, M, money, notices, params, RAW_CODE, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, targetStatuses, UNIT, type World,
} from "./helpers/boosted-lifecycle";
import { cancelAnswer } from "./helpers/boosted-money";
import { HELD_BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import {
  approvalRecords, cleanupDoors, creatorText, decisionEmails, discordApprove, discordRejectButton, discordRejectModal, discordSigner,
  namesSwello, routeApproval, SLACK_SECRET, slackApprove, slackRejectModal, slackRequest, slideoutFinalizeBody, workerDeclarations, workerTxCallback,
} from "./helpers/boosted-doors";

const fx = vi.hoisted(() => ({ uid: "", brand: "", va: "", queue: vi.fn(), sheet: vi.fn(), deleteObject: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/brand-auth", async (original) => ({ ...(await original<typeof import("@/lib/brand-auth")>()), requireBrandSession: async () => ({ userId: fx.brand, brandId: fx.brand, teamRole: "OWNER", error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/va/auth", async (original) => ({ ...(await original<typeof import("@/lib/va/auth")>()), requireVa: async () => ({ vaUserId: fx.va, creatorIds: [fx.uid], error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
// The real module otherwise: batch-plan's replay lease uses its sharedRedis (the QA Redis).
vi.mock("@/lib/rate-limit", async (original) => ({ ...(await original<typeof import("@/lib/rate-limit")>()), checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
  deleteStorageObject: fx.deleteObject,
}));

import { POST as discordWebhook } from "@/app/api/webhooks/discord/route";
import { POST as slackWebhook } from "@/app/api/webhooks/slack/route";
import { POST as batchPlan } from "@/app/api/posts/batch-plan/route";
import { POST as createDraft } from "@/app/api/posts/draft/route";
import { POST as createPost } from "@/app/api/posts/route";
import { DELETE as deletePost, GET as getPost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";
import { POST as brandDecision } from "@/app/api/va/posts/[id]/brand-decision/route";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { APPROVAL_DEADLINE_LEAD_MS, APPROVAL_DEADLINE_SWEEP_GRACE_MS, BOOSTED_APPROVAL_TOO_LATE_COPY, cancelHeldBoostedPastDeadline } from "@/lib/swello/approval-deadline";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";
// The worker's Drive fill imports, bound to the real modules (see workerDeclarations).
import { claimMatchingOpenSlot, resolveFillHashtags, resolveFillSchedule, rollbackSlotClaimArgs } from "@/lib/drive/slot-fill";
import { isDriveFileDedupeViolation } from "@/lib/drive/ready-import";
import { cleanupUncommittedDriveVideo } from "@/lib/drive/credit-refusal-cleanup";
import { deleteStorageObject } from "@/lib/storage"; // mocked above to fx.deleteObject, as the worker's own import is
import { postNeedsApproval } from "@/lib/approval/gate";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";
import { getNextScheduleTime } from "@/lib/drive/schedule-time";
import { getBoostedLimits } from "@/lib/swello/capabilities";
import { moveBoostedSlotInTx } from "@/lib/swello/boosted-slot-guard";
import { DriveSwelloSettingsRefusal, lockDriveImportSettingsInTx } from "@/lib/swello/drive-settings";
import { buildDriveTargetSeeds } from "@/lib/drive/target-seeds";
import { resolveDriveIngestCaption } from "@/lib/drive/auto-caption";
import { syncReviewLinkForPostSafe } from "@/lib/review-link/auto-mint";
import { enqueueScheduledPublish } from "@/lib/scheduling/enqueue";
import { loadEffectivePlan } from "@/lib/credits/effective-plan";
import { logDrivePublishOutcome } from "@/worker/drive-publish-outcome";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { CAMPAIGN_FULFILMENT } from "@/lib/plan/boosted-campaigns";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
import { grantCycleCredits } from "@/lib/credits/cycle";

assertQaDatabase();

const signer = discordSigner();
/** Optional whole-file clock shift (hours), to prove nothing depends on today's hour. */
const SHIFT_MS = Number(process.env.QA_DOORS_CLOCK_SHIFT_H ?? 0) * H;
let sim: SwelloSim;
let world: World | null = null;

const read = async (res: Response) => {
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
};
const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const approve = (pid: string) => selfApprove(request(`/api/posts/${pid}/self-approve`, "POST"), params({ id: pid }));
const vaApprove = (pid: string) => brandDecision(request(`/api/va/posts/${pid}/brand-decision`, "POST", { action: "APPROVED" }), params({ id: pid }));
const del = (pid: string) => deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid }));
const detail = async (pid: string) => read(await getPost(request(`/api/posts/${pid}`, "GET"), params({ id: pid })));
/** Move the clock (Date only; Prisma's own timers stay real). */
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };
const clockAt = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(ms); };
/** Spec §2.3: the earliest JITTERED Swello time of the live group minus 3h. */
const deadline = () => Math.min(...sim.posts.filter(p => p.status === "queued").map(post => Date.parse(post.scheduled_for))) - APPROVAL_DEADLINE_LEAD_MS;
const contentIds = () => sim.posts.map(post => post.content_id).sort();
const deletedIds = () => sim.deleteCalls.map(call => Number(call.path.split("/").pop())).sort();
const deadlineNotices = async (uid: string) => (await notices(uid)).filter(n => n.title === "Your Boosted post was not approved in time");

beforeEach(() => {
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset(); fx.deleteObject.mockReset();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubEnv("DISCORD_PUBLIC_KEY", signer.publicKeyHex);
  vi.stubEnv("SLACK_SIGNING_SECRET", SLACK_SECRET);
  vi.stubGlobal("fetch", sim.fetch);
  if (SHIFT_MS) travel(SHIFT_MS);
});
afterEach(async () => {
  vi.useRealTimers();
  // A Boosted post never reaches a legacy rail, and nothing but Swello is called.
  expect(fx.queue).not.toHaveBeenCalled();
  expect(fx.sheet).not.toHaveBeenCalled();
  expect(sim.unexpected).toEqual([]);
  // Ripple never forces past a Swello warning on its own.
  expect(sim.scheduleCalls.filter(call => call.body?.force === true)).toEqual([]);
  // Never a duplicate: Swello holds at most one live post per account.
  for (const remote of sim.accounts.keys()) expect(sim.liveFor(remote).length, `live Swello posts for account ${remote}`).toBeLessThanOrEqual(1);
  if (world) {
    // Never twice: every refund key is unique and no post gets back more than it paid.
    const rows = await db.creditLedgerEntry.findMany({ where: { userId: world.uid, type: "REFUND" }, select: { idempotencyKey: true } });
    expect(new Set(rows.map(r => r.idempotencyKey)).size).toBe(rows.length);
    for (const post of await db.scheduledPost.findMany({ where: { userId: world.uid }, select: { id: true } })) {
      const paid = await money(world, post.id);
      expect(paid.refunded, `refunds of ${post.id}`).toBeLessThanOrEqual(paid.charged);
    }
  }
  await cleanupDoors(world);
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupDoors(world); await cleanupWorld(world); await db.$disconnect(); });

async function useWorld(options: { brand?: boolean; credits?: boolean } = {}) {
  world = await seedWorld(sim, options);
  fx.uid = world.uid; fx.brand = world.brand ?? ""; fx.va = world.editor;
  return world;
}

/** A held Boosted post (PENDING_APPROVAL) already scheduled with Swello, sent
 * by the real reschedule door, exactly as the lifecycle suite builds it. */
async function heldAtSwello(w: World, at: Date, extra: { editorCut?: boolean; creatorRequireApproval?: boolean } = {}) {
  const seeded = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), ...extra });
  const res = await read(await patch(seeded.pid, { scheduledAt: at.toISOString() }));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ rescheduled: true, held: true, swello: "RECEIPT_PENDING" });
  expect(sim.scheduleCalls).toHaveLength(3);
  return seeded;
}

/** A brand-gated Boosted post at Swello whose approval was routed to `platform`. */
async function brandHeldAtSwello(platform: "DISCORD" | "SLACK", extra: { editorCut?: boolean } = {}) {
  const w = await useWorld({ brand: true });
  await db.campaign.update({ where: { id: w.cid }, data: { approvalMode: platform } });
  const { pid, vid } = await heldAtSwello(w, boostedSlot(5 * H), { creatorRequireApproval: false, ...extra });
  await routeApproval(pid, platform);
  return { w, pid, vid };
}

/** Swello takes the held post off for no approval (the 2-minute sweep). */
async function deadlineCancel(w: World, pid: string) {
  const ids = contentIds();
  travel(deadline() - Date.now() + APPROVAL_DEADLINE_SWEEP_GRACE_MS + M);
  await retryPendingDriveSwelloPosts({ userId: w.uid });
  expect(deletedIds()).toEqual(ids);
  expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
}

it(`runs with the clock shifted ${SHIFT_MS / H}h (QA_DOORS_CLOCK_SHIFT_H)`, () => {
  // performance.* is not faked (toFake: ["Date"]), so it reads the real clock.
  expect(Math.abs(Date.now() - (performance.timeOrigin + performance.now()) - SHIFT_MS)).toBeLessThan(60_000);
});

// ════════════════════════════════════════════════════════════════════════
describe("1. Discord approval webhook (app/api/webhooks/discord, handleApprovalDecision)", () => {
  const discord = async (interaction: unknown, options?: { tamper?: boolean }) => read(await discordWebhook(signer.request(interaction, options)));

  it("a body that does not match its signature is refused 401 and decides nothing", async () => {
    const { pid } = await brandHeldAtSwello("DISCORD");
    const res = await discord(discordApprove(pid), { tamper: true });
    expect(res.status).toBe(401);
    expect((await row(pid)).status).toBe("PENDING_APPROVAL");
    expect(await approvalRecords(pid)).toEqual([{ platform: "DISCORD", status: "PENDING", decidedBy: null }]);
  });

  it("Approve a held post at Swello: SCHEDULED, nothing new sent, buttons cleared, one decision email", async () => {
    const { w, pid } = await brandHeldAtSwello("DISCORD");
    const before = await row(pid);
    const res = await discord(discordApprove(pid));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 7, data: { components: [], embeds: [{ title: "Approved" }] } });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: before.scheduledAt });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    // Approval is only the gate: no new POST, no PATCH, no DELETE.
    expect(sim.writes).toHaveLength(3);
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await approvalRecords(pid)).toEqual([{ platform: "DISCORD", status: "APPROVED", decidedBy: "1300000000000000009" }]);
    const emails = await decisionEmails(pid);
    expect(emails.map(e => e.subject)).toEqual(["Your post was approved ✅"]);
    expect(namesSwello([...(await creatorText(w.uid, pid)), emails[0].htmlBody])).toEqual([]);
    // A replayed click loses the claim: no second email, nothing sent.
    const again = await discord(discordApprove(pid));
    expect(again.body).toMatchObject({ type: 4, data: { flags: 64 } });
    expect(await decisionEmails(pid)).toHaveLength(1);
    expect(sim.writes).toHaveLength(3);
  });

  it("Deny (Reject, then the reason modal): DELETE per content, REJECTED, refunded once, one decision email", async () => {
    const { w, pid } = await brandHeldAtSwello("DISCORD");
    const ids = contentIds();
    // The button only opens the reason modal: nothing is decided yet.
    const modal = await discord(discordRejectButton(pid));
    expect(modal.body).toMatchObject({ type: 9, data: { custom_id: `reject_modal:${pid}` } });
    expect(sim.writes).toHaveLength(3);
    const res = await discord(discordRejectModal(pid, "Wrong product shown"));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 7, data: { components: [], embeds: [{ title: "Rejected" }] } });
    expect(deletedIds()).toEqual(ids);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "REJECTED", rejectionReason: "Wrong product shown", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(await approvalRecords(pid)).toEqual([{ platform: "DISCORD", status: "REJECTED", decidedBy: "1300000000000000009" }]);
    const emails = await decisionEmails(pid);
    expect(emails.map(e => e.subject)).toEqual(["Your post needs changes"]);
    expect(emails[0].htmlBody).toContain("Wrong product shown");
    expect((await logs(pid)).some(l => /denied, so it was taken off the posting partner's schedule/.test(l.message))).toBe(true);
    expect(namesSwello([...(await creatorText(w.uid, pid)), emails[0].htmlBody])).toEqual([]);
    // A second submit of the same modal is refused and refunds nothing again.
    const again = await discord(discordRejectModal(pid, "Wrong product shown"));
    expect(again.body).toMatchObject({ type: 4 });
    expect(sim.deleteCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });

  it("Approve after the deadline cancel: the too-late sentence, nothing sent, still held and off the schedule", async () => {
    const { w, pid } = await brandHeldAtSwello("DISCORD");
    await deadlineCancel(w, pid);
    const writes = sim.writes.length;
    const res = await discord(discordApprove(pid));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ type: 4, data: { flags: 64, content: BOOSTED_APPROVAL_TOO_LATE_COPY } });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(sim.writes).toHaveLength(writes);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(await approvalRecords(pid)).toEqual([{ platform: "DISCORD", status: "PENDING", decidedBy: null }]);
    expect(await decisionEmails(pid)).toEqual([]);
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("2. Slack approval webhook (app/api/webhooks/slack, handleApprovalDecision)", () => {
  const slack = async (payload: unknown, options?: { secret?: string }) => read(await slackWebhook(slackRequest(payload, options)));

  it("a request signed with the wrong secret is refused 401 and decides nothing", async () => {
    const { pid } = await brandHeldAtSwello("SLACK");
    const res = await slack(slackApprove(pid), { secret: "not-the-secret" });
    expect(res.status).toBe(401);
    expect((await row(pid)).status).toBe("PENDING_APPROVAL");
  });

  it("Approve a held post at Swello: SCHEDULED, nothing new sent, one decision email", async () => {
    const { w, pid } = await brandHeldAtSwello("SLACK");
    const before = await row(pid);
    const res = await slack(slackApprove(pid));
    expect(res).toEqual({ status: 200, body: { ok: true } });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: before.scheduledAt });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await approvalRecords(pid)).toEqual([{ platform: "SLACK", status: "APPROVED", decidedBy: "U0SYNTHETIC" }]);
    const emails = await decisionEmails(pid);
    expect(emails.map(e => e.subject)).toEqual(["Your post was approved ✅"]);
    expect(namesSwello([...(await creatorText(w.uid, pid)), emails[0].htmlBody])).toEqual([]);
    // Slack retries a webhook it did not see answered: the replay sends nothing.
    await slack(slackApprove(pid));
    expect(sim.writes).toHaveLength(3);
    expect(await decisionEmails(pid)).toHaveLength(1);
  });

  it("Deny (reason modal submit): DELETE per content, REJECTED, refunded once, one decision email", async () => {
    const { w, pid } = await brandHeldAtSwello("SLACK");
    const ids = contentIds();
    const res = await read(await slackWebhook(slackRequest(slackRejectModal(pid, "Audio is off"))));
    // An EMPTY 200 closes the modal.
    expect(res).toEqual({ status: 200, body: {} });
    expect(deletedIds()).toEqual(ids);
    expect(sim.scheduleCalls).toHaveLength(3);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "REJECTED", rejectionReason: "Audio is off", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(await approvalRecords(pid)).toEqual([{ platform: "SLACK", status: "REJECTED", decidedBy: "U0SYNTHETIC" }]);
    const emails = await decisionEmails(pid);
    expect(emails.map(e => e.subject)).toEqual(["Your post needs changes"]);
    expect(namesSwello([...(await creatorText(w.uid, pid)), emails[0].htmlBody])).toEqual([]);
  });

  it("Approve after the deadline cancel: not applied, nothing sent, still held and off the schedule, the clicker told why", async () => {
    const { w, pid } = await brandHeldAtSwello("SLACK");
    await deadlineCancel(w, pid);
    const writes = sim.writes.length;
    // Slack ignores a block_actions ack body: the clicker is answered through
    // the signed payload's response_url (spec §2.4, as Discord's ephemeral).
    const responseUrl = "https://hooks.slack.com/actions/T0SYNTHETIC/1/synthetic";
    const told: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://hooks.slack.com/")) return sim.fetch(input, init);
      told.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 200 });
    });
    const res = await slack({ ...slackApprove(pid), response_url: responseUrl });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(told).toEqual([{ url: responseUrl, body: { response_type: "ephemeral", replace_original: false, text: BOOSTED_APPROVAL_TOO_LATE_COPY } }]);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(sim.writes).toHaveLength(writes);
    expect(await approvalRecords(pid)).toEqual([{ platform: "SLACK", status: "PENDING", decidedBy: null }]);
    expect(await decisionEmails(pid)).toEqual([]);
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
/** What every Boosted save door must leave behind (spec §2.1). */
async function expectSentAtSave(w: World, pid: string, res: { status: number; body: Record<string, unknown> }, held: boolean, at: Date, options: { videoPath?: string } = {}) {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ held, swello: "RECEIPT_PENDING" });
  // B8 contract (app/api/posts/[id]/route.ts): absent on a plain success, and
  // never a sentence that names the partner.
  expect.soft(res.body.scheduleWarning, "a plain success carries no scheduleWarning").toBeUndefined();
  const after = await row(pid);
  expect(after).toMatchObject({ status: held ? "PENDING_APPROVAL" : "SCHEDULED", publishTransport: "SWELLO", scheduledAt: at, premiumRail: true });
  expect(after.targets).toHaveLength(3);
  expect(targetStatuses(after)).toEqual([held ? "PENDING_APPROVAL" : "SCHEDULED"]);
  // One POST per account, at the creator's time, nothing else written.
  expect(sim.writes).toHaveLength(3);
  expect(sim.scheduleCalls.map(call => (call.body!.accounts as number[])[0]).sort()).toEqual(Object.values(w.accounts).map(a => a.remote).sort());
  for (const call of sim.scheduleCalls) {
    expect(call.body).toMatchObject({ scheduled_for: at.toISOString(), video_url: expect.stringMatching(/^https:\/\//) });
    if (options.videoPath) expect(String(call.body!.video_url)).toContain(encodeURIComponent(options.videoPath));
  }
  const ops = schedules(after.swelloOperations);
  expect(ops.map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
  expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED" || n.type === "POST_NEEDS_RESCHEDULE")).toEqual([]);
  // The slideout re-reads the post: the deadline chip shows only while held.
  const shown = await detail(pid);
  expect(shown.status).toBe(200);
  if (held) {
    expect(shown.body.approvalDeadline).toBe(new Date(deadline()).toISOString());
    expect(shown.body.approvalTooLate).toBe(false);
  } else {
    expect(shown.body.approvalDeadline).toBeUndefined();
  }
  // One pending-sweep tick later nothing more is sent.
  await retryPendingDriveSwelloPosts({ userId: w.uid });
  expect(sim.writes).toHaveLength(3);
  expect(namesSwello(await creatorText(w.uid, pid, res.body.scheduleWarning, res.body.error))).toEqual([]);
}

async function ownVideo(w: World, name: string) {
  return db.video.create({ data: { id: `${w.prefix}-${name}`, userId: w.uid, filename: `${name}.mp4`, storagePath: `${w.prefix}/${name}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
}

describe("3. batch-plan rows, then accounts and a time in the slideout (spec §2.1)", () => {
  it.each([["held", true], ["unheld", false]] as const)("%s: the row is planned free and targetless; the slideout save sends it to Swello at once", async (_label, held) => {
    const w = await useWorld();
    const video = await ownVideo(w, "batch");
    const planned = await read(await batchPlan(request("/api/posts/batch-plan", "POST", {
      batchRunId: randomUUID(), campaignId: w.cid,
      items: [{ ref: "row-1", videoId: video.id, description: "Batch row", scheduledAt: boostedSlot(26 * H).toISOString(), premiumRail: true }],
    })));
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    const outcome = (planned.body.outcomes as Array<{ status: string; postId: string }>)[0];
    expect(outcome.status).toBe("planned");
    const pid = outcome.postId;
    // Planned, not scheduled: no targets, no partner, no charge.
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", publishTransport: null, premiumRail: true, creatorRequireApproval: true, videoId: video.id, targets: [] });
    expect(sim.writes).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 0, refunded: 0 });

    const at = boostedSlot(5 * H);
    const res = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: video.id, at, held, description: "Batch row" })));
    await expectSentAtSave(w, pid, res, held, at);
  });
});

describe("4. the slideout create door: blank draft, then the finalize PATCH (spec §2.1, B8)", () => {
  it.each([["held", true], ["unheld", false]] as const)("%s: sent at save, the right response fields, no partner name in any creator text", async (_label, held) => {
    const w = await useWorld();
    const draft = await read(await createDraft(request("/api/posts/draft", "POST", { campaignId: w.cid })));
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    const pid = String(draft.body.id);
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", videoId: null, publishTransport: null, creatorRequireApproval: true, targets: [] });
    const video = await ownVideo(w, "slideout");
    const at = boostedSlot(5 * H);
    const res = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: video.id, at, held })));
    await expectSentAtSave(w, pid, res, held, at, { videoPath: video.storagePath });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("5. Drive fill of a planned Boosted row (worker/index.ts fillPlannedSlot, lib/drive/slot-fill.ts)", () => {
  const LABEL = "[drive-doors]";
  const drive = workerDeclarations<{
    fillPlannedSlot: (args: Record<string, unknown>) => Promise<{ postId: string; status: string } | null>;
    dispatchDriveImportedPost: (args: Record<string, unknown>) => Promise<void>;
    driveFolderRail: (folder: unknown) => boolean;
  }>(
    ["driveSlotFillStore", "driveFolderRail", "resolveDriveNextScheduleTime", "fillPlannedSlot", "rollbackDriveSlotFill", "dispatchDriveImportedPost"],
    {
      prisma: db, claimMatchingOpenSlot, resolveFillSchedule, resolveFillHashtags, rollbackSlotClaimArgs, isDriveFileDedupeViolation,
      cleanupUncommittedDriveVideo, deleteStorageObject, postNeedsApproval, hasExplicitSwelloIntent, getNextScheduleTime,
      getBoostedLimits, moveBoostedSlotInTx, lockDriveImportSettingsInTx, DriveSwelloSettingsRefusal, buildDriveTargetSeeds,
      resolveDriveIngestCaption, syncReviewLinkForPostSafe, enqueueScheduledPublish, loadEffectivePlan, logDrivePublishOutcome,
      stampPremiumRail, CAMPAIGN_FULFILMENT,
    },
  );

  it.each([["held", true], ["unheld", false]] as const)("%s: the filled post reaches Swello at save or within one pending tick, exactly once", async (_label, held) => {
    const w = await useWorld();
    const ids = [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id];
    await db.driveWatchFolder.create({ data: {
      userId: w.uid, campaignId: w.cid, folderId: `${w.prefix}-folder`, folderName: "Boosted drops", isActive: true, postToAccountIds: ids,
      premiumRail: true, swelloUseAccountDefaults: true, igFacebookCrosspost: false, youtubePrivacy: "public", youtubeMadeForKids: false,
    } });
    // The planner row the file fills, minted by the real batch-plan door (held by default).
    const at = boostedSlot(6 * H);
    const planned = await read(await batchPlan(request("/api/posts/batch-plan", "POST", {
      batchRunId: randomUUID(), campaignId: w.cid, items: [{ ref: "drive-row", description: "Drive fill clip", scheduledAt: at.toISOString(), premiumRail: true }],
    })));
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    const pid = (planned.body.outcomes as Array<{ postId: string }>)[0].postId;
    if (!held) expect((await patch(pid, { creatorRequireApproval: false })).status).toBe(200);

    // The poller has downloaded the file into a Video row; the fill claims the row.
    const video = await db.video.create({ data: { id: `${w.prefix}-drive-video`, userId: w.uid, filename: "Drive fill clip.mp4", storagePath: `${w.prefix}/drive-fill.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const folder = await db.driveWatchFolder.findUniqueOrThrow({ where: { campaignId: w.cid }, include: { campaign: { include: { brand: { select: { orgType: true } } } }, user: true } });
    const accounts = await db.connectedAccount.findMany({ where: { id: { in: ids } }, select: { id: true, platform: true, username: true } });
    const filled = await drive.fillPlannedSlot({
      folder, videoId: video.id, driveFileId: `${w.prefix}-drive-file`, storagePath: video.storagePath, fileName: "Drive fill clip.mp4",
      targetSeeds: buildDriveTargetSeeds({ ...folder, premiumRail: true }, accounts, "SCHEDULED", "Drive fill clip", LABEL),
      now: new Date(), lastScheduledAt: new Date(), scheduledTodayCount: 0, occupiedSlotKeys: new Set<number>(), label: LABEL,
    });
    expect(filled).toMatchObject({ postId: pid, status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
    const saved = await row(pid);
    expect(saved).toMatchObject({ videoId: video.id, premiumRail: true, status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
    expect(saved.targets).toHaveLength(3);

    // At save, or by the 2-minute pending sweep within one tick.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(after.publishTransport, "a Drive-filled Boosted post must be scheduled with Swello whether or not it is held (spec §2.1)").toBe("SWELLO");
    expect(after.status).toBe(held ? "PENDING_APPROVAL" : "SCHEDULED");
    expect(targetStatuses(after)).toEqual([held ? "PENDING_APPROVAL" : "SCHEDULED"]);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.scheduleCalls.every(call => call.body!.scheduled_for === at.toISOString() && String(call.body!.video_url).includes(encodeURIComponent(video.storagePath)))).toBe(true);
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    // Exactly once: another tick sends nothing.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.writes).toHaveLength(3);
    expect(fx.deleteObject).not.toHaveBeenCalled();
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });

  // D2: worker/index.ts's NEW-ROW import (no planned row to fill) reserved
  // Swello only when unheld, so a held import waited for approval.
  it.each([["held (brand gate)", true], ["unheld", false]] as const)("new-row import, %s: the new post reaches Swello at save or within one pending tick, exactly once", async (_label, held) => {
    const w = await useWorld({ brand: held });
    const ids = [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id];
    await db.driveWatchFolder.create({ data: {
      userId: w.uid, campaignId: w.cid, folderId: `${w.prefix}-folder`, folderName: "Boosted drops", isActive: true, postToAccountIds: ids,
      premiumRail: true, swelloUseAccountDefaults: true, igFacebookCrosspost: false, youtubePrivacy: "public", youtubeMadeForKids: false,
    } });
    const folder = await db.driveWatchFolder.findUniqueOrThrow({ where: { campaignId: w.cid }, include: { campaign: { include: { brand: { select: { orgType: true } } } }, user: true } });
    // The worker's own hold rule for a new row.
    const needsApproval = postNeedsApproval(folder.campaign);
    expect(needsApproval).toBe(held);
    const status = held ? "PENDING_APPROVAL" : "SCHEDULED";
    // The poller downloaded the file into an unmarked Video row; the import claims it.
    const video = await db.video.create({ data: { id: `${w.prefix}-drive-new`, userId: w.uid, filename: "Drive new clip.mp4", storagePath: `${w.prefix}/drive-new.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const accounts = await db.connectedAccount.findMany({ where: { id: { in: ids } }, select: { id: true, platform: true, username: true } });
    const at = boostedSlot(6 * H);
    const slot = { at };
    const create = workerTxCallback("const driveCampaignBoosted", {
      driveBoostedLimits: await getBoostedLimits(), moveBoostedSlotInTx, plannedScheduleTime: at, slot,
      targetSeeds: buildDriveTargetSeeds({ ...folder, premiumRail: true }, accounts, status, "Drive new clip", LABEL),
      lockDriveImportSettingsInTx, folder, video: { id: video.id }, storagePath: video.storagePath, file: { id: `${w.prefix}-drive-file-new` },
      buildDriveTargetSeeds, driveFolderRail: drive.driveFolderRail, status, youtubeTitle: "Drive new clip", label: LABEL, autoCaption: "Drive new clip",
      CAMPAIGN_FULFILMENT, stampPremiumRail, createScheduledPostRow, needsApproval, hasExplicitSwelloIntent, loadEffectivePlan, INITIAL_TOP_SORT_ORDER, fileIndex: 0,
    });
    const post = await db.$transaction(tx => create(tx), { maxWait: 5_000, timeout: 10_000 }) as { id: string };
    await drive.dispatchDriveImportedPost({ post, folder, needsApproval, scheduleTime: slot.at, label: LABEL });
    const saved = await row(post.id);
    expect(saved).toMatchObject({ videoId: video.id, premiumRail: true, status });
    expect(saved.targets).toHaveLength(3);

    // At save, or by the 2-minute pending sweep within one tick.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(post.id);
    expect(after.publishTransport, "a new Drive Boosted post must be scheduled with Swello whether or not it is held (spec §2.1)").toBe("SWELLO");
    expect(after.status).toBe(status);
    expect(targetStatuses(after)).toEqual([status]);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.scheduleCalls.every(call => call.body!.scheduled_for === at.toISOString() && String(call.body!.video_url).includes(encodeURIComponent(video.storagePath)))).toBe(true);
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, post.id)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.writes).toHaveLength(3);
    expect(fx.deleteObject).not.toHaveBeenCalled();
    expect(namesSwello(await creatorText(w.uid, post.id))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("6. POST /v1/schedule answered 423 (the dispatcher records UNKNOWN; spec §3)", () => {
  /** Save through `door` with the FIRST POST answered 423 locked. The held
   * case uses the composer: the slideout's held finalize is refused 409 before
   * any send (see section 3/4), which would mask the reconciliation. */
  async function finalizeWith423(w: World, held: boolean, swelloWroteIt: boolean, door: "slideout" | "composer") {
    sim.once("POST", (call, s) => { if (swelloWroteIt) s.commit(call.body!); return swelloError(423, "locked"); }, /^\/v1\/schedule$/);
    const video = await ownVideo(w, "locked");
    const at = boostedSlot(5 * H);
    let pid: string;
    let res: { status: number; body: Record<string, unknown> };
    if (door === "slideout") {
      const draft = await read(await createDraft(request("/api/posts/draft", "POST", { campaignId: w.cid })));
      pid = String(draft.body.id);
      res = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: video.id, at, held })));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    } else {
      res = await read(await createPost(request("/api/posts", "POST", {
        videoId: video.id, description: "Composer save", scheduledAt: at.toISOString(), campaignId: w.cid, creatorRequireApproval: held,
        accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
        tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
        youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
      })));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      pid = String(res.body.id);
    }
    expect(res.body).toMatchObject({ held, swello: "PENDING_CONFIRMATION" });
    // The toast the slideout shows instead of "Locked in": honest, and in words.
    expect(String(res.body.scheduleWarning)).not.toMatch(RAW_CODE);
    expect.soft(String(res.body.scheduleWarning), "creator-facing save warning names the partner").not.toMatch(/swello/i);
    const remote = (sim.scheduleCalls[0].body!.accounts as number[])[0];
    const ops = schedules((await row(pid)).swelloOperations);
    expect(ops.find(op => op.remoteAccountId === remote)).toMatchObject({ state: "UNKNOWN", remoteContentId: null, remotePostId: null });
    expect(ops.filter(op => op.remoteAccountId !== remote).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(sim.scheduleCalls).toHaveLength(3);
    // Before Swello's stuck window has passed, absence proves nothing: no action.
    await runSwelloReceiptReconciliation();
    expect(schedules((await row(pid)).swelloOperations).find(op => op.remoteAccountId === remote)!.state).toBe("UNKNOWN");
    travel(31 * M);
    return { pid, remote, res };
  }

  it("Swello did write it (slideout): the feed match is adopted as the receipt, never a second POST", async () => {
    const w = await useWorld();
    const { pid, remote } = await finalizeWith423(w, false, true, "slideout");
    await runSwelloReceiptReconciliation();
    await runSwelloReceiptReconciliation();
    const after = await row(pid);
    const op = schedules(after.swelloOperations).find(o => o.remoteAccountId === remote)!;
    expect(op).toMatchObject({ state: "RECEIPT_CONFIRMED", remotePostId: sim.liveFor(remote)[0].id, remoteContentId: sim.liveFor(remote)[0].content_id });
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.postsFor(remote)).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED")).toEqual([]);
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });

  it("Swello never wrote it (held, composer): settled NOT_RECEIVED, that share refunded at its refusal, one notice, never resent", async () => {
    const w = await useWorld();
    const { pid, remote } = await finalizeWith423(w, true, false, "composer");
    await runSwelloReceiptReconciliation();
    await runSwelloReceiptReconciliation();
    const after = await row(pid);
    const op = schedules(after.swelloOperations).find(o => o.remoteAccountId === remote)!;
    expect(op).toMatchObject({ state: "REFUSED", refusalCode: "NOT_RECEIVED" });
    // Two accounts stay live and held; the refused one is FAILED.
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    const refusedTarget = after.targets.find(t => t.connectedAccountId === Object.values(w.accounts).find(a => a.remote === remote)!.id)!;
    expect(refusedTarget.status).toBe("FAILED");
    expect(after.targets.filter(t => t !== refusedTarget).map(t => t.status)).toEqual(["PENDING_APPROVAL", "PENDING_APPROVAL"]);
    expect(sim.postsFor(remote)).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
    const told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ title: "Part of your Boosted post was not scheduled", dedupeKey: `swello-refused:${pid}:r1` });
    expect(told[0].body).toContain(swelloRefusalCopy("NOT_RECEIVED"));
    expect(told[0].body).not.toMatch(RAW_CODE);
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("7. races (Promise.all): one consistent state, no duplicate POST, no double charge or refund", () => {
  it("self-approve + brand approve (VA brand-decision) at once: exactly one wins, nothing new sent, one email", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H), { editorCut: true });
    const [mine, theirs] = await Promise.all([approve(pid).then(read), vaApprove(pid).then(read)]);
    const statuses = [mine.status, theirs.status].sort();
    expect(statuses, JSON.stringify([mine.body, theirs.body])).toEqual([200, 409]);
    const winner = mine.status === 200 ? mine : theirs;
    const loser = mine.status === 200 ? theirs : mine;
    expect(winner.body).toMatchObject({ ok: true, held: false, swello: "AT_SWELLO" });
    expect(String(loser.body.error)).toMatch(/already SCHEDULED|not pending approval/);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await decisionEmails(pid)).toHaveLength(1);
  });

  it.each([
    ["30 s before the deadline", -30_000, "approved"],
    ["at the deadline instant", 0, "too late, still at Swello until the sweep's grace ends"],
    ["after the sweep's grace", APPROVAL_DEADLINE_SWEEP_GRACE_MS + 5_000, "too late, taken off"],
  ] as const)("approve vs the deadline sweep %s (offset %i ms): %s", async (_label, offset, expected) => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(4 * H));
    const ids = contentIds();
    const instant = deadline() + offset;
    clockAt(instant);
    const [res] = await Promise.all([approve(pid).then(read), cancelHeldBoostedPastDeadline({ userId: w.uid, now: () => new Date(instant) })]);
    const after = await row(pid);
    if (expected === "approved") {
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(after.status).toBe("SCHEDULED");
      expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
      expect(sim.deleteCalls).toEqual([]);
      expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
      // ...and a later sweep never touches the approved post.
      travel(APPROVAL_DEADLINE_SWEEP_GRACE_MS + 5 * M);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
      expect(sim.deleteCalls).toEqual([]);
      expect(await deadlineNotices(w.uid)).toEqual([]);
      return;
    }
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: BOOSTED_APPROVAL_TOO_LATE_COPY, code: "BOOSTED_APPROVAL_TOO_LATE" });
    expect(after.status).toBe("PENDING_APPROVAL");
    if (offset === 0) {
      // Inside the grace: refused, still at Swello, the sweep waits one tick.
      expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
      expect(sim.deleteCalls).toEqual([]);
      expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
      travel(APPROVAL_DEADLINE_SWEEP_GRACE_MS + M);
      await retryPendingDriveSwelloPosts({ userId: w.uid });
    }
    const settled = await row(pid);
    expect(settled.status).toBe("PENDING_APPROVAL");
    expect(targetStatuses(settled)).toEqual(["CANCELLED"]);
    expect(deletedIds()).toEqual(ids);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
    // A second tick and a second approval change nothing.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect((await read(await approve(pid))).status).toBe(409);
    expect(sim.deleteCalls).toHaveLength(3);
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
  });

  async function expectCancelledOnce(w: World, pid: string, ids: number[]) {
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(deletedIds()).toEqual(ids);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  }

  it("DELETE vs self-approve at once: CANCELLED at Swello, refunded once, the approval never says 'deadline'", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H));
    const ids = contentIds();
    const [deleted, approved] = await Promise.all([del(pid).then(read), approve(pid).then(read)]);
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toMatchObject({ success: true, cancelled: true });
    expect([200, 409]).toContain(approved.status);
    expect(approved.body.code).not.toBe("BOOSTED_APPROVAL_TOO_LATE");
    await expectCancelledOnce(w, pid, ids);
  });

  it("self-approve landing while the DELETE is at Swello (deterministic interleave): the cancel still finishes, refunded once", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H));
    const ids = contentIds();
    const seen: { approved?: { status: number; body: Record<string, unknown> } } = {};
    sim.once("DELETE", async (call, s) => { seen.approved = await read(await approve(pid)); return cancelAnswer(call, s); });
    const deleted = await read(await del(pid));
    expect(seen.approved).toBeDefined();
    expect(seen.approved!.body.code, JSON.stringify(seen.approved!.body)).not.toBe("BOOSTED_APPROVAL_TOO_LATE");
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toMatchObject({ success: true, cancelled: true });
    await expectCancelledOnce(w, pid, ids);
  });

  it.each([["held", true], ["unheld", false]] as const)("two finalize PATCHes of the same draft at once (%s): one post, three targets, three POSTs, one charge, a human answer for the loser", async (_label, held) => {
    const w = await useWorld();
    const draft = await read(await createDraft(request("/api/posts/draft", "POST", { campaignId: w.cid })));
    const pid = String(draft.body.id);
    const video = await ownVideo(w, "double");
    const at = boostedSlot(5 * H);
    const body = slideoutFinalizeBody(w, { videoId: video.id, at, held });
    const results = await Promise.all([patch(pid, body).then(read), patch(pid, body).then(read)]);
    const seen = JSON.stringify(results.map(r => [r.status, r.body.error, r.body.code]));
    expect(results.some(r => r.status === 200), seen).toBe(true);
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
    const after = await row(pid);
    expect(after).toMatchObject({ status: held ? "PENDING_APPROVAL" : "SCHEDULED", publishTransport: "SWELLO", scheduledAt: at });
    expect(after.targets).toHaveLength(3);
    expect(schedules(after.swelloOperations)).toHaveLength(3);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await db.scheduledPost.count({ where: { userId: w.uid } })).toBe(1);
    // The losing click is toasted by the slideout: it must say what happened
    // (already saved), not blame the creator's accounts, and never name Swello.
    for (const loser of results.filter(r => r.status !== 200)) {
      expect(String(loser.body.error), seen).not.toMatch(/swello/i);
      expect(loser.body.code, seen).not.toBe("POST_TRANSPORT_OWNED");
    }
  });

  it("two finalize PATCHes of the same batch-plan row at once (held): one wins, the loser is told the post changed", async () => {
    const w = await useWorld();
    const video = await ownVideo(w, "double-batch");
    const planned = await read(await batchPlan(request("/api/posts/batch-plan", "POST", {
      batchRunId: randomUUID(), campaignId: w.cid,
      items: [{ ref: "row-1", videoId: video.id, description: "Batch row", scheduledAt: boostedSlot(26 * H).toISOString(), premiumRail: true }],
    })));
    const pid = (planned.body.outcomes as Array<{ postId: string }>)[0].postId;
    const at = boostedSlot(5 * H);
    const body = slideoutFinalizeBody(w, { videoId: video.id, at, held: true, description: "Batch row" });
    const results = await Promise.all([patch(pid, body).then(read), patch(pid, body).then(read)]);
    const seen = JSON.stringify(results.map(r => [r.status, r.body.error, r.body.code]));
    expect(results.map(r => r.status).sort(), seen).toEqual([200, 409]);
    const loser = results.find(r => r.status === 409)!;
    expect(loser.body, seen).toEqual({ error: swelloRefusalCopy("STATE_CHANGED"), code: "STATE_CHANGED" });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: at });
    expect(after.targets).toHaveLength(3);
    expect(schedules(after.swelloOperations)).toHaveLength(3);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("held finalize vs the 2-minute pending sweep at once: sent exactly once, one charge, the save answers 200 held", async () => {
    const w = await useWorld();
    const draft = await read(await createDraft(request("/api/posts/draft", "POST", { campaignId: w.cid })));
    const pid = String(draft.body.id);
    const video = await ownVideo(w, "sweep-race");
    const at = boostedSlot(5 * H);
    // The sweep starts the moment this save has selected Swello (SWELLO_PENDING,
    // no operation yet) and runs alongside the rest of the save.
    const sweepOnceSelected = async () => {
      for (let i = 0; i < 5000; i++) {
        if ((await db.scheduledPost.findUniqueOrThrow({ where: { id: pid }, select: { publishTransport: true } })).publishTransport !== null) break;
      }
      return retryPendingDriveSwelloPosts({ userId: w.uid });
    };
    const [res] = await Promise.all([patch(pid, slideoutFinalizeBody(w, { videoId: video.id, at, held: true })).then(read), sweepOnceSelected()]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ held: true });
    expect(res.body.code).toBeUndefined();
    // Whoever sent it, the save says so honestly: taken, or (the sweep's send
    // still in flight) not confirmed yet, in words.
    expect(["RECEIPT_PENDING", "PENDING_CONFIRMATION"]).toContain(res.body.swello);
    expect(String(res.body.scheduleWarning ?? "")).not.toMatch(RAW_CODE);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: at });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    // Neither side tells the creator it failed or was not sent.
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED" || n.type === "POST_NEEDS_RESCHEDULE"), JSON.stringify(res.body)).toEqual([]);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.writes).toHaveLength(3);
    expect(namesSwello(await creatorText(w.uid, pid, res.body.scheduleWarning, res.body.error))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("8. 'Require approval' off then on around the deadline (spec §2.8, B5)", () => {
  const toggle = (pid: string, on: boolean) => patch(pid, { creatorRequireApproval: on }).then(read);
  const neverTransportOwned = (res: { body: Record<string, unknown> }) => expect(res.body.code, JSON.stringify(res.body)).not.toBe("POST_TRANSPORT_OWNED");

  it("off, on, then the decided lock; Approve sends nothing; past the deadline the approved post is left alone", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(4 * H));
    for (const [on, status] of [[false, "SCHEDULED"], [true, "PENDING_APPROVAL"]] as const) {
      const res = await toggle(pid, on);
      neverTransportOwned(res);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ status, creatorRequireApproval: on, held: on });
      expect(targetStatuses(await row(pid))).toEqual([status]);
    }
    // The OFF above was an approval (spec §2.8), so the 2026-08-20 lock keeps
    // the hold: a 409 in words, never the transport-owned one, nothing sent.
    const relocked = await toggle(pid, false);
    neverTransportOwned(relocked);
    expect(relocked.status).toBe(409);
    expect(String(relocked.body.error)).not.toMatch(RAW_CODE);
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", creatorRequireApproval: true, publishTransport: "SWELLO" });
    // Approve is the way out, and it sends nothing new.
    const approved = await read(await approve(pid));
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    expect(sim.writes).toHaveLength(3);
    // Past the deadline: the rule applies only while held.
    travel(deadline() - Date.now() + APPROVAL_DEADLINE_SWEEP_GRACE_MS + M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toEqual([]);
    expect(await deadlineNotices(w.uid)).toEqual([]);
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("off before the deadline, then on after it: refused in words, it stays scheduled, nothing re-sent", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(4 * H));
    const off = await toggle(pid, false);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toMatchObject({ status: "SCHEDULED", held: false, swello: "AT_SWELLO" });
    travel(deadline() - Date.now() + APPROVAL_DEADLINE_SWEEP_GRACE_MS + M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toEqual([]);
    const late = await toggle(pid, true);
    neverTransportOwned(late);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("BOOSTED_APPROVAL_TOO_LATE");
    expect(String(late.body.error)).toMatch(/too soon to hold it for approval/);
    expect(String(late.body.error)).not.toMatch(RAW_CODE);
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", creatorRequireApproval: false, publishTransport: "SWELLO" });
    expect(targetStatuses(await row(pid))).toEqual(["SCHEDULED"]);
    // Off again (already off) only saves the flag.
    const again = await toggle(pid, false);
    neverTransportOwned(again);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  // Ruling 2026-10-17: a post can be held again only while it is at least 4
  // hours (+10 min margin) away (lead-time.ts HELD_BOOSTED_MIN_LEAD_MS). Under that, ON is
  // refused up front; the lifecycle suite pins that refusal.
  it("off, then on again just over the 4h10 held floor before posting: the deadline applies again; cancelled once, refunded once, told once", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await heldAtSwello(w, at);
    expect((await toggle(pid, false)).status).toBe(200);
    travel(at.getTime() - Date.now() - HELD_BOOSTED_MIN_LEAD_MS - M);
    expect(deadline()).toBeGreaterThan(Date.now());
    const held = await toggle(pid, true);
    neverTransportOwned(held);
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    expect(held.body).toMatchObject({ status: "PENDING_APPROVAL", held: true });
    expect(sim.writes).toHaveLength(3);
    await deadlineCancel(w, pid);
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", creatorRequireApproval: true });
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
    // Releasing it now changes nothing, and is never the transport-owned 409.
    const off = await toggle(pid, false);
    neverTransportOwned(off);
    expect(off.status).toBe(409);
    expect(String(off.body.error)).not.toMatch(RAW_CODE);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.deleteCalls).toHaveLength(3);
    expect(await deadlineNotices(w.uid)).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("9. a held post whose video is the editor's accepted cut (lib/swello/post-video-owner.ts)", () => {
  it("Discord Approve: SCHEDULED, Swello already holds the editor's cut, nothing new sent", async () => {
    const { w, pid, vid } = await brandHeldAtSwello("DISCORD", { editorCut: true });
    expect(sim.scheduleCalls.every(call => String(call.body!.video_url).includes(encodeURIComponent(`${w.prefix}/${vid}.mp4`)))).toBe(true);
    const res = await read(await discordWebhook(signer.request(discordApprove(pid))));
    expect(res.body).toMatchObject({ type: 7, data: { embeds: [{ title: "Approved" }] } });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", videoId: vid, editedVideoId: vid });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect(await decisionEmails(pid)).toHaveLength(1);
  });

  /** A planner row an editor delivered into: no targets yet, the accepted cut (owned by the EDITOR) attached. */
  async function cutRow(w: World) {
    const pid = `${w.prefix}-cut-row`;
    const vid = `${pid}-video`;
    await db.video.create({ data: { id: vid, userId: w.editor, filename: "cut.mp4", storagePath: `${w.prefix}/${vid}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    await db.scheduledPost.create({ data: {
      id: pid, userId: w.uid, campaignId: w.cid, videoId: vid, editedVideoId: vid, description: "Editor cut row", scheduledAt: new Date(Date.now() + 26 * H),
      status: "SCHEDULED", premiumRail: true, creatorRequireApproval: true, creativePhase: "FEEDBACK", editorState: "DONE", editorDeliveredAt: new Date(Date.now() - 24 * H), editedByUserId: w.editor,
    } });
    return { pid, vid, path: `${w.prefix}/${vid}.mp4` };
  }

  it("slideout finalize (held) of a planner row holding the cut: sent at save with the editor's cut", async () => {
    const w = await useWorld();
    const { pid, vid, path } = await cutRow(w);
    const at = boostedSlot(4 * H);
    const res = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: vid, at, held: true, description: "Editor cut row" })));
    await expectSentAtSave(w, pid, res, true, at, { videoPath: path });
    expect(await row(pid)).toMatchObject({ videoId: vid, editedVideoId: vid });
  });

  it("slideout finalize (unheld) with the cut, 'Require approval' on, then the deadline cancel: off Swello, refunded once, told once, approval too late", async () => {
    const w = await useWorld();
    const { pid, vid, path } = await cutRow(w);
    const at = boostedSlot(4 * H);
    const res = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: vid, at, held: false, description: "Editor cut row" })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ held: false, swello: "RECEIPT_PENDING" });
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.scheduleCalls.every(call => String(call.body!.video_url).includes(encodeURIComponent(path)))).toBe(true);
    const held = await read(await patch(pid, { creatorRequireApproval: true }));
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    expect(held.body).toMatchObject({ status: "PENDING_APPROVAL", held: true });

    await deadlineCancel(w, pid);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", videoId: vid, editedVideoId: vid });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    const told = await deadlineNotices(w.uid);
    expect(told).toHaveLength(1);
    expect(told[0].body).toMatch(/taken off the posting partner's schedule/);
    expect(told[0].body).toContain(`Your ${3 * UNIT} credits were returned.`);
    expect(told[0].body).not.toMatch(RAW_CODE);
    const late = await read(await approve(pid));
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: BOOSTED_APPROVAL_TOO_LATE_COPY, code: "BOOSTED_APPROVAL_TOO_LATE" });
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(namesSwello(await creatorText(w.uid, pid))).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("10. a held post the save could not send (SWELLO_PENDING, no operation) stays editable (D1)", () => {
  /** A slideout save Swello authorization BLOCKED (no credits yet): the post
   * is SWELLO_PENDING with no operation, waiting for the pending sweep. */
  async function blockedAtSave(held = true) {
    const w = await useWorld({ credits: false });
    const draft = await read(await createDraft(request("/api/posts/draft", "POST", { campaignId: w.cid })));
    const pid = String(draft.body.id);
    const video = await ownVideo(w, "blocked");
    const at = boostedSlot(5 * H);
    const saved = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: video.id, at, held })));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ held, swello: "BLOCKED" });
    expect(await row(pid)).toMatchObject({ status: held ? "PENDING_APPROVAL" : "SCHEDULED", publishTransport: "SWELLO_PENDING", swelloOperations: [] });
    expect(sim.writes).toEqual([]);
    await grantCycleCredits({ userId: w.uid, plan: "MAX", cycleKey: `${w.prefix}-topup` });
    return { w, pid, at };
  }
  const SOUND = "https://www.tiktok.com/music/synthetic-sound-12345";

  it.each([["held", true], ["unheld", false]] as const)("%s: a settings-only PATCH (TikTok sound) is 200, never the transport-owned 409, and sent at save once with the new sound, one charge", async (_label, held) => {
    const { w, pid, at } = await blockedAtSave(held);
    const status = held ? "PENDING_APPROVAL" : "SCHEDULED";
    const res = await read(await patch(pid, { tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: SOUND } } }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBeUndefined();
    expect(res.body).toMatchObject({ held, swello: "RECEIPT_PENDING", status, publishTransport: "SWELLO" });
    expect(res.body.scheduleWarning).toBeUndefined();
    const after = await row(pid);
    expect(after).toMatchObject({ status, publishTransport: "SWELLO", scheduledAt: at });
    expect(targetStatuses(after)).toEqual([status]);
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(sim.scheduleCalls).toHaveLength(3);
    const tiktok = sim.postsFor(w.accounts.TIKTOK.remote);
    expect(tiktok).toHaveLength(1);
    expect(tiktok[0].body).toMatchObject({ sound_url: SOUND, scheduled_for: at.toISOString() });
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    // The sweep sends nothing more.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.writes).toHaveLength(3);
    expect(namesSwello(await creatorText(w.uid, pid, res.body.scheduleWarning, res.body.error))).toEqual([]);
  });

  it("an edit with no sending step (a new video): 200, re-reserved for the sweep, which sends it once", async () => {
    const { w, pid, at } = await blockedAtSave();
    const next = await ownVideo(w, "blocked-recut");
    const res = await read(await patch(pid, { videoId: next.id }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBeUndefined();
    const saved = await row(pid);
    expect(saved).toMatchObject({ status: "PENDING_APPROVAL", videoId: next.id });
    // Sent at save, or reserved again for the sweep: never left unowned.
    expect(["SWELLO", "SWELLO_PENDING"]).toContain(saved.publishTransport);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: at });
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.scheduleCalls.every(call => String(call.body!.video_url).includes(encodeURIComponent(next.storagePath)))).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.writes).toHaveLength(3);
  });

  it("a refused edit hands nothing over: the post stays reserved for the sweep", async () => {
    const { w, pid } = await blockedAtSave();
    const res = await read(await patch(pid, { postToAccountIds: [w.accounts.INSTAGRAM.id], scheduledAt: new Date(Date.now() + 30 * M).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    expect(res.body.code).not.toBe("POST_TRANSPORT_OWNED");
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", swelloOperations: [] });
    expect(sim.writes).toEqual([]);
  });

  it("a held post already at Swello (live operations) still refuses a settings change, and nothing is sent", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H));
    const before = await row(pid);
    const res = await read(await patch(pid, { tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: SOUND } } }));
    expect(res.status).toBe(409);
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: before.scheduledAt });
    expect(sim.writes).toHaveLength(3);
  });
});

/**
 * Boosted posting through Swello, end to end on the QA database
 * (spec docs/specs/2026-10-16-boosted-swello-overhaul.md §6, owner incidents §1/§5).
 *
 * Owner, 2026-10-16: "Even without approval, it should still schedule it with
 * Swello, and then, obviously, if it's not approved, don't post it. That should
 * be the gate."
 *
 * Real: every route handler, Prisma on PostgreSQL, the worker sweep functions.
 * Simulated: Swello's HTTP only (helpers/boosted-lifecycle.ts, spec §3).
 * Mocked: the session, rate limits, pub/sub, the legacy queue and Sheet (which
 * a boosted post must never reach), alerts, and the signed media URL.
 *
 * Run on a lane migrated to the repo head (the sweeps are global, so give it a
 * lane of its own; ripplev2_qa_template and ripplev2_qa trail the head):
 *   scripts/qa/infra/createdb-lane.sh boosted_lifecycle
 *   QA_LANE=boosted_lifecycle scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
 *   QA_LANE=boosted_lifecycle scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/boosted-lifecycle.db.test.ts
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import {
  assertQaDatabase, boostedSlot, heldSlot, nextEtTime, cleanupWorld, foreignRow, H, logs, M, money, needsConfirmation, notices, params, RAW_CODE, request, row,
  schedules, seedPost, seedWorld, swelloError, SwelloSim, targetStatuses, UNIT, type SimCall, type World,
} from "./helpers/boosted-lifecycle";

const fx = vi.hoisted(() => ({ uid: "", brand: "", queue: vi.fn(), sheet: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: fx.uid, error: null }) }));
vi.mock("@/lib/brand-auth", async (original) => ({ ...(await original<typeof import("@/lib/brand-auth")>()), requireBrandSession: async () => ({ userId: fx.brand, brandId: fx.brand, teamRole: "OWNER", error: null }) }));
vi.mock("@/lib/community", async (original) => ({ ...(await original<typeof import("@/lib/community")>()), resolveActingUserId: async () => ({ actingUserId: fx.uid, scopeOrgId: null, impersonating: false, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true, retryAfterSec: 0 }), getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: fx.queue, getJob: vi.fn(async () => null), remove: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: fx.sheet }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(), resolveAlert: vi.fn(), computeFingerprint: () => "synthetic" }));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));

import { POST as createPost } from "@/app/api/posts/route";
import { DELETE as deletePost, GET as getPost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as selfApprove } from "@/app/api/posts/[id]/self-approve/route";
import { POST as brandApprove } from "@/app/api/posts/[id]/approve/route";
import { POST as brandReject } from "@/app/api/posts/[id]/reject/route";
import { POST as reviewApprove } from "@/app/api/public/review/[token]/approve/route";
import { POST as reviewDeny } from "@/app/api/public/review/[token]/deny/route";
import { retryPendingDriveSwelloPosts } from "@/lib/swello/retry-pending-drive";
import { recoverSwelloIntents, retryParkedSwelloEdits, retryParkedSwelloSchedules, settleUnconfirmableSwelloWarnings } from "@/lib/swello/recover-intents";
import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";
import { runSwelloAccountSync } from "@/lib/swello/account-sync";
import { syncSwelloPostStatuses } from "@/lib/swello/status-sync";
import { writeSettledPostStatus } from "@/lib/planner/publish-creative-phase";
import { reconcileRemoteSwelloEdit, SWELLO_FEED_CACHE_MS } from "@/lib/swello/remote-edit";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { APPROVAL_DEADLINE_LEAD_MS, BOOSTED_APPROVAL_TOO_LATE_COPY, easternLabel } from "@/lib/swello/approval-deadline";
import { swelloRefusalCopy } from "@/lib/swello/refusal-copy";
import { POST as createDraft } from "@/app/api/posts/draft/route";
import { boostedSaveNotice, heldApproval, HELD_TOO_LATE_SENTENCE } from "@/components/posts/SwelloSubmissionStatus";
import { HELD_BOOSTED_MIN_LEAD_MS, HELD_BOOSTED_SAFETY_MARGIN_MS } from "@/lib/scheduling/lead-time";
import { slideoutFinalizeBody } from "./helpers/boosted-doors";

assertQaDatabase();

let sim: SwelloSim;
let world: World | null = null;

const patch = (pid: string, body: unknown) => patchPost(request(`/api/posts/${pid}`, "PATCH", body), params({ id: pid }));
const approve = (pid: string) => selfApprove(request(`/api/posts/${pid}/self-approve`, "POST"), params({ id: pid }));
const read = async (res: Response) => ({ status: res.status, body: await res.json() as Record<string, unknown> });
/** Move the clock (Date only; Prisma's own timers stay real). */
const travel = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true }); vi.setSystemTime(Date.now() + ms); };

/** These tests offset slots hours apart from a 5h slot. Start them at 08:00 ET
 * so every slot lands inside the 10:00-22:59 window on one day, whatever the
 * real clock says (after ~17:00 ET two of them snapped to the same next-day
 * 10:00 and the run went red at night). */
const atEtMorning = () => travel(nextEtTime(8) - Date.now());

/** `lead` from now, inside Boosted posting hours: the clock travels first when
 * the posting window would push now+lead to the next morning. */
function soonInWindow(lead: number): Date {
  const gap = boostedSlot(lead).getTime() - Date.now();
  if (gap > lead + 5 * M) travel(gap - lead);
  return boostedSlot(lead);
}

/** The real door the owner used: PATCH { scheduledAt } on a never-sent post. */
async function scheduleWithSwello(pid: string, at: Date) {
  const res = await read(await patch(pid, { scheduledAt: at.toISOString() }));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ rescheduled: true, swello: "RECEIPT_PENDING" });
  return res.body;
}

/** A held Boosted post (PENDING_APPROVAL) already scheduled with Swello. */
async function heldAtSwello(w: World, at: Date, extra: { editorCut?: boolean; review?: boolean; creatorRequireApproval?: boolean } = {}) {
  const seeded = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), ...extra });
  const body = await scheduleWithSwello(seeded.pid, at);
  expect(body.held).toBe(true);
  return seeded;
}

beforeEach(() => {
  // Proof seam: QA_CLOCK_ET=HH:MM starts every test at that ET wall time.
  const clock = process.env.QA_CLOCK_ET?.match(/^(\d\d):(\d\d)$/);
  if (clock) travel(nextEtTime(Number(clock[1]), Number(clock[2])) - Date.now());
  sim = new SwelloSim();
  fx.queue.mockReset(); fx.sheet.mockReset();
  vi.stubEnv("SWELLO_API_KEY", "synthetic-key");
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  vi.stubEnv("SWELLO_RECEIPT_RECONCILIATION_ENABLED", "true");
  vi.stubEnv("SWELLO_STATUS_SYNC_ENABLED", "true");
  vi.stubGlobal("fetch", sim.fetch);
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
  await cleanupWorld(world); world = null;
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
afterAll(async () => { await cleanupWorld(world); await db.$disconnect(); });

async function useWorld(options: { brand?: boolean; credits?: boolean } = {}) {
  world = await seedWorld(sim, options);
  fx.uid = world.uid; fx.brand = world.brand ?? "";
  return world;
}

// ════════════════════════════════════════════════════════════════════════
describe("save: a held Boosted post is scheduled with Swello at once (spec §2.1)", () => {
  it("POST /api/posts (composer) with approval on: 3 POSTs, held, charged once, per-platform times and the deadline visible", async () => {
    const w = await useWorld();
    const video = await db.video.create({ data: { id: `${w.prefix}-own-video`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/own.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    const at = heldSlot();
    const res = await read(await createPost(request("/api/posts", "POST", {
      videoId: video.id, description: "Composer save", scheduledAt: at.toISOString(), campaignId: w.cid, creatorRequireApproval: true,
      accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
      tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
      youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
    })));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ held: true, swello: "RECEIPT_PENDING", status: "PENDING_APPROVAL" });
    expect(res.body.scheduleWarning).toBeUndefined();
    const pid = String(res.body.id);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    // One POST per account, at the creator's time, nothing else written.
    expect(sim.writes).toHaveLength(3);
    expect(sim.scheduleCalls.map(call => (call.body!.accounts as number[])[0]).sort()).toEqual(Object.values(w.accounts).map(a => a.remote).sort());
    for (const call of sim.scheduleCalls) {
      expect(call.body).toMatchObject({ scheduled_for: at.toISOString(), caption: expect.stringContaining("Composer save"), video_url: expect.stringMatching(/^https:\/\//) });
    }
    // The journal holds Swello's receipt (B4: confirmed from the POST itself).
    const ops = schedules(after.swelloOperations);
    expect(ops).toHaveLength(3);
    expect(ops.every(op => op.state === "RECEIPT_CONFIRMED" && op.remoteContentId && op.remotePostId && op.remoteScheduledFor)).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED" || n.type === "POST_NEEDS_RESCHEDULE")).toEqual([]);
    // "it's usually supposed to tell me when each post is going up on each platform"
    const detail = await read(await getPost(request(`/api/posts/${pid}`, "GET"), params({ id: pid })));
    expect(detail.status).toBe(200);
    const targets = detail.body.targets as Array<{ connectedAccountId: string; remoteScheduledFor: string | null }>;
    const jittered = sim.posts.map(post => Date.parse(post.scheduled_for));
    for (const target of targets) {
      const remote = Object.values(w.accounts).find(a => a.id === target.connectedAccountId)!.remote;
      expect(target.remoteScheduledFor).toBe(sim.posts.find(post => post.account_id === remote)!.scheduled_for);
    }
    expect(detail.body.approvalDeadline).toBe(new Date(Math.min(...jittered) - APPROVAL_DEADLINE_LEAD_MS).toISOString());
    expect(detail.body.approvalTooLate).toBe(false);
  });

  async function composerSave(w: World, creatorRequireApproval: boolean, at = heldSlot()) {
    const video = await db.video.create({ data: { id: `${w.prefix}-own-${creatorRequireApproval}`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/own-${creatorRequireApproval}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
    return read(await createPost(request("/api/posts", "POST", {
      videoId: video.id, description: "Composer save", scheduledAt: at.toISOString(), campaignId: w.cid, creatorRequireApproval,
      accountIds: [w.accounts.INSTAGRAM.id, w.accounts.TIKTOK.id, w.accounts.YOUTUBE.id],
      tiktokSettings: { [w.accounts.TIKTOK.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS" } },
      youtubeSettings: { [w.accounts.YOUTUBE.id]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
    })));
  }

  it("POST /api/posts with approval off: SCHEDULED at Swello, 3 POSTs, charged once", async () => {
    const w = await useWorld();
    const res = await composerSave(w, false);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ held: false, swello: "RECEIPT_PENDING", status: "SCHEDULED" });
    const after = await row(String(res.body.id));
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
    expect(await money(w, after.id)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  // Owner 2026-10-17: approval closes 3h before the earliest posting time, and
  // Swello may post up to 60 min early. A held save under 4h used to be sent,
  // charged, then cancelled and refunded minutes later. Ruling 2026-10-17: it
  // is refused up front, before anything is sent or charged (lead-time.ts).
  it("a held save at now+3h05 is refused: 400, the rule in words, 0 Swello calls, 0 charge, no post", async () => {
    const w = await useWorld();
    const before = await db.scheduledPost.count({ where: { userId: w.uid } });
    const res = await composerSave(w, true, soonInWindow(3 * H + 5 * M));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(String(res.body.error)).toMatch(/^Approval closes 3 hours before a Boosted post goes out, so a post that needs approval must be at least 4 hours away\. Pick .+ or later\.$/);
    expect(String(res.body.error)).not.toMatch(/swello/i);
    expect(Date.parse(String(res.body.earliestAt)) - Date.now()).toBeGreaterThan(4 * H - M);
    expect(sim.calls).toEqual([]);
    expect(await db.scheduledPost.count({ where: { userId: w.uid } })).toBe(before);
    expect(await db.creditLedgerEntry.count({ where: { userId: w.uid, type: "DEBIT" } })).toBe(0);
  });

  it("a held save just past the 4h10 floor is accepted: held, sent, charged once, approval still open", async () => {
    const w = await useWorld();
    const res = await composerSave(w, true, soonInWindow(HELD_BOOSTED_MIN_LEAD_MS + M));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ held: true, swello: "RECEIPT_PENDING", status: "PENDING_APPROVAL", approvalTooLate: false });
    expect(Date.parse(String(res.body.approvalDeadline))).toBeGreaterThan(Date.now());
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, String(res.body.id))).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  // The held floor makes "past the cutoff" unreachable AT save, so the clock
  // moves past it instead. Re-pins the too-late path: the save notice and the
  // chip say so, approval is refused, the sweep takes it off and refunds.
  it("a held post whose approval cutoff passes after save: the notice and chip say too late, approval refused, the sweep cancels and refunds", async () => {
    const w = await useWorld();
    sim.jitter.instagram = -60; // Swello's full early jitter: the tightest cutoff.
    const res = await composerSave(w, true, soonInWindow(4 * H + 15 * M));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ held: true, swello: "RECEIPT_PENDING", status: "PENDING_APPROVAL", approvalTooLate: false });
    const pid = String(res.body.id);
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    const deadline = earliest - APPROVAL_DEADLINE_LEAD_MS;
    expect(res.body.approvalDeadline).toBe(new Date(deadline).toISOString());
    // Even at the full -60 jitter, the floor leaves at least its margin to approve.
    expect(deadline - Date.now()).toBeGreaterThanOrEqual(HELD_BOOSTED_SAFETY_MARGIN_MS - M);
    travel(deadline - Date.now() + 30_000);
    // A save on the held post now (re-saving "Require approval") says so plainly.
    const resaved = await read(await patch(pid, { creatorRequireApproval: true }));
    expect(resaved.status, JSON.stringify(resaved.body)).toBe(200);
    expect(resaved.body).toMatchObject({ held: true, approvalTooLate: true });
    expect(boostedSaveNotice(resaved.status, resaved.body, "Locked in")).toEqual({ tone: "warning", kind: "warning", message: HELD_TOO_LATE_SENTENCE });
    const detail = await read(await getPost(request(`/api/posts/${pid}`, "GET"), params({ id: pid })));
    expect(detail.body.approvalTooLate).toBe(true);
    expect(heldApproval(detail.body as Parameters<typeof heldApproval>[0])).toEqual({ kind: "too-late", live: true });
    const late = await read(await approve(pid));
    expect(late.status).toBe(409);
    expect(late.body).toMatchObject({ code: "BOOSTED_APPROVAL_TOO_LATE" });
    // The next 2-minute tick past the sweep grace cancels it at Swello and refunds.
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const off = await read(await getPost(request(`/api/posts/${pid}`, "GET"), params({ id: pid })));
    expect(heldApproval(off.body as Parameters<typeof heldApproval>[0])).toEqual({ kind: "too-late" });
  });

  it("an unheld save at now+3h05 is accepted: the 3h minimum still holds for unheld posts", async () => {
    const w = await useWorld();
    const res = await composerSave(w, false, soonInWindow(3 * H + 5 * M));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ held: false, swello: "RECEIPT_PENDING", status: "SCHEDULED" });
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, String(res.body.id))).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("a brand-gated save at now+3h30 is refused the same way (the creator flag is inert there)", async () => {
    const w = await useWorld({ brand: true });
    const res = await composerSave(w, false, soonInWindow(3 * H + 30 * M));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(sim.calls).toEqual([]);
    expect(await db.creditLedgerEntry.count({ where: { userId: w.uid, type: "DEBIT" } })).toBe(0);
  });

  it("POST /api/posts refused by Swello (400 video_too_large): the save says why in words, FAILED, refunded, told", async () => {
    const w = await useWorld();
    sim.once("POST", () => swelloError(400, "video_too_large"), /^\/v1\/schedule$/);
    const res = await composerSave(w, true);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ held: true, swello: "REFUSED" });
    expect(String(res.body.scheduleWarning)).toContain(swelloRefusalCopy("VIDEO_TOO_LARGE"));
    expect(String(res.body.scheduleWarning)).not.toMatch(RAW_CODE);
    const after = await row(String(res.body.id));
    expect(after).toMatchObject({ status: "FAILED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["FAILED"]);
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(sim.posts).toEqual([]);
    expect(await money(w, after.id)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told.some(n => n.body.includes(swelloRefusalCopy("VIDEO_TOO_LARGE")))).toBe(true);
    expect(told.every(n => !RAW_CODE.test(n.body))).toBe(true);
  });

  it("'No more hunting': a held post with the editor's accepted cut is sent on reschedule, then Approve sends nothing new", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid, vid } = await heldAtSwello(w, at, { editorCut: true });
    const held = await row(pid);
    expect(held).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: at });
    expect(sim.scheduleCalls).toHaveLength(3);
    // The cut the editor owns is the video Swello fetches.
    expect(sim.scheduleCalls.every(call => String(call.body!.video_url).includes(encodeURIComponent(`${w.prefix}/${vid}.mp4`)))).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });

    const res = await read(await approve(pid));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: at });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    // Approval is only the gate: no new POST, no PATCH, no DELETE.
    expect(sim.writes).toHaveLength(3);
    expect(schedules(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("approval is only the posting gate (spec §2.2-§2.5)", () => {
  it("brand Approve of a brand-held post at Swello: SCHEDULED, nothing new sent, creator told", async () => {
    const w = await useWorld({ brand: true });
    const at = boostedSlot(5 * H);
    const { pid } = await heldAtSwello(w, at, { creatorRequireApproval: false });
    const res = await read(await brandApprove(request(`/api/posts/${pid}/approve`, "POST"), params({ id: pid })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: at });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
    expect((await notices(w.uid)).map(n => n.type)).toContain("BRAND_APPROVED");
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("public review link Approve of a held post at Swello: SCHEDULED, nothing new sent", async () => {
    const w = await useWorld({ brand: true });
    const at = boostedSlot(5 * H);
    const { pid, token } = await heldAtSwello(w, at, { creatorRequireApproval: false, review: true });
    const res = await read(await reviewApprove(request(`/api/public/review/${token}/approve`, "POST", {}), params({ token: token! })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ok: true, applied: true });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: at });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
  });

  it("Approve after the deadline is refused BOOSTED_APPROVAL_TOO_LATE and changes nothing", async () => {
    const w = await useWorld();
    const at = heldSlot();
    const { pid } = await heldAtSwello(w, at);
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    // The deadline passes before the 2-minute sweep has run.
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 30_000);
    const res = await read(await approve(pid));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: BOOSTED_APPROVAL_TOO_LATE_COPY, code: "BOOSTED_APPROVAL_TOO_LATE" });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(sim.writes).toHaveLength(3);
  });

  it("deadline sweep (editor's accepted cut): DELETE at Swello, refund, one notice, still held; Approve says too late; a new time re-schedules it held; Approve then sends nothing", async () => {
    const w = await useWorld();
    const at = heldSlot();
    const { pid } = await heldAtSwello(w, at, { editorCut: true });
    const contentIds = sim.posts.map(post => post.content_id).sort();
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);

    await retryPendingDriveSwelloPosts({ userId: w.uid });
    // One DELETE per Swello content, and no POST.
    expect(sim.deleteCalls.map(call => Number(call.path.split("/").pop())).sort()).toEqual(contentIds);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    let after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_CONFIRMED", "CANCEL_CONFIRMED", "CANCEL_CONFIRMED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const deadline = (await notices(w.uid)).filter(n => n.title === "Your Boosted post was not approved in time");
    expect(deadline).toHaveLength(1);
    expect(deadline[0].body).toMatch(/taken off the posting partner's schedule/);
    expect(deadline[0].body).toContain(`Your ${3 * UNIT} credits were returned.`);
    expect(deadline[0].body).not.toMatch(RAW_CODE);
    expect((await logs(pid)).some(l => l.level === "WARN" && /approval deadline passed/.test(l.message))).toBe(true);

    // A second tick sends nothing and says nothing again.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.writes).toHaveLength(6);
    expect((await notices(w.uid)).filter(n => n.title === "Your Boosted post was not approved in time")).toHaveLength(1);

    const late = await read(await approve(pid));
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: BOOSTED_APPROVAL_TOO_LATE_COPY, code: "BOOSTED_APPROVAL_TOO_LATE" });

    // Owner: "Pick a new time." A reschedule past the held floor (4h10) sends a NEW revision and stays held.
    const next = boostedSlot(HELD_BOOSTED_MIN_LEAD_MS + M);
    const resched = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(resched.status, JSON.stringify(resched.body)).toBe(200);
    expect(resched.body).toMatchObject({ held: true });
    after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: next });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    const revision2 = schedules(after.swelloOperations).filter(op => op.revision === 2);
    expect(revision2).toHaveLength(3);
    expect(revision2.every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
    expect(sim.scheduleCalls).toHaveLength(6);
    expect(sim.scheduleCalls.slice(3).every(call => call.body!.scheduled_for === next.toISOString())).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });

    const ok = await read(await approve(pid));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    expect((await row(pid)).status).toBe("SCHEDULED");
    expect(sim.writes).toHaveLength(9);
  });

  it("the deadline sweep never touches an approved post", async () => {
    const w = await useWorld();
    const at = heldSlot();
    const { pid } = await heldAtSwello(w, at);
    expect((await read(await approve(pid))).status).toBe(200);
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 5 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toEqual([]);
    expect((await row(pid)).status).toBe("SCHEDULED");
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("every approval door after the deadline cancel says too late (spec §2.4)", () => {
  async function takenOffAtDeadline(w: World, pid: string) {
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  }

  it.each(["brand Approve", "review link Approve"])("%s: 409 BOOSTED_APPROVAL_TOO_LATE, still held and off the schedule", async door => {
    const w = await useWorld({ brand: true });
    const { pid, token } = await heldAtSwello(w, heldSlot(), { creatorRequireApproval: false, review: true });
    await takenOffAtDeadline(w, pid);
    const res = await read(door === "brand Approve"
      ? await brandApprove(request(`/api/posts/${pid}/approve`, "POST"), params({ id: pid }))
      : await reviewApprove(request(`/api/public/review/${token}/approve`, "POST", {}), params({ token: token! })));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: BOOSTED_APPROVAL_TOO_LATE_COPY, code: "BOOSTED_APPROVAL_TOO_LATE" });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect((await notices(w.uid)).filter(n => n.type === "BRAND_APPROVED")).toEqual([]);
  });

  it("'Require approval' OFF after the deadline cancel: 409 BOOSTED_APPROVAL_TOO_LATE, never the transport-owned 409", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, heldSlot());
    await takenOffAtDeadline(w, pid);
    const res = await read(await patch(pid, { creatorRequireApproval: false }));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: BOOSTED_APPROVAL_TOO_LATE_COPY, code: "BOOSTED_APPROVAL_TOO_LATE" });
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", creatorRequireApproval: true });
    expect(sim.scheduleCalls).toHaveLength(3);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("denial takes a held post off Swello and refunds it (spec §2.5)", () => {
  it("brand Reject (editor's accepted cut): DELETE per content, REJECTED, refunded, creator told", async () => {
    const w = await useWorld({ brand: true });
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H), { creatorRequireApproval: false, editorCut: true });
    const contentIds = sim.posts.map(post => post.content_id).sort();
    const res = await read(await brandReject(request(`/api/posts/${pid}/reject`, "POST", { reason: "Wrong product shown" }), params({ id: pid })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ ok: true, swello: "CANCELLED" });
    expect(sim.deleteCalls.map(call => Number(call.path.split("/").pop())).sort()).toEqual(contentIds);
    expect(sim.scheduleCalls).toHaveLength(3);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "REJECTED", rejectionReason: "Wrong product shown", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const told = (await notices(w.uid)).filter(n => n.type === "BRAND_REJECTED");
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain("Wrong product shown");
    expect((await logs(pid)).some(l => /denied, so it was taken off the posting partner's schedule/.test(l.message))).toBe(true);
  });

  it("public review link Deny: DELETE per content, REJECTED, refunded", async () => {
    const w = await useWorld({ brand: true });
    const { pid, token } = await heldAtSwello(w, boostedSlot(5 * H), { creatorRequireApproval: false, review: true });
    const res = await read(await reviewDeny(request(`/api/public/review/${token}/deny`, "POST", { reason: "Audio is off" }), params({ token: token! })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(sim.deleteCalls).toHaveLength(3);
    expect(sim.scheduleCalls).toHaveLength(3);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "REJECTED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["REJECTED"]);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("reschedule: held, never-sent and refused posts get a new schedule (owner: 'even when I try to schedule ahead')", () => {
  it("a held post already at Swello: the new time reaches Swello for every account and it stays held", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H));
    const next = boostedSlot(28 * H);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.body.code).not.toBe("POST_TRANSPORT_OWNED");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.held).toBe(true);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: next });
    // Swello holds exactly one live post per account, at the new time.
    for (const account of Object.values(w.accounts)) {
      const live = sim.liveFor(account.remote);
      expect(live).toHaveLength(1);
      expect(live[0].requested_for).toBe(next.toISOString());
    }
  });

  it.each([
    ["'2099 format' (needs approval)", true, "PENDING_APPROVAL"],
    ["'caveman format' (no approval)", false, "SCHEDULED"],
  ] as const)("FAILED never-sent %s: scheduled with Swello at the new time, charged once", async (_label, needsApproval, status) => {
    const w = await useWorld();
    // Production shape: FAILED, SWELLO_PENDING, 0 ops, slot = approval + 5 min (past).
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: needsApproval, description: "2099 format" });
    const next = boostedSlot(5 * H);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // A held save also answers its approval cutoff (3h before the earliest jittered time).
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    expect(res.body).toEqual({ success: true, rescheduled: true, held: needsApproval, swello: "RECEIPT_PENDING", ...(needsApproval ? { approvalDeadline: new Date(earliest - APPROVAL_DEADLINE_LEAD_MS).toISOString(), approvalTooLate: false } : {}) });
    const after = await row(pid);
    expect(after).toMatchObject({ status, publishTransport: "SWELLO", scheduledAt: next });
    expect(targetStatuses(after)).toEqual([status]);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(sim.scheduleCalls.every(call => call.body!.scheduled_for === next.toISOString())).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    // The pending sweep leaves it alone now (it used to FAIL it within 2 minutes).
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect((await row(pid)).status).toBe(status);
    expect(sim.writes).toHaveLength(3);
  });

  it("SCHEDULED never-sent (a blocked submit): the new time is sent to Swello", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + H), creatorRequireApproval: false });
    const next = boostedSlot(6 * H);
    await scheduleWithSwello(pid, next);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: next });
    expect(sim.scheduleCalls).toHaveLength(3);
  });

  it("a group Swello refused (400 video_unreachable): refunded and told; a new time sends a new revision (B2)", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", () => swelloError(400, "video_unreachable"), /^\/v1\/schedule$/);
    const first = await read(await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() }));
    expect(first.status).toBe(409);
    expect(first.body).toMatchObject({ code: "SWELLO_REFUSED", swello: "REFUSED" });
    expect(String(first.body.error)).toContain(swelloRefusalCopy("VIDEO_UNREACHABLE"));
    expect(String(first.body.error)).not.toMatch(RAW_CODE);
    // Only the refused account was ever POSTed; Swello wrote nothing.
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(sim.posts).toEqual([]);
    let after = await row(pid);
    expect(after).toMatchObject({ status: "FAILED", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["FAILED"]);
    expect(schedules(after.swelloOperations).map(op => op.refusalCode).sort()).toEqual(["SIBLING_REFUSED", "SIBLING_REFUSED", "VIDEO_UNREACHABLE"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told.length).toBeGreaterThan(0);
    expect(told.some(n => n.body.includes(swelloRefusalCopy("VIDEO_UNREACHABLE")))).toBe(true);
    expect(told.some(n => n.body.includes(`Your ${3 * UNIT} credits were returned.`))).toBe(true);
    expect(told.every(n => !RAW_CODE.test(n.body))).toBe(true);

    const next = boostedSlot(8 * H);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", scheduledAt: next });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(schedules(after.swelloOperations).filter(op => op.revision === 2).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(sim.scheduleCalls).toHaveLength(4);
    expect(await money(w, pid)).toEqual({ charged: 6 * UNIT, refunded: 3 * UNIT });
  });

  it("'TESTING RANDOM SIDE' (held, null transport): a new time schedules it with Swello and keeps it held", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: new Date(Date.now() + 26 * H), description: "TESTING RANDOM SIDE" });
    const next = boostedSlot(6 * H);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.body.code).not.toBe("POST_TRANSPORT_OWNED");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Swello took it: a plain success, as POST /api/posts answers (no warning,
    // and never "Swello" to a creator).
    expect(res.body.scheduleWarning).toBeUndefined();
    expect(res.body.swello).toBe("RECEIPT_PENDING");
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: next, publishTransport: "SWELLO" });
    expect(sim.scheduleCalls).toHaveLength(3);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("'Require approval' is a Ripple setting in every transport state (spec §2.8, B5)", () => {
  const toggle = (pid: string, on: boolean) => patch(pid, { creatorRequireApproval: on });

  it("OFF on a held post at Swello releases it like Approve: nothing sent", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(5 * H));
    const res = await read(await toggle(pid, false));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ held: false, swello: "AT_SWELLO", status: "SCHEDULED", creatorRequireApproval: false });
    expect(targetStatuses(await row(pid))).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
  });

  it("ON on a scheduled post at Swello holds it without touching Swello", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    const res = await read(await toggle(pid, true));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ held: true, status: "PENDING_APPROVAL", creatorRequireApproval: true });
    expect(targetStatuses(await row(pid))).toEqual(["PENDING_APPROVAL"]);
    expect(sim.writes).toHaveLength(3);
  });

  it("ON inside the approval deadline is refused with an honest sentence; it stays scheduled", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, heldSlot());
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + M);
    const res = await read(await toggle(pid, true));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("BOOSTED_APPROVAL_TOO_LATE");
    expect(String(res.body.error)).toMatch(/too soon to hold it for approval/);
    expect(String(res.body.error)).not.toMatch(RAW_CODE);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", creatorRequireApproval: false });
    expect(sim.writes).toHaveLength(3);
  });

  // Ruling 2026-10-17: holding a post under 4h away leaves no approval window.
  it("ON at now+3h30 on a post at Swello whose approval deadline has not passed yet: refused, stays scheduled, nothing sent", async () => {
    const w = await useWorld();
    sim.jitter = { instagram: 0, tiktok: 0, youtube: 0 };
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, soonInWindow(3 * H + 30 * M));
    const res = await read(await toggle(pid, true));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(String(res.body.error)).toMatch(/at least 4 hours away/);
    expect(String(res.body.error)).not.toMatch(/swello/i);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", creatorRequireApproval: false });
    expect(targetStatuses(after)).toEqual(["SCHEDULED"]);
    expect(sim.writes).toHaveLength(3);
  });

  // Never sent: its deadline is its own time minus 4h, already past, so the
  // existing deadline refusal answers first (409, "It stays scheduled").
  it("ON at now+3h30 on a never-sent post (SWELLO_PENDING): refused, stays scheduled; just past the 4h10 floor it holds", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: soonInWindow(3 * H + 30 * M), creatorRequireApproval: false });
    const res = await read(await toggle(pid, true));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe("BOOSTED_APPROVAL_TOO_LATE");
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", creatorRequireApproval: false });
    const later = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: soonInWindow(HELD_BOOSTED_MIN_LEAD_MS + M), creatorRequireApproval: false });
    const ok = await read(await toggle(later.pid, true));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ held: true, status: "PENDING_APPROVAL" });
    expect(sim.writes).toEqual([]);
  });

  it("ON at now+3h30 on a null-transport Boosted post (legacy PATCH): refused, stays scheduled, nothing sent", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: null, scheduledAt: soonInWindow(3 * H + 30 * M), creatorRequireApproval: false });
    const res = await read(await toggle(pid, true));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", creatorRequireApproval: false });
    expect(sim.writes).toEqual([]);
  });

  it("OFF on a held never-sent post (SWELLO_PENDING) releases it and sends it now", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: boostedSlot(5 * H) });
    const res = await read(await toggle(pid, false));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ held: false, swello: "RECEIPT_PENDING", status: "SCHEDULED" });
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(sim.scheduleCalls).toHaveLength(3);
  });

  it("ON on a scheduled never-sent post (SWELLO_PENDING) holds it without touching Swello", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: boostedSlot(26 * H), creatorRequireApproval: false });
    const res = await read(await toggle(pid, true));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ held: true, status: "PENDING_APPROVAL" });
    expect(sim.calls.filter(call => call.path !== "/v1/capabilities")).toEqual([]);
  });

  it.each([true, false])("FAILED never-sent: toggle %s only saves the flag", async on => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: !on });
    const res = await read(await toggle(pid, on));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await row(pid)).toMatchObject({ status: "FAILED", publishTransport: "SWELLO_PENDING", creatorRequireApproval: on });
    expect(sim.writes).toEqual([]);
  });

  it("ON on a post whose Swello group was refused (FAILED, SWELLO) only saves the flag", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    sim.once("POST", () => swelloError(400, "video_too_large"), /^\/v1\/schedule$/);
    expect((await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() })).status).toBe(409);
    const writes = sim.writes.length;
    const res = await read(await toggle(pid, true));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await row(pid)).toMatchObject({ status: "FAILED", publishTransport: "SWELLO", creatorRequireApproval: true });
    expect(sim.writes).toHaveLength(writes);
  });

  it("OFF on a held null-transport post ('TESTING RANDOM SIDE') with time to spare: released and sent to Swello", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: boostedSlot(6 * H) });
    const res = await read(await toggle(pid, false));
    expect(res.body.code).not.toBe("POST_TRANSPORT_OWNED");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO" });
    expect(sim.scheduleCalls).toHaveLength(3);
  });

  it("OFF on a held null-transport post under 3h away: 400 BOOSTED_MIN_LEAD_TIME and it stays held (B1)", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: new Date(Date.now() + H) });
    const res = await read(await toggle(pid, false));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: null, creatorRequireApproval: true });
    expect(sim.writes).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("owner incident 'I already approved it but it went back into this state' (B1)", () => {
  it.each([["past-due", -H], ["under 3 hours away", H]])("Approve on a %s post not yet at Swello says to pick a new time and keeps it held", async (_label, offset) => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: null, scheduledAt: new Date(Date.now() + offset) });
    const res = await read(await approve(pid));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BOOSTED_MIN_LEAD_TIME");
    expect(String(res.body.error)).toMatch(/later time/);
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: null });
    // ...and the 2-minute sweep does not FAIL it behind the creator's back.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect((await row(pid)).status).toBe("PENDING_APPROVAL");
    expect(sim.writes).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("Change Time right after send (owner: 'Swello edit refused: GROUP_NOT_CONFIRMED', B4/B12)", () => {
  async function scheduledAtSwello(w: World, at: Date) {
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, at);
    return pid;
  }

  it.each([["confirmed from the POST receipt", false], ["receipt still pending", true]])("%s: the new time is PATCHed to Swello, confirmed by a GET, and saved", async (_label, pending) => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwello(w, at);
    // 'No more hunting' sat in RECEIPT_PENDING with Swello's ids already known.
    if (pending) await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, action: "SCHEDULE" }, data: { state: "RECEIPT_PENDING", receiptConfirmedAt: null } });
    const next = boostedSlot(H, at.getTime());
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.scheduleWarning).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain("GROUP_NOT_CONFIRMED");
    expect(sim.patchCalls).toHaveLength(3);
    expect(sim.patchCalls.every(call => call.body!.scheduled_for === next.toISOString())).toBe(true);
    expect(sim.scheduleCalls).toHaveLength(3);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", scheduledAt: next });
    expect(after.swelloOperations.filter(op => op.action === "PATCH").map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    for (const account of Object.values(w.accounts)) expect(sim.liveFor(account.remote).map(p => p.requested_for)).toEqual([next.toISOString()]);
  });

  it("423 locked on every account: 423 with the lock sentence, PATCHes settled, the same edit never resent", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwello(w, at);
    for (let i = 0; i < 3; i++) sim.once("PATCH", () => swelloError(423, "locked"));
    const next = boostedSlot(H, at.getTime());
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status).toBe(423);
    expect(res.body).toMatchObject({ error: swelloRefusalCopy("LOCKED"), code: "LOCKED" });
    const after = await row(pid);
    expect(after.scheduledAt).toEqual(at);
    expect(after.swelloOperations.filter(op => op.action === "PATCH").map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", "LOCKED"], ["REFUSED", "LOCKED"], ["REFUSED", "LOCKED"]]);
    // Asking again does not hammer Swello: a locked slot stays locked.
    expect((await patch(pid, { scheduledAt: next.toISOString() })).status).toBe(423);
    expect(sim.patchCalls).toHaveLength(3);
  });

  it.each([
    ["503 temporarily_unavailable", () => swelloError(503, "temporarily_unavailable", { "retry-after": "30" }), "TEMPORARILY_UNAVAILABLE"],
    ["429 rate_limited", () => swelloError(429, "rate_limited", { "retry-after": "1" }), "RATE_LIMITED"],
    ["400 scheduled_too_soon", () => swelloError(400, "scheduled_too_soon"), "SCHEDULED_TOO_SOON"],
    ["409 needs_confirmation", () => needsConfirmation("posts_too_close"), "NEEDS_CONFIRMATION"],
  ] as const)("PATCH answered %s: settled REFUSED, an honest sentence, and a later edit is allowed (B3)", async (_label, answer, code) => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwello(w, at);
    for (let i = 0; i < 3; i++) sim.once("PATCH", answer);
    const next = boostedSlot(H, at.getTime());
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status).toBe(202);
    const warning = String(res.body.scheduleWarning);
    expect(warning).toBe(swelloRefusalCopy(code));
    expect(warning).not.toMatch(RAW_CODE);
    expect(JSON.stringify(res.body)).not.toContain("Swello edit refused");
    let after = await row(pid);
    expect(after.scheduledAt).toEqual(at);
    expect(after.swelloOperations.filter(op => op.action === "PATCH").map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", code], ["REFUSED", code], ["REFUSED", code]]);
    // The schedule sweeps never resend an edit, so the sentence must not
    // promise that they will. (The parked-edit pass does resend 429/503, and
    // the sentence says so: see "a Change Time Swello answered 429/503".)
    travel(2 * M);
    await runSwelloReceiptReconciliation();
    await recoverSwelloIntents({ userId: w.uid });
    await retryParkedSwelloSchedules();
    expect(sim.patchCalls).toHaveLength(3);
    expect.soft(warning, "the sentence promises an automatic retry that no sweep performs").not.toMatch(/tries again/i);
    // B3: not MUTATION_PENDING. The creator's next edit goes through.
    const retry = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(sim.patchCalls).toHaveLength(6);
    after = await row(pid);
    expect(after.scheduledAt).toEqual(next);
  });
});

// ════════════════════════════════════════════════════════════════════════
// Owner: "when I changed the time from 10pm to 8pm it showed that message it
// didnt work" and "even when I try to schedule ahead it gives me this problem".
// A held post at Swello takes a Change Time and stays held; the approval
// deadline follows the edit (spec §2.3).

/** An approved (SCHEDULED) post already at Swello. */
async function scheduledAtSwelloPost(w: World, at: Date) {
  const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
  await scheduleWithSwello(pid, at);
  return pid;
}
/** Swello caches GET /v1/posts ~5 min: answer the next `n` reads with the feed as it is now. */
function staleFeed(n: number) {
  const snapshot = JSON.parse(JSON.stringify([...sim.foreign, ...sim.posts]));
  for (let i = 0; i < n; i++) {
    sim.once("GET", () => new Response(JSON.stringify({ data: { object: "list", total: snapshot.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: snapshot } }), { status: 200, headers: { "content-type": "application/json" } }), /^\/v1\/posts$/);
  }
}
const deadlineOf = async (pid: string) => (await read(await getPost(request(`/api/posts/${pid}`, "GET"), params({ id: pid })))).body.approvalDeadline as string | null;
const edits = <T extends { action: string }>(ops: T[]) => ops.filter(op => op.action === "PATCH");
const EDIT_NOT_MADE = "Your Boosted post change was not made";

describe("a held post's Change Time reaches Swello and moves its approval deadline (Defect A)", () => {
  // A held post meets the held rule first (4 hours, ruling 2026-10-17).
  it.each([["held", true], ["approved", false]] as const)("a %s post at Swello: a new time under 3 hours is refused in words, and nothing is sent", async (_label, held) => {
    const w = await useWorld();
    const pid = held ? (await heldAtSwello(w, boostedSlot(5 * H))).pid : await scheduledAtSwelloPost(w, boostedSlot(5 * H));
    const res = await read(await patch(pid, { scheduledAt: new Date(Date.now() + 2 * H).toISOString() }));
    if (held) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "BOOSTED_HELD_MIN_LEAD_TIME", error: expect.stringContaining("at least 4 hours away") });
    } else {
      expect(res).toEqual({ status: 409, body: { error: swelloRefusalCopy("INVALID_SCHEDULE"), code: "INVALID_SCHEDULE" } });
    }
    expect(sim.patchCalls).toEqual([]);
    expect((await row(pid)).status).toBe(held ? "PENDING_APPROVAL" : "SCHEDULED");
  });

  it.each([["approved", false], ["held", true]] as const)("one account refused at save (%s): a Change Time PATCHes the two live accounts only, names the account that stays off, and moves no credits", async (_label, held) => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: held ? "PENDING_APPROVAL" : "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: held });
    // Swello takes the first two accounts and refuses the third.
    const accept = (call: SimCall, s: SwelloSim) => {
      const post = s.commit(call.body!);
      return new Response(JSON.stringify({ data: { object: "schedule", content_id: post.content_id, video: { url: String(call.body!.video_url), bytes: 1, source_url: null }, warnings: [], posts: [{ id: post.id, platform: post.platform, account: post.account, account_id: post.account_id, status: "queued", scheduled_for: post.scheduled_for, requested_for: post.requested_for, jitter_minutes: s.jitter[post.platform] ?? 0, post_date: post.scheduled_for.slice(0, 10) }] } }), { status: 200, headers: { "content-type": "application/json" } });
    };
    sim.once("POST", accept, /^\/v1\/schedule$/).once("POST", accept, /^\/v1\/schedule$/).once("POST", () => swelloError(400, "account_unschedulable"), /^\/v1\/schedule$/);
    const at = boostedSlot(5 * H);
    await patch(pid, { scheduledAt: at.toISOString() });
    const before = await row(pid);
    const refused = schedules(before.swelloOperations).find(op => op.state === "REFUSED")!;
    expect(refused).toMatchObject({ refusalCode: "ACCOUNT_UNSCHEDULABLE", remoteContentId: null });
    expect(schedules(before.swelloOperations).filter(op => op.state === "RECEIPT_CONFIRMED")).toHaveLength(2);
    expect(before.status).toBe(held ? "PENDING_APPROVAL" : "SCHEDULED");
    const [platform, account] = Object.entries(w.accounts).find(([, a]) => a.remote === refused.remoteAccountId)!;
    const refusedTarget = before.targets.find(t => t.connectedAccountId === account.id)!;
    expect(refusedTarget.status).toBe("FAILED");
    const paid = await money(w, pid);

    // Owner: "then when I try to change the this happens" (GROUP_NOT_CONFIRMED).
    const next = boostedSlot(H, at.getTime());
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("GROUP_NOT_CONFIRMED");
    const name = { INSTAGRAM: "Instagram", TIKTOK: "TikTok", YOUTUBE: "YouTube" }[platform as "INSTAGRAM" | "TIKTOK" | "YOUTUBE"];
    expect(res.body.scheduleWarning).toBe(`@fixture_${platform.toLowerCase()} on ${name} stays off this post; the other accounts moved to ${easternLabel(next)}.`);
    expect(res.body.held).toBe(held);
    expect(sim.patchCalls).toHaveLength(2);
    expect(sim.patchCalls.every(call => call.body!.scheduled_for === next.toISOString())).toBe(true);
    expect(sim.scheduleCalls).toHaveLength(3);
    const after = await row(pid);
    expect(after).toMatchObject({ status: held ? "PENDING_APPROVAL" : "SCHEDULED", scheduledAt: next });
    expect(after.targets.find(t => t.id === refusedTarget.id)).toEqual(refusedTarget);
    expect(schedules(after.swelloOperations).find(op => op.id === refused.id)).toMatchObject({ state: "REFUSED", refusalCode: "ACCOUNT_UNSCHEDULABLE" });
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(await money(w, pid)).toEqual(paid);
  });

  it("moved EARLIER while Swello's readback still shows the old time: the deadline follows the new time at once, and the sweep cancels in time for it", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(28 * H));
    const old = await row(pid);
    const next = boostedSlot(5 * H);
    staleFeed(3);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.held).toBe(true);
    expect(String(res.body.scheduleWarning)).not.toMatch(RAW_CODE);
    expect(String(res.body.scheduleWarning)).not.toMatch(/swello/i);
    let after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: old.scheduledAt });
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_PENDING", "RECEIPT_PENDING", "RECEIPT_PENDING"]);
    // Unconfirmed: the earliest the new time can land (requested - 60 min jitter) decides.
    const pending = next.getTime() - 60 * M - APPROVAL_DEADLINE_LEAD_MS;
    expect(await deadlineOf(pid)).toBe(new Date(pending).toISOString());
    // Inside the sweep grace: nothing.
    travel(pending - Date.now() + 30_000);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toEqual([]);
    // Past it, the sweep reads the change back first: confirmed, Swello's new
    // jittered times decide, and that deadline is not here yet.
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    after = await row(pid);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: next });
    expect(sim.deleteCalls).toEqual([]);
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    expect(await deadlineOf(pid)).toBe(new Date(earliest - APPROVAL_DEADLINE_LEAD_MS).toISOString());
    // At the new deadline it is taken off Swello, before Swello's lock for the NEW time.
    travel(earliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toHaveLength(3);
    expect(Date.now()).toBeLessThan(earliest - 2 * H);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect((await notices(w.uid)).filter(n => n.title === "Your Boosted post was not approved in time")).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(3);
  });

  it("moved LATER: not cancelled at the old deadline once the new time is confirmed, and Approve still works", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, heldSlot());
    const oldEarliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    const next = boostedSlot(28 * H);
    staleFeed(3);
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.held).toBe(true);
    // Answered (2xx) but its cached readback still shows the old time: Swello
    // holds the new time, so the new requested time minus the full jitter
    // decides (edge K10; it used to be the old, earlier time).
    expect(await deadlineOf(pid)).toBe(new Date(next.getTime() - 60 * M - APPROVAL_DEADLINE_LEAD_MS).toISOString());
    travel(oldEarliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    // Nothing cancelled at the old deadline; the receipt pass then confirms the change.
    expect(sim.deleteCalls).toEqual([]);
    for (const op of edits((await row(pid)).swelloOperations)) await reconcileRemoteSwelloEdit({ userId: w.uid, scheduledPostId: pid }, op.id);
    let after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: next });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    const newEarliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    expect(await deadlineOf(pid)).toBe(new Date(newEarliest - APPROVAL_DEADLINE_LEAD_MS).toISOString());
    travel(2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.deleteCalls).toEqual([]);
    const ok = await read(await approve(pid));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ ok: true, held: false, swello: "AT_SWELLO" });
    after = await row(pid);
    expect(after).toMatchObject({ status: "SCHEDULED", scheduledAt: next });
    expect(sim.writes).toHaveLength(6);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("a Change Time lost in transit (outcome unknown, never lands) never blocks the deadline cancel: the post cannot go out unapproved", async () => {
    const w = await useWorld();
    const { pid } = await heldAtSwello(w, boostedSlot(6 * H));
    const oldEarliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    for (let i = 0; i < 3; i++) sim.once("PATCH", () => { throw new TypeError("synthetic socket hang up"); });
    const res = await read(await patch(pid, { scheduledAt: boostedSlot(28 * H).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(500);
    expect(String(res.body.scheduleWarning ?? "")).not.toMatch(/swello/i);
    expect(edits((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["UNKNOWN", "UNKNOWN", "UNKNOWN"]);
    // Swello still holds the old time, so the old deadline decides.
    expect(await deadlineOf(pid)).toBe(new Date(oldEarliest - APPROVAL_DEADLINE_LEAD_MS).toISOString());
    travel(oldEarliest - APPROVAL_DEADLINE_LEAD_MS - Date.now() + 2 * M);
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    // The unknown edits are not on the wire: the DELETEs go out, before Swello's lock.
    expect(sim.deleteCalls).toHaveLength(3);
    expect(Date.now()).toBeLessThan(oldEarliest - 2 * H);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    expect((await notices(w.uid)).filter(n => n.title === "Your Boosted post was not approved in time")).toHaveLength(1);
    expect(sim.patchCalls).toHaveLength(3);
    expect(sim.scheduleCalls).toHaveLength(3);
    const late = await read(await approve(pid));
    expect(late.body).toMatchObject({ code: "BOOSTED_APPROVAL_TOO_LATE" });
  });

  it("two Change Times at once (Promise.all): one live final intent per account, and Swello holds the time Ripple shows", async () => {
    atEtMorning();
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await heldAtSwello(w, at);
    const a = boostedSlot(H, at.getTime()), b = boostedSlot(3 * H, at.getTime());
    const answers = await Promise.all([patch(pid, { scheduledAt: a.toISOString() }), patch(pid, { scheduledAt: b.toISOString() })].map(async res => read(await res)));
    for (const [i, answer] of answers.entries()) {
      expect([200, 202, 409], JSON.stringify(answer.body)).toContain(answer.status);
      // Refused only while the other edit is on the wire, with the real wait; nothing of it is sent.
      if (answer.status === 409) {
        expect(answer.body).toMatchObject({ code: "MUTATION_PENDING", error: expect.stringMatching(/^Your last change is still reaching the posting partner\. Try again in about (a minute|2 minutes)\.$/) });
        expect(sim.patchCalls.filter(call => call.body!.scheduled_for === [a, b][i].toISOString())).toEqual([]);
      }
      // Or the newer edit took over from it, and it says so.
      if (answer.status === 202) expect(answer.body.scheduleWarning).toBe(swelloRefusalCopy("SUPERSEDED"));
    }
    expect(answers.filter(answer => answer.status === 200)).toHaveLength(1);
    const after = await row(pid);
    expect(after.status).toBe("PENDING_APPROVAL");
    expect([a.toISOString(), b.toISOString()]).toContain(after.scheduledAt.toISOString());
    for (const account of Object.values(w.accounts)) {
      const mine = edits(after.swelloOperations).filter(op => op.remoteAccountId === account.remote).sort((x, y) => y.revision - x.revision);
      // One live final intent per account: the newest edit confirmed, every older one settled.
      expect(mine[0].state).toBe("RECEIPT_CONFIRMED");
      expect(mine.filter(op => !["REFUSED", "RECEIPT_CONFIRMED"].includes(op.state))).toEqual([]);
      expect(sim.liveFor(account.remote).map(post => post.requested_for)).toEqual([after.scheduledAt.toISOString()]);
    }
  });
});

// ════════════════════════════════════════════════════════════════════════
// Owner, 2026-10-17, editing the caption of "caveman format": "im trying to
// change details but it's giving me this error" (toast: "An earlier change to
// this post is still being confirmed. Try again in a few minutes."). Measured
// on production: the first edit's three PATCHes were answered 2xx; two read
// back confirmed, one stayed RECEIPT_PENDING because Swello caches GET
// /v1/posts ~5 min. A newer edit now supersedes it and carries the creator's
// full latest intent, so last-writer-wins at Swello ends there either way.
describe("a newer Change Time is never blocked by an earlier one awaiting confirmation (owner: 'im trying to change details but it's giving me this error')", () => {
  const CAPTION = "caveman format, new caption";
  const WAIT_2 = "Your last change is still reaching the posting partner. Try again in about 2 minutes.";
  const WAIT_1 = "Your last change is still reaching the posting partner. Try again in about a minute.";
  const feed = (_call: SimCall, s: SwelloSim) => new Response(JSON.stringify({ data: { object: "list", total: s.posts.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: [...s.foreign, ...s.posts] } }), { status: 200, headers: { "content-type": "application/json" } });

  /** Edit A moves the time: Swello takes all three PATCHes, the first two read
   * back at once, the third account's readback is the cached (stale) feed.
   * Then edit B changes only the caption. */
  async function ownerCase(w: World, held: boolean) {
    const at = boostedSlot(5 * H);
    const pid = held ? (await heldAtSwello(w, at)).pid : await scheduledAtSwelloPost(w, at);
    const timeA = boostedSlot(H, at.getTime());
    sim.once("GET", feed, /^\/v1\/posts$/).once("GET", feed, /^\/v1\/posts$/);
    staleFeed(1);
    const a = await read(await patch(pid, { scheduledAt: timeA.toISOString() }));
    expect(a.status, JSON.stringify(a.body)).toBe(202);
    const before = await row(pid);
    expect(edits(before.swelloOperations).map(op => op.state).sort()).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_PENDING"]);
    // Ripple moves the post only once every account confirms.
    expect(before.scheduledAt).toEqual(at);
    const staleA = edits(before.swelloOperations).find(op => op.state === "RECEIPT_PENDING")!;
    // Swello's time per account after A, as it jittered it.
    const jitteredA = new Map(sim.posts.map(post => [post.content_id, post.scheduled_for]));
    // Swello re-jitters every scheduled_for it receives: from here a re-sent time moves.
    sim.jitter = { instagram: 20, tiktok: 25, youtube: 10 };
    const sent = sim.patchCalls.length, told = (await notices(w.uid)).length;
    const b = await read(await patch(pid, { description: CAPTION }));
    return { pid, at, timeA, staleA, jitteredA, sent, told, b };
  }

  it("the owner's case: a caption edit right after a time edit still unconfirmed on one account goes through at once and carries that time", async () => {
    const w = await useWorld();
    const { pid, timeA, staleA, jitteredA, sent, told, b } = await ownerCase(w, false);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.scheduleWarning).toBeUndefined();
    // The two accounts that confirmed A get B's caption only; only the stale
    // one gets A's time + B's caption.
    const bCalls = sim.patchCalls.slice(sent);
    expect(bCalls).toHaveLength(3);
    const stalePath = `/v1/schedule/${staleA.remoteContentId}`;
    expect(bCalls.filter(call => call.path === stalePath)).toHaveLength(1);
    for (const call of bCalls) expect(call.body).toEqual(call.path === stalePath ? { scheduled_for: timeA.toISOString(), caption: expect.stringContaining(CAPTION) } : { caption: expect.stringContaining(CAPTION) });
    // Their Swello times did not move; the stale account's was (re-)jittered from A's time.
    for (const post of sim.posts) {
      if (post.content_id === staleA.remoteContentId) expect(post.scheduled_for).toBe(new Date(timeA.getTime() + sim.jitter[post.platform] * M).toISOString());
      else expect(post.scheduled_for).toBe(jitteredA.get(post.content_id));
    }
    const after = await row(pid);
    expect(edits(after.swelloOperations).find(op => op.id === staleA.id)).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED", leaseExpiresAt: null });
    expect(edits(after.swelloOperations).filter(op => op.revision > staleA.revision).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(after).toMatchObject({ status: "SCHEDULED", scheduledAt: timeA, description: CAPTION });
    // Swello ends at A's time + B's caption on every account.
    for (const account of Object.values(w.accounts)) {
      expect(sim.liveFor(account.remote).map(post => [post.requested_for, post.caption.includes(CAPTION)])).toEqual([[timeA.toISOString(), true]]);
    }
    // The planner and slideout show the newest confirmed edit: A's time, as Swello jittered it.
    const detail = await read(await getPost(request(`/api/posts/${pid}`, "GET"), params({ id: pid })));
    for (const target of detail.body.targets as Array<{ connectedAccountId: string; remoteScheduledFor: string | null }>) {
      const remote = Object.values(w.accounts).find(account => account.id === target.connectedAccountId)!.remote;
      expect(target.remoteScheduledFor).toBe(sim.liveFor(remote)[0].scheduled_for);
      expect(Math.abs(Date.parse(target.remoteScheduledFor!) - timeA.getTime())).toBeLessThanOrEqual(60 * M);
    }
    // At most one notice, and never "your change was not made".
    expect((await notices(w.uid)).length - told).toBeLessThanOrEqual(1);
    expect((await notices(w.uid)).filter(n => n.title === EDIT_NOT_MADE)).toEqual([]);
    expect(sim.scheduleCalls).toHaveLength(3);
  });

  it("a caption edit with no edit pending sends no time anywhere, and no Swello time moves", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    const jittered = new Map(sim.posts.map(post => [post.content_id, post.scheduled_for]));
    sim.jitter = { instagram: 20, tiktok: 25, youtube: 10 };
    const b = await read(await patch(pid, { description: CAPTION }));
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(sim.patchCalls).toHaveLength(3);
    for (const call of sim.patchCalls) expect(call.body).toEqual({ caption: expect.stringContaining(CAPTION) });
    for (const post of sim.posts) expect(post.scheduled_for).toBe(jittered.get(post.content_id));
    expect(await row(pid)).toMatchObject({ status: "SCHEDULED", scheduledAt: at, description: CAPTION });
  });

  it("a held post: the same, it stays held, the approval deadline follows the newer edit, and Approve sends nothing new", async () => {
    const w = await useWorld();
    const { pid, timeA, staleA, b } = await ownerCase(w, true);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.held).toBe(true);
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: timeA, description: CAPTION });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(edits(after.swelloOperations).find(op => op.id === staleA.id)).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED" });
    const earliest = Math.min(...sim.posts.map(post => Date.parse(post.scheduled_for)));
    expect(Math.abs(earliest - timeA.getTime())).toBeLessThanOrEqual(60 * M);
    expect(await deadlineOf(pid)).toBe(new Date(earliest - APPROVAL_DEADLINE_LEAD_MS).toISOString());
    const writes = sim.writes.length;
    const ok = await read(await approve(pid));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(sim.writes).toHaveLength(writes);
    expect((await row(pid)).status).toBe("SCHEDULED");
  });

  it("after the supersede, receipt reconciliation, status sync, a direct readback and the sweeps never bring the superseded edit back", async () => {
    const w = await useWorld();
    const { pid, timeA, staleA, b } = await ownerCase(w, false);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const settled = edits((await row(pid)).swelloOperations).find(op => op.id === staleA.id)!;
    expect(settled).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED" });
    // The feed now shows A's time on that account: a readback of A would "confirm" it.
    travel(6 * M);
    expect(await reconcileRemoteSwelloEdit({ userId: w.uid, scheduledPostId: pid }, staleA.id)).toMatchObject({ status: "REFUSED", reason: "SUPERSEDED" });
    await runSwelloReceiptReconciliation();
    await syncSwelloPostStatuses();
    await recoverSwelloIntents({ userId: w.uid });
    await retryParkedSwelloEdits();
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(edits(after.swelloOperations).find(op => op.id === staleA.id)).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED", version: settled.version, receiptConfirmedAt: null, remoteScheduledFor: null });
    expect(after).toMatchObject({ status: "SCHEDULED", scheduledAt: timeA, description: CAPTION });
    expect(sim.patchCalls).toHaveLength(6);
  });

  it("an edit lost in transit (no answer) holds a newer edit off for 2 minutes with the real wait; then the newer edit supersedes it and carries its time", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    const timeA = boostedSlot(H, at.getTime());
    for (let i = 0; i < 3; i++) sim.once("PATCH", () => { throw new TypeError("synthetic socket hang up"); });
    const a = await read(await patch(pid, { scheduledAt: timeA.toISOString() }));
    expect(a.status, JSON.stringify(a.body)).toBe(202);
    expect(edits((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["UNKNOWN", "UNKNOWN", "UNKNOWN"]);
    // Inside the margin: refused with the real wait, never "a few minutes" (which was never).
    expect(await read(await patch(pid, { description: CAPTION }))).toEqual({ status: 409, body: { error: WAIT_2, code: "MUTATION_PENDING" } });
    travel(70_000);
    expect(await read(await patch(pid, { description: CAPTION }))).toEqual({ status: 409, body: { error: WAIT_1, code: "MUTATION_PENDING" } });
    expect(sim.patchCalls).toHaveLength(3);
    // Past it: the newer edit goes through, carrying A's lost time.
    travel(60_000);
    const b = await read(await patch(pid, { description: CAPTION }));
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    const bCalls = sim.patchCalls.slice(3);
    expect(bCalls).toHaveLength(3);
    for (const call of bCalls) expect(call.body).toMatchObject({ scheduled_for: timeA.toISOString(), caption: expect.stringContaining(CAPTION) });
    const after = await row(pid);
    expect(edits(after.swelloOperations).filter(op => op.revision === 1).map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", "SUPERSEDED"], ["REFUSED", "SUPERSEDED"], ["REFUSED", "SUPERSEDED"]]);
    expect(after).toMatchObject({ status: "SCHEDULED", scheduledAt: timeA, description: CAPTION });
    for (const account of Object.values(w.accounts)) {
      expect(sim.liveFor(account.remote).map(post => [post.requested_for, post.caption.includes(CAPTION)])).toEqual([[timeA.toISOString(), true]]);
    }
  });

  it("an edit on the wire (claimed, lease live) holds a newer edit off with the real wait, and nothing of the newer edit is sent", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    const timeA = boostedSlot(H, at.getTime());
    let raced: { status: number; body: Record<string, unknown> } | null = null;
    sim.once("PATCH", async (call, s) => {
      // The first account's PATCH is in flight when the creator saves again.
      raced = await read(await patch(pid, { description: CAPTION }));
      return s.defaultAnswer(call);
    });
    const a = await read(await patch(pid, { scheduledAt: timeA.toISOString() }));
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(raced).toEqual({ status: 409, body: { error: WAIT_2, code: "MUTATION_PENDING" } });
    expect(sim.patchCalls).toHaveLength(3);
    expect(sim.patchCalls.every(call => call.body!.caption === undefined)).toBe(true);
    const after = await row(pid);
    expect(after.scheduledAt).toEqual(timeA);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("a later edit never reverts a caption an account already confirmed (edit-revert, #1799/#1801)", () => {
  // Revision 1 (a new description) is confirmed on two accounts and refused
  // plainly (400) on the third. The post row is written only when EVERY account
  // confirms, so it keeps the old description. A later hashtags-only edit used
  // to build every account's caption from the post row: the two accounts that
  // took the new description were sent the OLD one, and Swello reverted it.
  const D1 = "edit revert: the new description";
  const TAGS = "#freshtags";
  it("a hashtags-only edit keeps each account's own confirmed description at Swello", async () => {
    const w = await useWorld();
    const pid = await scheduledAtSwelloPost(w, boostedSlot(5 * H));
    const original = (await row(pid)).description;
    const refusedContent = schedules((await row(pid)).swelloOperations)[2].remoteContentId!;
    sim.once("PATCH", () => swelloError(400, "caption_rejected"), new RegExp(`^/v1/schedule/${refusedContent}$`));
    const first = await read(await patch(pid, { description: D1 }));
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const afterFirst = await row(pid);
    expect(edits(afterFirst.swelloOperations).map(op => [op.remoteContentId === refusedContent, op.state, op.refusalCode]).sort()).toEqual([[false, "RECEIPT_CONFIRMED", null], [false, "RECEIPT_CONFIRMED", null], [true, "REFUSED", "CAPTION_REJECTED"]]);
    // Not every account confirmed: the post row keeps the old description.
    expect(afterFirst.description).toBe(original);
    for (const post of sim.posts) expect(post.caption.includes(D1)).toBe(post.content_id !== refusedContent);

    const sent = sim.patchCalls.length;
    const second = await read(await patch(pid, { hashtags: TAGS }));
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const calls = sim.patchCalls.slice(sent);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      const caption = String(call.body?.caption);
      expect(caption).toContain(TAGS);
      // The two accounts that confirmed D1 keep it; the refused one gets the post row's description.
      if (call.path === `/v1/schedule/${refusedContent}`) { expect(caption).toContain(original); expect(caption).not.toContain(D1); }
      else { expect(caption).toContain(D1); expect(caption).not.toContain(original); }
      expect(call.body).not.toHaveProperty("scheduled_for");
    }
    // Swello ends with D1 on the two accounts that took it, never reverted.
    for (const post of sim.posts) {
      expect(post.caption).toContain(TAGS);
      expect(post.caption.includes(D1), `account ${post.account_id}`).toBe(post.content_id !== refusedContent);
    }
    const afterSecond = await row(pid);
    expect(edits(afterSecond.swelloOperations).filter(op => op.revision > edits(afterFirst.swelloOperations)[0].revision).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    expect(afterSecond).toMatchObject({ status: "SCHEDULED", hashtags: TAGS });

    // A third hashtags edit: the accounts that confirmed D1 still keep it (their `sent` record).
    const before = new Map(sim.posts.map(post => [post.content_id, post.caption]));
    const third = await read(await patch(pid, { hashtags: `${TAGS} #again` }));
    expect(third.status, JSON.stringify(third.body)).toBe(200);
    for (const post of sim.posts) {
      expect(post.caption.includes(D1)).toBe(post.content_id !== refusedContent);
      expect(post.caption).toContain("#again");
      expect(post.caption).not.toBe(before.get(post.content_id));
    }
  });
});

describe("a Change Time Swello answered 429/503 is sent again by the 2-minute tick (Defect B: 'Ripple sends it again in a few minutes' is true)", () => {
  const busy = () => swelloError(503, "temporarily_unavailable", { "retry-after": "30" });
  async function parkedEdit(pid: string, at: Date, accounts = 3) {
    for (let i = 0; i < accounts; i++) sim.once("PATCH", busy);
    const next = boostedSlot(H, at.getTime());
    const res = await read(await patch(pid, { scheduledAt: next.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.scheduleWarning).toBe(swelloRefusalCopy("TEMPORARILY_UNAVAILABLE"));
    return next;
  }

  it("held post, 503 on every account: resent exactly once after Retry-After (two ticks at once), each after a GET, and it stays held", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const { pid } = await heldAtSwello(w, at);
    const next = await parkedEdit(pid, at);
    const parked = edits((await row(pid)).swelloOperations);
    expect(parked.map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", "TEMPORARILY_UNAVAILABLE"], ["REFUSED", "TEMPORARILY_UNAVAILABLE"], ["REFUSED", "TEMPORARILY_UNAVAILABLE"]]);
    expect(parked.every(op => op.leaseExpiresAt && op.leaseExpiresAt.getTime() > Date.now())).toBe(true);
    // Before Retry-After: nothing at all.
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(3);
    travel(31_000);
    const before = sim.calls.length;
    await Promise.all([retryParkedSwelloEdits(), retryParkedSwelloEdits()]);
    expect(sim.patchCalls).toHaveLength(6);
    const tick = sim.calls.slice(before);
    for (const resend of sim.patchCalls.slice(3)) {
      const index = tick.indexOf(resend);
      expect(tick.slice(0, index).some(call => call.method === "GET" && call.path === "/v1/posts"), "a GET check precedes every resend").toBe(true);
      expect(resend.body!.scheduled_for).toBe(next.toISOString());
    }
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", scheduledAt: next });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    for (const account of Object.values(w.accounts)) expect(sim.liveFor(account.remote).map(post => post.requested_for)).toEqual([next.toISOString()]);
    // A later tick has nothing left; nobody was told it failed.
    travel(2 * M);
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(6);
    expect((await notices(w.uid)).filter(n => n.title === EDIT_NOT_MADE)).toEqual([]);
    expect(sim.scheduleCalls).toHaveLength(3);
    // The same three journal rows were resent: no second edit was minted.
    expect(edits((await row(pid)).swelloOperations).map(op => op.id)).toEqual(parked.map(op => op.id));
  });

  it("only the account Swello was busy for is sent again: the others are not PATCHed twice", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    const next = await parkedEdit(pid, at, 1);
    const first = edits((await row(pid)).swelloOperations);
    const busyOne = first.find(op => op.state === "REFUSED")!;
    expect(first.filter(op => op.state === "RECEIPT_CONFIRMED")).toHaveLength(2);
    travel(31_000);
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(4);
    expect(sim.patchCalls[3].path).toBe(`/v1/schedule/${busyOne.remoteContentId}`);
    const after = await row(pid);
    expect(after.scheduledAt).toEqual(next);
    expect(edits(after.swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
  });

  it("an account whose time Swello locks before the resend: never sent, ONE notice naming the kept time in ET; the other accounts still get the change", async () => {
    const w = await useWorld();
    // Instagram's jittered time sits 55 min early, so its 2h lock comes first.
    sim.jitter.instagram = -55;
    // The posting window is 10:00-22:xx ET: after ~19:58 ET now+3h02m snaps to
    // the next morning, and the lock would be ~11h away instead of minutes
    // (past the 30-minute resend window). Start the clock 3h02m before that slot.
    const gap = boostedSlot(3 * H + 2 * M).getTime() - Date.now();
    if (gap > 3 * H + 7 * M) travel(gap - 3 * H - 2 * M);
    const at = boostedSlot(3 * H + 2 * M);
    const pid = await scheduledAtSwelloPost(w, at);
    const instagram = schedules((await row(pid)).swelloOperations).find(op => op.remoteAccountId === w.accounts.INSTAGRAM.remote)!;
    await parkedEdit(pid, at);
    const lockAt = instagram.remoteScheduledFor!.getTime() - 2 * H;
    expect(lockAt - Date.now()).toBeGreaterThan(31_000);
    travel(lockAt - Date.now() + 30_000);
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(5);
    expect(sim.patchCalls.slice(3).some(call => call.path === `/v1/schedule/${instagram.remoteContentId}`)).toBe(false);
    let after = await row(pid);
    const ig = edits(after.swelloOperations).find(op => op.remoteAccountId === w.accounts.INSTAGRAM.remote)!;
    expect(ig).toMatchObject({ state: "REFUSED", refusalCode: "TEMPORARILY_UNAVAILABLE", leaseExpiresAt: null });
    expect(edits(after.swelloOperations).filter(op => op.id !== ig.id).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    // Ripple's time is the creator's: not every account moved, so it stays.
    expect(after.scheduledAt).toEqual(at);
    expect(sim.liveFor(w.accounts.INSTAGRAM.remote).map(post => post.requested_for)).toEqual([at.toISOString()]);
    const told = (await notices(w.uid)).filter(n => n.title === EDIT_NOT_MADE);
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain("Instagram");
    expect(told[0].body).toContain(`keeps its time, ${easternLabel(instagram.remoteScheduledFor!)}`);
    expect(told[0].body).toMatch(/ ET\./);
    expect(told[0].body).not.toMatch(RAW_CODE);
    expect(told[0].body).not.toMatch(/swello/i);
    // A later tick: no resend, no second notice.
    travel(2 * M);
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(5);
    expect((await notices(w.uid)).filter(n => n.title === EDIT_NOT_MADE)).toHaveLength(1);
    after = await row(pid);
    expect(edits(after.swelloOperations).find(op => op.id === ig.id)).toMatchObject({ state: "REFUSED", leaseExpiresAt: null });
  });

  it("a newer edit supersedes a parked one: the stale edit is never sent, and nobody is told it failed", async () => {
    atEtMorning();
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    const stale = await parkedEdit(pid, at);
    // Hours from the stale time, beyond Swello's 60-minute jitter: the GET
    // check cannot mistake the newer edit for the stale one having landed.
    const newest = boostedSlot(4 * H, at.getTime());
    const res = await read(await patch(pid, { scheduledAt: newest.toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    travel(31_000);
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(6);
    expect(sim.patchCalls.filter(call => call.body!.scheduled_for === stale.toISOString())).toHaveLength(3);
    const after = await row(pid);
    expect(after.scheduledAt).toEqual(newest);
    expect(edits(after.swelloOperations).filter(op => op.revision === 1).map(op => [op.state, op.refusalCode, op.leaseExpiresAt])).toEqual([["REFUSED", "SUPERSEDED", null], ["REFUSED", "SUPERSEDED", null], ["REFUSED", "SUPERSEDED", null]]);
    for (const account of Object.values(w.accounts)) expect(sim.liveFor(account.remote).map(post => post.requested_for)).toEqual([newest.toISOString()]);
    expect((await notices(w.uid)).filter(n => n.title === EDIT_NOT_MADE)).toEqual([]);
  });

  it("a newer edit saved while the resend's GET check is in flight wins: the stale edit is not sent", async () => {
    atEtMorning();
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    const stale = await parkedEdit(pid, at);
    const newest = boostedSlot(2 * H, at.getTime());
    travel(31_000);
    let raced: { status: number; body: Record<string, unknown> } | null = null;
    // The row changes under the resend: the creator saves between its GET and its claim.
    sim.once("GET", async (_call, s) => {
      raced = await read(await patch(pid, { scheduledAt: newest.toISOString() }));
      return new Response(JSON.stringify({ data: { object: "list", total: s.posts.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: s.posts } }), { status: 200, headers: { "content-type": "application/json" } });
    }, /^\/v1\/posts$/);
    await retryParkedSwelloEdits();
    expect(raced).toMatchObject({ status: 200 });
    expect(sim.patchCalls.filter(call => call.body!.scheduled_for === stale.toISOString())).toHaveLength(3);
    expect(sim.patchCalls).toHaveLength(6);
    const after = await row(pid);
    expect(after.scheduledAt).toEqual(newest);
    expect(edits(after.swelloOperations).filter(op => op.revision === 1).every(op => op.refusalCode === "SUPERSEDED" && op.leaseExpiresAt === null)).toBe(true);
  });

  it("a resend lost in transit stays uncertain and is never sent a third time", async () => {
    const w = await useWorld();
    const at = boostedSlot(5 * H);
    const pid = await scheduledAtSwelloPost(w, at);
    await parkedEdit(pid, at);
    travel(31_000);
    for (let i = 0; i < 3; i++) sim.once("PATCH", () => { throw new TypeError("synthetic socket hang up"); });
    await retryParkedSwelloEdits();
    expect(sim.patchCalls).toHaveLength(6);
    expect(edits((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["UNKNOWN", "UNKNOWN", "UNKNOWN"]);
    travel(2 * M);
    await retryParkedSwelloEdits();
    await retryParkedSwelloSchedules();
    await recoverSwelloIntents({ userId: w.uid });
    expect(sim.patchCalls).toHaveLength(6);
    expect((await row(pid)).scheduledAt).toEqual(at);
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("Swello's documented answers to POST /v1/schedule (spec §3, B3/B11): the right state, a human message, never a double POST", () => {
  async function saveScheduled(w: World) {
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    const at = boostedSlot(5 * H);
    return { pid, at, res: await read(await patch(pid, { scheduledAt: at.toISOString() })) };
  }
  const firstRemote = () => (sim.scheduleCalls[0].body!.accounts as number[])[0];

  it("429 rate_limited: parked, siblings still sent; after Retry-After and Swello's feed cache a GET finds nothing, then exactly one resend", async () => {
    const w = await useWorld();
    sim.once("POST", () => swelloError(429, "rate_limited", { "retry-after": "1" }), /^\/v1\/schedule$/);
    const { pid, res } = await saveScheduled(w);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body).toMatchObject({ swello: "PENDING_CONFIRMATION" });
    expect(String(res.body.scheduleWarning)).not.toMatch(RAW_CODE);
    const remote = firstRemote();
    let ops = schedules((await row(pid)).swelloOperations);
    const parked = ops.find(op => op.remoteAccountId === remote)!;
    expect(parked).toMatchObject({ state: "UNKNOWN", refusalCode: "RETRY:RATE_LIMITED", remoteContentId: null });
    expect(ops.filter(op => op.id !== parked.id).every(op => op.state === "RECEIPT_CONFIRMED")).toBe(true);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED")).toEqual([]);

    // Before Retry-After: nothing at all.
    await retryParkedSwelloSchedules();
    expect(sim.scheduleCalls).toHaveLength(3);
    // Past Retry-After, inside Swello's ~5-min feed cache: absence proves nothing yet.
    await retryParkedSwelloSchedules({}, { now: () => new Date(Date.now() + 2_000) });
    expect(sim.scheduleCalls).toHaveLength(3);
    await retryParkedSwelloSchedules({}, { now: () => new Date(Date.now() + SWELLO_FEED_CACHE_MS + 2_000) });
    const feedIndex = sim.calls.findIndex(call => call.method === "GET" && call.path === "/v1/posts");
    const resendIndex = sim.calls.lastIndexOf(sim.postsFor(remote).at(-1)!);
    expect(feedIndex).toBeGreaterThan(-1);
    expect(feedIndex).toBeLessThan(resendIndex);
    expect(sim.calls[feedIndex].query.get("status")).toBe("scheduled");
    expect(sim.calls[feedIndex].query.get("since")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sim.calls[feedIndex].query.has("client_reference")).toBe(false);
    expect(sim.postsFor(remote)).toHaveLength(2);
    expect(sim.liveFor(remote)).toHaveLength(1);
    ops = schedules((await row(pid)).swelloOperations);
    expect(ops.find(op => op.id === parked.id)).toMatchObject({ state: "RECEIPT_CONFIRMED", refusalCode: null });
    // A later tick has nothing left to resend.
    await retryParkedSwelloSchedules({}, { now: () => new Date(Date.now() + 60_000) });
    expect(sim.scheduleCalls).toHaveLength(4);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("503 whose post Swello did write: the GET check adopts it as the receipt, with no second POST", async () => {
    const w = await useWorld();
    sim.once("POST", (call, s) => { s.commit(call.body!); return swelloError(503, "temporarily_unavailable", { "retry-after": "1" }); }, /^\/v1\/schedule$/);
    const { pid, res } = await saveScheduled(w);
    expect(res.status).toBe(202);
    const remote = firstRemote();
    await retryParkedSwelloSchedules({}, { now: () => new Date(Date.now() + 2_000) });
    expect(sim.postsFor(remote)).toHaveLength(1);
    expect(sim.liveFor(remote)).toHaveLength(1);
    let op = schedules((await row(pid)).swelloOperations).find(o => o.remoteAccountId === remote)!;
    expect(op).toMatchObject({ state: "RECEIPT_PENDING", remotePostId: sim.liveFor(remote)[0].id, remoteContentId: sim.liveFor(remote)[0].content_id });
    await runSwelloReceiptReconciliation();
    op = schedules((await row(pid)).swelloOperations).find(o => o.remoteAccountId === remote)!;
    expect(op.state).toBe("RECEIPT_CONFIRMED");
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });

  it("409 needs_confirmation: CONFIRMATION_REQUIRED, the creator asked once; unconfirmed by its slot it is settled and refunded", async () => {
    const w = await useWorld();
    sim.once("POST", () => needsConfirmation("duplicate_video"), /^\/v1\/schedule$/);
    const { pid, at, res } = await saveScheduled(w);
    expect(res.status).toBe(202);
    expect(String(res.body.scheduleWarning)).not.toMatch(/locked in/i);
    const remote = firstRemote();
    let ops = schedules((await row(pid)).swelloOperations);
    expect(ops.find(op => op.remoteAccountId === remote)).toMatchObject({ state: "CONFIRMATION_REQUIRED", refusalCode: "NEEDS_CONFIRMATION", remoteContentId: null });
    // No other account was sent behind an unconfirmed warning, and nothing was forced.
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(sim.posts).toEqual([]);
    const ask = (await notices(w.uid)).filter(n => n.type === "POST_NEEDS_RESCHEDULE");
    expect(ask).toHaveLength(1);
    expect(ask[0].body).toContain(swelloRefusalCopy("DUPLICATE_VIDEO"));
    expect(ask[0].body).toMatch(/confirm/);
    // Sweeps before the slot runs out neither resend nor ask again.
    await recoverSwelloIntents({ userId: w.uid });
    await settleUnconfirmableSwelloWarnings();
    expect(sim.scheduleCalls).toHaveLength(1);
    expect((await notices(w.uid)).filter(n => n.type === "POST_NEEDS_RESCHEDULE")).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });

    // The slot is now under Swello's 2-hour lead: nothing can go out.
    travel(at.getTime() - Date.now() - 110 * M);
    await recoverSwelloIntents({ userId: w.uid });
    await settleUnconfirmableSwelloWarnings();
    ops = schedules((await row(pid)).swelloOperations);
    expect(ops.every(op => op.state === "REFUSED")).toBe(true);
    expect(ops.find(op => op.remoteAccountId === remote)!.refusalCode).toBe("CONFIRMATION_EXPIRED");
    const after = await row(pid);
    expect(after.status).toBe("FAILED");
    expect(targetStatuses(after)).toEqual(["FAILED"]);
    expect(sim.scheduleCalls).toHaveLength(1);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const failed = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(failed.some(n => n.body.includes(swelloRefusalCopy("CONFIRMATION_EXPIRED")))).toBe(true);
    expect(failed.every(n => !RAW_CODE.test(n.body))).toBe(true);
  });

  it("a timed-out POST Swello never received: after 30 min the feed proves absence; NOT_RECEIVED, told, never resent", async () => {
    const w = await useWorld();
    for (let i = 0; i < 3; i++) sim.once("POST", () => { throw new TypeError("synthetic socket hang up"); }, /^\/v1\/schedule$/);
    const { pid, res } = await saveScheduled(w);
    expect(res.status).toBe(202);
    expect(schedules((await row(pid)).swelloOperations).every(op => op.state === "UNKNOWN")).toBe(true);
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    const feed = sim.feedCalls.at(-1)!;
    expect(feed.query.get("status")).toBe("all");
    expect(feed.query.has("client_reference")).toBe(false);
    const after = await row(pid);
    expect(schedules(after.swelloOperations).map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", "NOT_RECEIVED"], ["REFUSED", "NOT_RECEIVED"], ["REFUSED", "NOT_RECEIVED"]]);
    expect(after.status).toBe("FAILED");
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told.some(n => n.body.includes(swelloRefusalCopy("NOT_RECEIVED")))).toBe(true);
    expect(told.every(n => !RAW_CODE.test(n.body))).toBe(true);
  });

  it("a timed-out POST Swello did receive: the feed match becomes the receipt; no second POST", async () => {
    const w = await useWorld();
    sim.once("POST", (call, s) => { s.commit(call.body!); throw new TypeError("synthetic lost response"); }, /^\/v1\/schedule$/);
    const { pid } = await saveScheduled(w);
    const remote = firstRemote();
    sim.foreign.push(foreignRow("instagram"), foreignRow("tiktok"));
    travel(31 * M);
    await runSwelloReceiptReconciliation();
    await runSwelloReceiptReconciliation();
    const op = schedules((await row(pid)).swelloOperations).find(o => o.remoteAccountId === remote)!;
    expect(op).toMatchObject({ state: "RECEIPT_CONFIRMED", remotePostId: sim.liveFor(remote)[0].id });
    expect(sim.postsFor(remote)).toHaveLength(1);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect((await row(pid)).status).toBe("SCHEDULED");
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("worker sweeps", () => {
  it("pending sweep: a held post saved while sending was off is scheduled with Swello once sending is back, and stays held", async () => {
    const w = await useWorld();
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H) });
    const at = boostedSlot(5 * H);
    const saved = await read(await patch(pid, { scheduledAt: at.toISOString() }));
    expect(saved.status).toBe(503);
    expect(saved.body).toMatchObject({ code: "SWELLO_DISABLED", held: true, swello: "DISABLED" });
    expect(String(saved.body.error)).toMatch(/new time is saved/);
    expect(sim.writes).toEqual([]);
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: at });

    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO", scheduledAt: at });
    expect(targetStatuses(after)).toEqual(["PENDING_APPROVAL"]);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    // A second tick has nothing left to send.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect(sim.scheduleCalls).toHaveLength(3);
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED")).toEqual([]);
  });

  it("a lasting block (no credits) is told once in its own words, and the lead-time failure names credits, not lead time (B7)", async () => {
    const w = await useWorld({ credits: false });
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    const at = boostedSlot(3 * H + 20 * M);
    const saved = await read(await patch(pid, { scheduledAt: at.toISOString() }));
    expect(saved.status).toBe(202);
    expect(saved.body).toMatchObject({ swello: "BLOCKED" });
    expect(String(saved.body.scheduleWarning)).toContain(swelloRefusalCopy("CREDIT_REFUSED"));
    expect(String(saved.body.scheduleWarning)).not.toMatch(/tries again/i);
    let told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(swelloRefusalCopy("CREDIT_REFUSED"));
    // The sweep retries quietly: no second notice, nothing sent.
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED")).toHaveLength(1);
    expect(sim.writes).toEqual([]);
    // Time runs out: FAILED, and the notice names the real reason.
    travel(at.getTime() - Date.now() - (2 * H + 50 * M));
    await retryPendingDriveSwelloPosts({ userId: w.uid });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "FAILED", publishTransport: "SWELLO_PENDING" });
    expect(targetStatuses(after)).toEqual(["FAILED"]);
    told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told).toHaveLength(2);
    expect(told[1].body).toContain(swelloRefusalCopy("CREDIT_REFUSED"));
    expect(told[1].body).not.toMatch(/needs at least 3 hours of lead time/);
    expect(told.every(n => !RAW_CODE.test(n.body))).toBe(true);
    expect(sim.writes).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 0, refunded: 0 });
  });

  it("receipt reconciliation confirms RECEIPT_PENDING ops from a since-bounded feed, ignoring foreign rows, even while the creators import fails (B4)", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    await db.swelloOperation.updateMany({ where: { scheduledPostId: pid, action: "SCHEDULE" }, data: { state: "RECEIPT_PENDING", receiptConfirmedAt: null } });
    sim.foreign.push(foreignRow("instagram"), foreignRow("youtube"));
    const writes = sim.writes.length;
    vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED", "true");
    sim.once("GET", () => swelloError(503, "temporarily_unavailable"), /^\/v1\/creators$/);
    await expect(runSwelloAccountSync()).rejects.toThrow();
    expect(sim.of("GET", "/v1/creators")).toHaveLength(1);
    await runSwelloReceiptReconciliation();
    expect(schedules((await row(pid)).swelloOperations).map(op => op.state)).toEqual(["RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED", "RECEIPT_CONFIRMED"]);
    const feed = sim.feedCalls.at(-1)!;
    expect(feed.query.get("status")).toBe("all");
    expect(feed.query.get("since")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(feed.query.has("client_reference")).toBe(false);
    expect(sim.writes).toHaveLength(writes);
  });

  it("intent recovery settles an intent whose slot ran out: REFUSED LEAD_TIME, FAILED, refunded, told, never sent (B9)", async () => {
    const w = await useWorld();
    const at = boostedSlot(3 * H + 30 * M);
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: at, creatorRequireApproval: false });
    // Authorized and charged, then the process died before any send.
    await authorizeSwelloSchedule({ userId: w.uid, scheduledPostId: pid, revision: 1, transport: "SWELLO" });
    expect(schedules((await row(pid)).swelloOperations).every(op => op.state === "INTENT")).toBe(true);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
    travel(at.getTime() - Date.now() - (2 * H + 30 * M));
    await recoverSwelloIntents({ userId: w.uid });
    const after = await row(pid);
    expect(schedules(after.swelloOperations).map(op => [op.state, op.refusalCode])).toEqual([["REFUSED", "LEAD_TIME"], ["REFUSED", "LEAD_TIME"], ["REFUSED", "LEAD_TIME"]]);
    expect(after.status).toBe("FAILED");
    expect(targetStatuses(after)).toEqual(["FAILED"]);
    expect(sim.scheduleCalls).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
    const told = (await notices(w.uid)).filter(n => n.type === "POST_FAILED");
    expect(told.length).toBeGreaterThan(0);
    expect(told.every(n => !RAW_CODE.test(n.body))).toBe(true);
    // A second tick does nothing more.
    await recoverSwelloIntents({ userId: w.uid });
    expect((await notices(w.uid)).filter(n => n.type === "POST_FAILED")).toHaveLength(told.length);
  });

  it("status sync: posted and failed rows update their targets and tell the creator per platform; foreign rows are skipped (B10)", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    const byPlatform = (p: string) => sim.posts.find(post => post.platform === p)!;
    const postedAt = new Date(Date.now() - 5 * M).toISOString();
    Object.assign(byPlatform("instagram"), { status: "posted", posted_at: postedAt, url: "https://www.instagram.com/reel/ABCdef123/" });
    Object.assign(byPlatform("tiktok"), { status: "failed", failure_reason: "media_rejected" });
    sim.foreign.push(foreignRow("instagram"), foreignRow("tiktok"));
    const writes = sim.writes.length;
    await syncSwelloPostStatuses();
    let after = await row(pid);
    const target = (platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE") => after.targets.find(t => t.connectedAccountId === w.accounts[platform].id)!;
    expect(target("INSTAGRAM")).toMatchObject({ status: "PUBLISHED", publishedAt: new Date(postedAt), providerPostId: byPlatform("instagram").id });
    expect(target("TIKTOK").status).toBe("FAILED");
    expect(target("YOUTUBE").status).toBe("SCHEDULED");
    expect(after.status).toBe("SCHEDULED");
    let told = await notices(w.uid);
    expect(told.filter(n => n.title === "Your Boosted post is live on Instagram")).toHaveLength(1);
    const tiktok = told.filter(n => n.title === "Your Boosted post did not go out on TikTok");
    expect(tiktok).toHaveLength(1);
    // Nothing went out on TikTok, so its share came back (K5), said once.
    expect(tiktok[0].body).toBe(`${swelloRefusalCopy("MEDIA_REJECTED")} Its ${UNIT} credits came back.`);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: UNIT });
    const feed = sim.feedCalls.at(-1)!;
    expect(feed.query.get("since")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(feed.query.has("client_reference")).toBe(false);
    expect(sim.writes).toHaveLength(writes);

    // YouTube goes out later: the post rolls up, each notice stays single.
    Object.assign(byPlatform("youtube"), { status: "posted", posted_at: new Date().toISOString(), url: "https://www.youtube.com/shorts/abcdefghijk" });
    travel(2 * M);
    await syncSwelloPostStatuses();
    after = await row(pid);
    expect(target("YOUTUBE").status).toBe("PUBLISHED");
    expect(after.status).toBe("PARTIALLY_PUBLISHED");
    told = await notices(w.uid);
    expect(told.filter(n => n.title === "Your Boosted post is live on YouTube")).toHaveLength(1);
    expect(told.filter(n => n.title === "Your Boosted post is live on Instagram")).toHaveLength(1);
  });
});

// ════════════════════════════════════════════════════════════════════════
// Owner, 2026-10-17: "Once a post has gone up move the post to posted status
// but dont force to be there, if the user tries to move it out that should be
// allowed also on the slideout when you click on a post row".
describe("a published Boosted post moves to Posted once, and the creator can move it out", () => {
  /** Everything on the post except the phase and the row clock. */
  const frozen = async (pid: string) => {
    const { creativePhase: _phase, updatedAt: _at, ...rest } = await row(pid);
    return rest;
  };

  it("status sync posts every account -> POSTED; PATCH FEEDBACK -> 200 and nothing else moves; later ticks leave FEEDBACK", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await db.scheduledPost.update({ where: { id: pid }, data: { creativePhase: "FEEDBACK" } });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    const postedAt = new Date(Date.now() - 5 * M).toISOString();
    for (const post of sim.posts) Object.assign(post, { status: "posted", posted_at: postedAt, url: post.platform === "youtube" ? "https://www.youtube.com/shorts/abcdefghijk" : null });
    await syncSwelloPostStatuses();
    let after = await row(pid);
    expect(targetStatuses(after)).toEqual(["PUBLISHED"]);
    expect(after).toMatchObject({ status: "PUBLISHED", creativePhase: "POSTED" });

    // The creator drags it (or picks it in the slideout) back to Feedback.
    const before = await frozen(pid);
    const writes = sim.writes.length;
    const charged = await money(w, pid);
    const moved = await read(await patch(pid, { creativePhase: "FEEDBACK" }));
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ status: "PUBLISHED", creativePhase: "FEEDBACK" });
    // A label only: no Swello call, no money, no target, no schedule, no caption.
    expect(await frozen(pid)).toEqual(before);
    expect(sim.writes).toHaveLength(writes);
    expect(await money(w, pid)).toEqual(charged);

    // Later ticks: a late URL on a re-read, a second status pass, and a
    // receipt pass. None of them puts the post back in Posted.
    for (const post of sim.posts) if (!post.url) post.url = post.platform === "instagram" ? "https://www.instagram.com/reel/ABCdef123/" : "https://www.tiktok.com/@creator/video/7300000000000000000";
    travel(2 * M);
    await syncSwelloPostStatuses();
    travel(2 * M);
    await syncSwelloPostStatuses();
    await runSwelloReceiptReconciliation();
    after = await row(pid);
    expect(after).toMatchObject({ status: "PUBLISHED", creativePhase: "FEEDBACK" });
  });

  it("a native (non-Swello) published post: PATCH creativePhase -> 200 and nothing else moves", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: null, scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: false });
    await db.postTarget.updateMany({ where: { scheduledPostId: pid }, data: { status: "PUBLISHED", publishedAt: new Date(Date.now() - H) } });
    await db.scheduledPost.update({ where: { id: pid }, data: { status: "PUBLISHED", creativePhase: "POSTED" } });
    const before = await frozen(pid);
    const moved = await read(await patch(pid, { creativePhase: "FEEDBACK" }));
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await row(pid)).toMatchObject({ status: "PUBLISHED", creativePhase: "FEEDBACK" });
    expect(await frozen(pid)).toEqual(before);
    expect(sim.calls).toEqual([]);
  });

  it("the compare-and-set on PostgreSQL: re-settling the SAME status (partial or full) never rewrites the creator's phase", async () => {
    // The Swello sync skips a PUBLISHED post outright, so the CAS is the only
    // guard for a PARTIALLY_PUBLISHED re-tick and for the native recompute/retry.
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: null, scheduledAt: new Date(Date.now() - 2 * H), creatorRequireApproval: false });
    expect(await writeSettledPostStatus(db, pid, "PARTIALLY_PUBLISHED")).toBe("ERROR");
    expect(await row(pid)).toMatchObject({ status: "PARTIALLY_PUBLISHED", creativePhase: "ERROR" });
    expect((await read(await patch(pid, { creativePhase: "FILMING" }))).status).toBe(200);
    expect(await writeSettledPostStatus(db, pid, "PARTIALLY_PUBLISHED")).toBeUndefined();
    expect(await row(pid)).toMatchObject({ status: "PARTIALLY_PUBLISHED", creativePhase: "FILMING" });
    // The last account goes out: the first full publish moves it to Posted once.
    expect(await writeSettledPostStatus(db, pid, "PUBLISHED")).toBe("POSTED");
    expect((await read(await patch(pid, { creativePhase: "FEEDBACK" }))).status).toBe(200);
    expect(await writeSettledPostStatus(db, pid, "PUBLISHED")).toBeUndefined();
    expect(await row(pid)).toMatchObject({ status: "PUBLISHED", creativePhase: "FEEDBACK" });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("cancel (B2/B6)", () => {
  it.each(["DELETE", "PATCH status CANCELLED"])("a FAILED never-sent post ('2099 format') cancels via %s with no Swello call", async via => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "FAILED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() - 2 * H), description: "2099 format" });
    const res = await read(via === "DELETE" ? await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })) : await patch(pid, { status: "CANCELLED" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ success: true, cancelled: true });
    const after = await row(pid);
    expect(after).toMatchObject({ status: "CANCELLED", publishTransport: "SWELLO_PENDING" });
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(sim.calls.filter(call => call.path !== "/v1/capabilities")).toEqual([]);
    expect(await money(w, pid)).toEqual({ charged: 0, refunded: 0 });
  });

  it("a scheduled post at Swello: DELETE per content, CANCELLED, refunded", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    const res = await read(await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ success: true, cancelled: true, cancelledCount: 3 });
    expect(sim.deleteCalls).toHaveLength(3);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(targetStatuses(after)).toEqual(["CANCELLED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });

  it("a mixed group (one account refused, two live): cancel removes the live two at Swello and refunds every share", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    // The FIRST send succeeds; the second is refused; the third is never sent.
    let sent = 0;
    sim.once("POST", (call, s) => { sent++; const post = s.commit(call.body!); return new Response(JSON.stringify({ data: { object: "schedule", content_id: post.content_id, video: { url: String(call.body!.video_url), bytes: 1, source_url: null }, warnings: [], posts: [{ id: post.id, platform: post.platform, account: post.account, account_id: post.account_id, status: "queued", scheduled_for: post.scheduled_for, requested_for: post.requested_for, jitter_minutes: 0, post_date: post.scheduled_for.slice(0, 10) }] } }), { status: 200 }); }, /^\/v1\/schedule$/);
    sim.once("POST", () => swelloError(400, "account_unschedulable"), /^\/v1\/schedule$/);
    await patch(pid, { scheduledAt: boostedSlot(5 * H).toISOString() });
    expect(sent).toBe(1);
    const before = schedules((await row(pid)).swelloOperations);
    expect(before.filter(op => op.state === "REFUSED")).toHaveLength(2);
    const live = sim.posts.filter(post => post.status === "queued");
    expect(live).toHaveLength(1);
    const res = await read(await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ success: true, cancelled: true });
    expect(sim.deleteCalls.map(call => Number(call.path.split("/").pop()))).toEqual([live[0].content_id]);
    expect(sim.posts.every(post => post.status === "cancelled")).toBe(true);
    const after = await row(pid);
    expect(after.status).toBe("CANCELLED");
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 3 * UNIT });
  });

  it("DELETE answered 423 locked: refused with a sentence, nothing refunded, the post stays scheduled", async () => {
    const w = await useWorld();
    const { pid } = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    await scheduleWithSwello(pid, boostedSlot(5 * H));
    for (let i = 0; i < 3; i++) sim.once("DELETE", () => swelloError(423, "locked"));
    const res = await read(await deletePost(request(`/api/posts/${pid}`, "DELETE"), params({ id: pid })));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "SWELLO_CANCEL_LOCKED", cancelled: false });
    expect(String(res.body.error)).not.toMatch(RAW_CODE);
    const after = await row(pid);
    expect(after.status).toBe("SCHEDULED");
    expect(after.swelloOperations.filter(op => op.action === "CANCEL").map(op => op.state)).toEqual(["CANCEL_LOCKED", "CANCEL_LOCKED", "CANCEL_LOCKED"]);
    expect(await money(w, pid)).toEqual({ charged: 3 * UNIT, refunded: 0 });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("owner: 'it's 6 hours between each post' (Swello spacing)", () => {
  it("a second boosted post on the same accounts within 6h is refused in words and never sent", async () => {
    const w = await useWorld();
    const first = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 26 * H), creatorRequireApproval: false });
    const at = boostedSlot(5 * H);
    await scheduleWithSwello(first.pid, at);
    const second = await seedPost(w, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", scheduledAt: new Date(Date.now() + 40 * H), creatorRequireApproval: false });
    const res = await read(await patch(second.pid, { scheduledAt: new Date(at.getTime() + 2 * H).toISOString() }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(String(res.body.error)).toMatch(/6 hours/);
    expect(String(res.body.error)).not.toMatch(RAW_CODE);
    expect(sim.scheduleCalls).toHaveLength(3);
    expect(await row(second.pid)).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO_PENDING" });
  });
});

// ════════════════════════════════════════════════════════════════════════
describe("a held Boosted post needs 4 hours on every door that moves it (ruling 2026-10-17)", () => {
  const debits = (w: World) => db.creditLedgerEntry.count({ where: { userId: w.uid, type: "DEBIT" } });

  it("Change Time on a held post at Swello to now+3h30: refused, the old time stays, nothing sent", async () => {
    const w = await useWorld();
    const at = boostedSlot(26 * H);
    const { pid } = await heldAtSwello(w, at);
    const writes = sim.writes.length;
    const res = await read(await patch(pid, { scheduledAt: soonInWindow(3 * H + 30 * M).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    const after = await row(pid);
    expect(after).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO" });
    expect(after.scheduledAt).toEqual(at);
    expect(sim.writes).toHaveLength(writes);
  });

  it("Reschedule of a held never-sent post to now+3h30: refused before any write, 0 Swello calls, 0 charge", async () => {
    const w = await useWorld();
    const before = new Date(Date.now() + 26 * H);
    const { pid } = await seedPost(w, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: before });
    const res = await read(await patch(pid, { scheduledAt: soonInWindow(3 * H + 30 * M).toISOString() }));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
    expect(await row(pid)).toMatchObject({ status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING", scheduledAt: before });
    expect(sim.calls).toEqual([]);
    expect(await debits(w)).toBe(0);
  });

  it("the slideout finalize (blank draft + PATCH) held at now+3h30: refused, nothing sent or charged; unheld at the same time is sent", async () => {
    const w = await useWorld();
    for (const held of [true, false]) {
      const draft = await read(await createDraft(request("/api/posts/draft", "POST", { campaignId: w.cid })));
      expect(draft.status, JSON.stringify(draft.body)).toBe(201);
      const pid = String(draft.body.id);
      const video = await db.video.create({ data: { id: `${w.prefix}-slideout-${held}`, userId: w.uid, filename: "own.mp4", storagePath: `${w.prefix}/slideout-${held}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
      const res = await read(await patch(pid, slideoutFinalizeBody(w, { videoId: video.id, at: soonInWindow(3 * H + 30 * M), held })));
      if (held) {
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body.code).toBe("BOOSTED_HELD_MIN_LEAD_TIME");
        expect(await row(pid)).toMatchObject({ status: "SCHEDULED", publishTransport: null, videoId: null });
        expect(sim.calls).toEqual([]);
        expect(await debits(w)).toBe(0);
      } else {
        expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
        expect(sim.scheduleCalls).toHaveLength(3);
      }
    }
  });
});
